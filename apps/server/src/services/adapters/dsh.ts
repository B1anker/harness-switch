import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { CompletionProtocol, FieldSpec, HarnessMode } from '@seaveyon/harness-switch-shared';
import { ERROR_CODES } from '@seaveyon/harness-switch-shared';
import { z } from 'zod';
import { HttpError } from '../../common/errors';
import { BaseAdapter } from './base';
import {
  providerId as baseProviderId,
  compact,
  type DetectedProfile,
  seedProfile,
  toCandidate,
} from './detect';
import { PatchSettingsDocument, type SettingsDocument } from './dsh-patch';
import { apiFieldProtocol } from './protocol';
import { numeric, parseYamlDocument, tryParseYamlDocument, valueString } from './serialize';
import type {
  AdapterProfile,
  AdapterTarget,
  CurrentFiles,
  HarnessAdapter,
  OfficialCapability,
  RenderedFiles,
} from './types';

const SETTINGS = 'settings';
const CREDENTIALS = 'credentials';
/** The pre-0.2 document, a target only while a leftover one waits to be emptied. */
const LEGACY_SETTINGS = 'legacySettings';
/** The user layer of a DSH 0.2 profile; the desktop app runs the `desktop` profile. */
const PROFILE_PATCH = 'cordis.patch.yml';
const LEGACY_SETTINGS_FILE = 'settings.yaml';
const DEFAULT_API = 'openai-responses';
const DEFAULT_CONTEXT = 262144;
const DEFAULT_MAX_TOKENS = 32768;
const OFFICIAL_CREDENTIAL_REF = 'DEEPSEEK_API_KEY';
const OFFICIAL_DEFAULT_MODEL = 'deepseek-flash';
const OFFICIAL_BASE_URL = 'https://api.deepseek.com/anthropic';
/** The OpenAI-format root every official route was written on before DSH moved to Messages. */
const LEGACY_OFFICIAL_BASE_URL = 'https://api.deepseek.com';

/**
 * Which document holds the settings. Decided on every call rather than once, because
 * a profile appears the first time DSH starts.
 */
type SettingsLayout = 'patch' | 'legacy';

/**
 * DeepSeek Harness keeps custom routes in the `llm-pi-ai` settings namespace and
 * stores their referenced secrets separately. The deployment default lives in the
 * `agent-default-model` namespace, so activating a profile both registers its route
 * and selects it for newly created sessions.
 *
 * Those namespaces sit in one of two documents: the profile's own `cordis.patch.yml` on
 * DSH 0.2, which hot-reloads what it reads, or the pre-0.2 `settings.yaml`, which 0.2
 * imports once at start and renames.
 */
export class DshAdapter extends BaseAdapter implements HarnessAdapter {
  readonly id = 'dsh' as const;
  readonly mode: HarnessMode = 'additive';
  readonly modelRequired = true;
  readonly envVarNames: string[] = [];
  readonly envNote = 'API key 安全写入 DSH 的 .credentials.yaml，并由 DSH 的配置文件引用。';
  readonly envNoteCode = 'harness.field.dsh.envNote';
  protected readonly requires = ['model', 'apiKey'] as const;
  readonly officialNeedsCurrent = true;

  readonly fields: FieldSpec[] = [
    {
      key: 'providerType',
      labelCode: 'harness.field.dsh.providerType.label',
      kind: 'select',
      defaultValue: 'custom',
      options: [
        {
          value: 'custom',
          labelCode: 'harness.field.dsh.providerType.option.custom',
        },
        {
          value: 'official',
          labelCode: 'harness.field.dsh.providerType.option.official',
        },
      ],
    },
    {
      key: 'providerId',
      labelCode: 'harness.field.providerId.label',
      kind: 'text',
      placeholderCode: 'harness.field.providerId.placeholder',
      helpCode: 'harness.field.dsh.providerId.help',
    },
    {
      key: 'models',
      labelCode: 'harness.field.dsh.models.label',
      kind: 'textarea',
      fullWidth: true,
      placeholderCode: 'harness.field.dsh.models.placeholder',
      helpCode: 'harness.field.dsh.models.help',
    },
    {
      key: 'api',
      labelCode: 'harness.field.dsh.api.label',
      kind: 'select',
      defaultValue: DEFAULT_API,
      options: [
        { value: 'openai-responses' },
        { value: 'openai-completions' },
        { value: 'anthropic-messages' },
      ],
    },
    {
      key: 'contextWindow',
      labelCode: 'harness.field.contextLength.label',
      kind: 'text',
      defaultValue: String(DEFAULT_CONTEXT),
    },
    {
      key: 'maxTokens',
      labelCode: 'harness.field.maxTokens.label',
      kind: 'text',
      defaultValue: String(DEFAULT_MAX_TOKENS),
    },
    {
      key: 'reasoningEfforts',
      labelCode: 'harness.field.dsh.reasoningEfforts.label',
      kind: 'select',
      defaultValue: '',
      helpCode: 'harness.field.dsh.reasoningEfforts.help',
      options: [
        {
          value: '',
          labelCode: 'harness.field.dsh.reasoningEfforts.option.unset',
        },
        {
          value: 'low,medium,high,xhigh,max',
          labelCode: 'harness.field.dsh.reasoningEfforts.option.lowToMax',
        },
        {
          value: 'low,medium,high,xhigh',
          labelCode: 'harness.field.dsh.reasoningEfforts.option.lowToXhigh',
        },
        {
          value: 'minimal,low,medium,high',
          labelCode: 'harness.field.dsh.reasoningEfforts.option.minimalToHigh',
        },
        {
          value: 'false',
          labelCode: 'harness.field.dsh.reasoningEfforts.option.none',
        },
      ],
    },
  ];

  targets(): AdapterTarget[] {
    const stale = this.staleLegacyTarget();
    return [
      this.settingsTarget(),
      {
        key: CREDENTIALS,
        label: '.credentials.yaml',
        path: join(this.environment.harnessHomes.dsh, '.credentials.yaml'),
        format: 'yaml',
      },
      ...(stale ? [stale] : []),
    ];
  }

  /**
   * DSH 0.2 composes a profile from its own `cordis.patch.yml`, so an initialised
   * profile is managed through that file. A machine that has not launched DSH yet has
   * no profile to write, and there the pre-0.2 document is what the first start imports.
   */
  private settingsTarget(): AdapterTarget & { layout: SettingsLayout } {
    const home = this.environment.harnessHomes.dsh;
    const profile = join(home, 'profiles', this.environment.dshProfile);
    // `package.json` is what DSH itself takes as proof that a profile exists.
    if (existsSync(join(profile, 'package.json'))) {
      return {
        key: SETTINGS,
        layout: 'patch',
        label: PROFILE_PATCH,
        path: join(profile, PROFILE_PATCH),
        format: 'yaml',
      };
    }
    return {
      key: SETTINGS,
      layout: 'legacy',
      label: LEGACY_SETTINGS_FILE,
      path: join(home, LEGACY_SETTINGS_FILE),
      format: 'yaml',
    };
  }

  /**
   * A `settings.yaml` an earlier version left behind is still imported over the profile
   * at DSH's next start, which would undo whatever was written since. It goes through
   * the ordinary write path as an empty document, which imports nothing. Listed only
   * while it exists: DSH renames it once imported, and an absent file is not drift.
   */
  private staleLegacyTarget(): AdapterTarget | undefined {
    if (this.settingsLayout() !== 'patch') {
      return undefined;
    }
    const path = join(this.environment.harnessHomes.dsh, LEGACY_SETTINGS_FILE);
    return existsSync(path)
      ? { key: LEGACY_SETTINGS, label: LEGACY_SETTINGS_FILE, path, format: 'yaml' }
      : undefined;
  }

  private retireLegacyDocument(rendered: RenderedFiles): RenderedFiles {
    return this.staleLegacyTarget() ? { ...rendered, [LEGACY_SETTINGS]: '{}\n' } : rendered;
  }

  private settingsLayout(): SettingsLayout {
    return this.settingsTarget().layout;
  }

  /**
   * The layout decides the root shape: a profile patch is an array of entries, not an
   * object, so its namespaces are reached through the rows that carry them.
   */
  private parseSettings(text: string | undefined): SettingsDocument {
    const document = parseYamlDocument(text);
    if (this.settingsLayout() !== 'patch') {
      return document;
    }
    return new PatchSettingsDocument(document, this.settingsTarget().path);
  }

  private tryParseSettings(text: string | undefined): SettingsDocument | undefined {
    try {
      return this.parseSettings(text);
    } catch {
      return undefined;
    }
  }

  envVars(): Record<string, string> {
    return {};
  }

  /**
   * The `api` field only governs custom providers. The official route goes through DSH's
   * own `llm-deepseek` provider, which talks to DeepSeek's Anthropic Messages surface
   * (`https://api.deepseek.com/anthropic`).
   */
  completionProtocol(profile: AdapterProfile): CompletionProtocol | undefined {
    return this.isOfficial(profile)
      ? 'anthropic-messages'
      : apiFieldProtocol(profile.extras.api, 'openai-responses');
  }

  /**
   * The dialog never shows the official base URL, so a profile saved on the retired
   * OpenAI-format root cannot be corrected by hand. Rewritten before anything reads it,
   * the probe tests the same endpoint the activation writes.
   */
  canonicalize(profile: AdapterProfile): Partial<AdapterProfile> {
    return this.isOfficial(profile) ? { baseUrl: this.officialBaseUrl(profile.baseUrl) } : {};
  }

  render(profile: AdapterProfile, current: CurrentFiles): RenderedFiles {
    this.validate(profile);
    const { official, providerId, credentialRef } = this.route(profile);
    const settings = this.parseSettings(current[SETTINGS]);
    if (official) {
      // The catalog belongs to DSH: its entries carry capabilities this manager cannot
      // know, and it refreshes them from the API. A row written here replaces all of
      // that, so the official route names only its endpoint and its credential.
      this.retireWrittenCatalog(settings);
      settings.setIn(['llm-deepseek', 'apiKeyEnv'], credentialRef);
      settings.setIn(['llm-deepseek', 'baseURL'], this.officialBaseUrl(profile.baseUrl));
    } else {
      let models = this.models(profile);
      if (profile.favoriteManaged) {
        const prior = settings.getIn(['llm-pi-ai', 'providers', providerId, 'models']);
        const parsed = z
          .array(z.object({ id: z.string() }).passthrough())
          .safeParse(isYamlNode(prior) ? prior.toJSON() : prior);
        if (parsed.success) {
          if (profile.extras.modelId) {
            models = [
              ...parsed.data.filter((entry) => entry.id !== profile.model),
              ...models.map((model) => ({
                ...parsed.data.find((entry) => entry.id === model.id),
                ...model,
              })),
            ];
          }
          // Favorites own only the primary model; preserve native declarations for other slots.
          models = models.map((model) =>
            model.id === profile.model
              ? model
              : (parsed.data.find((entry) => entry.id === model.id) ?? model),
          );
        }
      }
      settings.setIn(['llm-pi-ai', 'providers', providerId], {
        ...toPlain(settings.getIn(['llm-pi-ai', 'providers', providerId])),
        displayName: profile.extras.providerName || profile.name,
        apiKeyEnv: credentialRef,
        api: profile.extras.api || DEFAULT_API,
        baseURL: profile.baseUrl,
        models,
      });
    }
    settings.setIn(['agent-default-model', 'provider'], providerId);
    settings.setIn(['agent-default-model', 'model'], profile.model);
    if (profile.extras.reasoningEffort) {
      settings.setIn(['agent-default-model', 'reasoningEffort'], profile.extras.reasoningEffort);
    } else {
      settings.deleteIn(['agent-default-model', 'reasoningEffort']);
    }

    const credentials = parseYamlDocument(current[CREDENTIALS]);
    this.normalizeCredentials(credentials);
    credentials.setIn(['version'], 1);
    credentials.setIn(['refs', credentialRef], profile.apiKey);

    return this.retireLegacyDocument({
      [SETTINGS]: settings.toString(),
      [CREDENTIALS]: credentials.toString(),
    });
  }

  renderAvailable(profile: AdapterProfile, current: CurrentFiles): RenderedFiles {
    const rendered = this.render(profile, current);
    const settings = this.parseSettings(rendered[SETTINGS]);
    const currentSettings = this.parseSettings(current[SETTINGS]);
    const currentDefault = currentSettings.getIn(['agent-default-model']);
    if (currentDefault === undefined) {
      settings.deleteIn(['agent-default-model']);
    } else {
      settings.setIn(['agent-default-model'], currentDefault);
    }
    rendered[SETTINGS] = settings.toString();
    return rendered;
  }

  /**
   * Re-select a DeepSeek official API route that DSH already owns. The API key never
   * enters harness-switch's profile store: verify its credential reference, retain
   * both native entries, and only move DSH's default-model pointer. On the pre-0.2
   * document, when the route itself is lost (settings.yaml deleted, or its native block
   * removed) but the credential survives, rebuild it with DeepSeek defaults instead of
   * refusing.
   */
  renderOfficial(_profile: AdapterProfile | undefined, current: CurrentFiles): RenderedFiles {
    const official = this.readOfficialRoute(current);
    if (!official) {
      if (!this.canRebuildOfficialRoute(current)) {
        throw new HttpError(400, '未检测到 DeepSeek 官方 API Key 配置', {
          code: ERROR_CODES.officialApiKeyMissing,
          params: { harness: 'DeepSeek Harness' },
        });
      }
      return this.rebuildOfficialRoute(current);
    }

    // This route and its selected model belong to DSH. Switching back must not
    // replace the user's native choice with the first configured model. What this
    // manager once wrote into it is the exception: the retired root, which DSH's
    // provider cannot serve, and a catalog of its own that hid DSH's.
    this.retireWrittenCatalog(official.settings);
    if (isLegacyOfficialBaseUrl(official.route.baseURL)) {
      official.settings.setIn(['llm-deepseek', 'baseURL'], OFFICIAL_BASE_URL);
    }
    // A profile patch row replaces DSH's own selection whole, so one naming a provider
    // without a model would leave the entry without a required field. No row at all is
    // already the official route: DSH drops a row that equals its built-in default.
    if (!official.patched || official.settings.getIn(['agent-default-model']) !== undefined) {
      official.settings.setIn(['agent-default-model', 'provider'], 'deepseek-official');
    }
    return this.retireLegacyDocument({ [SETTINGS]: official.settings.toString() });
  }

  official(current: CurrentFiles): OfficialCapability | undefined {
    if (!this.readOfficialRoute(current) && !this.canRebuildOfficialRoute(current)) {
      return undefined;
    }
    return {
      kind: 'native-api',
      available: true,
      titleCode: 'harness.deepseekOfficial',
      hintCode: 'harness.officialHintDsh',
      matchesProfile: (profile) => profile.extras.providerType === 'official',
    };
  }

  private readOfficialRoute(current: CurrentFiles) {
    const settings = this.tryParseSettings(current[SETTINGS]);
    const credentials = tryParseYamlDocument(current[CREDENTIALS]);
    const route = settings ? toPlain(settings.getIn(['llm-deepseek'])) : undefined;
    const credentialRef =
      typeof route?.apiKeyEnv === 'string' && route.apiKeyEnv
        ? route.apiKeyEnv
        : OFFICIAL_CREDENTIAL_REF;
    const apiKey = credentials ? credentialValue(credentials, credentialRef) : undefined;
    // On a profile patch the provider comes from DSH's own bundle and the profile only
    // overrides it, so a profile with no `llm-deepseek` row still owns the route.
    const patched = settings instanceof PatchSettingsDocument;
    if (
      !settings ||
      (route === undefined && !patched) ||
      typeof apiKey !== 'string' ||
      !apiKey.trim()
    ) {
      return undefined;
    }
    return { settings, route: route ?? {}, credentialRef, apiKey, patched };
  }

  /**
   * The route block is gone but the credential that fed it is still on disk, so the
   * official login can be re-selected without asking for the key again. A corrupt
   * settings document is excluded: it may hold hand edits, and rebuilding over a
   * file we never parsed would silently discard them.
   */
  private canRebuildOfficialRoute(current: CurrentFiles): boolean {
    if (current[SETTINGS] !== undefined && !this.tryParseSettings(current[SETTINGS])) {
      return false;
    }
    const credentials = tryParseYamlDocument(current[CREDENTIALS]);
    if (!credentials) {
      return false;
    }
    const apiKey = credentialValue(credentials, OFFICIAL_CREDENTIAL_REF);
    return typeof apiKey === 'string' && apiKey.trim().length > 0;
  }

  /** Regenerate the native route with DeepSeek's endpoint, keeping any custom providers. */
  private rebuildOfficialRoute(current: CurrentFiles): RenderedFiles {
    const settings = this.tryParseSettings(current[SETTINGS]) ?? this.parseSettings(undefined);
    settings.setIn(['llm-deepseek'], {
      apiKeyEnv: OFFICIAL_CREDENTIAL_REF,
      baseURL: OFFICIAL_BASE_URL,
    });
    // Unlike the re-select path no native model choice survives, so the pointer names
    // the model DSH itself selects by default.
    settings.setIn(['agent-default-model'], {
      provider: 'deepseek-official',
      model: OFFICIAL_DEFAULT_MODEL,
    });
    return { [SETTINGS]: settings.toString() };
  }

  revoke(profile: AdapterProfile, current: CurrentFiles): RenderedFiles {
    const { official, providerId, credentialRef } = this.route(profile);
    const rendered: RenderedFiles = {};

    if (profile.extras.modelId && !official && current[SETTINGS] !== undefined) {
      const settings = this.parseSettings(current[SETTINGS]);
      const path = ['llm-pi-ai', 'providers', providerId, 'models'];
      const raw = settings.getIn(path);
      const models =
        z
          .array(z.object({ id: z.string() }).passthrough())
          .optional()
          .parse(isYamlNode(raw) ? raw.toJSON() : raw) ?? [];
      const remaining = models.filter((model) => model.id !== profile.model);
      if (remaining.length) {
        settings.setIn(path, remaining);
        return this.retireLegacyDocument({ [SETTINGS]: settings.toString() });
      }
    }

    if (current[SETTINGS] !== undefined) {
      const settings = this.tryParseSettings(current[SETTINGS]);
      if (settings) {
        if (official) {
          settings.deleteIn(['llm-deepseek']);
        } else {
          settings.deleteIn(['llm-pi-ai', 'providers', providerId]);
        }
        if (settings.getIn(['agent-default-model', 'provider']) === providerId) {
          settings.deleteIn(['agent-default-model']);
        }
        rendered[SETTINGS] = settings.toString();
      }
      // Never replace a hand-edited settings document that DSH itself cannot parse.
    }

    if (current[CREDENTIALS] !== undefined) {
      const credentials = tryParseYamlDocument(current[CREDENTIALS]);
      if (credentials) {
        this.normalizeCredentials(credentials);
        const settings = this.tryParseSettings(rendered[SETTINGS] ?? current[SETTINGS]);
        const providers = settings
          ? toPlain(settings.getIn(['llm-pi-ai', 'providers']))
          : undefined;
        const stillReferenced =
          Object.values(providers ?? {}).some(
            (provider) => toPlain(provider)?.apiKeyEnv === credentialRef,
          ) || settings?.getIn(['llm-deepseek', 'apiKeyEnv']) === credentialRef;
        if (!stillReferenced) {
          credentials.deleteIn(['refs', credentialRef]);
        }
        rendered[CREDENTIALS] = credentials.toString();
      }
      // The credential provider rejects an invalid document too, so leave it intact.
    }

    return this.retireLegacyDocument(rendered);
  }

  backfill(profile: AdapterProfile, current: CurrentFiles): Partial<AdapterProfile> {
    const { official, credentialRef, settingsPath } = this.route(profile);
    const settings = this.tryParseSettings(current[SETTINGS]);
    const credentials = tryParseYamlDocument(current[CREDENTIALS]);
    if (!settings || !credentials) {
      return {};
    }
    const route = toPlain(settings.getIn(settingsPath));
    const models = Array.isArray(route?.models) ? route.models : [];
    const firstModel = toPlain(
      models.find((entry) => toPlain(entry)?.id === profile.model) ?? models[0],
    );
    const apiKey = credentialValue(credentials, credentialRef);

    return {
      baseUrl: typeof route?.baseURL === 'string' ? route.baseURL : profile.baseUrl,
      apiKey: typeof apiKey === 'string' && apiKey ? apiKey : profile.apiKey,
      model: typeof firstModel?.id === 'string' ? firstModel.id : profile.model,
      extras: {
        ...profile.extras,
        providerType: official ? 'official' : 'custom',
        api: typeof route?.api === 'string' ? route.api : profile.extras.api || '',
        models: profile.extras.modelId
          ? ''
          : models
              .map((entry) => toPlain(entry)?.id)
              .filter((id): id is string => typeof id === 'string')
              .join('\n'),
        contextWindow: valueString(firstModel?.contextWindow, profile.extras.contextWindow),
        maxTokens: valueString(firstModel?.maxTokens, profile.extras.maxTokens),
        reasoningEfforts: reasoningEffortsString(
          firstModel?.reasoningEfforts,
          profile.extras.reasoningEfforts,
        ),
      },
    };
  }

  /**
   * DSH keeps its routings under `llm-pi-ai.providers` and the credential itself in a
   * separate file, which `backfill` already knows how to pair up.
   */
  detect(current: CurrentFiles): DetectedProfile[] {
    const settings = this.tryParseSettings(current[SETTINGS]);
    if (!settings) {
      return [];
    }
    const providers = toPlain(settings.getIn(['llm-pi-ai', 'providers']));
    const active = settings.getIn(['agent-default-model', 'provider']);
    const selected = typeof active === 'string' ? active : '';
    if (!providers) {
      return [];
    }
    return compact(
      Object.entries(providers).flatMap(([id, provider]) => {
        const route = toPlain(provider);
        if (!route) {
          return [];
        }
        const models = z.array(z.object({ id: z.string() }).passthrough()).safeParse(route.models);
        if (!models.success || !models.data.length) {
          const seed = seedProfile({ providerId: id });
          return [toCandidate(id, seed, this.backfill(seed, current), id === selected)];
        }
        return models.data.map((model) => {
          const independent = models.data.length > 1 || id.startsWith('hsw-mc-');
          const seed = {
            ...seedProfile({ providerId: id, ...(independent ? { modelId: model.id } : {}) }),
            model: model.id,
          };
          return toCandidate(
            independent ? `${id}-${model.id}` : id,
            seed,
            this.backfill(seed, current),
            id === selected && settings.getIn(['agent-default-model', 'model']) === model.id,
          );
        });
      }),
    );
  }

  /**
   * Where a profile lives in the two native files. The official route is DSH's own
   * `llm-deepseek` block; everything else is a custom entry under `llm-pi-ai.providers`,
   * with its credential held by reference in `.credentials.yaml`.
   */
  private route(profile: AdapterProfile): {
    official: boolean;
    providerId: string;
    credentialRef: string;
    settingsPath: string[];
  } {
    const official = this.isOfficial(profile);
    const providerId = official ? 'deepseek-official' : this.providerId(profile);
    return {
      official,
      providerId,
      credentialRef: this.credentialRef(providerId),
      settingsPath: official ? ['llm-deepseek'] : ['llm-pi-ai', 'providers', providerId],
    };
  }

  private providerId(profile: AdapterProfile): string {
    const id = baseProviderId(profile);
    return /^[a-z]/.test(id) ? id : `provider-${id}`;
  }

  private credentialRef(providerId: string): string {
    return providerId === 'deepseek-official'
      ? OFFICIAL_CREDENTIAL_REF
      : `${providerId.toUpperCase().replace(/[^A-Z0-9_]/g, '_')}_API_KEY`;
  }

  private isOfficial(profile: AdapterProfile): boolean {
    return profile.extras.providerType === 'official';
  }

  /**
   * DSH's own `llm-deepseek` provider posts `/v1/messages` beneath this root, which the
   * OpenAI-format one does not serve. Any other configured relay is kept as the user's.
   */
  private officialBaseUrl(configured: string | undefined): string {
    const trimmed = configured?.trim();
    return !trimmed || isLegacyOfficialBaseUrl(trimmed) ? OFFICIAL_BASE_URL : trimmed;
  }

  /**
   * Earlier versions wrote the official route's whole catalog: one bare entry per model
   * id, which replaced DSH's entries and with them the capabilities those declare. A
   * catalog still in that shape is this manager's rather than the user's, and is handed
   * back to DSH's built-in one. Anything else, such as a list curated in DSH's settings,
   * is left alone.
   */
  private retireWrittenCatalog(settings: SettingsDocument): void {
    const route = toPlain(settings.getIn(['llm-deepseek']));
    if (!route || !isWrittenCatalog(route.models)) {
      return;
    }
    settings.deleteIn(['llm-deepseek', 'models']);
    // The two were only ever written together, so the limit beside such a catalog is ours too.
    settings.deleteIn(['llm-deepseek', 'maxTokens']);
  }

  /** A custom provider's catalog. Every entry carries the limits the profile declares. */
  private models(profile: AdapterProfile): Record<string, unknown>[] {
    const ids = [profile.model, ...(profile.extras.models || '').split(/[\n,]/)]
      .map((id) => id.trim())
      .filter(Boolean);
    const contextWindow = numeric(profile.extras.contextWindow, DEFAULT_CONTEXT);
    const maxTokens = numeric(profile.extras.maxTokens, DEFAULT_MAX_TOKENS);
    const reasoningEfforts = this.reasoningEfforts(profile.extras.reasoningEfforts);
    return [...new Set(ids)].map((id) => ({
      id,
      name: id,
      contextWindow,
      maxTokens,
      ...(reasoningEfforts !== undefined ? { reasoningEfforts } : {}),
    }));
  }

  private normalizeCredentials(credentials: ReturnType<typeof parseYamlDocument>): void {
    const root = toPlain(credentials) ?? {};
    for (const [key, value] of Object.entries(root)) {
      if (
        ['version', 'refs', 'records'].includes(key) ||
        !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ||
        typeof value !== 'string' ||
        !value
      ) {
        continue;
      }
      if (credentials.getIn(['refs', key]) === undefined) {
        credentials.setIn(['refs', key], value);
      }
      credentials.deleteIn([key]);
    }
  }

  private reasoningEfforts(raw: string | undefined): Record<string, string> | false | undefined {
    if (!raw) {
      return undefined;
    }
    if (raw === 'false') {
      return false;
    }
    const levels = raw
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
    return levels.length > 0
      ? Object.fromEntries(levels.map((level) => [level, level]))
      : undefined;
  }
}

/**
 * Reads a credential by reference. Older DSH files kept the value at the document root,
 * so the flat key is still accepted on read; {@link DshAdapter.normalizeCredentials}
 * moves it under `refs` on the next write.
 */
function credentialValue(credentials: ReturnType<typeof parseYamlDocument>, ref: string): unknown {
  return credentials.getIn(['refs', ref]) ?? credentials.getIn([ref]);
}

/** The retired root, with or without trailing slashes. */
function isLegacyOfficialBaseUrl(value: unknown): boolean {
  return typeof value === 'string' && value.trim().replace(/\/+$/, '') === LEGACY_OFFICIAL_BASE_URL;
}

function toPlain(value: unknown): Record<string, unknown> | undefined {
  const plain = isYamlNode(value) ? value.toJSON() : value;
  return typeof plain === 'object' && plain !== null && !Array.isArray(plain)
    ? (plain as Record<string, unknown>)
    : undefined;
}

function isYamlNode(value: unknown): value is { toJSON(): unknown } {
  return typeof value === 'object' && value !== null && 'toJSON' in value;
}

function reasoningEffortsString(value: unknown, fallback: string | undefined): string {
  if (value === false) {
    return 'false';
  }
  const plain = toPlain(value);
  return plain ? Object.keys(plain).join(',') : fallback || '';
}

/**
 * Whether a catalog holds nothing but what this manager writes: an id repeated as its
 * own name and the numeric limits beside it. DSH's own entries carry a display name or
 * capabilities, so they never match.
 */
function isWrittenCatalog(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((entry) => {
      const model = toPlain(entry);
      return (
        model !== undefined &&
        typeof model.id === 'string' &&
        model.name === model.id &&
        Object.keys(model).every((key) =>
          ['id', 'name', 'contextWindow', 'maxTokens'].includes(key),
        )
      );
    })
  );
}
