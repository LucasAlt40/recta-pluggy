import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { SESSION_COOKIE, backoffMs, setPassword } from '../../src/modules/auth/auth.service.js';
import { hashPassword, verifyPassword } from '../../src/modules/auth/password.js';
import { prisma, resetDatabase } from '../helpers/db.js';

const PASSWORD = 'senha-de-teste-segura';
const HEADERS = { 'x-requested-with': 'recta', host: 'localhost' };

const routes: { method: string; url: string }[] = [];
let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({
    onRoute: ({ method, url }) => {
      for (const m of [method].flat()) routes.push({ method: m, url });
    },
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase();
  await setPassword(PASSWORD);
});

afterEach(() => {
  vi.useRealTimers();
});

const login = (password = PASSWORD, headers: Record<string, string> = HEADERS) =>
  app.inject({ method: 'POST', url: '/api/auth/login', headers, payload: { password } });

function sessionCookie(res: Awaited<ReturnType<typeof login>>): string {
  const cookie = res.cookies.find((c) => c.name === SESSION_COOKIE);
  if (!cookie) throw new Error('no session cookie');
  return `${SESSION_COOKIE}=${cookie.value}`;
}

const getSession = (cookie?: string) =>
  app.inject({ method: 'GET', url: '/api/auth/session', headers: { ...HEADERS, ...(cookie ? { cookie } : {}) } });

describe('senha', () => {
  it('guarda hash scrypt verificável, nunca a senha', async () => {
    const hash = await hashPassword(PASSWORD);
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(hash).not.toContain(PASSWORD);
    expect(await verifyPassword(PASSWORD, hash)).toBe(true);
    expect(await verifyPassword('outra-senha-qualquer', hash)).toBe(false);
    const stored = await prisma.appSetting.findUniqueOrThrow({ where: { key: 'password_hash' } });
    expect(stored.value).not.toContain(PASSWORD);
  });
});

describe('login e sessão', () => {
  it('senha correta cria sessão em cookie HttpOnly e SameSite=Strict', async () => {
    const res = await login();
    expect(res.statusCode).toBe(200);
    const cookie = res.cookies.find((c) => c.name === SESSION_COOKIE)!;
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe('Strict');
    expect(cookie.path).toBe('/');

    const session = await getSession(sessionCookie(res));
    expect(session.statusCode).toBe(200);
    const { expiresAt, serverTime } = session.json().data;
    const ttl = new Date(expiresAt).getTime() - new Date(serverTime).getTime();
    expect(ttl).toBeGreaterThan(29 * 60_000);
    expect(ttl).toBeLessThanOrEqual(30 * 60_000);
  });

  it('só o hash do token vai para o banco', async () => {
    const res = await login();
    const token = res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
    const rows = await prisma.session.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0].tokenHash).not.toBe(token);
    expect(rows[0].tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('senha errada responde 401 e não cria sessão', async () => {
    const res = await login('errada-errada-errada');
    expect(res.statusCode).toBe(401);
    expect(res.cookies.find((c) => c.name === SESSION_COOKIE)).toBeUndefined();
    expect(await prisma.session.count()).toBe(0);
  });

  it('sessão expira em 30 minutos, mesmo com uso (expiração absoluta)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = new Date('2026-11-24T12:00:00Z');
    vi.setSystemTime(start);
    const cookie = sessionCookie(await login());

    vi.setSystemTime(new Date(start.getTime() + 20 * 60_000));
    expect((await getSession(cookie)).statusCode).toBe(200);

    vi.setSystemTime(new Date(start.getTime() + 29 * 60_000 + 59_000));
    expect((await getSession(cookie)).statusCode).toBe(200);

    vi.setSystemTime(new Date(start.getTime() + 30 * 60_000));
    expect((await getSession(cookie)).statusCode).toBe(401);
  });

  it('logout revoga a sessão no servidor', async () => {
    const cookie = sessionCookie(await login());
    const out = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { ...HEADERS, cookie } });
    expect(out.statusCode).toBe(200);
    expect((await getSession(cookie)).statusCode).toBe(401);
  });

  it('trocar a senha encerra todas as sessões', async () => {
    const cookie = sessionCookie(await login());
    await setPassword('nova-senha-bem-longa');
    expect((await getSession(cookie)).statusCode).toBe(401);
  });

  it('cookie adulterado é recusado', async () => {
    const cookie = sessionCookie(await login());
    expect((await getSession(cookie.slice(0, -2) + 'xx')).statusCode).toBe(401);
  });

  it('responde 503 enquanto nenhuma senha foi definida', async () => {
    await prisma.appSetting.deleteMany();
    const res = await login();
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('PASSWORD_NOT_SET');
  });
});

describe('proteção contra força bruta', () => {
  it('backoff: 5 tentativas livres, depois 30s dobrando até 15 min', () => {
    expect(backoffMs(4)).toBe(0);
    expect(backoffMs(5)).toBe(30_000);
    expect(backoffMs(6)).toBe(60_000);
    expect(backoffMs(20)).toBe(15 * 60_000);
  });

  it('após 5 erros, até a senha correta é recusada com 429 e Retry-After', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = new Date('2026-11-24T12:00:00Z');
    vi.setSystemTime(start);

    for (let i = 0; i < 5; i++) expect((await login('errada-errada-errada')).statusCode).toBe(401);

    const blocked = await login();
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);

    vi.setSystemTime(new Date(start.getTime() + 31_000));
    expect((await login()).statusCode).toBe(200);
  });

  it('tentativas em paralelo não furam o limite (são verificadas uma de cada vez)', async () => {
    const results = await Promise.all(Array.from({ length: 12 }, () => login('errada-errada-errada')));
    const codes = results.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 401)).toHaveLength(5);
    expect(codes.filter((c) => c === 429)).toHaveLength(7);
  });

  it('o bloqueio vem do banco, então sobrevive a um restart', async () => {
    for (let i = 0; i < 5; i++) await login('errada-errada-errada');
    const fresh = await buildApp();
    await fresh.ready();
    const res = await fresh.inject({ method: 'POST', url: '/api/auth/login', headers: HEADERS, payload: { password: PASSWORD } });
    await fresh.close();
    expect(res.statusCode).toBe(429);
  });
});

describe('CSRF', () => {
  it('requisição que altera estado sem X-Requested-With é recusada', async () => {
    const res = await login(PASSWORD, { host: 'localhost' });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('CSRF_HEADER_MISSING');
  });

  it('Origin de outro site é recusado', async () => {
    const res = await login(PASSWORD, { ...HEADERS, origin: 'https://evil.example' });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('BAD_ORIGIN');
  });

  it('Origin do próprio host é aceito', async () => {
    const res = await login(PASSWORD, { ...HEADERS, origin: 'http://localhost' });
    expect(res.json()).toMatchObject({ success: true });
    expect(res.statusCode).toBe(200);
  });
});

describe('varredura de rotas', () => {
  const PUBLIC = new Set(['GET /api/health', 'POST /api/auth/login', 'POST /api/auth/logout']);

  it('toda rota da API, exceto as públicas, exige sessão', async () => {
    const apiRoutes = routes.filter((r) => r.url.startsWith('/api/') && !r.url.startsWith('/api/docs') && r.method !== 'HEAD');
    expect(apiRoutes.length).toBeGreaterThan(50);

    const open: string[] = [];
    for (const { method, url } of apiRoutes) {
      const key = `${method} ${url}`;
      if (PUBLIC.has(key)) continue;
      const concrete = url.replace(/:[^/]+/g, '00000000-0000-0000-0000-000000000000');
      const res = await app.inject({ method: method as never, url: concrete, headers: HEADERS, payload: method === 'GET' ? undefined : {} });
      if (res.statusCode !== 401) open.push(`${key} -> ${res.statusCode}`);
    }
    expect(open).toEqual([]);
  });

  it('health é público e não expõe dados', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(Object.keys(res.json()).sort()).toEqual(['database', 'status', 'timestamp', 'uptime']);
  });
});
