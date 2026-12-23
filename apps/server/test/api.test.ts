import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { createCipheriv, randomBytes, scryptSync } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  HarnessSummary,
  PreviewResponse,
  ProfilePublic,
  TransferEnvelope,
  TransferPreview,
} from '@seaveyon/harness-switch-shared';
import { ERROR_CODES } from '@seaveyon/harness-switch-shared';
import { instanceFingerprint } from '../src/common/instance';
import { IActivationService } from '../src/services/activation';
import { IActivationStore } from '../src/services/activation-store';
import { IAdapterRegistry } from '../src/services/adapters';
import { CLAUDE_DESKTOP_ENTRY_ID } from '../src/services/adapters/claude-desktop';
import { parseYamlDocument } from '../src/services/adapters/serialize';
import { IBackupService } from '../src/services/backup';
import { IEnvironmentService } from '../src/services/environment';
import { IFileService } from '../src/services/files';
import { IProfileService } from '../src/services/profiles';
import {
  asSession,
  createSandbox,
  createTestApp,
  expectMode,
  loginAgain,
  POSIX,
  restartApp,
  type Sandbox,
  type TestApp,
} from './support';

let sandbox: Sandbox;

const HOUR = 60 * 60 * 1000;
/** The idle window in seconds once `HSW_SESSION_TTL_HOURS` is the default 48. */
const WINDOW_SECONDS = 48 * 60 * 60;

/** A restarted app carrying the session cookie the pre-restart app handed out. */
function afterRestart(context: TestApp): TestApp {
  return asSession(restartApp(), context.cookie);
}

/**
 * Rewinds every stored session's expiry by `ms`, standing in for a clock jump. Expiry is
 * always last-write + window, so rewinding `ms` is exactly `ms` of idleness.
 */
async function rewindSessions(ms: number): Promise<void> {
  const file = sandbox.data('sessions.json');
  const store = JSON.parse(await readFile(file, 'utf8')) as {
    sessions: Record<string, { expires: number }>;
  };
  for (const session of Object.values(store.sessions)) {
    session.expires -= ms;
  }
  await writeFile(file, JSON.stringify(store), { mode: 0o600 });
}

/** The single session record's expiry from the on-disk store. */
async function storedExpiry(): Promise<number> {
  const store = JSON.parse(await readFile(sandbox.data('sessions.json'), 'utf8')) as {
    sessions: Record<string, { expires: number }>;
  };
  const [session] = Object.values(store.sessions);
  expect(session).toBeDefined();
  return session!.expires;
}

beforeEach(() => {
  sandbox = createSandbox('hsw-home', { env: (home) => ({ CODEX_HOME: home('.codex') }) });
});

afterEach(() => {
  sandbox.dispose();
});

type PortableTestPayload = {
  format: 'harness-switch-portable-config';
  version: 1;
  exportedAt: string;
  profiles: Array<{
    harness: string;
    name: string;
    baseUrl: string;
    apiKey: string;
    model: string;
    notes: string;
    extras: Record<string, string>;
    overrides: Record<string, string>;
  }>;
  active: Array<{ harness: string; name: string; official: boolean }>;
};

function encryptedPortablePayload(
  payload: PortableTestPayload,
  passphrase = 'portable-secret',
): TransferEnvelope {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(passphrase, salt, 32);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return {
    format: 'harness-switch-encrypted-export',
    version: 1,
    kdf: { name: 'scrypt', salt: salt.toString('base64url') },
    cipher: {
      name: 'aes-256-gcm',
      iv: iv.toString('base64url'),
      tag: cipher.getAuthTag().toString('base64url'),
      data: data.toString('base64url'),
    },
  };
}

function portableClaudeProfile(name = 'portable') {
  return {
    harness: 'claude',
    name,
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-portable-secret',
    model: '',
    notes: '',
    extras: { authVar: 'ANTHROPIC_AUTH_TOKEN' },
    overrides: {},
  };
}

function claudeSettings(): string {
  return sandbox.home('.claude', 'settings.json');
}

function createProfile(
  context: TestApp,
  harness: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return context.post(`/api/harnesses/${harness}/profiles`, body);
}

function activate(context: TestApp, harness: string, name: string): Promise<Response> {
  return context.post(`/api/harnesses/${harness}/profiles/${name}/activate`);
}

function summary(context: TestApp, harness: string): Promise<HarnessSummary> {
  return context.json<HarnessSummary>(`/api/harnesses/${harness}`);
}

function profileOf(harness: HarnessSummary, name: string): ProfilePublic {
  const profile = harness.profiles.find((item) => item.name === name);
  if (!profile) {
    throw new Error(`profile ${name} missing`);
  }
  return profile;
}

describe('rest api', () => {
  test('reports its version without authentication', async () => {
    const { app } = await createTestApp();
    const response = await app.request('/api/version');
    expect(response.status).toBe(200);
    const payload = (await response.json()) as { name: string; version: string };
    expect(payload.name).toBe('harness-switch');
    expect(payload.version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  test('rejects unauthenticated harness access', async () => {
    const { app } = await createTestApp();
    const response = await app.request('/api/harnesses');
    expect(response.status).toBe(401);
    expect((await app.request('/api/operations')).status).toBe(401);
    expect(
      (
        await app.request('/api/transfer/export', {
          method: 'POST',
          body: JSON.stringify({ passphrase: 'portable-secret' }),
        })
      ).status,
    ).toBe(401);
  });

  test('every guarded prefix refuses anonymous requests on both its bare and sub paths', async () => {
    const { app } = await createTestApp();
    // The guard is registered once per prefix, as `/x/*`. Hono matches that against the bare
    // `/x` too, so a single registration covers both shapes — this asserts it, and would
    // catch a Hono change to that matching behaviour as well as a prefix added to `app.ts`
    // without a guard.
    const guarded = [
      'users',
      'harnesses',
      'scan',
      'operations',
      'transfer',
      'github',
      'update',
      'providers',
      'probe',
      'doctor',
      'drift',
      'audit',
    ];

    for (const prefix of guarded) {
      for (const path of [`/api/${prefix}`, `/api/${prefix}/anything`]) {
        expect((await app.request(path)).status, `${path} should require a session`).toBe(401);
      }
    }

    // The two endpoints deliberately outside the guard stay reachable.
    expect((await app.request('/api/version')).status).toBe(200);
    expect((await app.request('/healthz')).status).toBe(200);
  });

  test('healthz identifies the daemon by a digest and never echoes its token', async () => {
    const token = 'daemon-secret-token';
    sandbox.setEnv('HSW_DAEMON_TOKEN', token);
    const { app } = await createTestApp();

    const response = await app.request('/healthz');
    const text = await response.text();
    expect(text).not.toContain(token);
    expect(JSON.parse(text)).toEqual({ ok: true, instance: instanceFingerprint(token) });
  });

  test('issues a session cookie the browser cannot read from script', async () => {
    const { app, password } = await createTestApp();
    const login = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });

    const cookie = login.headers.get('set-cookie') ?? '';
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
  });

  test('rejects a wrong password and an unparsable login body', async () => {
    const { app } = await createTestApp();
    const wrong = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'not-it' }),
    });
    expect(wrong.status).toBe(401);

    // A body that is not JSON at all is a client bug, not a failed credential.
    const garbage = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'not json',
    });
    expect(garbage.status).toBe(400);
  });

  test('returns a stable code, data, and an Accept-Language localized message', async () => {
    const { app } = await createTestApp();
    const response = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept-Language': 'en-US,en;q=0.9' },
      body: JSON.stringify({ password: 'not-it' }),
    });

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      code: 'auth.invalidPassword',
      msg: 'Incorrect password',
    });
  });

  test('logging out invalidates the session immediately', async () => {
    const context = await createTestApp();
    expect((await context.get('/api/auth/session')).status).toBe(200);

    await context.post('/api/auth/logout');

    expect((await context.get('/api/auth/session')).status).toBe(401);
  });

  test('keeps a session valid across a restart', async () => {
    const context = await createTestApp();

    expect((await afterRestart(context).get('/api/auth/session')).status).toBe(200);
  });

  test('does not persist the raw token, so a leaked store cannot be replayed', async () => {
    const context = await createTestApp();
    const token = /hsw_session=([^;]+)/.exec(context.cookie)?.[1] ?? '';
    expect(token).not.toBe('');

    const stored = await readFile(sandbox.data('sessions.json'), 'utf8');
    expect(stored).not.toContain(token);
    // Replaying the stored key as if it were the token must not authenticate.
    const storedKey = Object.keys(JSON.parse(stored).sessions)[0];
    expect(
      (await asSession(restartApp(), `hsw_session=${storedKey}`).get('/api/auth/session')).status,
    ).toBe(401);
  });

  test('a logout survives the restart it outlived', async () => {
    const context = await createTestApp();
    await context.post('/api/auth/logout');

    expect((await afterRestart(context).get('/api/auth/session')).status).toBe(401);
  });

  test('changing the web password invalidates sessions that outlived it', async () => {
    const context = await createTestApp();
    await writeFile(sandbox.data('web_password'), 'rotated-password\n', { mode: 0o600 });

    expect((await afterRestart(context).get('/api/auth/session')).status).toBe(401);
  });

  test('an expired session is rejected after a restart', async () => {
    const context = await createTestApp();
    const file = sandbox.data('sessions.json');
    const store = JSON.parse(await readFile(file, 'utf8'));
    for (const key of Object.keys(store.sessions)) {
      store.sessions[key].expires = Date.now() - 1000;
    }
    await writeFile(file, JSON.stringify(store), { mode: 0o600 });

    expect((await afterRestart(context).get('/api/auth/session')).status).toBe(401);
  });

  test('survives a corrupt session store instead of crashing', async () => {
    const context = await createTestApp();
    await writeFile(sandbox.data('sessions.json'), 'not json', { mode: 0o600 });

    const restarted = restartApp();
    expect((await asSession(restarted, context.cookie).get('/api/auth/session')).status).toBe(401);

    // A store it could not read must not lock the operator out of logging in again.
    expect(await loginAgain({ ...restarted, password: context.password })).not.toBe('');
  });

  test('requests inside the renewal fraction neither extend the session nor rewrite the store', async () => {
    // 36s window, so the 1% threshold is 360ms — far above the gap between these requests.
    sandbox.setEnv('HSW_SESSION_TTL_HOURS', '0.01');
    const context = await createTestApp();
    const before = await storedExpiry();

    const fresh = await context.get('/api/harnesses');
    expect(fresh.status).toBe(200);
    expect(fresh.headers.get('set-cookie')).toBeNull();
    expect(await storedExpiry()).toBe(before);
  });

  test('steady use renews the session inside one process', async () => {
    // Same 36s window: after 400ms idle the next request is due for renewal.
    sandbox.setEnv('HSW_SESSION_TTL_HOURS', '0.01');
    const context = await createTestApp();
    await new Promise((resolve) => setTimeout(resolve, 400));

    const renewed = await context.get('/api/harnesses');
    expect(renewed.status).toBe(200);
    expect(renewed.headers.get('set-cookie')).toContain('Max-Age=36');
    expect(await storedExpiry()).toBeGreaterThan(Date.now() + 30_000);
  });

  test('continuous use outlives the idle window itself', async () => {
    const context = await createTestApp();
    // 12 uses, four idle hours apart: two full windows of elapsed time, and never a gap
    // near the 48h limit, so the session must never lapse.
    for (let step = 0; step < 12; step += 1) {
      await rewindSessions(4 * HOUR);
      const response = await asSession(restartApp(), context.cookie).get('/api/harnesses');
      expect(response.status).toBe(200);
    }
  });

  test('an idle session past the window is rejected', async () => {
    const context = await createTestApp();
    await rewindSessions(48 * HOUR + 60_000);

    expect((await afterRestart(context).get('/api/auth/session')).status).toBe(401);
  });

  test('a renewed session and its extended expiry survive a restart', async () => {
    const context = await createTestApp();
    await rewindSessions(HOUR);
    const renewed = await asSession(restartApp(), context.cookie).get('/api/harnesses');
    expect(renewed.status).toBe(200);
    expect(renewed.headers.get('set-cookie')).toContain(`Max-Age=${WINDOW_SECONDS}`);
    const extended = await storedExpiry();
    expect(extended).toBeGreaterThan(Date.now() + 47 * HOUR);

    // The extension was written through, not just into the old process: another restart
    // accepts the same cookie, and the store keeps the extended expiry untouched.
    const again = await asSession(restartApp(), context.cookie).get('/api/harnesses');
    expect(again.status).toBe(200);
    expect(again.headers.get('set-cookie')).toBeNull();
    expect(await storedExpiry()).toBe(extended);
  });

  test('a session from the old absolute-expiry build migrates on its first request', async () => {
    const context = await createTestApp();
    const file = sandbox.data('sessions.json');
    const store = JSON.parse(await readFile(file, 'utf8')) as {
      sessions: Record<string, { expires: number }>;
    };
    for (const session of Object.values(store.sessions)) {
      // What the previous build wrote: issue time + 24h, never extended since.
      session.expires = Date.now() + 12 * HOUR;
    }
    await writeFile(file, JSON.stringify(store), { mode: 0o600 });

    const migrated = await afterRestart(context).get('/api/harnesses');
    expect(migrated.status).toBe(200);
    expect(migrated.headers.get('set-cookie')).toContain(`Max-Age=${WINDOW_SECONDS}`);
    expect(await storedExpiry()).toBeGreaterThan(Date.now() + 47 * HOUR);
  });

  test('rotating the password ends other sessions and re-issues the caller an aligned cookie', async () => {
    const context = await createTestApp();
    const other = await loginAgain(context);
    expect((await asSession(context, other).get('/api/auth/session')).status).toBe(200);

    const response = await context.post('/api/auth/password', {
      currentPassword: context.password,
      newPassword: 'rotated-password',
    });
    expect(response.status).toBe(200);
    expect((await asSession(context, other).get('/api/auth/session')).status).toBe(401);
    expect((await context.get('/api/auth/session')).status).toBe(200);

    // The survivor keeps its original expiry, and the cookie re-issue carries that
    // remaining time rather than a fresh window.
    const maxAge = Number(/Max-Age=(\d+)/.exec(response.headers.get('set-cookie') ?? '')?.[1] ?? 0);
    const remaining = ((await storedExpiry()) - Date.now()) / 1000;
    expect(Math.abs(remaining - maxAge)).toBeLessThan(5);
  });

  test('rotating the password near the window edge renews the caller to a full window', async () => {
    const context = await createTestApp();
    const other = await loginAgain(context);
    expect((await asSession(context, other).get('/api/auth/session')).status).toBe(200);

    // Both sessions sit 60s from expiry when the caller rotates: rotation is real use,
    // so the surviving session must land back on the full window, not its old edge.
    await rewindSessions(48 * HOUR - 60_000);
    const response = await asSession(restartApp(), context.cookie).post('/api/auth/password', {
      currentPassword: context.password,
      newPassword: 'rotated-password',
    });
    expect(response.status).toBe(200);

    const maxAge = Number(/Max-Age=(\d+)/.exec(response.headers.get('set-cookie') ?? '')?.[1] ?? 0);
    expect(Math.abs(maxAge - WINDOW_SECONDS)).toBeLessThan(5);
    expect(await storedExpiry()).toBeGreaterThan(Date.now() + 47 * HOUR);
    // The rotation ran on a restarted process, so the other session is probed the same
    // way: the pre-rotation process would still hold it in memory.
    expect((await asSession(restartApp(), other).get('/api/auth/session')).status).toBe(401);
    expect((await asSession(restartApp(), context.cookie).get('/api/auth/session')).status).toBe(
      200,
    );
  });

  test('a rejected rotation near the window edge still renews the cookie', async () => {
    const context = await createTestApp();

    // The session sits 60s from expiry when the rotation is rejected: the attempt is
    // still use, so the 403 must carry the renewed cookie alongside the server-side
    // extension — a browser holding the old edge would drop it and log the operator out
    // while the server session lives on.
    await rewindSessions(48 * HOUR - 60_000);
    const rejected = await asSession(restartApp(), context.cookie).post('/api/auth/password', {
      currentPassword: 'not-the-password',
      newPassword: 'rotated-password',
    });
    expect(rejected.status).toBe(403);
    expect(rejected.headers.get('set-cookie')).toContain(`Max-Age=${WINDOW_SECONDS}`);
    expect(await storedExpiry()).toBeGreaterThan(Date.now() + 47 * HOUR);
    // A rejected rotation also leaves the stored password alone.
    expect((await readFile(sandbox.data('web_password'), 'utf8')).trim()).toBe(context.password);
  });

  test('rotation attempts that fail before validation still renew the cookie', async () => {
    const context = await createTestApp();
    await rewindSessions(48 * HOUR - 60_000);
    const session = asSession(restartApp(), context.cookie);

    // Unparsable JSON: the renewal precedes the body being read at all.
    const invalid = await session.request('/api/auth/password', {
      method: 'POST',
      body: 'not-json',
    });
    expect(invalid.status).toBe(400);
    expect(invalid.headers.get('set-cookie')).toContain(`Max-Age=${WINDOW_SECONDS}`);

    // A body that parses but fails the route's own checks fails after the renewal, too.
    // The first attempt consumed the renewal, so rewind to the edge once more.
    await rewindSessions(48 * HOUR - 60_000);
    const short = await asSession(restartApp(), context.cookie).post('/api/auth/password', {
      currentPassword: context.password,
      newPassword: 'short',
    });
    expect(short.status).toBe(400);
    expect(short.headers.get('set-cookie')).toContain(`Max-Age=${WINDOW_SECONDS}`);
  });

  test('denies a state-changing request from another origin', async () => {
    const context = await createTestApp();
    const response = await context.request('/api/harnesses/claude/profiles', {
      method: 'POST',
      headers: { Origin: 'https://evil.example.com', Host: '127.0.0.1:8787' },
      body: JSON.stringify({ name: 'x', baseUrl: 'https://a', apiKey: 'sk' }),
    });
    expect(response.status).toBe(403);
  });

  test('reports unknown harnesses, profiles and bodies without a 500', async () => {
    const context = await createTestApp();

    expect((await context.get('/api/harnesses/gemini')).status).toBe(404);
    expect((await activate(context, 'claude', 'ghost')).status).toBe(404);
    expect((await context.get('/api/harnesses/claude/profiles/ghost/preview')).status).toBe(404);
    expect((await context.del('/api/harnesses/claude/profiles/ghost')).status).toBe(404);

    const badBody = await context.request('/api/harnesses/claude/profiles', {
      method: 'POST',
      body: 'not json',
    });
    expect(badBody.status).toBe(400);

    const noKey = await createProfile(context, 'claude', {
      name: 'main',
      baseUrl: 'https://api.example.com/v1',
    });
    expect(noKey.status).toBe(400);
  });

  test('describes each harness with its write mode, fields and live targets', async () => {
    const context = await createTestApp();
    const claude = await summary(context, 'claude');
    const kimi = await summary(context, 'kimi');

    expect(claude.mode).toBe('replace');
    expect(claude.modelRequired).toBeUndefined();
    expect(claude.targets[0]?.path).toBe(claudeSettings());
    expect(claude.fields.map((field) => field.key)).toContain('authVar');
    expect(
      claude.fields
        .filter((field) => ['haikuModel', 'sonnetModel', 'opusModel'].includes(field.key))
        .every((field) => field.required),
    ).toBe(true);
    expect(claude.fields.find((field) => field.key === 'fableModel')?.required).toBeUndefined();

    expect(kimi.mode).toBe('additive');
    expect(kimi.modelRequired).toBe(true);
    // Kimi Code never reads credentials from the shell, so env.sh must not pretend it does.
    expect(kimi.envVars).toEqual([]);
    expect(kimi.envNote).toBeString();

    const pi = await summary(context, 'pi');
    expect(pi.label).toBe('Pi');
    expect(pi.mode).toBe('additive');
    expect(pi.modelRequired).toBe(true);
    expect(pi.official).toEqual(
      expect.objectContaining({ kind: 'account-login', available: false, active: false }),
    );
    expect(pi.targets.map((target) => target.path)).toEqual([
      sandbox.home('.pi', 'agent', 'models.json'),
      sandbox.home('.pi', 'agent', 'settings.json'),
      sandbox.home('.pi', 'agent', 'auth.json'),
    ]);
  });

  test('pi returns to official login once auth.json holds a /login credential', async () => {
    const context = await createTestApp();
    await createProfile(context, 'pi', {
      name: 'glm',
      baseUrl: 'https://api.z.ai/api/anthropic',
      apiKey: 'sk-glm',
      model: 'glm-4.6',
    });
    expect((await activate(context, 'pi', 'glm')).status).toBe(200);

    // Without a credential the switch is refused and the pointer stays where it was.
    const refused = await context.post('/api/harnesses/pi/official/activate');
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ code: ERROR_CODES.officialLoginMissing });
    expect((await summary(context, 'pi')).active?.name).toBe('glm');

    const authFile = sandbox.home('.pi', 'agent', 'auth.json');
    await writeFile(authFile, JSON.stringify({ anthropic: { type: 'api_key', key: 'sk-a' } }), {
      mode: 0o600,
    });
    expect((await summary(context, 'pi')).official?.available).toBe(true);
    expect((await context.post('/api/harnesses/pi/official/activate')).status).toBe(200);

    const pi = await summary(context, 'pi');
    expect(pi.active?.official).toBe(true);
    const settings = JSON.parse(
      await readFile(sandbox.home('.pi', 'agent', 'settings.json'), 'utf8'),
    );
    expect(settings.defaultProvider).toBeUndefined();
    expect(settings.defaultModel).toBeUndefined();
    // The provider entry survives for the next switch; auth.json is untouched.
    const models = JSON.parse(await readFile(sandbox.home('.pi', 'agent', 'models.json'), 'utf8'));
    expect(models.providers.glm.apiKey).toBe('sk-glm');
    expect(JSON.parse(await readFile(authFile, 'utf8'))).toEqual({
      anthropic: { type: 'api_key', key: 'sk-a' },
    });
  });

  test('activating pi writes models.json so the official agent can see the provider', async () => {
    const context = await createTestApp();
    expect(
      (
        await createProfile(context, 'pi', {
          name: 'main',
          baseUrl: 'https://gateway.example.com/cliproxy/v1',
          apiKey: 'sk-test',
          model: 'gpt-5.6-sol',
          extras: { api: 'openai-responses', reasoning: 'true' },
        })
      ).status,
    ).toBe(201);

    expect((await activate(context, 'pi', 'main')).status).toBe(200);

    const models = JSON.parse(
      await readFile(sandbox.home('.pi', 'agent', 'models.json'), 'utf8'),
    ) as {
      providers: Record<string, { apiKey: string; models: Array<{ reasoning?: boolean }> }>;
    };
    expect(models.providers.main.apiKey).toBe('sk-test');
    expect(models.providers.main.models[0]?.reasoning).toBe(true);

    const settings = JSON.parse(
      await readFile(sandbox.home('.pi', 'agent', 'settings.json'), 'utf8'),
    ) as { defaultProvider: string; defaultModel: string };
    expect(settings.defaultProvider).toBe('main');
    expect(settings.defaultModel).toBe('gpt-5.6-sol');
  });

  test('switches Claude Desktop independently and can return to official login', async () => {
    const home = sandbox.home('Claude-3p');
    sandbox.setEnv('CLAUDE_DESKTOP_3P_HOME', home);
    const library = sandbox.home('Claude-3p', 'configLibrary');
    const previousId = '628cc8b8-2d0c-4e4d-ad80-2a3b413d6a99';
    const previousEntry = sandbox.home('Claude-3p', 'configLibrary', previousId + '.json');
    const previousContent = JSON.stringify({ inferenceProvider: 'bedrock' });
    const metaPath = sandbox.home('Claude-3p', 'configLibrary', '_meta.json');
    const modePath = sandbox.home('Claude-3p', 'claude_desktop_config.json');
    const cliPath = sandbox.home('.claude', 'settings.json');
    const cliSettings = JSON.stringify({ env: { ANTHROPIC_MODEL: 'cli-model' } });

    await mkdir(library, { recursive: true });
    await mkdir(sandbox.home('.claude'));
    await writeFile(cliPath, cliSettings);
    await writeFile(previousEntry, previousContent);
    await writeFile(
      metaPath,
      JSON.stringify({
        appliedId: previousId,
        entries: [{ id: previousId, name: 'Existing' }],
      }),
    );
    await writeFile(modePath, JSON.stringify({ deploymentMode: '1p' }));

    const context = await createTestApp();
    const harness = 'claude-desktop';
    for (const [name, model] of [
      ['daily', 'claude-sonnet-relay'],
      ['other', 'claude-opus-relay'],
    ]) {
      expect(
        (
          await createProfile(context, harness, {
            name,
            model,
            baseUrl: 'https://gateway.example.com',
            apiKey: 'test-key',
          })
        ).status,
      ).toBe(201);
      expect((await activate(context, harness, name)).status).toBe(200);
      const entry = sandbox.home('Claude-3p', 'configLibrary', CLAUDE_DESKTOP_ENTRY_ID + '.json');
      expect(JSON.parse(await readFile(entry, 'utf8')).inferenceModels[0].name).toBe(model);
      expect((await summary(context, harness)).active?.model).toBe(model);
    }

    expect(JSON.parse(await readFile(metaPath, 'utf8'))).toMatchObject({
      appliedId: CLAUDE_DESKTOP_ENTRY_ID,
      entries: [
        { id: previousId, name: 'Existing' },
        { id: CLAUDE_DESKTOP_ENTRY_ID, name: 'other' },
      ],
    });
    expect(JSON.parse(await readFile(modePath, 'utf8')).deploymentMode).toBe('3p');
    expect(await readFile(previousEntry, 'utf8')).toBe(previousContent);
    expect(await readFile(cliPath, 'utf8')).toBe(cliSettings);

    expect((await context.post('/api/harnesses/claude-desktop/official/activate')).status).toBe(
      200,
    );
    expect(JSON.parse(await readFile(modePath, 'utf8')).deploymentMode).toBe('1p');
    expect((await summary(context, harness)).active?.official).toBe(true);
  });

  test('creates, activates and switches a claude profile', async () => {
    const context = await createTestApp();
    expect(
      (
        await createProfile(context, 'claude', {
          name: 'openrouter-main',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'sk-test',
          model: 'claude-sonnet-4-5',
          notes: 'demo',
        })
      ).status,
    ).toBe(201);

    expect((await activate(context, 'claude', 'openrouter-main')).status).toBe(200);

    const settings = JSON.parse(await readFile(claudeSettings(), 'utf8'));
    expect(settings.env.ANTHROPIC_BASE_URL).toBe('https://api.example.com/v1');
    expect(settings.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-test');

    const env = await readFile(sandbox.data('env.sh'), 'utf8');
    expect(env).toContain("export ANTHROPIC_AUTH_TOKEN='sk-test'");
    if (process.platform === 'win32') {
      const envPs = await readFile(sandbox.data('env.ps1'), 'utf8');
      expect(envPs.startsWith('\uFEFF')).toBe(true);
      expect(envPs).toContain("$env:ANTHROPIC_AUTH_TOKEN = 'sk-test'");
    } else {
      expect(existsSync(sandbox.data('env.ps1'))).toBe(false);
    }
  });

  test('reports the PowerShell env file only on Windows', async () => {
    const context = await createTestApp();
    const overview = await context.json<{ envFile: string; envPsFile?: string }>('/api/harnesses');
    expect(overview.envFile).toBe(sandbox.data('env.sh'));
    if (process.platform === 'win32') {
      expect(overview.envPsFile).toBe(sandbox.data('env.ps1'));
    } else {
      expect(overview.envPsFile).toBeUndefined();
    }
  });

  test.skipIf(POSIX)(
    'Windows writes env.ps1 with escaped single quotes and reports its path',
    async () => {
      const context = await createTestApp();
      await createProfile(context, 'claude', {
        name: 'quoted',
        baseUrl: 'https://api.example.com/v1',
        apiKey: "sk-o'hare",
        model: 'claude-sonnet-4-5',
      });
      const activated = await activate(context, 'claude', 'quoted');
      expect(activated.status).toBe(200);
      expect(await activated.json()).toMatchObject({ envPsFile: sandbox.data('env.ps1') });

      const envPs = await readFile(sandbox.data('env.ps1'), 'utf8');
      expect(envPs).toContain("$env:ANTHROPIC_AUTH_TOKEN = 'sk-o''hare'");
      const envSh = await readFile(sandbox.data('env.sh'), 'utf8');
      expect(envSh).toContain(`export ANTHROPIC_AUTH_TOKEN='sk-o'"'"'hare'`);
    },
  );

  test('copies a profile through the API without sending its credential back to the client', async () => {
    const context = await createTestApp();
    await createProfile(context, 'claude', {
      name: 'source',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-source',
      model: 'source-model',
    });

    const response = await createProfile(context, 'claude', {
      name: 'source-copy',
      copySourceName: 'source',
      model: 'adjusted-model',
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      name: 'source-copy',
      baseUrl: 'https://api.example.com/v1',
      model: 'adjusted-model',
    });
    expect(JSON.stringify(await summary(context, 'claude'))).not.toContain('sk-source');
    await activate(context, 'claude', 'source-copy');
    expect(await readFile(claudeSettings(), 'utf8')).toContain('sk-source');
  });

  test('refuses copying a DSH official profile into a second official profile', async () => {
    const context = await createTestApp();
    expect(
      (
        await createProfile(context, 'dsh', {
          name: 'official',
          baseUrl: 'https://api.deepseek.com',
          apiKey: 'sk-official',
          model: 'deepseek-v4-flash',
          extras: { providerType: 'official' },
        })
      ).status,
    ).toBe(201);

    const response = await createProfile(context, 'dsh', {
      name: 'official-copy',
      copySourceName: 'official',
    });
    expect(response.status).toBe(409);
  });

  test('returns Claude to its built-in official login', async () => {
    const context = await createTestApp();
    await createProfile(context, 'claude', {
      name: 'relay',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      model: 'relay-model',
      extras: { sonnetModel: 'relay-sonnet' },
    });
    await activate(context, 'claude', 'relay');

    const response = await context.post('/api/harnesses/claude/official/activate');
    expect(response.status).toBe(200);

    const settings = JSON.parse(await readFile(claudeSettings(), 'utf8'));
    expect(settings.env?.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(settings.env?.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(settings.env?.ANTHROPIC_MODEL).toBeUndefined();
    expect(settings.env?.ANTHROPIC_DEFAULT_SONNET_MODEL).toBeUndefined();

    const claude = await summary(context, 'claude');
    expect(claude.active?.official).toBe(true);
    expect(claude.active?.name).toBe('官方登录');
    expect(claude.official).toMatchObject({ kind: 'account-login', available: true, active: true });
  });

  test('returns Kimi Code to its managed official login', async () => {
    const context = await createTestApp();
    await createProfile(context, 'kimi', {
      name: 'relay',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      model: 'kimi-k2',
    });
    await activate(context, 'kimi', 'relay');

    const configPath = sandbox.home('.kimi-code', 'config.toml');
    // Simulate the provider and models that `/login` had provisioned before the switch.
    await writeFile(
      configPath,
      [
        await readFile(configPath, 'utf8'),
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
      ].join('\n'),
    );

    const response = await context.post('/api/harnesses/kimi/official/activate');
    expect(response.status).toBe(200);

    // Additive config keeps the third-party provider; only the pointer moves back.
    const config = await readFile(configPath, 'utf8');
    expect(config).toContain('[providers.relay]');
    expect(config).toContain('[providers."managed:kimi-code"]');
    expect(config).toContain('default_model = "kimi-code/k3-256k"');

    const kimi = await summary(context, 'kimi');
    expect(kimi.active?.official).toBe(true);
    expect(kimi.official).toMatchObject({ kind: 'account-login', available: true, active: true });

    // And a profile activation can reuse the entry that stayed on disk.
    await activate(context, 'kimi', 'relay');
    expect(await readFile(configPath, 'utf8')).toContain('default_model = "relay"');
  });

  test('switches DSH to a detected native DeepSeek official API key', async () => {
    const context = await createTestApp();
    expect((await summary(context, 'dsh')).official).toBeUndefined();
    const settingsPath = sandbox.home('.dsh', 'settings.yaml');
    const credentialsPath = sandbox.home('.dsh', '.credentials.yaml');
    await mkdir(sandbox.home('.dsh'), { recursive: true });
    await writeFile(
      settingsPath,
      [
        'llm-deepseek:',
        '  apiKeyEnv: DEEPSEEK_API_KEY',
        '  baseURL: https://api.deepseek.com',
        '  models:',
        '    - id: deepseek-v4-flash',
        'agent-default-model:',
        '  provider: relay',
        '  model: relay-model',
        '',
      ].join('\n'),
    );
    await writeFile(credentialsPath, 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: sk-native\n');

    const response = await context.post('/api/harnesses/dsh/official/activate');
    expect(response.status).toBe(200);

    const settings = await readFile(settingsPath, 'utf8');
    expect(settings).toContain('provider: deepseek-official');
    expect(settings).toContain('model: relay-model');
    // The native block keeps its own model, but not the root this manager used to write.
    expect(settings).toContain('baseURL: https://api.deepseek.com/anthropic');
    expect(await readFile(credentialsPath, 'utf8')).toBe(
      'version: 1\nrefs:\n  DEEPSEEK_API_KEY: sk-native\n',
    );
    expect((await summary(context, 'dsh')).official).toMatchObject({
      kind: 'native-api',
      available: true,
      active: true,
    });
    expect((await summary(context, 'dsh')).active?.official).toBe(true);
  });

  test('refuses to switch Kimi Code to an official login it never completed', async () => {
    const context = await createTestApp();
    await createProfile(context, 'kimi', {
      name: 'relay',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      model: 'kimi-k2',
    });
    await activate(context, 'kimi', 'relay');

    const response = await context.post('/api/harnesses/kimi/official/activate');
    expect(response.status).toBe(400);
    const payload = (await response.json()) as { code: string };
    expect(payload.code).toBe('activation.officialLoginMissing');

    const configPath = sandbox.home('.kimi-code', 'config.toml');
    expect(await readFile(configPath, 'utf8')).toContain('default_model = "relay"');
    expect((await summary(context, 'kimi')).active?.official).toBe(false);
  });

  test('re-activating Codex official login heals a drifted model_provider', async () => {
    const context = await createTestApp();
    await createProfile(context, 'codex', {
      name: 'via-env',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-or',
      extras: { authMode: 'env_key', envKeyName: 'MY_KEY' },
    });
    await activate(context, 'codex', 'via-env');

    const first = await context.post('/api/harnesses/codex/official/activate');
    expect(first.status).toBe(200);

    const configPath = sandbox.home('.codex', 'config.toml');
    // Simulate Codex UI re-selecting a leftover third-party provider after official switch.
    await writeFile(
      configPath,
      [
        'model_provider = "third-party"',
        '[model_providers.third-party]',
        'name = "third-party"',
        'base_url = "https://openrouter.ai/api/v1"',
        'wire_api = "responses"',
        'requires_openai_auth = true',
        '',
      ].join('\n'),
    );

    const second = await context.post('/api/harnesses/codex/official/activate');
    expect(second.status).toBe(200);

    const config = await readFile(configPath, 'utf8');
    expect(config).not.toContain('model_provider');
    expect(config).not.toContain('third-party');
    expect(config).not.toContain('openrouter.ai');
    expect((await summary(context, 'codex')).active?.official).toBe(true);
  });

  test('refuses to delete the active profile so no orphan config is left behind', async () => {
    const context = await createTestApp();
    await createProfile(context, 'claude', {
      name: 'main',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
    });
    await activate(context, 'claude', 'main');

    const blocked = await context.del('/api/harnesses/claude/profiles/main');
    expect(blocked.status).toBe(409);

    await createProfile(context, 'claude', {
      name: 'spare',
      baseUrl: 'https://spare.example.com/v1',
      apiKey: 'sk-spare',
    });
    await activate(context, 'claude', 'spare');

    const deleted = await context.del('/api/harnesses/claude/profiles/main');
    expect(deleted.status).toBe(200);
  });

  test('editing the active profile reaches the live file immediately', async () => {
    const context = await createTestApp();
    await createProfile(context, 'claude', {
      name: 'main',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
    });
    await activate(context, 'claude', 'main');

    const patched = await context.patch('/api/harnesses/claude/profiles/main', {
      baseUrl: 'https://edited.example.com/v1',
    });
    expect(patched.status).toBe(200);

    const settings = JSON.parse(await readFile(claudeSettings(), 'utf8'));
    expect(settings.env.ANTHROPIC_BASE_URL).toBe('https://edited.example.com/v1');
  });

  test('renaming the active profile updates its stored key and active pointer', async () => {
    const context = await createTestApp();
    await createProfile(context, 'claude', {
      name: 'main',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
    });
    await activate(context, 'claude', 'main');

    const patched = await context.patch('/api/harnesses/claude/profiles/main', { name: 'renamed' });
    expect(patched.status).toBe(200);

    const claude = await summary(context, 'claude');
    expect(claude.active?.name).toBe('renamed');
    expect(claude.profiles.map((profile) => profile.name)).toEqual(['renamed']);
    expect(JSON.parse(await readFile(claudeSettings(), 'utf8')).env.ANTHROPIC_AUTH_TOKEN).toBe(
      'sk-test',
    );
  });

  test('an edit that fails to reach the live files rolls the profile store back', async () => {
    const context = await createTestApp();
    await createProfile(context, 'claude', {
      name: 'main',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
    });
    await activate(context, 'claude', 'main');

    // Block every read/write of the live file by replacing its directory with a
    // regular file, so the reconcile step must fail.
    const claudeDir = sandbox.home('.claude');
    await rm(claudeDir, { recursive: true, force: true });
    await writeFile(claudeDir, 'not a directory');

    const patched = await context.patch('/api/harnesses/claude/profiles/main', {
      baseUrl: 'https://edited.example.com/v1',
    });
    expect(patched.status).toBeGreaterThanOrEqual(400);

    await rm(claudeDir, { force: true });

    // The persisted profile and the active pointer must be exactly as before.
    const claude = await summary(context, 'claude');
    expect(profileOf(claude, 'main').baseUrl).toBe('https://api.example.com/v1');
    expect(claude.active?.name).toBe('main');
  });

  test('a failed edit that renamed the active profile restores its name, pointer and native default', async () => {
    const context = await createTestApp();
    const { services } = context;
    const files = services.get(IFileService);
    const environment = services.get(IEnvironmentService);
    const adapter = services.get(IAdapterRegistry).get('dsh');
    const profiles = services.get(IProfileService);
    const store = services.get(IActivationStore);
    const settingsPath = adapter.targets().find((target) => target.key === 'settings')!.path;
    profiles.upsert(
      'dsh',
      {
        name: 'before',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-dsh',
        model: 'old-model',
      },
      true,
    );
    services.get(IActivationService).activate('dsh', 'before');
    const live = () =>
      Object.fromEntries(
        adapter.targets().map((target) => [target.key, files.readOptional(target.path)]),
      );
    const liveBefore = live();
    expect(liveBefore.settings).toContain('old-model');
    const pointerBefore = {
      active: files.readOptional(environment.files.active),
      env: files.readOptional(environment.files.env),
      envPs: process.platform === 'win32' ? files.readOptional(environment.files.envPs) : undefined,
    };
    expect(pointerBefore.active).toContain('before');
    expect(pointerBefore.env).toContain('before');

    // The rename's revoke and activation both commit; only the first settings write
    // after the pointer has moved, which is the sync's, is lost.
    const write = files.writeUserFile.bind(files);
    let failed = false;
    const failing = spyOn(files, 'writeUserFile').mockImplementation((path, content) => {
      if (path === settingsPath && store.get('dsh')?.name === 'after' && !failed) {
        failed = true;
        throw new Error('injected sync failure');
      }
      write(path, content);
    });
    try {
      const patched = await context.patch('/api/harnesses/dsh/profiles/before', {
        name: 'after',
        model: 'new-model',
      });
      expect(patched.status).toBe(500);
    } finally {
      failing.mockRestore();
    }
    expect(failed).toBe(true);

    // The profile, the pointer and the native files are each back where they were: no
    // pointer to a name that no longer exists, no default on the new model, and no
    // orphan provider entry left under the name the edit gave.
    expect(profiles.get('dsh', 'before')?.model).toBe('old-model');
    expect(profiles.get('dsh', 'after')).toBeUndefined();
    expect(store.get('dsh')).toMatchObject({
      name: 'before',
      model: 'old-model',
      official: false,
    });
    const liveAfter = live();
    // The same documents, whatever style the serializer put them in.
    expect(Object.keys(liveAfter)).toEqual(Object.keys(liveBefore));
    for (const [key, before] of Object.entries(liveBefore)) {
      expect(parseYamlDocument(liveAfter[key]).toJSON()).toEqual(
        parseYamlDocument(before).toJSON(),
      );
    }
    expect(liveAfter.settings).not.toContain('after');
    expect(liveAfter.credentials).not.toContain('AFTER_API_KEY');
    expect(files.readOptional(environment.files.active)).toBe(pointerBefore.active);
    expect(files.readOptional(environment.files.env)).toBe(pointerBefore.env);
    if (process.platform === 'win32') {
      expect(files.readOptional(environment.files.envPs)).toBe(pointerBefore.envPs);
    }
  });

  test('a failed edit that rendered byte-identical native files still puts the active pointer back', async () => {
    const context = await createTestApp();
    const { services } = context;
    const files = services.get(IFileService);
    const environment = services.get(IEnvironmentService);
    const adapter = services.get(IAdapterRegistry).get('dsh');
    const profiles = services.get(IProfileService);
    const store = services.get(IActivationStore);
    const settingsPath = adapter.targets().find((target) => target.key === 'settings')!.path;
    profiles.upsert(
      'dsh',
      {
        name: 'before',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-dsh',
        model: 'old-model',
      },
      true,
    );
    services.get(IActivationService).activate('dsh', 'before');
    const live = (): Record<string, string> =>
      Object.fromEntries(
        adapter.targets().flatMap((target) => {
          const content = files.readOptional(target.path);
          return content === undefined ? [] : [[target.key, content] as const];
        }),
      );
    // The live documents saved as the profile's own raw overrides: renaming it
    // re-renders the very same bytes, so the native files alone cannot show that the
    // pointer moved.
    profiles.upsert('dsh', { name: 'before', sourceName: 'before', overrides: live() }, false);
    const before = {
      native: live(),
      active: files.readOptional(environment.files.active),
      env: files.readOptional(environment.files.env),
      envPs: process.platform === 'win32' ? files.readOptional(environment.files.envPs) : undefined,
    };
    expect(before.active).toContain('before');

    // The rename commits the pointer under the new name; the sync that follows it
    // loses its first settings write.
    const write = files.writeUserFile.bind(files);
    let failed = false;
    const failing = spyOn(files, 'writeUserFile').mockImplementation((path, content) => {
      if (path === settingsPath && store.get('dsh')?.name === 'after' && !failed) {
        failed = true;
        throw new Error('injected sync failure');
      }
      write(path, content);
    });
    try {
      const patched = await context.patch('/api/harnesses/dsh/profiles/before', { name: 'after' });
      expect(patched.status).toBe(500);
    } finally {
      failing.mockRestore();
    }
    expect(failed).toBe(true);

    expect(live()).toEqual(before.native);
    expect(profiles.get('dsh', 'before')?.model).toBe('old-model');
    expect(profiles.get('dsh', 'after')).toBeUndefined();
    // No pointer left on a name that no longer exists, in the store or in the env file.
    expect(store.get('dsh')).toMatchObject({
      name: 'before',
      model: 'old-model',
      official: false,
    });
    expect(files.readOptional(environment.files.active)).toBe(before.active);
    expect(files.readOptional(environment.files.env)).toBe(before.env);
    if (process.platform === 'win32') {
      expect(files.readOptional(environment.files.envPs)).toBe(before.envPs);
    }
  });

  // Mode 000 has no effect on Windows.
  test.skipIf(!POSIX)(
    'saves a store-only edit of an inactive profile while a live file is unreadable',
    async () => {
      const context = await createTestApp();
      const piAgent = context.services.get(IEnvironmentService).harnessHomes.piAgent;
      const modelsPath = join(piAgent, 'models.json');
      await createProfile(context, 'pi', {
        name: 'inactive',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-pi',
        model: 'pi-model',
      });
      await mkdir(piAgent, { recursive: true });
      await writeFile(modelsPath, '{"providers":{}}\n');
      await chmod(modelsPath, 0o000);
      try {
        // Only the profile store changes here: nothing is active under this name, so no
        // native file is rewritten, and the edit must not be held to reading one.
        const patched = await context.patch('/api/harnesses/pi/profiles/inactive', {
          notes: 'kept',
        });
        expect(patched.status).toBe(200);
        expect(await patched.json()).toMatchObject({ name: 'inactive', notes: 'kept' });
      } finally {
        await chmod(modelsPath, 0o600);
      }
      expect(profileOf(await summary(context, 'pi'), 'inactive').notes).toBe('kept');
      expect(await readFile(modelsPath, 'utf8')).toBe('{"providers":{}}\n');
    },
  );

  test.skipIf(!POSIX)(
    'an edit that would rewrite the live files still refuses one it cannot read',
    async () => {
      const context = await createTestApp();
      const { services } = context;
      const files = services.get(IFileService);
      const environment = services.get(IEnvironmentService);
      const modelsPath = join(environment.harnessHomes.piAgent, 'models.json');
      await createProfile(context, 'pi', {
        name: 'live',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-pi',
        model: 'pi-model',
        notes: 'before',
      });
      expect((await activate(context, 'pi', 'live')).status).toBe(200);
      const liveBefore = {
        models: await readFile(modelsPath, 'utf8'),
        active: files.readOptional(environment.files.active),
      };
      await chmod(modelsPath, 0o000);
      try {
        // Editing the live profile re-activates it, which rewrites models.json: an
        // unreadable file there must fail the edit before anything is written, not be
        // taken as absent and replaced.
        const patched = await context.patch('/api/harnesses/pi/profiles/live', {
          notes: 'after',
        });
        expect(patched.status).toBe(500);
      } finally {
        await chmod(modelsPath, 0o600);
      }
      expect(services.get(IProfileService).get('pi', 'live')?.notes).toBe('before');
      expect(services.get(IActivationStore).get('pi')?.name).toBe('live');
      expect(await readFile(modelsPath, 'utf8')).toBe(liveBefore.models);
      expect(files.readOptional(environment.files.active)).toBe(liveBefore.active);
    },
  );

  // A regular file where the config directory should be is ENOTDIR on POSIX; Windows
  // reports ENOENT, which reads as "no config yet" and lets the revoke succeed.
  test.skipIf(!POSIX)(
    'refuses to delete an additive profile when its live provider cannot be cleaned up',
    async () => {
      const context = await createTestApp();
      await createProfile(context, 'kimi', {
        name: 'victim',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-test',
        model: 'kimi-k2',
      });

      // Block the live config so revoking the provider must fail.
      const kimiHome = sandbox.home('.kimi-code');
      await writeFile(kimiHome, 'not a directory');

      const deleted = await context.del('/api/harnesses/kimi/profiles/victim');
      expect(deleted.status).toBeGreaterThanOrEqual(400);

      await rm(kimiHome, { force: true });

      // The profile is still there: deletion failed closed instead of leaving an
      // orphan provider entry behind with no record left to clean it up.
      const kimi = await summary(context, 'kimi');
      expect(profileOf(kimi, 'victim').name).toBe('victim');
    },
  );

  test('switching away saves hand edits without wiping fields the live file cannot hold', async () => {
    const context = await createTestApp();
    await createProfile(context, 'claude', {
      name: 'main',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      notes: 'keep this note',
      extras: { authVar: 'ANTHROPIC_AUTH_TOKEN' },
    });
    await createProfile(context, 'claude', {
      name: 'spare',
      baseUrl: 'https://spare.example.com/v1',
      apiKey: 'sk-spare',
    });
    await activate(context, 'claude', 'main');

    const edited = JSON.parse(await readFile(claudeSettings(), 'utf8'));
    edited.env.ANTHROPIC_BASE_URL = 'https://edited-by-hand.example.com/v1';
    await writeFile(claudeSettings(), JSON.stringify(edited));

    await activate(context, 'claude', 'spare');

    const main = profileOf(await summary(context, 'claude'), 'main');
    expect(main.baseUrl).toBe('https://edited-by-hand.example.com/v1');
    expect(main.notes).toBe('keep this note');
    expect(main.extras.authVar).toBe('ANTHROPIC_AUTH_TOKEN');
  });

  test('an override takes over the file and can be handed back', async () => {
    const context = await createTestApp();
    await createProfile(context, 'claude', {
      name: 'main',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
    });

    const preview = (await (
      await context.get('/api/harnesses/claude/profiles/main/preview')
    ).json()) as PreviewResponse;
    expect(preview.targets[0]?.overridden).toBe(false);
    expect(preview.targets[0]?.content).toContain('sk-test');
    expect(preview.targets[0]?.currentContent).toBeNull();

    await context.patch('/api/harnesses/claude/profiles/main', {
      overrides: { settings: '{"env":{"HAND_WRITTEN":"1"}}\n' },
    });
    await activate(context, 'claude', 'main');

    const settings = JSON.parse(await readFile(claudeSettings(), 'utf8'));
    expect(settings.env.HAND_WRITTEN).toBe('1');
    expect(settings.env.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(profileOf(await summary(context, 'claude'), 'main').overriddenTargets).toEqual([
      'settings',
    ]);

    await context.patch('/api/harnesses/claude/profiles/main', { overrides: {} });
    await activate(context, 'claude', 'main');

    const regenerated = JSON.parse(await readFile(claudeSettings(), 'utf8'));
    expect(regenerated.env.ANTHROPIC_BASE_URL).toBe('https://api.example.com/v1');
  });

  test('preview reports the live file content so the UI can diff before activating', async () => {
    const context = await createTestApp();
    await createProfile(context, 'claude', {
      name: 'main',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
    });

    const before = (await (
      await context.get('/api/harnesses/claude/profiles/main/preview')
    ).json()) as PreviewResponse;
    expect(before.targets[0]?.currentContent).toBeNull();

    await activate(context, 'claude', 'main');
    const live = await readFile(claudeSettings(), 'utf8');

    const after = (await (
      await context.get('/api/harnesses/claude/profiles/main/preview')
    ).json()) as PreviewResponse;
    expect(after.targets[0]?.currentContent).toBe(live);
    expect(after.targets[0]?.currentContent).toContain('sk-test');
  });

  test('rejects an override that the harness could not parse back', async () => {
    const context = await createTestApp();
    await createProfile(context, 'claude', {
      name: 'main',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
    });
    await context.patch('/api/harnesses/claude/profiles/main', {
      overrides: { settings: '{ not json' },
    });

    const activated = await activate(context, 'claude', 'main');
    expect(activated.status).toBe(400);
  });

  test('deleting an additive profile removes its provider from the live file', async () => {
    const context = await createTestApp();
    await createProfile(context, 'kimi', {
      name: 'first',
      baseUrl: 'https://api.moonshot.cn/v1',
      apiKey: 'sk-first',
      model: 'kimi-k2',
    });
    await createProfile(context, 'kimi', {
      name: 'second',
      baseUrl: 'https://api.z.ai/api/paas/v4',
      apiKey: 'sk-second',
      model: 'glm-4.6',
    });
    await activate(context, 'kimi', 'first');
    await activate(context, 'kimi', 'second');

    const configPath = sandbox.home('.kimi-code', 'config.toml');
    expect(await readFile(configPath, 'utf8')).toContain('[providers.first]');

    const deleted = await context.del('/api/harnesses/kimi/profiles/first');
    expect(deleted.status).toBe(200);

    const config = await readFile(configPath, 'utf8');
    expect(config).not.toContain('[providers.first]');
    expect(config).toContain('[providers.second]');
    expect(config).toContain('default_model = "second"');
  });

  test('renaming an additive profile removes its old provider id', async () => {
    const context = await createTestApp();
    await createProfile(context, 'kimi', {
      name: 'old-name',
      baseUrl: 'https://api.moonshot.cn/v1',
      apiKey: 'sk-kimi',
      model: 'kimi-k2',
    });
    await activate(context, 'kimi', 'old-name');

    const patched = await context.patch('/api/harnesses/kimi/profiles/old-name', {
      name: 'new-name',
    });
    expect(patched.status).toBe(200);

    const config = await readFile(sandbox.home('.kimi-code', 'config.toml'), 'utf8');
    expect(config).not.toContain('[providers.old-name]');
    expect(config).toContain('[providers.new-name]');
    expect(config).toContain('default_model = "new-name"');
    expect((await summary(context, 'kimi')).active?.name).toBe('new-name');
  });

  test('the env file only carries variables the tool actually honours', async () => {
    const context = await createTestApp();
    await createProfile(context, 'codex', {
      name: 'via-env',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-or',
      extras: { authMode: 'env_key', envKeyName: 'MY_KEY' },
    });
    await createProfile(context, 'kimi', {
      name: 'kimi-main',
      baseUrl: 'https://api.moonshot.cn/v1',
      apiKey: 'sk-kimi',
      model: 'kimi-k2',
    });
    await activate(context, 'codex', 'via-env');
    await activate(context, 'kimi', 'kimi-main');

    const env = await readFile(sandbox.data('env.sh'), 'utf8');
    expect(env).toContain("export MY_KEY='sk-or'");
    // Kimi Code never reads the shell, so exporting a key would be a lie.
    expect(env).not.toContain('sk-kimi');
    if (process.platform === 'win32') {
      const envPs = await readFile(sandbox.data('env.ps1'), 'utf8');
      expect(envPs).toContain("$env:MY_KEY = 'sk-or'");
      expect(envPs).not.toContain('sk-kimi');
    }

    const config = await readFile(sandbox.home('.codex', 'config.toml'), 'utf8');
    expect(config).toContain('env_key = "MY_KEY"');
    expect(config).not.toContain('sk-or');
  });

  test('choosing the auth.json mode backs up the login cache first', async () => {
    const context = await createTestApp();
    await mkdir(sandbox.home('.codex'), { recursive: true });
    const authFile = sandbox.home('.codex', 'auth.json');
    const original = JSON.stringify({ tokens: { refresh_token: 'official-login' } });
    await writeFile(authFile, original);

    await createProfile(context, 'codex', {
      name: 'third-party',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-or',
      extras: { authMode: 'openai_auth' },
    });
    await activate(context, 'codex', 'third-party');

    expect(JSON.parse(await readFile(authFile, 'utf8')).OPENAI_API_KEY).toBe('sk-or');

    const listed = (await (await context.get('/api/operations?harness=codex')).json()) as {
      items: Array<{ id: string; files: Array<{ path: string }> }>;
    };
    expect(listed.items[0]?.files.map((file) => file.path)).toContain(authFile);

    await context.post(`/api/operations/${encodeURIComponent(listed.items[0]?.id ?? '')}/undo`);
    expect(await readFile(authFile, 'utf8')).toBe(original);
  });

  test('a failed activation leaves the recorded active profile untouched', async () => {
    const context = await createTestApp();
    await createProfile(context, 'claude', {
      name: 'good',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-good',
    });
    await createProfile(context, 'claude', {
      name: 'broken',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-broken',
      overrides: { settings: '{ not json' },
    });
    await activate(context, 'claude', 'good');

    expect((await activate(context, 'claude', 'broken')).status).toBe(400);

    expect((await summary(context, 'claude')).active?.name).toBe('good');
    const settings = JSON.parse(await readFile(claudeSettings(), 'utf8'));
    expect(settings.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-good');
  });

  test('a profile store left over from a removed harness does not break reads', async () => {
    const context = await createTestApp();
    await writeFile(
      sandbox.data('profiles.json'),
      JSON.stringify({
        zcode: { legacy: { base_url: 'https://old', api_key: {}, model: '', notes: '' } },
      }),
    );

    const response = await context.get('/api/harnesses');
    expect(response.status).toBe(200);

    expect(
      (
        await createProfile(context, 'claude', {
          name: 'main',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'sk-test',
        })
      ).status,
    ).toBe(201);
    expect((await summary(context, 'claude')).profiles).toHaveLength(1);
  });

  test('captures internal file backups on activation and reverts atomically via operations undo', async () => {
    const context = await createTestApp();
    await mkdir(sandbox.home('.claude'), { recursive: true });
    await writeFile(claudeSettings(), '{"env":{"ORIGINAL":"1"}}\n');

    await createProfile(context, 'claude', {
      name: 'main',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
    });
    await activate(context, 'claude', 'main');

    const backups = context.services.get(IBackupService);
    const listed = backups.list();
    expect(listed).not.toBeEmpty();

    const body = backups.detail(listed[0]!.id);
    expect(body.files[0]?.content).toBe('{"env":{"ORIGINAL":"1"}}\n');
    expect(body.files[0]?.currentContent).toContain('ANTHROPIC_BASE_URL');

    const ops = (await (await context.get('/api/operations?harness=claude')).json()) as {
      items: Array<{ id: string }>;
    };
    const undone = await context.post(
      `/api/operations/${encodeURIComponent(ops.items[0]?.id ?? '')}/undo`,
    );
    expect(undone.status).toBe(200);
    expect(await readFile(claudeSettings(), 'utf8')).toBe('{"env":{"ORIGINAL":"1"}}\n');
    expect((await summary(context, 'claude')).active).toBeNull();
  });

  test('exports and imports the Codex login cache only with separate opt-ins', async () => {
    const context = await createTestApp();
    const authPath = sandbox.home('.codex', 'auth.json');
    const exportedCache = '{"tokens":{"access_token":"portable-login-session"}}\n';
    await mkdir(sandbox.home('.codex'), { recursive: true });
    await writeFile(authPath, exportedCache, { mode: 0o600 });

    const availability = await context.get('/api/transfer/export/preview');
    expect(await availability.json()).toEqual({ codexLoginCacheAvailable: true });

    const withoutCache = await context.post('/api/transfer/export', {
      passphrase: 'portable-secret',
      includeCodexLoginCache: false,
    });
    expect(withoutCache.status).toBe(200);
    const withoutCachePreview = await context.post('/api/transfer/preview', {
      envelope: await withoutCache.json(),
      passphrase: 'portable-secret',
    });
    expect((await withoutCachePreview.json()) as TransferPreview).toMatchObject({
      codexLoginCache: { available: false, targetExists: true, migrationNeeded: false },
    });

    const defaultWithCache = await context.post('/api/transfer/export', {
      passphrase: 'portable-secret',
    });
    expect(defaultWithCache.status).toBe(200);
    const envelope = await defaultWithCache.json();
    expect(JSON.stringify(envelope)).not.toContain('portable-login-session');
    const withCachePreview = await context.post('/api/transfer/preview', {
      envelope,
      passphrase: 'portable-secret',
    });
    expect((await withCachePreview.json()) as TransferPreview).toMatchObject({
      codexLoginCache: { available: true, targetExists: true, migrationNeeded: false },
    });

    await writeFile(authPath, '{"tokens":{"access_token":"target-session"}}\n', { mode: 0o644 });
    const preserved = await context.post('/api/transfer/import', {
      envelope,
      passphrase: 'portable-secret',
      conflictPolicy: 'skip',
      restoreActive: false,
      migrateCodexLoginCache: false,
    });
    expect((await preserved.json()) as { codexLoginCacheMigrated: boolean }).toMatchObject({
      codexLoginCacheMigrated: false,
    });
    expect(await readFile(authPath, 'utf8')).toContain('target-session');

    const migrated = await context.post('/api/transfer/import', {
      envelope,
      passphrase: 'portable-secret',
      conflictPolicy: 'skip',
      restoreActive: false,
    });
    expect((await migrated.json()) as { codexLoginCacheMigrated: boolean }).toMatchObject({
      codexLoginCacheMigrated: true,
    });
    expect(await readFile(authPath, 'utf8')).toBe(exportedCache);
    expectMode(authPath, 0o600);

    const redundant = await context.post('/api/transfer/import', {
      envelope,
      passphrase: 'portable-secret',
      conflictPolicy: 'skip',
      restoreActive: false,
      migrateCodexLoginCache: true,
    });
    expect((await redundant.json()) as { codexLoginCacheMigrated: boolean }).toMatchObject({
      codexLoginCacheMigrated: false,
    });
  });

  test('rejects semantically invalid portable active states before preview or import', async () => {
    const context = await createTestApp();
    const profile = portableClaudeProfile('main');
    const base: PortableTestPayload = {
      format: 'harness-switch-portable-config',
      version: 1,
      exportedAt: '2026-08-20T00:00:00.000Z',
      profiles: [profile],
      active: [],
    };
    const cases: Array<{ label: string; payload: PortableTestPayload }> = [
      {
        label: 'duplicate profile',
        payload: { ...base, profiles: [profile, { ...profile }] },
      },
      {
        label: 'duplicate active harness',
        payload: {
          ...base,
          active: [
            { harness: 'claude', name: 'main', official: false },
            { harness: 'claude', name: 'main', official: false },
          ],
        },
      },
      {
        label: 'missing active profile',
        payload: { ...base, active: [{ harness: 'claude', name: 'missing', official: false }] },
      },
      {
        label: 'noncanonical official entry',
        payload: { ...base, active: [{ harness: 'claude', name: 'not-official', official: true }] },
      },
      {
        label: 'unsupported official entry',
        payload: { ...base, active: [{ harness: 'qwen', name: '官方登录', official: true }] },
      },
    ];

    for (const item of cases) {
      const envelope = encryptedPortablePayload(item.payload);
      const preview = await context.post('/api/transfer/preview', {
        envelope,
        passphrase: 'portable-secret',
        restoreActive: true,
      });
      expect(preview.status, item.label).toBe(400);

      const imported = await context.post('/api/transfer/import', {
        envelope,
        passphrase: 'portable-secret',
        conflictPolicy: 'overwrite',
        restoreActive: true,
      });
      expect(imported.status, item.label).toBe(400);
    }
    expect((await summary(context, 'claude')).profiles).toHaveLength(0);
  });

  test('a malformed export names the section that is wrong, not just "invalid"', async () => {
    const context = await createTestApp();
    const profile = portableClaudeProfile('main');
    const base = {
      format: 'harness-switch-portable-config',
      version: 1,
      exportedAt: '2026-08-20T00:00:00.000Z',
      profiles: [profile],
      active: [],
    };
    // Which section is broken decides what the user has to go fix, so each one keeps
    // its own code rather than collapsing into a single "bad file".
    const cases = [
      { code: ERROR_CODES.transferEnvelopeInvalid, payload: { ...base, version: 3 } },
      {
        code: ERROR_CODES.transferProfilesInvalid,
        payload: { ...base, profiles: [{ ...profile, harness: 'nope' }] },
      },
      {
        code: ERROR_CODES.transferActiveInvalid,
        payload: { ...base, active: [{ harness: 'claude', name: 'main', official: 'yes' }] },
      },
      {
        code: ERROR_CODES.transferProvidersInvalid,
        payload: {
          ...base,
          providers: [{ id: '__proto__', name: 'p', apiKey: 'k', endpoints: [] }],
        },
      },
      { code: ERROR_CODES.transferCodexCacheInvalid, payload: { ...base, codexLoginCache: 7 } },
    ];

    for (const item of cases) {
      const response = await context.post('/api/transfer/preview', {
        envelope: encryptedPortablePayload(item.payload as unknown as PortableTestPayload),
        passphrase: 'portable-secret',
      });
      expect(response.status, item.code).toBe(400);
      expect(await response.json(), item.code).toMatchObject({ code: item.code });
    }
  });

  test('previews and restores an active Codex openai_auth profile without copying its login cache', async () => {
    const context = await createTestApp();
    const authPath = sandbox.home('.codex', 'auth.json');
    await mkdir(sandbox.home('.codex'), { recursive: true });
    await writeFile(authPath, JSON.stringify({ tokens: { refresh_token: 'target-session' } }));
    await createProfile(context, 'codex', {
      name: 'third-party',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-portable-openai',
      extras: { authMode: 'openai_auth' },
    });
    await activate(context, 'codex', 'third-party');

    const exported = await context.post('/api/transfer/export', { passphrase: 'portable-secret' });
    const envelope = await exported.json();
    expect(exported.status).toBe(200);

    await context.post('/api/harnesses/codex/official/activate');
    await context.del('/api/harnesses/codex/profiles/third-party');
    await writeFile(authPath, JSON.stringify({ tokens: { refresh_token: 'target-session' } }));
    const backupService = context.services.get(IBackupService);
    const backupsBeforeImport = backupService.list().length;

    const preview = await context.post('/api/transfer/preview', {
      envelope,
      passphrase: 'portable-secret',
      conflictPolicy: 'skip',
      restoreActive: true,
    });
    expect((await preview.json()) as TransferPreview).toMatchObject({
      codexActivationAuthEffect: 'openai-api-key',
      codexLoginCache: { available: true },
    });

    const imported = await context.post('/api/transfer/import', {
      envelope,
      passphrase: 'portable-secret',
      conflictPolicy: 'skip',
      restoreActive: true,
      migrateCodexLoginCache: false,
    });
    expect(
      (await imported.json()) as { activeRestored: number; codexLoginCacheMigrated: boolean },
    ).toMatchObject({
      activeRestored: 1,
      codexLoginCacheMigrated: false,
    });
    expect(JSON.parse(await readFile(authPath, 'utf8'))).toMatchObject({
      tokens: { refresh_token: 'target-session' },
      OPENAI_API_KEY: 'sk-portable-openai',
    });

    const backups = backupService.list();
    expect(backups).toHaveLength(backupsBeforeImport + 1);
    expect(backups.some((backup) => backup.files.some((file) => file.path === authPath))).toBe(
      true,
    );
  });

  test('plans Codex activation effects from the profile selected by the conflict policy', async () => {
    const context = await createTestApp();
    const authPath = sandbox.home('.codex', 'auth.json');
    await mkdir(sandbox.home('.codex'), { recursive: true });
    await writeFile(authPath, JSON.stringify({ tokens: { refresh_token: 'target-session' } }));
    await createProfile(context, 'codex', {
      name: 'same-name',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-source-openai',
      extras: { authMode: 'openai_auth' },
    });
    await activate(context, 'codex', 'same-name');
    const exported = await context.post('/api/transfer/export', { passphrase: 'portable-secret' });
    const envelope = await exported.json();

    const changed = await context.patch('/api/harnesses/codex/profiles/same-name', {
      extras: { authMode: 'bearer_token' },
    });
    expect(changed.status).toBe(200);
    await writeFile(authPath, JSON.stringify({ tokens: { refresh_token: 'target-session' } }));

    const preview = async (conflictPolicy: 'skip' | 'overwrite') => {
      const response = await context.post('/api/transfer/preview', {
        envelope,
        passphrase: 'portable-secret',
        conflictPolicy,
        restoreActive: true,
      });
      return (await response.json()) as TransferPreview;
    };
    expect((await preview('skip')).codexActivationAuthEffect).toBe('none');
    expect((await preview('overwrite')).codexActivationAuthEffect).toBe('openai-api-key');

    const skipped = await context.post('/api/transfer/import', {
      envelope,
      passphrase: 'portable-secret',
      conflictPolicy: 'skip',
      restoreActive: true,
      migrateCodexLoginCache: false,
    });
    expect(skipped.status).toBe(200);
    expect(JSON.parse(await readFile(authPath, 'utf8'))).toEqual({
      tokens: { refresh_token: 'target-session' },
    });

    const overwritten = await context.post('/api/transfer/import', {
      envelope,
      passphrase: 'portable-secret',
      conflictPolicy: 'overwrite',
      restoreActive: true,
    });
    expect(overwritten.status).toBe(200);
    expect(JSON.parse(await readFile(authPath, 'utf8'))).toMatchObject({
      tokens: { refresh_token: 'target-session' },
      OPENAI_API_KEY: 'sk-source-openai',
    });
  });

  test('exports secrets in a portable encrypted bundle and imports them again', async () => {
    const context = await createTestApp();
    await createProfile(context, 'claude', {
      name: 'portable',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-portable-secret',
      model: 'claude-sonnet-4-5',
      extras: { authVar: 'ANTHROPIC_AUTH_TOKEN' },
      overrides: { settings: '{"env":{"FROM_EXPORT":"1"}}\n' },
    });

    const exported = await context.post('/api/transfer/export', { passphrase: 'portable-secret' });
    expect(exported.status).toBe(200);
    const envelope = await exported.json();
    expect(JSON.stringify(envelope)).not.toContain('sk-portable-secret');

    const conflictPreview = await context.post('/api/transfer/preview', {
      envelope,
      passphrase: 'portable-secret',
    });
    expect(conflictPreview.status).toBe(200);
    expect(((await conflictPreview.json()) as TransferPreview).conflicts).toEqual([
      { harness: 'claude', name: 'portable' },
    ]);

    const wrongPassword = await context.post('/api/transfer/preview', {
      envelope,
      passphrase: 'wrong-password',
    });
    expect(wrongPassword.status).toBe(400);

    await context.del('/api/harnesses/claude/profiles/portable');
    const imported = await context.post('/api/transfer/import', {
      envelope,
      passphrase: 'portable-secret',
      conflictPolicy: 'skip',
      restoreActive: false,
    });
    expect(imported.status).toBe(200);
    expect(await imported.json()).toMatchObject({ imported: 1, overwritten: 0, skipped: 0 });

    expect((await activate(context, 'claude', 'portable')).status).toBe(200);
    expect(await readFile(claudeSettings(), 'utf8')).toContain('FROM_EXPORT');
    expect(await readFile(sandbox.data('env.sh'), 'utf8')).toContain(
      "ANTHROPIC_AUTH_TOKEN='sk-portable-secret'",
    );
  });

  test('inspects live target files with secrets redacted and never echoes raw invalid files', async () => {
    const context = await createTestApp();
    await createProfile(context, 'claude', {
      name: 'live-secret',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-never-echo-this-key',
      model: 'claude-sonnet-4-5',
      extras: { authVar: 'ANTHROPIC_AUTH_TOKEN' },
    });
    expect((await activate(context, 'claude', 'live-secret')).status).toBe(200);

    const inspected = await context.json<{
      targets: Array<{ key: string; status: string; content: string | null }>;
    }>('/api/harnesses/claude/targets');
    expect(inspected.targets).toHaveLength(1);
    expect(inspected.targets[0]?.status).toBe('present');
    expect(inspected.targets[0]?.content).toContain(
      '"ANTHROPIC_BASE_URL": "https://api.example.com/v1"',
    );
    expect(inspected.targets[0]?.content).toContain('"ANTHROPIC_AUTH_TOKEN": "[redacted]"');
    expect(JSON.stringify(inspected)).not.toContain('sk-never-echo-this-key');

    await writeFile(claudeSettings(), '{invalid json with sk-never-echo-this-key', 'utf8');
    const broken = await context.json<{
      targets: Array<{ key: string; status: string; content: string | null }>;
    }>('/api/harnesses/claude/targets');
    expect(broken.targets[0]?.status).toBe('invalid');
    expect(broken.targets[0]?.content).toBeNull();
    expect(JSON.stringify(broken)).not.toContain('sk-never-echo-this-key');
  });
});
