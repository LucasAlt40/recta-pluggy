import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { setPluggyClientForTests, syncConnection } from '../../src/sync/sync.service.js';
import { installmentBaseDescription } from '../../src/sync/bills.js';
import { billTotals } from '../../src/ledger/bills.js';
import { num } from '../../src/ledger/money.js';
import { addDays, today, toYmd } from '../../src/ledger/dates.js';
import { buildApp } from '../../src/app.js';
import { SESSION_COOKIE, setPassword } from '../../src/modules/auth/auth.service.js';
import { bankAccount, cardAccount, createFakePluggy, item, pluggyTx, type FakePluggy } from '../helpers/fake-pluggy.js';
import { prisma, resetDatabase } from '../helpers/db.js';

const ITEM = '6f7b3c0e-8d2a-4b8e-9a1c-2d4e6f8a0b1c';
let pluggy: FakePluggy;

const at = (ymd: string) => `${ymd}T15:00:00.000Z`;
/** Bills come as plain dates at midnight UTC, like the real API. */
const day = (ymd: string) => `${ymd}T00:00:00.000Z`;
const bill = (id: string, closing: string, due: string, total: number) => ({ id, billClosingDate: day(closing), dueDate: day(due), totalAmount: total, minimumPaymentAmount: total * 0.15, payments: [] });

beforeEach(async () => {
  await resetDatabase();
  pluggy = createFakePluggy();
  setPluggyClientForTests(pluggy.client);
  pluggy.items.set(ITEM, item(ITEM));
  pluggy.accounts.set(ITEM, [bankAccount('bank', ITEM, 5000), cardAccount('card', ITEM, 300, 5000, 4700)]);
  // Bank data shaped like the owner's: closing ~day 28/29, due day 10; purchases carry billId.
  pluggy.bills.set('card', [bill('b-sep', '2026-09-29', '2026-10-10', 1200), bill('b-oct', '2026-10-28', '2026-11-10', 950.5)]);
  pluggy.transactions.set('card', [
    pluggyTx('card', { id: 'p1', amount: 700, type: 'DEBIT', category: 'Groceries', date: at('2026-09-15'), creditCardMetadata: { billId: 'b-sep' } }),
    pluggyTx('card', { id: 'p2', amount: 500, type: 'DEBIT', category: 'Shopping', date: at('2026-09-20'), creditCardMetadata: { billId: 'b-sep' } }),
    // Itaú-like: installment dated at the original purchase, but belongs to the October bill.
    pluggyTx('card', { id: 'p3', amount: 450.5, type: 'DEBIT', category: 'Shopping', date: at('2026-07-02'), description: 'LOJA X PARC 03/04', creditCardMetadata: { billId: 'b-oct', installmentNumber: 3, totalInstallments: 4, purchaseDate: at('2026-07-02') } }),
    pluggyTx('card', { id: 'p4', amount: 500, type: 'DEBIT', category: 'Groceries', date: at('2026-10-10'), creditCardMetadata: { billId: 'b-oct' } }),
    // Open bill (no billId yet) and a future installment.
    pluggyTx('card', { id: 'p5', amount: 80, type: 'DEBIT', category: 'Eating out', date: at('2026-11-05') }),
    pluggyTx('card', { id: 'p6', amount: 450.5, type: 'DEBIT', category: 'Shopping', date: at('2027-01-02'), description: 'LOJA X PARC 04/04', creditCardMetadata: { installmentNumber: 4, totalInstallments: 4, purchaseDate: at('2026-07-02') } }),
    // Payment of the September bill, made after it closed (listed by the bank in October's cycle).
    pluggyTx('card', { id: 'pay-sep', amount: -1200, type: 'CREDIT', operationType: 'PAGAMENTO_FATURA', date: at('2026-10-09'), creditCardMetadata: { billId: 'b-oct' } }),
  ]);
});
afterEach(() => setPluggyClientForTests(null));
afterAll(() => prisma.$disconnect());

const sync = async () => {
  const id = (await prisma.connection.findFirst())?.id ?? (await prisma.connection.create({ data: { pluggyItemId: ITEM } })).id;
  return syncConnection(id, 'MANUAL', { force: true });
};
const card = () => prisma.account.findUniqueOrThrow({ where: { pluggyAccountId: 'card' } });
const billOf = async (externalId: string) => (await prisma.transaction.findUniqueOrThrow({ where: { externalId }, include: { cardBill: true } })).cardBill!;

describe('faturas do banco', () => {
  it('guarda as faturas com datas reais e deduz fechamento e vencimento do cartão', async () => {
    await sync();
    const bills = await prisma.cardBill.findMany({ where: { origin: 'PROVIDER' }, orderBy: { closingDate: 'asc' } });
    expect(bills.map((b) => [toYmd(b.closingDate), toYmd(b.dueDate), num(b.providerTotal)])).toEqual([
      ['2026-09-29', '2026-10-10', 1200],
      ['2026-10-28', '2026-11-10', 950.5],
    ]);
    expect(await card()).toMatchObject({ closingDay: 28, dueDay: 10 });
  });

  it('cada compra fica em uma fatura: billId do banco manda, mesmo com a data da compra original', async () => {
    await sync();
    expect((await billOf('p1')).pluggyBillId).toBe('b-sep');
    expect((await billOf('p3')).pluggyBillId).toBe('b-oct');
    const open = await billOf('p5');
    expect(open.origin).toBe('INFERRED');
    expect(toYmd(open.closingDate)).toBe('2026-11-28');
    expect(toYmd((await billOf('p6')).closingDate)).toBe('2027-01-28');
  });

  it('pagamento feito depois do fechamento quita a fatura que ele paga (a de setembro)', async () => {
    await sync();
    const c = await card();
    const sep = await prisma.cardBill.findUniqueOrThrow({ where: { pluggyBillId: 'b-sep' } });
    const oct = await prisma.cardBill.findUniqueOrThrow({ where: { pluggyBillId: 'b-oct' } });
    const sepTotals = await billTotals(prisma, c, sep);
    expect(num(sepTotals.payments)).toBe(1200);
    expect(sepTotals.status).toBe('PAID');
    const octTotals = await billTotals(prisma, c, oct);
    expect(num(octTotals.owed)).toBe(950.5);
    expect(num(octTotals.payments)).toBe(0);
  });

  it('rodar de novo não duplica faturas, vínculos nem planos', async () => {
    await sync();
    await sync();
    expect(await prisma.cardBill.count({ where: { origin: 'PROVIDER' } })).toBe(2);
    expect(await prisma.billPayment.count()).toBe(1);
    expect(await prisma.installmentPlan.count()).toBe(1);
  });

  it('parcelas viram um plano só, com total = parcela × quantidade', async () => {
    await sync();
    const plan = await prisma.installmentPlan.findFirstOrThrow({ include: { transactions: true } });
    expect(plan.totalInstallments).toBe(4);
    expect(num(plan.totalAmount)).toBe(1802);
    expect(plan.description).toBe('LOJA X');
    expect(plan.transactions).toHaveLength(2);
    expect(installmentBaseDescription('LOJA EXEMPLO PARC 02/10 SAO PAULO')).toBe('LOJA EXEMPLO SAO PAULO');
  });

  it('API: fatura de outubro (fecha 28/10) mostra o total do banco e as compras dela', async () => {
    await sync();
    const app: FastifyInstance = await buildApp();
    await setPassword('senha-de-teste-segura');
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-requested-with': 'r' }, payload: { password: 'senha-de-teste-segura' } });
    const cookie = `${SESSION_COOKIE}=${login.cookies.find((x) => x.name === SESSION_COOKIE)!.value}`;
    const c = await card();
    const res = (await app.inject({ method: 'GET', url: `/api/transactions/credit-cards/${c.id}/invoice/2026-10`, headers: { cookie } })).json().data;
    await app.close();
    expect(res).toMatchObject({ source: 'PROVIDER_BILL', owed: 950.5, total: 950.5, currentExpenses: 950.5, minimumPayment: 142.58 });
    expect(res.invoiceTransactions.map((t: { amount: number }) => t.amount).sort()).toEqual([450.5, 500]);
  });

  it('cartão sem faturas no banco (404): compras ganham faturas inferidas', async () => {
    pluggy.bills.delete('card');
    await sync();
    const b = await billOf('p5');
    expect(b.origin).toBe('INFERRED');
    expect(await prisma.cardBill.count({ where: { origin: 'PROVIDER' } })).toBe(0);
  });

  it('estorno entra depois do fechamento, o banco o abate e o dono paga o restante: fatura quitada', async () => {
    pluggy.bills.set('card', [bill('b-oct', '2026-10-28', '2026-11-10', 1200.4)]);
    pluggy.transactions.set('card', [
      pluggyTx('card', { id: 'buy', amount: 1200.4, type: 'DEBIT', category: 'Shopping', date: at('2026-10-10'), creditCardMetadata: { billId: 'b-oct' } }),
      // Estorno da loja 6 dias depois do fechamento (cai no ciclo seguinte).
      pluggyTx('card', { id: 'refund', amount: -200.15, type: 'CREDIT', category: 'Shopping', operationType: 'PAGAMENTO', description: 'LOJA EXEMPLO SAO PAULO BR', date: at('2026-11-03') }),
      pluggyTx('card', { id: 'pay', amount: -1000.25, type: 'CREDIT', operationType: 'PAGAMENTO_FATURA', description: 'PGTO FATURA', date: at('2026-11-05') }),
      pluggyTx('card', { id: 'nov-buy', amount: 300, type: 'DEBIT', category: 'Groceries', date: at('2026-11-15') }),
    ]);
    await sync();
    const c = await card();
    const oct = await prisma.cardBill.findUniqueOrThrow({ where: { pluggyBillId: 'b-oct' } });
    const octTotals = await billTotals(prisma, c, oct);
    expect(num(octTotals.payments)).toBe(1200.4);
    expect(num(octTotals.total)).toBe(0);
    expect(octTotals.status).toBe('PAID');
    // O estorno não reduz de novo a fatura de novembro.
    const nov = await billOf('nov-buy');
    expect(num((await billTotals(prisma, c, nov)).owed)).toBe(300);
  });

  it('estorno maior que o restante: só a sobra abate a fatura nova', async () => {
    pluggy.bills.set('card', [bill('b-oct', '2026-10-28', '2026-11-10', 1000)]);
    pluggy.transactions.set('card', [
      pluggyTx('card', { id: 'buy', amount: 1000, type: 'DEBIT', category: 'Shopping', date: at('2026-10-10'), creditCardMetadata: { billId: 'b-oct' } }),
      pluggyTx('card', { id: 'pay', amount: -900, type: 'CREDIT', operationType: 'PAGAMENTO_FATURA', date: at('2026-11-02') }),
      pluggyTx('card', { id: 'refund', amount: -250, type: 'CREDIT', category: 'Shopping', description: 'LOJA X', date: at('2026-11-03') }),
      pluggyTx('card', { id: 'nov-buy', amount: 400, type: 'DEBIT', category: 'Groceries', date: at('2026-11-15') }),
    ]);
    await sync();
    const c = await card();
    const oct = await prisma.cardBill.findUniqueOrThrow({ where: { pluggyBillId: 'b-oct' } });
    expect((await billTotals(prisma, c, oct)).status).toBe('PAID');
    expect(num((await billTotals(prisma, c, await billOf('nov-buy'))).owed)).toBe(250);
  });

  it('fatura do banco: estorno que quitou a sobra da anterior não vira "saldo anterior" nem desconto', async () => {
    pluggy.bills.set('card', [bill('b-oct', '2026-10-28', '2026-11-10', 1000), bill('b-nov', '2026-11-28', '2026-12-10', 600)]);
    pluggy.transactions.set('card', [
      pluggyTx('card', { id: 'buy-oct', amount: 1000, type: 'DEBIT', category: 'Shopping', date: at('2026-10-10'), creditCardMetadata: { billId: 'b-oct' } }),
      pluggyTx('card', { id: 'pay', amount: -800, type: 'CREDIT', operationType: 'PAGAMENTO_FATURA', date: at('2026-11-02') }),
      // Estorno de 200 depois do fechamento: o banco usa para quitar o que sobrou de outubro.
      pluggyTx('card', { id: 'refund', amount: -200, type: 'CREDIT', category: 'Shopping', description: 'LOJA X', date: at('2026-11-03'), creditCardMetadata: { billId: 'b-nov' } }),
      pluggyTx('card', { id: 'buy-nov', amount: 600, type: 'DEBIT', category: 'Groceries', date: at('2026-11-15'), creditCardMetadata: { billId: 'b-nov' } }),
    ]);
    await sync();
    const c = await card();
    const nov = await prisma.cardBill.findUniqueOrThrow({ where: { pluggyBillId: 'b-nov' } });
    const totals = await billTotals(prisma, c, nov);
    expect(num(totals.owed)).toBe(600);
    expect(num(totals.previousBalance)).toBe(0); // não é um saldo anterior de +200
    expect(num(totals.charges)).toBe(400); // compras 600 - estorno 200
    // O que a fatura pede (600) = compras 600: o estorno de 200 foi para a fatura de outubro.
    expect(num(totals.owed) - num(totals.previousBalance) - num(totals.charges)).toBe(200);
  });

  it('pagou parte de fevereiro e o resto junto com março: as duas quitadas', async () => {
    pluggy.bills.set('card', [bill('b-feb', '2026-02-06', '2026-02-16', 500.3), bill('b-mar', '2026-03-06', '2026-03-16', 900.2)]);
    pluggy.transactions.set('card', [
      pluggyTx('card', { id: 'p-feb', amount: -100, type: 'CREDIT', operationType: 'PAGAMENTO_FATURA', date: at('2026-02-16') }),
      pluggyTx('card', { id: 'p-mar', amount: -1400.5, type: 'CREDIT', operationType: 'PAGAMENTO_FATURA', date: at('2026-03-16') }),
    ]);
    await sync();
    const c = await card();
    for (const id of ['b-feb', 'b-mar']) {
      const b = await prisma.cardBill.findUniqueOrThrow({ where: { pluggyBillId: id } });
      expect((await billTotals(prisma, c, b)).status).toBe('PAID');
    }
  });

  it('fatura fechada com total zero aparece quitada, não atrasada', async () => {
    pluggy.bills.set('card', [bill('b-zero', '2026-09-04', '2026-09-11', 0)]);
    pluggy.transactions.set('card', []);
    await sync();
    const b = await prisma.cardBill.findUniqueOrThrow({ where: { pluggyBillId: 'b-zero' } });
    expect((await billTotals(prisma, await card(), b)).status).toBe('PAID');
  });
});

describe('fatura mostrada no cartão', () => {
  it('fechou e não foi paga: mostra a fechada, não a nova vazia; depois de paga, mostra a nova', async () => {
    await setPassword('senha-de-teste-segura');
    const app = await buildApp();
    await app.ready();
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-requested-with': 'recta' }, payload: { password: 'senha-de-teste-segura' } });
    const cookie = `${SESSION_COOKIE}=${login.cookies.find((c) => c.name === SESSION_COOKIE)!.value}`;
    const closing = addDays(today(), -2);
    const due = addDays(today(), 8);
    const c = await prisma.account.create({ data: { name: 'Cartão', type: 'CREDIT', closingDay: closing.getUTCDate(), dueDay: due.getUTCDate() } });
    const b = await prisma.cardBill.create({ data: { accountId: c.id, periodStart: addDays(closing, -30), closingDate: closing, dueDate: due } });
    const tx = { accountId: c.id, description: 'Mercado', status: 'POSTED' as const };
    await prisma.transaction.create({ data: { ...tx, nature: 'EXPENSE', amount: -250, date: addDays(closing, -5), cardBillId: b.id } });
    const shown = async () => (await app.inject({ method: 'GET', url: '/api/transactions/credit-cards/current', headers: { cookie } })).json().data[c.id];

    expect(await shown()).toMatchObject({ kind: 'CLOSED', total: 250, status: 'CLOSED', month: toYmd(closing).slice(0, 7) });

    const payment = await prisma.transaction.create({ data: { ...tx, description: 'Pagamento', nature: 'CARD_BILL_PAYMENT', amount: 250, date: today() } });
    await prisma.billPayment.create({ data: { billId: b.id, transactionId: payment.id, amount: 250 } });
    expect(await shown()).toMatchObject({ kind: 'BILL', total: 0 });
    await app.close();
  });
});
