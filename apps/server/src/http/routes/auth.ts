import {
  changePasswordRequestSchema,
  ERROR_CODES,
  loginRequestSchema,
} from '@seaveyon/harness-switch-shared';
import { Hono } from 'hono';
import { deleteCookie, getCookie } from 'hono/cookie';
import { HttpError } from '../../common/errors';
import type { InstantiationService } from '../../di';
import { AUDIT_EVENTS, IAuditService } from '../../services/audit';
import { IAuthService, MIN_PASSWORD_LENGTH } from '../../services/auth';
import { IEnvironmentService } from '../../services/environment';
import { setSessionCookie } from '../session-cookie';
import { readJsonBody } from '../validate';

export function createAuthRoutes(services: InstantiationService): Hono {
  const app = new Hono();
  const auth = services.get(IAuthService);
  const environment = services.get(IEnvironmentService);
  const audit = services.get(IAuditService);

  app.post('/login', async (c) => {
    const body = await readJsonBody(c, loginRequestSchema);
    const locked = auth.lockout();
    if (locked) {
      audit.record(AUDIT_EVENTS.loginLocked, { retryAfterSeconds: locked.retryAfterSeconds });
      throw new HttpError(429, 'too many attempts', {
        code: ERROR_CODES.tooManyAttempts,
        params: { seconds: locked.retryAfterSeconds },
      });
    }
    const token = auth.login(body.password);
    if (!token) {
      // A wrong guess that also tripped the limiter is reported as the lockout, so the
      // caller learns to wait rather than retrying immediately into a 429.
      const tripped = auth.lockout();
      audit.record(AUDIT_EVENTS.loginFailed);
      if (tripped) {
        throw new HttpError(429, 'too many attempts', {
          code: ERROR_CODES.tooManyAttempts,
          params: { seconds: tripped.retryAfterSeconds },
        });
      }
      throw new HttpError(401, 'invalid password', { code: ERROR_CODES.invalidPassword });
    }
    setSessionCookie(c, environment, token, environment.sessionTtlMs / 1000);
    audit.record(AUDIT_EVENTS.loginSucceeded);
    return c.json({ authenticated: true, currentUser: environment.defaultUser.username });
  });

  app.post('/logout', (c) => {
    auth.logout(getCookie(c, environment.cookieName));
    deleteCookie(c, environment.cookieName, { path: '/' });
    audit.record(AUDIT_EVENTS.logout);
    return c.json({ ok: true });
  });

  /**
   * Mounted ahead of the session guard like the rest of `/auth`, so it validates its own
   * session. It deliberately does not renew: this endpoint only reports login state, and
   * the page load it serves always follows with guarded calls that renew through the
   * guard. A probe that extends sessions would blur what "idle" means.
   */
  app.get('/session', (c) => {
    const token = getCookie(c, environment.cookieName);
    if (!auth.isAuthenticated(token)) {
      throw new HttpError(401, 'authentication required', {
        code: ERROR_CODES.authenticationRequired,
      });
    }
    return c.json({ authenticated: true, currentUser: auth.userForToken(token)! });
  });

  /**
   * Rotates the shared web password.
   *
   * Guarded by the caller's own session *and* their current password. This route is
   * mounted ahead of the session guard like the rest of `/auth`, so it checks the session
   * itself — and renews through the same `touch` the guard uses: a rotation is real use,
   * and without it a session near its edge would survive the rotation only to expire
   * moments later.
   */
  app.post('/password', async (c) => {
    const token = getCookie(c, environment.cookieName);
    if (!auth.isAuthenticated(token)) {
      throw new HttpError(401, 'authentication required', {
        code: ERROR_CODES.authenticationRequired,
      });
    }
    // Renew before any of the failure paths below, and carry the result on the cookie
    // right away: a rejected rotation is still use, and a browser whose cookie dies
    // mid-attempt would log the operator out while the server session lives on.
    const renewedMaxAge = auth.touch(token);
    if (renewedMaxAge > 0 && token) {
      setSessionCookie(c, environment, token, renewedMaxAge);
    }
    const body = await readJsonBody(c, changePasswordRequestSchema);
    if (body.newPassword.length < MIN_PASSWORD_LENGTH) {
      throw new HttpError(400, 'password too short', {
        code: ERROR_CODES.passwordTooShort,
        params: { count: MIN_PASSWORD_LENGTH },
      });
    }
    if (body.newPassword === body.currentPassword) {
      throw new HttpError(400, 'password unchanged', { code: ERROR_CODES.passwordUnchanged });
    }
    const remainingSeconds = auth.changePassword(body.currentPassword, body.newPassword, token);
    if (remainingSeconds <= 0) {
      audit.record(AUDIT_EVENTS.passwordChangeRejected);
      throw new HttpError(403, 'current password rejected', {
        code: ERROR_CODES.passwordChangeRejected,
      });
    }
    audit.record(AUDIT_EVENTS.passwordChanged);
    // When touch already renewed, its cookie above carries the fresh window. Otherwise
    // the rotation kept the session at its original expiry, and the re-issue aligns
    // with that remaining time rather than a fresh window.
    if (renewedMaxAge <= 0) {
      setSessionCookie(c, environment, token!, remainingSeconds);
    }
    return c.json({ ok: true });
  });

  return app;
}
