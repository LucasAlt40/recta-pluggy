/** Categorization rules: bank mapping → rules → owner edits. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { SESSION_COOKIE, setPassword } from '../../src/modules/auth/auth.service.js';
import { setPluggyClientForTests, syncConnection } from '../../src/sync/sync.service.js';
import { merchantPattern, normalizeText, ruleMatches } from '../../src/ledger/rules.js';
import { bankAccount, cardAccount, createFakePluggy, item, pluggyTx, type FakePluggy } from '../helpers/fake-pluggy.js';
import { prisma, resetDatabase } from '../helpers/db.js';

const ITEM = '6f7b3c0e-8d2a-4b8e-9a1c-2d4e6f8a0b1c';
let app: FastifyInstance;
let cookie: string;
let pluggy: FakePluggy;
const at = (ymd: string) => `${ymd}T15:00:00.000Z`;

const call = async (method: string, url: string, payload?: unknown) => {
  const res = await app.inject({ method: method as never, url: `/api${url}`, headers: { 'x-requested-with': 'recta', cookie }, payload: payload as never });
  return { status: res.statusCode, body: res.body ? res.json() : null };
};
const sync = async () => {
  const id = (await prisma.connection.findFirst())?.id ?? (await prisma.connection.create({ data: { pluggyItemId: ITEM } })).id;
  return syncConnection(id, 'MANUAL', { force: true });
};
const row = async (externalId: string) => {
  const t = await prisma.transaction.findUniqueOrThrow({ where: { externalId }, include: { category: true } });
  return { ...t, key: t.category?.key ?? null };
};

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});
beforeEach(async () => {
  await resetDatabase();
  await setPassword('senha-de-teste-segura');
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-requested-with': 'recta' }, payload: { password: 'senha-de-teste-segura' } });
  cookie = `${SESSION_COOKIE}=${res.cookies.find((c) => c.name === SESSION_COOKIE)!.value}`;
  pluggy = createFakePluggy();
  setPluggyClientForTests(pluggy.client);
  pluggy.items.set(ITEM, item(ITEM));
  pluggy.accounts.set(ITEM, [bankAccount('bb', ITEM, 5000), cardAccount('card', ITEM, 0, 5000, 5000)]);
  pluggy.transactions.set('card', [
    pluggyTx('card', { id: 'sabor-1', amount: 45.9, type: 'DEBIT', description: 'IFD*SABOR COMPA', category: 'Shopping', date: at('2026-11-02') }),
    pluggyTx('card', { id: 'sabor-2', amount: 61.2, type: 'DEBIT', description: 'IFD*SABOR COMPANY BR', category: 'Shopping', date: at('2026-11-09') }),
    pluggyTx('card', { id: 'sabor-3', amount: 38, type: 'DEBIT', description: 'IFD*SABOR COMPA', category: 'Shopping', date: at('2026-11-16') }),
    pluggyTx('card', { id: 'market', amount: 210, type: 'DEBIT', description: 'SUPERMERCADO EXEMPLO', category: 'Groceries', date: at('2026-11-10') }),
  ]);
  pluggy.transactions.set('bb', [
    pluggyTx('bb', { id: 'mesada', amount: -300, type: 'DEBIT', description: 'PIX ENVIADO MARIA SILVA', category: 'Transfer - PIX', date: at('2026-11-05') }),
  ]);
  await sync();
});
afterEach(() => setPluggyClientForTests(null));

describe('texto das regras', () => {
  it('normaliza acentos e símbolos; padrão do comerciante usa as duas primeiras palavras', () => {
    expect(normalizeText('Pão de Açúcar*SP')).toBe('PAO DE ACUCAR SP');
    expect(merchantPattern('IFD*SABOR COMPANY BR')).toBe('IFD SABOR');
    expect(merchantPattern('NETFLIX.COM PARC 02/10')).toBe('NETFLIX COM');
  });

  it('casa por palavra inteira, direção e conta', () => {
    const rule = { pattern: 'UBER', direction: 'OUT' as const, accountId: null, enabled: true };
    expect(ruleMatches(rule, { description: 'UBER *TRIP', amount: -20, accountId: 'a' })).toBe(true);
    expect(ruleMatches(rule, { description: 'SUBERBANK', amount: -20, accountId: 'a' })).toBe(false);
    expect(ruleMatches(rule, { description: 'UBER *TRIP', amount: 20, accountId: 'a' })).toBe(false);
    expect(ruleMatches({ ...rule, accountId: 'b' }, { description: 'UBER', amount: -20, accountId: 'a' })).toBe(false);
  });
});

describe('regras do dono', () => {
  it('prévia mostra quantas transações casam; criar aplica no passado e explica a origem', async () => {
    const preview = (await call('POST', '/rules/preview', { pattern: 'sabor', direction: 'OUT' })).body.data;
    expect(preview.count).toBe(3);
    expect((await row('sabor-1')).categorySource).toBe('BANK');

    const created = await call('POST', '/rules', { pattern: 'ifd sabor', direction: 'OUT', categoryName: 'FOOD_DELIVERY' });
    expect(created.status).toBe(201);
    expect(created.body.data.changed).toBe(3);
    const t = await row('sabor-2');
    expect(t).toMatchObject({ key: 'FOOD_DELIVERY', categorySource: 'RULE', ruleId: created.body.data.rule.id });
    expect((await row('market')).key).toBe('GROCERIES');

    const list = (await call('GET', '/rules')).body.data;
    expect(list[0]).toMatchObject({ pattern: 'IFD SABOR', categoryName: 'FOOD_DELIVERY', hits: 3, origin: 'USER' });

    const api = (await call('GET', '/transactions?limit=50')).body.data.find((x: { id: string }) => x.id === t.id);
    expect(api).toMatchObject({ categorySource: 'RULE', ruleId: created.body.data.rule.id });
  });

  it('a regra vale para transações novas da sincronização', async () => {
    await call('POST', '/rules', { pattern: 'sabor', categoryName: 'FOOD_DELIVERY' });
    pluggy.transactions.get('card')!.push(
      pluggyTx('card', { id: 'sabor-4', amount: 50, type: 'DEBIT', description: 'IFD*SABOR COMPA', category: 'Shopping', date: at('2026-11-20') }),
    );
    await sync();
    expect((await row('sabor-4')).key).toBe('FOOD_DELIVERY');
  });

  it('regra pode mudar a natureza e marcar como família', async () => {
    await call('POST', '/rules', { pattern: 'maria silva', direction: 'OUT', categoryName: 'EDUCATION', setNature: 'EXPENSE', setIsFamily: true });
    expect(await row('mesada')).toMatchObject({ nature: 'EXPENSE', key: 'EDUCATION', isFamily: true });
  });

  it('edição do dono vence a regra, inclusive depois de nova sincronização', async () => {
    const t = await row('sabor-1');
    await call('PATCH', `/transactions/${t.id}`, { categoryName: 'RESTAURANT', isFamily: false });
    await call('POST', '/rules', { pattern: 'sabor', categoryName: 'FOOD_DELIVERY', setIsFamily: true });
    await sync();
    expect(await row('sabor-1')).toMatchObject({ key: 'RESTAURANT', categorySource: 'USER', isFamily: false });
    expect(await row('sabor-2')).toMatchObject({ key: 'FOOD_DELIVERY', isFamily: true });
  });

  it('excluir a regra devolve a categoria do banco', async () => {
    const rule = (await call('POST', '/rules', { pattern: 'sabor', categoryName: 'FOOD_DELIVERY' })).body.data.rule;
    const del = await call('DELETE', `/rules/${rule.id}`);
    expect(del.body.data.changed).toBe(3);
    expect(await row('sabor-3')).toMatchObject({ key: 'SHOPPING', categorySource: 'BANK', ruleId: null });
  });

  it('faixa de valor: só pega movimentos entre o mínimo e o máximo', async () => {
    const preview = (await call('POST', '/rules/preview', { pattern: 'sabor', minAmount: 40, maxAmount: 50 })).body.data;
    expect(preview.count).toBe(1);
    const created = (await call('POST', '/rules', { pattern: 'sabor', minAmount: 40, maxAmount: 50, categoryName: 'FOOD_DELIVERY' })).body.data;
    expect(created.rule).toMatchObject({ minAmount: 40, maxAmount: 50 });
    expect((await row('sabor-1')).key).toBe('FOOD_DELIVERY'); // 45,90
    expect((await row('sabor-2')).key).toBe('SHOPPING'); // 61,20
    expect((await row('sabor-3')).key).toBe('SHOPPING'); // 38,00
  });

  it('regra sem efeito é recusada', async () => {
    expect((await call('POST', '/rules', { pattern: 'sabor' })).status).toBe(400);
  });

  it('primeira regra por prioridade vence', async () => {
    await call('POST', '/rules', { pattern: 'sabor', categoryName: 'RESTAURANT', priority: 50 });
    await call('POST', '/rules', { pattern: 'ifd sabor', categoryName: 'FOOD_DELIVERY', priority: 10 });
    expect((await row('sabor-1')).key).toBe('FOOD_DELIVERY');
  });
});

describe('aprendizado', () => {
  it('a mesma correção duas vezes cria uma regra aprendida que cobre o resto', async () => {
    const first = await call('PATCH', `/transactions/${(await row('sabor-1')).id}`, { categoryName: 'FOOD_DELIVERY' });
    expect(first.body.learnedRule).toBeNull();
    expect((await row('sabor-3')).key).toBe('SHOPPING');

    const second = await call('PATCH', `/transactions/${(await row('sabor-2')).id}`, { categoryName: 'FOOD_DELIVERY' });
    expect(second.body.learnedRule).toMatchObject({ pattern: 'IFD SABOR' });
    expect(await row('sabor-3')).toMatchObject({ key: 'FOOD_DELIVERY', categorySource: 'RULE' });
    const rule = await prisma.categorizationRule.findFirstOrThrow();
    expect(rule).toMatchObject({ origin: 'LEARNED', direction: 'OUT', priority: 200 });

    // Não cria outra para o mesmo comerciante.
    await call('PATCH', `/transactions/${(await row('sabor-3')).id}`, { categoryName: 'FOOD_DELIVERY' });
    expect(await prisma.categorizationRule.count()).toBe(1);
  });

  it('correções para categorias diferentes não ensinam nada', async () => {
    await call('PATCH', `/transactions/${(await row('sabor-1')).id}`, { categoryName: 'FOOD_DELIVERY' });
    await call('PATCH', `/transactions/${(await row('sabor-2')).id}`, { categoryName: 'RESTAURANT' });
    expect(await prisma.categorizationRule.count()).toBe(0);
  });
});

describe('cartão da família', () => {
  const cardId = async () => (await prisma.account.findFirstOrThrow({ where: { type: 'CREDIT' } })).id;

  it('marcar o cartão põe as compras em Família; a compra marcada como minha continua minha', async () => {
    const mine = await row('sabor-1');
    await call('PATCH', `/transactions/${mine.id}`, { isFamily: false });
    const res = await call('PUT', `/accounts/${await cardId()}/family-card`, { familyCard: true });
    expect(res.status).toBe(200);
    expect(res.body.data.account.familyCard).toBe(true);
    expect(await row('sabor-1')).toMatchObject({ isFamily: false });
    expect(await row('sabor-2')).toMatchObject({ isFamily: true });
    expect(await row('market')).toMatchObject({ isFamily: true });
    // Bank account rows are not touched.
    expect(await row('mesada')).toMatchObject({ isFamily: false });
  });

  it('compras novas da sincronização já chegam como Família, e o dono pode tirar uma', async () => {
    await call('PUT', `/accounts/${await cardId()}/family-card`, { familyCard: true });
    pluggy.transactions.set('card', [
      ...(pluggy.transactions.get('card') ?? []),
      pluggyTx('card', { id: 'nova', amount: 80, type: 'DEBIT', description: 'LOJA FICTICIA', category: 'Shopping', date: at('2026-11-20') }),
    ]);
    await sync();
    const nova = await row('nova');
    expect(nova.isFamily).toBe(true);
    await call('PATCH', `/transactions/${nova.id}`, { isFamily: false });
    await sync();
    expect(await row('nova')).toMatchObject({ isFamily: false });
  });

  it('desmarcar o cartão devolve as compras, mas mantém regras e marcações do dono', async () => {
    const card = await cardId();
    await call('POST', '/rules', { pattern: 'supermercado', setIsFamily: true, categoryName: 'GROCERIES' });
    await call('PUT', `/accounts/${card}/family-card`, { familyCard: true });
    await call('PATCH', `/transactions/${(await row('sabor-3')).id}`, { isFamily: true });
    await call('PUT', `/accounts/${card}/family-card`, { familyCard: false });
    expect(await row('sabor-1')).toMatchObject({ isFamily: false });
    expect(await row('sabor-3')).toMatchObject({ isFamily: true }); // owner's tag
    expect(await row('market')).toMatchObject({ isFamily: true }); // rule
  });

  it('só cartões podem ser da família', async () => {
    const bank = await prisma.account.findFirstOrThrow({ where: { type: 'CHECKING' } });
    expect((await call('PUT', `/accounts/${bank.id}/family-card`, { familyCard: true })).status).toBe(400);
  });
});
