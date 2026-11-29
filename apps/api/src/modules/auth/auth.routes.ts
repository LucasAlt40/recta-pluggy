import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { isTest } from '../../shared/config/env.js';
import { authMiddleware } from '../../shared/middleware/auth.middleware.js';
import { HOUSEHOLD } from '../../ledger/api-shape.js';
import { OWNER_ID } from '../users/users.routes.js';
import {
  OWNER,
  SESSION_COOKIE,
  checkPassword,
  createSession,
  getPasswordHash,
  msUntilNextAttempt,
  recordAttempt,
  revokeSession,
} from './auth.service.js';

const loginBodySchema = z.object({ password: z.string().min(1).max(512) });

function setSessionCookie(request: FastifyRequest, reply: FastifyReply, token: string, expiresAt: Date) {
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: request.protocol === 'https',
    path: '/',
    expires: expiresAt,
  });
}

/**
 * Logins run one at a time: the throttle reads the failure count before checking the password,
 * so parallel attempts would otherwise all pass the same check.
 */
let loginQueue: Promise<unknown> = Promise.resolve();
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = loginQueue.then(fn, fn);
  loginQueue = run.catch(() => undefined);
  return run;
}

const sessionPayload = (expiresAt: Date) => ({
  expiresAt: expiresAt.toISOString(),
  serverTime: new Date().toISOString(),
});

export async function authRoutes(app: FastifyInstance) {
  /**
   * POST /api/auth/login — exchanges the password for a session cookie.
   * Failures are throttled globally (see auth.service backoff).
   */
  app.post('/login', { config: { rateLimit: isTest ? false : { max: 30, timeWindow: 60_000 } } }, (request, reply) => serialized(async () => {
    const wait = await msUntilNextAttempt();
    if (wait > 0) {
      const retryAfter = Math.ceil(wait / 1000);
      reply.header('Retry-After', String(retryAfter));
      return reply.status(429).send({
        success: false,
        error: { code: 'LOGIN_THROTTLED', message: 'Muitas tentativas. Aguarde para tentar de novo.', retryAfter },
      });
    }

    if (!(await getPasswordHash())) {
      return reply.status(503).send({
        success: false,
        error: { code: 'PASSWORD_NOT_SET', message: 'Senha não configurada. Rode npm run set-password no servidor.' },
      });
    }

    const { password } = loginBodySchema.parse(request.body);
    const ok = await checkPassword(password);
    await recordAttempt(ok, request.ip);

    if (!ok) {
      request.log.warn({ ip: request.ip }, 'login failed');
      return reply.status(401).send({ success: false, error: { code: 'INVALID_PASSWORD', message: 'Senha incorreta.' } });
    }

    // A new login replaces the current session of this browser, if any.
    await revokeSession(request.cookies[SESSION_COOKIE]);
    const { token, session } = await createSession({ ip: request.ip, userAgent: request.headers['user-agent'] });
    setSessionCookie(request, reply, token, session.expiresAt);
    request.log.info('login succeeded');
    return reply.send({ success: true, data: sessionPayload(session.expiresAt) });
  }));

  /** POST /api/auth/logout — revokes the session and clears the cookie. */
  app.post('/logout', async (request, reply) => {
    await revokeSession(request.cookies[SESSION_COOKIE]);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return reply.send({ success: true });
  });

  /** GET /api/auth/session — expiry of the current session (401 when there is none). */
  app.get('/session', { preHandler: authMiddleware() }, async (request, reply) => {
    return reply.send({ success: true, data: sessionPayload(request.sessionExpiresAt!) });
  });

  /** GET /api/auth/me — the owner and the single household (kept for the current web app). */
  app.get('/me', { preHandler: authMiddleware() }, async (_request, reply) => {
    const epoch = new Date(0);
    return reply.send({
      success: true,
      data: {
        id: OWNER_ID,
        email: OWNER.email,
        firebaseUid: OWNER.uid,
        createdAt: epoch,
        households: [{ ...HOUSEHOLD, joinedAt: epoch, createdAt: epoch, updatedAt: epoch }],
      },
    });
  });
}
