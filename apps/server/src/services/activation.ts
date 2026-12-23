import type {
  ActivePublic,
  HarnessId,
  LocalizedMessage,
  PreviewTarget,
} from '@seaveyon/harness-switch-shared';
import { ERROR_CODES, WARNING_CODES } from '@seaveyon/harness-switch-shared';
import { HttpError } from '../common/errors';
import { createDecorator, inject } from '../di';
import { type ActiveEntry, type ActiveStore, IActivationStore } from './activation-store';
import type { AdapterProfile, AdapterTarget, CurrentFiles, HarnessAdapter } from './adapters';
import { IAdapterRegistry } from './adapters';
import { slugify } from './adapters/serialize';
import { type FileSnapshot } from './backup';
import { IEnvironmentService } from './environment';
import { IFileService } from './files';
import { ILiveWriteService, type PlannedWrite } from './live-write';
import { ILogService } from './log';
import { type DecryptedProfile, IProfileService } from './profiles';
import { IHarnessRegistry } from './registry';
import { IToolModelsService } from './tool-models';

export type ActivationResult = {
  envFile: string;
  /** Written beside env.sh on Windows, where PowerShell cannot source a POSIX script. */
  envPsFile?: string;
  operationId: string;
  warnings: LocalizedMessage[];
};

/** The values a named activation, preview or launch renders from. */
export type ResolvedExecution = {
  profile: DecryptedProfile;
  /** Template binding identity, for a virtual collection profile. */
  toolModelId?: string;
  /** The collection item a launch selects, when it names one. */
  toolModelItemId?: string;
};

export interface IActivationService {
  fingerprint(harness: HarnessId): string;
  readonly _serviceBrand: undefined;
  getActive(harness: HarnessId): ActivePublic | null;
  /** Decrypted active values for diagnostics; collection items fall back to their active snapshot. */
  decryptActive(harness: HarnessId): DecryptedProfile | null;
  prepareFavorite(harness: HarnessId, profile: AdapterProfile): PlannedWrite[];
  commitFavorite(
    harness: HarnessId,
    profile: AdapterProfile,
    toolModelId?: string,
    toolModelItemId?: string,
  ): void;
  refreshEnv(): void;
  /** `bindingId` selects a template binding recorded under `name`; `modelItemId` a model inside it. */
  activate(
    harness: HarnessId,
    name: string,
    modelItemId?: string,
    bindingId?: string,
  ): ActivationResult;
  activateOfficial(harness: HarnessId): ActivationResult;
  syncProfile(harness: HarnessId, name: string): void;
  preview(harness: HarnessId, name: string, modelItemId?: string): PreviewTarget[];
  previewOfficial(harness: HarnessId): PreviewTarget[];
  /**
   * The values a named launch renders from: a template binding, an applied collection
   * item, or an ordinary profile. Renders nothing and writes nothing.
   */
  resolveExecution(
    harness: HarnessId,
    name: string,
    modelItemId?: string,
    bindingId?: string,
  ): ResolvedExecution;
  /**
   * The exact writes the current ACTIVE state would produce (named profile or official
   * login), overrides included. Renders only; nothing is written to disk.
   */
  expectedWrites(harness: HarnessId): PlannedWrite[];
  /** Keeps live files and active pointers in step after an edit or rename. */
  reconcileProfileUpdate(harness: HarnessId, previousName: string, nextName: string): void;
  /**
   * Whether an edit that persists `previousName` as `nextName` rewrites a native file or
   * moves the pointer. These are exactly the writes `reconcileProfileUpdate` and
   * `syncProfile` make, so an edit takes its native and pointer snapshots, and has to be
   * able to read the live files, only when there is one: a store-only edit of an
   * inactive profile still saves while a live file is unreadable.
   */
  editWritesLive(harness: HarnessId, previousName: string, nextName: string): boolean;
  /** Every native file of the harness as it is on disk, taken before an edit that may rewrite them. */
  snapshotNative(harness: HarnessId): FileSnapshot[];
  /** Puts back every native file that differs from the snapshot, hand edits included. */
  restoreNative(harness: HarnessId, snapshot: FileSnapshot[]): void;
  /**
   * The active store and the env file rebuilt from it, taken before an edit that may
   * move the pointer. Kept apart from the native snapshot because an edit can commit
   * the pointer and still render byte-identical native files.
   */
  snapshotPointer(): FileSnapshot[];
  /**
   * Puts the active store and the env file back where they differ from the snapshot.
   * Nothing is re-rendered: the caller has already put the native files back as they
   * were, and rendering the old profile again would write over them.
   */
  restorePointer(snapshot: FileSnapshot[]): void;
  /** Refuses to delete the active profile and clears additive leftovers otherwise. */
  prepareDelete(harness: HarnessId, name: string): void;
}

export const IActivationService = createDecorator<IActivationService>('activationService');

@inject(
  IEnvironmentService,
  IFileService,
  IHarnessRegistry,
  IProfileService,
  IAdapterRegistry,
  ILiveWriteService,
  ILogService,
  IActivationStore,
  IToolModelsService,
)
export class ActivationService implements IActivationService {
  declare readonly _serviceBrand: undefined;

  constructor(
    private readonly environment: IEnvironmentService,
    private readonly files: IFileService,
    private readonly harnesses: IHarnessRegistry,
    private readonly profiles: IProfileService,
    private readonly adapters: IAdapterRegistry,
    private readonly liveWrite: ILiveWriteService,
    private readonly log: ILogService,
    private readonly store: IActivationStore,
    private readonly toolModels: IToolModelsService,
  ) {}

  getActive(harness: HarnessId): ActivePublic | null {
    const stored = this.store.get(harness);
    if (!stored) {
      return null;
    }
    const current = this.activeCollection(harness, stored);
    return {
      name: current?.name ?? stored.name,
      baseUrl: stored.base_url || '',
      model: stored.model || '',
      official: stored.official === true,
      ...((current?.toolModelId ?? stored.tool_model_id)
        ? { toolModelId: current?.toolModelId ?? stored.tool_model_id }
        : {}),
      ...((current?.toolModelItemId ?? stored.tool_model_item_id)
        ? { toolModelItemId: current?.toolModelItemId ?? stored.tool_model_item_id }
        : {}),
    };
  }

  decryptActive(harness: HarnessId): DecryptedProfile | null {
    const stored = this.store.get(harness);
    if (!stored || stored.official) {
      return null;
    }
    const current = this.activeCollection(harness, stored);
    if (current) {
      return current;
    }
    if (stored.tool_model_id) {
      return {
        name: stored.name,
        baseUrl: stored.base_url,
        apiKey: stored.api_key,
        model: stored.model,
        extras: stored.extras ?? {},
        overrides: {},
      };
    }
    // A standalone collection item has no binding of its own; what is live is the snapshot
    // of its last application, not whatever the source profile says now.
    const applied =
      stored.tool_model_item_id &&
      this.toolModels.collectionNativeProfile(harness, stored.tool_model_item_id);
    return applied
      ? { ...applied.profile, overrides: {} }
      : this.profiles.decrypt(harness, stored.name);
  }

  fingerprint(harness: HarnessId): string {
    return this.store.fingerprint(harness);
  }

  prepareFavorite(harness: HarnessId, profile: AdapterProfile): PlannedWrite[] {
    const adapter = this.adapters.get(harness);
    this.toolModels.assertCollectionScope(harness);
    adapter.validate?.(profile);
    const targets = adapter.targets(profile);
    return this.toWrites(targets, adapter.render(profile, this.readCurrent(targets)), adapter);
  }

  commitFavorite(
    harness: HarnessId,
    profile: AdapterProfile,
    toolModelId?: string,
    toolModelItemId?: string,
  ): void {
    const adapter = this.adapters.get(harness);
    this.backfillPrevious(adapter, this.store.get(harness), profile.name, []);
    this.store.commitFavorite(harness, profile, toolModelId, toolModelItemId);
  }

  /** Upgrade pre-binding active records without changing the model that was live. */
  private activeCollection(harness: HarnessId, stored: ActiveEntry) {
    if (stored.official) {
      return undefined;
    }
    const legacyItemId =
      stored.tool_model_id || this.profiles.get(harness, stored.name)
        ? undefined
        : this.toolModels.collectionItemId(harness, stored.name);
    const itemId = stored.tool_model_id ?? stored.tool_model_item_id ?? legacyItemId;
    if (!itemId) {
      return undefined;
    }
    const detected = this.toolModels.collectionProfile(harness, { itemId });
    const selectedItemId =
      stored.tool_model_item_id ??
      legacyItemId ??
      (detected && detected.toolModelId !== itemId ? itemId : undefined);
    const current = selectedItemId
      ? this.toolModels.collectionProfile(harness, { itemId, modelItemId: selectedItemId })
      : detected;
    if (
      !current ||
      (stored.tool_model_id === current.toolModelId &&
        stored.tool_model_item_id === current.toolModelItemId)
    ) {
      return current;
    }
    const active = this.store.read();
    active[harness] = {
      ...stored,
      tool_model_id: current.toolModelId,
      tool_model_item_id: current.toolModelItemId,
    };
    this.store.write(active);
    return current;
  }

  refreshEnv(): void {
    this.writeEnv(this.store.read());
  }

  activate(
    harness: HarnessId,
    name: string,
    modelItemId?: string,
    bindingId?: string,
  ): ActivationResult {
    const adapter = this.adapters.get(harness);
    const { profile, toolModelId, toolModelItemId } = this.resolveExecution(
      harness,
      name,
      modelItemId,
      bindingId,
    );
    adapter.validate?.(profile);

    const warnings: LocalizedMessage[] = [];
    const active = this.store.read();
    const writes = this.expectedNamedWrites(harness, name, toolModelId, toolModelItemId);
    // The active pointer commits inside the transaction, so the live files and the
    // record of what is live can never end up describing different profiles.
    const operationId = this.liveWrite.transaction(
      {
        kind: 'activate',
        harness,
        profile: name,
        writes,
        metadata: [
          'active',
          'profiles',
          // Selecting another applied Pi model moves the collection's own default with it.
          ...(harness === 'pi' && toolModelItemId ? (['toolModels'] as const) : []),
        ],
        beforeWrites: () => this.backfillPrevious(adapter, active[harness], name, warnings),
      },
      (id) => {
        this.store.commitFavorite(harness, profile, toolModelId, toolModelItemId);
        if (harness === 'pi' && toolModelItemId) {
          this.toolModels.commitAppliedDefault(harness, toolModelItemId);
        }
        return id;
      },
    );

    // The switch is already effective here, so a failure below is reported rather than
    // raised: throwing would tell the user it failed when it did not.
    try {
      this.writeEnv(this.store.read());
    } catch (error) {
      this.log.error('failed to rebuild env file', error);
      warnings.push({ code: WARNING_CODES.envRebuildFailed });
    }

    return { ...this.envResult(), operationId, warnings };
  }

  activateOfficial(harness: HarnessId): ActivationResult {
    const adapter = this.adapters.get(harness);
    if (!adapter.renderOfficial) {
      throw new HttpError(400, `${this.harnesses.label(harness)} 不支持官方账号登录模式`, {
        code: ERROR_CODES.officialLoginUnsupported,
        params: { harness: this.harnesses.label(harness) },
      });
    }

    const warnings: LocalizedMessage[] = [];
    const active = this.store.read();
    const previous = active[harness];
    const alreadyOfficial = previous?.official === true;

    // Always re-render even when already marked official: config.toml can drift
    // (Codex re-selects a leftover provider) while active.json still says official.
    const writes = this.expectedOfficialWrites(harness);
    const operationId = this.liveWrite.transaction(
      {
        kind: 'activate-official',
        harness,
        profile: '官方登录',
        writes,
        metadata: ['active', 'profiles'],
        beforeWrites: () => {
          if (!alreadyOfficial) {
            this.backfillPrevious(adapter, previous, '__official__', warnings);
          }
        },
      },
      (id) => {
        active[harness] = {
          name: '官方登录',
          base_url: '',
          api_key: '',
          model: '',
          extras: {},
          official: true,
        };
        this.store.write(active);
        return id;
      },
    );

    try {
      this.writeEnv(this.store.read());
    } catch (error) {
      this.log.error('failed to rebuild env file', error);
      warnings.push({ code: WARNING_CODES.officialEnvRebuildFailed });
    }
    return { ...this.envResult(), operationId, warnings };
  }

  syncProfile(harness: HarnessId, name: string): void {
    const adapter = this.adapters.get(harness);
    if (!adapter.renderAvailable) {
      return;
    }
    const profile = this.profiles.decrypt(harness, name);
    adapter.validate?.(profile);
    const targets = adapter.targets();
    const current = this.readCurrent(targets);
    this.liveWrite.apply({
      kind: 'sync',
      harness,
      profile: name,
      writes: this.toWrites(targets, adapter.renderAvailable(profile, current)),
    });
  }

  preview(harness: HarnessId, name: string, modelItemId?: string): PreviewTarget[] {
    const { profile, toolModelId, toolModelItemId } = this.resolveExecution(
      harness,
      name,
      modelItemId,
    );
    const adapter = this.adapters.get(harness);
    const targets = adapter.targets(profile);
    const current = this.readCurrent(targets);
    return this.expectedNamedWrites(harness, name, toolModelId, toolModelItemId).flatMap(
      ({ key, content }) => {
        const target = this.requireTarget(targets, key, adapter);
        if (target.untracked) {
          return [];
        }
        const override = profile.overrides[key];
        return [
          {
            key,
            label: target.label,
            path: target.path,
            format: target.format,
            content: override ?? content,
            overridden: override !== undefined,
            currentContent: current[key] ?? null,
          },
        ];
      },
    );
  }

  previewOfficial(harness: HarnessId): PreviewTarget[] {
    return this.expectedOfficialWrites(harness).map((write) => {
      const target = this.requireTarget(this.adapters.get(harness).targets(), write.key);
      return {
        key: write.key,
        label: target.label,
        path: write.path,
        format: write.format,
        content: write.content,
        overridden: false,
        currentContent: this.files.readOptional(write.path) ?? null,
      };
    });
  }

  reconcileProfileUpdate(harness: HarnessId, previousName: string, nextName: string): void {
    this.toolModels.assertCollectionScope(harness);
    if (previousName !== nextName && this.toolModels.profileReferenced(harness, previousName)) {
      // A reused name would let a new profile take over the old item's native slot.
      throw conflict();
    }
    const { revoke, reactivate } = this.editEffects(harness, previousName, nextName);
    if (revoke) {
      const previousProfile = { ...this.profiles.decrypt(harness, nextName), name: previousName };
      this.assertPiOrdinaryTarget(harness, previousProfile);
      const targets = this.adapters.get(harness).targets();
      const rendered = revoke(previousProfile, this.readCurrent(targets));
      this.liveWrite.apply({
        kind: 'revoke',
        harness,
        profile: previousName,
        writes: this.toWrites(targets, rendered),
      });
    }

    if (!reactivate) {
      return;
    }
    // An applied collection item is recorded under its source profile's name. Editing that
    // profile re-renders the item; activating the ordinary profile beside it would move the
    // tool's startup choice off the collection.
    this.activate(harness, nextName, this.itemOf(reactivate));
  }

  editWritesLive(harness: HarnessId, previousName: string, nextName: string): boolean {
    const { revoke, reactivate, sync } = this.editEffects(harness, previousName, nextName);
    return revoke !== undefined || reactivate !== undefined || sync;
  }

  /**
   * The live writes an edit persisting `previousName` as `nextName` makes: a rename
   * revokes the old name's native entries, the live ordinary profile is activated again,
   * and a harness that renders on its own is synced afterwards. A template binding live
   * under the name is not the ordinary profile beside it, so editing that profile must not
   * move the startup choice onto it. Read off the state before the edit persists, which
   * the edit itself does not change.
   */
  private editEffects(harness: HarnessId, previousName: string, nextName: string) {
    const adapter = this.adapters.get(harness);
    const active = this.store.get(harness);
    return {
      revoke: previousName !== nextName ? adapter.revoke?.bind(adapter) : undefined,
      reactivate: active?.name === previousName && !active.tool_model_id ? active : undefined,
      sync: adapter.renderAvailable !== undefined,
    };
  }

  snapshotNative(harness: HarnessId): FileSnapshot[] {
    return this.adapters
      .get(harness)
      .targets()
      .map((target) => ({
        key: target.key,
        path: target.path,
        content: this.files.readOptional(target.path),
      }));
  }

  restoreNative(harness: HarnessId, snapshot: FileSnapshot[]): void {
    this.putBack(harness, snapshot, (path, content) => {
      if (content === undefined) {
        this.files.remove(path);
      } else {
        this.files.writeUserFile(path, content);
      }
    });
  }

  snapshotPointer(): FileSnapshot[] {
    const { active, env, envPs } = this.environment.files;
    const snapshots: FileSnapshot[] = [
      { key: 'active', path: active, content: this.files.readOptional(active) },
      { key: 'env', path: env, content: this.files.readOptional(env) },
    ];
    if (process.platform === 'win32') {
      snapshots.push({ key: 'envPs', path: envPs, content: this.files.readOptional(envPs) });
    }
    return snapshots;
  }

  restorePointer(snapshot: FileSnapshot[]): void {
    // These files are the server's own, written 0600 where POSIX modes apply, which is
    // what `restore` keeps.
    this.putBack('pointer', snapshot, (path, content) => this.files.restore(path, content));
  }

  /**
   * Writes back only what differs from the snapshot, so an edit refused before its first
   * write leaves the disk untouched. Every failure is logged for the caller, which is
   * already throwing the error that triggered the rollback.
   */
  private putBack(
    scope: string,
    snapshot: FileSnapshot[],
    write: (path: string, content: string | undefined) => void,
  ): void {
    for (const { key, path, content } of snapshot) {
      if (this.files.readOptional(path) === content) {
        continue;
      }
      try {
        write(path, content);
      } catch (error) {
        this.log.error(`edit rollback: failed to restore ${scope}/${key}`, error);
      }
    }
  }

  /** The collection item an active record names, when it is a standalone item rather than a binding. */
  private itemOf(active: ActiveEntry): string | undefined {
    return active.tool_model_id ? undefined : active.tool_model_item_id;
  }

  prepareDelete(harness: HarnessId, name: string): void {
    this.toolModels.assertCollectionScope(harness);
    if (this.toolModels.profileReferenced(harness, name)) {
      throw conflict();
    }
    if (this.getActive(harness)?.name === name) {
      throw new HttpError(
        409,
        '不能删除当前已激活的配置，请先激活另一个配置，否则工具的 live 配置会留下孤儿条目',
        { code: ERROR_CODES.profileActiveDeleteForbidden },
      );
    }
    const adapter = this.adapters.get(harness);
    if (!adapter.revoke) {
      return;
    }
    const profile = this.profiles.decrypt(harness, name);
    this.assertPiOrdinaryTarget(harness, profile);
    if (
      harness === 'dsh' &&
      profile.extras.providerType === 'official' &&
      this.profiles
        .list('dsh')
        .some(
          (candidate) => candidate.name !== name && candidate.extras.providerType === 'official',
        )
    ) {
      // Duplicate legacy records share one native route and credential. Removing only
      // the stored duplicate must not revoke the route still owned by the survivor.
      return;
    }
    // Fail closed: if the provider cannot be removed from the live files, do not
    // delete the profile either, or the orphan entry would be left behind with
    // no record left to clean it up with.
    const targets = adapter.targets();
    const rendered = adapter.revoke(profile, this.readCurrent(targets));
    this.liveWrite.apply({
      kind: 'revoke',
      harness,
      profile: name,
      writes: this.toWrites(targets, rendered),
    });
  }

  /**
   * Writes the current live content back into the profile being switched away from, so
   * edits the user made directly in the CLI tool are not lost. Collection items have no
   * Profile record; their source of truth remains the tool-models draft.
   */
  private backfillPrevious(
    adapter: HarnessAdapter,
    previous: ActiveEntry | undefined,
    nextName: string,
    warnings: LocalizedMessage[],
  ): void {
    if (
      !adapter.backfill ||
      !previous ||
      previous.official ||
      previous.tool_model_id ||
      previous.tool_model_item_id ||
      previous.name === nextName
    ) {
      return;
    }
    try {
      const targets = adapter.targets();
      const values = adapter.backfill(
        {
          name: previous.name,
          baseUrl: previous.base_url,
          apiKey: previous.api_key,
          model: previous.model,
          extras: previous.extras ?? {},
        },
        this.readCurrent(targets),
      );
      this.profiles.applyBackfill(adapter.id, previous.name, values);
    } catch (error) {
      this.log.error(`failed to backfill ${adapter.id}/${previous.name}`, error);
      warnings.push({
        code: WARNING_CODES.backfillFailed,
        data: { profile: previous.name },
      });
    }
  }

  /** The exact content that would hit the disk for the current active state. */
  expectedWrites(harness: HarnessId): PlannedWrite[] {
    const active = this.store.get(harness);
    if (!active) {
      throw new HttpError(400, '该工具未激活任何配置，无可渲染的内容', {
        code: ERROR_CODES.noActiveProfile,
      });
    }
    if (active.official === true) {
      return this.expectedOfficialWrites(harness);
    }
    const collection = this.activeCollection(harness, active);
    return this.expectedNamedWrites(
      harness,
      active.name,
      collection?.toolModelId ?? active.tool_model_id,
      collection?.toolModelItemId ?? active.tool_model_item_id,
    );
  }

  /**
   * The values a named activation, preview or launch renders from: a template binding,
   * an applied Pi collection item, or an ordinary profile. Renders nothing.
   */
  resolveExecution(
    harness: HarnessId,
    name: string,
    modelItemId?: string,
    bindingId?: string,
  ): ResolvedExecution {
    return this.execution(harness, name, modelItemId, bindingId);
  }

  /**
   * A template binding wins over the name it is recorded under; an applied Pi item that
   * is not part of a binding is selected by item id alone; everything else is ordinary.
   */
  private execution(
    harness: HarnessId,
    name: string,
    modelItemId?: string,
    bindingId?: string,
  ): ResolvedExecution {
    this.toolModels.assertCollectionRebuildable(harness);
    const collection = bindingId
      ? this.toolModels.collectionProfile(harness, { itemId: bindingId, modelItemId })
      : modelItemId || !this.profiles.get(harness, name)
        ? this.toolModels.collectionProfile(harness, { name, modelItemId })
        : undefined;
    const applied =
      harness === 'pi' && modelItemId && !collection
        ? this.toolModels.collectionNativeProfile(harness, modelItemId)
        : undefined;
    const profile: DecryptedProfile =
      collection ??
      (applied ? { ...applied.profile, overrides: {} } : undefined) ??
      this.profiles.decrypt(harness, name);
    if (!collection && !applied) {
      this.assertPiOrdinaryTarget(harness, profile);
    }
    return {
      profile,
      toolModelId: collection?.toolModelId,
      toolModelItemId: collection?.toolModelItemId ?? applied?.itemId,
    };
  }

  /** The exact content for a named profile or one model inside a template binding. */
  private expectedNamedWrites(
    harness: HarnessId,
    name: string,
    bindingId?: string,
    modelItemId?: string,
  ): PlannedWrite[] {
    const adapter = this.adapters.get(harness);
    this.toolModels.assertCollectionScope(harness);
    const { profile, toolModelItemId } = this.execution(harness, name, modelItemId, bindingId);
    const targets = adapter.targets(profile);
    let current = this.readCurrent(targets);
    if (harness === 'pi' && adapter.renderToolModels) {
      // Every applied model is re-merged so a launch of one item never drops its siblings,
      // and an ordinary profile keeps the registered collection beside its own provider.
      const models = this.toolModels.collectionNativeProfiles('pi');
      const registered = adapter.renderToolModels(
        {
          models,
          previous: models.map((entry) => ({
            itemId: entry.itemId,
            providerId: entry.profile.extras.providerId,
            modelId: entry.profile.model,
          })),
          defaultItemId: toolModelItemId ?? null,
        },
        current,
      );
      current = { ...current, ...registered };
      if (toolModelItemId) {
        return this.toWrites(targets, {
          ...(current.models === undefined ? {} : { models: current.models }),
          ...(current.settings === undefined ? {} : { settings: current.settings }),
        });
      }
    }
    const register = adapter.renderCollectionModel ?? adapter.renderAvailable;
    if (register) {
      for (const entry of this.toolModels.collectionModelProfiles(harness)) {
        if (entry.toolModelId !== toolModelItemId) {
          current = { ...current, ...register.call(adapter, entry, current) };
        }
      }
    }
    const rendered = adapter.render(profile, current);
    for (const [key, content] of Object.entries(profile.overrides)) {
      // An override only makes sense for a file this harness owns; a stale key from an
      // earlier schema is ignored rather than written to an unknown path.
      if (targets.some((target) => target.key === key)) {
        rendered[key] = content;
      }
    }
    return this.toWrites(targets, rendered);
  }

  expectedOfficialWrites(harness: HarnessId): PlannedWrite[] {
    const adapter = this.adapters.get(harness);
    if (!adapter.renderOfficial) {
      throw new HttpError(400, `${this.harnesses.label(harness)} 不支持官方账号登录模式`, {
        code: ERROR_CODES.officialLoginUnsupported,
        params: { harness: this.harnesses.label(harness) },
      });
    }
    const active = this.store.get(harness);
    const profile =
      active && active.official !== true
        ? {
            name: active.name,
            baseUrl: active.base_url,
            apiKey: active.api_key,
            model: active.model,
            extras: active.extras ?? {},
          }
        : undefined;
    const targets = adapter.targets();
    const rendered = adapter.renderOfficial(profile, this.readCurrent(targets));
    return this.toWrites(targets, rendered);
  }

  /**
   * An ordinary Pi profile may not replace a whole file an applied collection holds a
   * stake in, nor land on a provider id the collection owns: either would write over
   * registered models that only the collection knows how to rebuild.
   */
  private assertPiOrdinaryTarget(harness: HarnessId, profile: DecryptedProfile): void {
    if (harness !== 'pi') {
      return;
    }
    this.toolModels.assertCollectionScope(harness);
    const applied = this.toolModels.collectionNativeProfiles('pi');
    if (
      applied.length > 0 &&
      ['models', 'settings', 'auth'].some((key) => profile.overrides[key] !== undefined)
    ) {
      throw conflict();
    }
    const id = slugify(profile.extras.providerId || profile.name, 'provider');
    if (applied.some((entry) => entry.profile.extras.providerId === id)) {
      throw conflict();
    }
  }

  private toWrites(
    targets: AdapterTarget[],
    rendered: Record<string, string>,
    adapter?: HarnessAdapter,
  ): PlannedWrite[] {
    return Object.entries(rendered).map(([key, content]) => {
      const target = this.requireTarget(targets, key, adapter);
      return { key: target.key, path: target.path, format: target.format, content };
    });
  }

  private requireTarget(
    targets: AdapterTarget[],
    key: string,
    adapter?: HarnessAdapter,
  ): AdapterTarget {
    const target =
      targets.find((candidate) => candidate.key === key) ?? adapter?.resolveTarget?.(key);
    if (!target) {
      throw new HttpError(500, `adapter produced unknown target ${key}`, {
        code: ERROR_CODES.adapterUnknownTarget,
        params: { key },
      });
    }
    return target;
  }

  private readCurrent(targets: AdapterTarget[]): CurrentFiles {
    const current: CurrentFiles = {};
    for (const target of targets) {
      current[target.key] = this.files.readOptional(target.path);
    }
    return current;
  }

  private envResult(): { envFile: string; envPsFile?: string } {
    const files = this.environment.files;
    return process.platform === 'win32'
      ? { envFile: files.env, envPsFile: files.envPs }
      : { envFile: files.env };
  }

  private writeEnv(active: ActiveStore): void {
    const header = [
      '# Generated by harness-switch.',
      '# Native config files are already written on activation; this file is only a',
      '# compatibility layer for shells and tools that expect environment variables.',
      '# It contains secrets. Do not commit it.',
    ];
    const lines = [...header];
    const psLines = [...header];

    for (const adapter of this.adapters.all()) {
      const entry = active[adapter.id];
      if (!entry) {
        continue;
      }
      const label = this.harnesses.label(adapter.id);
      if (entry.official) {
        lines.push('', `# ${label} / 官方登录`);
        psLines.push('', `# ${label} / 官方登录`);
        lines.push('# 使用工具自身的官方账号登录，不注入环境变量。');
        psLines.push('# 使用工具自身的官方账号登录，不注入环境变量。');
        continue;
      }
      const profile: AdapterProfile = {
        name: entry.name,
        baseUrl: entry.base_url,
        apiKey: entry.api_key,
        model: entry.model,
        extras: entry.extras ?? {},
      };
      const vars = adapter.envVars(profile);
      lines.push('', `# ${label} / ${entry.name}`);
      psLines.push('', `# ${label} / ${entry.name}`);
      if (Object.keys(vars).length === 0) {
        const note = `# ${adapter.envNote ?? '该工具不读取环境变量凭据。'}`;
        lines.push(note);
        psLines.push(note);
        continue;
      }
      for (const [key, value] of Object.entries(vars)) {
        if (value) {
          lines.push(`export ${key}=${shellQuote(value)}`);
          psLines.push(`$env:${key} = ${powerShellQuote(value)}`);
        }
      }
    }

    this.files.writeSecure(this.environment.files.env, `${lines.join('\n')}\n`);
    if (process.platform === 'win32') {
      // Windows PowerShell 5.1 reads a BOM-less .ps1 as ANSI; the UTF-8 BOM keeps
      // non-ASCII comments and values intact in both Windows PowerShell and pwsh.
      this.files.writeSecure(this.environment.files.envPs, `\uFEFF${psLines.join('\n')}\n`);
    }
  }
}

function conflict(): HttpError {
  return new HttpError(409, ERROR_CODES.toolModelsConflict, {
    code: ERROR_CODES.toolModelsConflict,
  });
}

function shellQuote(value: string): string {
  return `'${String(value || '').replace(/'/g, `'"'"'`)}'`;
}

/** PowerShell's single-quoted literal: only a single quote needs doubling. */
function powerShellQuote(value: string): string {
  return `'${String(value || '').replace(/'/g, "''")}'`;
}
