import { createHash, randomUUID } from 'node:crypto';
import { resolve as resolvePath } from 'node:path';
import {
  createFavoriteRequestSchema,
  ERROR_CODES,
  type FavoriteConnection,
  type FavoriteInput,
  type HarnessId,
  type ModelFavoriteLink,
  modelFavoriteLinkSchema,
  type OverwritePreview,
  type ProfilePublic,
  pickProtocolForHarness,
  resolveConnectionForHarness,
  resolveFavoriteForHarness,
  synchronizeToolModelDraft,
  type ToolModelItem,
  type ToolModelsHarness,
  type ToolModelsPreview,
  type ToolModelsRequest,
  type ToolModelsState,
  toolModelDraftSchema,
  toolModelItemSchema,
  toolModelsHarnessSchema,
  toolModelsRequestSchema,
} from '@seaveyon/harness-switch-shared';
import { z } from 'zod';
import { HttpError } from '../common/errors';
import { createDecorator, inject } from '../di';
import { IActivationStore } from './activation-store';
import { type AdapterProfile, type CurrentFiles, IAdapterRegistry } from './adapters';
import { encodePiLiteralCredential, piCurrentDefault } from './adapters/pi-collection';
import { slugify } from './adapters/serialize';
import { IEnvironmentService } from './environment';
import { IFileService } from './files';
import { ILiveWriteService, type PlannedWrite } from './live-write';
import { ILogService } from './log';
import { favoriteNativePreview, nativeSecretValues } from './model-favorite-preview';
import { IModelFavoriteStore } from './model-favorite-store';
import { type DecryptedProfile, IProfileService, type ProfileInput } from './profiles';
import { IVaultService } from './vault';

const appliedSnapshotSchema = z.object({
  baseUrl: z.string(),
  model: z.string(),
  extras: z.record(z.string(), z.string()),
});
/**
 * Where the key of an applied model comes from, so a later render or revoke can rebuild
 * it after the draft moved on. The reference is an id, never the key itself, and nothing
 * about the key is frozen with it: whether a profile's key is a Vault literal or the
 * user's own Pi string is read from the profile at render time.
 */
const credentialReferenceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('profile'), name: z.string().min(1).max(120) }),
  z.object({ kind: z.literal('vault'), providerId: z.string().min(1) }),
]);
const nativeKeySchema = z.object({ providerId: z.string().min(1), modelId: z.string().min(1) });
const appliedSchema = z.object({
  id: z.uuid(),
  profile: z.string().min(1).max(120),
  item: toolModelItemSchema.optional(),
  /** Native `(provider, model)` the item was last written under. */
  native: nativeKeySchema.optional(),
  /** Last applied native identity, without credentials, used to revoke stale slots. */
  snapshot: appliedSnapshotSchema.optional(),
  credential: credentialReferenceSchema.optional(),
  input: z
    .object({ providerId: z.string().min(1), providerEndpoint: z.string().min(1) })
    .optional(),
  link: modelFavoriteLinkSchema.optional(),
});
const stateSchema = z.object({
  revision: z.number().int().nonnegative(),
  draft: toolModelDraftSchema,
  applied: z.array(appliedSchema).max(50),
  /** Target directory an applied Pi collection belongs to; another directory may not touch it. */
  targetDir: z.string().min(1).optional(),
  appliedDefaultItemId: z.uuid().nullable().optional(),
});
const storeSchema = z
  .object({
    version: z.literal(1),
    collections: z.partialRecord(toolModelsHarnessSchema, stateSchema),
  })
  .superRefine((store, context) => {
    // An applied Pi entry without its native key could not be revoked safely; refuse to guess.
    const pi = store.collections.pi;
    if (pi?.applied.some((entry) => !entry.native || !entry.snapshot || !entry.item)) {
      context.addIssue({ code: 'custom', message: ERROR_CODES.toolModelsInvalid });
    }
  });
type AppliedEntry = z.infer<typeof appliedSchema>;
type CredentialReference = z.infer<typeof credentialReferenceSchema>;
type PiNativeKey = z.infer<typeof nativeKeySchema>;
type StoredState = {
  revision: number;
  draft: ToolModelsRequest['draft'];
  applied: AppliedEntry[];
  targetDir?: string;
  appliedDefaultItemId?: string | null;
};
type Model = {
  item: ToolModelItem;
  profile: AdapterProfile;
  credential?: CredentialReference;
  input?: ProfileInput;
  link?: ModelFavoriteLink;
  summary: ToolModelsPreview['items'][number];
};
export type CollectionModelProfile = DecryptedProfile & {
  /** Model item identity, used only when registering native model choices. */
  toolModelId: string;
  modelFavorite: ModelFavoriteLink;
  providerId: string;
  providerEndpoint: string;
};
export type CollectionProfile = Omit<CollectionModelProfile, 'toolModelId'> &
  Pick<ProfilePublic, 'harness' | 'notes' | 'overriddenTargets' | 'updatedAt'> & {
    /** Stable Harness × template binding identity. */
    toolModelId: string;
    toolModelItemId: string;
    toolModelOptions: Array<{
      id: string;
      name: string;
      model: string;
      baseUrl: string;
      providerId: string;
      providerEndpoint: string;
    }>;
  };
type Plan = {
  user: string;
  session: string;
  expires: number;
  fingerprint: string;
  harness: ToolModelsHarness;
  request: ToolModelsRequest;
  models: Model[];
  writes: PlannedWrite[];
  preview: ToolModelsPreview;
  completed?: ToolModelsState;
};
export type ToolModelRemap = { harness: ToolModelsHarness; itemId: string; connectionId: string };

export interface IToolModelsService {
  readonly _serviceBrand: undefined;
  get(harness: ToolModelsHarness): ToolModelsState;
  save(harness: ToolModelsHarness, request: ToolModelsRequest): ToolModelsState;
  preview(
    harness: ToolModelsHarness,
    request: ToolModelsRequest,
    session: string,
  ): ToolModelsPreview;
  apply(harness: ToolModelsHarness, planId: string, session: string): ToolModelsState;
  /** Native model choices, kept separate from the single user-facing binding profile. */
  collectionModelProfiles(harness: HarnessId): CollectionModelProfile[];
  /**
   * The applied models of a Pi collection, standalone profile sources included. Only
   * Pi registers models that share one provider's routing, so the others list none.
   */
  collectionNativeProfiles(harness: HarnessId): Array<{ itemId: string; profile: AdapterProfile }>;
  collectionNativeProfile(
    harness: HarnessId,
    itemId: string,
  ): { itemId: string; profile: AdapterProfile } | undefined;
  /** Refuse native operations when an applied Pi collection belongs to another target directory. */
  assertCollectionScope(harness: HarnessId): void;
  /**
   * Refuse to re-render a Pi collection while an applied model cannot be tied to the
   * route it was applied on. Nothing is written; the collection has to be previewed and
   * applied again, or the model revoked, before activation, reapply or a launch proceeds.
   */
  assertCollectionRebuildable(harness: HarnessId): void;
  /**
   * Draft items sourcing a deleted template are dropped so the rest of the draft stays
   * applicable. Applied items never reference a deletable template.
   */
  dropFavoriteSources(favoriteId: string): void;
  /** Persist the selected applied Pi item as the collection default, leaving the draft and its revision alone. */
  commitAppliedDefault(harness: HarnessId, itemId: string): void;
  /** One virtual profile per Harness × template binding. */
  collectionProfiles(harness: HarnessId): CollectionProfile[];
  collectionProfile(
    harness: HarnessId,
    reference: { name?: string; itemId?: string; modelItemId?: string },
  ): CollectionProfile | undefined;
  /** Legacy active.json migration through the last applied item/profile mapping. */
  collectionItemId(harness: HarnessId, profile: string): string | undefined;
  /** True when a draft or applied item of any collection still names this ordinary profile. */
  profileReferenced(harness: HarnessId, profile: string): boolean;
  /** Draft items sourcing the favorite, with the applied display name each one owns. */
  favoriteDraftItems(favoriteId: string): Array<{
    harness: ToolModelsHarness;
    itemId: string;
    favoriteId: string;
    connectionId: string;
    profile: string | undefined;
  }>;
  /**
   * Applied collection entries still owned by the template, read from the persisted
   * ownership rather than from what can be rendered today. A model whose source moved
   * cannot be rebuilt and drops out of every render, yet the template it was applied
   * from is still what its native slot points at, so that template is in use.
   */
  appliedFavoriteReferences(favoriteId: string): Array<{
    harness: ToolModelsHarness;
    itemId: string;
    profile: string;
  }>;
  checkFavoriteRemaps(
    favoriteId: string,
    resolved: FavoriteInput,
    entries: ToolModelRemap[],
  ): OverwritePreview['blockers'];
  /** Synchronize each Harness with its template selection and retarget equivalent copies. */
  remapFavoriteConnectionsScoped(
    favoriteId: string,
    resolved: FavoriteInput,
    entries: readonly ToolModelRemap[],
  ): void;
}
export const IToolModelsService = createDecorator<IToolModelsService>('toolModelsService');

@inject(
  IEnvironmentService,
  IFileService,
  IProfileService,
  IModelFavoriteStore,
  IVaultService,
  IAdapterRegistry,
  IActivationStore,
  ILiveWriteService,
  ILogService,
)
export class ToolModelsService implements IToolModelsService {
  declare readonly _serviceBrand: undefined;
  private readonly plans = new Map<string, Plan>();
  constructor(
    private readonly environment: IEnvironmentService,
    private readonly files: IFileService,
    private readonly profiles: IProfileService,
    private readonly favorites: IModelFavoriteStore,
    private readonly vault: IVaultService,
    private readonly adapters: IAdapterRegistry,
    private readonly activation: IActivationStore,
    private readonly liveWrite: ILiveWriteService,
    private readonly log: ILogService,
  ) {}

  get(harness: ToolModelsHarness): ToolModelsState {
    const stored = this.read().collections[harness];
    if (stored) {
      return {
        ...this.publicState(harness, stored),
        nativeStatus: this.nativeStatus(harness, stored),
      };
    }
    const active = this.activation.get(harness);
    // A Pi collection starts empty: its items are chosen, not inherited from an ordinary profile.
    const profile =
      harness !== 'pi' && active && !active.official && !active.tool_model_id
        ? this.profiles.get(harness, active.name)
        : undefined;
    const id = profile ? stableUuid(`${harness}/${profile.name}`) : undefined;
    const empty: ToolModelsState = {
      revision: 0,
      draft: {
        items:
          profile && id
            ? [
                {
                  id,
                  source: { kind: 'profile', name: profile.name },
                  factOverrides: {},
                  preferenceOverrides: {},
                },
              ]
            : [],
        defaultItemId: null,
      },
      applied: profile && id ? [{ id, profile: profile.name }] : [],
    };
    if (harness !== 'pi') {
      return empty;
    }
    const currentDefault = piCurrentDefault(this.currentPiFiles(), []);
    return {
      ...empty,
      appliedDefaultItemId: null,
      currentDefault,
      nativeStatus: currentDefault.kind === 'invalid' ? 'invalid' : 'unknown',
    };
  }

  save(harness: ToolModelsHarness, request: ToolModelsRequest): ToolModelsState {
    const parsed = toolModelsRequestSchema.parse(request);
    this.assertRequiredDefault(harness, parsed);
    const state = this.compare(harness, parsed.expectedRevision);
    this.resolve(harness, parsed, state);
    const next = { ...state, revision: state.revision + 1, draft: parsed.draft };
    this.liveWrite.transaction(
      { kind: 'favorite-apply', harness, profile: harness, writes: [], metadata: ['toolModels'] },
      () => this.write(harness, next),
    );
    return this.get(harness);
  }

  preview(
    harness: ToolModelsHarness,
    input: ToolModelsRequest,
    session: string,
  ): ToolModelsPreview {
    const request = toolModelsRequestSchema.parse(input);
    this.assertRequiredDefault(harness, request);
    const state = this.compare(harness, request.expectedRevision);
    const models = this.resolve(harness, request, state);
    if (harness === 'pi') {
      return this.previewPi(request, state, models, session);
    }
    return this.previewCollection(harness, request, state, models, session);
  }

  private previewCollection(
    harness: ToolModelsHarness,
    request: ToolModelsRequest,
    state: StoredState,
    models: Model[],
    session: string,
  ): ToolModelsPreview {
    const adapter = this.adapters.get(harness);
    const current = this.readCurrent(harness);
    let rendered = { ...current };
    const removed = state.applied.filter((entry) => {
      const next = models.find((model) => model.item.id === entry.id);
      if (!next) {
        return true;
      }
      const previous = this.appliedProfile(harness, state, entry);
      return (
        previous !== undefined &&
        (previous.model !== next.profile.model ||
          previous.extras.providerId !== next.profile.extras.providerId)
      );
    });
    const active = this.activation.get(harness);
    const activeRemoved = removed.some(
      (entry) =>
        entry.id === active?.tool_model_item_id ||
        entry.id === active?.tool_model_id ||
        (!active?.tool_model_id && entry.profile === active?.name),
    );
    if (!request.draft.defaultItemId && activeRemoved) {
      throw failure(ERROR_CODES.toolModelsDefaultRequired);
    }
    for (const entry of removed) {
      const profile = this.appliedProfile(harness, state, entry);
      if (!profile) {
        continue;
      }
      // An external CLI may have selected a different default since our last activation.
      const detected = adapter.detect?.(rendered) ?? [];
      if (
        !request.draft.defaultItemId &&
        detected.some(
          (candidate) =>
            candidate.active &&
            candidate.extras.providerId === profile.extras.providerId &&
            candidate.model === profile.model,
        )
      ) {
        throw failure(ERROR_CODES.toolModelsDefaultRequired);
      }
      rendered = { ...rendered, ...adapter.revoke!(profile, rendered) };
    }
    for (const model of models) {
      rendered = {
        ...rendered,
        ...(adapter.renderCollectionModel ?? adapter.renderAvailable)!.call(
          adapter,
          model.profile,
          rendered,
        ),
      };
    }
    const selected = models.find((model) => model.item.id === request.draft.defaultItemId);
    if (selected) {
      rendered = { ...rendered, ...adapter.render(selected.profile, rendered) };
    }
    const writes = adapter
      .targets()
      .flatMap((target): PlannedWrite[] =>
        rendered[target.key] === undefined
          ? []
          : [{ ...target, content: rendered[target.key]!, secret: true }],
      );
    const previousProfiles = state.applied.flatMap((entry) => {
      const profile = this.appliedProfile(harness, state, entry);
      return profile ? [profile] : [];
    });
    const secrets = [
      ...models.map((model) => model.profile.apiKey),
      ...previousProfiles.map((profile) => profile.apiKey),
      ...this.vault.credentialsForRedaction(),
      ...nativeSecretValues(Object.values(current)),
    ];
    const preview: ToolModelsPreview = {
      id: randomUUID(),
      items: models.map((model) => model.summary),
      removed: removed.map((entry) => entry.profile),
      defaultItemId: request.draft.defaultItemId,
      files: this.redactedFiles(writes, current, secrets),
    };
    this.storePlan(harness, request, models, writes, preview, session);
    return preview;
  }

  /**
   * Pi registers the whole collection at once, so one merge produces both files and the
   * preview only redacts them. The default action tells the user what happens to the
   * tool's startup choice when the draft names none.
   */
  private previewPi(
    request: ToolModelsRequest,
    state: StoredState,
    models: Model[],
    session: string,
  ): ToolModelsPreview {
    const adapter = this.adapters.get('pi');
    if (!adapter.renderToolModels) {
      throw failure(ERROR_CODES.toolModelsConflict);
    }
    this.assertPiScope(state);
    this.assertPiProfileCollisions(models);
    const current = this.currentPiFiles();
    const previous = this.appliedKeys(state);
    const rendered = adapter.renderToolModels(
      { models: this.asNative(models), previous, defaultItemId: request.draft.defaultItemId },
      current,
    );
    const beforeDefault = piCurrentDefault(current, previous);
    const afterDefault = piCurrentDefault({ ...current, ...rendered }, this.modelKeys(models));
    const active = this.activation.get('pi');
    const activeRemoved = state.applied.some(
      (entry) =>
        !models.some((model) => model.item.id === entry.id) &&
        (entry.id === active?.tool_model_item_id || entry.id === active?.tool_model_id),
    );
    // Dropping the model the tool starts on needs an explicit replacement, unless the
    // draft is empty, in which case the pointer is cleared deliberately.
    if (
      models.length > 0 &&
      !request.draft.defaultItemId &&
      (activeRemoved || (beforeDefault.kind === 'collection' && afterDefault.kind === 'none'))
    ) {
      throw failure(ERROR_CODES.toolModelsDefaultRequired);
    }
    const defaultAction = request.draft.defaultItemId
      ? 'select'
      : beforeDefault.kind === 'collection' && afterDefault.kind === 'none'
        ? 'clear'
        : 'preserve';
    // auth.json stays read-only: a collection never writes, restores or previews it.
    const writes = adapter
      .targets()
      .flatMap((target): PlannedWrite[] =>
        rendered[target.key] === undefined || target.key === 'auth'
          ? []
          : [{ ...target, content: rendered[target.key]!, secret: true }],
      );
    const removed = state.applied.filter((entry) => {
      const next = models.find((model) => model.item.id === entry.id);
      return (
        !next ||
        !entry.native ||
        next.profile.model !== entry.native.modelId ||
        next.profile.extras.providerId !== entry.native.providerId
      );
    });
    const secrets = [
      ...models.map((model) => model.profile.apiKey),
      ...state.applied.flatMap((entry) => {
        const profile = this.appliedProfile('pi', state, entry);
        return profile?.apiKey ? [profile.apiKey] : [];
      }),
      ...this.vault.credentialsForRedaction(),
      ...nativeSecretValues(Object.values(current)),
    ];
    const preview: ToolModelsPreview = {
      id: randomUUID(),
      items: models.map((model) => model.summary),
      removed: removed.map((entry) => entry.profile),
      defaultItemId: request.draft.defaultItemId,
      defaultAction,
      files: this.redactedFiles(writes, current, secrets),
    };
    this.storePlan('pi', request, models, writes, preview, session);
    return preview;
  }

  private redactedFiles(
    writes: PlannedWrite[],
    current: CurrentFiles,
    secrets: string[],
  ): ToolModelsPreview['files'] {
    // A credentials file is all secret whatever its field names; the rest is masked by
    // known values and credential field names.
    return writes.map((write) => ({
      key: write.key,
      changed: write.content !== current[write.key],
      before:
        favoriteNativePreview(
          write.format,
          current[write.key],
          secrets,
          write.key === 'credentials',
        ) ?? '',
      after:
        favoriteNativePreview(write.format, write.content, secrets, write.key === 'credentials') ??
        '',
    }));
  }

  private storePlan(
    harness: ToolModelsHarness,
    request: ToolModelsRequest,
    models: Model[],
    writes: PlannedWrite[],
    preview: ToolModelsPreview,
    session: string,
  ): void {
    for (const [id, existing] of this.plans) {
      if (existing.expires < Date.now()) {
        this.plans.delete(id);
      }
    }
    if (this.plans.size >= 1000) {
      throw failure(ERROR_CODES.favoriteLimitReached);
    }
    this.plans.set(preview.id, {
      user: this.environment.dataDir,
      session,
      expires: Date.now() + 600000,
      fingerprint: this.fingerprint(harness),
      harness,
      request,
      models,
      writes,
      preview,
    });
  }

  private assertPiScope(state: StoredState): void {
    if (
      state.applied.length > 0 &&
      state.targetDir &&
      resolvePath(state.targetDir) !== resolvePath(this.environment.harnessHomes.piAgent)
    ) {
      throw failure(ERROR_CODES.toolModelsConflict);
    }
  }

  assertCollectionScope(harness: HarnessId): void {
    if (harness !== 'pi') {
      return;
    }
    const state = this.read().collections.pi;
    if (state) {
      this.assertPiScope(state);
    }
  }

  assertCollectionRebuildable(harness: HarnessId): void {
    if (harness !== 'pi') {
      return;
    }
    const state = this.read().collections.pi;
    // Every Pi render re-merges the whole collection, so one model without a key tied to
    // its applied route holds up activation, reapply and launches alike.
    const missing = state?.applied.find((entry) => !this.appliedPiModel(state, entry));
    if (state && missing) {
      throw new HttpError(409, ERROR_CODES.toolModelsSourceChanged, {
        code: ERROR_CODES.toolModelsSourceChanged,
        params: { profile: missing.profile },
      });
    }
  }

  commitAppliedDefault(harness: HarnessId, itemId: string): void {
    if (harness !== 'pi') {
      return;
    }
    const state = this.read().collections.pi;
    if (!state || !state.applied.some((entry) => entry.id === itemId)) {
      throw failure(ERROR_CODES.toolModelsConflict);
    }
    this.assertPiScope(state);
    this.write('pi', { ...state, appliedDefaultItemId: itemId });
  }

  private assertRequiredDefault(harness: ToolModelsHarness, request: ToolModelsRequest): void {
    // Kimi and DSH may keep the tool's own default; Pi's startup choice is part of the collection.
    if (harness === 'pi' && request.draft.items.length > 0 && !request.draft.defaultItemId) {
      throw failure(ERROR_CODES.toolModelsDefaultRequired);
    }
  }

  private assertPiProfileCollisions(models: Model[]): void {
    const collectionIds = new Set(models.map((model) => model.profile.extras.providerId));
    for (const profile of this.profiles.peek('pi')) {
      const id = slugify(profile.extras.providerId || profile.name, 'provider');
      if (collectionIds.has(id)) {
        throw failure(ERROR_CODES.toolModelsConflict);
      }
    }
  }

  collectionModelProfiles(harness: HarnessId): CollectionModelProfile[] {
    return this.collectionModels(harness)
      .filter((model) => model.link && model.input)
      .map((model) => this.asCollectionModel(model));
  }

  collectionNativeProfiles(harness: HarnessId): Array<{ itemId: string; profile: AdapterProfile }> {
    if (harness !== 'pi') {
      return [];
    }
    return this.collectionModels('pi').map((model) => ({
      itemId: model.item.id,
      profile: model.profile,
    }));
  }

  collectionNativeProfile(harness: HarnessId, itemId: string) {
    return this.collectionNativeProfiles(harness).find((entry) => entry.itemId === itemId);
  }

  collectionProfiles(harness: HarnessId): CollectionProfile[] {
    const models = this.collectionModels(harness);
    return this.collectionBindings(harness, models);
  }

  collectionProfile(
    harness: HarnessId,
    reference: { name?: string; itemId?: string; modelItemId?: string },
  ): CollectionProfile | undefined {
    const models = this.collectionModels(harness);
    const legacy = reference.name
      ? models.find((model) => model.profile.name === reference.name)
      : undefined;
    const itemId =
      reference.modelItemId ??
      (reference.itemId && models.some((model) => model.item.id === reference.itemId)
        ? reference.itemId
        : legacy?.item.id);
    return this.collectionBindings(harness, models, itemId).find(
      (profile) =>
        (reference.itemId !== undefined &&
          (profile.toolModelId === reference.itemId ||
            profile.toolModelOptions.some((option) => option.id === reference.itemId))) ||
        (reference.name !== undefined &&
          (profile.name === reference.name || profile.toolModelId === legacy?.link?.favoriteId)),
    );
  }

  profileReferenced(harness: HarnessId, profile: string): boolean {
    const parsed = toolModelsHarnessSchema.safeParse(harness);
    if (!parsed.success) {
      return false;
    }
    const state = this.read().collections[parsed.data];
    return Boolean(
      state?.draft.items.some(
        (item) => item.source.kind === 'profile' && item.source.name === profile,
      ) ||
        state?.applied.some(
          (entry) => entry.item?.source.kind === 'profile' && entry.item.source.name === profile,
        ),
    );
  }

  collectionItemId(harness: HarnessId, profile: string): string | undefined {
    const parsed = toolModelsHarnessSchema.safeParse(harness);
    if (!parsed.success) {
      return undefined;
    }
    const state = this.read().collections[parsed.data];
    if (!state) {
      return undefined;
    }
    const legacy = state.applied.find((entry) => {
      const item = state.draft.items.find((candidate) => candidate.id === entry.id);
      return entry.profile === profile && item?.source.kind === 'favorite';
    })?.id;
    return legacy ?? this.collectionProfile(harness, { name: profile })?.toolModelItemId;
  }

  /** Pi lists what was applied; the others resolve the draft, as they always did. */
  private collectionModels(harness: HarnessId): Model[] {
    const parsed = toolModelsHarnessSchema.safeParse(harness);
    if (!parsed.success) {
      return [];
    }
    const collectionHarness = parsed.data;
    const state = this.read().collections[collectionHarness];
    if (!state) {
      return [];
    }
    if (collectionHarness === 'pi') {
      return state.applied.flatMap((entry) => {
        const model = this.appliedPiModel(state, entry);
        return model ? [model] : [];
      });
    }
    const items = state.draft.items.filter((item) => item.source.kind === 'favorite');
    const request = {
      expectedRevision: state.revision,
      draft: { items, defaultItemId: state.draft.defaultItemId },
    };
    return this.resolve(collectionHarness, request, state).filter(
      (model) => model.item.source.kind === 'favorite' && model.link && model.input,
    );
  }

  private appliedPiModel(state: StoredState, entry: AppliedEntry): Model | undefined {
    if (!entry.item || !entry.native || !entry.snapshot) {
      return undefined;
    }
    const profile = this.appliedProfile('pi', state, entry);
    if (!profile) {
      return undefined;
    }
    const credential = this.credentialReference(entry);
    const input: ProfileInput | undefined =
      entry.input && credential?.kind === 'vault'
        ? {
            name: entry.profile,
            baseUrl: profile.baseUrl,
            model: profile.model,
            extras: profile.extras,
            providerId: credential.providerId,
            providerEndpoint: entry.input.providerEndpoint,
          }
        : undefined;
    const source = entry.item.source;
    const link: ModelFavoriteLink | undefined =
      entry.link ??
      (source.kind === 'favorite' && input?.providerId && input.providerEndpoint
        ? {
            favoriteId: source.favoriteId,
            connectionId: source.connectionId,
            appliedRevision: 1,
            projectionVersion: 1,
            baseline: {
              harness: 'pi',
              model: profile.model,
              providerId: input.providerId,
              providerEndpoint: input.providerEndpoint,
              extras: {},
            },
            collectionOverrides: {
              factOverrides: entry.item.factOverrides,
              preferenceOverrides: entry.item.preferenceOverrides,
            },
          }
        : undefined);
    return {
      item: entry.item,
      profile,
      credential,
      input,
      link,
      summary: {
        id: entry.id,
        name: entry.profile,
        model: profile.model,
        connection: profile.baseUrl,
        warnings: [],
        notRepresented: [],
      },
    };
  }

  private asCollectionModel(model: Model): CollectionModelProfile {
    return {
      ...model.profile,
      overrides: {},
      toolModelId: model.item.id,
      modelFavorite: model.link!,
      providerId: model.input!.providerId!,
      providerEndpoint: model.input!.providerEndpoint!,
    };
  }

  private collectionBindings(
    harness: HarnessId,
    models: Model[],
    modelItemId?: string,
  ): CollectionProfile[] {
    const groups = new Map<string, Model[]>();
    for (const model of models) {
      if (!model.link || !model.input) {
        continue;
      }
      const favoriteId = model.link.favoriteId;
      const group = groups.get(favoriteId) ?? [];
      group.push(model);
      groups.set(favoriteId, group);
    }
    const parsed = toolModelsHarnessSchema.safeParse(harness);
    // Pi follows the last applied default; a draft that was never applied moves nothing.
    const defaultItemId = parsed.success
      ? parsed.data === 'pi'
        ? this.read().collections[parsed.data]?.appliedDefaultItemId
        : this.read().collections[parsed.data]?.draft.defaultItemId
      : undefined;
    const active = this.activation.get(harness);
    const activeItemId = active?.tool_model_item_id ?? active?.tool_model_id;
    const names = new Set<string>();
    return [...groups].flatMap(([favoriteId, entries]): CollectionProfile[] => {
      const selected = modelItemId
        ? entries.find((model) => model.item.id === modelItemId)
        : (entries.find((model) => model.item.id === activeItemId) ??
          entries.find((model) => model.item.id === defaultItemId) ??
          entries[0]);
      if (!selected) {
        return [];
      }
      const favorite = this.favorites.get(favoriteId);
      const baseName = favorite.name.replace(/[\\/]/g, '-').slice(0, 120);
      let name = baseName;
      let suffix = 2;
      while (names.has(name)) {
        const tail = ` · ${suffix++}`;
        name = `${baseName.slice(0, 120 - tail.length)}${tail}`;
      }
      names.add(name);
      return [
        {
          ...this.asCollectionModel(selected),
          harness,
          name,
          notes: '',
          overriddenTargets: [],
          updatedAt: '',
          toolModelId: favoriteId,
          toolModelItemId: selected.item.id,
          toolModelOptions: entries.map((model) => ({
            id: model.item.id,
            name: model.profile.name,
            model: model.profile.model,
            baseUrl: model.profile.baseUrl,
            providerId: model.input!.providerId!,
            providerEndpoint: model.input!.providerEndpoint!,
          })),
        },
      ];
    });
  }

  favoriteDraftItems(favoriteId: string) {
    const store = this.read();
    return toolModelsHarnessSchema.options.flatMap((harness) => {
      const state = store.collections[harness];
      return (state?.draft.items ?? [])
        .filter((item) => item.source.kind === 'favorite' && item.source.favoriteId === favoriteId)
        .map((item) => ({
          harness,
          itemId: item.id,
          favoriteId,
          connectionId: item.source.kind === 'favorite' ? item.source.connectionId : '',
          profile: state?.applied.find((entry) => entry.id === item.id)?.profile,
        }));
    });
  }

  appliedFavoriteReferences(favoriteId: string) {
    const store = this.read();
    return toolModelsHarnessSchema.options.flatMap((harness) => {
      const state = store.collections[harness];
      return (state?.applied ?? []).flatMap((entry) =>
        entry.item?.source.kind === 'favorite' && entry.item.source.favoriteId === favoriteId
          ? [{ harness, itemId: entry.id, profile: entry.profile }]
          : [],
      );
    });
  }

  checkFavoriteRemaps(
    favoriteId: string,
    resolved: FavoriteInput,
    entries: ToolModelRemap[],
  ): OverwritePreview['blockers'] {
    const problems: OverwritePreview['blockers'] = [];
    const store = this.read();
    const favorites = new Map(this.favorites.list().map((favorite) => [favorite.id, favorite]));
    for (const harness of toolModelsHarnessSchema.options) {
      const state = store.collections[harness];
      if (!state) {
        continue;
      }
      const draft = this.synchronizeDraft(harness, state.draft, favoriteId, resolved, entries);
      const seen = new Map<string, { model: string; affected: boolean }>();
      for (const item of draft.items) {
        if (item.source.kind !== 'favorite') {
          continue;
        }
        const source = item.source;
        const affected = source.favoriteId === favoriteId;
        const before = favorites
          .get(source.favoriteId)
          ?.connections.find((entry) => entry.id === source.connectionId);
        const connection = affected
          ? resolved.connections.find((entry) => entry.id === source.connectionId)
          : before;
        const protocol =
          connection &&
          resolveConnectionForHarness(
            connection,
            harness,
            this.vault.list().find((provider) => provider.id === connection.providerId),
          ).protocol;
        const subjectConnection = before ?? connection;
        const subject = {
          harness,
          model: subjectConnection
            ? `${subjectConnection.label} · ${subjectConnection.requestModelId}`
            : source.connectionId,
        };
        if (!connection || !protocol) {
          if (affected) {
            problems.push({
              ...subject,
              code: connection
                ? ERROR_CODES.favoriteProtocolUnsupported
                : ERROR_CODES.favoriteEndpointMissing,
            });
          }
          continue;
        }
        const identity = `${collectionRoute(connection, protocol)}/${connection.requestModelId}`;
        const other = seen.get(identity);
        if (other && (affected || other.affected)) {
          problems.push({
            ...subject,
            code: ERROR_CODES.toolModelsConflict,
            otherModel: other.model,
          });
        }
        seen.set(identity, { ...subject, affected });
        if (affected) {
          try {
            this.projectModel(harness, resolved, connection, item);
          } catch (error) {
            if (!(error instanceof HttpError)) {
              throw error;
            }
            problems.push({ ...subject, code: error.code });
          }
        }
      }
    }
    return problems;
  }

  remapFavoriteConnectionsScoped(
    favoriteId: string,
    resolved: FavoriteInput,
    entries: readonly ToolModelRemap[],
  ): void {
    const store = this.read();
    let changed = false;
    for (const harness of toolModelsHarnessSchema.options) {
      const state = store.collections[harness];
      if (!state) {
        continue;
      }
      const draft = this.synchronizeDraft(harness, state.draft, favoriteId, resolved, entries);
      if (draft === state.draft) {
        continue;
      }
      changed = true;
      store.collections[harness] = {
        ...state,
        revision: state.revision + 1,
        draft,
      };
    }
    if (changed) {
      this.files.writeJson(this.environment.files.toolModels, store);
    }
  }

  dropFavoriteSources(favoriteId: string): void {
    const store = this.read();
    let changed = false;
    for (const harness of toolModelsHarnessSchema.options) {
      const state = store.collections[harness];
      if (!state) {
        continue;
      }
      const items = state.draft.items.filter(
        (item) => !(item.source.kind === 'favorite' && item.source.favoriteId === favoriteId),
      );
      if (items.length === state.draft.items.length) {
        continue;
      }
      changed = true;
      store.collections[harness] = {
        ...state,
        revision: state.revision + 1,
        draft: {
          items,
          // A default that was just dropped falls to the first survivor, the way a template
          // edit picks one; an empty draft has none.
          defaultItemId: items.some((item) => item.id === state.draft.defaultItemId)
            ? state.draft.defaultItemId
            : (items[0]?.id ?? null),
        },
      };
    }
    if (changed) {
      this.files.writeJson(this.environment.files.toolModels, store);
    }
  }

  private synchronizeDraft(
    harness: ToolModelsHarness,
    draft: StoredState['draft'],
    favoriteId: string,
    resolved: FavoriteInput,
    entries: readonly ToolModelRemap[],
  ) {
    const synchronized = synchronizeToolModelDraft(
      draft,
      favoriteId,
      resolved,
      harness,
      entries.filter((entry) => entry.harness === harness),
      (connectionId) => stableUuid(`${harness}/${favoriteId}/${connectionId}`),
    );
    if (harness !== 'pi') {
      return synchronized;
    }
    // A template edit never adds a model to a Pi collection: one the user removed stays
    // removed, and a new one is chosen through the collection or the apply pane.
    const existingIds = new Set(draft.items.map((item) => item.id));
    const items = synchronized.items.filter((item) => existingIds.has(item.id));
    const defaultItemId = items.some((item) => item.id === draft.defaultItemId)
      ? draft.defaultItemId
      : (items.find((item) => item.id === synchronized.defaultItemId)?.id ?? items[0]?.id ?? null);
    return { items, defaultItemId };
  }

  apply(harness: ToolModelsHarness, planId: string, session: string): ToolModelsState {
    const plan = this.plans.get(planId);
    if (
      !plan ||
      plan.harness !== harness ||
      plan.user !== this.environment.dataDir ||
      plan.session !== session ||
      plan.expires < Date.now()
    ) {
      throw failure(ERROR_CODES.favoritePlanExpired);
    }
    if (plan.completed) {
      return plan.completed;
    }
    if (plan.fingerprint !== this.fingerprint(harness)) {
      throw failure(ERROR_CODES.favoritePlanStale);
    }
    if (harness === 'pi') {
      return this.applyPi(plan);
    }
    return this.applyCollection(harness, plan);
  }

  private applyCollection(harness: ToolModelsHarness, plan: Plan): ToolModelsState {
    const next: StoredState = {
      revision: plan.request.expectedRevision + 1,
      draft: plan.request.draft,
      applied: plan.models.map((model) => ({
        id: model.item.id,
        profile: model.profile.name,
        snapshot: {
          baseUrl: model.profile.baseUrl,
          model: model.profile.model,
          extras: model.profile.extras,
        },
      })),
    };
    const selected = plan.models.find((model) => model.item.id === next.draft.defaultItemId);
    const selectedBinding =
      selected?.item.source.kind === 'favorite'
        ? this.collectionBindings(harness, plan.models, selected.item.id)[0]
        : undefined;
    const selectedProfile = selectedBinding ?? selected?.profile;
    this.liveWrite.transaction(
      {
        kind: 'favorite-apply',
        harness,
        profile: selectedProfile?.name ?? harness,
        writes: plan.writes,
        metadata: ['profiles', 'active', 'toolModels'],
        beforeWrites: selectedProfile
          ? () =>
              this.commitActive(
                harness,
                selectedProfile,
                selectedBinding?.toolModelId,
                selectedBinding?.toolModelItemId,
              )
          : undefined,
      },
      () => {
        // Collection profiles are virtual projections now. Remove every legacy internal
        // projection in the same transaction as the native files and tool-models state.
        this.removeLegacyProjections(harness);
        this.write(harness, next);
      },
    );
    plan.completed = this.get(harness);
    return plan.completed;
  }

  private applyPi(plan: Plan): ToolModelsState {
    const selected = plan.models.find(
      (model) => model.item.id === plan.request.draft.defaultItemId,
    );
    const selectedBinding =
      selected?.item.source.kind === 'favorite'
        ? this.collectionBindings('pi', plan.models, selected.item.id)[0]
        : undefined;
    const selectedProfile = selectedBinding ?? selected?.profile;
    const next: StoredState = {
      revision: plan.request.expectedRevision + 1,
      draft: plan.request.draft,
      applied: plan.models.map((model) => ({
        id: model.item.id,
        profile: model.profile.name,
        item: model.item,
        native: {
          providerId: model.profile.extras.providerId,
          modelId: model.profile.model,
        },
        snapshot: {
          baseUrl: model.profile.baseUrl,
          model: model.profile.model,
          extras: model.profile.extras,
        },
        credential: model.credential,
        input:
          model.input?.providerId && model.input.providerEndpoint
            ? {
                providerId: model.input.providerId,
                providerEndpoint: model.input.providerEndpoint,
              }
            : undefined,
        link: model.link,
      })),
      targetDir: this.environment.harnessHomes.piAgent,
      appliedDefaultItemId:
        selected?.item.id ??
        (plan.preview.defaultAction === 'preserve' ? this.currentCollectionDefault() : null),
    };
    this.liveWrite.transaction(
      {
        kind: 'favorite-apply',
        harness: 'pi',
        profile: selectedProfile?.name ?? 'pi',
        writes: plan.writes,
        metadata: ['profiles', 'active', 'toolModels'],
        beforeWrites: () => {
          if (selectedProfile) {
            this.commitActive(
              'pi',
              selectedProfile,
              selectedBinding?.toolModelId,
              selectedBinding?.toolModelItemId ?? selected?.item.id,
            );
            return;
          }
          // Emptying the collection releases its active record. An ordinary profile or the
          // official login that the user switched to meanwhile stays where it is.
          const active = this.activation.read();
          const current = active.pi;
          if (
            plan.models.length === 0 &&
            current &&
            !current.official &&
            (current.tool_model_item_id || current.tool_model_id)
          ) {
            delete active.pi;
            this.activation.write(active);
          }
        },
      },
      () => {
        this.removeLegacyProjections('pi');
        this.write('pi', next);
      },
    );
    plan.completed = this.get('pi');
    return plan.completed;
  }

  /** The collection item Pi currently starts on, read from the live pointer. */
  private currentCollectionDefault(): string | null {
    const currentDefault = piCurrentDefault(
      this.currentPiFiles(),
      this.appliedKeysOf(this.read().collections.pi),
    );
    return currentDefault.kind === 'collection' ? currentDefault.itemId : null;
  }

  private currentPiFiles(): CurrentFiles {
    return this.readCurrent('pi');
  }

  private readCurrent(harness: ToolModelsHarness): CurrentFiles {
    return Object.fromEntries(
      this.adapters
        .get(harness)
        .targets()
        .map((target) => [target.key, this.files.readOptional(target.path)]),
    );
  }

  /** Native keys of the applied entries; Pi only, where every entry records one. */
  private appliedKeys(state: StoredState): Array<PiNativeKey & { itemId: string }> {
    return state.applied.flatMap((entry) =>
      entry.native ? [{ itemId: entry.id, ...entry.native }] : [],
    );
  }

  private appliedKeysOf(state: StoredState | undefined) {
    return state ? this.appliedKeys(state) : [];
  }

  /** Native keys of resolved models, in the shape the default pointer is read against. */
  private modelKeys(models: Model[]): Array<PiNativeKey & { itemId: string }> {
    return models.map((model) => ({
      itemId: model.item.id,
      providerId: model.profile.extras.providerId!,
      modelId: model.profile.model,
    }));
  }

  /** The resolved models in the shape the Pi merge renders from. */
  private asNative(models: Model[]) {
    return models.map((model) => ({ itemId: model.item.id, profile: model.profile }));
  }

  private resolve(
    harness: ToolModelsHarness,
    request: ToolModelsRequest,
    state: StoredState,
  ): Model[] {
    const adapter = this.adapters.get(harness);
    const seen = new Set<string>();
    const names = new Set<string>();
    return request.draft.items.map((item): Model => {
      if (item.source.kind === 'profile') {
        const profile = {
          ...this.profiles.decrypt(harness, item.source.name),
          favoriteManaged: true,
        };
        const credential: CredentialReference = { kind: 'profile', name: item.source.name };
        if (harness === 'pi') {
          profile.apiKey = this.piProfileCredential(item.source.name).apiKey;
        }
        if (
          Object.keys(profile.overrides).length ||
          Object.keys(item.factOverrides).length ||
          Object.keys(item.preferenceOverrides).length
        ) {
          throw failure(ERROR_CODES.favoriteRawOverrideConflict);
        }
        if (harness === 'pi') {
          adapter.validate?.(profile);
          const providerId = `hsw-pi-mc-${hash(['profile', item.id]).slice(0, 24)}`;
          profile.extras = { ...profile.extras, providerId };
          const identity = `${providerId}/${profile.model}`;
          if (seen.has(identity)) {
            throw failure(ERROR_CODES.toolModelsConflict);
          }
          seen.add(identity);
        }
        return {
          item,
          profile,
          credential,
          summary: {
            id: item.id,
            name: profile.name,
            model: profile.model,
            connection: profile.baseUrl,
            warnings: [],
            notRepresented: [],
          },
        };
      }
      const source = item.source;
      const favorite = this.favorites.get(source.favoriteId);
      const rawConnection = favorite.connections.find((entry) => entry.id === source.connectionId);
      if (!rawConnection) {
        throw failure(ERROR_CODES.favoriteEndpointMissing);
      }
      const provider = this.vault.get(rawConnection.providerId);
      const resolvedFavorite = resolveFavoriteForHarness(favorite, harness, [provider]);
      const connection = resolvedFavorite.connections.find(
        (entry) => entry.id === source.connectionId,
      )!;
      const endpoint = provider.endpoints.find((entry) => entry.key === connection.endpointKey);
      if (!endpoint) {
        throw failure(ERROR_CODES.favoriteEndpointMissing);
      }
      const protocol = pickProtocolForHarness(connection, harness);
      if (!protocol) {
        throw failure(ERROR_CODES.favoriteProtocolUnsupported);
      }
      const route = collectionRoute(connection, protocol);
      const identity = `${route}/${connection.requestModelId}`;
      if (seen.has(identity)) {
        throw failure(ERROR_CODES.toolModelsConflict);
      }
      seen.add(identity);
      const projection = this.projectModel(harness, resolvedFavorite, connection, item);
      const baseName = `${favorite.name} · ${connection.label} · ${connection.requestModelId}`
        .replace(/[\\/]/g, '-')
        .slice(0, 120);
      let name = baseName;
      let suffix = 2;
      while (this.nameConflicts(harness, state, item, name) || names.has(name)) {
        const tail = ` · ${suffix++}`;
        name = `${baseName.slice(0, 120 - tail.length)}${tail}`;
      }
      names.add(name);
      const prior = this.profiles.get(harness, name);
      if (prior?.overriddenTargets.length) {
        throw failure(ERROR_CODES.toolModelsConflict);
      }
      const preserved = { ...prior?.extras };
      for (const key of Object.keys(prior?.modelFavorite?.baseline.extras ?? {})) {
        delete preserved[key];
      }
      const extras = {
        ...preserved,
        ...Object.fromEntries(
          Object.entries(projection.projection.extras).filter(
            (entry): entry is [string, string] => entry[1] !== null,
          ),
        ),
        // Pi gives each connection its own provider; Kimi and DSH share one per collection.
        providerId:
          harness === 'pi'
            ? `hsw-pi-mc-${hash(route).slice(0, 24)}`
            : `hsw-mc-${hash(route).slice(0, 24)}`,
        providerName: provider.name,
        modelId: `hsw-model-${item.id}`,
        models: '',
      };
      const profile: AdapterProfile = {
        favoriteManaged: true,
        name,
        baseUrl: endpoint.baseUrl,
        apiKey:
          harness === 'pi'
            ? encodePiLiteralCredential(this.vault.decrypt(provider.id))
            : this.vault.decrypt(provider.id),
        model: connection.requestModelId,
        extras,
      };
      adapter.validate?.(profile);
      return {
        item,
        profile,
        credential: { kind: 'vault', providerId: provider.id },
        input: {
          name,
          baseUrl: profile.baseUrl,
          model: profile.model,
          extras,
          providerId: provider.id,
          providerEndpoint: endpoint.key,
        },
        link: {
          favoriteId: favorite.id,
          connectionId: connection.id,
          appliedRevision: favorite.revision,
          projectionVersion: projection.projectionVersion,
          baseline: projection.projection,
          collectionOverrides: {
            factOverrides: item.factOverrides,
            preferenceOverrides: item.preferenceOverrides,
          },
        },
        summary: {
          id: item.id,
          name: profile.name,
          model: profile.model,
          connection: `${provider.name} · ${protocol}`,
          warnings: projection.warnings,
          notRepresented: projection.notRepresented,
        },
      };
    });
  }

  private nameConflicts(
    harness: ToolModelsHarness,
    state: StoredState,
    item: ToolModelItem,
    name: string,
  ): boolean {
    const prior = this.profiles.get(harness, name);
    if (!prior) {
      return false;
    }
    const ownedLegacy =
      prior.modelFavorite?.collectionOverrides !== undefined &&
      (prior.extras.modelId === `hsw-model-${item.id}` ||
        state.applied.some((entry) => entry.id === item.id && entry.profile === name));
    return !ownedLegacy;
  }

  private projectModel(
    harness: ToolModelsHarness,
    favorite: FavoriteInput,
    connection: FavoriteConnection,
    item: ToolModelItem,
  ) {
    const effective = {
      ...connection,
      factOverrides: { ...connection.factOverrides, ...item.factOverrides },
      preferenceOverrides: { ...connection.preferenceOverrides, ...item.preferenceOverrides },
    };
    if (
      !createFavoriteRequestSchema.safeParse({
        ...favorite,
        connections: [effective],
        defaultConnectionId: undefined,
        toolBindings: undefined,
      }).success
    ) {
      throw new HttpError(400, ERROR_CODES.toolModelsFactsInvalid, {
        code: ERROR_CODES.toolModelsFactsInvalid,
      });
    }
    const projection = this.adapters.get(harness).projectFavorite(favorite, effective);
    if (projection.blockers.length) {
      throw failure(projection.blockers[0]!.code);
    }
    return projection;
  }

  private compare(harness: ToolModelsHarness, revision: number): StoredState {
    const stored = this.read().collections[harness];
    const state: StoredState = stored ?? this.get(harness);
    if (state.revision !== revision) {
      throw failure(ERROR_CODES.favoriteRevisionConflict);
    }
    return state;
  }

  private publicState(harness: ToolModelsHarness, state: StoredState): ToolModelsState {
    return {
      revision: state.revision,
      draft: state.draft,
      applied: state.applied.map(({ id, profile }) => ({ id, profile })),
      ...(harness === 'pi'
        ? {
            appliedDefaultItemId: state.appliedDefaultItemId ?? null,
            currentDefault: piCurrentDefault(this.currentPiFiles(), this.appliedKeys(state)),
          }
        : {}),
    };
  }

  private appliedProfile(
    harness: ToolModelsHarness,
    state: StoredState,
    entry: AppliedEntry,
  ): AdapterProfile | undefined {
    const legacy = this.profiles.get(harness, entry.profile);
    if (!entry.snapshot) {
      if (legacy) {
        return this.profiles.decrypt(harness, entry.profile);
      }
      const current = this.resolve(
        harness,
        { expectedRevision: state.revision, draft: state.draft },
        state,
      ).find((model) => model.item.id === entry.id);
      return current?.profile;
    }
    if (harness === 'pi' && entry.native) {
      const apiKey = this.piCredential(entry);
      if (apiKey === undefined) {
        return undefined;
      }
      return {
        name: entry.profile,
        baseUrl: entry.snapshot.baseUrl,
        model: entry.native.modelId,
        extras: { ...entry.snapshot.extras, providerId: entry.native.providerId },
        apiKey,
        favoriteManaged: true,
      };
    }
    const item = state.draft.items.find((candidate) => candidate.id === entry.id);
    let apiKey = legacy ? this.profiles.decrypt(harness, entry.profile).apiKey : '';
    if (!apiKey && item?.source.kind === 'profile') {
      apiKey = this.profiles.decrypt(harness, item.source.name).apiKey;
    }
    if (!apiKey && item?.source.kind === 'favorite') {
      const favorite = this.favorites.get(item.source.favoriteId);
      const source = item.source;
      const connection = favorite.connections.find(
        (candidate) => candidate.id === source.connectionId,
      );
      if (connection) {
        apiKey = this.vault.decrypt(connection.providerId);
      }
    }
    return {
      name: entry.profile,
      ...entry.snapshot,
      apiKey,
      favoriteManaged: true,
    };
  }

  /**
   * The key an applied Pi model re-renders with. Its source is read only while it still
   * points at the endpoint that was applied: once the source moves elsewhere, its key
   * belongs to that other route, and what stays effective here is the key already on the
   * native provider. With neither available the model cannot be rebuilt without pairing
   * a key with a foreign URL, so `undefined` asks the caller to refuse instead.
   */
  private piCredential(entry: AppliedEntry): string | undefined {
    const native = entry.native!;
    const applied = entry.snapshot!;
    const credential = this.credentialReference(entry);
    try {
      if (credential?.kind === 'profile') {
        const source = this.piProfileCredential(credential.name);
        if (source.baseUrl === applied.baseUrl) {
          return source.apiKey;
        }
      }
      if (credential?.kind === 'vault' && entry.input) {
        const endpoint = this.vault
          .get(credential.providerId)
          .endpoints.find((candidate) => candidate.key === entry.input?.providerEndpoint);
        if (endpoint?.baseUrl === applied.baseUrl) {
          return encodePiLiteralCredential(this.vault.decrypt(credential.providerId));
        }
      }
    } catch {
      // A source that can no longer be read falls through to the live value below.
    }
    return this.nativePiCredential(native.providerId, applied.baseUrl);
  }

  /**
   * The key an ordinary profile lends a native Pi provider, with the semantics of where
   * the key is now: a Vault key is a literal Pi would otherwise read as an expression, an
   * inline one is the user's own string and is written as written. Read at render time,
   * so a key moved into the Vault after the apply is escaped on the next render too.
   */
  private piProfileCredential(name: string): { baseUrl: string; apiKey: string } {
    const profile = this.profiles.decrypt('pi', name);
    return {
      baseUrl: profile.baseUrl,
      apiKey: this.profiles.get('pi', name)?.providerId
        ? encodePiLiteralCredential(profile.apiKey)
        : profile.apiKey,
    };
  }

  private credentialReference(entry: AppliedEntry): CredentialReference | undefined {
    if (entry.credential) {
      return entry.credential;
    }
    const source = entry.item?.source;
    if (source?.kind === 'profile') {
      return { kind: 'profile', name: source.name };
    }
    if (source?.kind === 'favorite') {
      try {
        const connection = this.favorites
          .get(source.favoriteId)
          .connections.find((candidate) => candidate.id === source.connectionId);
        return connection ? { kind: 'vault', providerId: connection.providerId } : undefined;
      } catch {
        return undefined;
      }
    }
    return undefined;
  }

  /** The key on a live native provider, when that provider still routes to the applied URL. */
  private nativePiCredential(providerId: string, baseUrl: string): string | undefined {
    const content = this.currentPiFiles().models;
    if (!content) {
      return undefined;
    }
    try {
      const document = z
        .object({
          providers: z
            .record(
              z.string(),
              z
                .object({ baseUrl: z.string().optional(), apiKey: z.string().optional() })
                .passthrough(),
            )
            .optional(),
        })
        .passthrough()
        .parse(JSON.parse(content));
      const provider = document.providers?.[providerId];
      return provider?.baseUrl === baseUrl && provider.apiKey ? provider.apiKey : undefined;
    } catch {
      return undefined;
    }
  }

  private nativeStatus(
    harness: ToolModelsHarness,
    state: StoredState,
  ): NonNullable<ToolModelsState['nativeStatus']> {
    if (!state.applied.length) {
      if (harness === 'pi' && piCurrentDefault(this.currentPiFiles(), []).kind === 'invalid') {
        return 'invalid';
      }
      return 'unknown';
    }
    if (harness === 'pi') {
      try {
        this.assertPiScope(state);
        // Only the registered models are compared; where the tool starts is reported apart.
        // An entry that can no longer be rebuilt counts as drift: the collection has to be
        // applied again for it to come back.
        if (state.applied.some((entry) => !this.appliedPiModel(state, entry))) {
          return 'drifted';
        }
        const rendered = this.adapters.get('pi').renderToolModels!(
          {
            models: this.collectionNativeProfiles('pi'),
            previous: this.appliedKeys(state),
            defaultItemId: null,
          },
          this.currentPiFiles(),
        );
        return Object.keys(rendered).length ? 'drifted' : 'in-sync';
      } catch {
        return 'invalid';
      }
    }
    const adapter = this.adapters.get(harness);
    try {
      const current = this.readCurrent(harness);
      let expected = { ...current };
      for (const entry of state.applied) {
        const profile = this.appliedProfile(harness, state, entry);
        if (!profile) {
          return 'drifted';
        }
        expected = {
          ...expected,
          ...(adapter.renderCollectionModel ?? adapter.renderAvailable)!.call(
            adapter,
            profile,
            expected,
          ),
        };
      }
      const selected = state.applied.find((entry) => entry.id === state.draft.defaultItemId);
      const selectedProfile = selected ? this.appliedProfile(harness, state, selected) : undefined;
      if (selectedProfile) {
        expected = { ...expected, ...adapter.render(selectedProfile, expected) };
      }
      return Object.keys(expected).some((key) => expected[key] !== current[key])
        ? 'drifted'
        : 'in-sync';
    } catch {
      return 'invalid';
    }
  }

  private commitActive(
    harness: ToolModelsHarness,
    profile: AdapterProfile,
    bindingId?: string,
    modelItemId?: string,
  ): void {
    const previous = this.activation.get(harness);
    const adapter = this.adapters.get(harness);
    if (
      adapter.backfill &&
      previous &&
      !previous.official &&
      !previous.tool_model_id &&
      !previous.tool_model_item_id &&
      previous.name !== profile.name
    ) {
      try {
        const current = this.readCurrent(harness);
        const values = adapter.backfill(
          {
            name: previous.name,
            baseUrl: previous.base_url,
            apiKey: previous.api_key,
            model: previous.model,
            extras: previous.extras ?? {},
          },
          current,
        );
        this.profiles.applyBackfill(harness, previous.name, values);
      } catch (error) {
        this.log.error(`failed to backfill ${harness}/${previous.name}`, error);
      }
    }
    this.activation.commitFavorite(harness, profile, bindingId, modelItemId);
  }

  private removeLegacyProjections(harness: ToolModelsHarness): void {
    for (const profile of this.profiles.peek(harness)) {
      if (profile.modelFavorite?.collectionOverrides) {
        this.profiles.remove(harness, profile.name);
      }
    }
  }

  private read() {
    const content = this.files.readRegularOptional(this.environment.files.toolModels);
    try {
      return storeSchema.parse(
        content === undefined ? { version: 1, collections: {} } : JSON.parse(content),
      );
    } catch {
      throw failure(ERROR_CODES.toolModelsInvalid);
    }
  }

  private write(harness: ToolModelsHarness, state: StoredState): void {
    const store = this.read();
    store.collections[harness] = stateSchema.parse(state);
    this.files.writeJson(this.environment.files.toolModels, store);
  }

  private fingerprint(harness: ToolModelsHarness): string {
    return hash({
      user: this.environment.dataDir,
      state: this.read(),
      profiles: this.files.readOptional(this.environment.files.profiles),
      vault: this.files.readOptional(this.environment.files.vault),
      favorites: this.favorites.list(),
      active: this.activation.fingerprint(harness),
      targetDir: harness === 'pi' ? resolvePath(this.environment.harnessHomes.piAgent) : undefined,
      files: this.adapters
        .get(harness)
        .targets()
        .map((target) => this.files.readOptional(target.path)),
    });
  }
}
function collectionRoute(connection: FavoriteConnection, protocol: string): string {
  return `${connection.providerId}/${connection.endpointKey}/${protocol}`;
}
function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
function stableUuid(value: string): string {
  const id = hash(value);
  return `${id.slice(0, 8)}-${id.slice(8, 12)}-4${id.slice(13, 16)}-a${id.slice(17, 20)}-${id.slice(20, 32)}`;
}
function failure(code: string): HttpError {
  return new HttpError(409, code, { code: code as (typeof ERROR_CODES)[keyof typeof ERROR_CODES] });
}
