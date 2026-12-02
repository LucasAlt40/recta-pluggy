/** Tela branca depois de uma atualização: HTML nunca pode ficar no lugar de um arquivo do app. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { env } from '../../src/shared/config/env.js';

describe('servidor', () => {
  let app: FastifyInstance;
  let dir: string;
  const previous = env.WEB_DIST_DIR;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'recta-web-'));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Recta</title>');
    writeFileSync(join(dir, 'assets', 'app-123.js'), 'export {};');
    env.WEB_DIST_DIR = dir;
    app = await buildApp();
  });
  afterAll(async () => {
    await app.close();
    env.WEB_DIST_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });

  it('arquivo de versão antiga responde 404 sem cache; arquivo atual e páginas continuam', async () => {
    const missing = await app.inject({ method: 'GET', url: '/assets/antigo-999.js' });
    expect(missing.statusCode).toBe(404);
    expect(missing.headers['content-type']).not.toContain('text/html');
    expect(missing.headers['cache-control']).toBe('no-store');

    const asset = await app.inject({ method: 'GET', url: '/assets/app-123.js' });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['cache-control']).toContain('immutable');

    const page = await app.inject({ method: 'GET', url: '/app/credit-cards' });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toContain('text/html');
  });
});

describe('service worker', () => {
  /** Runs the real sw.js with a fake cache and answers one request with `response`. */
  async function cachedAfter(path: string, mode: string, response: Response): Promise<string[]> {
    const stored: string[] = [];
    const cache = {
      put: async (key: string | { url: string }) => void stored.push(typeof key === 'string' ? key : new URL(key.url).pathname),
      keys: async () => [],
    };
    const listeners: Record<string, (event: unknown) => void> = {};
    const self = { addEventListener: (name: string, fn: (event: unknown) => void) => (listeners[name] = fn), location: { origin: 'https://recta.test' } };
    runInNewContext(readFileSync(new URL('../../../web/public/sw.js', import.meta.url), 'utf8'), {
      self,
      URL,
      Promise,
      caches: { open: async () => cache, match: async () => undefined },
      fetch: async () => response,
    });
    let answer: Promise<Response> | undefined;
    listeners.fetch({ request: { method: 'GET', url: `https://recta.test${path}`, mode }, respondWith: (p: Promise<Response>) => (answer = p) });
    expect(await answer).toBe(response);
    await new Promise((r) => setTimeout(r, 0));
    return stored;
  }
  const reply = (status: number, type: string) => new Response('x', { status, headers: { 'content-type': type } });

  it('guarda só arquivos de verdade em /assets', async () => {
    expect(await cachedAfter('/assets/a.js', 'cors', reply(200, 'text/javascript'))).toEqual(['/assets/a.js']);
    expect(await cachedAfter('/assets/a.js', 'cors', reply(200, 'text/html; charset=UTF-8'))).toEqual([]);
    expect(await cachedAfter('/assets/a.js', 'cors', reply(404, 'text/plain'))).toEqual([]);
  });

  it('uma página de erro não substitui o app guardado', async () => {
    expect(await cachedAfter('/app', 'navigate', reply(200, 'text/html'))).toEqual(['/']);
    expect(await cachedAfter('/app', 'navigate', reply(502, 'text/html'))).toEqual([]);
  });
});
