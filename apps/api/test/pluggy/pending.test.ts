/** Pendentes e saldo previsto (M13). Todos os dados são fictícios. */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { SESSION_COOKIE, setPassword } from '../../src/modules/auth/auth.service.js';
import { setPluggyClientForTests, syncConnection } from '../../src/sync/sync.service.js';
import { cleanPending } from '../../src/sync/pending-cleanup.js';
import { env } from '../../src/shared/config/env.js';
import { addDays, addMonths, monthKey, shiftMonthKey, today, toYmd } from '../../src/ledger/dates.js';
import { isNoticeOpen, isPastDeadline, keptReviewMonth, pendingBillMonth, reviewWindow } from '../../src/ledger/pending.js';
import { assign } from '../../src/ledger/pending-match.js';
import { bankAccount, cardAccount, createFakePluggy, item, pluggyTx, type FakePluggy } from '../helpers/fake-pluggy.js';
import { d, prisma, resetDatabase } from '../helpers/db.js';

const ITEM = '6f7b3c0e-8d2a-4b8e-9a1c-2d4e6f8a0b1c';
let app: FastifyInstance;
let cookie: string;
let pluggy: FakePluggy;
let A: string;
let B: string;
let CARD: string;

const day = (offset = 0) => toYmd(addDays(today(), offset));
const at = (offset = 0) => `${day(offset)}T15:00:00.000Z`;
const call = async (method: string, url: string, payload?: unknown) => {
  const res = await app.inject({ method: method as never, url: `/api${url}`, headers: { 'x-requested-with': 'recta', cookie }, payload: payload as never });
  return { status: res.statusCode, body: res.body ? res.json() : null };
};
const sync = async () => {
  const id = (await prisma.connection.findFirst())?.id ?? (await prisma.connection.create({ data: { pluggyItemId: ITEM } })).id;
  const result = await syncConnection(id, 'MANUAL', { force: true });
  expect(result.outcome).toBe('SUCCESS');
};
const create = async (body: Record<string, unknown>) => {
  const res = await call('POST', '/pending', { requestKey: randomUUID(), kind: 'EXPENSE', date: day(), accountId: A, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data;
};
const open = async () => (await call('GET', '/pending')).body.data;
const entry = async (id: string) =>
  [...(await open()).entries, ...(await call('GET', '/pending?state=history')).body.data.entries].find((e: { id: string }) => e.id === id);
const account = async (id: string) => (await call('GET', `/accounts/${id}`)).body.data;
const projection = async () => (await call('GET', '/dashboard/projection')).body.data;
const cardBills = async () =>
  (await call('GET', `/dashboard/position?month=${monthKey(today())}`)).body.data.expectedBills.filter((b: { accountId: string }) => b.accountId === CARD);
const send = (acc: string, ...txs: ReturnType<typeof pluggyTx>[]) => pluggy.transactions.set(acc, [...(pluggy.transactions.get(acc) ?? []), ...txs]);
const out = (amount: number, over: Record<string, unknown> = {}) => pluggyTx('a', { amount: -amount, type: 'DEBIT', date: at(), ...over });
const buy = (amount: number, over: Record<string, unknown> = {}) => pluggyTx('card', { amount, type: 'DEBIT', date: at(), status: 'PENDING', ...over });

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
  pluggy.accounts.set(ITEM, [
    bankAccount('a', ITEM, 1000, { number: '0001/11111-1' }),
    bankAccount('b', ITEM, 500, { number: '0001/22222-2' }),
    cardAccount('card', ITEM, 0, 5000, 5000),
  ]);
  // Histórico do cartão, para ele não ser tratado como cartão sem dados de fatura.
  send('card', buy(30, { id: 'old', status: 'POSTED', description: 'PADARIA', date: at(-60) }));
  await sync();
  const ids = new Map((await prisma.account.findMany()).map((x) => [x.pluggyAccountId, x.id]));
  [A, B, CARD] = [ids.get('a')!, ids.get('b')!, ids.get('card')!];
  // Compra antiga já paga, para as faturas começarem em zero.
  await prisma.transaction.updateMany({ data: { nature: 'ADJUSTMENT', amount: 0 } });
  await prisma.account.update({ where: { id: CARD }, data: { closingDay: null, dueDay: 10 } });
});
afterEach(() => {
  setPluggyClientForTests(null);
});

describe('efeitos no previsto', () => {
  it('despesa e receita mudam só o previsto da conta e a projeção', async () => {
    const before = await projection();
    const summary = `/transactions/summary?month=${monthKey(today())}`;
    const reports = (await call('GET', summary)).body.data;
    const worth = (await call('GET', '/dashboard/position')).body.data.netWorth;
    await create({ amount: 150 });
    await create({ kind: 'INCOME', amount: 40 });
    expect(await account(A)).toMatchObject({ balance: 1000, availableBalance: 1000, expectedBalance: 890, pendingAmount: -110, pendingCount: 2 });
    expect(await account(B)).toMatchObject({ balance: 500, expectedBalance: 500, pendingCount: 0 });
    const after = await projection();
    expect(after).toMatchObject({ startBalance: before.startBalance, expectedStartBalance: before.startBalance - 110 });
    expect(after.thisMonth.balance).toBe(before.thisMonth.balance - 110);
    expect((await call('GET', summary)).body.data).toEqual(reports);
    expect((await call('GET', '/dashboard/position')).body.data.netWorth).toEqual(worth);
  });

  it('compra e estorno no cartão mudam fatura e limite previstos, não o saldo das contas', async () => {
    await create({ accountId: CARD, amount: 150 });
    expect(await account(CARD)).toMatchObject({ balance: 0, availableLimit: 5000, expectedBalance: 150, expectedAvailableLimit: 4850 });
    expect(await cardBills()).toMatchObject([{ total: 0, expectedTotal: 150, isClosed: false }]);
    expect((await call('GET', '/dashboard/position')).body.data.upcomingBills).toEqual([]);
    await create({ accountId: CARD, kind: 'INCOME', amount: 50 });
    expect(await account(CARD)).toMatchObject({ expectedBalance: 100, expectedAvailableLimit: 4900 });
    expect((await cardBills())[0].expectedTotal).toBe(100);
    expect((await projection()).expectedStartBalance).toBe(1500);
    const month = monthKey(today());
    expect((await call('GET', `/transactions/credit-cards/${CARD}/invoice/${month}`)).body.data).toMatchObject({ total: 0, expectedTotal: 100 });
    expect((await call('GET', '/transactions/credit-cards/current')).body.data[CARD]).toMatchObject({ total: 0, expectedTotal: 100 });
  });

  it('parcelada: cada parcela na sua fatura (centavos na 1ª) e o total no limite', async () => {
    await create({ accountId: CARD, amount: 100, installments: 3 });
    expect((await account(CARD)).expectedAvailableLimit).toBe(4900);
    const month = monthKey(today());
    const totals = [];
    for (let i = 0; i < 4; i += 1) totals.push((await call('GET', `/transactions/credit-cards/${CARD}/invoice/${shiftMonthKey(month, i)}`)).body.data.expectedTotal);
    expect(totals).toEqual([33.34, 33.33, 33.33, 0]);
    const p = await projection();
    expect(p.events.filter((e: { kind: string }) => e.kind === 'CARD_BILL').length).toBeGreaterThan(0);
  });

  it('transferência não muda o total; pagamento de fatura muda conta, fatura e limite', async () => {
    await create({ kind: 'TRANSFER', toAccountId: B, amount: 150 });
    expect((await account(A)).expectedBalance).toBe(850);
    expect((await account(B)).expectedBalance).toBe(650);
    expect((await projection()).expectedStartBalance).toBe(1500);

    await create({ accountId: CARD, amount: 400 });
    await create({ kind: 'BILL_PAYMENT', toAccountId: CARD, amount: 150, billMonth: monthKey(today()) });
    expect((await account(A)).expectedBalance).toBe(700);
    expect(await account(CARD)).toMatchObject({ expectedBalance: 250, expectedAvailableLimit: 4750 });
    expect((await cardBills())[0].expectedTotal).toBe(250);
  });

  it('cartão que divide o limite: conta uma vez, no principal', async () => {
    const extra = await prisma.account.create({
      data: { name: 'Adicional', type: 'CREDIT', source: 'PLUGGY', pluggyAccountId: 'extra', sharedLimitAccountId: CARD, creditLimit: 5000, providerBalance: 0, availableCreditLimit: 5000 },
    });
    await create({ accountId: extra.id, amount: 150 });
    expect(await account(CARD)).toMatchObject({ expectedAvailableLimit: 4850, expectedBalance: 150, pendingCount: 0 });
    expect(await account(extra.id)).toMatchObject({ expectedBalance: 0, expectedAvailableLimit: null, pendingCount: 1 });
    expect((await cardBills())[0].expectedTotal).toBe(150);
  });

  it('fatura que o banco já fechou sem a compra: vai para a aberta', () => {
    const card = { id: 'x', closingDay: 10, dueDay: 17 };
    const bill = { accountId: 'x', periodStart: d('2026-10-10'), closingDate: d('2026-11-10'), dueDate: d('2026-11-17') } as never as Parameters<typeof pendingBillMonth>[2][number];
    const closed = { ...bill, providerTotal: 10 as never };
    const inferred = { ...bill, providerTotal: null };
    expect(pendingBillMonth(card, d('2026-11-09'), [closed], d('2026-11-12'))).toBe('2026-12');
    expect(pendingBillMonth(card, d('2026-11-09'), [inferred], d('2026-11-12'))).toBe('2026-11');
    expect(pendingBillMonth(card, d('2026-11-09'), [inferred], d('2026-11-18'))).toBe('2026-12');
    expect(pendingBillMonth(card, d('2026-11-10'), [], d('2026-11-12'))).toBe('2026-12'); // no dia do fechamento
    expect(pendingBillMonth(card, d('2026-12-09'), [], d('2027-01-05'))).toBe('2027-01');
  });

  it('conta inativa não entra nos previstos', async () => {
    await create({ amount: 150 });
    await prisma.account.update({ where: { id: A }, data: { isActive: false } });
    expect((await projection()).expectedStartBalance).toBe(500);
  });
});

describe('cadastro', () => {
  it('recusa data futura, conta manual, parcelas fora do cartão e destinos inválidos', async () => {
    const cash = await prisma.account.create({ data: { name: 'Carteira', type: 'CASH' } });
    const post = async (body: Record<string, unknown>) =>
      (await call('POST', '/pending', { requestKey: randomUUID(), kind: 'EXPENSE', accountId: A, amount: 10, date: day(), ...body })).status;
    expect(await post({ date: day(1) })).toBe(400);
    expect(await post({ accountId: cash.id })).toBe(400);
    expect(await post({ installments: 2 })).toBe(400);
    expect(await post({ amount: 0.001 })).toBe(400);
    expect(await post({ accountId: CARD, amount: 0.02, installments: 3 })).toBe(400);
    expect(await post({ kind: 'TRANSFER' })).toBe(400);
    expect(await post({ kind: 'TRANSFER', toAccountId: A })).toBe(400);
    expect(await post({ kind: 'TRANSFER', toAccountId: CARD })).toBe(400);
    expect(await post({ kind: 'TRANSFER', accountId: CARD, toAccountId: A })).toBe(400);
    expect(await post({ kind: 'BILL_PAYMENT', toAccountId: B })).toBe(400);
    expect(await post({ kind: 'TRANSFER', toAccountId: cash.id })).toBe(400);
    expect(await post({ categoryName: 'SALARY' })).toBe(400);
    expect((await open()).entries).toEqual([]);
  });

  it('toque duplo cria um só', async () => {
    const body = { requestKey: randomUUID(), kind: 'EXPENSE', accountId: A, amount: 10, date: day() };
    const [x, y] = await Promise.all([call('POST', '/pending', body), call('POST', '/pending', body)]);
    expect([x.status, y.status]).toEqual([201, 201]);
    expect(x.body.data.id).toBe(y.body.data.id);
    expect((await open()).entries).toHaveLength(1);
  });

  it('edita enquanto está aberto; a edição pode dar baixa', async () => {
    const p = await create({ amount: 50 });
    send('a', out(49.9, { id: 't' }));
    await sync();
    expect((await open()).suggestions).toHaveLength(1);
    const body = { kind: 'EXPENSE', accountId: A, amount: 49.9, date: day() };
    expect((await call('PATCH', `/pending/${p.id}`, { ...body, kind: 'INCOME' })).status).toBe(400);
    const res = await call('PATCH', `/pending/${p.id}`, body);
    expect(res.body.data.legs[0]).toMatchObject({ status: 'MATCHED', amount: -49.9 });
    expect((await call('PATCH', `/pending/${p.id}`, body)).status).toBe(400);
  });

  it('transação que já chegou: pergunta; "é esta" já nasce ligado, "não é" não volta', async () => {
    send('a', out(50, { id: 't', description: 'MERCADO X' }));
    await sync();
    const body = { kind: 'EXPENSE', accountId: A, amount: 50, date: day(), categoryName: 'GROCERIES' };
    const { arrived } = (await call('POST', '/pending/check', body)).body.data;
    expect(arrived).toHaveLength(1);
    const refused = await call('POST', '/pending', { ...body, requestKey: randomUUID() });
    expect(refused.status).toBe(409);
    expect((await open()).entries).toEqual([]);

    const transactionId = arrived[0].transaction.id;
    const other = await create({ ...body, notThese: [transactionId] });
    await sync();
    expect((await entry(other.id)).legs[0].status).toBe('OPEN');
    expect((await open()).suggestions).toEqual([]);

    const same = await create({ ...body, links: [{ accountId: A, transactionId }] });
    expect(same.legs[0]).toMatchObject({ status: 'MATCHED', matchedBy: 'MANUAL' });
    expect((await account(A)).expectedBalance).toBe(950); // só o outro conta
    expect((await call('GET', `/transactions/${transactionId}`)).body.data.categoryName).toBe('GROCERIES');
  });
});

describe('baixa quando o banco envia', () => {
  it('mesmo valor: dá baixa, copia categoria/Família/anotação e as regras não desfazem', async () => {
    await prisma.categorizationRule.create({
      data: { pattern: 'MERCADO X', setCategoryId: (await prisma.category.findFirstOrThrow({ where: { key: 'RESTAURANT' } })).id },
    });
    const p = await create({ amount: 50, categoryName: 'GROCERIES', isFamily: true, notes: 'para o almoço' });
    pluggy.accounts.get(ITEM)![0].balance = 950;
    send('a', out(50, { id: 't', description: 'MERCADO X' }));
    await sync();
    const e = await entry(p.id);
    expect(e.legs[0]).toMatchObject({ status: 'MATCHED', matchedBy: 'AUTO' });
    expect(await account(A)).toMatchObject({ balance: 950, expectedBalance: 950, pendingCount: 0 });
    const t = (await call('GET', `/transactions/${e.legs[0].transaction.id}`)).body.data;
    expect(t).toMatchObject({ categoryName: 'GROCERIES', isFamily: true, notes: 'para o almoço', description: 'MERCADO X' });
    expect((await call('GET', '/inbox')).body.data.pendingMatches).toMatchObject([{ transactionId: t.id, matchedBy: 'AUTO' }]);
    await sync(); // idempotente
    expect((await call('GET', `/transactions/${t.id}`)).body.data.categoryName).toBe('GROCERIES');

    // Desfazer: volta à regra, reabre e o par não é refeito.
    expect((await call('POST', `/pending/legs/${e.legs[0].id}/unlink`)).status).toBe(200);
    await sync();
    expect((await entry(p.id)).legs[0]).toMatchObject({ status: 'OPEN', transaction: null });
    expect((await open()).suggestions).toEqual([]);
    expect((await call('GET', `/transactions/${t.id}`)).body.data).toMatchObject({ categoryName: 'RESTAURANT', isFamily: false, notes: null });
    expect((await account(A)).expectedBalance).toBe(900);
  });

  it('desfazer mantém o que o dono mudou depois', async () => {
    const p = await create({ amount: 50, categoryName: 'GROCERIES' });
    send('a', out(50, { id: 't' }));
    await sync();
    const leg = (await entry(p.id)).legs[0];
    await call('PATCH', `/transactions/${leg.transaction.id}`, { categoryName: 'RESTAURANT' });
    await call('POST', `/pending/legs/${leg.id}/unlink`);
    expect((await call('GET', `/transactions/${leg.transaction.id}`)).body.data.categoryName).toBe('RESTAURANT');
  });

  it('dois iguais precisam de duas transações; descrição escolhe o par', async () => {
    const x = await create({ amount: 10, description: 'Café' });
    const y = await create({ amount: 10, description: 'Padaria' });
    send('a', out(10, { id: 't1', description: 'PADARIA CENTRAL' }));
    await sync();
    expect((await entry(y.id)).legs[0].status).toBe('MATCHED');
    expect((await entry(x.id)).legs[0].status).toBe('OPEN');
    send('a', out(10, { id: 't2', description: 'LANCHONETE' }));
    await sync();
    expect((await entry(x.id)).legs[0].status).toBe('MATCHED');
  });

  it('escolhe os pares que dão baixa no maior número de pendentes', () => {
    const pairs = assign([
      { leg: { id: 'l1' }, choices: [{ id: 't1' }, { id: 't2' }] },
      { leg: { id: 'l2' }, choices: [{ id: 't1' }] },
      { leg: { id: 'l3' }, choices: [{ id: 't1' }] },
    ]);
    expect(pairs.map(([l, t]) => `${l.id}-${t.id}`).sort()).toEqual(['l1-t2', 'l2-t1']);
  });

  it('valor diferente só sugere; recusar não volta; aceitar dá baixa', async () => {
    const p = await create({ amount: 50 });
    send('a', out(49.9, { id: 't' }), out(20, { id: 'longe' }));
    await sync();
    let s = (await open()).suggestions;
    expect(s).toMatchObject([{ entryId: p.id, transaction: { amount: -49.9 } }]);
    expect((await entry(p.id)).legs[0].status).toBe('OPEN');
    await call('POST', `/pending/legs/${s[0].legId}/reject`, { transactionId: s[0].transaction.id });
    expect((await open()).suggestions).toEqual([]);
    send('a', out(51, { id: 't2' }));
    await sync();
    s = (await open()).suggestions;
    await call('POST', `/pending/legs/${s[0].legId}/link`, { transactionId: s[0].transaction.id });
    expect((await entry(p.id)).legs[0]).toMatchObject({ status: 'MATCHED', matchedBy: 'MANUAL', transaction: { amount: -51 } });
  });

  it('fora do prazo, outra conta, outro sentido ou "não contar": não dá baixa', async () => {
    const p = await create({ amount: 50, date: day(-10) });
    send('a', out(50, { id: 'tarde' }), pluggyTx('a', { id: 'entrada', amount: 50, type: 'CREDIT', date: at(-10) }));
    send('b', pluggyTx('b', { id: 'outra', amount: -50, type: 'DEBIT', date: at(-10) }));
    await sync();
    expect((await entry(p.id)).legs[0].status).toBe('OPEN');
    const { suggestions } = await open(); // mesmo valor, até 15 dias
    expect(suggestions).toMatchObject([{ entryId: p.id, transaction: { accountId: A, date: day() } }]);
    await prisma.transaction.updateMany({ where: { externalId: 'tarde' }, data: { nature: 'IGNORED' } });
    expect((await open()).suggestions).toEqual([]);
    const other = await prisma.transaction.findFirstOrThrow({ where: { externalId: 'outra' } });
    expect((await call('POST', `/pending/legs/${p.legs[0].id}/link`, { transactionId: other.id })).status).toBe(400);
  });

  it('"Processando": em conta continua no previsto até concluir; no cartão já dá baixa', async () => {
    const p = await create({ amount: 50 });
    const c = await create({ accountId: CARD, amount: 80 });
    send('a', out(50, { id: 't', status: 'PENDING' }));
    send('card', buy(80, { id: 'c' }));
    await sync();
    expect((await entry(c.id)).legs[0]).toMatchObject({ status: 'MATCHED', processing: false });
    expect((await entry(p.id)).legs[0]).toMatchObject({ status: 'MATCHED', processing: true });
    expect((await open()).entries.map((e: { id: string }) => e.id)).toEqual([p.id]);
    expect((await account(A)).expectedBalance).toBe(950);
    pluggy.transactions.get('a')!.find((t) => t.id === 't')!.status = 'POSTED';
    pluggy.accounts.get(ITEM)![0].balance = 950;
    await sync();
    expect((await account(A)).expectedBalance).toBe(950);
    expect((await open()).entries).toEqual([]);
  });

  it('id trocado ou "processando" recriada mantém a ligação; apagada reabre', async () => {
    const p = await create({ amount: 50, categoryName: 'GROCERIES' });
    send('a', out(50, { id: 't1', description: 'LOJA' }), out(5, { id: 'fica' }));
    await sync();
    const first = (await entry(p.id)).legs[0].transaction.id;
    pluggy.transactions.get('a')!.find((t) => t.id === 't1')!.id = 't1-novo';
    await sync();
    expect((await entry(p.id)).legs[0].transaction.id).toBe(first);

    const q = await create({ amount: 70, categoryName: 'GROCERIES', date: day(-1) });
    send('a', out(70, { id: 'p1', status: 'PENDING', date: at(-1) }));
    await sync();
    const old = (await entry(q.id)).legs[0].transaction.id;
    pluggy.transactions.set('a', pluggy.transactions.get('a')!.filter((t) => t.id !== 'p1'));
    send('a', out(70, { id: 'p2', date: at() }));
    await sync();
    const relinked = (await entry(q.id)).legs[0];
    expect(relinked).toMatchObject({ status: 'MATCHED', processing: false });
    expect(relinked.transaction.id).toBe(old);
    expect((await call('GET', `/transactions/${relinked.transaction.id}`)).body.data.categoryName).toBe('GROCERIES');

    pluggy.transactions.set('a', pluggy.transactions.get('a')!.filter((t) => t.id !== 'p2'));
    await sync(); // ausente
    pluggy.items.set(ITEM, item(ITEM, { lastUpdatedAt: new Date(Date.now() + 60_000).toISOString() }));
    await sync(); // apagada
    expect((await entry(q.id)).legs[0]).toMatchObject({ status: 'OPEN', transaction: null });
  });

  it('parcelada: a 1ª parcela dá baixa em tudo; parcela de outra compra não baixa uma à vista', async () => {
    const meta = (n: number, total: number) => ({ installmentNumber: n, totalInstallments: total, purchaseDate: at() }) as never;
    const p = await create({ accountId: CARD, amount: 100, installments: 3 });
    const single = await create({ accountId: CARD, amount: 40 });
    send('card', buy(33.33, { id: 'x1', creditCardMetadata: meta(1, 3) }), buy(40, { id: 'y1', creditCardMetadata: meta(1, 5) }));
    await sync();
    expect((await entry(p.id)).legs[0].status).toBe('MATCHED');
    expect((await entry(single.id)).legs[0].status).toBe('OPEN');
  });

  it('cartão: estorno não é confundido com pagamento de fatura', async () => {
    const refund = await create({ accountId: CARD, kind: 'INCOME', amount: 60 });
    const pay = await create({ kind: 'BILL_PAYMENT', toAccountId: CARD, amount: 60 });
    send('card', pluggyTx('card', { id: 'pg', amount: -60, type: 'CREDIT', description: 'PAGAMENTO RECEBIDO', category: 'Credit card payment', date: at() }));
    await sync();
    const t = await prisma.transaction.findFirstOrThrow({ where: { externalId: 'pg' } });
    expect(t.nature).toBe('CARD_BILL_PAYMENT');
    expect((await entry(refund.id)).legs[0].status).toBe('OPEN');
    expect((await entry(pay.id)).legs.map((l: { status: string }) => l.status)).toEqual(['OPEN', 'MATCHED']);
    expect((await account(A)).expectedBalance).toBe(940); // a saída ainda conta
  });

  it('transferência: cada lado tem sua baixa, em dias diferentes', async () => {
    const p = await create({ kind: 'TRANSFER', toAccountId: B, amount: 150 });
    pluggy.accounts.get(ITEM)![0].balance = 850;
    send('a', out(150, { id: 's', category: 'Same person transfer' }));
    await sync();
    expect((await entry(p.id)).legs.map((l: { status: string }) => l.status)).toEqual(['MATCHED', 'OPEN']);
    expect((await projection()).expectedStartBalance).toBe(1500);
    pluggy.accounts.get(ITEM)![1].balance = 650;
    send('b', pluggyTx('b', { id: 'e', amount: 150, type: 'CREDIT', category: 'Same person transfer', date: at() }));
    await sync();
    expect((await open()).entries).toEqual([]);
    expect((await projection()).expectedStartBalance).toBe(1500);
    expect(await prisma.transferLink.count()).toBe(1);
  });

  it('"Já caiu": escolhe a transação na lista ou encerra sem ligação', async () => {
    const p = await create({ amount: 50 });
    send('a', out(80, { id: 't' }));
    await sync();
    const choices = (await call('GET', `/pending/legs/${p.legs[0].id}/choices`)).body.data;
    expect(choices).toMatchObject([{ amount: -80 }]);
    await call('POST', `/pending/${p.id}/settle`, {});
    expect(await account(A)).toMatchObject({ expectedBalance: 1000, pendingCount: 0 });
    expect(await prisma.transaction.count({ where: { accountId: A } })).toBe(1);
    expect((await call('POST', `/pending/${p.id}/remove`, {})).status).toBe(400);
    await call('POST', `/pending/${p.id}/restore`, {});
    expect((await account(A)).expectedBalance).toBe(950);
  });
});

describe('projeção sem contar duas vezes', () => {
  it('substitui só aquela ocorrência, continua após a baixa e volta se for removido', async () => {
    const rule = await prisma.recurringRule.create({
      data: { accountId: A, nature: 'EXPENSE', amount: -900, description: 'Aluguel', frequency: 'MONTHLY', startDate: today(), nextDate: today() },
    });
    const rent = async () => (await projection()).events.filter((e: { label: string }) => e.label === 'Aluguel').length;
    const initial = await rent();
    expect(initial).toBeGreaterThanOrEqual(1);
    const body = { kind: 'EXPENSE', accountId: A, amount: 880, date: day() };
    const { replaces } = (await call('POST', '/pending/check', body)).body.data;
    expect(replaces[0]).toMatchObject({ ref: `RULE:${rule.id}`, date: day(), label: 'Aluguel' });
    expect((await call('POST', '/pending/check', { ...body, amount: 500 })).body.data.replaces).toEqual([]);
    expect((await call('POST', '/pending/check', { ...body, accountId: B })).body.data.replaces).toEqual([]);
    expect((await call('POST', '/pending/check', { ...body, kind: 'INCOME' })).body.data.replaces).toEqual([]);

    const { ref, date, label } = replaces[0];
    const p = await create({ ...body, replaces: { ref, date, label } });
    expect(await rent()).toBe(initial - 1);
    expect((await call('POST', '/pending/check', body)).body.data.replaces).toEqual([]);
    send('a', out(880, { id: 'aluguel' }));
    await sync();
    expect((await entry(p.id)).legs[0].status).toBe('MATCHED');
    expect(await rent()).toBe(initial - 1);
    await call('POST', `/pending/legs/${p.legs[0].id}/unlink`);
    await call('POST', `/pending/${p.id}/remove`, {});
    expect(await rent()).toBe(initial);
  });

  it('recorrência atrasada e financiamento também podem ser substituídos', async () => {
    const series = await prisma.recurringSeries.create({
      data: {
        fingerprint: 'OUT|INTERNET', pattern: 'INTERNET', name: 'Internet', kind: 'BILL', direction: 'OUT', accountId: A, cadenceDays: 30, expectedAmount: 100, minAmount: 100, maxAmount: 100, lastAmount: 100,
        nextExpectedAt: addDays(today(), -2), firstSeenAt: addMonths(today(), -4), lastSeenAt: addMonths(today(), -1), occurrences: 4,
      },
    });
    const asset = await prisma.manualAsset.create({
      data: { name: 'Carro', kind: 'DEBT', value: 1, valuedAt: today(), installmentAmount: 700, totalInstallments: 10, paidInstallments: 2, firstDueDate: addMonths(addDays(today(), 3), -2) },
    });
    const check = async (amount: number) => (await call('POST', '/pending/check', { kind: 'EXPENSE', accountId: A, amount, date: day() })).body.data.replaces;
    const [internet] = await check(100);
    expect(internet).toMatchObject({ ref: `SERIES:${series.id}`, date: day(-2) });
    const [car] = await check(700);
    expect(car.ref).toBe(`FINANCING:${asset.id}`);
    const count = async (label: string) => (await projection()).events.filter((e: { label: string }) => e.label.startsWith(label)).length;
    const [i0, c0] = [await count('Internet'), await count('Carro')];
    await create({ amount: 100, replaces: { ref: internet.ref, date: internet.date, label: internet.label } });
    await create({ amount: 700, replaces: { ref: car.ref, date: car.date, label: car.label } });
    expect([await count('Internet'), await count('Carro')]).toEqual([i0 - 1, c0 - 1]);
  });

  it('pagar a fatura aberta não a conta de novo', async () => {
    send('card', buy(200, { id: 'compra' }));
    await sync();
    await prisma.account.update({ where: { id: CARD }, data: { closingDay: null, dueDay: 10 } });
    const before = (await projection()).nextMonth.balance;
    await create({ kind: 'BILL_PAYMENT', toAccountId: CARD, amount: 200, billMonth: monthKey(today()) });
    expect((await projection()).nextMonth.balance).toBeCloseTo(before, 2);
  });
});

describe('prazo mensal', () => {
  it('janela, fevereiro e virada do ano', () => {
    expect([isNoticeOpen('2026-11', d('2026-11-29')), isNoticeOpen('2026-11', d('2026-11-30'))]).toEqual([false, true]);
    expect([isNoticeOpen('2026-11', d('2026-12-05')), isNoticeOpen('2026-11', d('2026-12-06'))]).toEqual([true, false]);
    expect([isPastDeadline('2026-11', d('2026-12-05')), isPastDeadline('2026-11', d('2026-12-06'))]).toEqual([false, true]);
    expect(toYmd(reviewWindow('2028-02').noticeFrom)).toBe('2028-02-29');
    expect(toYmd(reviewWindow('2026-12').deadline)).toBe('2027-01-05');
    // "Ainda não caiu": só depois que o aviso abriu, e um mês por vez.
    expect(keptReviewMonth('2026-11', d('2026-11-20'))).toBe('2026-11');
    expect(keptReviewMonth('2026-11', d('2026-11-30'))).toBe('2026-12');
    expect(keptReviewMonth('2026-12', d('2026-12-03'))).toBe('2026-12');
    expect(keptReviewMonth('2026-12', d('2027-01-02'))).toBe('2027-01');
  });

  it('compra antiga registrada hoje usa o mês do registro', async () => {
    const p = await create({ amount: 10, date: day(-40) });
    expect(p.reviewMonth).toBe(monthKey(today()));
    expect(await cleanPending()).toBe(0);
  });
});

describe('limpeza', () => {
  const past = async (id: string) => prisma.pendingEntry.update({ where: { id }, data: { reviewMonth: shiftMonthKey(monthKey(today()), -2) } });
  let enabled: boolean;
  beforeEach(() => {
    enabled = env.SYNC_ENABLED;
  });
  afterEach(() => {
    (env as { SYNC_ENABLED: boolean }).SYNC_ENABLED = enabled;
  });

  it('sem sync: limpa, guarda no histórico, avisa uma vez e pode restaurar', async () => {
    (env as { SYNC_ENABLED: boolean }).SYNC_ENABLED = false;
    const p = await create({ amount: 50 });
    const kept = await create({ amount: 20 });
    await past(p.id);
    const newer = await create({ amount: 5 });
    await call('POST', `/pending/${newer.id}/remove`, {});
    const calls = pluggy.calls.length;
    expect(await cleanPending()).toBe(1);
    expect(pluggy.calls.length).toBe(calls);
    expect((await entry(p.id)).legs[0].status).toBe('EXPIRED');
    // O limpo agora vem primeiro no histórico, mesmo sendo o mais antigo.
    expect((await call('GET', '/pending?state=history')).body.data.entries[0].id).toBe(p.id);
    expect((await entry(kept.id)).legs[0].status).toBe('OPEN');
    expect((await account(A)).expectedBalance).toBe(980);
    expect((await call('GET', '/pending/status')).body.data.expiredIds).toEqual([p.id]);
    await call('POST', '/pending/expired/ack');
    expect((await call('GET', '/pending/status')).body.data.expiredIds).toEqual([]);

    const restored = (await call('POST', `/pending/${p.id}/restore`, {})).body.data;
    expect(restored).toMatchObject({ reviewMonth: monthKey(today()), legs: [{ status: 'OPEN' }] });
    expect(await cleanPending()).toBe(0);
  });

  it('com sync: dá a última chance ao banco antes de limpar', async () => {
    (env as { SYNC_ENABLED: boolean }).SYNC_ENABLED = true;
    const x = await create({ amount: 50 });
    const y = await create({ amount: 70 });
    await past(x.id);
    await past(y.id);
    send('a', out(50, { id: 'chegou' }));
    pluggy.items.set(ITEM, item(ITEM, { lastUpdatedAt: new Date(Date.now() + 60_000).toISOString() }));
    expect(await cleanPending()).toBe(1);
    expect((await entry(x.id)).legs[0].status).toBe('MATCHED');
    expect((await entry(y.id)).legs[0].status).toBe('EXPIRED');
  });

  it('banco com falha: limpa assim mesmo', async () => {
    (env as { SYNC_ENABLED: boolean }).SYNC_ENABLED = true;
    const p = await create({ amount: 50 });
    await past(p.id);
    pluggy.items.clear();
    expect(await cleanPending()).toBe(1);
    expect((await entry(p.id)).legs[0].status).toBe('EXPIRED');
  });

  it('desfazer depois do prazo entra no próximo aviso, sem sumir na hora', async () => {
    const p = await create({ amount: 50 });
    send('a', out(50, { id: 't' }));
    await sync();
    await past(p.id);
    await call('POST', `/pending/legs/${p.legs[0].id}/unlink`);
    expect((await entry(p.id)).reviewMonth).toBe(monthKey(today()));
    expect(await cleanPending()).toBe(0);
  });

  it('resolver todos de uma vez; transferência só mexe no lado aberto', async () => {
    const x = await create({ amount: 10 });
    const t = await create({ kind: 'TRANSFER', toAccountId: B, amount: 150 });
    send('a', out(150, { id: 's' }));
    await sync();
    expect((await call('POST', '/pending/bulk', { action: 'remove', ids: [x.id, t.id] })).status).toBe(200);
    expect((await entry(t.id)).legs.map((l: { status: string }) => l.status)).toEqual(['MATCHED', 'REMOVED']);
    expect((await open()).entries).toEqual([]);
    // Tudo ou nada.
    const y = await create({ amount: 33 });
    expect((await call('POST', '/pending/bulk', { action: 'settle', ids: [y.id, x.id] })).status).toBe(400);
    expect((await entry(y.id)).legs[0].status).toBe('OPEN');
  });
});
