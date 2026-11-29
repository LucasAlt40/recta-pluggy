/** Insights. */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dismissInsight, duplicates, insights, notifyInsights, overdraft, unusualCategories, commitments } from '../../src/ledger/insights.js';
import { detectRecurring } from '../../src/ledger/recurring.js';
import { createEntry, createInstallmentPurchase, runInTransaction } from '../../src/ledger/transactions.js';
import { dec } from '../../src/ledger/money.js';
import { createAccount, d, prisma, resetDatabase } from '../helpers/db.js';

let checkingId: string;
let cardId: string;
const entry = (accountId: string, description: string, amount: number, date: string, categoryName = 'GROCERIES') =>
  runInTransaction((db) => createEntry(db, { accountId, categoryName, amount: dec(amount), date: d(date), description }));
const all = () => runInTransaction((db) => insights(db));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-06-20T15:00:00Z'));
  await resetDatabase();
  checkingId = (await createAccount({ name: 'Conta', type: 'CHECKING', openingBalance: 1000 })).id;
  cardId = (await createAccount({ name: 'Cartão', type: 'CREDIT', creditLimit: 9000, closingDay: 8, dueDay: 15 })).id;
  for (const m of ['01', '02', '03', '04', '05']) {
    await entry(cardId, 'MERCADO BOM PRECO', 300, `2026-${m}-10`);
    await entry(cardId, 'MERCADO BOM PRECO', 200, `2026-${m}-25`); // depois do dia 20: fora da comparação
    await entry(checkingId, 'Pix recebido EMPRESA ABC LTDA', 4000, `2026-${m}-05`, 'SALARY');
  }
  await entry(checkingId, 'Pix recebido EMPRESA ABC LTDA', 4000, '2026-06-05', 'SALARY');
});
afterEach(() => vi.useRealTimers());
afterAll(() => prisma.$disconnect());

describe('gasto incomum', () => {
  it('compara o mês até hoje com os mesmos dias dos meses anteriores', async () => {
    await entry(cardId, 'MERCADO BOM PRECO', 450, '2026-06-03');
    await entry(cardId, 'MERCADO BOM PRECO', 450, '2026-06-12');
    const found = await runInTransaction((db) => unusualCategories(db));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ type: 'UNUSUAL_CATEGORY', severity: 'warning', amount: 600, data: { spent: 900, average: 300 } });
  });

  it('gasto normal não gera alerta', async () => {
    await entry(cardId, 'MERCADO BOM PRECO', 320, '2026-06-10');
    expect(await runInTransaction((db) => unusualCategories(db))).toEqual([]);
  });
});

describe('cobrança repetida', () => {
  it('mesmo cartão, loja e valor no mesmo dia; estornada não conta', async () => {
    await entry(cardId, 'NETFLIX.COM            SAO PAULO     BR', 59.9, '2026-06-04');
    await entry(cardId, 'NETFLIX.COM            SAO PAULO     BR', 59.9, '2026-06-04');
    await entry(cardId, 'PADARIA', 10, '2026-06-04'); // valor baixo: ignorado
    await entry(cardId, 'PADARIA', 10, '2026-06-04');
    const found = await runInTransaction((db) => duplicates(db));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ type: 'DUPLICATE', amount: 59.9 });

    const [a] = (found[0].data!.transactionIds as string[]);
    const refund = await entry(cardId, 'ESTORNO NETFLIX', -59.9, '2026-06-06');
    await prisma.transaction.update({ where: { id: refund.id }, data: { nature: 'REFUND', amount: dec(59.9), refundOfId: a } });
    expect(await runInTransaction((db) => duplicates(db))).toEqual([]);
  });
});

describe('compromissos sobre a renda', () => {
  it('parcelas + contas fixas sobre a renda recorrente', async () => {
    await runInTransaction((db) => createInstallmentPurchase(db, { accountId: cardId, categoryName: 'SHOPPING', amount: dec(6000), date: d('2026-06-12'), installments: 2 }));
    await runInTransaction((db) => detectRecurring(db));
    const [c] = await runInTransaction((db) => commitments(db));
    expect(c.type).toBe('COMMITMENTS');
    expect(c.data).toMatchObject({ income: 4000 });
    expect(c.severity).toBe((c.data!.ratio as number) > 0.7 ? 'alert' : (c.data!.ratio as number) > 0.5 ? 'warning' : 'info');
  });
});

describe('notificações e dispensa', () => {
  it('cria uma notificação por insight importante, não repete, e o dispensado some', async () => {
    await entry(cardId, 'MERCADO BOM PRECO', 900, '2026-06-12');
    const first = await runInTransaction((db) => notifyInsights(db));
    expect(first).toBeGreaterThan(0);
    expect(await runInTransaction((db) => notifyInsights(db))).toBe(0);

    const unusual = (await all()).find((i) => i.type === 'UNUSUAL_CATEGORY')!;
    await runInTransaction((db) => dismissInsight(db, unusual.key));
    expect((await all()).some((i) => i.key === unusual.key)).toBe(false);
    expect(await prisma.notification.findUnique({ where: { dedupeKey: unusual.key } })).toMatchObject({ status: 'ARCHIVED', type: 'INSIGHT' });
  });
});

describe('cheque especial', () => {
  it('avisa quando o banco informa limite usado', async () => {
    await prisma.account.update({ where: { id: checkingId }, data: { source: 'PLUGGY', providerDetails: { bankData: { overdraftUsedLimit: 250.75 } } } });
    const [o] = await runInTransaction((db) => overdraft(db));
    expect(o).toMatchObject({ type: 'OVERDRAFT', severity: 'warning', amount: 250.75 });
    await prisma.account.update({ where: { id: checkingId }, data: { providerDetails: { bankData: { overdraftUsedLimit: 0 } } } });
    expect(await runInTransaction((db) => overdraft(db))).toEqual([]);
  });
});
