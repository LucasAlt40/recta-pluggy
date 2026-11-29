/** "Novas transações" and the sync schedule around Pluggy's daily refresh. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { SESSION_COOKIE, setPassword } from '../../src/modules/auth/auth.service.js';
import { setPluggyClientForTests, syncConnection, syncDueConnections } from '../../src/sync/sync.service.js';
import { addDays, today, toYmd } from '../../src/ledger/dates.js';
import { bankAccount, cardAccount, createFakePluggy, item, pluggyTx, type FakePluggy } from '../helpers/fake-pluggy.js';
import { prisma, resetDatabase } from '../helpers/db.js';

const ITEM = '6f7b3c0e-8d2a-4b8e-9a1c-2d4e6f8a0b1c';
let app: FastifyInstance;
let cookie: string;
let pluggy: FakePluggy;
const recent = (daysAgo: number) => `${toYmd(addDays(today(), -daysAgo))}T15:00:00.000Z`;
const call = async (method: string, url: string, payload?: unknown) => {
  const res = await app.inject({ method: method as never, url: `/api${url}`, headers: { 'x-requested-with': 'recta', cookie }, payload: payload as never });
  return { status: res.statusCode, body: res.body ? res.json() : null };
};
const sync = async () => {
  const id = (await prisma.connection.findFirst())?.id ?? (await prisma.connection.create({ data: { pluggyItemId: ITEM } })).id;
  return syncConnection(id, 'MANUAL', { force: true });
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
  pluggy.accounts.set(ITEM, [bankAccount('bb', ITEM, 1000), cardAccount('card', ITEM, 0, 5000, 5000)]);
  pluggy.transactions.set('card', [pluggyTx('card', { id: 'old-1', amount: 30, type: 'DEBIT', description: 'PADARIA', date: recent(20) })]);
  await sync(); // first import = history
});
afterEach(() => setPluggyClientForTests(null));

describe('novas transações', () => {
  it('histórico da primeira importação não aparece; compra e receita novas aparecem; transferência e antigas não', async () => {
    expect((await call('GET', '/inbox')).body.data.count).toBe(0);
    pluggy.transactions.get('card')!.push(
      pluggyTx('card', { id: 'new-buy', amount: 89.9, type: 'DEBIT', description: 'MERCADO X', date: recent(0) }),
      pluggyTx('card', { id: 'late-old', amount: 12, type: 'DEBIT', description: 'BANCA', date: recent(30) }),
      pluggyTx('card', { id: 'parc-1', amount: 50, type: 'DEBIT', description: 'LOJA PARC 01/03', date: recent(0), creditCardMetadata: { installmentNumber: 1, totalInstallments: 3 } as never }),
      pluggyTx('card', { id: 'parc-2', amount: 50, type: 'DEBIT', description: 'LOJA PARC 02/03', date: recent(-30), creditCardMetadata: { installmentNumber: 2, totalInstallments: 3 } as never }),
    );
    pluggy.transactions.set('bb', [
      pluggyTx('bb', { id: 'salary', amount: 3000, type: 'CREDIT', description: 'SALARIO', category: 'Salary', date: recent(0) }),
      pluggyTx('bb', { id: 'move', amount: -200, type: 'DEBIT', category: 'Same person transfer', date: recent(0) }),
    ]);
    await sync();
    const inbox = (await call('GET', '/inbox')).body.data;
    expect(inbox.transactions.map((t: { description: string }) => t.description).sort()).toEqual(['LOJA PARC 01/03', 'MERCADO X', 'SALARIO']);
    const status = (await call('GET', '/sync/status')).body.data;
    expect(status.newTransactions).toBe(3);
  });

  it('categorizar/marcar família e confirmar tira da lista', async () => {
    pluggy.transactions.get('card')!.push(pluggyTx('card', { id: 'new-buy', amount: 89.9, type: 'DEBIT', description: 'MERCADO X', date: recent(0) }));
    await sync();
    const [t] = (await call('GET', '/inbox')).body.data.transactions;
    await call('PATCH', `/transactions/${t.id}`, { categoryName: 'GROCERIES', isFamily: true });
    await call('POST', '/inbox/ack', { ids: [t.id] });
    expect((await call('GET', '/inbox')).body.data.count).toBe(0);
    expect(await prisma.transaction.findUniqueOrThrow({ where: { id: t.id } })).toMatchObject({ isFamily: true });
    // Nova sincronização não traz de volta.
    await sync();
    expect((await call('GET', '/inbox')).body.data.count).toBe(0);
  });

  it('"marcar todas como vistas"', async () => {
    pluggy.transactions.get('card')!.push(pluggyTx('card', { amount: 10, type: 'DEBIT', description: 'A', date: recent(0) }), pluggyTx('card', { amount: 11, type: 'DEBIT', description: 'B', date: recent(1) }));
    await sync();
    expect((await call('POST', '/inbox/ack', {})).body.data.acknowledged).toBeGreaterThanOrEqual(2);
    expect((await call('GET', '/inbox')).body.data.count).toBe(0);
  });
});

describe('agenda da sincronização', () => {
  it('status mostra a próxima atualização da Pluggy', async () => {
    const next = new Date(Date.now() + 40 * 60_000).toISOString();
    pluggy.items.set(ITEM, item(ITEM, { nextAutoSyncAt: next }));
    await sync();
    const status = (await call('GET', '/sync/status')).body.data;
    expect(status.nextUpdateAt).toBe(next);
    expect(status.overdue).toBe(false);
  });

  it('logo depois da atualização diária da Pluggy, a conexão é verificada de novo (uma vez)', async () => {
    const past = new Date(Date.now() - 10 * 60_000).toISOString();
    pluggy.items.set(ITEM, item(ITEM, { nextAutoSyncAt: past }));
    await sync();
    // lastCheckAt (agora) é depois de nextAutoSyncAt + 5 min? Não: past + 5 min ainda é antes de agora → verifica.
    await prisma.connection.updateMany({ data: { lastCheckAt: new Date(Date.now() - 20 * 60_000) } });
    expect(await syncDueConnections()).toHaveLength(1);
    expect(await syncDueConnections()).toHaveLength(0); // acabou de verificar
  });
});

describe('dados do Open Finance são só leitura', () => {
  it('conta do banco: não edita nem exclui; conta manual sim', async () => {
    const bank = await prisma.account.findFirstOrThrow({ where: { source: 'PLUGGY', type: { not: 'CREDIT' } } });
    expect((await call('PATCH', `/accounts/${bank.id}`, { name: 'Outro nome' })).status).toBe(400);
    expect((await call('DELETE', `/accounts/${bank.id}`)).status).toBe(400);
    expect(await prisma.account.findUnique({ where: { id: bank.id } })).toMatchObject({ name: bank.name });
    const manual = (await call('POST', '/accounts', { name: 'Carteira', type: 'CASH', balance: 50 })).body.data;
    expect((await call('PATCH', `/accounts/${manual.id}`, { name: 'Carteira 2' })).status).toBe(200);
    expect((await call('DELETE', `/accounts/${manual.id}`)).status).toBe(200);
  });

  it('transação do banco: não exclui nem renomeia; categoria, família, observação e "como conta" sim', async () => {
    pluggy.transactions.get('card')!.push(pluggyTx('card', { id: 'b1', amount: 40, type: 'DEBIT', description: 'MERCADO X', date: recent(0) }));
    await sync();
    const t = await prisma.transaction.findUniqueOrThrow({ where: { externalId: 'b1' } });
    expect((await call('DELETE', `/transactions/${t.id}`)).status).toBe(400);
    expect((await call('PATCH', `/transactions/${t.id}`, { description: 'Outro' })).status).toBe(400);
    const ok = await call('PATCH', `/transactions/${t.id}`, { categoryName: 'GROCERIES', isFamily: true, notes: 'feira', nature: 'IGNORED' });
    expect(ok.status).toBe(200);
    expect(await prisma.transaction.findUniqueOrThrow({ where: { id: t.id } })).toMatchObject({ description: 'MERCADO X', isFamily: true, notes: 'feira', nature: 'IGNORED', deletedAt: null });
  });
});
