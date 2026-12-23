import type {
  CompletionProtocol,
  ExtractProfileProviderRequest,
  ExtractProfileProviderResponse,
  HarnessId,
  LocalizedMessage,
  ProbeResult,
  ProviderMutationResponse,
  ProviderPublic,
  UpdateProviderRequest,
} from '@seaveyon/harness-switch-shared';
import { ERROR_CODES, PROBE_CODES, WARNING_CODES } from '@seaveyon/harness-switch-shared';
import { HttpError } from '../common/errors';
import { createDecorator, inject } from '../di';
import { IActivationService } from './activation';
import { ILogService } from './log';
import { IModelFavoriteStore } from './model-favorite-store';
import { IProbeService } from './probe';
import { IProfileService } from './profiles';
import { IHarnessRegistry } from './registry';
import { IToolModelsService } from './tool-models';
import { IVaultService } from './vault';

export type ProviderProbeOptions = {
  strictProtocol?: boolean;
  endpoint?: string;
  completion?: boolean;
  model?: string;
  protocol?: CompletionProtocol;
};

export interface IProviderService {
  readonly _serviceBrand: undefined;
  /** Rewrites the entry, then re-syncs every profile and live file that mirrors it. */
  update(id: string, input: UpdateProviderRequest): ProviderMutationResponse;
  remove(id: string): void;
  probe(id: string, options: ProviderProbeOptions): Promise<ProbeResult>;
  /**
   * Moves a saved profile's inline credential into a new vault entry and rebinds the
   * profile to it. The key is decrypted and re-encrypted here; it never leaves the server.
   */
  extractFromProfile(
    harness: HarnessId,
    name: string,
    input: ExtractProfileProviderRequest,
  ): ExtractProfileProviderResponse;
}

export const IProviderService = createDecorator<IProviderService>('providerService');

/** The endpoint key an extracted profile gets when the caller names none. */
const EXTRACTED_ENDPOINT_KEY = 'main';

/**
 * The write-side workflows of `/api/providers`.
 *
 * These live outside `IVaultService` on purpose: they need the profile store and the
 * activation path, and `IProfileService` already depends on the vault — putting them
 * there would close a dependency cycle.
 */
@inject(
  IVaultService,
  IProfileService,
  IActivationService,
  IProbeService,
  IHarnessRegistry,
  ILogService,
  IModelFavoriteStore,
  IToolModelsService,
)
export class ProviderService implements IProviderService {
  declare readonly _serviceBrand: undefined;

  constructor(
    private readonly vault: IVaultService,
    private readonly profiles: IProfileService,
    private readonly activation: IActivationService,
    private readonly probes: IProbeService,
    private readonly harnesses: IHarnessRegistry,
    private readonly log: ILogService,
    private readonly favorites: IModelFavoriteStore,
    private readonly toolModels: IToolModelsService,
  ) {}

  update(id: string, input: UpdateProviderRequest): ProviderMutationResponse {
    const previous = this.vault.get(id);
    const remapped = new Map<string, string>();
    const referencingFavorites = this.favorites
      .list()
      .filter((favorite) =>
        favorite.connections.some((connection) => connection.providerId === id),
      );
    if (input.endpoints) {
      const nextKeys = new Set(input.endpoints.map((endpoint) => endpoint.key));
      const missingKeys = new Set(
        referencingFavorites
          .flatMap((favorite) => favorite.connections)
          .filter(
            (connection) => connection.providerId === id && !nextKeys.has(connection.endpointKey),
          )
          .map((connection) => connection.endpointKey),
      );
      for (const oldKey of missingKeys) {
        const oldEndpoint = previous.endpoints.find((endpoint) => endpoint.key === oldKey);
        const byUrl = oldEndpoint
          ? input.endpoints.filter((endpoint) => endpoint.baseUrl === oldEndpoint.baseUrl)
          : [];
        if (byUrl.length === 1) {
          remapped.set(oldKey, byUrl[0]!.key);
        } else {
          throw new HttpError(409, ERROR_CODES.favoriteEndpointMissing, {
            code: ERROR_CODES.favoriteEndpointMissing,
          });
        }
      }
    }
    const { provider, affected } = this.vault.update(id, input);

    if (remapped.size > 0) {
      for (const favorite of referencingFavorites) {
        const changed = favorite.connections.some(
          (connection) => connection.providerId === id && remapped.has(connection.endpointKey),
        );
        if (!changed) {
          continue;
        }
        this.favorites.update(
          favorite.id,
          {
            ...favorite,
            connections: favorite.connections.map((connection) =>
              connection.providerId === id && remapped.has(connection.endpointKey)
                ? { ...connection, endpointKey: remapped.get(connection.endpointKey)! }
                : connection,
            ),
          },
          favorite.revision,
        );
      }
    }

    // Refresh the cached credential/base URL of every referencing profile so the
    // store stays a faithful mirror of the vault (single write for all of them).
    this.profiles.sweepVaultCache(
      id,
      this.vault.decrypt(id),
      provider.endpoints,
      remapped.size > 0 ? remapped : undefined,
    );

    // Re-apply every ACTIVE profile that references this provider so the live files
    // reflect the rotation/endpoint change immediately. Failures are reported, never
    // raised: the store is already updated and the vault stays the source of truth.
    const warnings: LocalizedMessage[] = [];
    for (const ref of affected) {
      // A hand-edited store can name a harness this build does not know; skip it
      // rather than letting an unknown id reach the activation path.
      if (!this.harnesses.has(ref.harness)) {
        continue;
      }
      const harness = ref.harness;
      if (this.activation.getActive(harness)?.name !== ref.name) {
        continue;
      }
      const profile = this.profiles.get(harness, ref.name);
      if (
        profile?.providerEndpoint &&
        !provider.endpoints.some((endpoint) => endpoint.key === profile.providerEndpoint)
      ) {
        warnings.push({
          code: WARNING_CODES.endpointFallback,
          data: { harness, profile: ref.name, endpoint: profile.providerEndpoint },
        });
      }
      try {
        this.activation.activate(harness, ref.name);
      } catch (error) {
        const reason = (error as Error).message;
        this.log.error(`providers update: failed to re-apply ${harness}/${ref.name}`, error);
        warnings.push({
          code: WARNING_CODES.reapplyFailed,
          data: { harness, profile: ref.name, reason },
        });
      }
    }
    for (const { id: harness } of this.harnesses.list()) {
      const active = this.activation.getActive(harness);
      if (!active?.toolModelId) {
        continue;
      }
      const profile = this.toolModels.collectionProfile(harness, {
        itemId: active.toolModelId,
        modelItemId: active.toolModelItemId,
      });
      if (!profile?.toolModelOptions.some((option) => option.providerId === id)) {
        continue;
      }
      if (!provider.endpoints.some((endpoint) => endpoint.key === profile.providerEndpoint)) {
        warnings.push({
          code: WARNING_CODES.endpointFallback,
          data: { harness, profile: profile.name, endpoint: profile.providerEndpoint },
        });
      }
      try {
        this.activation.activate(harness, profile.name, active.toolModelItemId);
      } catch (error) {
        const reason = (error as Error).message;
        this.log.error(`providers update: failed to re-apply ${harness}/${profile.name}`, error);
        warnings.push({
          code: WARNING_CODES.reapplyFailed,
          data: { harness, profile: profile.name, reason },
        });
      }
    }
    return { provider, warnings };
  }

  remove(id: string): void {
    if (
      this.favorites
        .list()
        .some((favorite) => favorite.connections.some((connection) => connection.providerId === id))
    ) {
      throw new HttpError(409, ERROR_CODES.favoriteInUse, { code: ERROR_CODES.favoriteInUse });
    }
    this.vault.remove(id);
  }

  extractFromProfile(
    harness: HarnessId,
    name: string,
    input: ExtractProfileProviderRequest,
  ): ExtractProfileProviderResponse {
    this.harnesses.require(harness);
    const profile = this.profiles.get(harness, name);
    if (!profile) {
      throw new HttpError(404, 'profile not found', { code: ERROR_CODES.profileNotFound });
    }
    // Already moved, whether by an earlier request or by one whose answer never arrived.
    // Reporting the current state keeps a repeated call from failing, or from filing the
    // same credential under a second entry.
    const bound = referencedEntry(this.vault, profile.providerId);
    if (bound) {
      return { provider: bound, profile };
    }
    const { apiKey, baseUrl } = this.profiles.decrypt(harness, name);
    if (!apiKey) {
      throw new HttpError(400, 'apiKey is required', { code: ERROR_CODES.profileApiKeyRequired });
    }
    const endpointKey = input.endpointKey?.trim() || EXTRACTED_ENDPOINT_KEY;
    const provider = this.vault.create({
      name: input.providerName?.trim() || profile.name,
      apiKey,
      // A profile with no base URL yields a key-only entry, which the vault editor allows.
      ...(baseUrl ? { endpoints: [{ key: endpointKey, baseUrl }] } : {}),
    });
    let updated;
    try {
      // The live files are rendered from the decrypted values, and those are the same
      // before and after, so an active profile needs no re-apply here.
      updated = this.profiles.upsert(
        harness,
        {
          name,
          providerId: provider.id,
          ...(baseUrl ? { providerEndpoint: endpointKey } : {}),
        },
        false,
      );
    } catch (error) {
      // The rebind was refused, so nothing references the new entry yet. Removing it puts
      // the vault back where it was and lets a retry start clean.
      try {
        this.vault.remove(provider.id);
      } catch (cleanupError) {
        this.log.error(
          `extract provider: could not remove the unused entry ${provider.id}`,
          cleanupError,
        );
      }
      throw error;
    }
    // Names and ids only: the key that moved is the one thing this line must never carry.
    this.log.info(`moved the inline credential of ${harness}/${name} into provider ${provider.id}`);
    return { provider, profile: updated };
  }

  async probe(id: string, options: ProviderProbeOptions): Promise<ProbeResult> {
    const apiKey = this.vault.decrypt(id);
    const baseUrl = endpointBaseUrl(this.vault.get(id), options.endpoint);
    if (!baseUrl) {
      return { ok: false, code: PROBE_CODES.missingBaseUrl };
    }
    return this.probes.probe({
      baseUrl,
      apiKey,
      // A vault entry owns a credential, not a model, so there is no per-profile
      // outcome to cache: the model comes from the request or from the catalog.
      completion: options.completion,
      model: options.model,
      protocol: options.protocol,
      strictProtocol: options.strictProtocol,
    });
  }
}

/** A named endpoint wins; absent or unknown names fall back to the first endpoint. */
function endpointBaseUrl(entry: ProviderPublic, endpointKey: string | undefined): string | null {
  if (endpointKey?.trim()) {
    const named = entry.endpoints.find((candidate) => candidate.key === endpointKey.trim());
    if (named) {
      return named.baseUrl;
    }
  }
  return entry.endpoints[0]?.baseUrl ?? null;
}

/**
 * The vault entry a profile's `providerId` names, or undefined when none does. A profile
 * whose entry was lost keeps its cached inline key, and that is what gets extracted, so a
 * dangling reference must read as "not moved yet" rather than as a missing provider.
 */
function referencedEntry(vault: IVaultService, id: string | undefined): ProviderPublic | undefined {
  if (!id) {
    return undefined;
  }
  try {
    return vault.get(id);
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) {
      return undefined;
    }
    throw error;
  }
}
