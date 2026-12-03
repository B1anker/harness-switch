import { ERROR_CODES } from '@seaveyon/harness-switch-shared';
import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { HttpError } from '../common/errors';
import type { InstantiationService } from '../di';
import { IAuthService } from '../services/auth';
import { IEnvironmentService } from '../services/environment';
import { IFavoriteBackupService } from '../services/favorite-backup';
import { IUserService } from '../services/users';
import { setSessionCookie } from './session-cookie';

export function createOriginGuard(): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && c.req.method !== 'OPTIONS') {
      const origin = c.req.header('origin');
      if (origin) {
        const host = c.req.header('host');
        const allowed = [`http://${host}`, `https://${host}`];
        if (!allowed.includes(origin)) {
          throw new HttpError(403, 'cross-origin request denied', {
            code: ERROR_CODES.crossOriginDenied,
          });
        }
      }
    }
    await next();
  };
}

export function createAuthGuard(services: InstantiationService): MiddlewareHandler {
  const auth = services.get(IAuthService);
  const environment = services.get(IEnvironmentService);
  const users = services.get(IUserService);
  return async (c, next) => {
    const token = getCookie(c, environment.cookieName);
    if (!auth.isAuthenticated(token)) {
      throw new HttpError(401, 'authentication required', {
        code: ERROR_CODES.authenticationRequired,
      });
    }
    // The one renewal point: every guarded request passes through here, so use is what
    // keeps a session alive. The re-issued cookie carries the extended server-side
    // expiry to the browser; the persisted extension already survives a restart.
    const renewedMaxAge = auth.touch(token);
    if (renewedMaxAge > 0 && token) {
      setSessionCookie(c, environment, token, renewedMaxAge);
    }
    const username = auth.userForToken(token) ?? environment.defaultUser.username;
    const user = users.require(username);
    await environment.runAsUser(user, () => {
      services.get(IFavoriteBackupService).recover();
      return next();
    });
  };
}
