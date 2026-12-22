import { createHash } from 'node:crypto';
import { join } from 'node:path';
import {
  type CompletionProtocol,
  ERROR_CODES,
  type FieldSpec,
  type HarnessMode,
} from '@seaveyon/harness-switch-shared';
import { z } from 'zod';
import { HttpError } from '../../common/errors';
import { localizeMessage } from '../../common/localize';
import { BaseAdapter } from './base';
import {
  buildGatewayConfig,
  GATEWAY_DIRECTORY,
  GATEWAY_SCRIPT_SOURCE,
} from './claude-desktop-gateway-script';
import {
  buildInferenceModels,
  type ClaudeDesktopAuthScheme,
  DESKTOP_AUTH_SCHEMES,
  DESKTOP_EFFORTS,
  type DesktopEffort,
  desktopGatewayModels,
  desktopGatewayPort,
  desktopGatewayToken,
  isSyntheticDesktopRouteId,
  parseLiveInferenceModels,
  usesDesktopGateway,
} from './claude-desktop-models';
import { compact, type DetectedProfile, seedProfile, toCandidate } from './detect';
import { type JsonObject, readString, stringifyJson, tryParseJsonObject } from './serialize';
import type {
  AdapterProfile,
  AdapterTarget,
  CurrentFiles,
  HarnessAdapter,
  OfficialCapability,
  RenderedFiles,
} from './types';

const DESKTOP_CONFIG = 'desktopConfig';
const LIBRARY_META = 'libraryMeta';
const GATEWAY_ENTRY = 'gatewayEntry';
const GATEWAY_CONFIG = 'gatewayConfig';
const GATEWAY_SCRIPT = 'gatewayScript';

/**
 * Fixed UUID v4 (`hsw` in hex) for the configLibrary entry owned by harness-switch.
 * Keeping one dedicated entry lets user-created third-party configs (such as Z.AI or
 * Bedrock entries) stay untouched in `_meta.json` and `configLibrary/`.
 */
export const CLAUDE_DESKTOP_ENTRY_ID = '00000000-0000-4000-8000-000000687377';

/** Prefix Claude Desktop writes when its startup sweep seals a plaintext key via OS Keychain. */
const SEALED_PREFIX = '__sealed__:v1:';
/**
 * Claude Desktop's configLibrary validator explicitly ignores `$schema` (`TBt` allowlist)
 * while preserving it across its startup Keychain-sealing sweep. Embedding a short digest
 * of the plaintext key lets drift inspection recognize a sealed key that still matches the
 * active profile, while rewriting plaintext whenever the profile's key changes.
 */
const SCHEMA_TAG_PREFIX = 'urn:harness-switch:claude-desktop:v1#key=';

/** Conflicting provider/credential fields cleared whenever the gateway entry is written. */
const STALE_ENTRY_KEYS = [
  'bootstrapUrl',
  'bootstrapEnabled',
  'inferenceAnthropicApiKey',
  'inferenceBedrockRegion',
  'inferenceBedrockProfile',
  'inferenceBedrockBaseUrl',
  'inferenceBedrockBearerToken',
  'inferenceVertexRegion',
  'inferenceVertexProjectId',
  'inferenceVertexBaseUrl',
  'inferenceFoundryResource',
  'inferenceIdpOidc',
  'inferenceIdpAuthFlow',
] as const;
/** Held by a static entry only: a helper entry keeps its upstream key in the gateway config instead. */
const STATIC_ENTRY_KEYS = ['inferenceGatewayApiKey', '$schema'] as const;
/**
 * Held by a helper entry only. The block is always cleared and rebuilt wholesale in helper
 * mode, because it names the runtime of one platform and nothing stale may outlive a switch.
 */
const HELPER_ENTRY_KEYS = [
  'inferenceGatewayAutoModeServerChecks',
  'inferenceCredentialHelper',
  'inferenceCredentialHelperWindows',
  'inferenceCredentialHelperArgs',
  'inferenceCredentialHelperTtlSec',
  'inferenceCredentialHelperTimeoutSec',
  'inferenceCredentialHelperSilentRefreshEnabled',
] as const;

/** How long Desktop reuses the gateway token before running the helper again. */
const HELPER_TTL_SEC = 60;
/** Desktop gives up on the helper after this; starting the gateway takes well under a second. */
const HELPER_TIMEOUT_SEC = 15;

const metaEntrySchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
  })
  .passthrough();

const libraryMetaSchema = z
  .object({
    appliedId: z.string().optional(),
    entries: z.array(metaEntrySchema).optional(),
  })
  .passthrough();

const jsonObjectSchema = z.record(z.string(), z.unknown());

/**
 * Claude Desktop's third-party inference (`3p`) mode reads its routing and session model
 * picker from `Claude-3p/configLibrary/` rather than `~/.claude/settings.json`, and
 * overrides spawned Claude Code sessions with `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=1`.
 */
export class ClaudeDesktopAdapter extends BaseAdapter implements HarnessAdapter {
  readonly id = 'claude-desktop' as const;
  readonly mode: HarnessMode = 'replace';
  readonly modelRequired = true;
  readonly envVarNames: string[] = [];
  readonly envNoteCode = 'harness.field.claudeDesktop.envNote';
  readonly envNote = localizeMessage('zh-CN', this.envNoteCode);
  protected readonly requires = ['model', 'apiKey'] as const;

  official(_current: CurrentFiles): OfficialCapability {
    return {
      kind: 'account-login',
      available: true,
      titleCode: 'harness.official',
      hintCode: 'harness.officialHintClaudeDesktop',
    };
  }

  readonly fields: FieldSpec[] = [
    {
      key: 'authScheme',
      labelCode: 'harness.field.claudeDesktop.authScheme.label',
      kind: 'select',
      defaultValue: 'bearer',
      helpCode: 'harness.field.claudeDesktop.authScheme.help',
      options: [
        {
          value: 'bearer',
          labelCode: 'harness.field.claudeDesktop.authScheme.option.bearer',
        },
        {
          value: 'x-api-key',
          labelCode: 'harness.field.claudeDesktop.authScheme.option.xApiKey',
        },
      ],
    },
    {
      key: 'effortLevel',
      labelCode: 'harness.field.claudeDesktop.effortLevel.label',
      kind: 'select',
      defaultValue: '',
      options: [
        {
          value: '',
          labelCode: 'harness.field.claudeDesktop.effortLevel.option.unset',
        },
        { value: 'low' },
        { value: 'medium' },
        { value: 'high' },
        { value: 'xhigh' },
        { value: 'max' },
      ],
    },
    {
      key: 'alwaysStartWithDefault',
      labelCode: 'harness.field.claudeDesktop.alwaysStartWithDefault.label',
      kind: 'select',
      defaultValue: 'true',
      helpCode: 'harness.field.claudeDesktop.alwaysStartWithDefault.help',
      options: [
        { value: 'true', labelCode: 'harness.field.toggle.on' },
        { value: 'false', labelCode: 'harness.field.toggle.off' },
      ],
    },
    {
      key: 'chatTabEnabled',
      labelCode: 'harness.field.claudeDesktop.chatTabEnabled.label',
      kind: 'select',
      defaultValue: 'true',
      helpCode: 'harness.field.claudeDesktop.chatTabEnabled.help',
      options: [
        { value: 'true', labelCode: 'harness.field.toggle.on' },
        { value: 'false', labelCode: 'harness.field.toggle.off' },
      ],
    },
    {
      key: 'models',
      labelCode: 'harness.field.claudeDesktop.models.label',
      kind: 'textarea',
      fullWidth: true,
      placeholderCode: 'harness.field.claudeDesktop.models.placeholder',
      helpCode: 'harness.field.claudeDesktop.models.help',
    },
  ];

  targets(profile?: AdapterProfile): AdapterTarget[] {
    const home = this.environment.harnessHomes.claudeDesktop;
    const entryId = this.entryId(profile);
    const entryKey = this.entryKey(entryId);
    return [
      {
        key: DESKTOP_CONFIG,
        label: 'claude_desktop_config.json',
        path: join(home, 'claude_desktop_config.json'),
        format: 'json',
        optional: true,
      },
      {
        key: LIBRARY_META,
        label: 'configLibrary/_meta.json',
        path: join(home, 'configLibrary', '_meta.json'),
        format: 'json',
        optional: true,
      },
      {
        key: entryKey,
        label: `configLibrary/${entryId}.json`,
        path: join(home, 'configLibrary', `${entryId}.json`),
        format: 'json',
        optional: true,
      },
      // Written only while a profile needs local model routing.
      {
        key: GATEWAY_CONFIG,
        label: `${GATEWAY_DIRECTORY}/config.json`,
        path: this.gatewayPath('config.json'),
        format: 'json',
        optional: true,
      },
      {
        key: GATEWAY_SCRIPT,
        label: `${GATEWAY_DIRECTORY}/gateway.mjs`,
        path: this.gatewayPath('gateway.mjs'),
        format: 'text',
        optional: true,
        untracked: true,
      },
    ];
  }

  resolveTarget(key: string): AdapterTarget | undefined {
    const match =
      /^gatewayEntry:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(key);
    if (!match) {
      return undefined;
    }
    const id = match[1]!;
    return {
      key,
      label: `configLibrary/${id}.json`,
      path: join(this.environment.harnessHomes.claudeDesktop, 'configLibrary', `${id}.json`),
      format: 'json',
      optional: true,
    };
  }

  private entryId(profile?: Pick<AdapterProfile, 'extras'>): string {
    const candidate = profile?.extras.desktopEntryId?.trim();
    if (
      candidate &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(candidate)
    ) {
      return candidate;
    }
    return CLAUDE_DESKTOP_ENTRY_ID;
  }

  private entryKey(entryId: string): string {
    return entryId === CLAUDE_DESKTOP_ENTRY_ID ? GATEWAY_ENTRY : `${GATEWAY_ENTRY}:${entryId}`;
  }

  envVars(): Record<string, string> {
    return {};
  }

  /** Claude Desktop's gateway provider speaks the Anthropic Messages API. */
  completionProtocol(): CompletionProtocol {
    return 'anthropic-messages';
  }

  render(profile: AdapterProfile, current: CurrentFiles): RenderedFiles {
    this.validate(profile);
    const models = buildInferenceModels(profile);
    if (!models.length) {
      throw new HttpError(400, ERROR_CODES.claudeDesktopModelUnsupported, {
        code: ERROR_CODES.claudeDesktopModelUnsupported,
      });
    }
    const relay = usesDesktopGateway(models);
    // The helper is this process's own runtime, which another account may not be able to run.
    if (relay && this.environment.defaultUser.username !== this.environment.currentUser.username) {
      throw new HttpError(400, ERROR_CODES.claudeDesktopGatewayOwnerRequired, {
        code: ERROR_CODES.claudeDesktopGatewayOwnerRequired,
      });
    }
    const routes = desktopGatewayModels(models);

    const entryId = this.entryId(profile);
    const entryKey = this.entryKey(entryId);
    const desktopConfig = this.readConfig(DESKTOP_CONFIG, current, jsonObjectSchema);
    desktopConfig.deploymentMode = '3p';

    const rawMeta = this.readConfig(LIBRARY_META, current, libraryMetaSchema);
    const existingEntries = rawMeta.entries ?? [];
    const hasOwnEntry = existingEntries.some((entry) => entry.id === entryId);
    const entries = hasOwnEntry
      ? existingEntries.map((entry) =>
          entry.id === entryId ? { ...entry, id: entryId, name: profile.name } : entry,
        )
      : [...existingEntries, { id: entryId, name: profile.name }];
    const meta: JsonObject = {
      ...rawMeta,
      appliedId: entryId,
      entries,
    };
    delete meta.hybridPointer;

    const entry = this.readConfig(entryKey, current, jsonObjectSchema);
    for (const stale of STALE_ENTRY_KEYS) {
      delete entry[stale];
    }
    for (const stale of HELPER_ENTRY_KEYS) {
      delete entry[stale];
    }

    entry.inferenceProvider = 'gateway';
    entry.inferenceCredentialKind = relay ? 'helper-script' : 'static';
    entry.inferenceModels = relay ? routes.map((route) => route.entry) : models;
    const port = desktopGatewayPort();
    if (relay) {
      for (const stale of STATIC_ENTRY_KEYS) {
        delete entry[stale];
      }
      Object.assign(entry, this.helperCredential(port));
    } else {
      const expectedTag = schemaTag(profile.apiKey);
      const liveKey = readString(entry, 'inferenceGatewayApiKey');
      const sealedKey =
        readString(entry, '$schema') === expectedTag && isSealed(liveKey) ? liveKey : undefined;

      entry.$schema = expectedTag;
      entry.inferenceGatewayBaseUrl = profile.baseUrl.replace(/\/v1\/?$/i, '');
      entry.inferenceGatewayAuthScheme = this.authScheme(profile);
      entry.inferenceGatewayApiKey = sealedKey ?? profile.apiKey;
    }

    const effort = this.effortLevel(profile);
    if (effort) {
      entry.defaultModelEffort = effort;
    } else {
      delete entry.defaultModelEffort;
    }

    entry.alwaysStartWithDefaultModel = profile.extras.alwaysStartWithDefault !== 'false';
    entry.chatTabEnabled = profile.extras.chatTabEnabled !== 'false';

    return {
      [entryKey]: stringifyJson(entry),
      [LIBRARY_META]: stringifyJson(meta),
      [DESKTOP_CONFIG]: stringifyJson(desktopConfig),
      ...(relay
        ? {
            [GATEWAY_CONFIG]: stringifyJson(
              buildGatewayConfig({
                port,
                token: desktopGatewayToken(profile),
                baseUrl: profile.baseUrl,
                apiKey: profile.apiKey,
                authScheme: this.authScheme(profile),
                routes,
              }),
            ),
            [GATEWAY_SCRIPT]: GATEWAY_SCRIPT_SOURCE,
          }
        : {}),
    };
  }

  /**
   * Render an additional `configLibrary/<id>.json` entry for a non-active template provider
   * and register it in `_meta.json` without changing `appliedId`.
   */
  mergeLibraryEntry(
    baseMetaJson: string,
    profile: AdapterProfile,
    existingEntryJson: string | undefined,
  ): { metaJson: string; key: string; entryJson: string } {
    const entryId = this.entryId(profile);
    const entryKey = this.entryKey(entryId);
    const rendered = this.render(profile, {
      ...(existingEntryJson === undefined ? {} : { [entryKey]: existingEntryJson }),
      [LIBRARY_META]: baseMetaJson,
    });
    const baseMeta = libraryMetaSchema.parse(JSON.parse(baseMetaJson));
    const existingEntries = baseMeta.entries ?? [];
    const entries = existingEntries.some((item) => item.id === entryId)
      ? existingEntries.map((item) =>
          item.id === entryId ? { ...item, id: entryId, name: profile.name } : item,
        )
      : [...existingEntries, { id: entryId, name: profile.name }];
    return {
      metaJson: stringifyJson({ ...baseMeta, entries }),
      key: entryKey,
      entryJson: rendered[entryKey]!,
    };
  }

  /**
   * Setting `deploymentMode: "1p"` in `Claude-3p/claude_desktop_config.json` makes Claude
   * Desktop's startup check (`Vm() === "1p"`) leave third-party mode for claude.ai sign-in
   * while keeping saved `configLibrary` entries intact for future switches.
   */
  renderOfficial(_profile: AdapterProfile | undefined, current: CurrentFiles): RenderedFiles {
    const desktopConfig = this.readConfig(DESKTOP_CONFIG, current, jsonObjectSchema);
    desktopConfig.deploymentMode = '1p';
    return { [DESKTOP_CONFIG]: stringifyJson(desktopConfig) };
  }

  backfill(profile: AdapterProfile, current: CurrentFiles): Partial<AdapterProfile> {
    const entryId = this.entryId(profile);
    const entry = tryParseJsonObject(current[this.entryKey(entryId)]);
    if (
      !entry ||
      readString(entry, 'inferenceProvider') !== 'gateway' ||
      isHelperEntry(entry, this.gatewayPath('gateway.mjs'))
    ) {
      return {};
    }
    if (profile.name) {
      const meta = libraryMetaSchema.safeParse(tryParseJsonObject(current[LIBRARY_META]));
      const ownEntry = meta.data?.entries?.find(({ id }) => id === entryId);
      if (ownEntry?.name !== profile.name) {
        return {};
      }
    }
    const rawKey = readString(entry, 'inferenceGatewayApiKey');
    // Never overwrite a profile's stored key with an OS-bound Keychain ciphertext.
    const plaintextKey = isSealed(rawKey) ? '' : rawKey;
    const models = parseLiveInferenceModels(entry.inferenceModels);
    const primaryModel = models[0]?.name;
    const additionalLines = models
      .filter((item, index) => index > 0 || item.labelOverride || item.supports1m)
      .map((item) => {
        const id = item.supports1m ? `${item.name}[1m]` : item.name;
        return item.labelOverride ? `${id}=${item.labelOverride}` : id;
      });
    const scheme = readString(entry, 'inferenceGatewayAuthScheme');
    const effort = readString(entry, 'defaultModelEffort');

    return {
      baseUrl: readString(entry, 'inferenceGatewayBaseUrl') || profile.baseUrl,
      apiKey: plaintextKey || profile.apiKey,
      model: primaryModel || profile.model,
      extras: {
        ...profile.extras,
        authScheme: isAuthScheme(scheme) ? scheme : this.authScheme(profile),
        effortLevel: isDesktopEffort(effort) ? effort : '',
        alwaysStartWithDefault: entry.alwaysStartWithDefaultModel === false ? 'false' : 'true',
        chatTabEnabled: entry.chatTabEnabled === false ? 'false' : 'true',
        ...(profile.extras.modelCatalog ? {} : { models: additionalLines.join('\n') }),
      },
    };
  }

  detect(current: CurrentFiles): DetectedProfile[] {
    const entry = tryParseJsonObject(current[GATEWAY_ENTRY]);
    if (
      !entry ||
      readString(entry, 'inferenceProvider') !== 'gateway' ||
      isHelperEntry(entry, this.gatewayPath('gateway.mjs'))
    ) {
      return [];
    }
    const meta = libraryMetaSchema.safeParse(tryParseJsonObject(current[LIBRARY_META]) ?? {});
    const desktopConfig = tryParseJsonObject(current[DESKTOP_CONFIG]) ?? {};
    const appliedId = meta.success ? meta.data.appliedId : undefined;
    const named = meta.success
      ? meta.data.entries?.find((item) => item.id === CLAUDE_DESKTOP_ENTRY_ID)?.name
      : undefined;
    const active =
      readString(desktopConfig, 'deploymentMode') !== '1p' && appliedId === CLAUDE_DESKTOP_ENTRY_ID;
    const seed = seedProfile({});
    return compact([
      toCandidate(named || 'claude-desktop', seed, this.backfill(seed, current), active),
    ]);
  }

  private gatewayPath(...segments: string[]): string {
    return join(this.environment.harnessHomes.claudeDesktop, GATEWAY_DIRECTORY, ...segments);
  }

  /**
   * Fields that make Desktop run this process's runtime against the gateway script as its
   * credential helper. The script prints the gateway token and starts the gateway on demand,
   * so Desktop never depends on harness-switch being up to reach its models.
   */
  private helperCredential(port: number): JsonObject {
    return {
      inferenceGatewayBaseUrl: `http://127.0.0.1:${port}`,
      inferenceGatewayAuthScheme: 'bearer',
      // Non-Claude models behind the local relay do not emit Anthropic server-side Auto
      // mode safeguard verdicts; turning server checks off lets Desktop run the built-in
      // classifier directly without popping up a session fallback warning.
      inferenceGatewayAutoModeServerChecks: false,
      [process.platform === 'win32'
        ? 'inferenceCredentialHelperWindows'
        : 'inferenceCredentialHelper']: process.execPath,
      inferenceCredentialHelperArgs: [this.gatewayPath('gateway.mjs'), '--helper'],
      inferenceCredentialHelperTtlSec: HELPER_TTL_SEC,
      inferenceCredentialHelperTimeoutSec: HELPER_TIMEOUT_SEC,
      inferenceCredentialHelperSilentRefreshEnabled: true,
    };
  }

  private readConfig<T>(key: string, current: CurrentFiles, schema: z.ZodType<T>): T {
    const text = current[key];
    const result = schema.safeParse(text?.trim() ? safeJson(text) : {});
    if (!result.success) {
      throw new HttpError(400, ERROR_CODES.nativeConfigInvalid, {
        code: ERROR_CODES.nativeConfigInvalid,
        params: {
          path: this.targets().find((target) => target.key === key)?.path ?? key,
          format: 'json',
        },
      });
    }
    return result.data;
  }

  private authScheme(profile: AdapterProfile): ClaudeDesktopAuthScheme {
    const configured = profile.extras.authScheme;
    return isAuthScheme(configured) ? configured : 'bearer';
  }

  private effortLevel(profile: AdapterProfile): DesktopEffort | undefined {
    const configured = profile.extras.effortLevel?.trim().toLowerCase();
    return configured && isDesktopEffort(configured) ? configured : undefined;
  }
}

/**
 * An entry harness-switch renders for local model routing. Its upstream key lives in the
 * gateway config rather than in the entry, so there is nothing to read back, and importing
 * it would offer the manager's own routing to adopt as a provider.
 */
function isHelperEntry(entry: JsonObject, scriptPath: string): boolean {
  if (
    readString(entry, 'inferenceCredentialKind') === 'helper-script' ||
    readString(entry, 'inferenceGatewayBaseUrl').endsWith('/claude-desktop-gateway')
  ) {
    return true;
  }
  const args = entry.inferenceCredentialHelperArgs;
  if (Array.isArray(args) && args.some((arg) => arg === scriptPath)) {
    return true;
  }
  return parseLiveInferenceModels(entry.inferenceModels).some((item) =>
    isSyntheticDesktopRouteId(item.name),
  );
}

function isSealed(value: string): boolean {
  return value.trimStart().startsWith(SEALED_PREFIX);
}

function schemaTag(apiKey: string): string {
  const digest = createHash('sha256').update(apiKey).digest('hex').slice(0, 16);
  return `${SCHEMA_TAG_PREFIX}${digest}`;
}

function isAuthScheme(value: string | undefined): value is ClaudeDesktopAuthScheme {
  return DESKTOP_AUTH_SCHEMES.includes(value as ClaudeDesktopAuthScheme);
}

function isDesktopEffort(value: string | undefined): value is DesktopEffort {
  return DESKTOP_EFFORTS.includes(value as DesktopEffort);
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}
