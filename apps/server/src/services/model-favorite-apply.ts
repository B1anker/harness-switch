import { createHash, randomUUID } from 'node:crypto';
import {
  createFavoriteRequestSchema,
  ERROR_CODES,
  type FavoriteInput,
  type FavoriteOperation,
  type FavoritePlan,
  type FavoritePlanItem,
  type FavoritePlanRequest,
  type FavoriteProjection,
  HARNESS_IDS,
  type ModelFavorite,
  type ModelFavoriteLink,
  type OverwritePreview,
  type OverwritePreviewRequest,
  type OverwriteRemap,
  overwriteReferenceKey,
  type ProfilePublic,
  pickProtocolForHarness,
  resolveFavorite,
  resolveFavoriteForHarness,
  WARNING_CODES,
} from '@seaveyon/harness-switch-shared';
import { HttpError } from '../common/errors';
import { createDecorator, inject } from '../di';
import { IActivationService } from './activation';
import { type AdapterProfile, type HarnessAdapter, IAdapterRegistry } from './adapters';
import { ClaudeDesktopAdapter } from './adapters/claude-desktop';
import { CodexAdapter } from './adapters/codex';
import { IDriftService } from './drift';
import { IEnvironmentService } from './environment';
import { IFavoriteBackupService } from './favorite-backup';
import { IFileService } from './files';
import { IJournalService } from './journal';
import { ILiveWriteService, type PlannedWrite } from './live-write';
import { type OverwriteReference, resolveOverwriteRemaps } from './model-favorite-overwrite';
import { favoriteNativePreview } from './model-favorite-preview';
import { IModelFavoriteStore } from './model-favorite-store';
import { IProfileService, type ProfileInput } from './profiles';
import { IToolModelsService, type ToolModelRemap } from './tool-models';
import { IVaultService } from './vault';

type PreparedItem = {
  public: FavoritePlanItem;
  input: ProfileInput;
  profile: AdapterProfile;
  link: ModelFavoriteLink;
  fingerprint: string;
  writes: PlannedWrite[];
};
type PreparedPlan = {
  public: FavoritePlan;
  user: string;
  session: string;
  favoriteId: string;
  items: PreparedItem[];
};
/**
 * The server-side approval record behind an overwrite preview. It binds the resolved
 * template, the full decision set and a per-item hash over everything the writes depend
 * on (profile, credential, provider, active, native files), so the confirm can prove
 * that what will be written is what the user previewed. Never sent to the client.
 */
type OverwriteRecord = {
  id: string;
  expiresAt: number;
  session: string;
  user: string;
  favoriteId: string;
  expectedRevision: number;
  resolved: ModelFavorite;
  remaps: OverwriteRemap[];
  affected: OverwritePreview['affected'];
  blockers: OverwritePreview['blockers'];
  toolModelEntries: ToolModelRemap[];
  toolModelsTouched: boolean;
  managedProfilesHash: string;
  toolModelsHash: string;
  items: Array<{ public: FavoritePlanItem; fingerprint: string }>;
};
export interface IModelFavoriteApplyService {
  readonly _serviceBrand: undefined;
  plan(request: FavoritePlanRequest, session: string): FavoritePlan;
  apply(id: string, requestId: string, session: string): FavoriteOperation;
  operation(requestId: string): FavoriteOperation;
  state(profile: ProfilePublic): {
    sourceMissing: boolean;
    connectionMissing: boolean;
    needsUpdate: boolean;
    diverged: boolean;
  };
  /** Read-only preview of a draft save over its linked profiles; creates the approval record. */
  overwritePreview(
    favoriteId: string,
    request: OverwritePreviewRequest,
    session: string,
  ): OverwritePreview;
  /**
   * Re-checks the approval record against the live state before the first write of the
   * confirm: revision, decision set, resolved template, per-item state and tool-models
   * drafts must all still match what was previewed.
   */
  prepareOverwriteCommit(params: {
    approvalId: string;
    remaps: OverwriteRemap[] | undefined;
    favoriteId: string;
    expectedRevision: number | undefined;
    next: FavoriteInput;
    session: string;
  }): {
    resolved: ModelFavorite;
    remaps: OverwriteRemap[];
    toolModelEntries: OverwriteRecord['toolModelEntries'];
    toolModelsTouched: boolean;
  };
  prepareRegularUpdate(
    favorite: ModelFavorite,
    draft: FavoriteInput,
  ): {
    resolved: FavoriteInput;
    remaps: OverwriteRemap[];
    toolModelEntries: ToolModelRemap[];
    toolModelsTouched: boolean;
  };
  consumeOverwrite(approvalId: string): void;
}
export const IModelFavoriteApplyService = createDecorator<IModelFavoriteApplyService>(
  'modelFavoriteApplyService',
);

@inject(
  IEnvironmentService,
  IFileService,
  IModelFavoriteStore,
  IProfileService,
  IVaultService,
  IAdapterRegistry,
  IActivationService,
  ILiveWriteService,
  IJournalService,
  IDriftService,
  IFavoriteBackupService,
  IToolModelsService,
)
export class ModelFavoriteApplyService implements IModelFavoriteApplyService {
  declare readonly _serviceBrand: undefined;
  private readonly plans = new Map<string, PreparedPlan>();
  private readonly overwrites = new Map<string, OverwriteRecord>();
  constructor(
    private readonly environment: IEnvironmentService,
    private readonly files: IFileService,
    private readonly favorites: IModelFavoriteStore,
    private readonly profiles: IProfileService,
    private readonly vault: IVaultService,
    private readonly adapters: IAdapterRegistry,
    private readonly activation: IActivationService,
    private readonly liveWrite: ILiveWriteService,
    private readonly journal: IJournalService,
    private readonly drift: IDriftService,
    private readonly backups: IFavoriteBackupService,
    private readonly toolModels: IToolModelsService,
  ) {}

  state(profile: ProfilePublic) {
    const link = profile.modelFavorite;
    const rawFavorite = link
      ? this.favorites.list().find((item) => item.id === link.favoriteId)
      : undefined;
    const favorite = rawFavorite
      ? resolveFavoriteForHarness(rawFavorite, profile.harness, this.vault.list())
      : undefined;
    const connection = favorite?.connections.find((item) => item.id === link?.connectionId);
    const projected =
      favorite && connection
        ? this.adapters.get(profile.harness).projectFavorite(
            favorite,
            {
              ...connection,
              factOverrides: {
                ...connection.factOverrides,
                ...link?.collectionOverrides?.factOverrides,
              },
              preferenceOverrides: {
                ...connection.preferenceOverrides,
                ...link?.collectionOverrides?.preferenceOverrides,
              },
            },
            link?.baseline,
          )
        : undefined;
    return {
      sourceMissing: !!link && !favorite,
      connectionMissing: !!link && !connection,
      needsUpdate:
        !!link &&
        link.ignoredRevision !== favorite?.revision &&
        !!projected &&
        (link.projectionVersion !== projected.projectionVersion ||
          hash(link.baseline) !== hash(projected.projection)),
      diverged:
        !!link &&
        (profile.overriddenTargets.length > 0 ||
          hash(snapshot(profile, link.baseline)) !== hash(link.baseline)),
    };
  }

  plan(request: FavoritePlanRequest, session: string): FavoritePlan {
    const favorite = this.favorites.get(request.favoriteId);
    if (favorite.revision !== request.expectedRevision) {
      throw failure(ERROR_CODES.favoriteRevisionConflict);
    }
    for (const [id, value] of this.plans) {
      if (Date.parse(value.public.expiresAt) < Date.now()) {
        this.plans.delete(id);
      }
    }
    if (this.plans.size >= 1000) {
      throw failure(ERROR_CODES.favoriteLimitReached);
    }
    const harnessCounts = new Map<string, number>();
    for (const selection of request.items) {
      harnessCounts.set(selection.harness, (harnessCounts.get(selection.harness) ?? 0) + 1);
    }
    const items = request.items
      .toSorted(
        (a, b) =>
          HARNESS_IDS.indexOf(a.harness) - HARNESS_IDS.indexOf(b.harness) ||
          (a.mode === b.mode ? 0 : a.mode === 'save' ? -1 : 1),
      )
      .map((selection): PreparedItem => {
        const computed = this.computeItem(
          favorite,
          selection,
          (harnessCounts.get(selection.harness) ?? 0) > 1,
        );
        return {
          ...computed,
          writes: computed.writes,
          fingerprint: this.fingerprint(favorite.id, computed.public),
        };
      });
    this.foldMultiProviderWrites(favorite.id, items);
    const plan: FavoritePlan = {
      id: randomUUID(),
      expiresAt: new Date(Date.now() + 600000).toISOString(),
      favoriteRevision: favorite.revision,
      items: items.map((item) => item.public),
    };
    this.plans.set(plan.id, {
      public: plan,
      items,
      user: this.environment.dataDir,
      session,
      favoriteId: favorite.id,
    });
    return plan;
  }

  /**
   * One plan item's full computation: projection, blockers, diffs and — for activate
   * mode — the native file previews. Shared by `plan` and the overwrite preview so both
   * report from the same inputs. Purely read-only.
   */
  private computeItem(
    favorite: ModelFavorite,
    selection: FavoritePlanRequest['items'][number],
    multiProvider = false,
  ): {
    public: FavoritePlanItem;
    input: ProfileInput;
    profile: AdapterProfile;
    link: ModelFavoriteLink;
    writes: PlannedWrite[];
  } {
    const rawConnection = favorite.connections.find((item) => item.id === selection.connectionId);
    if (!rawConnection) {
      throw failure(ERROR_CODES.favoriteEndpointMissing);
    }
    const provider = this.vault.get(rawConnection.providerId);
    const resolvedFavorite = resolveFavoriteForHarness(favorite, selection.harness, [provider]);
    const connection = resolvedFavorite.connections.find(
      (item) => item.id === selection.connectionId,
    )!;
    const endpoint = provider.endpoints.find((item) => item.key === connection.endpointKey);
    if (!endpoint) {
      throw failure(ERROR_CODES.favoriteEndpointMissing);
    }
    const adapter = this.adapters.get(selection.harness);
    const name = selection.profile ?? favorite.name.replace(/[\\/]/g, '-');
    const prior = this.profiles.get(selection.harness, name);
    if (prior?.modelFavorite?.collectionOverrides || prior?.toolModelId) {
      throw failure(ERROR_CODES.toolModelsConflict);
    }
    // An unlinked same-name profile is the template's target, not a naming conflict.
    const existing =
      !!prior && (!prior.modelFavorite || prior.modelFavorite.favoriteId === favorite.id);
    if ((selection.existing && !prior) || (prior && !existing)) {
      throw failure(ERROR_CODES.favoriteInUse);
    }
    if (prior?.overriddenTargets.length) {
      throw failure(ERROR_CODES.favoriteRawOverrideConflict);
    }
    const projection = adapter.projectFavorite(
      resolvedFavorite,
      connection,
      prior?.modelFavorite?.baseline,
    );
    if (prior && this.state(prior).diverged && !selection.overwriteDiverged) {
      projection.blockers.push({ code: ERROR_CODES.favoriteProfileDiverged });
    }
    if (projection.notRepresented.includes('reasoningEffort') && !selection.ignorePreference) {
      projection.blockers.push({ code: ERROR_CODES.favoritePreferenceNotRepresented });
    }
    const extras = { ...prior?.extras };
    if (!prior && ['pi', 'dsh', 'codex', 'kimi'].includes(selection.harness)) {
      extras.providerId = `hsw-mf-${randomUUID()}`;
    }
    if (selection.harness === 'claude-desktop' && multiProvider && !extras.desktopEntryId) {
      extras.desktopEntryId = deterministicUuid(
        `hsw-desktop:${favorite.id}:${connection.groupId ?? connection.id}`,
      );
    }
    for (const [key, value] of Object.entries(projection.projection.extras)) {
      if (value === null) {
        delete extras[key];
      } else {
        extras[key] = value;
      }
    }
    for (const key of Object.keys(projection.rendererDefaults)) {
      if (extras[key]) {
        delete projection.rendererDefaults[key];
      }
    }
    const profile: AdapterProfile = {
      favoriteManaged: true,
      name,
      model: projection.projection.model,
      extras,
      baseUrl: endpoint.baseUrl,
      apiKey: this.vault.decrypt(provider.id),
    };
    adapter.validate?.(profile);
    const input: ProfileInput = {
      name,
      model: profile.model,
      extras,
      baseUrl: profile.baseUrl,
      providerId: provider.id,
      providerEndpoint: endpoint.key,
    };
    const diff = projection.ownedFields.flatMap((field) => {
      const before = field.startsWith('extras.')
        ? (prior?.extras[field.slice(7)] ?? null)
        : field === 'model'
          ? (prior?.model ?? null)
          : field === 'providerId'
            ? (prior?.providerId ?? null)
            : (prior?.providerEndpoint ?? null);
      const after = projection.set[field] ?? null;
      return before === after ? [] : [{ field, before, after }];
    });
    if (
      selection.mode === 'save' &&
      this.activation.getActive(selection.harness)?.name === name &&
      (diff.length || prior?.baseUrl !== endpoint.baseUrl)
    ) {
      projection.blockers.push({ code: ERROR_CODES.favoriteActiveUpdateRequiresApply });
    }
    // auth.json migration needs the existing explicit login-cache confirmation UI.
    if (
      selection.mode === 'activate' &&
      selection.harness === 'codex' &&
      extras.authMode === 'openai_auth' &&
      selection.allowAuthOverwrite !== true
    ) {
      projection.blockers.push({ code: ERROR_CODES.favoriteProjectionUnsupported });
    }
    const targets = adapter.targets(profile);
    const current = Object.fromEntries(
      targets.map((target) => [target.key, this.files.readOptional(target.path)]),
    );
    if (
      !prior &&
      extras.providerId &&
      Object.values(current).some((content) => content?.includes(extras.providerId!))
    ) {
      projection.blockers.push({ code: ERROR_CODES.favoriteInUse });
    }
    let writes: PlannedWrite[] = [];
    if (selection.mode === 'activate' && projection.blockers.length === 0) {
      try {
        writes = this.activation.prepareFavorite(selection.harness, profile);
      } catch (error) {
        projection.blockers.push({
          code: error instanceof HttpError ? error.code : ERROR_CODES.nativeConfigInvalid,
        });
      }
    }
    // Native files can retain other profiles' entries. Use the same redaction for
    // overwrite previews and follow-up plans even after those profiles are remapped.
    const redactKeys = writes.length
      ? [profile.apiKey, ...this.vault.credentialsForRedaction()]
      : [];
    const item: FavoritePlanItem = {
      preservedFields: Object.keys(prior?.extras ?? {}).filter(
        (key) => !Object.hasOwn(projection.projection.extras, key),
      ),
      authMode:
        extras.authMode ??
        extras.authVar ??
        adapter.fields.find((field) => field.key === 'authMode' || field.key === 'authVar')
          ?.defaultValue ??
        'apiKey',
      liveState: 'unknown',
      ...selection,
      existing,
      profile: name,
      projection,
      resolved: resolveFavorite(favorite, connection),
      diff,
      nativeFiles: this.buildNativeFilesPreview(targets, current, writes, redactKeys),
    };
    return {
      public: item,
      input,
      profile,
      writes,
      link: {
        favoriteId: favorite.id,
        connectionId: connection.id,
        appliedRevision: favorite.revision,
        projectionVersion: projection.projectionVersion,
        baseline: projection.projection,
      },
    };
  }

  overwritePreview(
    favoriteId: string,
    request: OverwritePreviewRequest,
    session: string,
  ): OverwritePreview {
    const favorite = this.favorites.get(favoriteId);
    if (favorite.revision !== request.expectedRevision) {
      throw failure(ERROR_CODES.favoriteRevisionConflict);
    }
    const { resolution, affected, blockers, toolModelEntries, toolModelsTouched } =
      this.resolveOverwrite(favorite, request.draft, request.remaps);
    const synthesized: ModelFavorite = { ...favorite, ...resolution.resolved };
    const items: Array<{ public: FavoritePlanItem; fingerprint: string }> = [];
    for (const remap of resolution.remaps) {
      const row = affected.find(
        (entry) => entry.harness === remap.harness && entry.profile === remap.profile,
      );
      if (!row || row.collectionManaged || remap.profile === undefined) {
        continue;
      }
      try {
        const computed = this.computeItem(synthesized, {
          harness: remap.harness,
          connectionId: remap.connectionId,
          profile: remap.profile,
          existing: true,
          mode: row.inUse ? 'activate' : 'save',
          overwriteDiverged: remap.overwriteDiverged,
          ignorePreference: remap.ignorePreference,
          allowAuthOverwrite: remap.allowAuthOverwrite,
        });
        items.push({
          public: computed.public,
          fingerprint: this.fingerprintOf(synthesized, computed.public),
        });
      } catch (error) {
        if (!(error instanceof HttpError)) {
          throw error;
        }
        blockers.push({ code: error.code, harness: row.harness, profile: row.profile });
      }
    }
    for (const [id, record] of this.overwrites) {
      if (record.expiresAt < Date.now()) {
        this.overwrites.delete(id);
      }
    }
    if (this.overwrites.size >= 1000) {
      throw failure(ERROR_CODES.favoriteLimitReached);
    }
    const preview: OverwritePreview = {
      id: randomUUID(),
      expiresAt: new Date(Date.now() + 600000).toISOString(),
      favoriteRevision: favorite.revision,
      resolvedFavorite: synthesized,
      affected,
      items: items.map((item) => item.public),
      blockers,
    };
    this.overwrites.set(preview.id, {
      id: preview.id,
      expiresAt: Date.parse(preview.expiresAt),
      session,
      user: this.environment.dataDir,
      favoriteId,
      expectedRevision: favorite.revision,
      resolved: synthesized,
      remaps: resolution.remaps,
      affected,
      blockers,
      toolModelEntries,
      toolModelsTouched,
      toolModelsHash: this.toolModelsStateHash(),
      managedProfilesHash: this.managedProfilesHash(affected),
      items,
    });
    return preview;
  }

  prepareOverwriteCommit(params: {
    approvalId: string;
    remaps: OverwriteRemap[] | undefined;
    favoriteId: string;
    expectedRevision: number | undefined;
    next: FavoriteInput;
    session: string;
  }): {
    resolved: ModelFavorite;
    remaps: OverwriteRemap[];
    toolModelEntries: OverwriteRecord['toolModelEntries'];
    toolModelsTouched: boolean;
  } {
    const record = this.overwrites.get(params.approvalId);
    if (
      !record ||
      record.expiresAt < Date.now() ||
      record.user !== this.environment.dataDir ||
      record.session !== params.session ||
      record.favoriteId !== params.favoriteId
    ) {
      throw failure(ERROR_CODES.favoritePlanExpired);
    }
    if (record.expectedRevision !== params.expectedRevision) {
      throw failure(ERROR_CODES.favoritePlanStale);
    }
    if (!params.remaps) {
      throw failure(ERROR_CODES.favoritePlanStale);
    }
    if (record.blockers.length) {
      throw failure(record.blockers[0]!.code);
    }
    if (
      this.toolModelsStateHash() !== record.toolModelsHash ||
      this.managedProfilesHash(record.affected) !== record.managedProfilesHash
    ) {
      throw failure(ERROR_CODES.favoritePlanStale);
    }
    const { resolution, affected, blockers, toolModelEntries, toolModelsTouched } =
      this.resolveOverwrite(this.favorites.get(params.favoriteId), params.next, params.remaps);
    if (
      blockers.length ||
      canon(affected) !== canon(record.affected) ||
      canon(toolModelEntries) !== canon(record.toolModelEntries) ||
      toolModelsTouched !== record.toolModelsTouched ||
      canon(resolution.remaps) !== canon(record.remaps) ||
      canon(resolution.resolved) !== canon(createFavoriteRequestSchema.parse(record.resolved))
    ) {
      throw failure(ERROR_CODES.favoritePlanStale);
    }
    for (const item of record.items) {
      if (item.public.projection.blockers.length) {
        throw failure(item.public.projection.blockers[0]!.code);
      }
      if (item.fingerprint !== this.fingerprintOf(record.resolved, item.public)) {
        throw failure(ERROR_CODES.favoritePlanStale);
      }
    }
    return {
      resolved: record.resolved,
      remaps: record.remaps,
      toolModelEntries: record.toolModelEntries,
      toolModelsTouched: record.toolModelsTouched,
    };
  }

  consumeOverwrite(approvalId: string): void {
    this.overwrites.delete(approvalId);
  }

  prepareRegularUpdate(favorite: ModelFavorite, draft: FavoriteInput) {
    const { resolution, affected, blockers, toolModelEntries, toolModelsTouched } =
      this.resolveOverwrite(favorite, draft, []);
    if (
      blockers.length ||
      affected.some((row) => row.collectionManaged && row.profile !== undefined)
    ) {
      throw failure(ERROR_CODES.favoriteConnectionInUse);
    }
    return {
      resolved: resolution.resolved,
      remaps: resolution.remaps,
      toolModelEntries,
      toolModelsTouched,
    };
  }

  private resolveOverwrite(
    favorite: ModelFavorite,
    draft: FavoriteInput,
    remaps: OverwriteRemap[],
  ) {
    // Tool-model options follow the template selection without per-model decisions.
    // Only ordinary linked profiles participate, except for legacy orphaned drafts whose
    // applied projection is the sole remaining record of their original connection.
    const draftItems = this.toolModels.favoriteDraftItems(favorite.id);
    const refs: OverwriteReference[] = this.linkedReferences(favorite.id);
    const legacyOwners = draftItems.flatMap((item) => {
      const orphaned =
        item.itemId === item.connectionId &&
        !favorite.connections.some((connection) => connection.id === item.connectionId);
      if (!orphaned) {
        return [];
      }
      const profile = this.profiles
        .peek(item.harness)
        .find(
          (candidate) =>
            candidate.name === item.profile &&
            candidate.modelFavorite?.favoriteId === favorite.id &&
            candidate.modelFavorite.collectionOverrides !== undefined,
        );
      if (!profile?.modelFavorite) {
        return [];
      }
      const ref: OverwriteReference = {
        harness: item.harness,
        profile: profile.name,
        connectionId: profile.modelFavorite.connectionId,
        link: profile.modelFavorite,
      };
      return [{ item, ref }];
    });
    refs.push(...legacyOwners.map(({ ref }) => ref));
    const resolution = resolveOverwriteRemaps({ current: favorite, draft, refs, remaps });
    if (resolution.problems.length) {
      throw failure(resolution.problems[0]!.code);
    }
    const resolved = createFavoriteRequestSchema.safeParse(resolution.resolved);
    const affected = resolution.affected.map((row) => {
      const active = this.activation.getActive(row.harness);
      return {
        ...row,
        inUse: row.profile !== undefined && active?.name === row.profile,
      };
    });
    const choices = new Map(affected.map((row) => [overwriteReferenceKey(row), row.connectionId]));
    const blockers: OverwritePreview['blockers'] = affected.flatMap((row) =>
      row.connectionId
        ? []
        : [
            {
              code: ERROR_CODES.favoriteConnectionInUse,
              harness: row.harness,
              profile: row.profile,
              model: row.from.requestModelId || row.from.connectionId,
            },
          ],
    );
    let toolModelEntries: ToolModelRemap[] = [];
    const toolModelsTouched = draftItems.length > 0;
    if (!resolved.success) {
      blockers.push({ code: ERROR_CODES.favoriteConnectionInUse });
    } else {
      resolution.resolved = resolved.data;
      for (const item of draftItems) {
        const key = overwriteReferenceKey({ harness: item.harness, itemId: item.itemId });
        const retained = resolved.data.connections.find((entry) => entry.id === item.connectionId);
        if (retained && pickProtocolForHarness(retained, item.harness)) {
          continue;
        }
        const previous = favorite.connections.find((entry) => entry.id === item.connectionId);
        const equivalents = previous
          ? resolved.data.connections.filter(
              (entry) =>
                entry.id !== previous.id &&
                entry.providerId === previous.providerId &&
                entry.endpointKey === previous.endpointKey &&
                entry.requestModelId === previous.requestModelId &&
                pickProtocolForHarness(entry, item.harness),
            )
          : [];
        if (equivalents.length === 1) {
          choices.set(key, equivalents[0]!.id);
        } else {
          const inherited = legacyOwners.find((candidate) => candidate.item.itemId === item.itemId);
          const connectionId = inherited
            ? choices.get(overwriteReferenceKey(inherited.ref))
            : undefined;
          if (connectionId) {
            choices.set(key, connectionId);
          }
        }
      }
      toolModelEntries = draftItems.flatMap((item): ToolModelRemap[] => {
        const connectionId = choices.get(
          overwriteReferenceKey({ harness: item.harness, itemId: item.itemId }),
        );
        return connectionId ? [{ harness: item.harness, itemId: item.itemId, connectionId }] : [];
      });
      if (blockers.length === 0) {
        blockers.push(
          ...this.toolModels.checkFavoriteRemaps(favorite.id, resolved.data, toolModelEntries),
        );
      }
    }
    return { resolution, affected, blockers, toolModelEntries, toolModelsTouched };
  }

  private managedProfilesHash(affected: OverwritePreview['affected']): string {
    return hash(
      affected.flatMap((row) =>
        row.collectionManaged && row.profile !== undefined
          ? [this.profiles.fingerprint(row.harness, row.profile)]
          : [],
      ),
    );
  }

  private toolModelsStateHash(): string {
    return hash(this.files.readOptional(this.environment.files.toolModels) ?? null);
  }

  /** Linked profiles read without the endpoint-repair write that `list` performs. */
  private linkedReferences(favoriteId: string): OverwriteReference[] {
    return HARNESS_IDS.flatMap((harness) =>
      this.profiles.peek(harness).flatMap((profile) =>
        profile.modelFavorite?.favoriteId === favoriteId &&
        !profile.modelFavorite.collectionOverrides
          ? [
              {
                harness,
                profile: profile.name,
                connectionId: profile.modelFavorite.connectionId,
                link: profile.modelFavorite,
              },
            ]
          : [],
      ),
    );
  }

  operation(requestId: string): FavoriteOperation {
    const receipts = this.journal
      .list()
      .filter((receipt) => receipt.favoriteRequest?.requestId === requestId)
      .toSorted((a, b) => a.favoriteRequest!.item - b.favoriteRequest!.item);
    return {
      requestId,
      items: [
        ...receipts.map((receipt) => ({
          harness: receipt.harness,
          profile: receipt.profile,
          operationId: receipt.id,
          code: receipt.favoriteResult?.code,
          status:
            receipt.state === 'committed' || receipt.state === 'metadata-committed'
              ? (receipt.favoriteResult?.status ?? 'applied')
              : receipt.state === 'rolled-back' || receipt.state === 'degraded'
                ? 'failed'
                : 'skipped',
        })),
        ...(receipts[0]?.favoriteRequest?.targets ?? [])
          .filter(
            (target) =>
              !receipts.some(
                (receipt) =>
                  receipt.harness === target.harness && receipt.profile === target.profile,
              ),
          )
          .map((target) => ({
            ...target,
            status: 'skipped' as const,
            code: ERROR_CODES.favoritePlanExpired,
          })),
      ],
    };
  }

  apply(id: string, requestId: string, session: string): FavoriteOperation {
    const receipts = this.journal
      .list()
      .filter((receipt) => receipt.favoriteRequest?.requestId === requestId);
    if (receipts.length) {
      if (receipts.some((receipt) => receipt.favoriteRequest?.planId !== id)) {
        throw failure(ERROR_CODES.favoriteIdempotencyConflict);
      }
      return this.operation(requestId);
    }
    const plan = this.plans.get(id);
    if (
      !plan ||
      plan.user !== this.environment.dataDir ||
      plan.session !== session ||
      Date.parse(plan.public.expiresAt) < Date.now()
    ) {
      throw failure(ERROR_CODES.favoritePlanExpired);
    }
    for (const prepared of plan.items) {
      if (!this.matchesFingerprint(plan.favoriteId, prepared)) {
        throw failure(ERROR_CODES.favoritePlanStale);
      }
      if (prepared.public.projection.blockers.length) {
        throw failure(prepared.public.projection.blockers[0]!.code);
      }
    }
    this.backups.create('apply', {
      action: 'apply',
      name: this.favorites.get(plan.favoriteId).name,
      tools: plan.items.map((item) => item.public.harness),
    });
    const result: FavoriteOperation = { requestId, items: [] };
    for (const [index, prepared] of plan.items.entries()) {
      const item = prepared.public;
      if (!this.matchesFingerprint(plan.favoriteId, prepared)) {
        throw failure(ERROR_CODES.favoritePlanStale);
      }
      if (item.projection.blockers.length) {
        throw failure(item.projection.blockers[0]!.code);
      }
      const unchanged =
        item.existing &&
        item.diff.length === 0 &&
        (item.mode === 'save' ||
          (this.activation.getActive(item.harness)?.name === item.profile &&
            item.nativeFiles.every((file) => !file.changed)));
      try {
        this.liveWrite.transaction(
          {
            kind: 'favorite-apply',
            harness: item.harness,
            profile: item.profile,
            writes: unchanged ? [] : prepared.writes,
            metadata:
              item.mode === 'activate' && !unchanged ? ['profiles', 'active'] : ['profiles'],
            favoriteRequest: {
              version: 1,
              requestId,
              planId: id,
              item: index,
              approvalHash: hash(plan.public),
              targets: plan.items.map((entry) => ({
                harness: entry.public.harness,
                profile: entry.public.profile,
              })),
            },
            favoriteResult: { status: unchanged ? 'unchanged' : 'applied' },
            beforeWrites:
              item.mode === 'activate' && !unchanged
                ? () => this.activation.commitFavorite(item.harness, prepared.profile)
                : undefined,
          },
          () => {
            if (unchanged) {
              this.profiles.setFavoriteLink(item.harness, item.profile, prepared.link);
              return;
            }
            if (item.existing) {
              this.profiles.setFavoriteLink(item.harness, item.profile, undefined);
            }
            this.profiles.upsert(item.harness, prepared.input, !item.existing);
            this.profiles.setFavoriteLink(item.harness, item.profile, prepared.link);
          },
        );
        if (item.mode === 'activate' && !unchanged) {
          try {
            this.activation.refreshEnv();
          } catch {
            const receipt = this.journal
              .list()
              .find(
                (entry) =>
                  entry.favoriteRequest?.requestId === requestId &&
                  entry.favoriteRequest.item === index,
              );
            if (receipt) {
              this.journal.setFavoriteResult(receipt.id, {
                status: unchanged ? 'unchanged' : 'applied',
                code: WARNING_CODES.envRebuildFailed,
              });
            }
          }
        }
      } catch (error) {
        result.items.push({
          harness: item.harness,
          profile: item.profile,
          status: 'failed',
          code: error instanceof HttpError ? error.code : ERROR_CODES.requestFailed,
        });
        if (
          this.journal
            .list()
            .some(
              (receipt) =>
                receipt.favoriteRequest?.requestId === requestId && receipt.state === 'degraded',
            ) ||
          !this.journal
            .list()
            .some(
              (receipt) =>
                receipt.favoriteRequest?.requestId === requestId &&
                receipt.favoriteRequest.item === index,
            )
        ) {
          break;
        }
      }
    }
    this.plans.delete(id);
    return {
      requestId,
      items: [
        ...this.operation(requestId).items,
        ...result.items.filter(
          (item) =>
            !this.operation(requestId).items.some(
              (saved) => saved.harness === item.harness && saved.profile === item.profile,
            ),
        ),
      ],
    };
  }

  private buildNativeFilesPreview(
    targets: ReturnType<HarnessAdapter['targets']>,
    current: Record<string, string | undefined>,
    writes: PlannedWrite[],
    redactKeys: string[],
  ): FavoritePlanItem['nativeFiles'] {
    return writes
      .filter((write) => !targets.find((target) => target.key === write.key)?.untracked)
      .map((write) => ({
        key: write.key,
        changed: current[write.key] !== write.content,
        before: favoriteNativePreview(
          write.format,
          current[write.key],
          redactKeys,
          write.key === 'credentials',
        ),
        after: favoriteNativePreview(
          write.format,
          write.content,
          redactKeys,
          write.key === 'credentials',
        ),
      }));
  }

  /**
   * When a template creates/updates multiple providers for Claude Desktop or Codex in one
   * plan, merge the non-active providers' configLibrary entries / `[model_providers.*]`
   * tables into the active item's writes so they are written atomically without clobbering.
   */
  private foldMultiProviderWrites(favoriteId: string, items: PreparedItem[]): void {
    this.foldClaudeDesktopEntries(favoriteId, items);
    this.foldCodexProviders(favoriteId, items);
  }

  private foldClaudeDesktopEntries(favoriteId: string, items: PreparedItem[]): void {
    const active = items.find(
      (item) =>
        item.public.harness === 'claude-desktop' &&
        item.public.mode === 'activate' &&
        item.public.projection.blockers.length === 0,
    );
    const siblings = items.filter(
      (item) =>
        item !== active &&
        item.public.harness === 'claude-desktop' &&
        item.public.projection.blockers.length === 0,
    );
    if (!active || !siblings.length) {
      return;
    }
    const adapter = this.adapters.get('claude-desktop');
    if (!(adapter instanceof ClaudeDesktopAdapter)) {
      return;
    }
    const metaWrite = active.writes.find((write) => write.key === 'libraryMeta');
    if (!metaWrite) {
      return;
    }
    const targets = [...adapter.targets(active.profile)];
    const current: Record<string, string | undefined> = Object.fromEntries(
      targets.map((target) => [target.key, this.files.readOptional(target.path)]),
    );
    const redactKeys = [
      active.profile.apiKey,
      ...siblings.map((sibling) => sibling.profile.apiKey),
      ...this.vault.credentialsForRedaction(),
    ];
    for (const sibling of siblings) {
      for (const target of adapter.targets(sibling.profile)) {
        if (!targets.some((existing) => existing.key === target.key)) {
          targets.push(target);
          current[target.key] = this.files.readOptional(target.path);
        }
      }
      const merged = adapter.mergeLibraryEntry(
        metaWrite.content,
        sibling.profile,
        current[`gatewayEntry:${sibling.profile.extras.desktopEntryId ?? ''}`],
      );
      metaWrite.content = merged.metaJson;
      const entryTarget =
        adapter.resolveTarget(merged.key) ?? targets.find((t) => t.key === merged.key);
      if (entryTarget) {
        const existingWrite = active.writes.find((write) => write.key === merged.key);
        if (existingWrite) {
          existingWrite.content = merged.entryJson;
        } else {
          active.writes.push({
            key: entryTarget.key,
            path: entryTarget.path,
            format: entryTarget.format,
            content: merged.entryJson,
          });
        }
      }
    }
    active.public.nativeFiles = this.buildNativeFilesPreview(
      targets,
      current,
      active.writes,
      redactKeys,
    );
    active.fingerprint = this.fingerprint(favoriteId, active.public);
  }

  private foldCodexProviders(favoriteId: string, items: PreparedItem[]): void {
    const active = items.find(
      (item) =>
        item.public.harness === 'codex' &&
        item.public.mode === 'activate' &&
        item.public.projection.blockers.length === 0,
    );
    const siblings = items.filter(
      (item) =>
        item !== active &&
        item.public.harness === 'codex' &&
        item.public.projection.blockers.length === 0,
    );
    if (!active || !siblings.length) {
      return;
    }
    const adapter = this.adapters.get('codex');
    if (!(adapter instanceof CodexAdapter)) {
      return;
    }
    const configWrite = active.writes.find((write) => write.key === 'config');
    if (!configWrite) {
      return;
    }
    const targets = adapter.targets();
    const current: Record<string, string | undefined> = Object.fromEntries(
      targets.map((target) => [target.key, this.files.readOptional(target.path)]),
    );
    configWrite.content = adapter.renderAdditionalProviders(
      configWrite.content,
      current.config,
      siblings.map((sibling) => sibling.profile),
    );
    const redactKeys = [
      active.profile.apiKey,
      ...siblings.map((sibling) => sibling.profile.apiKey),
      ...this.vault.credentialsForRedaction(),
    ];
    active.public.nativeFiles = this.buildNativeFilesPreview(
      targets,
      current,
      active.writes,
      redactKeys,
    );
    active.fingerprint = this.fingerprint(favoriteId, active.public);
  }

  private matchesFingerprint(favoriteId: string, prepared: PreparedItem): boolean {
    try {
      return prepared.fingerprint === this.fingerprint(favoriteId, prepared.public);
    } catch {
      // Deleted or unreadable dependencies invalidate an approval just like changed values.
      return false;
    }
  }

  private fingerprint(favoriteId: string, item: FavoritePlanItem): string {
    return this.fingerprintOf(this.favorites.get(favoriteId), item);
  }

  /** Everything a plan item's writes depend on, against the template it will run with. */
  private fingerprintOf(favorite: ModelFavorite, item: FavoritePlanItem): string {
    const connection = favorite.connections.find((entry) => entry.id === item.connectionId);
    return hash({
      favorite,
      profile: this.profiles.fingerprint(item.harness, item.profile),
      credential: connection ? this.vault.decrypt(connection.providerId) : null,
      provider: connection ? this.vault.get(connection.providerId) : null,
      active: this.activation.fingerprint(item.harness),
      files: this.adapters
        .get(item.harness)
        .targets()
        .filter((target) => !target.untracked)
        .map((target) => [target.key, this.files.readOptional(target.path)]),
    });
  }
}

function canon(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canon).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .toSorted(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canon(entry)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
function deterministicUuid(seed: string): string {
  const bytes = createHash('sha256').update(seed).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
function failure(code: string): HttpError {
  return new HttpError(409, code, { code: code as (typeof ERROR_CODES)[keyof typeof ERROR_CODES] });
}
function snapshot(profile: ProfilePublic, baseline: FavoriteProjection): FavoriteProjection {
  return {
    harness: profile.harness,
    model: profile.model,
    providerId: profile.providerId ?? '',
    providerEndpoint: profile.providerEndpoint ?? '',
    extras: Object.fromEntries(
      Object.keys(baseline.extras).map((key) => [key, profile.extras[key] ?? null]),
    ),
  };
}
