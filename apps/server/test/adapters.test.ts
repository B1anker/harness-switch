import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CATALOGS, ERROR_CODES, LANGUAGES } from '@seaveyon/harness-switch-shared';
import { parse as parseToml } from 'smol-toml';
import { parse as parseYaml } from 'yaml';
import { ClaudeAdapter } from '../src/services/adapters/claude';
import {
  CLAUDE_DESKTOP_ENTRY_ID,
  ClaudeDesktopAdapter,
} from '../src/services/adapters/claude-desktop';
import { GATEWAY_SCRIPT_SOURCE } from '../src/services/adapters/claude-desktop-gateway-script';
import { desktopGatewayToken } from '../src/services/adapters/claude-desktop-models';
import { CodexAdapter } from '../src/services/adapters/codex';
import { DshAdapter } from '../src/services/adapters/dsh';
import { KimiAdapter } from '../src/services/adapters/kimi';
import { PiAdapter } from '../src/services/adapters/pi';
import type { AdapterProfile, HarnessAdapter } from '../src/services/adapters/types';
import type { IEnvironmentService } from '../src/services/environment';
import { createSandbox, type Sandbox } from './support';
import { expectHttpError } from './support/http-error';

const environment = {
  harnessHomes: {
    claude: '/home/tester/.claude',
    claudeDesktop: '/home/tester/.config/Claude-3p',
    codex: '/home/tester/.codex',
    kimiCode: '/home/tester/.kimi-code',
    piAgent: '/home/tester/.pi/agent',
    dsh: '/home/tester/.dsh',
  },
  dshProfile: 'desktop',
  currentUser: { username: 'tester' },
  defaultUser: { username: 'tester' },
} as IEnvironmentService;

type ProviderTable = Record<string, Record<string, unknown>>;

type CodexConfig = {
  model?: string;
  model_provider?: string;
  model_reasoning_effort?: string;
  model_providers?: ProviderTable;
};

type KimiConfig = {
  default_model?: string;
  providers?: ProviderTable;
  models?: ProviderTable;
};

function idOf(config: string): string | undefined {
  return (parseToml(config) as KimiConfig).default_model;
}

function profile(overrides: Partial<AdapterProfile> = {}): AdapterProfile {
  return {
    name: 'glm-main',
    baseUrl: 'https://api.z.ai/api/anthropic',
    apiKey: 'sk-new',
    model: 'glm-4.6',
    extras: {},
    ...overrides,
  };
}

/** The native keys a Pi collection previously applied for these profiles. */
const held = (profiles: AdapterProfile[]) =>
  profiles.map((entry) => ({
    itemId: entry.name,
    providerId: entry.extras.providerId!,
    modelId: entry.model,
  }));

/** A row of a DSH profile patch, which is a top-level YAML array rather than a map. */
type PatchRow = { id: string; name?: string; config?: Record<string, unknown> };

function patchRows(text: string): PatchRow[] {
  return parseYaml(text) as PatchRow[];
}

function patchRow(text: string, id: string): PatchRow | undefined {
  return patchRows(text).find((entry) => entry.id === id);
}

/** The native DeepSeek route of a DSH settings document. */
function officialRoute(text: string): Record<string, unknown> {
  return parseYaml(text)['llm-deepseek'];
}

describe('claude adapter', () => {
  test('writes the auth token variant and keeps unrelated settings', () => {
    const adapter = new ClaudeAdapter(environment);
    const current = JSON.stringify({
      permissions: { allow: ['Bash'] },
      env: { ANTHROPIC_API_KEY: 'sk-old', UNRELATED: 'keep' },
    });

    const settings = JSON.parse(adapter.render(profile(), { settings: current }).settings);

    expect(settings.permissions).toEqual({ allow: ['Bash'] });
    expect(settings.env.UNRELATED).toBe('keep');
    expect(settings.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-new');
    expect(settings.env.ANTHROPIC_BASE_URL).toBe('https://api.z.ai/api/anthropic');
    // Leaving the previous credential variable behind makes Claude Code pick the wrong one.
    expect(settings.env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  test('strips a trailing /v1 so Claude Code does not request /v1/v1/messages', () => {
    const adapter = new ClaudeAdapter(environment);
    for (const baseUrl of ['https://api.kimi.com/coding/v1', 'https://api.kimi.com/coding/v1/']) {
      const p = profile({ baseUrl });
      const settings = JSON.parse(adapter.render(p, {}).settings);
      expect(settings.env.ANTHROPIC_BASE_URL).toBe('https://api.kimi.com/coding');
      expect(adapter.envVars(p).ANTHROPIC_BASE_URL).toBe('https://api.kimi.com/coding');
    }
    expect(adapter.envVars(profile()).ANTHROPIC_BASE_URL).toBe('https://api.z.ai/api/anthropic');
  });

  test('honours the official api key variant', () => {
    const adapter = new ClaudeAdapter(environment);
    const rendered = adapter.render(profile({ extras: { authVar: 'ANTHROPIC_API_KEY' } }), {});
    const settings = JSON.parse(rendered.settings);
    expect(settings.env.ANTHROPIC_API_KEY).toBe('sk-new');
    expect(settings.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
  });

  test('drops a stale model instead of leaving the previous one behind', () => {
    const adapter = new ClaudeAdapter(environment);
    const current = JSON.stringify({ env: { ANTHROPIC_MODEL: 'claude-sonnet-4-5' } });
    const settings = JSON.parse(
      adapter.render(profile({ model: '' }), { settings: current }).settings,
    );
    expect(settings.env.ANTHROPIC_MODEL).toBeUndefined();
  });

  test('writes each Claude model tier independently and clears stale mappings', () => {
    const adapter = new ClaudeAdapter(environment);
    const current = JSON.stringify({
      env: {
        ANTHROPIC_DEFAULT_HAIKU_MODEL: 'stale-haiku',
        ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME: 'Stale Fast',
        ANTHROPIC_DEFAULT_FABLE_MODEL: 'stale-fable',
        ANTHROPIC_DEFAULT_FABLE_MODEL_NAME: 'Stale Latest',
      },
    });
    const settings = JSON.parse(
      adapter.render(
        profile({
          extras: {
            haikuModel: 'fast-model',
            haikuModelName: 'Fast',
            sonnetModel: 'balanced-model',
            sonnetModelName: 'Balanced',
            opusModel: 'strong-model',
            opusModelName: 'Powerful',
            subagentModel: 'cheap-model',
          },
        }),
        { settings: current },
      ).settings,
    );

    expect(settings.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('fast-model');
    expect(settings.env.ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME).toBe('Fast');
    expect(settings.env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe('balanced-model');
    expect(settings.env.ANTHROPIC_DEFAULT_SONNET_MODEL_NAME).toBe('Balanced');
    expect(settings.env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('strong-model');
    expect(settings.env.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME).toBe('Powerful');
    expect(settings.env.ANTHROPIC_DEFAULT_FABLE_MODEL).toBeUndefined();
    expect(settings.env.ANTHROPIC_DEFAULT_FABLE_MODEL_NAME).toBeUndefined();
    expect(settings.env.CLAUDE_CODE_SUBAGENT_MODEL).toBe('cheap-model');
  });

  test('adds a 1M suffix exactly when the model tier opts in', () => {
    const adapter = new ClaudeAdapter(environment);
    const settings = JSON.parse(
      adapter.render(
        profile({
          extras: {
            sonnetModel: 'gateway-sonnet[1m]',
            sonnetModel1m: 'true',
            opusModel: 'gateway-opus[1m]',
            opusModel1m: 'false',
          },
        }),
        {},
      ).settings,
    );

    expect(settings.env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe('gateway-sonnet[1m]');
    expect(settings.env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('gateway-opus');
  });

  test('leaves display names unset so Claude Code defaults to each model id', () => {
    const adapter = new ClaudeAdapter(environment);
    const current = JSON.stringify({
      env: { ANTHROPIC_DEFAULT_SONNET_MODEL_NAME: 'Stale name' },
    });
    const settings = JSON.parse(
      adapter.render(
        profile({
          extras: {
            sonnetModel: 'gateway-sonnet-model',
            sonnetModelName: '',
          },
        }),
        { settings: current },
      ).settings,
    );

    expect(settings.env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe('gateway-sonnet-model');
    expect(settings.env.ANTHROPIC_DEFAULT_SONNET_MODEL_NAME).toBeUndefined();
  });

  test('merges extra env lines and ignores comments', () => {
    const adapter = new ClaudeAdapter(environment);
    const extras = { extraEnv: '# comment\nAPI_TIMEOUT_MS=3000000\n\nbroken-line\n' };
    const settings = JSON.parse(adapter.render(profile({ extras }), {}).settings);
    expect(settings.env.API_TIMEOUT_MS).toBe('3000000');
    expect(Object.keys(settings.env)).not.toContain('broken-line');
  });

  test('recovers hand edits made in the live file', () => {
    const adapter = new ClaudeAdapter(environment);
    const current = JSON.stringify({
      env: { ANTHROPIC_BASE_URL: 'https://edited', ANTHROPIC_AUTH_TOKEN: 'sk-edited' },
    });
    expect(adapter.backfill(profile(), { settings: current })).toEqual({
      baseUrl: 'https://edited',
      model: '',
      apiKey: 'sk-edited',
      extras: {
        haikuModel: '',
        haikuModelName: '',
        sonnetModel: '',
        sonnetModelName: '',
        sonnetModel1m: 'false',
        opusModel: '',
        opusModelName: '',
        opusModel1m: 'false',
        fableModel: '',
        fableModelName: '',
        fableModel1m: 'false',
        subagentModel: '',
        subagentModel1m: 'false',
      },
    });
  });

  test('returns to official login without removing unrelated Claude settings', () => {
    const adapter = new ClaudeAdapter(environment);
    const current = JSON.stringify({
      permissions: { allow: ['Bash'] },
      env: {
        ANTHROPIC_BASE_URL: 'https://relay.example.com',
        ANTHROPIC_AUTH_TOKEN: 'sk-third-party',
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'relay-model',
        API_TIMEOUT_MS: '3000000',
        UNRELATED: 'keep',
      },
    });
    const rendered = adapter.renderOfficial(
      profile({ extras: { extraEnv: 'API_TIMEOUT_MS=3000000' } }),
      { settings: current },
    );
    const settings = JSON.parse(rendered.settings);

    expect(settings.permissions).toEqual({ allow: ['Bash'] });
    expect(settings.env).toEqual({ UNRELATED: 'keep' });
  });

  test('renders native modelPicker options for multi-model list mode and clears them on official switch', () => {
    const adapter = new ClaudeAdapter(environment);
    const rendered = adapter.render(
      profile({
        model: 'deepseek-chat',
        extras: {
          modelMode: 'list',
          models: 'glm-5=Zhipu GLM-5\nclaude-sonnet-4-6[1m]\nkimi-k2.5',
        },
      }),
      {},
    );
    const settings = JSON.parse(rendered.settings);

    expect(settings.env.ANTHROPIC_MODEL).toBe('deepseek-chat');
    expect(settings.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('deepseek-chat');
    expect(settings.env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe('deepseek-chat');
    expect(settings.env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('deepseek-chat');
    expect(settings.modelPicker).toEqual({
      replaceBuiltInOptions: true,
      options: [
        { model: 'deepseek-chat', behavesAs: 'claude-sonnet-4-6' },
        { model: 'glm-5', label: 'Zhipu GLM-5', behavesAs: 'claude-sonnet-4-6' },
        { model: 'claude-sonnet-4-6[1m]' },
        { model: 'kimi-k2.5', behavesAs: 'claude-sonnet-4-6' },
      ],
    });

    const backfilled = adapter.backfill(profile(), { settings: rendered.settings });
    expect(backfilled.model).toBe('deepseek-chat');
    expect(backfilled.extras).toMatchObject({
      modelMode: 'list',
      models: 'glm-5=Zhipu GLM-5\nclaude-sonnet-4-6[1m]\nkimi-k2.5',
    });

    const official = JSON.parse(
      adapter.renderOfficial(profile(), { settings: rendered.settings }).settings,
    );
    expect(official.modelPicker).toBeUndefined();
  });
});

describe('codex adapter', () => {
  test('keeps other providers and points the pointer at itself', () => {
    const adapter = new CodexAdapter(environment);
    const current = '[model_providers.openai]\nname = "OpenAI"\n';
    const config = parseToml(adapter.render(profile(), { config: current }).config) as CodexConfig;

    expect(config.model_provider).toBe('glm-main');
    expect(config.model_providers?.openai?.name).toBe('OpenAI');
    expect(config.model_providers?.['glm-main']?.base_url).toBe('https://api.z.ai/api/anthropic');
    expect(config.model_providers?.['glm-main']?.wire_api).toBe('responses');
  });

  test('keeps the notes a user left in config.toml', () => {
    // A file this manager writes and the user also edits by hand: an MCP server with a
    // note on it has to survive a switch. Only the managed values may move.
    const adapter = new CodexAdapter(environment);
    const current = [
      '# Codex config',
      'model = "gpt-5"   # inline note',
      'approve_policy = "on-request"',
      '',
      '[mcp_servers.fs]  # filesystem access',
      'command = "npx"',
      '',
      '[model_providers.old]',
      'name = "Old"   # old relay',
      'base_url = "https://old.example.com/v1"',
      'wire_api = "responses"',
      '',
    ].join('\n');
    const active = profile();

    const rendered = adapter.render(active, { config: current }).config;

    expect(rendered).toBe(
      current
        .replace('model = "gpt-5"   # inline note', 'model = "glm-4.6"   # inline note')
        .replace(
          'approve_policy = "on-request"\n',
          'approve_policy = "on-request"\nmodel_provider = "glm-main"\n',
        ) +
        '\n[model_providers.glm-main]\nname = "glm-main"\nbase_url = "https://api.z.ai/api/anthropic"\nwire_api = "responses"\nexperimental_bearer_token = "sk-new"\n',
    );
    // Rendering its own output again changes nothing, so drift reads in-sync and a
    // repeated switch does not keep rewriting the file.
    expect(adapter.render(active, { config: rendered }).config).toBe(rendered);
  });

  test('the official route takes only the managed lines out of a hand-written config.toml', () => {
    const adapter = new CodexAdapter(environment);
    const current =
      '# notes\nmodel = "gpt-5"\n\n[mcp_servers.fs]  # keep\ncommand = "npx"\n\n[model_providers.old]\nname = "Old"\nbase_url = "https://old"\n';

    expect(adapter.renderOfficial(profile(), { config: current }).config).toBe(
      '# notes\n\n[mcp_servers.fs]  # keep\ncommand = "npx"\n\n',
    );
  });

  test('does not touch auth.json in the default mode', () => {
    const adapter = new CodexAdapter(environment);
    const rendered = adapter.render(profile(), {});
    expect(Object.keys(rendered)).toEqual(['config']);
    const config = parseToml(rendered.config) as CodexConfig;
    expect(config.model_providers?.['glm-main']?.experimental_bearer_token).toBe('sk-new');
  });

  test('writes auth.json only when that mode is chosen and clears the other auth keys', () => {
    const adapter = new CodexAdapter(environment);
    const current =
      '[model_providers.glm-main]\nexperimental_bearer_token = "sk-old"\nenv_key = "OPENAI_API_KEY"\n';
    const rendered = adapter.render(profile({ extras: { authMode: 'openai_auth' } }), {
      config: current,
      auth: JSON.stringify({ tokens: { refresh_token: 'keep-me' } }),
    });

    const config = parseToml(rendered.config) as CodexConfig;
    const provider = config.model_providers?.['glm-main'] ?? {};
    expect(provider.requires_openai_auth).toBe(true);
    // requires_openai_auth makes Codex ignore env_key, so stale keys would misroute silently.
    expect(provider.env_key).toBeUndefined();
    expect(provider.experimental_bearer_token).toBeUndefined();

    const auth = JSON.parse(rendered.auth ?? '{}');
    expect(auth.OPENAI_API_KEY).toBe('sk-new');
    expect(auth.tokens.refresh_token).toBe('keep-me');
  });

  test('renames provider ids that Codex reserves for itself', () => {
    const adapter = new CodexAdapter(environment);
    for (const reserved of [
      'openai',
      'ollama',
      'lmstudio',
      'amazon-bedrock',
      'oss',
      'ollama-chat',
    ]) {
      const rendered = adapter.render(profile({ extras: { providerId: reserved } }), {});
      const config = parseToml(rendered.config) as CodexConfig;
      expect(config.model_provider).toBe(`${reserved}-hsw`);
    }
  });

  test('returns to official login by dropping every custom provider and third-party key', () => {
    const adapter = new CodexAdapter(environment);
    const current = {
      config:
        'model = "third-party-model"\nmodel_provider = "glm-main"\n[model_providers.glm-main]\nbase_url = "https://relay"\n[model_providers.keep]\nbase_url = "https://keep"\n',
      auth: '{"tokens":{"access_token":"official"},"OPENAI_API_KEY":"sk-third-party"}',
    };
    const rendered = adapter.renderOfficial(
      profile({ extras: { authMode: 'openai_auth' } }),
      current,
    );
    const config = parseToml(rendered.config) as CodexConfig;
    const auth = JSON.parse(rendered.auth);

    expect(config.model).toBeUndefined();
    expect(config.model_provider).toBeUndefined();
    expect(config.model_providers).toBeUndefined();
    expect(auth.tokens.access_token).toBe('official');
    expect(auth.OPENAI_API_KEY).toBeUndefined();
  });

  test('official login removes leftover OpenRouter providers even if they were not the previous profile', () => {
    const adapter = new CodexAdapter(environment);
    const current = {
      config: [
        'model_provider = "third-party"',
        '[model_providers.via-env]',
        'base_url = "https://openrouter.ai/api/v1"',
        '[model_providers.third-party]',
        'base_url = "https://openrouter.ai/api/v1"',
        'requires_openai_auth = true',
        '[model_providers.keep]',
        'base_url = "https://keep"',
        '',
      ].join('\n'),
    };
    const rendered = adapter.renderOfficial(profile({ name: 'via-env' }), current);
    const config = parseToml(rendered.config) as CodexConfig;

    expect(config.model_provider).toBeUndefined();
    expect(config.model_providers).toBeUndefined();
  });

  test('strips OPENAI_API_KEY from auth.json even without a previous openai_auth profile', () => {
    const adapter = new CodexAdapter(environment);
    const rendered = adapter.renderOfficial(undefined, {
      config: 'model_provider = "via-env"\n',
      auth: '{"tokens":{"refresh_token":"keep"},"OPENAI_API_KEY":"sk-or"}',
    });
    const auth = JSON.parse(rendered.auth ?? '{}');

    expect(auth.tokens.refresh_token).toBe('keep');
    expect(auth.OPENAI_API_KEY).toBeUndefined();
    expect(Object.keys(rendered)).toEqual(['config', 'auth']);
  });

  test('reconciling official login with no previous profile still clears the active provider', () => {
    const adapter = new CodexAdapter(environment);
    const current = {
      config: [
        'model_provider = "third-party"',
        '[model_providers.third-party]',
        'base_url = "https://openrouter.ai/api/v1"',
        'requires_openai_auth = true',
        '',
      ].join('\n'),
    };
    const rendered = adapter.renderOfficial(undefined, current);
    const config = parseToml(rendered.config) as CodexConfig;

    expect(config.model_provider).toBeUndefined();
    expect(config.model_providers).toBeUndefined();
  });
});

describe('kimi adapter', () => {
  const existing = [
    '[providers.other]',
    'type = "kimi"',
    'base_url = "https://other"',
    'api_key = "sk-other"',
    '',
    '[models.other]',
    'provider = "other"',
    'model = "kimi-k2"',
    'max_context_size = 100',
    '',
    'default_model = "other"',
    '',
  ].join('\n');

  test('adds itself without destroying providers the user wrote by hand', () => {
    const adapter = new KimiAdapter(environment);
    const config = parseToml(adapter.render(profile(), { config: existing }).config) as KimiConfig;

    expect(config.providers?.other?.api_key).toBe('sk-other');
    expect(config.models?.other?.model).toBe('kimi-k2');
    expect(config.providers?.['glm-main']?.base_url).toBe('https://api.z.ai/api/anthropic');
    expect(config.models?.['glm-main']?.max_context_size).toBe(262144);
    expect(config.default_model).toBe('glm-main');
  });

  test('keeps the notes a user left in config.toml', () => {
    const adapter = new KimiAdapter(environment);
    const current =
      '# Kimi\ndefault_model = "kimi-k2"\n\n[providers.kimi]\ntype = "kimi"\napi_key = "sk-old"  # key\n';
    const active = profile({ extras: { providerType: 'openai_legacy' } });

    const rendered = adapter.render(active, { config: current }).config;

    expect(rendered).toBe(
      '# Kimi\ndefault_model = "glm-main"\n\n[providers.kimi]\ntype = "kimi"\napi_key = "sk-old"  # key\n' +
        '\n[providers.glm-main]\ntype = "openai_legacy"\nbase_url = "https://api.z.ai/api/anthropic"\napi_key = "sk-new"\n' +
        '\n[models.glm-main]\nprovider = "glm-main"\nmodel = "glm-4.6"\nmax_context_size = 262144\n',
    );
    expect(adapter.render(active, { config: rendered }).config).toBe(rendered);
  });

  test('rejects a profile without a model because the models entry needs one', () => {
    const adapter = new KimiAdapter(environment);
    expectHttpError(
      () => adapter.render(profile({ model: '' }), {}),
      ERROR_CODES.adapterModelRequired,
      400,
    );
  });

  test('revoking leaves an absent config file absent', () => {
    const adapter = new KimiAdapter(environment);
    expect(adapter.revoke(profile(), {})).toEqual({});
  });

  test('revoking removes only its own entries and repoints the default', () => {
    const adapter = new KimiAdapter(environment);
    const activated = adapter.render(profile(), { config: existing }).config;
    const config = parseToml(adapter.revoke(profile(), { config: activated }).config) as KimiConfig;

    expect(config.providers?.['glm-main']).toBeUndefined();
    expect(config.models?.['glm-main']).toBeUndefined();
    expect(config.providers?.other).toBeDefined();
    expect(config.default_model).toBe('other');
  });

  const managed = [
    '[providers."managed:kimi-code"]',
    'type = "kimi"',
    'base_url = "https://api.kimi.com/coding/v1"',
    'api_key = ""',
    '',
    '[providers."managed:kimi-code".oauth]',
    'storage = "file"',
    'key = "kimi-code"',
    '',
    '[models."kimi-code/k3-256k"]',
    'provider = "managed:kimi-code"',
    'model = "k3"',
    'max_context_size = 262144',
    '',
    '[models."kimi-code/kimi-for-coding"]',
    'provider = "managed:kimi-code"',
    'model = "kimi-for-coding"',
    'max_context_size = 262144',
    '',
  ].join('\n');

  test('returning to official login keeps every provider and only moves the pointer', () => {
    const adapter = new KimiAdapter(environment);
    const activated = adapter.render(profile(), { config: managed }).config;
    const config = parseToml(
      adapter.renderOfficial(profile(), { config: activated }).config,
    ) as KimiConfig;

    expect(config.providers?.['glm-main']?.api_key).toBe('sk-new');
    expect(config.models?.['glm-main']).toBeDefined();
    expect(config.providers?.['managed:kimi-code']?.oauth).toBeDefined();
    expect(config.default_model).toBe('kimi-code/k3-256k');
  });

  test('official login falls back to the classic alias when k3-256k is absent', () => {
    const adapter = new KimiAdapter(environment);
    const seeded = managed.replace(
      '[models."kimi-code/k3-256k"]\nprovider = "managed:kimi-code"\nmodel = "k3"\nmax_context_size = 262144\n\n',
      '',
    );
    const config = parseToml(
      adapter.renderOfficial(profile(), { config: seeded }).config,
    ) as KimiConfig;

    expect(config.default_model).toBe('kimi-code/kimi-for-coding');
  });

  test('official login recognises a managed provider even before its oauth table exists', () => {
    const adapter = new KimiAdapter(environment);
    const seeded = managed.replace(
      '[providers."managed:kimi-code".oauth]\nstorage = "file"\nkey = "kimi-code"\n\n',
      '',
    );
    const activated = adapter.render(profile(), { config: seeded }).config;
    const config = parseToml(
      adapter.renderOfficial(profile(), { config: activated }).config,
    ) as KimiConfig;

    expect(config.default_model).toBe('kimi-code/k3-256k');
  });

  test('official login refuses when the file holds no managed entry at all', () => {
    const adapter = new KimiAdapter(environment);
    const activated = adapter.render(profile(), { config: existing }).config;
    expectHttpError(
      () => adapter.renderOfficial(profile(), { config: activated }),
      ERROR_CODES.officialLoginMissing,
      400,
    );
  });

  test('official login leaves an absent or corrupt config file alone', () => {
    const adapter = new KimiAdapter(environment);
    expect(adapter.renderOfficial(profile(), {})).toEqual({});
    expect(adapter.renderOfficial(profile(), { config: 'not [valid' })).toEqual({});
  });

  test('reconciling official login with no previous profile still heals a drifted default', () => {
    const adapter = new KimiAdapter(environment);
    const drifted = `${managed}default_model = "leftover"\n\n[providers.leftover]\ntype = "kimi"\napi_key = "sk-leftover"\n\n[models.leftover]\nprovider = "leftover"\nmodel = "m"\nmax_context_size = 100\n`;
    const config = parseToml(
      adapter.renderOfficial(undefined, { config: drifted }).config,
    ) as KimiConfig;

    expect(config.providers?.leftover).toBeDefined();
    expect(config.default_model).toBe('kimi-code/k3-256k');
  });

  test('normalises dots out of ids, since TOML would read them as nested tables', () => {
    const adapter = new KimiAdapter(environment);
    const rendered = adapter.render(profile({ extras: { providerId: 'gpt-4.1' } }), {}).config;
    const config = parseToml(rendered) as KimiConfig;

    expect(config.default_model).toBe('gpt-4-1');
    expect(config.models?.['gpt-4-1']).toBeDefined();
    expect(rendered).not.toContain('[models.gpt-4.1]');
  });
});

describe('pi adapter', () => {
  const models = JSON.stringify(
    {
      providers: {
        other: { baseUrl: 'https://other' },
      },
    },
    null,
    2,
  );

  test('targets the official pi agent JSON files', () => {
    const adapter = new PiAdapter(environment);
    const agentDir = environment.harnessHomes.piAgent;
    expect(adapter.targets().map((target) => [target.key, target.path, target.format])).toEqual([
      ['models', join(agentDir, 'models.json'), 'json'],
      ['settings', join(agentDir, 'settings.json'), 'json'],
      ['auth', join(agentDir, 'auth.json'), 'json'],
    ]);
  });

  test('merges into models.json while keeping other providers', () => {
    const adapter = new PiAdapter(environment);
    const rendered = adapter.render(profile(), {
      models,
      settings: JSON.stringify({ lastChangelogVersion: '0.84.2', theme: 'dark' }),
    });

    const parsed = JSON.parse(rendered.models);
    expect(parsed.providers.other.baseUrl).toBe('https://other');
    expect(parsed.providers['glm-main'].apiKey).toBe('sk-new');
    expect(parsed.providers['glm-main'].authHeader).toBe(true);
    expect(parsed.providers['glm-main'].models[0].id).toBe('glm-4.6');
    expect(parsed.providers['glm-main'].models[0].reasoning).toBeUndefined();

    const settings = JSON.parse(rendered.settings);
    expect(settings.lastChangelogVersion).toBe('0.84.2');
    expect(settings.theme).toBe('dark');
    expect(settings.defaultProvider).toBe('glm-main');
    expect(settings.defaultModel).toBe('glm-4.6');
  });

  test('writes json when the file does not exist yet', () => {
    const adapter = new PiAdapter(environment);
    const rendered = adapter.render(profile(), {});

    expect(JSON.parse(rendered.models).providers['glm-main'].baseUrl).toBe(
      'https://api.z.ai/api/anthropic',
    );
    expect(JSON.parse(rendered.settings)).toEqual({
      defaultProvider: 'glm-main',
      defaultModel: 'glm-4.6',
    });
  });

  test('marks reasoning models so pi exposes thinking levels', () => {
    const adapter = new PiAdapter(environment);
    const rendered = adapter.render(
      profile({ extras: { api: 'openai-responses', reasoning: 'true' } }),
      {},
    );
    const parsed = JSON.parse(rendered.models);
    expect(parsed.providers['glm-main'].api).toBe('openai-responses');
    expect(parsed.providers['glm-main'].models[0].reasoning).toBe(true);
  });

  test('revoking leaves absent files absent instead of creating empty ones', () => {
    const adapter = new PiAdapter(environment);
    expect(adapter.revoke(profile(), {})).toEqual({});
  });

  test('revoking drops its provider and clears the default when it was selected', () => {
    const adapter = new PiAdapter(environment);
    const activated = adapter.render(profile(), {
      models,
      settings: JSON.stringify({ defaultProvider: 'other', defaultModel: 'keep-me' }),
    });
    const rendered = adapter.revoke(profile(), {
      models: activated.models,
      settings: activated.settings,
    });

    const parsed = JSON.parse(rendered.models);
    expect(parsed.providers['glm-main']).toBeUndefined();
    expect(parsed.providers.other).toBeDefined();
    expect(JSON.parse(rendered.settings).defaultProvider).toBeUndefined();
    expect(JSON.parse(rendered.settings).defaultModel).toBeUndefined();
  });

  test('requires an api key because pi hides keyless custom models', () => {
    const adapter = new PiAdapter(environment);
    expectHttpError(
      () => adapter.render(profile({ apiKey: '' }), {}),
      ERROR_CODES.adapterApiKeyRequired,
      400,
    );
  });

  const auth = JSON.stringify({
    anthropic: { type: 'oauth', refresh: 'r', access: 'a', expires: 1 },
    openai: { type: 'api_key', key: 'sk-official' },
  });

  test('official login is offered only once /login has stored a credential', () => {
    const adapter = new PiAdapter(environment);
    expect(adapter.official({}).available).toBe(false);
    expect(adapter.official({ auth: '{}' }).available).toBe(false);
    expect(adapter.official({ auth: 'not json' }).available).toBe(false);
    expect(adapter.official({ auth }).available).toBe(true);
    expect(adapter.official({ auth }).hintCode).toBe('harness.officialHintPi');
  });

  test('returning to official login drops our pointer but keeps every custom provider', () => {
    const adapter = new PiAdapter(environment);
    const activated = adapter.render(profile(), {
      models,
      settings: JSON.stringify({ theme: 'dark' }),
    });
    const rendered = adapter.renderOfficial(profile(), {
      models: activated.models,
      settings: activated.settings,
      auth,
    });

    // Only settings.json moves; models.json is not part of the write.
    expect(Object.keys(rendered)).toEqual(['settings']);
    expect(JSON.parse(rendered.settings)).toEqual({ theme: 'dark' });
    expect(JSON.parse(activated.models).providers['glm-main']).toBeDefined();
  });

  test('official login leaves a built-in default the user picked themselves alone', () => {
    const adapter = new PiAdapter(environment);
    const settings = JSON.stringify({ defaultProvider: 'anthropic', defaultModel: 'claude-x' });
    const rendered = adapter.renderOfficial(undefined, { models, settings, auth });
    expect(JSON.parse(rendered.settings)).toEqual(JSON.parse(settings));
  });

  test('official login refuses when auth.json holds no credential', () => {
    const adapter = new PiAdapter(environment);
    const activated = adapter.render(profile(), { models });
    expectHttpError(
      () => adapter.renderOfficial(profile(), { ...activated }),
      ERROR_CODES.officialLoginMissing,
      400,
    );
    expectHttpError(
      () => adapter.renderOfficial(profile(), { ...activated, auth: '{}' }),
      ERROR_CODES.officialLoginMissing,
      400,
    );
  });

  test('official login leaves an absent or corrupt settings file alone', () => {
    const adapter = new PiAdapter(environment);
    expect(adapter.renderOfficial(profile(), { auth })).toEqual({});
    expect(adapter.renderOfficial(profile(), { auth, settings: '{not json' })).toEqual({});
  });

  const managed = 'hsw-pi-mc-a1b2c3';
  const member = (model: string, overrides: Partial<AdapterProfile> = {}): AdapterProfile => ({
    name: `template · route · ${model}`,
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-collection',
    model,
    extras: { providerId: managed, api: 'openai-responses' },
    ...overrides,
  });
  const unmanagedFiles = {
    models: JSON.stringify({
      $schema: 'https://pi.dev/schemas/models.schema.json',
      unrelated: { keep: true },
      providers: {
        other: {
          baseUrl: 'https://other',
          apiKey: 'sk-other',
          headers: { 'X-Client': 'desktop' },
          models: [{ id: 'other-model' }],
        },
      },
    }),
    settings: JSON.stringify({ theme: 'dark' }),
  };

  test('a collection render registers every model of one provider with its own facts', () => {
    const adapter = new PiAdapter(environment);
    const collection = [
      { itemId: 'a', profile: member('m1') },
      {
        itemId: 'b',
        profile: member('m2', {
          extras: {
            providerId: managed,
            api: 'anthropic-messages',
            contextWindow: '9000',
            reasoning: 'true',
          },
        }),
      },
    ];
    const rendered = adapter.renderToolModels(
      { models: collection, previous: [], defaultItemId: 'b' },
      unmanagedFiles,
    );
    const parsed = JSON.parse(rendered.models!);
    expect(parsed.$schema).toBe('https://pi.dev/schemas/models.schema.json');
    expect(parsed.unrelated).toEqual({ keep: true });
    expect(parsed.providers.other).toEqual(JSON.parse(unmanagedFiles.models).providers.other);
    // The group's route comes from its first member; every model keeps its own limits.
    expect(parsed.providers[managed]).toEqual({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-collection',
      api: 'openai-responses',
      authHeader: true,
      models: [
        { id: 'm1', name: 'm1', contextWindow: 200000, maxTokens: 8192 },
        { id: 'm2', name: 'm2', contextWindow: 9000, maxTokens: 8192, reasoning: true },
      ],
    });
    expect(JSON.parse(rendered.settings!)).toEqual({
      theme: 'dark',
      defaultProvider: managed,
      defaultModel: 'm2',
    });

    // Rendering the same collection again changes no file, byte for byte.
    const settled = { ...unmanagedFiles, ...rendered };
    expect(
      adapter.renderToolModels(
        {
          models: collection,
          previous: held(collection.map((entry) => entry.profile)),
          defaultItemId: 'b',
        },
        settled,
      ),
    ).toEqual({});
  });

  test('a collection render keeps manual siblings and only clears a default it removes', () => {
    const adapter = new PiAdapter(environment);
    const first = { itemId: 'a', profile: member('m1') };
    const second = { itemId: 'b', profile: member('m2') };
    const live = JSON.parse(unmanagedFiles.models);
    live.providers[managed] = {
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-collection',
      api: 'openai-responses',
      authHeader: true,
      models: [{ id: 'm1' }, { id: 'm2' }, { id: 'manual' }],
    };
    const files = {
      models: JSON.stringify(live),
      settings: JSON.stringify({ defaultProvider: managed, defaultModel: 'm2' }),
    };
    const previous = held([first.profile, second.profile]);

    const reduced = adapter.renderToolModels(
      { models: [first], previous, defaultItemId: null },
      files,
    );
    expect(JSON.parse(reduced.models!).providers[managed].models).toEqual([
      { id: 'manual' },
      { id: 'm1', name: 'm1', contextWindow: 200000, maxTokens: 8192 },
    ]);
    expect(JSON.parse(reduced.settings!)).toEqual({});

    const emptied = adapter.renderToolModels({ models: [], previous, defaultItemId: null }, files);
    expect(JSON.parse(emptied.models!).providers[managed].models).toEqual([{ id: 'manual' }]);

    // A default naming anything outside the collection is left where the user put it,
    // down to the settings file not being rendered: its key order survives as well.
    const external = {
      ...files,
      settings: JSON.stringify({
        theme: 'dark',
        defaultProvider: 'other',
        defaultModel: 'other-model',
        tail: true,
      }),
    };
    const untouched = adapter.renderToolModels(
      { models: [], previous, defaultItemId: null },
      external,
    );
    expect(untouched.settings).toBeUndefined();
    expect(JSON.parse(untouched.models!).providers[managed].models).toEqual([{ id: 'manual' }]);
  });

  test('a collection render refuses collisions, shadowed credentials and unparsable files', () => {
    const adapter = new PiAdapter(environment);
    const collection = [{ itemId: 'a', profile: member('m1') }];
    // A provider carrying our id that no application of ours holds is somebody else's.
    const occupied = JSON.parse(unmanagedFiles.models);
    occupied.providers[managed] = { baseUrl: 'https://elsewhere', models: [] };
    expectHttpError(
      () =>
        adapter.renderToolModels(
          { models: collection, previous: [], defaultItemId: 'a' },
          { ...unmanagedFiles, models: JSON.stringify(occupied) },
        ),
      ERROR_CODES.toolModelsConflict,
      409,
    );
    // auth.json would win over the key we write, so the group must not be shadowed there.
    expectHttpError(
      () =>
        adapter.renderToolModels(
          { models: collection, previous: [], defaultItemId: 'a' },
          { ...unmanagedFiles, auth: JSON.stringify({ [managed]: { type: 'api_key', key: 'x' } }) },
        ),
      ERROR_CODES.toolModelsConflict,
      409,
    );
    // A hand-added model with the id we are about to register is not ours to replace.
    const manual = JSON.parse(unmanagedFiles.models);
    manual.providers[managed] = {
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-collection',
      api: 'openai-responses',
      models: [{ id: 'm0' }, { id: 'm1' }],
    };
    expectHttpError(
      () =>
        adapter.renderToolModels(
          {
            models: collection,
            previous: [{ itemId: 'old', providerId: managed, modelId: 'm0' }],
            defaultItemId: 'a',
          },
          { ...unmanagedFiles, models: JSON.stringify(manual) },
        ),
      ERROR_CODES.toolModelsConflict,
      409,
    );
    // Moving the route under a hand-added model would silently re-point it elsewhere.
    manual.providers[managed].baseUrl = 'https://moved.example/v1';
    expectHttpError(
      () =>
        adapter.renderToolModels(
          {
            models: [{ itemId: 'old', profile: member('m0') }],
            previous: [{ itemId: 'old', providerId: managed, modelId: 'm0' }],
            defaultItemId: 'old',
          },
          { ...unmanagedFiles, models: JSON.stringify(manual) },
        ),
      ERROR_CODES.toolModelsConflict,
      409,
    );
    for (const files of [
      { ...unmanagedFiles, models: '{not json' },
      { ...unmanagedFiles, settings: '{not json' },
      { ...unmanagedFiles, auth: '{not json' },
      { ...unmanagedFiles, models: JSON.stringify({ providers: [] }) },
    ]) {
      expectHttpError(
        () =>
          adapter.renderToolModels({ models: collection, previous: [], defaultItemId: 'a' }, files),
        ERROR_CODES.nativeConfigInvalid,
        400,
      );
    }
  });

  test('detect lists every model of a managed provider and marks only the pointed tuple active', () => {
    const adapter = new PiAdapter(environment);
    const live = JSON.parse(unmanagedFiles.models);
    live.providers[managed] = {
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-collection',
      api: 'openai-completions',
      models: [{ id: 'm1', contextWindow: 5000 }, { id: 'm2' }],
    };
    const detected = adapter.detect!({
      models: JSON.stringify(live),
      settings: JSON.stringify({ defaultProvider: managed, defaultModel: 'm2' }),
    });
    expect(detected.map((entry) => [entry.key, entry.active])).toEqual([
      ['other', false],
      [`${managed}-m1`, false],
      [`${managed}-m2`, true],
    ]);
    expect(detected[1]!.model).toBe('m1');
    expect(detected[1]!.extras.contextWindow).toBe('5000');
    // A pointer naming a model the provider no longer has selects nothing.
    const stale = adapter.detect!({
      models: JSON.stringify(live),
      settings: JSON.stringify({ defaultProvider: managed, defaultModel: 'gone' }),
    });
    expect(stale.every((entry) => !entry.active)).toBe(true);
  });

  test('backfill keeps the profile model when a managed provider no longer lists it', () => {
    const adapter = new PiAdapter(environment);
    const live = JSON.parse(unmanagedFiles.models);
    live.providers[managed] = {
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-collection',
      models: [{ id: 'sibling', maxTokens: 1000 }],
    };
    const current = { models: JSON.stringify(live), settings: '{}' };
    expect(adapter.backfill(member('m1'), current)).toMatchObject({
      apiKey: 'sk-collection',
      model: 'm1',
      extras: { providerId: managed },
    });
    expect(adapter.backfill(member('m1'), current)!.extras?.maxTokens).not.toBe('1000');
    expect(adapter.backfill(member('sibling'), current)).toMatchObject({
      model: 'sibling',
      extras: { maxTokens: '1000' },
    });
  });

  test('revoking a collection model drops it alone and frees the default it held', () => {
    const adapter = new PiAdapter(environment);
    const live = JSON.parse(unmanagedFiles.models);
    live.providers[managed] = {
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-collection',
      models: [{ id: 'm1' }, { id: 'manual' }],
    };
    const files = {
      models: JSON.stringify(live),
      settings: JSON.stringify({ defaultProvider: managed, defaultModel: 'm1' }),
    };
    const rendered = adapter.revoke(member('m1'), files);
    expect(JSON.parse(rendered.models!).providers[managed].models).toEqual([{ id: 'manual' }]);
    expect(JSON.parse(rendered.settings!)).toEqual({});
    const last = { ...files, models: rendered.models, settings: rendered.settings };
    expect(
      JSON.parse(adapter.revoke(member('manual'), last).models!).providers[managed],
    ).toBeUndefined();
  });
});

describe('dsh adapter', () => {
  const settings = [
    '# keep this comment',
    'ui-theme:',
    '  theme: dark',
    'llm-pi-ai:',
    '  providers:',
    '    other:',
    '      baseURL: https://other.example/v1',
    '',
  ].join('\n');

  test('registers and selects a route while keeping unrelated settings', () => {
    const adapter = new DshAdapter(environment);
    const rendered = adapter.render(
      profile({
        name: 'CLIProxy Main',
        baseUrl: 'https://gateway.example.com/cliproxy/v1',
        model: 'gpt-5.6-sol',
        extras: { api: 'openai-responses', contextWindow: '262144', maxTokens: '32768' },
      }),
      { settings, credentials: 'OTHER_API_KEY: keep\n' },
    );

    expect(rendered.settings).toContain('# keep this comment');
    const parsedSettings = parseYaml(rendered.settings);
    const route = parsedSettings['llm-pi-ai'].providers['cliproxy-main'];
    expect(parsedSettings['ui-theme'].theme).toBe('dark');
    expect(parsedSettings['llm-pi-ai'].providers.other).toBeDefined();
    expect(parsedSettings['agent-default-model']).toEqual({
      provider: 'cliproxy-main',
      model: 'gpt-5.6-sol',
    });
    expect(route.apiKeyEnv).toBe('CLIPROXY_MAIN_API_KEY');
    expect(route.api).toBe('openai-responses');
    expect(route.baseURL).toBe('https://gateway.example.com/cliproxy/v1');
    expect(route.models[0]).toEqual({
      id: 'gpt-5.6-sol',
      name: 'gpt-5.6-sol',
      contextWindow: 262144,
      maxTokens: 32768,
    });

    expect(parseYaml(rendered.credentials)).toEqual({
      version: 1,
      refs: { OTHER_API_KEY: 'keep', CLIPROXY_MAIN_API_KEY: 'sk-new' },
    });
  });

  test('revokes only the managed route and credential', () => {
    const adapter = new DshAdapter(environment);
    const selected = adapter.render(profile(), {
      settings,
      credentials: 'OTHER_API_KEY: keep\n',
    });
    const rendered = adapter.revoke(profile(), selected);
    const parsedSettings = parseYaml(rendered.settings);

    expect(parsedSettings['llm-pi-ai'].providers['glm-main']).toBeUndefined();
    expect(parsedSettings['llm-pi-ai'].providers.other).toBeDefined();
    expect(parsedSettings['agent-default-model']).toBeUndefined();
    expect(parseYaml(rendered.credentials)).toEqual({
      version: 1,
      refs: { OTHER_API_KEY: 'keep' },
    });
  });

  test('recovers hand edits from both DSH documents', () => {
    const adapter = new DshAdapter(environment);
    const rendered = adapter.render(profile(), {});
    const edited = parseYaml(rendered.settings);
    edited['llm-pi-ai'].providers['glm-main'].baseURL = 'https://edited.example/v1';
    edited['llm-pi-ai'].providers['glm-main'].models[0].id = 'edited-model';
    edited['llm-pi-ai'].providers['glm-main'].models[0].contextWindow = 128000;

    expect(
      adapter.backfill(profile(), {
        settings: `${JSON.stringify(edited)}\n`,
        credentials: 'GLM_MAIN_API_KEY: sk-edited\n',
      }),
    ).toMatchObject({
      baseUrl: 'https://edited.example/v1',
      apiKey: 'sk-edited',
      model: 'edited-model',
      extras: { contextWindow: '128000' },
    });
  });

  test('rejects an empty model or key', () => {
    const adapter = new DshAdapter(environment);
    expectHttpError(
      () => adapter.render(profile({ model: '' }), {}),
      ERROR_CODES.adapterModelRequired,
      400,
    );
    expectHttpError(
      () => adapter.render(profile({ apiKey: '' }), {}),
      ERROR_CODES.adapterApiKeyRequired,
      400,
    );
  });

  test('declares selectable reasoning efforts for hand-written models', () => {
    const adapter = new DshAdapter(environment);
    const rendered = adapter.render(
      profile({ extras: { reasoningEfforts: 'low,medium,high,xhigh,max' } }),
      {},
    );
    const model = parseYaml(rendered.settings)['llm-pi-ai'].providers['glm-main'].models[0];

    expect(model.reasoningEfforts).toEqual({
      low: 'low',
      medium: 'medium',
      high: 'high',
      xhigh: 'xhigh',
      max: 'max',
    });
  });

  test('saving registers a provider without changing the default model', () => {
    const adapter = new DshAdapter(environment);
    const rendered = adapter.renderAvailable!(profile({ name: 'new-route' }), {
      settings: 'agent-default-model:\n  provider: existing\n  model: old-model\n',
    });
    const parsed = parseYaml(rendered.settings);
    expect(parsed['llm-pi-ai'].providers['new-route']).toBeDefined();
    expect(parsed['agent-default-model']).toEqual({ provider: 'existing', model: 'old-model' });
  });

  test('writes only the endpoint and the credential of the native DeepSeek route', () => {
    const adapter = new DshAdapter(environment);
    const rendered = adapter.render(
      profile({
        model: 'deepseek-v4-flash',
        baseUrl: 'https://api.deepseek.com',
        extras: {
          providerType: 'official',
          models: 'deepseek-v4-flash\ndeepseek-v4-pro',
          maxTokens: '32768',
        },
      }),
      {},
    );
    // DSH's own catalog carries capabilities this manager cannot know, and it refreshes
    // the list from the API; the profile's model list and limits never replace that.
    expect(parseYaml(rendered.settings)['llm-deepseek']).toEqual({
      apiKeyEnv: 'DEEPSEEK_API_KEY',
      baseURL: 'https://api.deepseek.com/anthropic',
    });
    expect(parseYaml(rendered.credentials).refs.DEEPSEEK_API_KEY).toBe('sk-new');
  });

  test('moves an official profile off the OpenAI-format root it was saved on', () => {
    const adapter = new DshAdapter(environment);
    // Saved before DSH posted to the Messages API, and the dialog never shows this field.
    const legacy = profile({
      baseUrl: 'https://api.deepseek.com',
      extras: { providerType: 'official' },
    });

    expect(parseYaml(adapter.render(legacy, {}).settings)['llm-deepseek'].baseURL).toBe(
      'https://api.deepseek.com/anthropic',
    );
    // The probe must test the endpoint the activation writes, over the same protocol.
    expect(adapter.canonicalize!(legacy)).toEqual({
      baseUrl: 'https://api.deepseek.com/anthropic',
    });
    expect(adapter.completionProtocol!(legacy)).toBe('anthropic-messages');
    // A relay the official route was pointed at by hand is the user's to keep, and a
    // custom provider may sit on the OpenAI-format root quite legitimately.
    expect(
      adapter.canonicalize!(
        profile({ baseUrl: 'https://relay.example.com', extras: { providerType: 'official' } }),
      ),
    ).toEqual({ baseUrl: 'https://relay.example.com' });
    expect(adapter.canonicalize!(profile({ baseUrl: 'https://api.deepseek.com' }))).toEqual({});
  });

  test('re-selects a detected DeepSeek official API key without copying it into a profile', () => {
    const adapter = new DshAdapter(environment);
    const rendered = adapter.renderOfficial!(undefined, {
      settings: [
        'llm-deepseek:',
        '  apiKeyEnv: DEEPSEEK_API_KEY',
        '  models:',
        '    - id: deepseek-v4-flash',
        'agent-default-model:',
        '  provider: relay',
        '  model: old-model',
        '',
      ].join('\n'),
      credentials: 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: sk-native\n',
    });

    const written = parseYaml(rendered.settings);
    expect(written['agent-default-model']).toEqual({
      provider: 'deepseek-official',
      model: 'old-model',
    });
    expect(rendered.credentials).toBeUndefined();
    expect(
      adapter.official!({
        settings: rendered.settings,
        credentials: 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: sk-native\n',
      }),
    ).toMatchObject({ kind: 'native-api', available: true });
    expect(
      adapter.official!({ settings: rendered.settings, credentials: 'version: 1\n' }),
    ).toBeUndefined();
  });

  test('moves a native route off the OpenAI-format root when re-selecting it', () => {
    const adapter = new DshAdapter(environment);
    const rendered = adapter.renderOfficial!(undefined, {
      settings: [
        'llm-deepseek:',
        '  apiKeyEnv: DEEPSEEK_API_KEY',
        '  baseURL: https://api.deepseek.com',
        '  models:',
        '    - id: deepseek-v4-flash',
        'agent-default-model:',
        '  provider: relay',
        '  model: old-model',
        '',
      ].join('\n'),
      credentials: 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: sk-native\n',
    });

    const written = parseYaml(rendered.settings);
    expect(written['llm-deepseek'].baseURL).toBe('https://api.deepseek.com/anthropic');
    // Everything else in the block is still DSH's own.
    expect(written['llm-deepseek'].models).toEqual([{ id: 'deepseek-v4-flash' }]);
    expect(written['agent-default-model']).toEqual({
      provider: 'deepseek-official',
      model: 'old-model',
    });
  });

  test('rebuilds a deleted settings.yaml from the surviving official credential', () => {
    const adapter = new DshAdapter(environment);
    const current = { credentials: 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: sk-native\n' };
    const rendered = adapter.renderOfficial!(undefined, current);

    const written = parseYaml(rendered.settings);
    // The catalog stays DSH's own, which also declares the model the pointer names.
    expect(written['llm-deepseek']).toEqual({
      apiKeyEnv: 'DEEPSEEK_API_KEY',
      baseURL: 'https://api.deepseek.com/anthropic',
    });
    expect(written['agent-default-model']).toEqual({
      provider: 'deepseek-official',
      model: 'deepseek-flash',
    });
    // The credential file already holds the key, so it is left untouched.
    expect(rendered.credentials).toBeUndefined();
    expect(adapter.official!(current)).toMatchObject({ kind: 'native-api', available: true });
  });

  test('hands a catalog it wrote back to DSH, on either path to the official route', () => {
    // What an earlier version left behind: one bare entry, which hid DSH's own catalog.
    const leftBehind = [
      'llm-deepseek:',
      '  apiKeyEnv: DEEPSEEK_API_KEY',
      '  baseURL: https://api.deepseek.com/anthropic',
      '  maxTokens: 256000',
      '  models:',
      '    - id: deepseek-flash',
      '      name: deepseek-flash',
      '      contextWindow: 1000000',
      '      maxTokens: 256000',
      'agent-default-model:',
      '  provider: relay',
      '  model: old-model',
      '',
    ].join('\n');
    const credentials = 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: sk-native\n';
    const adapter = new DshAdapter(environment);
    const endpoint = {
      apiKeyEnv: 'DEEPSEEK_API_KEY',
      baseURL: 'https://api.deepseek.com/anthropic',
    };

    // Re-selecting the official login...
    expect(
      officialRoute(
        adapter.renderOfficial!(undefined, { settings: leftBehind, credentials }).settings,
      ),
    ).toEqual(endpoint);
    // ...and activating the saved official profile, whose own list and limits stay out.
    const activated = adapter.render(
      profile({
        baseUrl: 'https://api.deepseek.com/anthropic',
        model: 'deepseek-v4-pro',
        extras: { providerType: 'official', models: 'deepseek-v4-pro', maxTokens: '32768' },
      }),
      { settings: leftBehind, credentials },
    );
    expect(officialRoute(activated.settings)).toEqual(endpoint);
    expect(parseYaml(activated.settings)['agent-default-model']).toEqual({
      provider: 'deepseek-official',
      model: 'deepseek-v4-pro',
    });
  });

  test('leaves a catalog the user curated in DSH alone', () => {
    const adapter = new DshAdapter(environment);
    const rendered = adapter.renderOfficial!(undefined, {
      settings: [
        'llm-deepseek:',
        '  maxTokens: 8192',
        '  models:',
        '    - id: deepseek-flash',
        '      name: DeepSeek-V4.1-Flash',
        '      inputModalities: [text, image]',
        '',
      ].join('\n'),
      credentials: 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: sk-native\n',
    });

    // A display name of the user's own is what tells their entry from this manager's.
    expect(parseYaml(rendered.settings)['llm-deepseek']).toEqual({
      maxTokens: 8192,
      models: [
        { id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', inputModalities: ['text', 'image'] },
      ],
    });
  });

  test('keeps custom providers while rebuilding the missing native route', () => {
    const adapter = new DshAdapter(environment);
    const rendered = adapter.renderOfficial!(undefined, {
      settings: [
        'llm-pi-ai:',
        '  providers:',
        '    relay:',
        '      baseURL: https://relay.example.com',
        'agent-default-model:',
        '  provider: relay',
        '  model: relay-model',
        '',
      ].join('\n'),
      credentials: 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: sk-native\n',
    });

    const written = parseYaml(rendered.settings);
    expect(written['llm-pi-ai'].providers.relay.baseURL).toBe('https://relay.example.com');
    expect(written['llm-deepseek'].apiKeyEnv).toBe('DEEPSEEK_API_KEY');
    // The pointer must name a model the rebuilt route declares, not the old relay one.
    expect(written['agent-default-model']).toEqual({
      provider: 'deepseek-official',
      model: 'deepseek-flash',
    });
  });

  test('refuses to rebuild when the credential is gone or settings is unparsable', () => {
    const adapter = new DshAdapter(environment);
    expectHttpError(
      () => adapter.renderOfficial!(undefined, {}),
      ERROR_CODES.officialApiKeyMissing,
      400,
    );
    // A corrupt settings document may hold hand edits; never rebuild over it.
    expectHttpError(
      () =>
        adapter.renderOfficial!(undefined, {
          settings: 'llm-deepseek: [',
          credentials: 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: sk-native\n',
        }),
      ERROR_CODES.officialApiKeyMissing,
      400,
    );
    expect(
      adapter.official!({
        settings: 'llm-deepseek: [',
        credentials: 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: sk-native\n',
      }),
    ).toBeUndefined();
  });

  // DSH 0.2 reads `profiles/<name>/cordis.patch.yml`: a top-level array of loader rows
  // where a row's `config` replaces the one beneath it whole. DSH's own editor writes
  // that file, and its hot reloader applies an outside edit without a restart.
  describe('profile patch', () => {
    const patch = [
      '# Your patch layer for this dsh profile',
      '- id: ui-theme',
      "  name: '@deepseek-ai/dsh-client-ui-theme'",
      '  config:',
      '    preference: system',
      '- id: session-persistence-jsonl',
      "  name: '@deepseek-ai/dsh-session-persistence-jsonl'",
      '  config:',
      "    root: !!js dshHomePath('sessions')",
      '- id: llm-pi-ai',
      "  name: '@deepseek-ai/dsh-llm-pi-ai'",
      '  config:',
      '    providers:',
      '      gpt:',
      '        displayName: gpt',
      '        apiKeyEnv: GPT_API_KEY',
      '        api: openai-responses',
      '        baseURL: https://relay.example.com/v1',
      '        models:',
      '          - id: gpt-5.6',
      '            name: gpt-5.6',
      '            contextWindow: 262144',
      '            maxTokens: 32768',
      '- id: agent-default-model',
      '  config:',
      '    provider: gpt',
      '    model: gpt-5.6',
      '',
    ].join('\n');
    const credentials = 'version: 1\nrefs:\n  GPT_API_KEY: sk-gpt\n';
    const relay = profile({
      name: 'gpt',
      baseUrl: 'https://relay.example.com/v1',
      apiKey: 'sk-gpt',
      model: 'gpt-5.6',
      extras: { api: 'openai-responses' },
    });

    let sandbox: Sandbox;
    beforeEach(() => {
      sandbox = createSandbox('hsw-dsh-patch');
    });
    afterEach(() => sandbox.dispose());

    /** Writes what DSH needs before it treats a directory as one of its profiles. */
    function initialisedProfile(content = patch): string {
      const dir = sandbox.home('.dsh', 'profiles', 'desktop');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'package.json'), '{"name":"dsh-profile-desktop"}\n');
      writeFileSync(join(dir, 'cordis.patch.yml'), content);
      return join(dir, 'cordis.patch.yml');
    }

    const live = (): IEnvironmentService => ({
      ...environment,
      harnessHomes: { ...environment.harnessHomes, dsh: sandbox.home('.dsh') },
    });

    test('manages the profile patch once DSH has created the profile, and the legacy document until then', () => {
      const adapter = new DshAdapter(live());
      expect(adapter.targets().find((target) => target.key === 'settings')).toMatchObject({
        label: 'settings.yaml',
        path: sandbox.home('.dsh', 'settings.yaml'),
      });

      const path = initialisedProfile();
      const [settingsTarget, credentialsTarget, ...rest] = adapter.targets();
      expect(settingsTarget).toMatchObject({ key: 'settings', label: 'cordis.patch.yml', path });
      expect(credentialsTarget.key).toBe('credentials');
      // Nothing is left over from the pre-0.2 document, so there is nothing to retire.
      expect(rest).toEqual([]);
    });

    test('registers a route in the profile patch and leaves every other row as written', () => {
      initialisedProfile();

      const rendered = new DshAdapter(live()).render(
        profile({ extras: { api: 'openai-completions' } }),
        { settings: patch, credentials },
      );

      expect(rendered.settings).toContain('# Your patch layer for this dsh profile');
      expect(patchRows(rendered.settings).map((entry) => entry.id)).toEqual([
        'ui-theme',
        'session-persistence-jsonl',
        'llm-pi-ai',
        'agent-default-model',
      ]);
      expect(patchRow(rendered.settings, 'ui-theme')).toEqual({
        id: 'ui-theme',
        name: '@deepseek-ai/dsh-client-ui-theme',
        config: { preference: 'system' },
      });
      expect(rendered.settings).toContain("root: !!js dshHomePath('sessions')");
      // DSH's own row keeps its plugin name; the provider list gains one entry.
      expect(patchRow(rendered.settings, 'llm-pi-ai')).toMatchObject({
        name: '@deepseek-ai/dsh-llm-pi-ai',
        config: {
          providers: {
            gpt: expect.objectContaining({ apiKeyEnv: 'GPT_API_KEY' }),
            'glm-main': {
              displayName: 'glm-main',
              apiKeyEnv: 'GLM_MAIN_API_KEY',
              api: 'openai-completions',
              baseURL: 'https://api.z.ai/api/anthropic',
              models: [expect.objectContaining({ id: 'glm-4.6' })],
            },
          },
        },
      });
      // Both fields: a patch row replaces DSH's own selection whole.
      expect(patchRow(rendered.settings, 'agent-default-model')).toEqual({
        id: 'agent-default-model',
        config: { provider: 'glm-main', model: 'glm-4.6' },
      });
    });

    test('adds the rows a fresh profile lacks and renders the same file a second time', () => {
      const path = initialisedProfile('- id: ui-theme\n  config:\n    preference: dark\n');
      const adapter = new DshAdapter(live());
      const current = { settings: readFileSync(path, 'utf8') };

      const once = adapter.render(profile(), current);
      const twice = adapter.render(profile(), { ...current, ...once });

      expect(twice).toEqual(once);
      expect(patchRows(once.settings)).toEqual([
        { id: 'ui-theme', config: { preference: 'dark' } },
        {
          id: 'llm-pi-ai',
          config: {
            providers: { 'glm-main': expect.objectContaining({ apiKeyEnv: 'GLM_MAIN_API_KEY' }) },
          },
        },
        { id: 'agent-default-model', config: { provider: 'glm-main', model: 'glm-4.6' } },
      ]);
    });

    test('revokes a route from the profile patch and hands the selection back when it pointed there', () => {
      initialisedProfile();

      const rendered = new DshAdapter(live()).revoke!(relay, { settings: patch, credentials });

      expect(patchRows(rendered.settings).map((entry) => entry.id)).toEqual([
        'ui-theme',
        'session-persistence-jsonl',
        'llm-pi-ai',
      ]);
      expect(patchRow(rendered.settings, 'llm-pi-ai')).toMatchObject({ config: { providers: {} } });
      expect(parseYaml(rendered.credentials).refs).toEqual({});
    });

    test('owns the official route through the credential alone', () => {
      const path = initialisedProfile('- id: ui-theme\n  config:\n    preference: dark\n');
      const adapter = new DshAdapter(live());
      // DSH drops a row equal to its built-in default, so a profile that already selects
      // the official route carries neither `llm-deepseek` nor `agent-default-model`.
      const current = {
        settings: readFileSync(path, 'utf8'),
        credentials: 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: sk-native\n',
      };

      expect(adapter.official!(current)).toMatchObject({ kind: 'native-api', available: true });
      // A row naming only the provider would fail a required field, and none is needed.
      expect(adapter.renderOfficial!(undefined, current).settings).toBe(current.settings);

      const custom = adapter.render(profile(), current);
      const selected = patchRows(
        adapter.renderOfficial!(undefined, { ...current, settings: custom.settings }).settings,
      );
      // DSH's own model choice survives the switch back.
      expect(selected.find((entry) => entry.id === 'agent-default-model')).toEqual({
        id: 'agent-default-model',
        config: { provider: 'deepseek-official', model: 'glm-4.6' },
      });
    });

    test('hands a catalog it wrote back to DSH, keeping the row otherwise as DSH wrote it', () => {
      // The shape an earlier version left on disk: one bare entry in place of DSH's catalog.
      const path = initialisedProfile(
        [
          '- id: llm-deepseek',
          "  name: '@deepseek-ai/dsh-llm-deepseek-api-key'",
          '  config:',
          '    baseURL: https://api.deepseek.com/anthropic',
          '    maxTokens: 256000',
          '    models:',
          '      - id: deepseek-flash',
          '        name: deepseek-flash',
          '        contextWindow: 1000000',
          '        maxTokens: 256000',
          '    apiKeyEnv: DEEPSEEK_API_KEY',
          '',
        ].join('\n'),
      );

      const rendered = new DshAdapter(live()).renderOfficial!(undefined, {
        settings: readFileSync(path, 'utf8'),
        credentials: 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: sk-native\n',
      });

      expect(patchRow(rendered.settings, 'llm-deepseek')).toEqual({
        id: 'llm-deepseek',
        name: '@deepseek-ai/dsh-llm-deepseek-api-key',
        config: { baseURL: 'https://api.deepseek.com/anthropic', apiKeyEnv: 'DEEPSEEK_API_KEY' },
      });
    });

    test('empties a leftover settings.yaml, which DSH would import over the profile at its next start', () => {
      initialisedProfile();
      const legacy = sandbox.home('.dsh', 'settings.yaml');
      writeFileSync(legacy, 'llm-deepseek:\n  baseURL: https://api.deepseek.com\n');
      const adapter = new DshAdapter(live());

      expect(adapter.targets().map((target) => target.key)).toEqual([
        'settings',
        'credentials',
        'legacySettings',
      ]);
      const rendered = adapter.render(profile(), {
        settings: patch,
        credentials,
        legacySettings: readFileSync(legacy, 'utf8'),
      });
      expect(rendered.legacySettings).toBe('{}\n');
    });

    test('refuses a profile patch whose root is not a YAML array', () => {
      const path = initialisedProfile('llm-deepseek:\n  baseURL: https://relay.example.com\n');
      const adapter = new DshAdapter(live());

      expectHttpError(
        () => adapter.render(profile(), { settings: readFileSync(path, 'utf8') }),
        ERROR_CODES.nativeConfigInvalid,
        400,
      );
    });
  });
});

describe('claude-desktop adapter', () => {
  test('writes 3p deployment mode, preserves sibling configLibrary entries, and orders models with primary first', () => {
    const adapter = new ClaudeDesktopAdapter(environment);
    const rendered = adapter.render(
      profile({
        name: 'cliproxy-kimi',
        baseUrl: 'https://gateway.example.com/v1/',
        apiKey: 'sk-cliproxy',
        model: 'claude-sonnet-relay',
        extras: {
          authScheme: 'bearer',
          effortLevel: 'high',
          models: 'claude-opus-relay=GLM-5.4\nclaude-sonnet-4-5[1m]',
        },
      }),
      {
        desktopConfig: JSON.stringify({ mcpServers: { demo: { command: 'npx' } } }),
        libraryMeta: JSON.stringify({
          appliedId: '4e486149-40b7-48b3-b7d4-25f4f7b13b42',
          hybridPointer: { bootstrapUrl: 'https://old.example.com' },
          entries: [{ id: '4e486149-40b7-48b3-b7d4-25f4f7b13b42', name: 'Z.AI · Claude Code' }],
        }),
      },
    );

    const desktopConfig = JSON.parse(rendered.desktopConfig);
    expect(desktopConfig).toEqual({
      mcpServers: { demo: { command: 'npx' } },
      deploymentMode: '3p',
    });

    const meta = JSON.parse(rendered.libraryMeta);
    expect(meta.appliedId).toBe(CLAUDE_DESKTOP_ENTRY_ID);
    expect(meta.hybridPointer).toBeUndefined();
    expect(meta.entries).toEqual([
      { id: '4e486149-40b7-48b3-b7d4-25f4f7b13b42', name: 'Z.AI · Claude Code' },
      { id: CLAUDE_DESKTOP_ENTRY_ID, name: 'cliproxy-kimi' },
    ]);

    const entry = JSON.parse(rendered.gatewayEntry);
    expect(entry).toMatchObject({
      inferenceProvider: 'gateway',
      inferenceCredentialKind: 'static',
      inferenceGatewayBaseUrl: 'https://gateway.example.com',
      inferenceGatewayAuthScheme: 'bearer',
      inferenceGatewayApiKey: 'sk-cliproxy',
      defaultModelEffort: 'high',
      alwaysStartWithDefaultModel: true,
      chatTabEnabled: true,
      inferenceModels: [
        { name: 'claude-sonnet-relay' },
        { name: 'claude-opus-relay', labelOverride: 'GLM-5.4' },
        { name: 'claude-sonnet-4-5', supports1m: true },
      ],
    });
  });

  test('keeps OS Keychain-sealed apiKey in sync when key is unchanged, and rewrites plaintext when rotated', () => {
    const adapter = new ClaudeDesktopAdapter(environment);
    const active = profile({ apiKey: 'sk-same', model: 'claude-sonnet-relay' });
    const first = adapter.render(active, {});
    const firstEntry = JSON.parse(first.gatewayEntry);

    // Simulate Claude Desktop's startup sweep sealing the plaintext key in-place.
    const sealedOnDisk = JSON.stringify({
      ...firstEntry,
      inferenceGatewayApiKey: '__sealed__:v1:ciphertext-for-sk-same',
    });

    const reRenderedSameKey = JSON.parse(
      adapter.render(active, {
        desktopConfig: first.desktopConfig,
        libraryMeta: first.libraryMeta,
        gatewayEntry: sealedOnDisk,
      }).gatewayEntry,
    );
    expect(reRenderedSameKey.inferenceGatewayApiKey).toBe('__sealed__:v1:ciphertext-for-sk-same');

    const rotated = JSON.parse(
      adapter.render(profile({ apiKey: 'sk-rotated', model: 'claude-sonnet-relay' }), {
        desktopConfig: first.desktopConfig,
        libraryMeta: first.libraryMeta,
        gatewayEntry: sealedOnDisk,
      }).gatewayEntry,
    );
    expect(rotated.inferenceGatewayApiKey).toBe('sk-rotated');
  });

  test('backfill and detect never leak or adopt a Keychain-sealed ciphertext as plaintext apiKey', () => {
    const adapter = new ClaudeDesktopAdapter(environment);
    const current = {
      desktopConfig: JSON.stringify({ deploymentMode: '3p' }),
      libraryMeta: JSON.stringify({
        appliedId: CLAUDE_DESKTOP_ENTRY_ID,
        entries: [{ id: CLAUDE_DESKTOP_ENTRY_ID, name: 'cliproxy' }],
      }),
      gatewayEntry: JSON.stringify({
        inferenceProvider: 'gateway',
        inferenceGatewayBaseUrl: 'https://gateway.example.com',
        inferenceGatewayAuthScheme: 'x-api-key',
        inferenceGatewayApiKey: '__sealed__:v1:opaque-blob',
        inferenceModels: [
          { name: 'claude-sonnet-relay' },
          { name: 'claude-opus-relay', labelOverride: 'GLM-5.4' },
        ],
        defaultModelEffort: 'max',
        alwaysStartWithDefaultModel: false,
        chatTabEnabled: false,
      }),
    };

    const backfilled = adapter.backfill(
      profile({ name: 'cliproxy', apiKey: 'sk-stored' }),
      current,
    );
    expect(backfilled.apiKey).toBe('sk-stored');
    expect(backfilled.model).toBe('claude-sonnet-relay');
    expect(backfilled.extras).toMatchObject({
      authScheme: 'x-api-key',
      effortLevel: 'max',
      alwaysStartWithDefault: 'false',
      chatTabEnabled: 'false',
      models: 'claude-opus-relay=GLM-5.4',
    });

    const detected = adapter.detect(current);
    expect(detected).toHaveLength(1);
    expect(detected[0]).toMatchObject({
      key: 'cliproxy',
      baseUrl: 'https://gateway.example.com',
      model: 'claude-sonnet-relay',
      apiKey: '',
      active: true,
    });
  });

  test('refuses to overwrite malformed metadata', () => {
    const adapter = new ClaudeDesktopAdapter(environment);
    expectHttpError(
      () =>
        adapter.render(profile({ model: 'claude-sonnet-relay' }), {
          libraryMeta: JSON.stringify({ entries: {} }),
        }),
      ERROR_CODES.nativeConfigInvalid,
      400,
    );
  });

  test('renderOfficial sets deploymentMode to 1p while leaving MCP servers intact', () => {
    const adapter = new ClaudeDesktopAdapter(environment);
    const rendered = adapter.renderOfficial(undefined, {
      desktopConfig: JSON.stringify({
        deploymentMode: '3p',
        mcpServers: { local: { command: 'node' } },
      }),
    });
    expect(rendered).toEqual({
      desktopConfig: `${JSON.stringify(
        { deploymentMode: '1p', mcpServers: { local: { command: 'node' } } },
        null,
        2,
      )}\n`,
    });
  });

  test('projects favorite modelCatalog with primary model first, 1M context flag, and maxEffort', () => {
    const adapter = new ClaudeDesktopAdapter(environment);
    const rendered = adapter.render(
      profile({
        model: 'claude-sonnet-relay',
        extras: {
          modelCatalog: JSON.stringify([
            {
              model: 'claude-haiku-relay',
              facts: { contextWindow: 200000, supportedReasoningEfforts: ['low', 'medium'] },
            },
            {
              model: 'claude-sonnet-relay',
              facts: {
                contextWindow: 1000000,
                supportedReasoningEfforts: ['low', 'high', 'xhigh'],
              },
            },
          ]),
        },
      }),
      {},
    );
    const entry = JSON.parse(rendered.gatewayEntry);
    expect(entry.inferenceModels).toEqual([
      { name: 'claude-sonnet-relay', supports1m: true, maxEffort: 'xhigh' },
      { name: 'claude-haiku-relay', maxEffort: 'medium' },
    ]);
  });

  test('writes a helper-script entry and the gateway files for models Desktop cannot route itself', () => {
    const sandbox = createSandbox('hsw-desktop-routed');
    try {
      sandbox.setEnv('HSW_DESKTOP_GATEWAY_PORT', '19000');
      const adapter = new ClaudeDesktopAdapter(environment);
      const routed = profile({
        model: 'kimi/k3.1-pro',
        baseUrl: 'https://gateway.example.com/cliproxy/v1',
        apiKey: 'sk-cliproxy',
        extras: { models: 'glm-5.4', authScheme: 'x-api-key' },
      });
      const rendered = adapter.render(routed, {});
      const script = join(environment.harnessHomes.claudeDesktop, 'hsw-gateway', 'gateway.mjs');

      // Only what render produces is written and inspected, so a direct profile below
      // never drags the gateway along.
      expect(Object.keys(rendered).toSorted()).toEqual([
        'desktopConfig',
        'gatewayConfig',
        'gatewayEntry',
        'gatewayScript',
        'libraryMeta',
      ]);
      const entry = JSON.parse(rendered.gatewayEntry);
      expect(entry).toMatchObject({
        inferenceProvider: 'gateway',
        inferenceCredentialKind: 'helper-script',
        inferenceGatewayBaseUrl: 'http://127.0.0.1:19000',
        inferenceGatewayAuthScheme: 'bearer',
        inferenceCredentialHelperArgs: [script, '--helper'],
        inferenceModels: [
          {
            name: expect.stringMatching(/^hsw-claude-route-[0-9a-f]{24}$/),
            labelOverride: 'kimi/k3.1-pro',
            anthropicFamilyTier: 'sonnet',
            isFamilyDefault: true,
          },
          {
            name: expect.stringMatching(/^hsw-claude-route-[0-9a-f]{24}$/),
            labelOverride: 'glm-5.4',
          },
        ],
      });
      expect(entry).not.toHaveProperty('inferenceGatewayApiKey');
      expect(entry).not.toHaveProperty('$schema');
      expect(rendered.gatewayEntry).not.toContain('sk-cliproxy');

      const config = JSON.parse(rendered.gatewayConfig);
      expect(config).toEqual({
        version: 1,
        host: '127.0.0.1',
        port: 19000,
        token: desktopGatewayToken(routed),
        upstreamBaseUrl: routed.baseUrl,
        upstreamApiKey: 'sk-cliproxy',
        upstreamAuthScheme: 'x-api-key',
        routes: [
          {
            id: entry.inferenceModels[0].name,
            upstream: 'kimi/k3.1-pro',
            displayName: 'kimi/k3.1-pro',
          },
          { id: entry.inferenceModels[1].name, upstream: 'glm-5.4', displayName: 'glm-5.4' },
        ],
      });
      expect(rendered.gatewayScript).toBe(GATEWAY_SCRIPT_SOURCE);
    } finally {
      sandbox.dispose();
    }
  });

  test('clears the other credential mode when switching between direct and routed models', () => {
    const adapter = new ClaudeDesktopAdapter(environment);
    const helperKeys = [
      'inferenceGatewayAutoModeServerChecks',
      'inferenceCredentialHelper',
      'inferenceCredentialHelperWindows',
      'inferenceCredentialHelperArgs',
      'inferenceCredentialHelperTtlSec',
      'inferenceCredentialHelperTimeoutSec',
      'inferenceCredentialHelperSilentRefreshEnabled',
    ];
    const routed = adapter.render(profile({ model: 'kimi/k3.1-pro' }), {});
    expect(JSON.parse(routed.gatewayEntry).inferenceGatewayAutoModeServerChecks).toBe(false);

    const direct = JSON.parse(
      adapter.render(profile({ model: 'claude-sonnet-relay' }), routed).gatewayEntry,
    );
    expect(direct).toMatchObject({
      inferenceCredentialKind: 'static',
      inferenceGatewayApiKey: 'sk-new',
    });
    for (const key of helperKeys) {
      expect(direct).not.toHaveProperty(key);
    }

    const sealed = JSON.stringify({ ...direct, inferenceGatewayApiKey: '__sealed__:v1:cipher' });
    const back = JSON.parse(
      adapter.render(profile({ model: 'kimi/k3.1-pro' }), { ...routed, gatewayEntry: sealed })
        .gatewayEntry,
    );
    expect(back.inferenceCredentialKind).toBe('helper-script');
    expect(back).not.toHaveProperty('inferenceGatewayApiKey');
    expect(back).not.toHaveProperty('$schema');
  });

  test('refuses local routing for another account, which could not run this helper', () => {
    const other = new ClaudeDesktopAdapter({
      ...environment,
      currentUser: { username: 'someone-else' },
    } as IEnvironmentService);
    expectHttpError(
      () => other.render(profile({ model: 'kimi/k3.1-pro' }), {}),
      ERROR_CODES.claudeDesktopGatewayOwnerRequired,
      400,
    );
    expect(
      JSON.parse(other.render(profile({ model: 'claude-sonnet-relay' }), {}).gatewayEntry),
    ).toMatchObject({
      inferenceCredentialKind: 'static',
    });
  });

  test('leaves a helper entry out of backfill and scan, since its key lives in the gateway config', () => {
    const adapter = new ClaudeDesktopAdapter(environment);
    const script = join(environment.harnessHomes.claudeDesktop, 'hsw-gateway', 'gateway.mjs');
    const current = {
      desktopConfig: JSON.stringify({ deploymentMode: '3p' }),
      libraryMeta: JSON.stringify({
        appliedId: CLAUDE_DESKTOP_ENTRY_ID,
        entries: [{ id: CLAUDE_DESKTOP_ENTRY_ID, name: 'cliproxy' }],
      }),
      gatewayEntry: JSON.stringify({
        inferenceProvider: 'gateway',
        inferenceCredentialKind: 'helper-script',
        inferenceGatewayBaseUrl: 'http://127.0.0.1:18788',
        inferenceCredentialHelperArgs: [script, '--helper'],
        inferenceModels: [{ name: 'hsw-claude-route-abc', labelOverride: 'kimi/k3.1-pro' }],
      }),
    };
    expect(adapter.backfill(profile({ name: 'cliproxy', apiKey: 'sk-stored' }), current)).toEqual(
      {},
    );
    expect(adapter.detect(current)).toEqual([]);
    // Recognized by its arguments as well, should the kind have been edited away.
    const untyped = {
      ...current,
      gatewayEntry: JSON.stringify({
        ...JSON.parse(current.gatewayEntry),
        inferenceCredentialKind: 'static',
      }),
    };
    expect(adapter.detect(untyped)).toEqual([]);

    const legacyStaticGateway = {
      ...current,
      gatewayEntry: JSON.stringify({
        inferenceProvider: 'gateway',
        inferenceCredentialKind: 'static',
        inferenceGatewayBaseUrl: 'http://127.0.0.1:8787/claude-desktop-gateway',
        inferenceModels: [
          { name: 'hsw-claude-route-9bc9e5b364291c807530bf5b', labelOverride: 'kimi/k3.1-pro' },
        ],
      }),
    };
    expect(
      adapter.backfill(profile({ name: 'cliproxy', apiKey: 'sk-stored' }), legacyStaticGateway),
    ).toEqual({});
    expect(adapter.detect(legacyStaticGateway)).toEqual([]);
  });

  test('recovers a profile whose primary model was backfilled with a synthetic route ID', () => {
    const adapter = new ClaudeDesktopAdapter(environment);
    const rendered = adapter.render(
      profile({
        model: 'hsw-claude-route-9bc9e5b364291c807530bf5b',
        extras: {
          modelCatalog: JSON.stringify([
            { model: 'or/z-ai/glm-5.3', facts: {} },
            { model: 'kimi/k3.1-pro', facts: {} },
          ]),
        },
      }),
      {},
    );
    const entry = JSON.parse(rendered.gatewayEntry);
    expect(
      entry.inferenceModels.map((item: { labelOverride: string }) => item.labelOverride),
    ).toEqual(['kimi/k3.1-pro', 'or/z-ai/glm-5.3']);
  });
});

describe('provider ids', () => {
  test('names without ascii letters still get distinct ids', () => {
    const adapter = new KimiAdapter(environment);
    const first = adapter.render(profile({ name: '主力' }), {}).config;
    const second = adapter.render(profile({ name: '备用' }), {}).config;

    expect(idOf(first)).toStartWith('provider-');
    expect(idOf(first)).not.toBe(idOf(second));
  });
});

describe('form field localization', () => {
  // Typed as the interface, not the concrete classes: these assertions are about the
  // contract every adapter serves to the UI, and the optional members live there.
  const adapters: HarnessAdapter[] = [
    new ClaudeAdapter(environment),
    new ClaudeDesktopAdapter(environment),
    new CodexAdapter(environment),
    new KimiAdapter(environment),
    new PiAdapter(environment),
    new DshAdapter(environment),
  ];

  test('every catalog key an adapter emits exists in every language', () => {
    // The web UI renders these keys instead of the adapter's own Chinese prose. A key with
    // no catalog entry silently falls back to that prose, so an English reader would see
    // Chinese with nothing failing anywhere — this is the only thing that catches it.
    const missing: string[] = [];
    for (const adapter of adapters) {
      for (const key of catalogKeys(adapter)) {
        for (const language of LANGUAGES) {
          if (typeof lookup(CATALOGS[language], key) !== 'string') {
            missing.push(`${language}: ${key} (${adapter.id})`);
          }
        }
      }
    }
    expect(missing).toEqual([]);
  });

  test('every field carrying prose carries a key for it', () => {
    // The type now demands a `labelCode`, so what is left to police is the literals that
    // remain: identifiers like `config.toml` or an env var sample, which read the same in
    // every language. A CJK character in one means prose slipped back in without a key.
    const untranslated: string[] = [];
    for (const adapter of adapters) {
      const note = adapter.envNote;
      if (note && hasCjk(note) && !adapter.envNoteCode) {
        untranslated.push(`${adapter.id}: envNote`);
      }
      for (const target of adapter.targets()) {
        if (hasCjk(target.label) && !target.labelCode) {
          untranslated.push(`${adapter.id}: target ${target.key}`);
        }
      }
      for (const field of adapter.fields) {
        if (field.placeholder && hasCjk(field.placeholder)) {
          untranslated.push(`${adapter.id}.${field.key}: placeholder`);
        }
      }
    }
    expect(untranslated).toEqual([]);
  });

  test('interpolated keys receive every value they name', () => {
    // A `{{role}}` left unsubstituted renders literally in the form, which looks like a bug
    // to the user and reads as one in a screenshot.
    const unresolved: string[] = [];
    for (const adapter of adapters) {
      for (const field of adapter.fields) {
        const keys = [field.labelCode, field.helpCode, field.placeholderCode];
        for (const key of keys.filter((value): value is string => value !== undefined)) {
          for (const language of LANGUAGES) {
            const template = lookup(CATALOGS[language], key);
            if (typeof template !== 'string') {
              continue;
            }
            for (const name of [...template.matchAll(/{{\s*([\w.]+)\s*}}/g)].map((m) => m[1])) {
              if (field.params?.[name as string] === undefined) {
                unresolved.push(`${adapter.id}.${field.key}: ${key} wants ${name}`);
              }
            }
          }
        }
      }
    }
    expect(unresolved).toEqual([]);
  });
});

/** Every catalog key one adapter hands to the UI. */
function catalogKeys(adapter: HarnessAdapter): string[] {
  return [
    adapter.envNoteCode,
    ...adapter.targets().map((target) => target.labelCode),
    ...adapter.fields.flatMap((field) => [
      field.labelCode,
      field.helpCode,
      field.placeholderCode,
      ...(field.options ?? []).map((option) => option.labelCode),
    ]),
  ].filter((key): key is string => key !== undefined);
}

function lookup(catalog: Record<string, unknown>, key: string): unknown {
  return key.split('.').reduce<unknown>((current, part) => {
    if (typeof current !== 'object' || current === null || Array.isArray(current)) {
      return undefined;
    }
    return (current as Record<string, unknown>)[part];
  }, catalog);
}

function hasCjk(value: string): boolean {
  return /[　-〿㐀-䶿一-鿿＀-￯]/.test(value);
}
