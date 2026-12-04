import type { ClaudeDesktopAuthScheme } from './claude-desktop-models';

/**
 * The gateway harness-switch writes into Claude Desktop's own config directory
 * (`Claude-3p/hsw-gateway/`), as the script and the `config.json` beside it.
 *
 * Claude Desktop only accepts model IDs that read as Claude's own, so a profile naming
 * anything else (Kimi, GLM, GPT, …) reaches those models through a loopback gateway that
 * maps Desktop-facing route IDs back to the upstream IDs and forwards Anthropic Messages
 * traffic. Desktop starts it on demand through its credential helper and the script
 * retires itself once Desktop is gone, so harness-switch itself never has to stay up to
 * carry model traffic.
 *
 * The script is embedded as a string because it has to remain one self-contained file
 * running under whichever runtime harness-switch was started with, with nothing installed
 * but Node built-ins. It cannot share code with the rest of the server for the same
 * reason, and being a `String.raw` template it uses neither backticks nor interpolation.
 */
export const GATEWAY_SCRIPT_SOURCE = String.raw`// harness-switch Claude Desktop gateway.
//
// Lives at <Claude-3p>/hsw-gateway/gateway.mjs next to config.json. Claude Desktop runs
// '--helper' as its credential helper whenever it needs the gateway's token, which is
// what starts the gateway. Node and Bun built-ins only: it has to run under whichever
// runtime harness-switch itself was started with, with nothing else installed.
//
//   gateway.mjs --helper                 print the gateway token, starting the gateway if needed
//   gateway.mjs --serve [--watch-pid N]  serve until the watched client is gone
//
// Nothing is ever logged: requests carry prompts and config.json holds the upstream key.
import { spawn } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Bump on every change a running gateway must pick up: the helper restarts any gateway
// reporting a different version.
const SCRIPT_VERSION = 2;

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const CONFIG_PATH = join(dirname(SCRIPT_PATH), 'config.json');
const HEALTH_PATH = '/__hsw_health';
const SHUTDOWN_PATH = '/__hsw_shutdown';
const MODELS_PATH = '/v1/models';
// count_tokens takes the same body as messages, so it gets the same model rewrite.
const POST_PATHS = ['/v1/messages', '/v1/messages/count_tokens'];
// Claude Code asks for a built-in tier while initializing and for background requests.
const TIER_NAMES = ['haiku', 'sonnet', 'opus', 'fable', 'mythos'];
const FORWARDED_HEADERS = ['anthropic-version', 'anthropic-beta', 'accept'];
const RESPONSE_HEADERS = [
  'content-type',
  'content-encoding',
  'request-id',
  'x-request-id',
  'retry-after',
  'x-should-retry',
];
const MAX_BODY_BYTES = 32 * 1024 * 1024;
const HELPER_PROBE_TIMEOUT_MS = 300;
const HELPER_START_TIMEOUT_MS = 5000;
const HELPER_POLL_MS = 40;
const LOST_RACE_GRACE_MS = 1000;
const DRAIN_MS = 5000;
// The gateway outlives the helper that started it, so it has to retire itself. A watched
// pid gets a grace period in case the user is only restarting Claude Desktop; after that
// the gateway goes once nothing has touched it for longer than Desktop's helper TTL,
// because a Desktop that still needs it asks its helper for a token at least that often.
const WATCH_INTERVAL_MS = milliseconds('HSW_DESKTOP_GATEWAY_WATCH_INTERVAL_MS', 15000);
const WATCH_GRACE_MS = milliseconds('HSW_DESKTOP_GATEWAY_GRACE_MS', 10000);
const IDLE_MS = milliseconds('HSW_DESKTOP_GATEWAY_IDLE_MS', 90000);

class GatewayError extends Error {
  constructor(status, type, message, close = false) {
    super(message);
    this.status = status;
    this.type = type;
    // The unread rest of an oversized body would corrupt the next request on this socket.
    this.close = close;
  }
}

const [mode, flag, value] = process.argv.slice(2);

if (mode === '--helper') {
  helper()
    .then((result) => {
      if (result.token !== undefined) {
        // Desktop reads stdout as the credential: one bare token and nothing else.
        process.stdout.write(result.token + '\n');
      } else {
        // A non-empty stderr marks the credential as Warning even on success, so only
        // a failed run explains itself, and never with anything from the config.
        process.stderr.write('hsw-gateway: ' + result.error + '\n');
        process.exitCode = 1;
      }
    })
    .catch(() => {
      process.stderr.write('hsw-gateway: the helper could not run.\n');
      process.exitCode = 1;
    })
    .finally(() => {
      // The gateway was started detached, so an exit should come on its own; this only
      // bounds the wait should a handle linger.
      setTimeout(() => process.exit(process.exitCode ?? 0), 1000).unref();
    });
} else if (mode === '--serve') {
  serve(flag === '--watch-pid' ? Number(value) : 0);
} else {
  process.stderr.write('usage: gateway.mjs --helper | --serve [--watch-pid <pid>]\n');
  process.exitCode = 2;
}

function milliseconds(name, fallback) {
  const configured = Number(process.env[name]);
  return Number.isInteger(configured) && configured > 0 ? configured : fallback;
}

async function helper() {
  const config = readConfig();
  if (!config) {
    return {
      error: 'config.json is missing or invalid. Re-activate the profile in harness-switch.',
    };
  }
  // Desktop spawns the helper directly, so the parent is the process to outlive.
  const watchPid = process.ppid;
  const probe = () =>
    exchange('GET', watchPid > 1 ? HEALTH_PATH + '?pid=' + watchPid : HEALTH_PATH, config);
  const current = (answer) =>
    answer?.status === 200 && answer.json?.scriptVersion === SCRIPT_VERSION;

  let answer = await probe();
  if (current(answer)) {
    return { token: config.token };
  }
  // A gateway running an older script holds the port, or is still draining for one: let
  // it finish, then take over. Anything else answering is not ours and gets no shutdown.
  const ours =
    (answer?.status === 200 && typeof answer.json?.scriptVersion === 'number') ||
    (answer?.status === 503 && answer.json?.error?.type === 'api_error');
  if (ours) {
    const reply = await exchange('POST', SHUTDOWN_PATH, config);
    if (reply?.status === 200) {
      await until(async () => (await probe()) === undefined, DRAIN_MS + HELPER_START_TIMEOUT_MS);
    }
  }
  let deadline = Date.now() + HELPER_START_TIMEOUT_MS;
  startGateway(config.port, watchPid).once('exit', () => {
    // A serve process that already gave up leaves nothing to wait for, beyond the moment
    // a rival that won the port instead might come up.
    deadline = Math.min(deadline, Date.now() + LOST_RACE_GRACE_MS);
  });
  while (Date.now() < deadline) {
    await delay(HELPER_POLL_MS);
    answer = await probe();
    if (current(answer)) {
      return { token: config.token };
    }
  }
  return {
    error:
      'The local gateway did not start on 127.0.0.1:' +
      config.port +
      '. Check that nothing else is listening on that port.',
  };
}

function startGateway(port, watchPid) {
  const args = [SCRIPT_PATH, '--serve'];
  if (watchPid > 1) {
    args.push('--watch-pid', String(watchPid));
  }
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  // The gateway owns the rest of its lifetime; failing to start shows up as a failed poll.
  child.on('error', () => {});
  child.unref();
  return child;
}

function serve(watchPid) {
  const config = readConfig();
  if (!config) {
    process.stderr.write('hsw-gateway: config.json is missing or invalid.\n');
    process.exitCode = 1;
    return;
  }
  const state = {
    watched: new Set(),
    unwatchedSince: 0,
    lastActivity: Date.now(),
    active: 0,
    shuttingDown: false,
    stopping: false,
    server: undefined,
    timer: undefined,
  };
  if (Number.isInteger(watchPid) && watchPid > 1) {
    state.watched.add(watchPid);
  }
  const server = createServer((request, response) => {
    void handle(request, response, state);
  });
  state.server = server;
  // Small SSE events must not wait on Nagle's acknowledgement heuristics.
  server.on('connection', (socket) => socket.setNoDelay(true));
  server.on('error', (error) => {
    // Two helpers can race to start one gateway; the loser has nothing left to do.
    process.exit(error.code === 'EADDRINUSE' ? 0 : 1);
  });
  server.listen(config.port, config.host, () => {
    state.timer = setInterval(() => watch(state), WATCH_INTERVAL_MS);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => stop(state));
  }
}

async function handle(request, response, state) {
  try {
    await dispatch(request, response, state);
  } catch (error) {
    if (response.headersSent || response.destroyed) {
      response.destroy();
      return;
    }
    const failure =
      error instanceof GatewayError
        ? error
        : new GatewayError(500, 'api_error', 'The gateway could not handle the request.');
    sendJson(
      response,
      failure.status,
      failureBody(failure.type, failure.message),
      failure.close ? { connection: 'close' } : {},
    );
  }
}

async function dispatch(request, response, state) {
  if (!['127.0.0.1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress)) {
    throw new GatewayError(403, 'authentication_error', 'Only local connections are accepted.');
  }
  // Re-read on every request, so switching profiles or rotating a key in harness-switch
  // applies to a running gateway without a restart.
  const config = readConfig();
  if (!config) {
    throw new GatewayError(
      502,
      'api_error',
      'The gateway configuration is missing or invalid. Re-activate the Claude Desktop profile.',
    );
  }
  if (!authorized(request, config.token)) {
    throw new GatewayError(401, 'authentication_error', 'Invalid local gateway credential.');
  }
  const url = parseUrl(request);
  if (request.method === 'GET' && url.pathname === HEALTH_PATH) {
    return health(response, state, url);
  }
  if (request.method === 'POST' && url.pathname === SHUTDOWN_PATH) {
    state.shuttingDown = true;
    stop(state);
    return sendJson(response, 200, { ok: true }, { connection: 'close' });
  }
  if (state.shuttingDown) {
    throw new GatewayError(503, 'api_error', 'The gateway is shutting down.');
  }
  state.lastActivity = Date.now();
  if (request.method === 'GET' && url.pathname === MODELS_PATH) {
    const { routes } = config;
    return sendJson(response, 200, {
      data: routes.map((route, index) => ({
        type: 'model',
        id: route.id,
        display_name: route.displayName,
        created_at: '2026-01-01T00:00:00Z',
        ...(index === 0 ? { anthropic_family_tier: 'sonnet', is_family_default: true } : {}),
      })),
      has_more: false,
      first_id: routes[0].id,
      last_id: routes[routes.length - 1].id,
    });
  }
  if (request.method === 'POST' && POST_PATHS.includes(url.pathname)) {
    // Counted from arrival: a body still being uploaded is as much in flight as a stream.
    state.active += 1;
    response.once('close', () => {
      state.active -= 1;
    });
    return forward(request, response, state, config, url);
  }
  throw new GatewayError(404, 'not_found_error', 'Unknown gateway endpoint.');
}

function parseUrl(request) {
  try {
    return new URL(request.url, 'http://127.0.0.1');
  } catch {
    throw new GatewayError(400, 'invalid_request_error', 'Malformed request URL.');
  }
}

function health(response, state, url) {
  const pid = Number(url.searchParams.get('pid'));
  if (Number.isInteger(pid) && pid > 1) {
    state.watched.add(pid);
  }
  state.lastActivity = Date.now();
  return sendJson(response, 200, { ok: true, pid: process.pid, scriptVersion: SCRIPT_VERSION });
}

async function forward(request, response, state, config, url) {
  const payload = rewrite(await readBody(request), config.routes);
  const upstream = upstreamUrl(config.upstreamBaseUrl, url, config.port);
  const headers = upstreamHeaders(request, config, payload);
  const transport = upstream.protocol === 'https:' ? httpsRequest : httpRequest;

  let outgoing;
  try {
    outgoing = transport(upstream, { method: 'POST', agent: false, headers }, (reply) => {
      reply.once('error', () => response.destroy());
      response.writeHead(reply.statusCode ?? 502, responseHeaders(reply));
      reply.pipe(response);
    });
  } catch {
    throw new GatewayError(502, 'api_error', 'The upstream gateway could not be reached.');
  }
  outgoing.once('error', () => {
    if (response.headersSent) {
      response.destroy();
    } else {
      sendJson(
        response,
        502,
        failureBody('api_error', 'The upstream gateway could not be reached.'),
      );
    }
  });
  outgoing.once('socket', (socket) => socket.setNoDelay(true));
  response.once('close', () => {
    // Desktop gave up on the turn or quit: stop the upstream from finishing the work.
    if (!response.writableFinished) {
      outgoing.destroy();
    }
  });
  outgoing.end(payload);
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      if (size <= MAX_BODY_BYTES) {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          reject(
            new GatewayError(413, 'invalid_request_error', 'Request body is too large.', true),
          );
        } else {
          chunks.push(chunk);
        }
      }
    });
    request.on('end', () => {
      if (size <= MAX_BODY_BYTES) {
        resolve(Buffer.concat(chunks));
      }
    });
    request.on('error', reject);
  });
}

function rewrite(raw, routes) {
  let body;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new GatewayError(400, 'invalid_request_error', 'Expected a JSON message request.');
  }
  if (!isRecord(body) || typeof body.model !== 'string' || !body.model) {
    throw new GatewayError(
      400,
      'invalid_request_error',
      'Expected a message request with a model.',
    );
  }
  // Desktop marks a 1M-context model with a suffix the upstream does not know.
  const requested = body.model.replace(/\[1m\]$/i, '');
  const model = resolveModel(requested, routes);
  if (!model) {
    throw new GatewayError(
      400,
      'invalid_request_error',
      'Model is not configured for this gateway.',
    );
  }
  // Non-Claude upstreams do not run Anthropic's server-side Auto mode classifier and may
  // reject unknown top-level 'safeguards' payloads with 400/422/500.
  const { safeguards: _safeguards, ...forwarded } = body;
  return Buffer.from(JSON.stringify({ ...forwarded, model }));
}

function resolveModel(requested, routes) {
  const exact = routes.find((route) => route.id === requested);
  if (exact) {
    return exact.upstream;
  }
  const tier = resolveTier(requested);
  if (!tier) {
    return undefined;
  }
  const preferred = routes.find((route) => route.upstream.toLowerCase().includes(tier));
  return preferred ? preferred.upstream : routes[0].upstream;
}

function resolveTier(requested) {
  const lower = requested.toLowerCase();
  if (TIER_NAMES.includes(lower)) {
    return lower;
  }
  // Built-in safety checks and subagents send versioned Claude IDs (e.g. claude-sonnet-5).
  if (!lower.includes('claude')) {
    return undefined;
  }
  return TIER_NAMES.find((tier) => lower.includes(tier));
}

function upstreamUrl(baseUrl, url, port) {
  let target;
  try {
    target = new URL(baseUrl);
  } catch {
    throw new GatewayError(502, 'api_error', 'Invalid upstream gateway address.');
  }
  const loopback =
    ['localhost', '0.0.0.0', '[::1]', '::ffff:127.0.0.1'].includes(target.hostname) ||
    target.hostname.startsWith('127.');
  const upstreamPort = Number(target.port || (target.protocol === 'https:' ? 443 : 80));
  // Forwarding to itself would loop until the request body limit stops it.
  if (!['http:', 'https:'].includes(target.protocol) || (loopback && upstreamPort === port)) {
    throw new GatewayError(502, 'api_error', 'Invalid upstream gateway address.');
  }
  // Base URLs are given with or without the /v1 suffix; both name the same Anthropic root.
  target.pathname = target.pathname.replace(/\/+$/, '').replace(/\/v1$/i, '') + url.pathname;
  target.search = url.search;
  return target;
}

function upstreamHeaders(request, config, payload) {
  const headers = {
    'content-type': 'application/json',
    'content-length': String(payload.length),
    // The response is piped as-is, so it must arrive uncompressed.
    'accept-encoding': 'identity',
  };
  for (const name of FORWARDED_HEADERS) {
    const raw = request.headers[name];
    if (!raw) {
      continue;
    }
    const joined = Array.isArray(raw) ? raw.join(', ') : raw;
    if (name === 'anthropic-beta') {
      const filtered = joined
        .split(',')
        .map((token) => token.trim())
        .filter((token) => token && !/^dangerous-tool-use-/i.test(token))
        .join(',');
      if (filtered) {
        headers[name] = filtered;
      }
    } else {
      headers[name] = joined;
    }
  }
  if (config.upstreamAuthScheme === 'x-api-key') {
    headers['x-api-key'] = config.upstreamApiKey;
  } else {
    headers.authorization = 'Bearer ' + config.upstreamApiKey;
  }
  return headers;
}

function responseHeaders(reply) {
  const headers = {};
  for (const name of RESPONSE_HEADERS) {
    const value = reply.headers[name];
    if (value) {
      headers[name] = Array.isArray(value) ? value.join(', ') : value;
    }
  }
  return headers;
}

function authorized(request, token) {
  const header = request.headers.authorization;
  if (typeof header !== 'string' || !/^Bearer /i.test(header)) {
    return false;
  }
  const supplied = Buffer.from(header.slice(7));
  const expected = Buffer.from(token);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function readConfig() {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) {
    return undefined;
  }
  const valid =
    parsed.version === 1 &&
    parsed.host === '127.0.0.1' &&
    Number.isInteger(parsed.port) &&
    parsed.port >= 1 &&
    parsed.port <= 65535 &&
    isText(parsed.token) &&
    isText(parsed.upstreamBaseUrl) &&
    isText(parsed.upstreamApiKey) &&
    (parsed.upstreamAuthScheme === 'bearer' || parsed.upstreamAuthScheme === 'x-api-key') &&
    Array.isArray(parsed.routes) &&
    parsed.routes.length > 0 &&
    parsed.routes.every(
      (route) =>
        isRecord(route) && isText(route.id) && isText(route.upstream) && isText(route.displayName),
    );
  return valid ? parsed : undefined;
}

function watch(state) {
  for (const pid of state.watched) {
    if (!isRunning(pid)) {
      state.watched.delete(pid);
    }
  }
  if (state.watched.size > 0) {
    state.unwatchedSince = 0;
    return;
  }
  state.unwatchedSince ||= Date.now();
  if (Date.now() - state.unwatchedSince >= WATCH_GRACE_MS && !inUse(state)) {
    stop(state);
  }
}

function inUse(state) {
  // A turn still streaming, or a helper that has just checked in, still needs this process.
  return state.active > 0 || Date.now() - state.lastActivity < IDLE_MS;
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the pid exists but belongs to another account.
    return error.code === 'EPERM';
  }
}

function stop(state) {
  if (state.stopping) {
    return;
  }
  state.stopping = true;
  state.shuttingDown = true;
  clearInterval(state.timer);
  state.server.close(() => process.exit(0));
  if (typeof state.server.closeIdleConnections === 'function') {
    state.server.closeIdleConnections();
  }
  // A stream that never ends must not keep a retired gateway alive.
  setTimeout(() => process.exit(0), DRAIN_MS).unref();
}

function exchange(method, path, config) {
  return new Promise((resolve) => {
    const request = httpRequest(
      {
        host: config.host,
        port: config.port,
        method,
        path,
        agent: false,
        headers: { authorization: 'Bearer ' + config.token },
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          body += chunk;
        });
        response.on('error', () => resolve(undefined));
        response.on('end', () => {
          let json;
          try {
            json = JSON.parse(body);
          } catch {
            json = undefined;
          }
          resolve({ status: response.statusCode, json });
        });
      },
    );
    request.setTimeout(HELPER_PROBE_TIMEOUT_MS, () => request.destroy());
    request.on('error', () => resolve(undefined));
    request.end();
  });
}

async function until(condition, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !(await condition())) {
    await delay(HELPER_POLL_MS);
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function failureBody(type, message) {
  // The native Anthropic error contract, so Desktop can display gateway failures.
  return { type: 'error', error: { type, message } };
}

function sendJson(response, status, value, extraHeaders = {}) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  response.end(body);
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value) {
  return typeof value === 'string' && value.length > 0;
}
`;

/** Directory under the Claude Desktop config home holding the gateway's two files. */
export const GATEWAY_DIRECTORY = 'hsw-gateway';

/** One Desktop-facing route ID and the upstream model it stands for. */
export type DesktopGatewayRoute = {
  id: string;
  upstream: string;
  displayName: string;
};

/** Contents of `hsw-gateway/config.json`, which the gateway re-reads on every request. */
export type DesktopGatewayConfig = {
  version: 1;
  host: '127.0.0.1';
  port: number;
  token: string;
  upstreamBaseUrl: string;
  upstreamApiKey: string;
  upstreamAuthScheme: ClaudeDesktopAuthScheme;
  routes: DesktopGatewayRoute[];
};

export function buildGatewayConfig(input: {
  port: number;
  token: string;
  baseUrl: string;
  apiKey: string;
  authScheme: ClaudeDesktopAuthScheme;
  routes: ReadonlyArray<{ upstream: string; entry: { name: string; labelOverride?: string } }>;
}): DesktopGatewayConfig {
  return {
    version: 1,
    host: '127.0.0.1',
    port: input.port,
    token: input.token,
    upstreamBaseUrl: input.baseUrl,
    upstreamApiKey: input.apiKey,
    upstreamAuthScheme: input.authScheme,
    routes: input.routes.map(({ entry, upstream }) => ({
      id: entry.name,
      upstream,
      displayName: entry.labelOverride ?? upstream,
    })),
  };
}
