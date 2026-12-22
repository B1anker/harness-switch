import { createHash } from 'node:crypto';
import {
  ERROR_CODES,
  type HarnessId,
  type ModelFavoriteLink,
  modelFavoriteLinkSchema,
  type ProfilePublic,
  type ProviderPublic,
} from '@seaveyon/harness-switch-shared';
import { z } from 'zod';
import { HttpError } from '../common/errors';
import { createDecorator, inject } from '../di';
import type { AdapterProfile } from './adapters';
import { IAdapterRegistry } from './adapters';
import { encryptedValueSchema, ICryptoService } from './crypto';
import { IEnvironmentService } from './environment';
import { IFileService } from './files';
import { ILogService } from './log';
import { IHarnessRegistry } from './registry';
import { IVaultService, type ProviderEndpoint } from './vault';

/**
 * One profile as it sits in `profiles.json`. Read through the schema so a field the
 * adapters lean on (string extras, a string endpoint) can never arrive in another shape.
 * Two fields stay deliberately lenient: a template link that no longer parses is treated
 * as absent, which is how the `safeParse` sites downstream already read it, and a key
 * written by an older layout is kept as an opaque object so `decrypt` can turn it into an
 * empty credential instead of the whole store becoming unreadable.
 */
export const storedProfileSchema = z.object({
  model_favorite: modelFavoriteLinkSchema.optional().catch(undefined),
  base_url: z.string(),
  api_key: z.union([encryptedValueSchema, z.record(z.string(), z.unknown())]),
  model: z.string(),
  // Older layouts omitted both; the public projection already read them as ''.
  notes: z.string().default(''),
  /** Harness-specific structured fields, as declared by the adapter's FieldSpec list. */
  extras: z.record(z.string(), z.string()).optional(),
  /**
   * Target key to verbatim file content. Present only for files the user took over in
   * the advanced editor, which then win over anything the form fields would render.
   */
  overrides: z.record(z.string(), z.string()).optional(),
  /**
   * Optional reference to a Provider Vault entry. When set, the vault owns the
   * credential: `api_key` above is only a materialized cache of the latest value,
   * and `decrypt` resolves through the vault instead.
   */
  provider_id: z.string().optional(),
  /** Optional named endpoint under the vault entry; its base URL wins when set. */
  provider_endpoint: z.string().optional(),
  updated_at: z.string().default(''),
});

export type StoredProfile = z.infer<typeof storedProfileSchema>;

export const profileStoreSchema = z.record(z.string(), z.record(z.string(), storedProfileSchema));

export type ProfileStore = z.infer<typeof profileStoreSchema>;

export type ProfileInput = {
  name: string;
  /** Existing profile whose values and credential seed a newly created profile. */
  copySourceName?: string;
  /** Existing key used to locate a profile while renaming it. */
  sourceName?: string;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  notes?: string;
  extras?: Record<string, string>;
  overrides?: Record<string, string>;
  /**
   * Reference a Provider Vault entry instead of an inline apiKey. An explicit empty
   * string detaches the profile from the vault (keeping the cached key inline).
   */
  providerId?: string;
  providerEndpoint?: string;
};

export type DecryptedProfile = AdapterProfile & {
  overrides: Record<string, string>;
};

export interface IProfileService {
  fingerprint(harness: HarnessId, name: string): string;
  readonly _serviceBrand: undefined;
  list(harness: HarnessId): ProfilePublic[];
  /** `list` without the endpoint-repair write-back; for read-only previews. */
  peek(harness: HarnessId): ProfilePublic[];
  get(harness: HarnessId, name: string): ProfilePublic | undefined;
  upsert(harness: HarnessId, input: ProfileInput, isCreate: boolean): ProfilePublic;
  remove(harness: HarnessId, name: string): void;
  setFavoriteLink(harness: HarnessId, name: string, link: ModelFavoriteLink | undefined): void;
  decrypt(harness: HarnessId, name: string): DecryptedProfile;
  /** Used by the pre-switch backfill to persist values recovered from a live file. */
  applyBackfill(harness: HarnessId, name: string, values: Partial<AdapterProfile>): void;
  /**
   * Refreshes the cached credential and endpoint base URL of every profile that
   * references the given vault entry. Called after a vault rotation or endpoint edit.
   */
  sweepVaultCache(
    vaultId: string,
    apiKey: string,
    endpoints: ProviderEndpoint[],
    remappedEndpoints?: ReadonlyMap<string, string>,
  ): number;
}

export const IProfileService = createDecorator<IProfileService>('profileService');

@inject(
  IEnvironmentService,
  IFileService,
  ICryptoService,
  IHarnessRegistry,
  IAdapterRegistry,
  IVaultService,
  ILogService,
)
export class ProfileService implements IProfileService {
  declare readonly _serviceBrand: undefined;

  constructor(
    private readonly environment: IEnvironmentService,
    private readonly files: IFileService,
    private readonly crypto: ICryptoService,
    private readonly harnesses: IHarnessRegistry,
    private readonly adapters: IAdapterRegistry,
    private readonly vault: IVaultService,
    private readonly log: ILogService,
  ) {}

  list(harness: HarnessId): ProfilePublic[] {
    const store = this.read();
    if (this.repairEndpointReferences(store, harness)) {
      this.files.writeJson(this.environment.files.profiles, store);
    }
    return this.project(harness, store);
  }

  peek(harness: HarnessId): ProfilePublic[] {
    return this.project(harness, this.read());
  }

  private project(harness: HarnessId, store: ProfileStore): ProfilePublic[] {
    return Object.entries(store[harness] ?? {}).map(([name, profile]) =>
      this.toPublic(harness, name, profile),
    );
  }

  fingerprint(harness: HarnessId, name: string): string {
    return createHash('sha256')
      .update(this.environment.dataDir)
      .update(JSON.stringify(this.read()[harness]?.[name] ?? null))
      .digest('hex');
  }

  get(harness: HarnessId, name: string): ProfilePublic | undefined {
    const stored = this.read()[harness]?.[name];
    return stored ? this.toPublic(harness, name, stored) : undefined;
  }

  upsert(harness: HarnessId, input: ProfileInput, isCreate: boolean): ProfilePublic {
    this.harnesses.require(harness);
    const name = input.name.trim();
    const sourceName = isCreate ? name : input.sourceName?.trim() || name;
    const copySourceName = isCreate ? input.copySourceName?.trim() : undefined;
    this.assertName(name);
    this.assertName(sourceName);
    if (copySourceName) {
      this.assertName(copySourceName);
    }
    const store = this.read();
    store[harness] ||= {};
    const prior = store[harness][sourceName];
    const copySource = copySourceName ? store[harness][copySourceName] : undefined;
    if (isCreate && prior) {
      throw new HttpError(409, 'profile already exists', {
        code: ERROR_CODES.profileAlreadyExists,
      });
    }
    if (!isCreate && !prior) {
      throw new HttpError(404, 'profile not found', { code: ERROR_CODES.profileNotFound });
    }
    if (isCreate && copySourceName && !copySource) {
      throw new HttpError(404, 'profile not found', { code: ERROR_CODES.profileNotFound });
    }
    if (!isCreate && sourceName !== name && store[harness][name]) {
      throw new HttpError(409, 'profile already exists', {
        code: ERROR_CODES.profileAlreadyExists,
      });
    }

    // Resolve the credential: a vault reference wins over an inline apiKey, and an
    // explicit empty providerId detaches the profile back to an inline credential.
    const hasProvider = input.providerId !== undefined;
    const providerId = input.providerId?.trim() || undefined;
    const providerEndpoint = input.providerEndpoint?.trim() || undefined;
    const hasInlineKey = input.apiKey !== undefined && input.apiKey.trim() !== '';
    const inlineKey = (input.apiKey ?? '').trim();

    const inherited = prior ?? copySource;
    let nextProviderId = inherited?.provider_id;
    let nextProviderEndpoint = inherited?.provider_endpoint;
    let apiKey = '';

    if (hasProvider && providerId) {
      const entry = this.vault.get(providerId);
      if (providerEndpoint) {
        const endpoint = entry.endpoints.find((candidate) => candidate.key === providerEndpoint);
        if (!endpoint) {
          throw new HttpError(400, `endpoint ${providerEndpoint} not found`, {
            code: ERROR_CODES.profileEndpointNotFound,
            params: { endpoint: providerEndpoint },
          });
        }
        nextProviderEndpoint = providerEndpoint;
      } else {
        nextProviderEndpoint = undefined;
      }
      nextProviderId = providerId;
      apiKey = this.vault.decrypt(providerId);
    } else if (hasProvider && !providerId) {
      // Explicit detach: keep the last cached credential as the profile's own key.
      nextProviderId = undefined;
      nextProviderEndpoint = undefined;
      apiKey = hasInlineKey ? inlineKey : inherited ? this.resolveKey(inherited) : '';
    } else if (hasInlineKey) {
      nextProviderId = undefined;
      nextProviderEndpoint = undefined;
      apiKey = inlineKey;
    } else if (inherited) {
      apiKey = this.resolveKey(inherited);
    }

    if (isCreate && !apiKey) {
      throw new HttpError(400, 'apiKey is required', { code: ERROR_CODES.profileApiKeyRequired });
    }

    const baseUrl = this.resolveBaseUrl(
      (input.baseUrl ?? inherited?.base_url ?? '').trim(),
      providerId || nextProviderId,
      providerEndpoint || nextProviderEndpoint,
    );

    const next: StoredProfile = {
      model_favorite: prior?.model_favorite,
      base_url: baseUrl,
      api_key: this.crypto.encrypt(apiKey),
      model: (input.model ?? inherited?.model ?? '').trim(),
      notes: input.notes ?? inherited?.notes ?? '',
      extras: input.extras ?? inherited?.extras ?? {},
      // Raw overrides may contain the source profile's identifier, so a copy starts
      // from the form fields and lets the user take over raw files after saving.
      overrides: input.overrides ?? prior?.overrides ?? {},
      provider_id: nextProviderId,
      provider_endpoint: nextProviderEndpoint,
      updated_at: new Date().toISOString(),
    };

    if (prior?.model_favorite) {
      const link = modelFavoriteLinkSchema.safeParse(prior.model_favorite);
      const changed =
        !link.success ||
        next.model !== prior.model ||
        next.provider_id !== prior.provider_id ||
        next.provider_endpoint !== prior.provider_endpoint ||
        next.base_url !== prior.base_url ||
        next.extras?.providerId !== prior.extras?.providerId ||
        next.extras?.modelId !== prior.extras?.modelId ||
        Object.keys(next.overrides ?? {}).length > 0 ||
        Object.keys(link.data.baseline.extras).some(
          (key) => next.extras?.[key] !== prior.extras?.[key],
        );
      if (changed) {
        throw new HttpError(409, ERROR_CODES.favoriteProfileDiverged, {
          code: ERROR_CODES.favoriteProfileDiverged,
        });
      }
    }

    this.adapters.get(harness).validate?.({
      favoriteManaged: next.model_favorite !== undefined,
      name,
      baseUrl: next.base_url,
      apiKey,
      model: next.model,
      extras: next.extras ?? {},
    });

    store[harness][name] = next;
    if (sourceName !== name) {
      delete store[harness][sourceName];
    }
    this.files.writeJson(this.environment.files.profiles, store);
    return this.toPublic(harness, name, next);
  }

  setFavoriteLink(harness: HarnessId, name: string, link: ModelFavoriteLink | undefined): void {
    const store = this.read();
    const profile = store[harness]?.[name];
    if (!profile) {
      throw new HttpError(404, ERROR_CODES.profileNotFound, { code: ERROR_CODES.profileNotFound });
    }
    if (link) {
      profile.model_favorite = modelFavoriteLinkSchema.parse(link);
    } else {
      delete profile.model_favorite;
    }
    this.files.writeJson(this.environment.files.profiles, store);
  }

  remove(harness: HarnessId, name: string): void {
    const store = this.read();
    if (!store[harness]?.[name]) {
      throw new HttpError(404, 'profile not found', { code: ERROR_CODES.profileNotFound });
    }
    delete store[harness][name];
    this.files.writeJson(this.environment.files.profiles, store);
  }

  decrypt(harness: HarnessId, name: string): DecryptedProfile {
    const stored = this.read()[harness]?.[name];
    if (!stored) {
      throw new HttpError(404, 'profile not found', { code: ERROR_CODES.profileNotFound });
    }
    if (stored.model_favorite) {
      if (
        !stored.provider_id ||
        !stored.provider_endpoint ||
        !this.vault
          .get(stored.provider_id)
          .endpoints.some((endpoint) => endpoint.key === stored.provider_endpoint)
      ) {
        throw new HttpError(409, ERROR_CODES.favoriteEndpointMissing, {
          code: ERROR_CODES.favoriteEndpointMissing,
        });
      }
    }
    const { baseUrl, model, extras } = this.canonicalValues(harness, name, {
      baseUrl: this.resolveBaseUrl(
        stored.base_url || '',
        stored.provider_id,
        stored.provider_endpoint,
      ),
      model: stored.model || '',
      extras: stored.extras ?? {},
    });
    return {
      name,
      favoriteManaged: stored.model_favorite !== undefined,
      baseUrl,
      apiKey: this.resolveKey(stored),
      model,
      extras,
      overrides: stored.overrides ?? {},
    };
  }

  /** Only touches values an adapter explicitly recovered from its live files. */
  applyBackfill(harness: HarnessId, name: string, values: Partial<AdapterProfile>): void {
    const store = this.read();
    const stored = store[harness]?.[name];
    if (!stored) {
      return;
    }
    if (values.baseUrl !== undefined) {
      stored.base_url = values.baseUrl;
    }
    if (values.model !== undefined) {
      stored.model = values.model;
    }
    // A vault-referenced profile shares its credential with other profiles; a hand
    // edit of one live file must not silently change the shared secret.
    if (values.apiKey && !stored.provider_id) {
      stored.api_key = this.crypto.encrypt(values.apiKey);
    }
    if (values.extras !== undefined) {
      stored.extras = { ...stored.extras, ...values.extras };
    }
    this.files.writeJson(this.environment.files.profiles, store);
  }

  sweepVaultCache(
    vaultId: string,
    apiKey: string,
    endpoints: ProviderEndpoint[],
    remappedEndpoints?: ReadonlyMap<string, string>,
  ): number {
    const store = this.read();
    let updated = 0;
    for (const profiles of Object.values(store)) {
      for (const stored of Object.values(profiles)) {
        if (stored.provider_id !== vaultId) {
          continue;
        }
        stored.api_key = this.crypto.encrypt(apiKey);
        const remappedKey =
          stored.provider_endpoint !== undefined
            ? remappedEndpoints?.get(stored.provider_endpoint)
            : undefined;
        if (remappedKey) {
          stored.provider_endpoint = remappedKey;
          if (stored.model_favorite) {
            stored.model_favorite.baseline.providerEndpoint = remappedKey;
          }
        }
        const endpoint =
          stored.provider_endpoint !== undefined
            ? endpoints.find((candidate) => candidate.key === stored.provider_endpoint)
            : undefined;
        if (endpoint) {
          stored.base_url = endpoint.baseUrl;
        } else if (
          !stored.model_favorite &&
          stored.provider_endpoint !== undefined &&
          endpoints.length > 0
        ) {
          stored.provider_endpoint = endpoints[0]!.key;
          stored.base_url = endpoints[0]!.baseUrl;
        }
        updated++;
      }
    }
    if (updated > 0) {
      this.files.writeJson(this.environment.files.profiles, store);
    }
    return updated;
  }

  private read(): ProfileStore {
    // Strict: a corrupt profile store must never be mistaken for an empty one,
    // or a later write would overwrite the user's encrypted profiles.
    return this.files.readStore(this.environment.files.profiles, profileStoreSchema, {});
  }

  private repairEndpointReferences(store: ProfileStore, harness: HarnessId): boolean {
    let changed = false;
    for (const stored of Object.values(store[harness] ?? {})) {
      if (stored.model_favorite) {
        continue;
      }
      if (!stored.provider_id || !stored.provider_endpoint) {
        continue;
      }
      try {
        const provider = this.vault.get(stored.provider_id);
        if (provider.endpoints.some((endpoint) => endpoint.key === stored.provider_endpoint)) {
          continue;
        }
        const fallback = provider.endpoints[0];
        if (!fallback) {
          continue;
        }
        stored.provider_endpoint = fallback.key;
        stored.base_url = fallback.baseUrl;
        changed = true;
      } catch {
        // A missing provider still degrades to the encrypted cache in resolveKey.
      }
    }
    return changed;
  }

  private toPublic(harness: HarnessId, name: string, profile: StoredProfile): ProfilePublic {
    return {
      harness,
      name,
      modelFavorite: modelFavoriteLinkSchema.safeParse(profile.model_favorite).data,
      ...this.canonicalValues(harness, name, {
        baseUrl: profile.base_url || '',
        model: profile.model || '',
        extras: profile.extras ?? {},
      }),
      notes: profile.notes || '',
      overriddenTargets: Object.keys(profile.overrides ?? {}),
      providerId: profile.provider_id,
      providerEndpoint: profile.provider_endpoint,
      updatedAt: profile.updated_at || '',
    };
  }

  /**
   * The stored values an adapter renders from, with every value that adapter has retired
   * rewritten. Both the decrypted and the published profile go through here, so a probe,
   * a preview and the edit form all read a profile saved before the change the same way.
   */
  private canonicalValues(
    harness: HarnessId,
    name: string,
    values: Pick<AdapterProfile, 'baseUrl' | 'model' | 'extras'>,
  ): Pick<AdapterProfile, 'baseUrl' | 'model' | 'extras'> {
    const canonical = this.adapters.get(harness).canonicalize?.({ name, apiKey: '', ...values });
    return { ...values, ...canonical };
  }

  /**
   * The vault owns the credential when provider_id is set; the inline field is a cache.
   * A referenced entry that vanished degrades to the cache rather than breaking every
   * reader, but the degradation is logged so the drift is visible.
   */
  private resolveKey(stored: StoredProfile): string {
    if (stored.model_favorite && stored.provider_id) {
      return this.vault.decrypt(stored.provider_id);
    }
    if (!stored.provider_id) {
      return this.crypto.decrypt(stored.api_key);
    }
    try {
      return this.vault.decrypt(stored.provider_id);
    } catch {
      this.log.warn(`profile ${stored.provider_id} 引用的 provider 不存在，回退到内联缓存凭据`);
      return this.crypto.decrypt(stored.api_key);
    }
  }

  /**
   * An endpoint reference wins over the profile's own base URL. When the named
   * endpoint is gone from the vault, fall back to the provider's first endpoint;
   * when the provider itself is gone, keep the profile's own value (never throw).
   */
  private resolveBaseUrl(
    fallback: string,
    providerId: string | undefined,
    providerEndpoint: string | undefined,
  ): string {
    if (!providerId || !providerEndpoint) {
      return fallback;
    }
    let entry: ProviderPublic;
    try {
      entry = this.vault.get(providerId);
    } catch {
      this.log.warn(`profile 引用的 provider ${providerId} 不存在，回退到内联 base_url`);
      return fallback;
    }
    const endpoint = entry.endpoints.find((candidate) => candidate.key === providerEndpoint);
    if (endpoint) {
      return endpoint.baseUrl;
    }
    if (entry.endpoints.length > 0) {
      this.log.warn(
        `endpoint ${providerEndpoint} 已不存在，回退到 provider ${providerId} 的首个 endpoint`,
      );
      return entry.endpoints[0]!.baseUrl;
    }
    return fallback;
  }

  private assertName(name: string): void {
    if (!name) {
      throw new HttpError(400, 'name is required', { code: ERROR_CODES.profileNameRequired });
    }
    if (name.includes('/') || name.includes('\\')) {
      throw new HttpError(400, 'name cannot contain slashes', {
        code: ERROR_CODES.profileNameInvalid,
      });
    }
    if (name.length > 120) {
      throw new HttpError(400, 'name is too long', { code: ERROR_CODES.profileNameTooLong });
    }
  }
}
