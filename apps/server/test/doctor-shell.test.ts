import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import type { DoctorCheck, DoctorReport, ShellNamesReport } from '@seaveyon/harness-switch-shared';
import { DOCTOR_CODES, ERROR_CODES } from '@seaveyon/harness-switch-shared';
import type { InstantiationService } from '../src/di';
import { IActivationService } from '../src/services/activation';
import { IDoctorService } from '../src/services/doctor';
import { IProfileService } from '../src/services/profiles';
import { createSandbox, createTestApp, createTestServices, OFFLINE, type Sandbox } from './support';

let sandbox: Sandbox;
let services: InstantiationService;

beforeEach(() => {
  sandbox = createSandbox('hsw-doctor-shell', {
    env: (home) => ({
      CODEX_HOME: home('.codex'),
      HSW_UPDATE_CHECK: '0',
      PATH: home('bin'),
    }),
  });
  mkdirSync(sandbox.home('bin'), { recursive: true });
  sandbox.stubFetch(OFFLINE);
  services = createTestServices();
});

afterEach(() => {
  sandbox.dispose();
});

function doctor() {
  return services.get(IDoctorService);
}

/** What the CLI sends in place of a value. */
function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function namesOf(items: ShellNamesReport[], harness: string): string[] {
  return items.find((item) => item.harness === harness)?.names ?? [];
}

function checksOf(items: DoctorCheck[], harness: string, name: string): DoctorCheck {
  const check = items.find((item) => item.id === `${harness}.shellEnv.${name}`);
  expect(check).toBeDefined();
  return check!;
}

function activateClaude() {
  services.get(IProfileService).upsert(
    'claude',
    {
      name: 'main',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      model: 'claude-sonnet-4-5',
    },
    true,
  );
  services.get(IActivationService).activate('claude', 'main');
}

function activateCodexEnvKey() {
  services.get(IProfileService).upsert(
    'codex',
    {
      name: 'via-env',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-or',
      extras: { authMode: 'env_key', envKeyName: 'MY_KEY' },
    },
    true,
  );
  services.get(IActivationService).activate('codex', 'via-env');
}

function activateCodexFromFile() {
  services
    .get(IProfileService)
    .upsert(
      'codex',
      { name: 'inline', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-inline' },
      true,
    );
  services.get(IActivationService).activate('codex', 'inline');
}

describe('doctor: shell environment', () => {
  test('asks about the adapter names plus whatever the active profile writes', () => {
    activateClaude();
    const names = namesOf(doctor().shellNames(), 'claude');
    expect(names).toContain('ANTHROPIC_BASE_URL');
    expect(names).toContain('ANTHROPIC_AUTH_TOKEN');
    // An environment variable Claude Code reads but this profile leaves alone still
    // matters: one exported in the shell would apply where the profile wrote nothing.
    expect(names).toContain('ANTHROPIC_API_KEY');
  });

  test('a harness with nothing active is asked about nothing', () => {
    const items = doctor().shellNames();
    expect(items.map((item) => item.harness)).toEqual([
      'claude',
      'claude-desktop',
      'codex',
      'kimi',
      'pi',
      'dsh',
    ]);
    // No active configuration, so nothing for a shell to disagree with: the CLI has no
    // reason to read its own environment for these.
    for (const item of items) {
      expect(item.names).toEqual([]);
    }
  });

  test('an official route is asked only for the names its tool reads', () => {
    activateCodexEnvKey();
    expect(namesOf(doctor().shellNames(), 'codex')).toEqual(['OPENAI_API_KEY', 'MY_KEY']);

    services.get(IActivationService).activateOfficial('codex');
    expect(namesOf(doctor().shellNames('codex'), 'codex')).toEqual(['OPENAI_API_KEY']);
  });

  test('a Codex env_key profile adds the variable it names', () => {
    activateCodexEnvKey();
    expect(namesOf(doctor().shellNames(), 'codex')).toEqual(['OPENAI_API_KEY', 'MY_KEY']);
  });

  test('nothing active draws no finding, whatever the shell exports', () => {
    // What a shell exports for a tool that was never switched is its owner's own setup.
    const shell = { ANTHROPIC_BASE_URL: digest('https://stale.example.com/v1') };
    expect(doctor().shellEnvironment(shell, 'claude')).toEqual([]);
  });

  test('the official route reports every exported variable the tool reads', () => {
    // The case this check exists for: back on the built-in login, in a terminal that
    // still sends that login's traffic to the relay that was switched away from.
    services.get(IActivationService).activateOfficial('claude');
    const checks = doctor().shellEnvironment(
      { ANTHROPIC_BASE_URL: digest('https://stale.example.com/v1') },
      'claude',
    );
    const check = checksOf(checks[0]?.checks ?? [], 'claude', 'ANTHROPIC_BASE_URL');
    expect(check).toMatchObject({
      status: 'warn',
      code: DOCTOR_CODES.shellEnvUnmanaged,
      data: { name: 'ANTHROPIC_BASE_URL' },
    });
    expect(JSON.stringify(checks)).not.toContain(digest('https://stale.example.com/v1'));

    // A shell that exports none of them is clean.
    expect(doctor().shellEnvironment({}, 'claude')).toEqual([]);
  });

  test('a digest equal to what the profile wrote is ok', () => {
    activateClaude();
    const checks = doctor().shellEnvironment(
      {
        ANTHROPIC_BASE_URL: digest('https://api.example.com/v1'),
        ANTHROPIC_AUTH_TOKEN: digest('sk-test'),
      },
      'claude',
    );
    expect(checks).toEqual([
      {
        harness: 'claude',
        checks: [
          expect.objectContaining({
            id: 'claude.shellEnv.ANTHROPIC_BASE_URL',
            status: 'ok',
            code: DOCTOR_CODES.shellEnvMatches,
            data: { name: 'ANTHROPIC_BASE_URL', profile: 'main' },
          }),
          expect.objectContaining({
            id: 'claude.shellEnv.ANTHROPIC_AUTH_TOKEN',
            status: 'ok',
            code: DOCTOR_CODES.shellEnvMatches,
            data: { name: 'ANTHROPIC_AUTH_TOKEN', profile: 'main' },
          }),
        ],
      },
    ]);
  });

  test('another digest is a warning, and carries neither value', () => {
    activateClaude();
    const checks = doctor().shellEnvironment(
      { ANTHROPIC_BASE_URL: digest('https://stale.example.com/v1') },
      'claude',
    );
    const check = checksOf(checks[0]?.checks ?? [], 'claude', 'ANTHROPIC_BASE_URL');
    expect(check.status).toBe('warn');
    expect(check.code).toBe(DOCTOR_CODES.shellEnvDiffers);
    expect(check.data).toEqual({ name: 'ANTHROPIC_BASE_URL', profile: 'main' });

    // Not the written value, not the stale one, and not the digest that stands for either.
    const serialized = JSON.stringify(checks);
    for (const secret of [
      'api.example.com',
      'stale.example.com',
      digest('https://api.example.com/v1'),
      digest('https://stale.example.com/v1'),
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  test('a credential variable is reported the same way, without the key', () => {
    activateClaude();
    const checks = doctor().shellEnvironment({ ANTHROPIC_AUTH_TOKEN: digest('sk-old') }, 'claude');
    const check = checksOf(checks[0]?.checks ?? [], 'claude', 'ANTHROPIC_AUTH_TOKEN');
    expect(check.status).toBe('warn');
    expect(check.code).toBe(DOCTOR_CODES.shellEnvDiffers);
    expect(JSON.stringify(checks)).not.toContain('sk-test');
    expect(JSON.stringify(checks)).not.toContain('sk-old');
    expect(JSON.stringify(checks)).not.toContain(digest('sk-test'));
  });

  test('a variable the active configuration does not manage is a warning', () => {
    activateClaude();
    // The profile authenticates with ANTHROPIC_AUTH_TOKEN; a key exported under the
    // other name is not compared with anything, because nothing wrote that name.
    const checks = doctor().shellEnvironment(
      { ANTHROPIC_API_KEY: digest('sk-elsewhere') },
      'claude',
    );
    const check = checksOf(checks[0]?.checks ?? [], 'claude', 'ANTHROPIC_API_KEY');
    expect(check.status).toBe('warn');
    expect(check.code).toBe(DOCTOR_CODES.shellEnvUnmanaged);
    expect(check.data).toEqual({ name: 'ANTHROPIC_API_KEY' });
  });

  test('a Codex env_key profile without its variable in the shell is a warning', () => {
    activateCodexEnvKey();
    const missing = checksOf(
      doctor().shellEnvironment({}, 'codex')[0]?.checks ?? [],
      'codex',
      'MY_KEY',
    );
    expect(missing).toMatchObject({
      status: 'warn',
      code: DOCTOR_CODES.shellEnvMissing,
      data: { name: 'MY_KEY', profile: 'via-env' },
    });

    // Present and equal: nothing left to report for it.
    const present = doctor().shellEnvironment({ MY_KEY: digest('sk-or') }, 'codex');
    expect(present[0]?.checks).toEqual([
      expect.objectContaining({ status: 'ok', code: DOCTOR_CODES.shellEnvMatches }),
    ]);
  });

  test('the default name is still asked about when the profile renamed the variable', () => {
    activateCodexEnvKey();
    const checks = doctor().shellEnvironment({ OPENAI_API_KEY: digest('sk-openai') }, 'codex');
    const check = checksOf(checks[0]?.checks ?? [], 'codex', 'OPENAI_API_KEY');
    expect(check.status).toBe('warn');
    expect(check.code).toBe(DOCTOR_CODES.shellEnvUnmanaged);
  });

  test('a profile that keeps its credential in a file needs nothing from the shell', () => {
    activateCodexFromFile();
    expect(doctor().shellEnvironment({}, 'codex')).toEqual([]);
    // But a variable that is exported still applies on top of the file.
    const checks = doctor().shellEnvironment({ OPENAI_API_KEY: digest('sk-shell') }, 'codex');
    expect(checksOf(checks[0]?.checks ?? [], 'codex', 'OPENAI_API_KEY')).toMatchObject({
      status: 'warn',
      code: DOCTOR_CODES.shellEnvUnmanaged,
    });
  });

  test('a variable nothing requires is no finding when the shell leaves it unset', () => {
    activateClaude();
    // env.sh is sourced by the tool's own launch; a shell that has not sourced it is
    // the ordinary case, not something to warn about five times per report.
    expect(doctor().shellEnvironment({}, 'claude')).toEqual([]);
  });

  test('every finding is a warning at most, so --strict is never tripped by a shell', () => {
    activateClaude();
    activateCodexEnvKey();
    const checks = doctor().shellEnvironment({
      ANTHROPIC_BASE_URL: digest('https://stale.example.com/v1'),
      ANTHROPIC_API_KEY: digest('sk-elsewhere'),
      OPENAI_API_KEY: digest('sk-openai'),
    });
    expect(checks.map((item) => item.harness)).toEqual(['claude', 'codex']);
    for (const item of checks) {
      for (const check of item.checks) {
        expect(check.status).toBeOneOf(['ok', 'warn']);
      }
    }
  });

  test('only harnesses with a finding come back', () => {
    activateClaude();
    // Codex has nothing active and exports nothing: an empty report says nothing.
    expect(doctor().shellEnvironment({ ANTHROPIC_API_KEY: digest('sk-elsewhere') })).toEqual([
      { harness: 'claude', checks: [expect.any(Object)] },
    ]);
    expect(
      doctor().shellEnvironment({ ANTHROPIC_API_KEY: digest('sk-elsewhere') }, 'codex'),
    ).toEqual([]);
  });

  test('an unknown harness is rejected', () => {
    expect(() => doctor().shellNames('gemini' as never)).toThrow(
      expect.objectContaining({ code: ERROR_CODES.harnessNotFound }),
    );
    expect(() => doctor().shellEnvironment({}, 'gemini' as never)).toThrow(
      expect.objectContaining({ code: ERROR_CODES.harnessNotFound }),
    );
  });
});

describe('doctor shell routes', () => {
  test('both halves require a session', async () => {
    const { app } = await createTestApp();
    expect((await app.request('/api/doctor/shell')).status).toBe(401);
    expect(
      (
        await app.request('/api/doctor/shell', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ shell: {} }),
        })
      ).status,
    ).toBe(401);
  });

  test('a value where a digest belongs is refused before the service sees it', async () => {
    const context = await createTestApp();
    const refused = await context.post('/api/doctor/shell', {
      shell: { ANTHROPIC_AUTH_TOKEN: 'sk-raw-value' },
    });
    expect(refused.status).toBe(400);
    const payload = (await refused.json()) as { code: string; msg: string };
    expect(payload.code).toBe(ERROR_CODES.invalidRequest);
    expect(payload.msg.length).toBeGreaterThan(0);
    // A name that is not an environment variable name is refused for the same reason.
    const badName = await context.post('/api/doctor/shell', {
      shell: { 'not a name': digest('x') },
    });
    expect(badName.status).toBe(400);
  });

  test('answers in the language of the request', async () => {
    activateClaude();
    const context = await createTestApp();
    const response = await context.request('/api/doctor/shell', {
      method: 'POST',
      headers: { 'Accept-Language': 'en-US' },
      body: JSON.stringify({
        shell: { ANTHROPIC_BASE_URL: digest('https://stale.example.com/v1') },
      }),
    });
    const check = ((await response.json()) as { items: DoctorReport[] }).items[0]?.checks[0];
    expect(check?.msg).toBe(
      'ANTHROPIC_BASE_URL is exported in this shell with another value than the active profile main wrote; a variable exported here can keep the switch from taking effect. Unset it, or start the tool from a shell without it',
    );
  });

  test('the names answer follows the harness filter', async () => {
    activateClaude();
    const context = await createTestApp();
    const names = await context.json<{ items: ShellNamesReport[] }>(
      '/api/doctor/shell?harness=claude',
    );
    expect(names.items.map((item) => item.harness)).toEqual(['claude']);
    expect(names.items[0]?.names).toContain('ANTHROPIC_AUTH_TOKEN');

    const unknown = await context.get('/api/doctor/shell?harness=gemini');
    expect(unknown.status).toBe(404);
    expect(((await unknown.json()) as { code: string }).code).toBe(ERROR_CODES.harnessNotFound);
  });
});
