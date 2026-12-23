import { afterEach, beforeEach, expect, test } from 'bun:test';
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { IAdapterRegistry } from '../src/services/adapters';
import {
  buildGatewayConfig,
  GATEWAY_SCRIPT_SOURCE,
} from '../src/services/adapters/claude-desktop-gateway-script';
import { desktopGatewayToken } from '../src/services/adapters/claude-desktop-models';
import { IDriftService } from '../src/services/drift';
import { createSandbox, createTestApp, expectMode, type Sandbox, type TestApp } from './support';

const HARNESS = 'claude-desktop';
const MODELS = ['kimi/k3.1-pro', 'glm-5.4', 'deepseek-v4-flash', 'gpt-6-astra'];
const ROUTE_ID = /^hsw-claude-route-[0-9a-f]{24}$/;
// Fast watchdog cadence for the lifecycle cases; production waits are minutes, not milliseconds.
const FAST_WATCH = {
  HSW_DESKTOP_GATEWAY_WATCH_INTERVAL_MS: '50',
  HSW_DESKTOP_GATEWAY_GRACE_MS: '200',
  HSW_DESKTOP_GATEWAY_IDLE_MS: '50',
};

type Answer = { status: number; body: Record<string, unknown> };
type HelperRun = { code: number | null; stdout: string; stderr: string };

type UpstreamRequest = {
  path: string;
  authorization: string | null;
  apiKey: string | null;
  beta: string | null;
  body: Record<string, unknown>;
};

let sandbox: Sandbox;
let gateway: { base: string; script: string; config: string };
let upstream: ReturnType<typeof startUpstream>;
let spawned: ChildProcess[];

beforeEach(async () => {
  upstream = startUpstream();
  const port = await freePort();
  sandbox = createSandbox('hsw-desktop-gateway', {
    env: (home) => ({
      CLAUDE_DESKTOP_3P_HOME: home('Claude-3p'),
      HSW_DESKTOP_GATEWAY_PORT: String(port),
    }),
  });
  const home = sandbox.home('Claude-3p', 'hsw-gateway');
  gateway = {
    base: `http://127.0.0.1:${port}`,
    script: join(home, 'gateway.mjs'),
    config: join(home, 'config.json'),
  };
  spawned = [];
});

afterEach(async () => {
  for (const child of spawned) {
    if (child.exitCode === null) {
      child.kill();
    }
  }
  // The gateway outlives the helper that started it, so a test has to retire it itself.
  await waitFor(async () => {
    if ((await health()) === undefined) {
      return true;
    }
    await fetch(gateway.base + '/__hsw_shutdown', { method: 'POST', headers: auth() }).catch(
      () => undefined,
    );
    return undefined;
  }, 10_000);
  upstream.stop();
  sandbox.dispose();
});

test('maps Desktop route IDs to upstream models and starts on demand through the helper', async () => {
  const app = await createTestApp();
  const profile = {
    baseUrl: `http://127.0.0.1:${upstream.port}/v1`,
    apiKey: 'test-upstream-key',
  };
  expect(
    (
      await app.post('/api/harnesses/claude-desktop/profiles', {
        name: 'mapped',
        model: MODELS[0],
        ...profile,
        extras: { models: MODELS.slice(1).join('\n') },
      })
    ).status,
  ).toBe(201);
  expect((await app.post('/api/harnesses/claude-desktop/profiles/mapped/activate')).status).toBe(
    200,
  );

  const targets = app.services.get(IAdapterRegistry).get(HARNESS).targets();
  const entryPath = targets.find(({ key }) => key === 'gatewayEntry')!.path;
  const entryText = readFileSync(entryPath, 'utf8');
  const entry = JSON.parse(entryText) as Record<string, unknown>;
  const routeIds = (entry.inferenceModels as Array<{ name: string }>).map(({ name }) => name);
  expect(entry).toMatchObject({
    inferenceProvider: 'gateway',
    inferenceCredentialKind: 'helper-script',
    inferenceGatewayBaseUrl: gateway.base,
    inferenceGatewayAuthScheme: 'bearer',
    inferenceGatewayAutoModeServerChecks: false,
    inferenceCredentialHelperArgs: [gateway.script, '--helper'],
    inferenceCredentialHelperTtlSec: 60,
    inferenceCredentialHelperTimeoutSec: 15,
    inferenceCredentialHelperSilentRefreshEnabled: true,
  });
  // The runtime is passed as the program and the script as an argument, so the script
  // needs no execute bit and the entry holds no upstream credential at all.
  expect(
    entry[
      process.platform === 'win32'
        ? 'inferenceCredentialHelperWindows'
        : 'inferenceCredentialHelper'
    ],
  ).toBe(process.execPath);
  expect(entry).not.toHaveProperty('inferenceGatewayApiKey');
  expect(entry).not.toHaveProperty('$schema');
  expect(entryText).not.toContain('test-upstream-key');
  expect(routeIds.every((id) => ROUTE_ID.test(id))).toBe(true);

  const config = JSON.parse(readFileSync(gateway.config, 'utf8'));
  expect(config).toEqual({
    version: 1,
    host: '127.0.0.1',
    port: Number(new URL(gateway.base).port),
    token: desktopGatewayToken(profile),
    upstreamBaseUrl: profile.baseUrl,
    upstreamApiKey: 'test-upstream-key',
    upstreamAuthScheme: 'bearer',
    routes: MODELS.map((upstreamModel) => ({
      id: expect.stringMatching(ROUTE_ID),
      upstream: upstreamModel,
      displayName: upstreamModel,
    })),
  });
  expect(readFileSync(gateway.script, 'utf8')).toBe(GATEWAY_SCRIPT_SOURCE);
  expectMode(gateway.config, 0o600);
  expectMode(gateway.script, 0o600);
  expect(app.services.get(IDriftService).inspect(HARNESS).status).toBe('in-sync');

  // What Claude Desktop sees: one bare token on stdout and nothing on stderr.
  const helper = await runHelper();
  expect(helper).toEqual({ code: 0, stdout: config.token + '\n', stderr: '' });

  expect((await fetch(gateway.base + '/v1/models')).status).toBe(401);
  const list = (await (await fetch(gateway.base + '/v1/models', { headers: auth() })).json()) as {
    data: Array<{
      id: string;
      display_name: string;
      anthropic_family_tier?: string;
      is_family_default?: boolean;
    }>;
  };
  expect(list.data.map(({ id, display_name }) => [id, display_name])).toEqual(
    MODELS.map((upstreamModel, index) => [routeIds[index], upstreamModel]),
  );
  expect(list.data[0]).toMatchObject({
    anthropic_family_tier: 'sonnet',
    is_family_default: true,
  });

  // The first event must arrive before the upstream sends the second one.
  let firstChunkAt = 0;
  const stream = await fetch(gateway.base + '/v1/messages?beta=true', {
    method: 'POST',
    headers: { ...auth(), 'anthropic-beta': 'x-test', 'content-type': 'application/json' },
    body: JSON.stringify({ model: routeIds[0], stream: true, max_tokens: 8 }),
  });
  expect(stream.headers.get('content-type')).toBe('text/event-stream');
  const reader = stream.body!.getReader();
  while (!(await reader.read()).done) {
    firstChunkAt ||= Date.now();
  }
  expect(upstream.lastEventAt()).toBeGreaterThan(0);
  expect(firstChunkAt).toBeLessThan(upstream.lastEventAt() - 100);

  for (const model of [
    ...routeIds.slice(1),
    `${routeIds[0]}[1m]`,
    'claude-haiku',
    'claude-sonnet-5',
  ]) {
    const response = await fetch(gateway.base + '/v1/messages', {
      method: 'POST',
      headers: {
        ...auth(),
        'anthropic-beta': 'context-1m-2025-08-07,dangerous-tool-use-2026-09-03',
      },
      body: JSON.stringify({
        model,
        stream: true,
        thinking: { type: 'enabled' },
        tools: [],
        safeguards: { user: 'tester', folders: ['/Users/tester'] },
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('message_stop');
  }
  expect(upstream.requests.map(({ body }) => body.model)).toEqual([
    MODELS[0],
    ...MODELS.slice(1),
    MODELS[0],
    MODELS[0],
    MODELS[0],
  ]);
  expect(upstream.requests[0]).toMatchObject({
    path: '/v1/messages?beta=true',
    authorization: 'Bearer test-upstream-key',
    apiKey: null,
    beta: 'x-test',
    body: { model: 'kimi/k3.1-pro', stream: true, max_tokens: 8 },
  });
  expect(upstream.requests[1]).toMatchObject({
    path: '/v1/messages',
    authorization: 'Bearer test-upstream-key',
    apiKey: null,
    beta: 'context-1m-2025-08-07',
    body: { model: 'glm-5.4', stream: true, thinking: { type: 'enabled' }, tools: [] },
  });
  expect(upstream.requests[1]!.body).not.toHaveProperty('safeguards');

  const unknown = await fetch(gateway.base + '/v1/messages', {
    method: 'POST',
    headers: auth(),
    body: JSON.stringify({ model: 'not-configured' }),
  });
  expect(unknown.status).toBe(400);
  expect(((await unknown.json()) as { error: { type: string } }).error.type).toBe(
    'invalid_request_error',
  );

  const counted = await fetch(gateway.base + '/v1/messages/count_tokens', {
    method: 'POST',
    headers: auth(),
    body: JSON.stringify({ model: routeIds[0], messages: [] }),
  });
  expect(counted.headers.get('request-id')).toBe('req_count_tokens');
  expect(await counted.json()).toEqual({ input_tokens: 7 });
  expect(upstream.requests.at(-1)).toMatchObject({
    path: '/v1/messages/count_tokens',
    body: { model: 'kimi/k3.1-pro', messages: [] },
  });

  const oversized = await fetch(gateway.base + '/v1/messages', {
    method: 'POST',
    headers: auth(),
    body: JSON.stringify({ model: routeIds[0], pad: 'x'.repeat(33 * 1024 * 1024) }),
  });
  expect(oversized.status).toBe(413);
  expect((await fetch(gateway.base + '/v1/other', { headers: auth() })).status).toBe(404);

  // A healthy gateway is reused: the second helper neither respawns it nor complains.
  const running = (await health())!.body.pid;
  expect(await runHelper()).toEqual({ code: 0, stdout: config.token + '\n', stderr: '' });
  expect((await health())!.body.pid).toBe(running);
}, 20_000);

test('follows profile edits from disk without a restart', async () => {
  const app = await activateMappedProfile();
  const first = JSON.parse(readFileSync(gateway.config, 'utf8'));
  await runHelper();
  const running = (await health())!.body.pid;

  // Editing the active profile rewrites config.json: new upstream, new key, new auth
  // header, and with the key a new gateway token.
  const other = startUpstream();
  const patched = await app.patch('/api/harnesses/claude-desktop/profiles/mapped', {
    baseUrl: `http://127.0.0.1:${other.port}/v1`,
    apiKey: 'rotated-upstream-key',
    extras: { authScheme: 'x-api-key', models: 'glm-5.4' },
  });
  expect(patched.status).toBe(200);
  const rotated = JSON.parse(readFileSync(gateway.config, 'utf8'));
  expect(rotated.token).not.toBe(first.token);
  expect((await health({ authorization: 'Bearer ' + first.token }))?.status).toBe(401);

  const reply = await fetch(gateway.base + '/v1/messages', {
    method: 'POST',
    headers: auth(),
    body: JSON.stringify({ model: 'claude-haiku' }),
  });
  expect(reply.status).toBe(200);
  expect(other.requests.at(-1)).toMatchObject({
    path: '/v1/messages',
    authorization: null,
    apiKey: 'rotated-upstream-key',
    body: { model: 'kimi/k3.1-pro' },
  });
  expect((await health())!.body.pid).toBe(running);
  expect(await runHelper()).toEqual({ code: 0, stdout: rotated.token + '\n', stderr: '' });
  other.stop();
}, 20_000);

test('retires itself once the process it was started for is gone', async () => {
  writeGatewayFiles();
  const client = startDummy();
  const server = runServe(
    process.execPath,
    gateway.script,
    ['--serve', '--watch-pid', String(client.pid)],
    FAST_WATCH,
  );
  await waitUntilReady();

  // Well past the grace period: a client that is still running keeps the gateway up.
  await sleep(600);
  expect((await health())?.status).toBe(200);

  client.kill('SIGKILL');
  await exited(client);
  expect(await settles(server.exited)).toBe(0);
  expect(await health()).toBeUndefined();
}, 15_000);

test('finishes a turn still in flight when its client goes away', async () => {
  writeGatewayFiles();
  const client = startDummy();
  const server = runServe(
    process.execPath,
    gateway.script,
    ['--serve', '--watch-pid', String(client.pid)],
    FAST_WATCH,
  );
  await waitUntilReady();

  const reply = fetch(gateway.base + '/v1/messages', {
    method: 'POST',
    headers: auth(),
    body: (async function* () {
      yield '{"model":"hsw-claude-route-watch","stream":true';
      await sleep(900);
      yield '}';
    })(),
  });
  await sleep(150);
  client.kill('SIGKILL');
  await exited(client);

  // The grace period has run out; only the upload in progress keeps the gateway alive.
  await sleep(500);
  expect((await health())?.status).toBe(200);
  expect((await reply).status).toBe(200);
  expect(await settles(server.exited)).toBe(0);
}, 15_000);

test('replaces a running gateway that still serves an older script', async () => {
  writeGatewayFiles();
  const outdated = join(dirname(gateway.script), 'outdated.mjs');
  const source = GATEWAY_SCRIPT_SOURCE.replace(
    'const SCRIPT_VERSION = 2;',
    'const SCRIPT_VERSION = 1;',
  );
  expect(source).not.toBe(GATEWAY_SCRIPT_SOURCE);
  writeFileSync(outdated, source);
  const old = runServe(process.execPath, outdated, ['--serve']);
  await waitUntilReady();
  expect((await health())!.body.scriptVersion).toBe(1);

  expect(await runHelper()).toEqual({ code: 0, stdout: token() + '\n', stderr: '' });
  expect((await health())!.body.scriptVersion).toBe(2);
  expect(await settles(old.exited)).toBe(0);
}, 15_000);

test('lets two helpers that start at once share one gateway', async () => {
  writeGatewayFiles();
  const runs = await Promise.all([runHelper(), runHelper()]);
  expect(runs).toEqual([
    { code: 0, stdout: token() + '\n', stderr: '' },
    { code: 0, stdout: token() + '\n', stderr: '' },
  ]);
  expect((await health())?.status).toBe(200);
}, 15_000);

test('fails the helper, without a token, when its configuration cannot be read', async () => {
  // The file under test is broken, so the token cannot come from it.
  const known = { authorization: 'Bearer watch-token' };
  writeGatewayFiles();
  writeFileSync(gateway.config, '{"version":1,"token":"watch-token"');
  const corrupt = await runHelper();
  expect(corrupt.code).toBe(1);
  expect(corrupt.stdout).toBe('');
  expect(corrupt.stderr).toContain('config.json');
  expect(corrupt.stderr).not.toContain('watch-token');
  expect(await health(known)).toBeUndefined();

  // A running gateway re-reads the file per request, so a broken one fails closed too.
  writeGatewayFiles();
  expect((await runHelper()).code).toBe(0);
  writeFileSync(gateway.config, 'not json');
  const reply = await fetch(gateway.base + '/v1/models', { headers: known });
  expect(reply.status).toBe(502);
  expect(await reply.text()).not.toContain('test-upstream-key');
  // Put back a readable file, or the gateway could not be asked to retire in afterEach.
  writeGatewayFiles();
}, 15_000);

const node = Bun.which('node');

test.skipIf(node === null)(
  'runs under Node as well as under Bun',
  async () => {
    writeGatewayFiles();
    runServe(node!, gateway.script, ['--serve']);
    await waitUntilReady();

    const response = await fetch(gateway.base + '/v1/messages', {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ model: 'hsw-claude-route-watch', stream: true }),
    });
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(await response.text()).toContain('message_stop');
    expect(upstream.requests.at(-1)).toMatchObject({
      path: '/v1/messages',
      authorization: 'Bearer test-upstream-key',
      body: { model: 'kimi/k3.1-pro', stream: true },
    });
  },
  15_000,
);

async function activateMappedProfile(): Promise<TestApp> {
  const app = await createTestApp();
  expect(
    (
      await app.post('/api/harnesses/claude-desktop/profiles', {
        name: 'mapped',
        model: MODELS[0],
        baseUrl: `http://127.0.0.1:${upstream.port}/v1`,
        apiKey: 'test-upstream-key',
      })
    ).status,
  ).toBe(201);
  expect((await app.post('/api/harnesses/claude-desktop/profiles/mapped/activate')).status).toBe(
    200,
  );
  return app;
}

/** Writes the two gateway files by hand, for cases that run the script without the app. */
function writeGatewayFiles(): void {
  mkdirSync(dirname(gateway.script), { recursive: true });
  writeFileSync(gateway.script, GATEWAY_SCRIPT_SOURCE);
  writeFileSync(
    gateway.config,
    JSON.stringify(
      buildGatewayConfig({
        port: Number(new URL(gateway.base).port),
        token: 'watch-token',
        baseUrl: `http://127.0.0.1:${upstream.port}/v1`,
        apiKey: 'test-upstream-key',
        authScheme: 'bearer',
        routes: [{ upstream: 'kimi/k3.1-pro', entry: { name: 'hsw-claude-route-watch' } }],
      }),
    ),
  );
}

/**
 * A stand-in for the Anthropic Messages relay behind the gateway, on a real loopback port
 * because the gateway is a separate process that the suite's fetch stub cannot reach.
 */
function startUpstream() {
  const requests: UpstreamRequest[] = [];
  const encode = new TextEncoder();
  let lastEventAt = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const body = (await request.json()) as Record<string, unknown>;
      requests.push({
        path: url.pathname + url.search,
        authorization: request.headers.get('authorization'),
        apiKey: request.headers.get('x-api-key'),
        beta: request.headers.get('anthropic-beta'),
        body,
      });
      if (url.pathname === '/v1/messages/count_tokens') {
        return Response.json(
          { input_tokens: 7 },
          { headers: { 'request-id': 'req_count_tokens' } },
        );
      }
      if (body.stream) {
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                encode.encode('event: message_start\ndata: {"type":"message_start"}\n\n'),
              );
              setTimeout(() => {
                lastEventAt = Date.now();
                controller.enqueue(
                  encode.encode('event: message_stop\ndata: {"type":"message_stop"}\n\n'),
                );
                controller.close();
              }, 250);
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      }
      return Response.json({ model: body.model });
    },
  });
  return {
    port: server.port!,
    requests,
    lastEventAt: () => lastEventAt,
    stop: () => server.stop(true),
  };
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

/** Empty when the file on disk is not a config, which some cases deliberately leave behind. */
function token(): string {
  try {
    return (JSON.parse(readFileSync(gateway.config, 'utf8')) as { token: string }).token;
  } catch {
    return '';
  }
}

function auth(expected = token()): Record<string, string> {
  return { authorization: 'Bearer ' + expected };
}

/** Undefined when nothing answers on the gateway port, which is how tests see it exit. */
async function health(headers: Record<string, string> = auth()): Promise<Answer | undefined> {
  try {
    const response = await fetch(gateway.base + '/__hsw_health', { headers });
    return { status: response.status, body: (await response.json()) as Answer['body'] };
  } catch {
    return undefined;
  }
}

async function waitUntilReady(): Promise<void> {
  expect(
    await waitFor(async () => ((await health())?.status === 200 ? true : undefined), 10_000),
  ).toBe(true);
}

/** Polls until `probe` returns a defined value or the deadline passes. */
async function waitFor<T>(
  probe: () => Promise<T | undefined>,
  timeoutMs: number,
): Promise<T | undefined> {
  const deadline = Date.now() + timeoutMs;
  do {
    const answer = await probe();
    if (answer !== undefined) {
      return answer;
    }
    await sleep(40);
  } while (Date.now() < deadline);
  return undefined;
}

function runHelper(): Promise<HelperRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [gateway.script, '--helper'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    collect(child, resolve, reject);
  });
}

function runServe(
  runtime: string,
  script: string,
  args: string[],
  env: Record<string, string> = {},
): { exited: Promise<number | null> } {
  const child = spawn(runtime, [script, ...args], {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, ...env },
  });
  spawned.push(child);
  return { exited: new Promise((resolve) => child.once('exit', (code) => resolve(code))) };
}

function startDummy(): ChildProcess {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  spawned.push(child);
  return child;
}

/** `close` rather than `exit`: the output pipes are complete only once they have ended. */
function collect(
  child: ChildProcess,
  resolve: (run: HelperRun) => void,
  reject: (error: Error) => void,
): void {
  let stdout = '';
  let stderr = '';
  child.stdout!.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
  child.stderr!.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
  const timer = setTimeout(() => {
    child.kill();
    reject(new Error('the helper did not exit'));
  }, 20_000);
  child.once('error', (error) => {
    clearTimeout(timer);
    reject(error);
  });
  child.once('close', (code) => {
    clearTimeout(timer);
    resolve({ code, stdout, stderr });
  });
}

function exited(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => child.once('exit', () => resolve()));
}

/** A process that never exits must fail the test, not hang it. */
async function settles(outcome: Promise<number | null>): Promise<number | null | string> {
  return Promise.race([outcome, sleep(10_000).then(() => 'still running')]);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
