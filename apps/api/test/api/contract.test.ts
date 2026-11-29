/** The pre-M2 contract the web app still uses, served by the new ledger. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { SESSION_COOKIE, setPassword } from '../../src/modules/auth/auth.service.js';
import { prisma, resetDatabase } from '../helpers/db.js';
import { setPluggyClientForTests } from '../../src/sync/sync.service.js';
import { bankAccount, cardAccount, createFakePluggy, item } from '../helpers/fake-pluggy.js';

let app: FastifyInstance;
let cookie: string;
const HEADERS = () => ({ 'x-requested-with': 'recta', cookie });

const call = async (method: string, url: string, payload?: unknown) => {
  const res = await app.inject({ method: method as never, url: `/api${url}`, headers: HEADERS(), payload: payload as never });
  return { status: res.statusCode, body: res.body ? res.json() : null };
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
});

describe('contrato da API', () => {
  it('fluxo completo: contas, compra no cartão, transferência, fatura e resumo', async () => {
    const checking = (await call('POST', '/accounts', { name: 'Itaú', type: 'CHECKING', balance: 1000, householdId: 'ignorado' })).body.data;
    const card = (await call('POST', '/accounts', { name: 'Nubank', type: 'CREDIT', balance: 0, creditLimit: 5000, closingDay: 10, dueDay: 17 })).body.data;
    expect(checking.balance).toBe(1000);

    const purchase = await call('POST', '/transactions', { accountId: card.id, categoryName: 'RESTAURANT', amount: 120, date: '2026-03-12', description: 'Jantar' });
    expect(purchase.status).toBe(201);
    expect(purchase.body.data).toMatchObject({ type: 'EXPENSE', amount: 120, signedAmount: -120, nature: 'EXPENSE', categoryName: 'RESTAURANT', paid: true });

    const pay = await call('POST', `/transactions/credit-cards/${card.id}/pay-invoice`, { sourceAccountId: checking.id, month: '2026-04', date: '2026-04-15' });
    expect(pay.status).toBe(201);

    const invoice = (await call('GET', `/transactions/credit-cards/${card.id}/invoice/2026-04`)).body.data;
    expect(invoice).toMatchObject({ currentExpenses: 120, currentPayments: 120, total: 0, isPaid: true });
    expect(invoice.paymentTransactions).toHaveLength(1);

    // Sem filtro de conta, a transferência aparece uma vez (perna de saída).
    const list = (await call('GET', '/transactions?limit=50')).body;
    expect(list.data.filter((t: { type: string }) => t.type === 'TRANSFER')).toHaveLength(1);
    const transfer = list.data.find((t: { type: string }) => t.type === 'TRANSFER');
    expect(transfer).toMatchObject({ fromAccountId: checking.id, toAccountId: card.id, isBillPayment: true, amount: 120 });

    // Março: a compra conta. Abril: o pagamento não conta.
    expect((await call('GET', '/transactions/summary?month=2026-03')).body.data).toMatchObject({ income: 0, expenses: 120 });
    expect((await call('GET', '/transactions/summary?month=2026-04')).body.data).toMatchObject({ income: 0, expenses: 0 });

    const accounts = (await call('GET', '/accounts')).body.data.accounts;
    expect(accounts.find((a: { id: string }) => a.id === checking.id).balance).toBe(880);
    expect(accounts.find((a: { id: string }) => a.id === card.id)).toMatchObject({ balance: 0, availableLimit: 5000 });
  });

  it('lote com installmentId vira um plano de parcelas', async () => {
    const card = (await call('POST', '/accounts', { name: 'C', type: 'CREDIT', creditLimit: 3000, closingDay: 5 })).body.data;
    const items = [1, 2, 3].map((n) => ({ accountId: card.id, categoryName: 'ONLINE_SHOPPING', amount: 50, date: `2026-0${n + 2}-20`, description: 'Fone', installmentId: 'abc', installmentNumber: n, totalInstallments: 3 }));
    const res = await call('POST', '/transactions/batch', { transactions: items });
    expect(res.status).toBe(201);
    const ids = new Set(res.body.data.transactions.map((t: { installmentId: string }) => t.installmentId));
    expect(ids.size).toBe(1);
    const plan = await prisma.installmentPlan.findFirstOrThrow();
    expect(plan.totalAmount.toNumber()).toBe(150);
  });

  it('categorias: sistema por chave, personalizada por CUSTOM:<id>', async () => {
    const cats = (await call('GET', '/categories?type=EXPENSE')).body.data;
    expect(cats.find((c: { id: string }) => c.id === 'FOOD')).toMatchObject({ isSystem: true, type: 'EXPENSE' });
    const custom = (await call('POST', '/categories', { name: 'Hobbies', type: 'EXPENSE' })).body.data;
    const acc = (await call('POST', '/accounts', { name: 'X', type: 'CHECKING' })).body.data;
    const t = await call('POST', '/transactions', { accountId: acc.id, categoryName: `CUSTOM:${custom.id}`, amount: 30, date: '2026-03-01' });
    expect(t.body.data.categoryName).toBe(`CUSTOM:${custom.id}`);
    expect((await call('DELETE', `/categories/${custom.id}`)).status).toBe(400);
  });

  it('lançamento manual em conta do Open Finance é recusado (o banco já manda os movimentos)', async () => {
    const bank = await prisma.account.create({ data: { name: 'Banco', type: 'CHECKING', source: 'PLUGGY', pluggyAccountId: 'p-1' } });
    const manual = (await call('POST', '/accounts', { name: 'Carteira', type: 'CASH' })).body.data;
    expect((await call('POST', '/transactions', { accountId: bank.id, type: 'EXPENSE', amount: 10, date: '2026-03-01' })).status).toBe(400);
    expect((await call('POST', '/transactions', { type: 'TRANSFER', fromAccountId: bank.id, toAccountId: manual.id, amount: 10, date: '2026-03-01' })).status).toBe(400);
    expect((await call('POST', '/transactions', { accountId: manual.id, type: 'EXPENSE', amount: 10, date: '2026-03-01' })).status).toBe(201);
  });

  it('rotas do multiusuário antigo não existem mais', async () => {
    expect((await call('GET', '/households')).status).toBe(404);
    expect((await call('POST', '/auth/sync', {})).status).toBe(404);
    expect((await call('POST', '/users/me/reset', {})).status).toBe(404);
  });

  it('conexões: reconectar no Meu Pluggy (item novo, antigo sumiu) reaproveita as contas mesmo sem checar o antigo antes', async () => {
    const fake = createFakePluggy();
    const oldItem = '2b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d';
    const newItem = '3b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d';
    fake.items.set(oldItem, item(oldItem));
    fake.accounts.set(oldItem, [bankAccount('old-1', oldItem, 50)]);
    setPluggyClientForTests(fake.client);
    try {
      expect((await call('POST', '/connections', { itemId: oldItem })).status).toBe(201);
      fake.items.delete(oldItem);
      fake.items.set(newItem, item(newItem));
      fake.accounts.set(newItem, [bankAccount('new-1', newItem, 60)]);
      expect((await call('POST', '/connections', { itemId: newItem })).status).toBe(201);
      const list = (await call('GET', '/connections')).body.data.connections;
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ pluggyItemId: newItem });
      expect(list[0].accounts.map((a: { balance: number }) => a.balance)).toEqual([60]);
    } finally {
      setPluggyClientForTests(null);
    }
  });

  it('conexões: cadastra item do Meu Pluggy, importa e lista com saúde e contas', async () => {
    const fake = createFakePluggy();
    const itemId = '1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d';
    fake.items.set(itemId, item(itemId, { connector: { id: 212, name: 'Nubank', primaryColor: '820AD1', isOpenFinance: true } }));
    fake.accounts.set(itemId, [bankAccount('nu-1', itemId, 321.09, { marketingName: 'Nubank Conta' }), cardAccount('nu-card', itemId, 100, 2000, 1900)]);
    setPluggyClientForTests(fake.client);
    try {
      const created = await call('POST', '/connections', { itemId });
      expect(created.status).toBe(201);
      expect(created.body.data.result.outcome).toBe('SUCCESS');
      expect((await call('POST', '/connections', { itemId })).status).toBe(409);

      const list = (await call('GET', '/connections')).body.data;
      expect(list.configured).toBe(true);
      expect(list.connections[0]).toMatchObject({ institutionName: 'Nubank', health: 'OK', lastRun: { outcome: 'SUCCESS', trigger: 'CONNECT' } });
      expect(list.connections[0].accounts.map((a: { name: string; balance: number }) => [a.name, a.balance])).toEqual([
        ['Nubank · Conta corrente', 321.09],
        ['Nubank · Itaú Uniclass Visa', 100],
      ]);

      const acc = list.connections[0].accounts.find((a: { type: string }) => a.type === 'CHECKING');
      expect((await call('POST', `/accounts/${acc.id}/adjust-balance`, { newBalance: 10 })).status).toBe(400);
      expect((await call('POST', `/connections/${list.connections[0].id}/sync`, {})).body.data.outcome).toBe('SUCCESS');
      expect((await call('DELETE', `/connections/${list.connections[0].id}`)).status).toBe(200);
      expect((await call('GET', '/connections')).body.data.connections).toHaveLength(0);
    } finally {
      setPluggyClientForTests(null);
    }
  });
});
