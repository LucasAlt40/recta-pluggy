import type { FastifyRequest, FastifyReply } from 'fastify';
import { UnauthorizedError } from '../errors/index.js';
import { OWNER, SESSION_COOKIE, findValidSession } from '../../modules/auth/auth.service.js';

/**
 * Authenticated user context injected into requests.
 * There is a single owner; `uid`/`email` are fixed (see OWNER) so the existing
 * user/household lookups keep working until M2 removes them.
 */
export interface AuthUser {
  uid: string;
  email: string;
  emailVerified: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthUser;
    sessionId?: string;
    sessionExpiresAt?: Date;
  }
}

/**
 * Requires a valid session cookie. The options argument is kept so existing call
 * sites (`authMiddleware()`, `authMiddleware({ requireEmailVerified: false })`) still compile.
 */
export function authMiddleware(_options: { requireEmailVerified?: boolean } = {}) {
  return async function authenticate(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
    // Already authenticated by the global /api hook in this request.
    if (request.sessionId) return;
    const session = await findValidSession(request.cookies?.[SESSION_COOKIE]);
    if (!session) {
      throw new UnauthorizedError('Session expired or missing');
    }
    request.sessionId = session.id;
    request.sessionExpiresAt = session.expiresAt;
    request.authUser = { ...OWNER };
  };
}

export function getAuthUser(request: FastifyRequest): AuthUser {
  if (!request.authUser) {
    throw new UnauthorizedError('Authentication required');
  }
  return request.authUser;
}
