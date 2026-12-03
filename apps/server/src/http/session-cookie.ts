import type { Context } from 'hono';
import { setCookie } from 'hono/cookie';
import type { IEnvironmentService } from '../services/environment';

/**
 * The one writer of the session cookie, so login, renewal and password rotation cannot
 * drift apart. `maxAgeSeconds` always mirrors the server-side session it names — the full
 * window on issue, the remaining time on renewal — and the attributes are fixed here so a
 * renewal can never widen them.
 */
export function setSessionCookie(
  c: Context,
  environment: IEnvironmentService,
  token: string,
  maxAgeSeconds: number,
): void {
  setCookie(c, environment.cookieName, token, {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    secure: isSecureRequest(c.req.url, c.req.header('x-forwarded-proto')),
    maxAge: maxAgeSeconds,
  });
}

/**
 * `secure` is set whenever the request itself arrived over TLS.
 *
 * Hard-coding it would break the documented loopback and SSH-tunnel setups, where the
 * browser talks plain HTTP to 127.0.0.1 and would silently drop a `secure` cookie. Any
 * deployment that does terminate TLS gets the flag without configuration.
 */
function isSecureRequest(url: string, forwardedProto: string | undefined): boolean {
  if (forwardedProto) {
    return forwardedProto.split(',')[0]!.trim().toLowerCase() === 'https';
  }
  return url.startsWith('https://');
}
