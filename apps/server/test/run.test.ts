import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { RUN_DIRECTORY_TOKEN, type RunPlan } from '@seaveyon/harness-switch-shared';
import { CliError } from '../src/cli/args';
import { executeRunPlan, materializeRunPlan } from '../src/cli/run';
import { IProfileService } from '../src/services/profiles';
import { createSandbox, createTestApp, type Sandbox, type TestApp } from './support';
import { expectResponseError } from './support/http-error';

let sandbox: Sandbox;
let context: TestApp;

beforeEach(async () => {
  sandbox = createSandbox('hsw-run', {
    // No real CLI on PATH: the fake spawn must see the bare command name either way.
    env: (home) => ({
      CODEX_HOME: home('.codex'),
      CODEX_SQLITE_HOME: home('.codex'),
      PATH: home('empty-bin'),
    }),
  });
  context = await createTestApp();
});

afterEach(() => sandbox.dispose());

function createProfile(
  harness: 'claude' | 'codex' | 'kimi' | 'pi',
  name = 'main',
  options: { apiKey?: string; extras?: Record<string, string> } = {},
): void {
  const model = {
    claude: 'claude-opus-4-6',
    codex: 'gpt-5.2',
    kimi: 'kimi-k2-thinking-turbo',
    pi: 'claude-opus-4-6',
  }[harness];
  context.services.get(IProfileService).upsert(
    harness,
    {
      name,
      baseUrl: 'https://api.example.com/v1',
      apiKey: options.apiKey ?? `sk-${name}`,
      model,
      extras: options.extras,
    },
    true,
  );
}

function materialized(plan: RunPlan): RunPlan {
  return materializeRunPlan(plan).plan;
}

/** A platform's shared link: a symlink on POSIX and privileged Windows, a hard link otherwise. */
function expectLinked(destination: string, target: string): void {
  if (process.platform === 'win32' && !lstatSync(destination).isSymbolicLink()) {
    const found = statSync(destination, { bigint: true });
    const native = statSync(target, { bigint: true });
    expect(found.dev).toBe(native.dev);
    expect(found.ino).toBe(native.ino);
    return;
  }
  expect(readlinkSync(destination)).toBe(target);
}

function exitingChild(onSpawn: (options: { env: NodeJS.ProcessEnv }) => void = () => {}) {
  const child = new EventEmitter();
  const spawnFake = (_command: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => {
    onSpawn(options);
    queueMicrotask(() => child.emit('exit', 0, null));
    return child;
  };
  return { child, spawnFake: spawnFake as never };
}

describe('isolated run plans', () => {
  test('one-shot directories are created by the CLI, not the server', async () => {
    createProfile('claude');
    const plan = await context.postJson<RunPlan>('/api/harnesses/claude/profiles/main/run', {});

    expect(plan.directory).toBe(RUN_DIRECTORY_TOKEN);
    const local = materialized(plan);
    expect(local.directory).not.toBe(RUN_DIRECTORY_TOKEN);
    expect(local.directory).toStartWith(sandbox.data('launches'));
    const rendered = JSON.parse(readFileSync(join(local.directory, 'settings.json'), 'utf8')) as {
      env: Record<string, string>;
    };
    expect(rendered.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-main');
    expect(existsSync(sandbox.home('.claude', 'settings.json'))).toBe(false);
  });

  test('a server-supplied one-shot path is never recursively deleted', async () => {
    createProfile('claude');
    const plan = await context.postJson<RunPlan>('/api/harnesses/claude/profiles/main/run', {});
    const outside = sandbox.root('outside');
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'keep.txt'), 'keep');
    plan.directory = outside;

    const { spawnFake } = exitingChild();
    expect(await executeRunPlan(plan, [], spawnFake)).toBe(0);
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('keep');
  });

  test('Claude removes inherited auth variants and preserves global settings byte-for-byte', async () => {
    createProfile('claude', 'bearer', { apiKey: 'sk-bearer' });
    createProfile('claude', 'api-key', {
      apiKey: 'sk-api-key',
      extras: { authVar: 'ANTHROPIC_API_KEY' },
    });
    const globalSettings = sandbox.home('.claude', 'settings.json');
    mkdirSync(dirname(globalSettings), { recursive: true });
    const original = Buffer.from('{"custom":true,"env":{"KEEP":"value"}}\n');
    writeFileSync(globalSettings, original);
    sandbox.setEnv('ANTHROPIC_AUTH_TOKEN', 'sk-inherited-bearer');
    sandbox.setEnv('ANTHROPIC_API_KEY', 'sk-inherited-api');

    for (const [profile, selected, conflicting, credential] of [
      ['bearer', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'sk-bearer'],
      ['api-key', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'sk-api-key'],
    ] as const) {
      const plan = await context.postJson<RunPlan>(
        `/api/harnesses/claude/profiles/${profile}/run`,
        {},
      );
      let childEnv: NodeJS.ProcessEnv | undefined;
      const { spawnFake } = exitingChild((options) => {
        childEnv = options.env;
      });
      expect(await executeRunPlan(plan, [], spawnFake)).toBe(0);
      expect(childEnv?.[selected]).toBe(credential);
      expect(childEnv?.[conflicting]).toBeUndefined();
      expect(readFileSync(globalSettings)).toEqual(original);
    }
  });

  test('Codex first launch shares one SQLite database across profiles and repeated launches', async () => {
    createProfile('codex', 'alpha');
    createProfile('codex', 'beta');
    const nativeDatabase = sandbox.home('.codex', 'state_5.sqlite');
    expect(existsSync(nativeDatabase)).toBe(false);

    const alpha = materialized(
      await context.postJson<RunPlan>('/api/harnesses/codex/profiles/alpha/run', {
        sharedSessions: true,
      }),
    );
    const beta = materialized(
      await context.postJson<RunPlan>('/api/harnesses/codex/profiles/beta/run', {
        sharedSessions: true,
      }),
    );
    expect(alpha.env.CODEX_SQLITE_HOME).toBe(sandbox.home('.codex'));
    expect(beta.env.CODEX_SQLITE_HOME).toBe(sandbox.home('.codex'));
    expectLinked(join(alpha.directory, 'state_5.sqlite'), nativeDatabase);
    expectLinked(join(beta.directory, 'state_5.sqlite'), nativeDatabase);

    const first = new Database(join(alpha.directory, 'state_5.sqlite'));
    first.exec(`PRAGMA journal_mode = ${process.platform === 'win32' ? 'DELETE' : 'WAL'}`);
    first.exec('CREATE TABLE hsw_launch_test (value TEXT)');
    const insertFirst = first.prepare('INSERT INTO hsw_launch_test VALUES (?)');
    insertFirst.run('alpha');
    insertFirst.finalize();
    first.close();

    const second = new Database(join(beta.directory, 'state_5.sqlite'));
    const readSecond = second.prepare('SELECT value FROM hsw_launch_test');
    expect((readSecond.all() as Array<{ value: string }>).map((row) => row.value)).toEqual([
      'alpha',
    ]);
    readSecond.finalize();
    const insertSecond = second.prepare('INSERT INTO hsw_launch_test VALUES (?)');
    insertSecond.run('beta');
    insertSecond.finalize();
    second.close();

    const repeated = materialized(
      await context.postJson<RunPlan>('/api/harnesses/codex/profiles/alpha/run', {
        sharedSessions: true,
      }),
    );
    const reopened = new Database(join(repeated.directory, 'state_5.sqlite'));
    const readRepeated = reopened.prepare('SELECT value FROM hsw_launch_test ORDER BY value');
    const rows = readRepeated.all() as Array<{ value: string }>;
    expect(rows.map((row) => row.value)).toEqual(['alpha', 'beta']);
    readRepeated.finalize();
    if (process.platform !== 'win32') {
      reopened.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      reopened.exec('PRAGMA journal_mode = DELETE');
    }
    reopened.close();
  });

  test('a real directory at a shared link path is never replaced', async () => {
    createProfile('codex');
    const plan = await context.postJson<RunPlan>('/api/harnesses/codex/profiles/main/run', {
      sharedSessions: true,
    });
    const privateSessions = join(plan.directory, 'sessions');
    mkdirSync(privateSessions, { recursive: true });
    writeFileSync(join(privateSessions, 'keep.jsonl'), '{}\n');

    expect(() => materializeRunPlan(plan)).toThrow(CliError);
    expect(readFileSync(join(privateSessions, 'keep.jsonl'), 'utf8')).toBe('{}\n');
  });

  test('child exit code is propagated and one-shot homes are removed', async () => {
    createProfile('claude');
    const plan = await context.postJson<RunPlan>('/api/harnesses/claude/profiles/main/run', {});
    const child = new EventEmitter();
    let received: { command: string; args: string[]; settingsExists: boolean } | undefined;
    const spawnFake = ((command: string, args: string[]) => {
      const settings = args[args.indexOf('--settings') + 1]!;
      received = { command, args, settingsExists: existsSync(settings) };
      queueMicrotask(() => child.emit('exit', 23, null));
      return child;
    }) as never;

    const code = await executeRunPlan(plan, ['--resume', 'session-1'], spawnFake);
    expect(code).toBe(23);
    expect(received?.command).toBe('claude');
    expect(received?.args.at(-2)).toBe('--resume');
    expect(received?.args.at(-1)).toBe('session-1');
    expect(received?.settingsExists).toBe(true);
    const settings = received!.args[received!.args.indexOf('--settings') + 1]!;
    expect(existsSync(dirname(settings))).toBe(false);
  });

  test('non-terminal harnesses are rejected with a stable error code', async () => {
    const response = await context.post('/api/harnesses/claude-desktop/profiles/main/run', {});
    await expectResponseError(response, 'activation.runUnsupported', 400);
  });
});

describe('default run session persistence', () => {
  test('Codex sessions and usage survive temporary config cleanup and can be resumed', async () => {
    createProfile('codex');
    const plan = await context.postJson<RunPlan>('/api/harnesses/codex/profiles/main/run', {});
    const id = '123e4567-e89b-42d3-a456-426614174000';
    let launchHome = '';
    const { spawnFake } = exitingChild((options) => {
      launchHome = options.env.CODEX_HOME!;
      const path = join(launchHome, 'sessions', '2026', '12', '05', `rollout-${id}.jsonl`);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(
        path,
        `${JSON.stringify({ timestamp: '2026-12-05T10:00:00Z', type: 'session_meta', payload: { type: 'session_meta', id, cwd: '/tmp/project' } })}\n${JSON.stringify({ timestamp: '2026-12-05T10:01:00Z', type: 'turn_context', payload: { type: 'turn_context', model: 'gpt-5.2' } })}\n${JSON.stringify({ timestamp: '2026-12-05T10:02:00Z', type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 100, output_tokens: 10 } } } })}\n`,
      );
    });

    expect(await executeRunPlan(plan, [], spawnFake)).toBe(0);
    expect(existsSync(launchHome)).toBe(false);
    expect(existsSync(join(plan.env.CODEX_SQLITE_HOME!, 'sessions'))).toBe(true);
    const nativeSessionPath = sandbox.home(
      '.codex',
      'sessions',
      '2026',
      '12',
      '05',
      `rollout-${id}.jsonl`,
    );
    expect(existsSync(nativeSessionPath)).toBe(true);
    expect(readFileSync(nativeSessionPath, 'utf8')).toContain(id);
  });

  test('Kimi and Pi session files also survive temporary config cleanup', async () => {
    for (const harness of ['kimi', 'pi'] as const) {
      createProfile(harness, harness);
      const plan = await context.postJson<RunPlan>(
        `/api/harnesses/${harness}/profiles/${harness}/run`,
        {},
      );
      let launchHome = '';
      const { spawnFake } = exitingChild((options) => {
        if (harness === 'kimi') {
          launchHome = options.env.KIMI_CODE_HOME!;
          const session = join(launchHome, 'sessions', 'wd_test', `session_${harness}`);
          mkdirSync(join(session, 'agents', 'main'), { recursive: true });
          writeFileSync(
            join(session, 'state.json'),
            JSON.stringify({ id: `session_${harness}`, cwd: '/tmp/project', title: harness }),
          );
          writeFileSync(
            join(session, 'agents', 'main', 'wire.jsonl'),
            `${JSON.stringify({ type: 'turn.prompt', input: harness, time: 1782113184943 })}\n${JSON.stringify({ type: 'usage.record', model: 'kimi-k2-thinking-turbo', usageScope: 'turn', usage: { inputOther: 10, output: 5 }, time: 1782113184943 })}\n`,
          );
        } else {
          launchHome = options.env.PI_CODING_AGENT_DIR!;
          const path = join(launchHome, 'sessions', '--tmp-project', 'one.jsonl');
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(
            path,
            `${JSON.stringify({ type: 'session', id: 'pi-one', cwd: '/tmp/project', timestamp: '2026-12-05T10:00:00Z' })}\n${JSON.stringify({ type: 'message', id: 'm1', timestamp: '2026-12-05T10:01:00Z', message: { role: 'assistant', model: 'claude-opus-4-6', content: 'done', usage: { input: 10, output: 5, cost: { total: 0.01 } } } })}\n`,
          );
        }
      });

      expect(await executeRunPlan(plan, [], spawnFake)).toBe(0);
      expect(existsSync(launchHome)).toBe(false);
      const nativePath =
        harness === 'kimi'
          ? sandbox.home(
              '.kimi-code',
              'sessions',
              'wd_test',
              'session_kimi',
              'agents',
              'main',
              'wire.jsonl',
            )
          : sandbox.home('.pi', 'agent', 'sessions', '--tmp-project', 'one.jsonl');
      expect(existsSync(nativePath)).toBe(true);
    }
  });
});
