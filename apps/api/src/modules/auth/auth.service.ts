import { createHash, randomBytes } from 'node:crypto';
import { prisma } from '../../shared/db/prisma.js';
import { env } from '../../shared/config/env.js';
import { hashPassword, verifyPassword } from './password.js';

export const PASSWORD_SETTING_KEY = 'password_hash';
export const SESSION_COOKIE = 'recta_session';

/** Fixed identity of the single owner. Kept until the user/household tables go away (M2). */
export const OWNER = { uid: 'local-owner', email: 'owner@recta.local', emailVerified: true } as const;

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export function sessionTtlMs(): number {
  return env.SESSION_TTL_MINUTES * 60_000;
}

// ---------------------------------------------------------------------------
// Password
// ---------------------------------------------------------------------------

export async function getPasswordHash(): Promise<string | null> {
  const row = await prisma.appSetting.findUnique({ where: { key: PASSWORD_SETTING_KEY } });
  return row?.value ?? null;
}

/** Sets the password and revokes every open session. */
export async function setPassword(password: string): Promise<void> {
  const value = await hashPassword(password);
  await prisma.$transaction([
    prisma.appSetting.upsert({
      where: { key: PASSWORD_SETTING_KEY },
      create: { key: PASSWORD_SETTING_KEY, value },
      update: { value },
    }),
    prisma.session.updateMany({ where: { revokedAt: null }, data: { revokedAt: new Date() } }),
  ]);
}

export async function checkPassword(password: string): Promise<boolean> {
  const stored = await getPasswordHash();
  if (!stored) return false;
  return verifyPassword(password, stored);
}

// ---------------------------------------------------------------------------
// Sessions (absolute expiry: never extended by activity)
// ---------------------------------------------------------------------------

export async function createSession(meta: { ip?: string; userAgent?: string }) {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + sessionTtlMs());
  const session = await prisma.session.create({
    data: {
      tokenHash: sha256(token),
      expiresAt,
      ip: meta.ip?.slice(0, 64),
      userAgent: meta.userAgent?.slice(0, 300),
    },
  });
  return { token, session };
}

/** Returns the session if the token is valid, not revoked and not expired. */
export async function findValidSession(token: string | undefined) {
  if (!token) return null;
  const session = await prisma.session.findUnique({ where: { tokenHash: sha256(token) } });
  if (!session || session.revokedAt || session.expiresAt.getTime() <= Date.now()) return null;
  return session;
}

export async function touchSession(id: string): Promise<void> {
  await prisma.session.update({ where: { id }, data: { lastSeenAt: new Date() } });
}

export async function revokeSession(token: string | undefined): Promise<void> {
  if (!token) return;
  await prisma.session.updateMany({
    where: { tokenHash: sha256(token), revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

/** Deletes sessions and login attempts that no longer matter. */
export async function purgeOldAuthRecords(): Promise<void> {
  const dayAgo = new Date(Date.now() - 24 * 3_600_000);
  await prisma.session.deleteMany({ where: { expiresAt: { lt: dayAgo } } });
  await prisma.loginAttempt.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 30 * 24 * 3_600_000) } } });
}

// ---------------------------------------------------------------------------
// Login throttling (global: there is one account, so attempts from any IP count)
// ---------------------------------------------------------------------------

export const FREE_ATTEMPTS = 5;
const BASE_DELAY_MS = 30_000;
const MAX_DELAY_MS = 15 * 60_000;

/** Delay required after `failures` consecutive failures. */
export function backoffMs(failures: number): number {
  if (failures < FREE_ATTEMPTS) return 0;
  return Math.min(BASE_DELAY_MS * 2 ** (failures - FREE_ATTEMPTS), MAX_DELAY_MS);
}

/** Consecutive failures since the last success, and when the last one happened. */
async function recentFailures(): Promise<{ count: number; lastAt: Date | null }> {
  const lastSuccess = await prisma.loginAttempt.findFirst({
    where: { success: true },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });
  const since = lastSuccess?.createdAt ?? new Date(0);
  const failures = await prisma.loginAttempt.findMany({
    where: { success: false, createdAt: { gt: since } },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });
  return { count: failures.length, lastAt: failures[0]?.createdAt ?? null };
}

/** Milliseconds until a new attempt is allowed (0 = allowed now). */
export async function msUntilNextAttempt(): Promise<number> {
  const { count, lastAt } = await recentFailures();
  if (!lastAt) return 0;
  const wait = backoffMs(count) - (Date.now() - lastAt.getTime());
  return Math.max(0, wait);
}

export async function recordAttempt(success: boolean, ip?: string): Promise<void> {
  await prisma.loginAttempt.create({ data: { success, ip: ip?.slice(0, 64) } });
}
