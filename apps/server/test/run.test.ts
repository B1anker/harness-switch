import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunPlan } from '@seaveyon/harness-switch-shared';
import { CliError } from '../src/cli/args';
import { executeRunPlan, materializeRunPlan } from '../src/cli/run';
import { IProfileService } from '../src/services/profiles';
import { createSandbox, createTestApp, type Sandbox, type TestApp } from './support';
import { expectResponseError } from './support/http-error';

let sandbox: Sandbox;
let context: TestApp;

beforeEach(async () => {
  sandbox = createSandbox('hsw-run', {
    env: (home) => ({ CODEX_HOME: home('.codex') }),
  });
  context = await createTestApp();
});

afterEach(() => sandbox.dispose());

function createProfile(harness: 'claude' | 'codex', name = 'main'): void {
  context.services.get(IProfileService).upsert(
    harness,
    {
      name,
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-isolated',
      model: harness === 'claude' ? 'claude-opus-4-6' : 'gpt-5.2',
    },
    true,
  );
}

describe('isolated run plans', () => {
  test('Claude uses a private settings overlay and leaves the live file untouched', async () => {
    createProfile('claude');
    const plan = await context.postJson<RunPlan>('/api/harnesses/claude/profiles/main/run', {});

    expect(plan.command).toBe('claude');
    expect(plan.args).toEqual(['--settings', join(plan.directory, 'settings.json')]);
    expect(plan.persistent).toBe(false);
    expect(plan.files[0]?.content).toContain('sk-isolated');
    expect(existsSync(sandbox.home('.claude', 'settings.json'))).toBe(false);

    materializeRunPlan(plan);
    const rendered = JSON.parse(readFileSync(join(plan.directory, 'settings.json'), 'utf8')) as {
      env: Record<string, string>;
    };
    expect(rendered.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-isolated');
    expect(existsSync(sandbox.home('.claude', 'settings.json'))).toBe(false);
  });

  test('Codex shared mode links sessions, archives, history and SQLite sidecars', async () => {
    createProfile('codex');
    mkdirSync(sandbox.home('.codex', 'sessions', '2026', '12', '05'), { recursive: true });
    writeFileSync(sandbox.home('.codex', 'state_5.sqlite'), 'sqlite');
    const globalConfig = sandbox.home('.codex', 'config.toml');
    writeFileSync(globalConfig, '# hand edited\n');

    const plan = await context.postJson<RunPlan>('/api/harnesses/codex/profiles/main/run', {
      sharedSessions: true,
    });
    materializeRunPlan(plan);

    expect(plan.persistent).toBe(true);
    expect(plan.env.CODEX_HOME).toBe(plan.directory);
    expect(readlinkSync(join(plan.directory, 'sessions'))).toBe(sandbox.home('.codex', 'sessions'));
    expect(readlinkSync(join(plan.directory, 'archived_sessions'))).toBe(
      sandbox.home('.codex', 'archived_sessions'),
    );
    expect(readlinkSync(join(plan.directory, 'state_5.sqlite-wal'))).toBe(
      sandbox.home('.codex', 'state_5.sqlite-wal'),
    );
    expect(readFileSync(globalConfig, 'utf8')).toBe('# hand edited\n');
    expect(readFileSync(join(plan.directory, 'config.toml'), 'utf8')).toContain('sk-isolated');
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
      received = {
        command,
        args,
        settingsExists: existsSync(join(plan.directory, 'settings.json')),
      };
      queueMicrotask(() => child.emit('exit', 23, null));
      return child;
    }) as never;

    const code = await executeRunPlan(plan, ['--resume', 'session-1'], spawnFake);
    expect(code).toBe(23);
    expect(received).toEqual({
      command: 'claude',
      args: ['--settings', join(plan.directory, 'settings.json'), '--resume', 'session-1'],
      settingsExists: true,
    });
    expect(existsSync(plan.directory)).toBe(false);
  });

  test('non-terminal harnesses are rejected with a stable error code', async () => {
    const response = await context.post('/api/harnesses/claude-desktop/profiles/main/run', {});
    await expectResponseError(response, 'activation.runUnsupported', 400);
  });
});
