import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { daemonDataDir, daemonize } from '../daemon';
import { CliError } from './args';
import { cliText, resolveCliLanguage } from './i18n';

export type ApiErrorPayload = {
  msg?: unknown;
  code?: unknown;
  data?: unknown;
};

/**
 * Thin client over the local Web API. The CLI logs in with the password stored in
 * `web_password` (created by the first daemon start), so every command reuses the
 * server's business logic instead of duplicating it.
 */
export class CliClient {
  private cookie = '';
  session(): string {
    return this.cookie;
  }
  useSession(cookie: string): void {
    this.cookie = cookie;
  }

  constructor(
    private readonly baseUrl: string,
    private readonly password: string,
  ) {}

  async login(): Promise<void> {
    const response = await this.fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: this.password }),
    });
    const setCookie = response.headers.get('set-cookie') ?? '';
    const match = /hsw_session=([^;]+)/.exec(setCookie);
    if (!response.ok || !match) {
      if (response.ok) {
        throw new CliError(cliText('cli.error.loginNoSession'));
      }
      const error = await responseError(response);
      throw new CliError(cliText('cli.error.loginFailed', { reason: error.message }), error);
    }
    this.cookie = match[1]!;
  }

  async logout(): Promise<void> {
    if (!this.cookie) {
      return;
    }
    try {
      await this.request('POST', '/api/auth/logout');
    } finally {
      this.cookie = '';
    }
  }

  async get(path: string): Promise<unknown> {
    return this.request('GET', path);
  }

  async post(path: string, body?: unknown): Promise<unknown> {
    return this.request('POST', path, body);
  }

  async delete(path: string): Promise<unknown> {
    return this.request('DELETE', path);
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const response = await this.fetch(path, {
      method,
      headers: {
        Cookie: `hsw_session=${this.cookie}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const payload = (await response.json().catch(() => null)) as ApiErrorPayload | null;
    if (!response.ok) {
      const params = payload ? messageParams(payload) : undefined;
      throw new CliError(
        typeof payload?.msg === 'string'
          ? payload.msg
          : cliText('cli.error.requestFailed', { status: response.status }),
        {
          status: response.status,
          ...(payload && typeof payload.code === 'string' ? { code: payload.code } : {}),
          ...(params ? { params } : {}),
        },
      );
    }
    return payload;
  }

  private async fetch(path: string, init: RequestInit): Promise<Response> {
    // The server resolves its `msg` against this header, so an error surfaces in the same
    // language as the CLI's own prose rather than always in the server default.
    const headers = new Headers(init.headers);
    headers.set('Accept-Language', resolveCliLanguage());
    try {
      return await fetch(`${this.baseUrl}${path}`, { ...init, headers });
    } catch {
      // Offering `--start-daemon` to someone who just passed it, and whose `HSW_URL`
      // kept it from applying, would read as the flag being broken.
      throw new CliError(
        cliText(
          canStartService() ? 'cli.error.serviceUnreachable' : 'cli.error.serviceUnreachableAtUrl',
          {
            url: this.baseUrl,
          },
        ),
      );
    }
  }
}

export function resolveBaseUrl(): string {
  return process.env.HSW_URL || `http://127.0.0.1:${process.env.PORT || 8787}`;
}

/**
 * Whether this process may start the service it addresses. With `HSW_URL` set it is
 * addressing an endpoint it did not choose — typically a tunnel to another machine —
 * and it has no way to launch that.
 */
export function canStartService(): boolean {
  return process.env.HSW_URL === undefined;
}

export type ConnectOptions = {
  /** Start the local service first when it is not answering. Off unless asked for. */
  autostart?: boolean;
  /** Keeps the daemon's startup lines off stdout, for a command that prints JSON there. */
  quiet?: boolean;
  /** Test seams. A real run takes all four from the environment. */
  baseUrl?: string;
  /** Whether this process may start the service at all; see {@link connect}. */
  startable?: boolean;
  isRunning?: (baseUrl: string) => Promise<boolean>;
  startDaemon?: (options: { quiet: boolean }) => Promise<number>;
};

/**
 * Logs in to the local service for one command, starting it first when asked to and
 * it is not answering.
 *
 * Starting is opt-in. A read-only command that quietly leaves a server running behind
 * it is a surprise — more so when that server would run as root — so the default stays
 * what it was: fail, and say how to start the service.
 *
 * And it is only ever this machine's own service that gets started. With `HSW_URL`
 * set the CLI is addressing an endpoint it did not choose, typically a tunnel to
 * another machine, and it has no way to launch that.
 */
export async function connect(options: ConnectOptions = {}): Promise<CliClient> {
  const baseUrl = options.baseUrl ?? resolveBaseUrl();
  if (options.autostart && (options.startable ?? canStartService())) {
    const running = options.isRunning ?? serviceIsRunning;
    if (!(await running(baseUrl))) {
      const start = options.startDaemon ?? daemonize;
      if ((await start({ quiet: options.quiet === true })) !== 0) {
        throw new CliError(cliText('cli.error.daemonStartFailed'));
      }
    }
  }
  const client = new CliClient(baseUrl, readWebPassword());
  await client.login();
  return client;
}

/** Whether anything at all answers on the service's unauthenticated health route. */
export async function serviceIsRunning(baseUrl: string): Promise<boolean> {
  try {
    // Not followed: a redirect here means something else has the port, and the login
    // that follows reports that in its own words.
    await fetch(`${baseUrl}/healthz`, { redirect: 'manual', signal: AbortSignal.timeout(2_000) });
    return true;
  } catch {
    return false;
  }
}

export function readWebPassword(): string {
  const file = join(daemonDataDir(), 'web_password');
  try {
    return readFileSync(file, 'utf8').trim();
  } catch {
    throw new CliError(
      cliText(
        canStartService() ? 'cli.error.passwordFileMissing' : 'cli.error.passwordFileMissingAtUrl',
        {
          file,
        },
      ),
    );
  }
}

async function responseError(response: Response): Promise<{
  message: string;
  status: number;
  code?: string;
  params?: Record<string, string | number | boolean>;
}> {
  try {
    const payload = (await response.json()) as ApiErrorPayload;
    const params = messageParams(payload);
    return {
      message: typeof payload.msg === 'string' ? payload.msg : `HTTP ${response.status}`,
      status: response.status,
      ...(typeof payload.code === 'string' ? { code: payload.code } : {}),
      ...(params ? { params } : {}),
    };
  } catch {
    return { message: `HTTP ${response.status}`, status: response.status };
  }
}

function messageParams(
  payload: ApiErrorPayload,
): Record<string, string | number | boolean> | undefined {
  return isMessageParams(payload.data) ? payload.data : undefined;
}

function isMessageParams(value: unknown): value is Record<string, string | number | boolean> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every(
      (item) => typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean',
    )
  );
}
