import type {
  HarnessId,
  LocalizedMessage,
  ProfilePublic,
  ScanCandidate,
  ScanHarnessResult,
  ScanImportResponse,
  ScanImportSelection,
  ScanPruneResponse,
  ScanSource,
} from '@seaveyon/harness-switch-shared';
import {
  ERROR_CODES,
  FALLBACK_LANGUAGE,
  SCAN_NOTE_CODES,
  WARNING_CODES,
} from '@seaveyon/harness-switch-shared';
import { HttpError } from '../common/errors';
import { localizeMessage } from '../common/localize';
import { createDecorator, inject } from '../di';
import { IActivationService } from './activation';
import type { AdapterProfile, CurrentFiles, HarnessAdapter } from './adapters';
import { IAdapterRegistry } from './adapters';
import type { DetectedProfile } from './adapters/detect';
import { assertParsable, slugify } from './adapters/serialize';
import { IFileService } from './files';
import { ILiveWriteService, type PlannedWrite } from './live-write';
import { ILogService } from './log';
import { IProfileService } from './profiles';
import { IHarnessRegistry } from './registry';
import { IToolModelsService } from './tool-models';
import { IVaultService } from './vault';

const CODEX_RESERVED_IDS = new Set([
  'openai',
  'ollama',
  'lmstudio',
  'amazon-bedrock',
  'oss',
  'ollama-chat',
]);

const SYNTHETIC_PREFIXES = [
  'hsw-mc-',
  'hsw-pi-mc-',
  'hsw-mf-',
  'hsw-model-',
  'provider-hsw-mc-',
  'provider-hsw-mf-',
];

export interface IScanService {
  readonly _serviceBrand: undefined;
  /** Reads unmanaged external configurations from the tools' native files. Never writes anything. */
  scan(): ScanHarnessResult[];
  /** Saves the chosen candidates as profiles or vault entries. Never touches the tools. */
  importSelections(selections: ScanImportSelection[]): ScanImportResponse;
  /** Removes selected unmanaged/orphan additive entries from the tools' native files. */
  pruneSelections(ids: string[]): ScanPruneResponse;
}

export const IScanService = createDecorator<IScanService>('scanService');

/**
 * Discovers configurations a user set up outside harness-switch (or leftover additive
 * entries on disk) so they can be adopted into the profile library or pruned cleanly.
 */
@inject(
  IAdapterRegistry,
  IHarnessRegistry,
  IProfileService,
  IVaultService,
  IFileService,
  ILogService,
  IActivationService,
  IToolModelsService,
  ILiveWriteService,
)
export class ScanService implements IScanService {
  declare readonly _serviceBrand: undefined;

  constructor(
    private readonly adapters: IAdapterRegistry,
    private readonly harnesses: IHarnessRegistry,
    private readonly profiles: IProfileService,
    private readonly vault: IVaultService,
    private readonly files: IFileService,
    private readonly log: ILogService,
    private readonly activation: IActivationService,
    private readonly toolModels: IToolModelsService,
    private readonly liveWrite: ILiveWriteService,
  ) {}

  scan(): ScanHarnessResult[] {
    return this.harnesses.list().map((harness) => this.scanOne(harness.id, harness.label));
  }

  importSelections(selections: ScanImportSelection[]): ScanImportResponse {
    const found = new Map<string, { harness: HarnessId; candidate: DetectedProfile }>();
    for (const result of this.harnesses.list()) {
      const adapter = this.adapters.get(result.id);
      for (const candidate of this.detect(adapter)) {
        found.set(candidateId(result.id, candidate.key), {
          harness: result.id,
          candidate,
        });
      }
    }

    const warnings: LocalizedMessage[] = [];
    let imported = 0;
    let skipped = 0;
    let providersCreated = 0;

    for (const selection of selections) {
      const entry = found.get(selection.id);
      if (!entry) {
        warnings.push({
          scope: selection.name,
          code: WARNING_CODES.scanProfileGone,
        });
        skipped += 1;
        continue;
      }
      const exists = this.profiles.get(entry.harness, selection.name) !== undefined;
      if (exists && !selection.overwrite) {
        warnings.push({
          scope: selection.name,
          code: WARNING_CODES.scanProfileExists,
        });
        skipped += 1;
        continue;
      }
      try {
        providersCreated += this.save(entry.harness, entry.candidate, selection, exists);
        imported += 1;
      } catch (error) {
        this.log.error(`scan import failed for ${entry.harness}/${selection.name}`, error);
        const reason =
          error instanceof HttpError
            ? localizeMessage(FALLBACK_LANGUAGE, error.code, error.params)
            : error instanceof Error
              ? error.message
              : String(error);
        warnings.push({
          scope: selection.name,
          code: WARNING_CODES.scanImportFailed,
          data: { reason },
        });
        skipped += 1;
      }
    }

    return { ok: true, imported, skipped, providersCreated, warnings };
  }

  pruneSelections(ids: string[]): ScanPruneResponse {
    const requested = new Set(ids);
    const warnings: LocalizedMessage[] = [];
    let removed = 0;
    let skipped = 0;
    const matched = new Set<string>();

    for (const harnessInfo of this.harnesses.list()) {
      const harness = harnessInfo.id;
      const adapter = this.adapters.get(harness);
      const detected = this.detect(adapter);
      const targetsToRemove = detected.filter((candidate) =>
        requested.has(candidateId(harness, candidate.key)),
      );
      if (targetsToRemove.length === 0) {
        continue;
      }
      for (const candidate of targetsToRemove) {
        matched.add(candidateId(harness, candidate.key));
      }
      if (!adapter.revoke) {
        for (const candidate of targetsToRemove) {
          warnings.push({
            scope: candidate.key,
            code: WARNING_CODES.scanPruneFailed,
            data: { reason: 'unsupported' },
          });
          skipped += 1;
        }
        continue;
      }

      const current = this.readCurrent(adapter);
      let rendered: CurrentFiles = { ...current };
      const removableBatch: DetectedProfile[] = [];

      for (const candidate of targetsToRemove) {
        if (this.isManaged(harness, candidate)) {
          skipped += 1;
          continue;
        }
        rendered = {
          ...rendered,
          ...adapter.revoke(
            {
              name: candidate.key,
              baseUrl: candidate.baseUrl,
              apiKey: candidate.apiKey,
              model: candidate.model,
              extras: candidate.extras,
            },
            rendered,
          ),
        };
        removableBatch.push(candidate);
      }

      if (removableBatch.length === 0) {
        continue;
      }

      try {
        const writes: PlannedWrite[] = adapter.targets().flatMap((target) => {
          const next = rendered[target.key];
          if (next === undefined || next === current[target.key]) {
            return [];
          }
          return [{ ...target, content: next, secret: true }];
        });
        if (writes.length > 0) {
          this.liveWrite.apply({
            kind: 'revoke',
            harness,
            profile: removableBatch
              .map((item) => item.key)
              .join(', ')
              .slice(0, 120),
            writes,
          });
        }
        removed += removableBatch.length;
      } catch (error) {
        const reason =
          error instanceof HttpError
            ? localizeMessage(FALLBACK_LANGUAGE, error.code, error.params)
            : error instanceof Error
              ? error.message
              : String(error);
        for (const candidate of removableBatch) {
          warnings.push({
            scope: candidate.key,
            code: WARNING_CODES.scanPruneFailed,
            data: { reason },
          });
          skipped += 1;
        }
      }
    }

    for (const id of requested) {
      if (!matched.has(id)) {
        warnings.push({
          scope: id,
          code: WARNING_CODES.scanProfileGone,
        });
        skipped += 1;
      }
    }

    return { ok: true, removed, skipped, warnings };
  }

  /** Returns the number of vault entries created, so the caller can report it. */
  private save(
    harness: HarnessId,
    candidate: DetectedProfile,
    selection: ScanImportSelection,
    replacing: boolean,
  ): number {
    let providerId: string | undefined;
    let created = 0;

    const apiKey = candidate.apiKey || selection.apiKey?.trim() || '';

    if (selection.target === 'vault') {
      if (selection.providerId) {
        this.vault.get(selection.providerId);
        providerId = selection.providerId;
      } else {
        if (!apiKey) {
          throw new HttpError(400, ERROR_CODES.scanApiKeyRequired, {
            code: ERROR_CODES.scanApiKeyRequired,
          });
        }
        providerId = this.vault.create({
          name: selection.providerName ?? selection.name,
          apiKey,
          endpoints: candidate.baseUrl
            ? [{ key: 'default', label: 'default', baseUrl: candidate.baseUrl }]
            : [],
        }).id;
        created = 1;
      }
    } else if (!apiKey) {
      throw new HttpError(400, ERROR_CODES.scanApiKeyRequired, {
        code: ERROR_CODES.scanApiKeyRequired,
      });
    }

    this.profiles.upsert(
      harness,
      {
        name: selection.name,
        sourceName: replacing ? selection.name : undefined,
        baseUrl: candidate.baseUrl,
        apiKey,
        model: candidate.model,
        notes: '',
        extras: candidate.extras,
        ...(providerId ? { providerId, providerEndpoint: 'default' } : {}),
      },
      !replacing,
    );
    return created;
  }

  private scanOne(harness: HarnessId, label: string): ScanHarnessResult {
    const adapter = this.adapters.get(harness);
    const targets = adapter.targets();
    const sources: ScanSource[] = targets.map((target) => {
      const content = this.readSafely(target.path);
      let parsable = content !== undefined;
      if (content !== undefined) {
        try {
          assertParsable(target.format, target.path, content);
        } catch {
          parsable = false;
        }
      }
      return {
        key: target.key,
        label: target.label,
        path: target.path,
        exists: content !== undefined,
        parsable,
      };
    });

    if (!adapter.detect) {
      return {
        harness,
        label,
        sources,
        candidates: [],
        noteCode: SCAN_NOTE_CODES.unsupported,
      };
    }
    if (sources.every((source) => !source.exists)) {
      return {
        harness,
        label,
        sources,
        candidates: [],
        noteCode: SCAN_NOTE_CODES.noConfigFiles,
      };
    }
    if (sources.some((source) => source.exists && !source.parsable)) {
      return {
        harness,
        label,
        sources,
        candidates: [],
        noteCode: SCAN_NOTE_CODES.unparsable,
      };
    }

    const detected = this.detect(adapter);
    const unmanaged = detected.filter((candidate) => !this.isManaged(harness, candidate));
    const existing = this.existingNames(harness);
    const removable = Boolean(adapter.revoke);
    const candidates = unmanaged.map((candidate) =>
      this.describe(harness, candidate, existing, removable),
    );
    const noteCode =
      candidates.length > 0
        ? undefined
        : detected.length > 0
          ? SCAN_NOTE_CODES.allManaged
          : SCAN_NOTE_CODES.noCandidates;
    return {
      harness,
      label,
      sources,
      candidates,
      noteCode,
    };
  }

  /**
   * True when a detected native entry is already owned by harness-switch (either a saved
   * profile in `profiles.json` or an active multi-model collection in `tool-models.json`).
   */
  private isManaged(harness: HarnessId, candidate: DetectedProfile): boolean {
    const candidateProviderId = candidate.extras.providerId || candidate.key;

    // 1. Multi-model collections. Kimi and DSH register one native provider per collection
    //    model; Pi exposes every model of a managed provider, standalone sources included.
    const registered: AdapterProfile[] =
      harness === 'pi'
        ? this.toolModels.collectionNativeProfiles('pi').map((entry) => entry.profile)
        : this.toolModels.collectionModelProfiles(harness);
    for (const collectionEntry of registered) {
      const ownedId = nativeProviderId(harness, collectionEntry);
      if (
        candidateProviderId === ownedId &&
        (collectionEntry.model === candidate.model ||
          collectionEntry.extras.modelId === (candidate.extras.modelId || candidate.key))
      ) {
        return true;
      }
    }

    const savedProfiles = this.profiles.list(harness);

    // 2. Provider-keyed tools (`codex`, `kimi`, `pi`, `dsh`)
    if (harness === 'codex' || harness === 'kimi' || harness === 'pi' || harness === 'dsh') {
      return savedProfiles.some((saved) => {
        const ownedId = nativeProviderId(harness, saved);
        if (candidateProviderId !== ownedId) {
          return false;
        }
        if (harness === 'codex' || harness === 'pi') {
          return normalizeUrl(saved.baseUrl) === normalizeUrl(candidate.baseUrl);
        }
        const extraModels = (saved.extras.models ?? '')
          .split(/[\n,]/)
          .map((item) => item.trim())
          .filter(Boolean);
        return (
          !saved.model ||
          saved.model === candidate.model ||
          extraModels.includes(candidate.model) ||
          (saved.extras.modelId ?? ownedId) === candidate.key
        );
      });
    }

    // 3. Single-slot replace tools (`claude`, `claude-desktop`)
    const active = this.activation.getActive(harness);
    if (
      active &&
      !active.official &&
      normalizeUrl(active.baseUrl) === normalizeUrl(candidate.baseUrl) &&
      (active.model || '') === (candidate.model || '')
    ) {
      return true;
    }

    return savedProfiles.some((saved) => {
      if (normalizeUrl(saved.baseUrl) !== normalizeUrl(candidate.baseUrl)) {
        return false;
      }
      if ((saved.model || '') !== (candidate.model || '')) {
        return false;
      }
      if (harness === 'claude' && !saved.model) {
        return (
          (saved.extras.sonnetModel || '') === (candidate.extras.sonnetModel || '') &&
          (saved.extras.opusModel || '') === (candidate.extras.opusModel || '') &&
          (saved.extras.haikuModel || '') === (candidate.extras.haikuModel || '')
        );
      }
      return true;
    });
  }

  private describe(
    harness: HarnessId,
    candidate: DetectedProfile,
    existing: Set<string>,
    removable: boolean,
  ): ScanCandidate {
    const suggestedName = uniqueName(candidate.key || harness, existing);
    const orphan = isSyntheticEntry(candidate);
    return {
      id: candidateId(harness, candidate.key),
      harness,
      sourceKey: candidate.key,
      suggestedName,
      baseUrl: candidate.baseUrl,
      model: candidate.model,
      extras: candidate.extras,
      apiKeyPreview: mask(candidate.apiKey),
      apiKeyPresent: candidate.apiKey !== '',
      active: candidate.active,
      conflictsWith: existing.has(candidate.key) ? candidate.key : undefined,
      matchesProvider: this.matchProvider(candidate),
      ...(orphan ? { orphan: true } : {}),
      ...(removable ? { removable: true } : {}),
    };
  }

  /** A detect() that throws must not take the whole scan down with it. */
  private detect(adapter: HarnessAdapter): DetectedProfile[] {
    if (!adapter.detect) {
      return [];
    }
    try {
      return adapter.detect(this.readCurrent(adapter));
    } catch (error) {
      this.log.error(`scan failed for ${adapter.id}`, error);
      return [];
    }
  }

  /** Points at a vault entry that already holds this credential, so it is not duplicated. */
  private matchProvider(candidate: DetectedProfile): string | undefined {
    if (!candidate.apiKey) {
      return undefined;
    }
    for (const provider of this.vault.list()) {
      try {
        if (this.vault.decrypt(provider.id) === candidate.apiKey) {
          return provider.id;
        }
      } catch {
        // An unreadable entry simply is not a match.
      }
    }
    return undefined;
  }

  private existingNames(harness: HarnessId): Set<string> {
    return new Set(this.profiles.list(harness).map((profile) => profile.name));
  }

  private readCurrent(adapter: HarnessAdapter): CurrentFiles {
    const current: CurrentFiles = {};
    for (const target of adapter.targets()) {
      current[target.key] = this.readSafely(target.path);
    }
    return current;
  }

  /** A config file that is a symlink or a directory is reported as absent, not fatal. */
  private readSafely(path: string): string | undefined {
    try {
      return this.files.readRegularOptional(path);
    } catch {
      return undefined;
    }
  }
}

function nativeProviderId(
  harness: HarnessId,
  profile: Pick<ProfilePublic, 'name' | 'extras'>,
): string {
  const base = slugify(profile.extras.providerId || profile.name, 'provider');
  if (harness === 'codex') {
    return CODEX_RESERVED_IDS.has(base) ? `${base}-hsw` : base;
  }
  if (harness === 'dsh') {
    if (profile.extras.providerType === 'official') {
      return 'deepseek-official';
    }
    return /^[a-z]/.test(base) ? base : `provider-${base}`;
  }
  return base;
}

function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function isSyntheticEntry(candidate: DetectedProfile): boolean {
  const values = [candidate.key, candidate.extras.providerId, candidate.extras.modelId].filter(
    (value): value is string => Boolean(value),
  );
  return values.some((value) => SYNTHETIC_PREFIXES.some((prefix) => value.startsWith(prefix)));
}

function candidateId(harness: HarnessId, key: string): string {
  return `${harness}:${key}`;
}

/** Shows enough of a credential to recognise it without handing it out. */
function mask(apiKey: string): string {
  if (!apiKey) {
    return '';
  }
  if (apiKey.length <= 8) {
    return '•'.repeat(apiKey.length);
  }
  return `${apiKey.slice(0, 4)}${'•'.repeat(6)}${apiKey.slice(-4)}`;
}

function uniqueName(base: string, existing: Set<string>): string {
  if (!existing.has(base)) {
    return base;
  }
  let suffix = 2;
  while (existing.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  return `${base}-${suffix}`;
}
