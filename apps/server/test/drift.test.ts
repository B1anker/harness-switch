import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DriftSummary } from '@seaveyon/harness-switch-shared';
import { ERROR_CODES } from '@seaveyon/harness-switch-shared';
import type { InstantiationService } from '../src/di';
import { IActivationService } from '../src/services/activation';
import { IDriftService, semanticEqual } from '../src/services/drift';
import { IProfileService } from '../src/services/profiles';
import { createSandbox, createTestServices, expectHttpError, POSIX, type Sandbox } from './support';

let sandbox: Sandbox;
let services: InstantiationService;

beforeEach(() => {
  sandbox = createSandbox('hsw-drift', { env: (home) => ({ CODEX_HOME: home('.codex') }) });
  services = createTestServices();
});

afterEach(() => {
  sandbox.dispose();
});

function drift() {
  return services.get(IDriftService);
}

function profiles() {
  return services.get(IProfileService);
}

function activation() {
  return services.get(IActivationService);
}

function claudeSettings(): string {
  return sandbox.home('.claude', 'settings.json');
}

function activateClaude(name = 'main') {
  profiles().upsert(
    'claude',
    {
      name,
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      model: 'claude-sonnet-4-5',
    },
    true,
  );
  activation().activate('claude', name);
}

function fileOf(report: DriftSummary, key: string) {
  const file = report.files.find((candidate) => candidate.key === key);
  if (!file) {
    throw new Error(`target ${key} missing from drift report`);
  }
  return file;
}

describe('drift inspect', () => {
  test('reports unknown for a harness with no active profile', () => {
    const report = drift().inspect('claude');
    expect(report.status).toBe('unknown');
    expect(report.active).toBe(false);
    expect(report.files).toEqual([]);
  });

  test('an untouched active profile is in-sync', () => {
    activateClaude();
    const report = drift().inspect('claude');
    expect(report.status).toBe('in-sync');
    expect(report.files.every((file) => file.status === 'in-sync')).toBe(true);
  });

  test('a Codex switch that keeps the notes in config.toml still reads as in-sync', () => {
    // The switch edits the file in place instead of regenerating it, so the live text
    // no longer equals the rendered text byte for byte. Drift compares meanings, which
    // is what lets the user's layout be kept without looking like a hand edit.
    mkdirSync(sandbox.home('.codex'), { recursive: true });
    const config = sandbox.home('.codex', 'config.toml');
    writeFileSync(
      config,
      [
        '# Codex config',
        'model = "gpt-5"   # inline note',
        '',
        '[mcp_servers.fs]  # filesystem access',
        'command = "npx"',
        '',
        '[model_providers.old]',
        'name = "Old"   # old relay',
        'base_url = "https://old.example.com/v1"',
        '',
      ].join('\n'),
    );
    profiles().upsert(
      'codex',
      {
        name: 'relay',
        baseUrl: 'https://relay.example.com/v1',
        apiKey: 'sk-relay',
        model: 'gpt-5-codex',
      },
      true,
    );

    activation().activate('codex', 'relay');

    const written = readFileSync(config, 'utf8');
    expect(written).toContain('# Codex config');
    expect(written).toContain('[mcp_servers.fs]  # filesystem access');
    expect(written).toContain('name = "Old"   # old relay');
    expect(written).toContain('model_provider = "relay"');
    expect(written).toContain('model = "gpt-5-codex"   # inline note');
    expect(drift().inspect('codex').status).toBe('in-sync');
  });

  test('does not report an absent unmanaged Codex login cache as drift', () => {
    activation().activateOfficial('codex');

    const report = drift().inspect('codex');
    expect(report.status).toBe('in-sync');
    expect(report.files.some((file) => file.key === 'auth')).toBe(false);
  });

  test('a hand edit shows as drifted with expected and live content', () => {
    activateClaude();
    const settings = JSON.parse(readFileSync(claudeSettings(), 'utf8'));
    settings.env.ANTHROPIC_BASE_URL = 'https://edited-by-hand.example.com/v1';
    writeFileSync(claudeSettings(), JSON.stringify(settings));

    const report = drift().inspect('claude');
    expect(report.status).toBe('drifted');
    const file = fileOf(report, 'settings');
    expect(file.status).toBe('drifted');
    expect(file.currentContent).toContain('edited-by-hand.example.com');
    expect(file.expectedContent).toContain('api.example.com');
  });

  test('a deleted live file shows as missing', () => {
    activateClaude();
    rmSync(claudeSettings());
    const report = drift().inspect('claude');
    expect(fileOf(report, 'settings').status).toBe('missing');
    expect(report.status).toBe('missing');
  });

  test('an unparsable live file shows as invalid', () => {
    activateClaude();
    writeFileSync(claudeSettings(), '{ not json');
    const report = drift().inspect('claude');
    expect(fileOf(report, 'settings').status).toBe('invalid');
    expect(report.status).toBe('invalid');
  });

  test.skipIf(!POSIX)('an unreadable live file shows as invalid rather than throwing', () => {
    activateClaude();
    chmodSync(claudeSettings(), 0o000);
    const report = drift().inspect('claude');
    // Not `missing`: that would invite a reapply overwriting a config we never read.
    expect(fileOf(report, 'settings').status).toBe('invalid');
    expect(report.status).toBe('invalid');
  });

  test.skipIf(!POSIX)('an unreadable live file under official login shows as invalid', () => {
    activateClaude();
    activation().activateOfficial('claude');
    chmodSync(claudeSettings(), 0o000);
    const report = drift().inspect('claude');
    expect(fileOf(report, 'settings').status).toBe('invalid');
    expect(report.status).toBe('invalid');
  });

  test('semantic equivalence ignores key order and int/float differences', () => {
    expect(semanticEqual('json', '{"a":1,"b":2}', '{\n  "b": 2,\n  "a": 1\n}')).toBe(true);
    expect(semanticEqual('json', '{"a":[1,2]}', '{"a":[2,1]}')).toBe(false);
    expect(semanticEqual('toml', 'a = 1', 'a = 1.0')).toBe(true);
    expect(semanticEqual('yaml', 'a: 1\nb:\n  - x\n', 'b:\n  - x\na: 1\n')).toBe(true);
    expect(semanticEqual('text', 'line1\n', 'line2\n')).toBe(false);
    expect(semanticEqual('json', '', '  ')).toBe(true);
    expect(semanticEqual('json', '{"a":1}', '{"a":2}')).toBe(false);
    expect(semanticEqual('yaml', 'a: 1', 'a: "1"')).toBe(false);
  });

  test('an official-login harness only checks live parseability', () => {
    profiles().upsert(
      'claude',
      { name: 'main', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test' },
      true,
    );
    activation().activate('claude', 'main');
    activation().activateOfficial('claude');
    const report = drift().inspect('claude');
    expect(report.active).toBe(true);
    expect(report.status).toBe('in-sync');

    writeFileSync(claudeSettings(), '{ not json');
    expect(drift().inspect('claude').status).toBe('invalid');
  });
});

describe('drift reapply', () => {
  test('restores the expected content over a hand edit and creates a backup', () => {
    activateClaude();
    writeFileSync(
      claudeSettings(),
      JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://edited.example.com/v1' } }),
    );
    expect(drift().inspect('claude').status).toBe('drifted');

    const result = drift().reapply('claude');
    expect(result.ok).toBe(true);
    expect(result.files.every((file) => file.status === 'in-sync')).toBe(true);
    const settings = JSON.parse(readFileSync(claudeSettings(), 'utf8'));
    expect(settings.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-test');
  });

  test('rejects reapply when nothing is active', () => {
    expectHttpError(() => drift().reapply('claude'), ERROR_CODES.noActiveProfile, 400);
  });

  test('rebuilds a deleted DSH settings.yaml under official login', () => {
    const settingsPath = sandbox.home('.dsh', 'settings.yaml');
    mkdirSync(sandbox.home('.dsh'), { recursive: true });
    writeFileSync(
      settingsPath,
      'llm-deepseek:\n  apiKeyEnv: DEEPSEEK_API_KEY\n  models:\n    - id: deepseek-v4-flash\n',
    );
    writeFileSync(
      sandbox.home('.dsh', '.credentials.yaml'),
      'version: 1\nrefs:\n  DEEPSEEK_API_KEY: sk-native\n',
    );
    activation().activateOfficial('dsh');
    rmSync(settingsPath);
    expect(drift().inspect('dsh').status).toBe('missing');

    const result = drift().reapply('dsh');

    expect(result.ok).toBe(true);
    const settings = readFileSync(settingsPath, 'utf8');
    expect(settings).toContain('llm-deepseek:');
    expect(settings).toContain('provider: deepseek-official');
    expect(settings).toContain('model: deepseek-flash');
    expect(drift().inspect('dsh').status).toBe('in-sync');
  });

  test('keeps a DSH profile patch in sync and retires the document DSH would import over it', () => {
    // What DSH 0.2 hot-reloads; `settings.yaml` only survives as a leftover from before.
    const profileDir = sandbox.home('.dsh', 'profiles', 'desktop');
    mkdirSync(profileDir, { recursive: true });
    writeFileSync(join(profileDir, 'package.json'), '{"name":"dsh-profile-desktop"}\n');
    const patchPath = join(profileDir, 'cordis.patch.yml');
    writeFileSync(
      patchPath,
      ['- id: ui-theme', '  config:', '    preference: dark', ''].join('\n'),
    );
    const legacyPath = sandbox.home('.dsh', 'settings.yaml');
    writeFileSync(legacyPath, 'llm-deepseek:\n  baseURL: https://api.deepseek.com\n');
    profiles().upsert(
      'dsh',
      {
        name: 'relay',
        baseUrl: 'https://relay.example.com/v1',
        apiKey: 'sk-relay',
        model: 'relay-model',
        extras: { api: 'openai-completions' },
      },
      true,
    );

    activation().activate('dsh', 'relay');

    const patch = readFileSync(patchPath, 'utf8');
    expect(patch).toContain('baseURL: https://relay.example.com/v1');
    expect(patch).toContain('provider: relay');
    expect(readFileSync(legacyPath, 'utf8')).toBe('{}\n');
    expect(drift().inspect('dsh')).toMatchObject({ status: 'in-sync' });

    // DSH renames the legacy document once imported; that is not drift either.
    renameSync(legacyPath, `${legacyPath}.imported`);
    const report = drift().inspect('dsh');
    expect(report.status).toBe('in-sync');
    expect(report.files.map((file) => file.key)).toEqual(['settings', 'credentials']);
  });
});

describe('drift adopt', () => {
  test('persists live content back into the profile record', () => {
    activateClaude();
    writeFileSync(
      claudeSettings(),
      JSON.stringify({
        env: {
          ANTHROPIC_BASE_URL: 'https://edited.example.com/v1',
          ANTHROPIC_AUTH_TOKEN: 'sk-test',
        },
      }),
    );

    const result = drift().adopt('claude');
    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual([]);
    // The profile record now carries the edited value while the live file is untouched.
    expect(profiles().decrypt('claude', 'main').baseUrl).toBe('https://edited.example.com/v1');
    expect(drift().inspect('claude').status).toBe('in-sync');
  });

  test('refuses to adopt when the profile has manual overrides', () => {
    profiles().upsert(
      'claude',
      {
        name: 'main',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-test',
        overrides: { settings: '{"env":{}}\n' },
      },
      true,
    );
    activation().activate('claude', 'main');
    expect(() => drift().adopt('claude')).toThrow(/override/);
  });

  test('refuses to adopt unparsable live files', () => {
    activateClaude();
    writeFileSync(claudeSettings(), '{ not json');
    expect(() => drift().adopt('claude')).toThrow(/not valid json/);
  });

  test('refuses to adopt in official mode', () => {
    profiles().upsert(
      'claude',
      { name: 'main', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test' },
      true,
    );
    activation().activate('claude', 'main');
    activation().activateOfficial('claude');
    expectHttpError(() => drift().adopt('claude'), ERROR_CODES.officialProfileCannotAdopt, 400);
  });

  test('adopting a codex config with semantic drift keeps the file parseable', () => {
    mkdirSync(sandbox.home('.codex'), { recursive: true });
    profiles().upsert(
      'codex',
      {
        name: 'main',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-test',
        extras: { authMode: 'bearer_token' },
      },
      true,
    );
    activation().activate('codex', 'main');
    const configPath = sandbox.home('.codex', 'config.toml');
    writeFileSync(
      configPath,
      'model_provider = "main"\n\n[model_providers.main]\nname = "main"\nbase_url = "https://edited.example.com/v1"\nwire_api = "responses"\nexperimental_bearer_token = "sk-edited"\n',
    );

    drift().adopt('codex');
    const decrypted = profiles().decrypt('codex', 'main');
    expect(decrypted.baseUrl).toBe('https://edited.example.com/v1');
    expect(decrypted.apiKey).toBe('sk-edited');
  });
});
