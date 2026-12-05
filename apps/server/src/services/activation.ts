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
import { IEnvironmentService } from './environment';
import { IFileService } from './files';
import { ILiveWriteService, type PlannedWrite } from './live-write';
import { ILogService } from './log';
import { type DecryptedProfile, IProfileService } from './profiles';
import { IHarnessRegistry } from './registry';
import { IToolModelsService } from './tool-models';

export type ActivationResult = {
  envFile: string;
  operationId: string;
  warnings: LocalizedMessage[];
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
  activate(harness: HarnessId, name: string, modelItemId?: string): ActivationResult;
  activateOfficial(harness: HarnessId): ActivationResult;
  syncProfile(harness: HarnessId, name: string): void;
  preview(harness: HarnessId, name: string, modelItemId?: string): PreviewTarget[];
  previewOfficial(harness: HarnessId): PreviewTarget[];
  /**
   * The exact writes the current ACTIVE state would produce (named profile or official
   * login), overrides included. Renders only; nothing is written to disk.
   */
  expectedWrites(harness: HarnessId): PlannedWrite[];
  /** Keeps live files and active pointers in step after an edit or rename. */
  reconcileProfileUpdate(harness: HarnessId, previousName: string, nextName: string): void;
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
    return this.profiles.decrypt(harness, stored.name);
  }

  fingerprint(harness: HarnessId): string {
    return this.store.fingerprint(harness);
  }

  prepareFavorite(harness: HarnessId, profile: AdapterProfile): PlannedWrite[] {
    const adapter = this.adapters.get(harness);
    adapter.validate?.(profile);
    const targets = adapter.targets();
    return this.toWrites(targets, adapter.render(profile, this.readCurrent(targets)));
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
    const itemId = stored.tool_model_id ?? legacyItemId;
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

  activate(harness: HarnessId, name: string, modelItemId?: string): ActivationResult {
    const adapter = this.adapters.get(harness);
    const collection =
      modelItemId || !this.profiles.get(harness, name)
        ? this.toolModels.collectionProfile(harness, { name, modelItemId })
        : undefined;
    const profile = collection ?? this.profiles.decrypt(harness, name);
    adapter.validate?.(profile);

    const warnings: LocalizedMessage[] = [];
    const active = this.store.read();
    const writes = this.expectedNamedWrites(
      harness,
      name,
      collection?.toolModelId,
      collection?.toolModelItemId,
    );
    // The active pointer commits inside the transaction, so the live files and the
    // record of what is live can never end up describing different profiles.
    const operationId = this.liveWrite.transaction(
      {
        kind: 'activate',
        harness,
        profile: name,
        writes,
        metadata: ['active', 'profiles'],
        beforeWrites: () => this.backfillPrevious(adapter, active[harness], name, warnings),
      },
      (id) => {
        this.store.commitFavorite(
          harness,
          profile,
          collection?.toolModelId,
          collection?.toolModelItemId,
        );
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

    return { envFile: this.environment.files.env, operationId, warnings };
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
    return { envFile: this.environment.files.env, operationId, warnings };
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
    const adapter = this.adapters.get(harness);
    const collection =
      modelItemId || !this.profiles.get(harness, name)
        ? this.toolModels.collectionProfile(harness, { name, modelItemId })
        : undefined;
    const profile = collection ?? this.profiles.decrypt(harness, name);
    const targets = adapter.targets();
    const current = this.readCurrent(targets);
    return this.expectedNamedWrites(
      harness,
      name,
      collection?.toolModelId,
      collection?.toolModelItemId,
    ).flatMap(({ key, content }) => {
      const target = this.requireTarget(targets, key);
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
    });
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
    const adapter = this.adapters.get(harness);
    if (previousName !== nextName && adapter.revoke) {
      const profile = this.profiles.decrypt(harness, nextName);
      const previousProfile = { ...profile, name: previousName };
      const targets = adapter.targets();
      const rendered = adapter.revoke(previousProfile, this.readCurrent(targets));
      this.liveWrite.apply({
        kind: 'revoke',
        harness,
        profile: previousName,
        writes: this.toWrites(targets, rendered),
      });
    }

    if (this.store.get(harness)?.name !== previousName) {
      return;
    }
    this.activate(harness, nextName);
  }

  prepareDelete(harness: HarnessId, name: string): void {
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

  /** The exact content for a named profile or one model inside a template binding. */
  private expectedNamedWrites(
    harness: HarnessId,
    name: string,
    bindingId?: string,
    modelItemId?: string,
  ): PlannedWrite[] {
    const adapter = this.adapters.get(harness);
    const collection = bindingId
      ? this.toolModels.collectionProfile(harness, { itemId: bindingId, modelItemId })
      : modelItemId || !this.profiles.get(harness, name)
        ? this.toolModels.collectionProfile(harness, { name, modelItemId })
        : undefined;
    const profile = collection ?? this.profiles.decrypt(harness, name);
    const targets = adapter.targets();
    let current = this.readCurrent(targets);
    const register = adapter.renderCollectionModel ?? adapter.renderAvailable;
    if (register) {
      for (const entry of this.toolModels.collectionModelProfiles(harness)) {
        if (entry.toolModelId !== collection?.toolModelItemId) {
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

  private toWrites(targets: AdapterTarget[], rendered: Record<string, string>): PlannedWrite[] {
    return Object.entries(rendered).map(([key, content]) => {
      const target = this.requireTarget(targets, key);
      return { key: target.key, path: target.path, format: target.format, content };
    });
  }

  private requireTarget(targets: AdapterTarget[], key: string): AdapterTarget {
    const target = targets.find((candidate) => candidate.key === key);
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

  private writeEnv(active: ActiveStore): void {
    const lines = [
      '# Generated by harness-switch.',
      '# Native config files are already written on activation; this file is only a',
      '# compatibility layer for shells and tools that expect environment variables.',
      '# It contains secrets. Do not commit it.',
    ];

    for (const adapter of this.adapters.all()) {
      const entry = active[adapter.id];
      if (!entry) {
        continue;
      }
      if (entry.official) {
        lines.push('', `# ${this.harnesses.label(adapter.id)} / 官方登录`);
        lines.push('# 使用工具自身的官方账号登录，不注入环境变量。');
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
      lines.push('', `# ${this.harnesses.label(adapter.id)} / ${entry.name}`);
      if (Object.keys(vars).length === 0) {
        lines.push(`# ${adapter.envNote ?? '该工具不读取环境变量凭据。'}`);
        continue;
      }
      for (const [key, value] of Object.entries(vars)) {
        if (value) {
          lines.push(`export ${key}=${shellQuote(value)}`);
        }
      }
    }

    this.files.writeSecure(this.environment.files.env, `${lines.join('\n')}\n`);
  }
}

function shellQuote(value: string): string {
  return `'${String(value || '').replace(/'/g, `'"'"'`)}'`;
}
