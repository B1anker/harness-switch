import { createHmac, randomUUID } from 'node:crypto';
import {
  createFavoriteRequestSchema,
  ERROR_CODES,
  type FavoriteInput,
  HARNESS_IDS,
  type HarnessId,
  type ModelFavorite,
  type ModelFavoriteLink,
  syncConnectionProtocols,
  type UpdateFavoriteRequest,
} from '@seaveyon/harness-switch-shared';
import { HttpError } from '../common/errors';
import { createDecorator, inject } from '../di';
import { IAdapterRegistry } from './adapters';
import { IFavoriteBackupService } from './favorite-backup';
import { ILiveWriteService } from './live-write';
import { IModelFavoriteApplyService } from './model-favorite-apply';
import { IModelFavoriteStore } from './model-favorite-store';
import { IProfileService } from './profiles';
import { IToolModelsService } from './tool-models';
import { IVaultService } from './vault';

export type FavoriteReference = {
  harness: HarnessId;
  name: string;
  link: ModelFavoriteLink;
  itemId?: string;
  modelItemId?: string;
};
export type FavoriteCapture = {
  harness: HarnessId;
  name: string;
  sourceFingerprint: string;
  favoriteName: string;
  extractCredential?: boolean;
  linkSource?: boolean;
};
export interface IModelFavoriteService {
  readonly _serviceBrand: undefined;
  list(): Array<ModelFavorite & { references: FavoriteReference[] }>;
  references(id: string): FavoriteReference[];
  create(input: FavoriteInput): ModelFavorite;
  /** `session` ties the overwrite approval record to the caller; absent elsewhere. */
  update(id: string, input: UpdateFavoriteRequest, session?: string): ModelFavorite;
  remove(id: string, revision: number | undefined): void;
  capture(input: FavoriteCapture): ModelFavorite;
  sourceFingerprint(harness: HarnessId, name: string): string;
  detach(harness: HarnessId, name: string, fingerprint: string): void;
  ignoreUpdates(id: string, revision: number): void;
}
export const IModelFavoriteService = createDecorator<IModelFavoriteService>('modelFavoriteService');

@inject(
  IModelFavoriteStore,
  IProfileService,
  IVaultService,
  IAdapterRegistry,
  ILiveWriteService,
  IFavoriteBackupService,
  IToolModelsService,
  IModelFavoriteApplyService,
)
export class ModelFavoriteService implements IModelFavoriteService {
  private readonly sourceSalt = randomUUID();
  declare readonly _serviceBrand: undefined;
  constructor(
    private readonly store: IModelFavoriteStore,
    private readonly profiles: IProfileService,
    private readonly vault: IVaultService,
    private readonly adapters: IAdapterRegistry,
    private readonly liveWrite: ILiveWriteService,
    private readonly backups: IFavoriteBackupService,
    private readonly toolModels: IToolModelsService,
    private readonly apply: IModelFavoriteApplyService,
  ) {}

  list() {
    return this.store
      .list()
      .map((favorite) => ({ ...favorite, references: this.references(favorite.id) }));
  }

  references(id: string): FavoriteReference[] {
    return HARNESS_IDS.flatMap((harness) => [
      ...this.profiles
        .list(harness)
        .flatMap((profile) =>
          profile.modelFavorite?.favoriteId === id && !profile.modelFavorite.collectionOverrides
            ? [{ harness, name: profile.name, link: profile.modelFavorite }]
            : [],
        ),
      ...this.toolModels.collectionProfiles(harness).flatMap((profile) =>
        profile.modelFavorite.favoriteId === id
          ? [
              {
                harness,
                name: profile.name,
                link: profile.modelFavorite,
                itemId: profile.toolModelId,
                modelItemId: profile.toolModelItemId,
              },
            ]
          : [],
      ),
    ]);
  }

  create(input: FavoriteInput): ModelFavorite {
    const parsed = createFavoriteRequestSchema.parse(input);
    this.validateConnections(parsed);
    return this.backups.protect('change', () => this.store.create(parsed), {
      action: 'create',
      name: parsed.name,
    });
  }

  update(id: string, input: UpdateFavoriteRequest, session?: string): ModelFavorite {
    this.store.assertRevision(id, input.expectedRevision);
    const current = this.store.get(id);
    const next = createFavoriteRequestSchema.parse({ ...current, ...input });
    this.validateConnections(next);
    if (input.overwriteApprovalId || input.connectionRemaps?.length) {
      return this.updateOverwrite(id, current, next, input, session);
    }
    const prepared = this.apply.prepareRegularUpdate(current, next);
    this.validateConnections(prepared.resolved);
    return this.commitUpdate(current, input.expectedRevision, prepared);
  }

  remove(id: string, revision: number | undefined): void {
    this.store.assertRevision(id, revision);
    // Renderable references alone are not enough: a Pi model whose source moved cannot be
    // rebuilt, so it leaves every listing, yet its native slot still belongs to this template.
    if (this.references(id).length || this.toolModels.appliedFavoriteReferences(id).length) {
      throw new HttpError(409, ERROR_CODES.favoriteInUse, { code: ERROR_CODES.favoriteInUse });
    }
    const name = this.store.get(id).name;
    this.backups.protect(
      'change',
      () => {
        // A template only a draft still names goes first, so the remaining items stay
        // applicable instead of failing every preview on a source that no longer exists.
        this.toolModels.dropFavoriteSources(id);
        this.store.remove(id, revision);
      },
      { action: 'delete', name },
    );
  }

  /**
   * The overwrite confirm: the preview record proves the decisions and the live state
   * match what was shown, then the template, the link retargets and the scoped
   * tool-models draft retargets commit in one transaction. Field updates to the linked
   * profiles are NOT part of this — they follow through the normal plan/apply chain,
   * where each configuration applies atomically with its own receipt.
   */
  private updateOverwrite(
    id: string,
    current: ModelFavorite,
    next: FavoriteInput,
    input: UpdateFavoriteRequest,
    session: string | undefined,
  ): ModelFavorite {
    if (!session || !input.overwriteApprovalId) {
      throw new HttpError(409, ERROR_CODES.favoritePlanStale, {
        code: ERROR_CODES.favoritePlanStale,
      });
    }
    const prepared = this.apply.prepareOverwriteCommit({
      approvalId: input.overwriteApprovalId,
      remaps: input.connectionRemaps,
      favoriteId: id,
      expectedRevision: input.expectedRevision,
      next,
      session,
    });
    const updated = this.commitUpdate(current, input.expectedRevision, prepared);
    this.apply.consumeOverwrite(input.overwriteApprovalId);
    return updated;
  }

  private commitUpdate(
    current: ModelFavorite,
    revision: number | undefined,
    prepared: ReturnType<IModelFavoriteApplyService['prepareRegularUpdate']>,
  ): ModelFavorite {
    return this.backups.protect(
      'change',
      () =>
        this.liveWrite.transaction(
          {
            kind: 'favorite-apply',
            harness: prepared.remaps[0]?.harness ?? 'claude',
            profile: current.name,
            writes: [],
            metadata: [
              'favorites',
              'profiles',
              ...(prepared.toolModelsTouched ? (['toolModels'] as const) : []),
            ],
          },
          () => {
            // Synchronize bindings before the template store replaces its connections.
            this.toolModels.remapFavoriteConnectionsScoped(
              current.id,
              prepared.resolved,
              prepared.toolModelEntries,
            );
            const saved = this.store.update(current.id, prepared.resolved, revision);
            for (const remap of prepared.remaps) {
              if (remap.profile === undefined) {
                continue;
              }
              const link = this.profiles.get(remap.harness, remap.profile)?.modelFavorite;
              if (link) {
                this.profiles.setFavoriteLink(remap.harness, remap.profile, {
                  ...link,
                  connectionId: remap.connectionId,
                });
              }
            }
            return saved;
          },
        ),
      { action: 'update', name: current.name },
    );
  }

  sourceFingerprint(harness: HarnessId, name: string): string {
    const profile = this.profiles.get(harness, name);
    if (!profile) {
      throw new HttpError(404, ERROR_CODES.profileNotFound, { code: ERROR_CODES.profileNotFound });
    }
    return createHmac('sha256', this.sourceSalt)
      .update(this.profiles.fingerprint(harness, name))
      .digest('hex');
  }

  capture(input: FavoriteCapture): ModelFavorite {
    if (this.sourceFingerprint(input.harness, input.name) !== input.sourceFingerprint) {
      throw new HttpError(409, ERROR_CODES.favoritePlanStale, {
        code: ERROR_CODES.favoritePlanStale,
      });
    }
    const source = this.profiles.get(input.harness, input.name)!;
    if (source.overriddenTargets.length || source.modelFavorite) {
      throw new HttpError(409, ERROR_CODES.favoriteRawOverrideConflict, {
        code: ERROR_CODES.favoriteRawOverrideConflict,
      });
    }
    const decrypted = this.profiles.decrypt(input.harness, input.name);
    const adapter = this.adapters.get(input.harness);
    const extracted = adapter.extractFavorite(decrypted);
    if (!source.providerId && !input.extractCredential) {
      throw new HttpError(409, ERROR_CODES.favoriteCredentialConsentRequired, {
        code: ERROR_CODES.favoriteCredentialConsentRequired,
      });
    }
    // All mutations are synchronous and journaled together; no native files are targets.
    return this.backups.protect(
      'change',
      () =>
        this.liveWrite.transaction(
          {
            kind: 'favorite-capture',
            harness: input.harness,
            profile: input.name,
            writes: [],
            metadata: ['profiles', 'vault', 'favorites'],
          },
          () => {
            const provider = source.providerId
              ? this.vault.get(source.providerId)
              : this.vault.create({
                  name: input.favoriteName,
                  apiKey: decrypted.apiKey,
                  endpoints: [{ key: 'api', baseUrl: decrypted.baseUrl }],
                });
            const endpointKey =
              source.providerEndpoint ??
              provider.endpoints.find((endpoint) => endpoint.baseUrl === decrypted.baseUrl)?.key;
            if (!endpointKey) {
              throw new HttpError(409, ERROR_CODES.favoriteEndpointMissing, {
                code: ERROR_CODES.favoriteEndpointMissing,
              });
            }
            if (!source.providerId || !source.providerEndpoint) {
              this.profiles.upsert(
                input.harness,
                { name: input.name, providerId: provider.id, providerEndpoint: endpointKey },
                false,
              );
            }
            const favorite = this.create({
              name: input.favoriteName,
              notes: '',
              defaults: extracted.defaults,
              preferences: extracted.preferences,
              connections: [
                {
                  id: randomUUID(),
                  label: provider.name,
                  providerId: provider.id,
                  endpointKey,
                  ...syncConnectionProtocols([extracted.protocol]),
                  requestModelId: extracted.requestModelId,
                  factOverrides: {},
                  preferenceOverrides: {},
                },
              ],
            });
            if (input.linkSource) {
              const connection = favorite.connections[0]!;
              const projection = adapter.projectFavorite(favorite, connection);
              const current = this.profiles.get(input.harness, input.name)!;
              const baseline = {
                ...projection.projection,
                model: current.model,
                providerId: current.providerId ?? '',
                providerEndpoint: current.providerEndpoint ?? '',
                extras: Object.fromEntries(
                  Object.keys(projection.projection.extras).map((key) => [
                    key,
                    current.extras[key] ?? null,
                  ]),
                ),
              };
              this.profiles.setFavoriteLink(input.harness, input.name, {
                favoriteId: favorite.id,
                connectionId: connection.id,
                appliedRevision: favorite.revision,
                projectionVersion: projection.projectionVersion,
                baseline,
              });
            }
            return favorite;
          },
        ),
      { action: 'capture', name: input.favoriteName, tools: [input.harness] },
    );
  }

  detach(harness: HarnessId, name: string, fingerprint: string): void {
    if (this.sourceFingerprint(harness, name) !== fingerprint) {
      throw new HttpError(409, ERROR_CODES.favoritePlanStale, {
        code: ERROR_CODES.favoritePlanStale,
      });
    }
    this.backups.protect('change', () => this.profiles.setFavoriteLink(harness, name, undefined), {
      action: 'detach',
      name,
      tools: [harness],
    });
  }

  ignoreUpdates(id: string, revision: number): void {
    const favorite = this.store.get(id);
    if (favorite.revision !== revision) {
      throw new HttpError(409, ERROR_CODES.favoritePlanStale, {
        code: ERROR_CODES.favoritePlanStale,
      });
    }
    this.backups.protect('change', () => {
      for (const ref of this.references(id)) {
        if (ref.itemId) {
          continue;
        }
        this.profiles.setFavoriteLink(ref.harness, ref.name, {
          ...ref.link,
          ignoredRevision: revision,
        });
      }
    });
  }

  private validateConnections(input: FavoriteInput): void {
    for (const connection of input.connections) {
      const provider = this.vault.get(connection.providerId);
      if (!provider.endpoints.some((endpoint) => endpoint.key === connection.endpointKey)) {
        throw new HttpError(409, ERROR_CODES.favoriteEndpointMissing, {
          code: ERROR_CODES.favoriteEndpointMissing,
        });
      }
    }
  }
}
