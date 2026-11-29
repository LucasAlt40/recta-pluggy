/**
 * Ledger rules. Each test is one financial invariant.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { balanceOf } from '../../src/ledger/balances.js';
import { billTotals, billWindowForMonth, ensureBill } from '../../src/ledger/bills.js';
import { dec, num } from '../../src/ledger/money.js';
import { monthTotals } from '../../src/ledger/reports.js';
import {
  adjustBalanceTo,
  createEntry,
  createInstallmentPurchase,
  createTransfer,
  deleteTransaction,
  payBill,
  runInTransaction,
  updateTransaction,
} from '../../src/ledger/transactions.js';
import { createAccount, d, prisma, resetDatabase } from '../helpers/db.js';

let checkingId: string;
let savingsId: string;
let cardId: string;

beforeEach(async () => {
  await resetDatabase();
  checkingId = (await createAccount({ type: 'CHECKING', openingBalance: 1000 })).id;
  savingsId = (await createAccount({ type: 'SAVINGS', openingBalance: 0 })).id;
  cardId = (await createAccount({ type: 'CREDIT', creditLimit: 5000, closingDay: 10, dueDay: 17 })).id;
});

afterEach(() => vi.useRealTimers());
afterAll(() => prisma.$disconnect());

const tx = <T>(fn: Parameters<typeof runInTransaction<T>>[0]) => runInTransaction(fn);
const account = (id: string) => prisma.account.findUniqueOrThrow({ where: { id } });
const balance = async (id: string) => num((await balanceOf(prisma, await account(id))).balance);
const debt = async (id: string) => num((await balanceOf(prisma, await account(id))).debt);
const buy = (amount: number, date: string, categoryName = 'GROCERIES') =>
  tx((db) => createEntry(db, { accountId: cardId, categoryName, amount: dec(amount), date: d(date) }));
const bill = async (month: string) => {
  const card = await account(cardId);
  const b = await ensureBill(prisma, card, billWindowForMonth(card, month));
  const t = await billTotals(prisma, card, b);
  return { total: num(t.total), charges: num(t.charges), payments: num(t.payments), previous: num(t.previousBalance), status: t.status };
};

describe('saldos derivados', () => {
  it('saldo = abertura + movimentos, recalculado a cada leitura', async () => {
    await tx((db) => createEntry(db, { accountId: checkingId, categoryName: 'SALARY', amount: dec(5000), date: d('2026-03-05') }));
    await tx((db) => createEntry(db, { accountId: checkingId, categoryName: 'FOOD', amount: dec(200), date: d('2026-03-10') }));
    expect(await balance(checkingId)).toBe(5800);
  });

  it('conta pode ficar negativa (cheque especial) sem erro', async () => {
    await tx((db) => createEntry(db, { accountId: checkingId, categoryName: 'HOUSING', amount: dec(1500), date: d('2026-03-10') }));
    expect(await balance(checkingId)).toBe(-500);
  });

  it('lançamento agendado (não pago) não mexe no saldo', async () => {
    await tx((db) => createEntry(db, { accountId: checkingId, categoryName: 'FOOD', amount: dec(200), date: d('2026-03-10'), status: 'SCHEDULED' }));
    expect(await balance(checkingId)).toBe(1000);
  });

  it('valores em Decimal: 0,1 + 0,2 dá exatamente 0,3', async () => {
    const zero = (await createAccount({ type: 'CASH' })).id;
    await tx((db) => createEntry(db, { accountId: zero, categoryName: 'SALES', amount: dec('0.1'), date: d('2026-03-01') }));
    await tx((db) => createEntry(db, { accountId: zero, categoryName: 'SALES', amount: dec('0.2'), date: d('2026-03-01') }));
    expect(await balance(zero)).toBe(0.3);
  });

  it('cartão: compra vira dívida e consome o limite', async () => {
    await buy(300, '2026-03-12');
    const b = await balanceOf(prisma, await account(cardId));
    expect(num(b.balance)).toBe(-300);
    expect(num(b.debt)).toBe(300);
    expect(num(b.availableLimit)).toBe(4700);
  });

  it('ajuste de saldo cria um ADJUSTMENT que não entra no resultado do mês', async () => {
    await tx(async (db) => adjustBalanceTo(db, checkingId, dec(1250), dec(await balance(checkingId))));
    expect(await balance(checkingId)).toBe(1250);
    const adj = await prisma.transaction.findFirstOrThrow({ where: { accountId: checkingId } });
    expect(adj.nature).toBe('ADJUSTMENT');
    const month = adj.date.toISOString().slice(0, 7);
    expect(num((await monthTotals(prisma, month)).income)).toBe(0);
  });
});

describe('cada evento conta uma vez no resultado', () => {
  it('compra no cartão é despesa no mês da compra; o pagamento da fatura não é', async () => {
    await buy(300, '2026-03-12');
    await tx((db) => payBill(db, { cardId, month: '2026-04', sourceAccountId: checkingId, date: d('2026-04-17') }));

    expect(num((await monthTotals(prisma, '2026-03')).expenses)).toBe(300);
    expect(num((await monthTotals(prisma, '2026-04')).expenses)).toBe(0);
    expect(await balance(checkingId)).toBe(700);
    expect(await debt(cardId)).toBe(0);
  });

  it('transferência entre contas próprias não é receita nem despesa', async () => {
    await tx((db) => createTransfer(db, { fromAccountId: checkingId, toAccountId: savingsId, amount: dec(400), date: d('2026-03-15') }));
    const totals = await monthTotals(prisma, '2026-03');
    expect(num(totals.income)).toBe(0);
    expect(num(totals.expenses)).toBe(0);
    expect(await balance(checkingId)).toBe(600);
    expect(await balance(savingsId)).toBe(400);
  });

  it('estorno no cartão reduz a despesa do mês e a dívida', async () => {
    await buy(300, '2026-03-12');
    await tx((db) => createEntry(db, { accountId: cardId, direction: 'INCOME', categoryName: 'GROCERIES', amount: dec(100), date: d('2026-03-20') }));
    const refund = await prisma.transaction.findFirstOrThrow({ where: { amount: { gt: 0 }, accountId: cardId } });
    expect(refund.nature).toBe('REFUND');
    expect(num((await monthTotals(prisma, '2026-03')).expenses)).toBe(200);
    expect(await debt(cardId)).toBe(200);
  });
});

describe('faturas', () => {
  beforeEach(async () => {
    await buy(100, '2026-03-05'); // fatura de março
    await buy(250, '2026-03-15'); // fatura de abril (10/03 a 09/04)
    await buy(50, '2026-04-09'); // último dia da fatura de abril
    await buy(999, '2026-04-10'); // dia do fechamento: fatura de maio
  });

  it('regressão M0: compra no dia do fechamento entra em uma fatura só', async () => {
    const april = await bill('2026-04');
    const may = await bill('2026-05');
    expect(april.charges).toBe(300);
    expect(may.charges).toBe(999);
  });

  it('fatura não paga leva o saldo para a seguinte', async () => {
    const april = await bill('2026-04');
    expect(april.previous).toBe(100);
    expect(april.total).toBe(400);
  });

  it('regressão M0: pagamento no vencimento (depois do fechamento) quita a fatura', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-04-17T15:00:00Z'));
    await tx((db) => payBill(db, { cardId, month: '2026-04', sourceAccountId: checkingId, date: d('2026-04-17') }));
    const april = await bill('2026-04');
    expect(april.payments).toBe(400);
    expect(april.total).toBe(0);
    expect(april.status).toBe('PAID');
    // A fatura de maio começa do zero: nada é cobrado duas vezes.
    expect((await bill('2026-05')).previous).toBe(0);
  });

  it('pagamento parcial deixa o restante devido', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-04-12T15:00:00Z'));
    await tx((db) => payBill(db, { cardId, month: '2026-04', sourceAccountId: checkingId, amount: dec(150), date: d('2026-04-12') }));
    const april = await bill('2026-04');
    expect(april.total).toBe(250);
    expect(april.status).toBe('PARTIAL');
    // Até o vencimento de abril o restante é cobrado na própria fatura de abril...
    expect((await bill('2026-05')).previous).toBe(0);
    // ...e só passa para maio se abril vencer sem ser paga.
    const aprilDue = billWindowForMonth(await account(cardId), '2026-04').dueDate;
    vi.setSystemTime(new Date(aprilDue.getTime() + 86_400_000 + 15 * 3_600_000));
    expect((await bill('2026-05')).previous).toBe(250);
  });

  it('desfazer o pagamento remove as duas pernas e reabre a fatura', async () => {
    const legs = await tx((db) => payBill(db, { cardId, month: '2026-04', sourceAccountId: checkingId, date: d('2026-04-17') }));
    await tx((db) => deleteTransaction(db, legs.in.id));
    expect(await prisma.transaction.count({ where: { id: { in: [legs.in.id, legs.out.id] } } })).toBe(0);
    expect((await bill('2026-04')).payments).toBe(0);
    expect(await balance(checkingId)).toBe(1000);
  });
});

describe('parcelamentos', () => {
  it('3x de 100: um plano, uma parcela por fatura, centavos na primeira', async () => {
    const rows = await tx((db) =>
      createInstallmentPurchase(db, { accountId: cardId, categoryName: 'ONLINE_SHOPPING', amount: dec(100), date: d('2026-03-20'), installments: 3 }),
    );
    expect(rows.map((r) => num(r.amount))).toEqual([-33.34, -33.33, -33.33]);
    expect(new Set(rows.map((r) => r.installmentPlanId)).size).toBe(1);
    expect(new Set(rows.map((r) => r.cardBillId)).size).toBe(3);
    expect((await bill('2026-04')).charges).toBe(33.34);
    expect((await bill('2026-05')).charges).toBe(33.33);
    // O limite fica comprometido pelo total.
    expect(await debt(cardId)).toBe(100);
  });
});

describe('edição e exclusão', () => {
  it('editar o valor de uma perna atualiza a outra', async () => {
    const legs = await tx((db) => createTransfer(db, { fromAccountId: checkingId, toAccountId: savingsId, amount: dec(400), date: d('2026-03-15') }));
    await tx((db) => updateTransaction(db, legs.in.id, { amount: dec(250) }));
    expect(await balance(checkingId)).toBe(750);
    expect(await balance(savingsId)).toBe(250);
  });

  it('excluir uma perna exclui a transferência inteira', async () => {
    const legs = await tx((db) => createTransfer(db, { fromAccountId: checkingId, toAccountId: savingsId, amount: dec(400), date: d('2026-03-15') }));
    await tx((db) => deleteTransaction(db, legs.out.id));
    expect(await balance(checkingId)).toBe(1000);
    expect(await balance(savingsId)).toBe(0);
  });

  it('mudar a data de uma compra muda a fatura dela', async () => {
    const t = await buy(80, '2026-04-05');
    const moved = await tx((db) => updateTransaction(db, t.id, { date: d('2026-04-12') }));
    expect(moved.cardBillId).not.toBe(t.cardBillId);
    expect((await bill('2026-04')).charges).toBe(0);
    expect((await bill('2026-05')).charges).toBe(80);
  });

  it('toda mudança fica na auditoria', async () => {
    const t = await buy(80, '2026-04-05');
    await tx((db) => updateTransaction(db, t.id, { amount: dec(90) }));
    await tx((db) => deleteTransaction(db, t.id));
    const actions = (await prisma.auditLog.findMany({ where: { entityId: t.id }, orderBy: { createdAt: 'asc' } })).map((a) => a.action);
    expect(actions).toEqual(['create', 'update', 'delete']);
  });

  it('calendário de gastos: total do mês = despesas líquidas do resumo, mesmo com estorno maior que o gasto do dia', async () => {
    const { heatmap } = await import('../../src/ledger/reports.js');
    await buy(100, '2026-03-10');
    await tx((db) => createEntry(db, { accountId: cardId, direction: 'INCOME', categoryName: 'GROCERIES', amount: dec(150), date: d('2026-03-12') }));
    await buy(80, '2026-03-12');
    const h = await heatmap(prisma, '2026-03');
    expect(h.data.find((x) => x.day === 12)!.amount).toBe(0);
    expect(h.total).toBe(num((await monthTotals(prisma, '2026-03')).expenses));
    expect(h.total).toBe(30);
  });
});
