import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { DoctorCheck, DoctorResponse } from '@seaveyon/harness-switch-shared';
import { DOCTOR_CODES } from '@seaveyon/harness-switch-shared';
import { createApp } from '../src/app';
import { parseArgs } from '../src/cli/args';
import { CliClient, connect, readWebPassword, serviceIsRunning } from '../src/cli/client';
import { runCli } from '../src/cli/commands';
import type { InstantiationService } from '../src/di';
import { IActivationService } from '../src/services/activation';
import { IAuthService } from '../src/services/auth';
import { IProfileService } from '../src/services/profiles';
import { createSandbox, createTestServices, loopbackOnly, POSIX, type Sandbox } from './support';

let sandbox: Sandbox;
let services: InstantiationService;
let server: ReturnType<typeof Bun.serve>;
let baseUrl = '';
/** Every request the CLI made of the service, with the body of each POST as it was sent. */
let requests: { method: string; path: string; body: string }[];
/** Stands in for a service older than this CLI, which has no shell route to answer with. */
let withoutShellRoute = false;

beforeEach(() => {
  sandbox = createSandbox('hsw-cli-shell', {
    env: (home) => ({
      CODEX_HOME: home('.codex'),
      HSW_UPDATE_CHECK: '0',
      // The assertions below read zh-CN prose; a runner whose LANG is en_US must not flip them.
      HSW_LANG: 'zh-CN',
      PORT: undefined,
      // A fake bin directory is the only PATH entry. `--strict` fails on the install check
      // of a missing executable, so a `which` hit has to mean the test put it there rather
      // than the developer's machine happening to have the CLI installed.
      PATH: home('bin'),
      // Whatever the machine running the suite exports must not become a finding.
      ANTHROPIC_BASE_URL: undefined,
      ANTHROPIC_AUTH_TOKEN: undefined,
      ANTHROPIC_API_KEY: undefined,
      ANTHROPIC_MODEL: undefined,
      OPENAI_API_KEY: undefined,
      MY_KEY: undefined,
    }),
  });
  // What each platform calls executable: the mode bit on POSIX, a PATHEXT suffix on Windows.
  mkdirSync(sandbox.home('bin'), { recursive: true });
  if (POSIX) {
    writeFileSync(sandbox.home('bin', 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  } else {
    writeFileSync(sandbox.home('bin', 'claude.cmd'), '@exit /b 0\r\n');
  }
  services = createTestServices();
  // The CLI logs in with the same password file the daemon would have written.
  services.get(IAuthService).ensurePassword();

  const app = createApp(services);
  requests = [];
  withoutShellRoute = false;
  server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const path = new URL(request.url).pathname;
      const body = request.method === 'POST' ? await request.clone().text() : '';
      requests.push({ method: request.method, path, body });
      if (withoutShellRoute && path === '/api/doctor/shell') {
        return Response.json({ code: 'http.notFound', msg: 'no such route' }, { status: 404 });
      }
      return app.fetch(request);
    },
  });
  baseUrl = `http://127.0.0.1:${server.port}`;
  sandbox.setEnv('HSW_URL', baseUrl);

  // The doctor update check must never hit the real network, but the CLI itself talks to
  // the local test server over fetch, so only non-loopback requests are refused.
  sandbox.stubFetch(loopbackOnly());
});

afterEach(() => {
  server.stop();
  sandbox.dispose();
});

async function run(command: string, argv: string[]): Promise<{ code: number; logs: string[] }> {
  const logs: string[] = [];
  const original = console.log;
  console.log = (message?: unknown) => logs.push(String(message));
  try {
    const { flags, positional } = parseArgs(argv);
    const code = await runCli(command, positional, flags);
    return { code, logs };
  } finally {
    console.log = original;
  }
}

async function doctorJson(argv: string[] = []): Promise<{ code: number; report: DoctorResponse }> {
  const { code, logs } = await run('doctor', ['--json', ...argv]);
  return { code, report: JSON.parse(logs.join('\n')) as DoctorResponse };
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

function shellCheck(report: DoctorResponse, name: string): DoctorCheck | undefined {
  return report.items
    .flatMap((item) => item.checks)
    .find((check) => check.id.endsWith(`.shellEnv.${name}`));
}

function allShellChecks(report: DoctorResponse): DoctorCheck[] {
  return report.items.flatMap((item) =>
    item.checks.filter((check) => check.id.includes('.shellEnv.')),
  );
}

/** The `shell` object of every POST to the shell route, decoded. */
function sentShells(): Record<string, string>[] {
  return requests
    .filter((request) => request.path === '/api/doctor/shell' && request.method === 'POST')
    .map((request) => (JSON.parse(request.body) as { shell: Record<string, string> }).shell);
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

describe('cli doctor: shell environment', () => {
  test('reports the variables of the active profile as this shell has them', async () => {
    activateClaude();
    sandbox.setEnv('ANTHROPIC_BASE_URL', 'https://stale.example.com/v1');
    sandbox.setEnv('ANTHROPIC_AUTH_TOKEN', 'sk-test');

    const { code, report } = await doctorJson(['--harness', 'claude']);
    expect(code).toBe(0);
    expect(shellCheck(report, 'ANTHROPIC_BASE_URL')).toMatchObject({
      status: 'warn',
      code: DOCTOR_CODES.shellEnvDiffers,
      data: { name: 'ANTHROPIC_BASE_URL', profile: 'main' },
    });
    expect(shellCheck(report, 'ANTHROPIC_AUTH_TOKEN')).toMatchObject({
      status: 'ok',
      code: DOCTOR_CODES.shellEnvMatches,
    });
  });

  test('sends the service digests, and prints no value either', async () => {
    activateClaude();
    sandbox.setEnv('ANTHROPIC_BASE_URL', 'https://stale.example.com/v1');
    sandbox.setEnv('ANTHROPIC_AUTH_TOKEN', 'sk-test');

    const { logs } = await run('doctor', ['--harness', 'claude', '--json']);
    const sent = sentShells()[0] ?? {};
    expect(sent.ANTHROPIC_BASE_URL).toBe(digest('https://stale.example.com/v1'));
    expect(sent.ANTHROPIC_AUTH_TOKEN).toBe(digest('sk-test'));
    for (const value of Object.values(sent)) {
      expect(value).toMatch(/^[0-9a-f]{64}$/);
    }

    // Not the key and not either address, on the wire or on paper. The digest that stands
    // for a value is on the wire by design — never in the report, which is pasted into
    // issues and chat logs more often than any other command's output.
    const sentText = JSON.stringify(sent);
    const printed = logs.join('\n');
    for (const value of ['sk-test', 'stale.example.com', 'api.example.com']) {
      expect(sentText).not.toContain(value);
      expect(printed).not.toContain(value);
    }
    expect(printed).not.toContain(digest('sk-test'));
    expect(printed).not.toContain(digest('https://stale.example.com/v1'));
  });

  test('reports a variable the active profile does not manage', async () => {
    activateClaude();
    // The profile authenticates with ANTHROPIC_AUTH_TOKEN, so a key under the other name
    // is compared with nothing — but it is still what Claude Code would read.
    sandbox.setEnv('ANTHROPIC_API_KEY', 'sk-elsewhere');
    const { report } = await doctorJson(['--harness', 'claude']);
    expect(shellCheck(report, 'ANTHROPIC_API_KEY')).toMatchObject({
      status: 'warn',
      code: DOCTOR_CODES.shellEnvUnmanaged,
    });
  });

  test('a Codex env_key profile is told when its variable is not exported', async () => {
    activateCodexEnvKey();
    const { report } = await doctorJson(['--harness', 'codex']);
    expect(shellCheck(report, 'MY_KEY')).toMatchObject({
      status: 'warn',
      code: DOCTOR_CODES.shellEnvMissing,
      data: { name: 'MY_KEY', profile: 'via-env' },
    });

    // Sent even when empty: an unset variable is itself the finding.
    expect(sentShells()).toEqual([{}]);
  });

  test('the same profile is clean once the shell exports the variable', async () => {
    activateCodexEnvKey();
    sandbox.setEnv('MY_KEY', 'sk-or');
    const { report } = await doctorJson(['--harness', 'codex']);
    expect(shellCheck(report, 'MY_KEY')).toMatchObject({
      status: 'ok',
      code: DOCTOR_CODES.shellEnvMatches,
    });
    expect(shellCheck(report, 'OPENAI_API_KEY')).toBeUndefined();
  });

  test('the findings are printed in the terminal language, with the rest of the report', async () => {
    activateClaude();
    sandbox.setEnv('ANTHROPIC_BASE_URL', 'https://stale.example.com/v1');
    const { code, logs } = await run('doctor', ['--harness', 'claude']);
    expect(code).toBe(0);
    const text = logs.join('\n');
    expect(text).toContain(
      '[warn] 当前 shell 导出的 ANTHROPIC_BASE_URL 与生效配置 main 写入的值不同',
    );
    expect(text).not.toContain('stale.example.com');
  });

  test('a shell finding is a warning, so it never trips --strict', async () => {
    activateClaude();
    sandbox.setEnv('ANTHROPIC_BASE_URL', 'https://stale.example.com/v1');
    const { code, report } = await doctorJson(['--harness', 'claude', '--strict']);
    expect(code).toBe(0);
    expect(shellCheck(report, 'ANTHROPIC_BASE_URL')?.status).toBe('warn');
  });

  test('a harness with nothing active is not reported on', async () => {
    const { report } = await doctorJson();
    expect(allShellChecks(report)).toEqual([]);
    expect(sentShells()).toEqual([]);
  });

  test('an older service without the route still gets the rest of the report', async () => {
    activateClaude();
    sandbox.setEnv('ANTHROPIC_BASE_URL', 'https://stale.example.com/v1');
    withoutShellRoute = true;
    const { code, report } = await doctorJson(['--harness', 'claude']);
    expect(code).toBe(0);
    expect(allShellChecks(report)).toEqual([]);
    // The checks that were always there are untouched by the addition.
    expect(report.items[0]?.checks.some((check) => check.id === 'claude.install')).toBe(true);
  });
});

/** A `startDaemon` seam that records how it was asked and answers with `result`. */
function recorder(result = 0) {
  const starts: { quiet: boolean }[] = [];
  const startDaemon = async (options: { quiet: boolean }) => {
    starts.push(options);
    return result;
  };
  return { starts, startDaemon };
}

describe('cli --start-daemon', () => {
  test('is accepted by every command', async () => {
    const { code } = await run('list', ['--start-daemon', '--json']);
    expect(code).toBe(0);
  });

  test('starts the service when asked to and nothing is answering', async () => {
    const { starts, startDaemon } = recorder();
    const client = await connect({
      autostart: true,
      startable: true,
      baseUrl,
      isRunning: async () => false,
      startDaemon,
    });
    expect(starts).toEqual([{ quiet: false }]);
    expect(client).toBeInstanceOf(CliClient);
  });

  test('does not start what is already answering', async () => {
    const { starts, startDaemon } = recorder();
    await connect({
      autostart: true,
      startable: true,
      baseUrl,
      isRunning: async () => true,
      startDaemon,
    });
    expect(starts).toEqual([]);
  });

  test('never starts without being asked', async () => {
    const { starts, startDaemon } = recorder();
    await connect({ startable: true, baseUrl, isRunning: async () => false, startDaemon });
    expect(starts).toEqual([]);
  });

  test('keeps the startup lines off stdout for a command that prints JSON', async () => {
    const { starts, startDaemon } = recorder();
    await connect({
      autostart: true,
      quiet: true,
      startable: true,
      baseUrl,
      isRunning: async () => false,
      startDaemon,
    });
    expect(starts).toEqual([{ quiet: true }]);
  });

  test('refuses to start an endpoint it did not choose', async () => {
    const { starts, startDaemon } = recorder();
    // `HSW_URL` is set in this suite: that is typically a tunnel to another machine.
    await connect({ autostart: true, baseUrl, isRunning: async () => false, startDaemon });
    expect(starts).toEqual([]);

    // Without it the CLI is addressing its own default, which is this machine's to start.
    sandbox.setEnv('HSW_URL', undefined);
    await connect({ autostart: true, baseUrl, isRunning: async () => false, startDaemon });
    expect(starts).toEqual([{ quiet: false }]);
  });

  test('a start that fails is reported before any login is attempted', async () => {
    const { startDaemon } = recorder(1);
    await expect(
      connect({
        autostart: true,
        startable: true,
        baseUrl,
        isRunning: async () => false,
        startDaemon,
      }),
    ).rejects.toThrow('本地服务未能启动');
  });

  test('serviceIsRunning answers for this service and for a closed port', async () => {
    expect(await serviceIsRunning(baseUrl)).toBe(true);
    expect(await serviceIsRunning('http://127.0.0.1:1')).toBe(false);
  });

  test('an unreachable service is only offered the flag where it can apply', async () => {
    const closed = new CliClient('http://127.0.0.1:1', 'unused');
    // `HSW_URL` is set in this suite: telling this user to add the flag they may already
    // have passed would read as the flag being broken.
    await expect(closed.login()).rejects.toThrow('--start-daemon 不生效');

    // This machine's own default: starting it is exactly what the flag is for.
    sandbox.setEnv('HSW_URL', undefined);
    await expect(closed.login()).rejects.toThrow('或加上 --start-daemon');
  });

  test('a missing password file is only offered the flag where it can apply', () => {
    sandbox.setEnv('HSW_DATA_DIR', sandbox.home('nowhere'));
    expect(() => readWebPassword()).toThrow('未找到');
    expect(() => readWebPassword()).not.toThrow('--start-daemon');

    sandbox.setEnv('HSW_URL', undefined);
    expect(() => readWebPassword()).toThrow('或加上 --start-daemon');
  });
});
