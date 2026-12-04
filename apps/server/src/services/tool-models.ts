import { createHash, randomUUID } from 'node:crypto';
import {
  createFavoriteRequestSchema,
  ERROR_CODES,
  type FavoriteConnection,
  type FavoriteInput,
  type HarnessId,
  type ModelFavoriteLink,
  type OverwritePreview,
  type ProfilePublic,
  pickProtocolForHarness,
  type ToolModelItem,
  type ToolModelsHarness,
  type ToolModelsPreview,
  type ToolModelsRequest,
  type ToolModelsState,
  toolModelDraftSchema,
  toolModelsHarnessSchema,
  toolModelsRequestSchema,
} from '@seaveyon/harness-switch-shared';
import { z } from 'zod';
import { HttpError } from '../common/errors';
import { createDecorator, inject } from '../di';
import { IActivationStore } from './activation-store';
import { type AdapterProfile, type CurrentFiles, IAdapterRegistry } from './adapters';
import { IEnvironmentService } from './environment';
import { IFileService } from './files';
import { ILiveWriteService, type PlannedWrite } from './live-write';
import { ILogService } from './log';
import { favoriteNativePreview } from './model-favorite-preview';
import { IModelFavoriteStore } from './model-favorite-store';
import { type DecryptedProfile, IProfileService, type ProfileInput } from './profiles';
import { IVaultService } from './vault';

const appliedSnapshotSchema = z.object({
  baseUrl: z.string(),
  model: z.string(),
  extras: z.record(z.string(), z.string()),
});
const appliedSchema = z.object({
  id: z.uuid(),
  profile: z.string().min(1).max(120),
  /** Last applied native identity, without credentials, used to revoke stale slots. */
  snapshot: appliedSnapshotSchema.optional(),
});
const stateSchema = z.object({
  revision: z.number().int().nonnegative(),
  draft: toolModelDraftSchema,
  applied: z.array(appliedSchema).max(50),
});
const storeSchema = z.object({
  version: z.literal(1),
  collections: z.partialRecord(toolModelsHarnessSchema, stateSchema),
});
type AppliedEntry = z.infer<typeof appliedSchema>;
type StoredState = Omit<ToolModelsState, 'nativeStatus' | 'applied'> & { applied: AppliedEntry[] };
type Model = {
  item: ToolModelItem;
  profile: AdapterProfile;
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
  /** One virtual profile per Harness × template binding. */
  collectionProfiles(harness: HarnessId): CollectionProfile[];
  collectionProfile(
    harness: HarnessId,
    reference: { name?: string; itemId?: string; modelItemId?: string },
  ): CollectionProfile | undefined;
  /** Legacy active.json migration through the last applied item/profile mapping. */
  collectionItemId(harness: HarnessId, profile: string): string | undefined;
  /** Draft items sourcing the favorite, with the applied display name each one owns. */
  favoriteDraftItems(favoriteId: string): Array<{
    harness: ToolModelsHarness;
    itemId: string;
    favoriteId: string;
    connectionId: string;
    profile: string | undefined;
  }>;
  checkFavoriteRemaps(
    favoriteId: string,
    resolved: FavoriteInput,
    entries: ToolModelRemap[],
  ): OverwritePreview['blockers'];
  /** Refresh local channel snapshots and retarget equivalent copies transactionally. */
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
      return { ...this.publicState(stored), nativeStatus: this.nativeStatus(harness, stored) };
    }
    const active = this.activation.get(harness);
    const profile =
      active && !active.official && !active.tool_model_id
        ? this.profiles.get(harness, active.name)
        : undefined;
    const id = profile ? stableUuid(`${harness}/${profile.name}`) : undefined;
    return {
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
  }

  save(harness: ToolModelsHarness, input: ToolModelsRequest): ToolModelsState {
    const request = this.withConnectionSnapshots(toolModelsRequestSchema.parse(input));
    const state = this.compare(harness, request.expectedRevision);
    this.resolve(harness, request, state);
    const next = { ...state, revision: state.revision + 1, draft: request.draft };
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
    const request = this.withConnectionSnapshots(toolModelsRequestSchema.parse(input));
    const state = this.compare(harness, request.expectedRevision);
    const models = this.resolve(harness, request, state);
    const adapter = this.adapters.get(harness);
    const current: CurrentFiles = Object.fromEntries(
      adapter.targets().map((target) => [target.key, this.files.readOptional(target.path)]),
    );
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
    ];
    const preview: ToolModelsPreview = {
      id: randomUUID(),
      items: models.map((model) => model.summary),
      removed: removed.map((entry) => entry.profile),
      defaultItemId: request.draft.defaultItemId,
      files: writes.map((write) => ({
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
          favoriteNativePreview(
            write.format,
            write.content,
            secrets,
            write.key === 'credentials',
          ) ?? '',
      })),
    };
    for (const [id, plan] of this.plans) {
      if (plan.expires < Date.now()) {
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
    return preview;
  }

  collectionModelProfiles(harness: HarnessId): CollectionModelProfile[] {
    return this.collectionModels(harness).map((model) => this.asCollectionModel(model));
  }

  collectionProfiles(harness: HarnessId): CollectionProfile[] {
    return this.collectionBindings(harness, this.collectionModels(harness));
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
    // Raw profile items stay ordinary profiles and may already be stale. They are not
    // virtual collection profiles, so resolving them here would hide the whole overview.
    const request = {
      expectedRevision: state.revision,
      draft: {
        ...state.draft,
        items: state.draft.items.filter((item) => item.source.kind === 'favorite'),
      },
    };
    return this.resolve(collectionHarness, request, state).filter(
      (model) => model.item.source.kind === 'favorite' && model.link && model.input,
    );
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
      const favoriteId = model.link!.favoriteId;
      const group = groups.get(favoriteId) ?? [];
      group.push(model);
      groups.set(favoriteId, group);
    }
    const parsed = toolModelsHarnessSchema.safeParse(harness);
    const defaultItemId = parsed.success
      ? this.read().collections[parsed.data]?.draft.defaultItemId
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
      while (true) {
        const prior = this.profiles.get(harness, name);
        const ownedLegacy =
          prior?.modelFavorite?.collectionOverrides !== undefined &&
          prior.modelFavorite.favoriteId === favoriteId;
        if (!names.has(name) && (!prior || ownedLegacy)) {
          break;
        }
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

  checkFavoriteRemaps(
    favoriteId: string,
    resolved: FavoriteInput,
    entries: ToolModelRemap[],
  ): OverwritePreview['blockers'] {
    const problems: OverwritePreview['blockers'] = [];
    const store = this.read();
    const favorites = new Map(this.favorites.list().map((favorite) => [favorite.id, favorite]));
    const remaps = new Map(
      entries.map((entry) => [`${entry.harness}/${entry.itemId}`, entry.connectionId]),
    );
    for (const harness of toolModelsHarnessSchema.options) {
      const state = store.collections[harness];
      const seen = new Map<string, { model: string; affected: boolean }>();
      for (const item of state?.draft.items ?? []) {
        if (item.source.kind !== 'favorite') {
          continue;
        }
        const source = item.source;
        const affected = source.favoriteId === favoriteId;
        const before = favorites
          .get(source.favoriteId)
          ?.connections.find((entry) => entry.id === source.connectionId);
        const key = `${harness}/${item.id}`;
        const remapped = remaps.has(key);
        const connectionId = remaps.get(key) ?? source.connectionId;
        const retained = affected
          ? resolved.connections.find((entry) => entry.id === connectionId)
          : before;
        const retainedProtocol = retained && pickProtocolForHarness(retained, harness);
        const connection = retainedProtocol
          ? retained
          : remapped
            ? retained
            : (source.snapshot ?? (affected ? before : undefined));
        const protocol = connection && pickProtocolForHarness(connection, harness);
        const subjectConnection = before ?? source.snapshot;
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
    const scoped = new Map(
      entries.map((entry) => [`${entry.harness}/${entry.itemId}`, entry.connectionId] as const),
    );
    const previousConnections = new Map(
      this.favorites.get(favoriteId).connections.map((connection) => [connection.id, connection]),
    );
    const store = this.read();
    let changed = false;
    for (const harness of toolModelsHarnessSchema.options) {
      const state = store.collections[harness];
      if (!state) {
        continue;
      }
      let dirty = false;
      const items = state.draft.items.map((item) => {
        if (item.source.kind !== 'favorite' || item.source.favoriteId !== favoriteId) {
          return item;
        }
        const key = `${harness}/${item.id}` as const;
        const nextId = scoped.get(key) ?? item.source.connectionId;
        const connection = resolved.connections.find((entry) => entry.id === nextId);
        const supported = connection && pickProtocolForHarness(connection, harness);
        const source = supported
          ? { ...item.source, connectionId: nextId, snapshot: connection }
          : {
              ...item.source,
              snapshot: item.source.snapshot ?? previousConnections.get(item.source.connectionId),
            };
        if (JSON.stringify(source) === JSON.stringify(item.source)) {
          return item;
        }
        dirty = true;
        return { ...item, source };
      });
      if (dirty) {
        changed = true;
        store.collections[harness] = {
          ...state,
          revision: state.revision + 1,
          draft: { ...state.draft, items },
        };
      }
    }
    if (changed) {
      this.files.writeJson(this.environment.files.toolModels, store);
    }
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
        for (const profile of this.profiles.peek(harness)) {
          if (profile.modelFavorite?.collectionOverrides) {
            this.profiles.remove(harness, profile.name);
          }
        }
        this.write(harness, next);
      },
    );
    plan.completed = this.get(harness);
    return plan.completed;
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
        if (
          Object.keys(profile.overrides).length ||
          Object.keys(item.factOverrides).length ||
          Object.keys(item.preferenceOverrides).length
        ) {
          throw failure(ERROR_CODES.favoriteRawOverrideConflict);
        }
        return {
          item,
          profile,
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
      const retained = favorite.connections.find((entry) => entry.id === source.connectionId);
      const retainedProtocol = retained && pickProtocolForHarness(retained, harness);
      const connection = retainedProtocol ? retained : source.snapshot;
      if (!connection) {
        throw failure(ERROR_CODES.favoriteEndpointMissing);
      }
      const provider = this.vault.get(connection.providerId);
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
      const projection = this.projectModel(harness, favorite, connection, item);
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
        providerId: `hsw-mc-${hash(route).slice(0, 24)}`,
        providerName: provider.name,
        modelId: `hsw-model-${item.id}`,
        models: '',
      };
      const profile: AdapterProfile = {
        favoriteManaged: true,
        name,
        baseUrl: endpoint.baseUrl,
        apiKey: this.vault.decrypt(provider.id),
        model: connection.requestModelId,
        extras,
      };
      adapter.validate?.(profile);
      return {
        item,
        profile,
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

  private withConnectionSnapshots(request: ToolModelsRequest): ToolModelsRequest {
    return {
      ...request,
      draft: {
        ...request.draft,
        items: request.draft.items.map((item) => {
          const source = item.source;
          if (source.kind !== 'favorite') {
            return item;
          }
          const connection = this.favorites
            .get(source.favoriteId)
            .connections.find((entry) => entry.id === source.connectionId);
          return connection ? { ...item, source: { ...source, snapshot: connection } } : item;
        }),
      },
    };
  }

  private compare(harness: ToolModelsHarness, revision: number): StoredState {
    const stored = this.read().collections[harness];
    const state: StoredState = stored ?? {
      ...this.get(harness),
      applied: this.get(harness).applied.map((entry) => ({ ...entry })),
    };
    if (state.revision !== revision) {
      throw failure(ERROR_CODES.favoriteRevisionConflict);
    }
    return state;
  }

  private publicState(state: StoredState): ToolModelsState {
    return {
      revision: state.revision,
      draft: state.draft,
      applied: state.applied.map(({ id, profile }) => ({ id, profile })),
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
    const item = state.draft.items.find((candidate) => candidate.id === entry.id);
    let apiKey = legacy ? this.profiles.decrypt(harness, entry.profile).apiKey : '';
    if (!apiKey && item?.source.kind === 'profile') {
      apiKey = this.profiles.decrypt(harness, item.source.name).apiKey;
    }
    if (!apiKey && item?.source.kind === 'favorite') {
      const favorite = this.favorites.get(item.source.favoriteId);
      const source = item.source;
      const connection =
        favorite.connections.find((candidate) => candidate.id === source.connectionId) ??
        source.snapshot;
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

  private nativeStatus(
    harness: ToolModelsHarness,
    state: StoredState,
  ): NonNullable<ToolModelsState['nativeStatus']> {
    if (!state.applied.length) {
      return 'unknown';
    }
    const adapter = this.adapters.get(harness);
    try {
      const current = Object.fromEntries(
        adapter.targets().map((target) => [target.key, this.files.readOptional(target.path)]),
      );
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
      previous.name !== profile.name
    ) {
      try {
        const current = Object.fromEntries(
          adapter.targets().map((target) => [target.key, this.files.readOptional(target.path)]),
        );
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
