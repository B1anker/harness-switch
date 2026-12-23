import type {
  CreateProfileRequest,
  HarnessesResponse,
  HarnessId,
  HarnessSummary,
  ProfilePublic,
  TargetFileInspection,
  UpdateProfileRequest,
} from '@seaveyon/harness-switch-shared';
import { ERROR_CODES } from '@seaveyon/harness-switch-shared';
import { HttpError } from '../common/errors';
import { createDecorator, inject } from '../di';
import { IActivationService } from './activation';
import { IAdapterRegistry } from './adapters';
import type { FileSnapshot } from './backup';
import { IEnvironmentService } from './environment';
import { IFileService } from './files';
import { ILogService } from './log';
import { redactNativeTarget } from './model-favorite-preview';
import { IProbeCacheService } from './probe-cache';
import { IProfileService } from './profiles';
import { IHarnessRegistry } from './registry';
import { IToolModelsService } from './tool-models';
import { IVaultService } from './vault';

export interface IHarnessService {
  readonly _serviceBrand: undefined;
  summary(harness: HarnessId): HarnessSummary;
  overview(): HarnessesResponse;
  inspectTargets(harness: HarnessId): TargetFileInspection[];
  createProfile(harness: HarnessId, input: CreateProfileRequest): ProfilePublic;
  updateProfile(harness: HarnessId, name: string, input: UpdateProfileRequest): ProfilePublic;
  deleteProfile(harness: HarnessId, name: string): void;
}

export const IHarnessService = createDecorator<IHarnessService>('harnessService');

/** The native files and the active pointer as they were before an edit that rewrites them. */
type LiveSnapshots = { native: FileSnapshot[]; pointer: FileSnapshot[] };

/**
 * Assembles what the dashboard shows for a harness, and owns the profile writes that
 * have to keep the store, the active pointer and the live config files in agreement.
 */
@inject(
  IEnvironmentService,
  IFileService,
  IHarnessRegistry,
  IAdapterRegistry,
  IProfileService,
  IActivationService,
  IProbeCacheService,
  ILogService,
  IToolModelsService,
  IVaultService,
)
export class HarnessService implements IHarnessService {
  declare readonly _serviceBrand: undefined;

  constructor(
    private readonly environment: IEnvironmentService,
    private readonly files: IFileService,
    private readonly harnesses: IHarnessRegistry,
    private readonly adapters: IAdapterRegistry,
    private readonly profiles: IProfileService,
    private readonly activation: IActivationService,
    private readonly probeCache: IProbeCacheService,
    private readonly log: ILogService,
    private readonly toolModels: IToolModelsService,
    private readonly vault: IVaultService,
  ) {}

  overview(): HarnessesResponse {
    return {
      envFile: this.environment.files.env,
      ...(process.platform === 'win32' ? { envPsFile: this.environment.files.envPs } : {}),
      items: this.harnesses.list().map((item) => this.summary(item.id)),
    };
  }

  inspectTargets(harness: HarnessId): TargetFileInspection[] {
    const adapter = this.adapters.get(harness);
    const activeSecret = this.activation.decryptActive(harness)?.apiKey;
    const secrets = [
      ...this.profiles
        .list(harness)
        .map((profile) => this.profiles.decrypt(harness, profile.name).apiKey),
      ...this.toolModels.collectionModelProfiles(harness).map((item) => item.apiKey),
      ...(activeSecret ? [activeSecret] : []),
      ...this.vault.credentialsForRedaction(),
    ].filter(Boolean);

    return adapter
      .targets()
      .filter((target) => !target.untracked)
      .map((target) => {
        const read = this.files.readForReport(target.path);
        if (!read.ok) {
          return { ...target, status: 'invalid' as const, content: null };
        }
        if (read.content === undefined) {
          return { ...target, status: 'missing' as const, content: null };
        }
        try {
          return {
            ...target,
            status: 'present' as const,
            content: redactNativeTarget(
              target.format,
              read.content,
              secrets,
              target.key === 'credentials',
            ),
          };
        } catch {
          return { ...target, status: 'invalid' as const, content: null };
        }
      });
  }

  summary(harness: HarnessId): HarnessSummary {
    const adapter = this.adapters.get(harness);
    const allTargets = adapter.targets();
    const targets = allTargets.filter((target) => !target.untracked);
    const current = adapter.officialNeedsCurrent
      ? Object.fromEntries(
          allTargets.map((target) => [target.key, this.files.readOptional(target.path)]),
        )
      : {};
    const capability = adapter.official?.(current);
    const profiles = [
      ...this.profiles
        .list(harness)
        .filter((profile) => !profile.modelFavorite?.collectionOverrides),
      ...this.toolModels.collectionProfiles(harness).map((profile) => ({
        harness,
        name: profile.name,
        toolModelId: profile.toolModelId,
        toolModelItemId: profile.toolModelItemId,
        toolModelOptions: profile.toolModelOptions,
        modelFavorite: profile.modelFavorite,
        baseUrl: profile.baseUrl,
        model: profile.model,
        notes: '',
        extras: profile.extras,
        overriddenTargets: [],
        providerId: profile.providerId,
        providerEndpoint: profile.providerEndpoint,
        updatedAt: '',
      })),
    ];
    const linkedProfile = capability?.matchesProfile
      ? profiles.find(capability.matchesProfile)
      : undefined;
    return {
      id: harness,
      label: this.harnesses.label(harness),
      mode: adapter.mode,
      active: this.activation.getActive(harness),
      profiles,
      fields: adapter.fields,
      modelRequired: adapter.modelRequired,
      targets,
      envVars: adapter.envVarNames,
      envNote: adapter.envNote,
      envNoteCode: adapter.envNoteCode,
      ...(capability
        ? {
            official: {
              kind: capability.kind,
              available: capability.available,
              active: this.activation.getActive(harness)?.official === true,
              titleCode: capability.titleCode,
              hintCode: capability.hintCode,
              ...(linkedProfile ? { linkedProfileName: linkedProfile.name } : {}),
            },
          }
        : {}),
    };
  }

  createProfile(harness: HarnessId, input: CreateProfileRequest): ProfilePublic {
    this.assertNoSecondOfficialDsh(harness, input);
    const profile = this.profiles.upsert(
      harness,
      {
        name: input.name,
        copySourceName: input.copySourceName,
        baseUrl: input.baseUrl,
        apiKey: input.apiKey,
        model: input.model,
        notes: input.notes,
        extras: input.extras,
        overrides: input.overrides,
        providerId: input.providerId,
        providerEndpoint: input.providerEndpoint,
      },
      true,
    );
    try {
      this.activation.syncProfile(harness, profile.name);
    } catch (error) {
      this.profiles.remove(harness, profile.name);
      throw error;
    }
    return profile;
  }

  updateProfile(harness: HarnessId, name: string, input: UpdateProfileRequest): ProfilePublic {
    // Snapshot the store before touching it, and the native files and the active pointer
    // only when the edit will rewrite them: a live-file rewrite that fails part way must
    // not leave the persisted profile, the active pointer and the live files each
    // pointing at a different state, while a store-only edit must still save when a live
    // file cannot be read. The pointer is taken by content rather than by identity, since
    // an edit can commit it and still render byte-identical native files.
    const snapshot = this.files.readOptional(this.environment.files.profiles);
    const live = this.activation.editWritesLive(harness, name, (input.name ?? name).trim())
      ? {
          native: this.activation.snapshotNative(harness),
          pointer: this.activation.snapshotPointer(),
        }
      : undefined;
    let persisted = false;
    try {
      const profile = this.profiles.upsert(
        harness,
        {
          name: input.name ?? name,
          sourceName: name,
          baseUrl: input.baseUrl,
          apiKey: input.apiKey,
          model: input.model,
          notes: input.notes,
          extras: input.extras,
          overrides: input.overrides,
          providerId: input.providerId,
          providerEndpoint: input.providerEndpoint,
        },
        false,
      );
      persisted = true;
      // Editing the live provider must reach the live files immediately, otherwise the UI
      // would show the new values while the tool keeps using the old ones.
      this.activation.reconcileProfileUpdate(harness, name, profile.name);
      this.activation.syncProfile(harness, profile.name);
      return profile;
    } catch (error) {
      if (persisted) {
        this.rollback(harness, snapshot, live);
      }
      throw error;
    }
  }

  deleteProfile(harness: HarnessId, name: string): void {
    this.activation.prepareDelete(harness, name);
    this.profiles.remove(harness, name);
    // A later profile of the same name is a different endpoint; it must not inherit this
    // one's verdict, and the fingerprint alone would not catch an identical re-creation.
    this.probeCache.forget(harness, name);
  }

  /**
   * Unwinds a half-applied edit: the store, the native files, the active pointer and the
   * env file each go back to what they were before, in that order. The native files go
   * back as they were on disk, hand edits under the old name included, and the pointer
   * goes back by record rather than by re-activating, which would render the old profile
   * over what was just restored. The pointer is restored whether or not the native files
   * differed: an edit can commit it and still render byte-identical files. An edit refused
   * before its first write changed neither, and then nothing is written here. A store-only
   * edit took no live snapshots, and had no live write to undo.
   *
   * Every failure here is logged rather than raised: the caller is already throwing
   * the error that triggered the rollback, and replacing it would hide the real cause.
   */
  private rollback(
    harness: HarnessId,
    snapshot: string | undefined,
    live: LiveSnapshots | undefined,
  ): void {
    try {
      this.files.restore(this.environment.files.profiles, snapshot);
    } catch (error) {
      this.log.error(`edit rollback: failed to restore the profile store`, error);
      return;
    }
    if (!live) {
      return;
    }
    this.activation.restoreNative(harness, live.native);
    this.activation.restorePointer(live.pointer);
  }

  /**
   * DeepSeek's official route writes one fixed native configuration, so a second
   * official profile would be a duplicate that can never be told apart from the first.
   */
  private assertNoSecondOfficialDsh(harness: HarnessId, input: CreateProfileRequest): void {
    if (harness !== 'dsh') {
      return;
    }
    // A server-side copy may inherit its `providerType` when the request leaves
    // `extras` absent. Check the eventual type, not just the untrusted payload.
    const copiedProviderType = input.copySourceName
      ? this.profiles.get(harness, input.copySourceName)?.extras.providerType
      : undefined;
    if (
      (input.extras?.providerType ?? copiedProviderType) === 'official' &&
      this.profiles.list('dsh').some((profile) => profile.extras.providerType === 'official')
    ) {
      throw new HttpError(409, 'DeepSeek 官方配置已存在，请直接编辑现有官方配置', {
        code: ERROR_CODES.officialProfileAlreadyExists,
      });
    }
  }
}
