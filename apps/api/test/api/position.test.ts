/** Dashboard position: net worth, month views, bills, installments, assets. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { SESSION_COOKIE, setPassword } from '../../src/modules/auth/auth.service.js';
import { createEntry, createInstallmentPurchase, createTransfer, payBill, runInTransaction } from '../../src/ledger/transactions.js';
import { dec } from '../../src/ledger/money.js';
import { financingStatus } from '../../src/ledger/financing.js';
import { createAccount, d, prisma, resetDatabase } from '../helpers/db.js';

let app: FastifyInstance;
let cookie: string;
let checkingId: string;
let cardId: string;

const call = async (method: string, url: string, payload?: unknown) => {
  const res = await app.inject({ method: method as never, url: `/api${url}`, headers: { 'x-requested-with': 'recta', cookie }, payload: payload as never });
  return { status: res.statusCode, body: res.body ? res.json() : null };
};
const tx = <T>(fn: Parameters<typeof runInTransaction<T>>[0]) => runInTransaction(fn);

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});
afterEach(() => vi.useRealTimers());

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-03-15T15:00:00Z'));
  await resetDatabase();
  await setPassword('senha-de-teste-segura');
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-requested-with': 'recta' }, payload: { password: 'senha-de-teste-segura' } });
  cookie = `${SESSION_COOKIE}=${res.cookies.find((c) => c.name === SESSION_COOKIE)!.value}`;

  checkingId = (await createAccount({ name: 'Conta', type: 'CHECKING', openingBalance: 1000 })).id;
  const savingsId = (await createAccount({ name: 'Poupança', type: 'SAVINGS' })).id;
  cardId = (await createAccount({ name: 'Cartão', type: 'CREDIT', creditLimit: 5000, closingDay: 10, dueDay: 17 })).id;

  await tx((db) => createEntry(db, { accountId: checkingId, categoryName: 'SALARY', amount: dec(3000), date: d('2026-02-05') }));
  await tx((db) => createEntry(db, { accountId: checkingId, categoryName: 'SALARY', amount: dec(5000), date: d('2026-03-05') }));
  await tx((db) => createTransfer(db, { fromAccountId: checkingId, toAccountId: savingsId, amount: dec(400), date: d('2026-03-06') }));
  await tx((db) => createEntry(db, { accountId: cardId, categoryName: 'GROCERIES', amount: dec(100), date: d('2026-03-05') })); // fatura de março
  await tx((db) => createInstallmentPurchase(db, { accountId: cardId, categoryName: 'ONLINE_SHOPPING', amount: dec(300), date: d('2026-03-12'), installments: 3 }));
  await tx((db) => payBill(db, { cardId, month: '2026-03', sourceAccountId: checkingId, amount: dec(40), date: d('2026-03-14') }));
});

const position = async () => (await call('GET', '/dashboard/position?month=2026-03')).body.data;

describe('posição', () => {
  it('patrimônio = contas + ativos − dívida do cartão (com parcelas futuras) − dívidas', async () => {
    await call('POST', '/assets', { name: 'Carro', kind: 'VEHICLE', value: 50000, valuedAt: '2026-01-10' });
    await call('POST', '/assets', { name: 'Empréstimo do pai', kind: 'DEBT', value: 2000 });
    const nw = (await position()).netWorth;
    expect(nw.groups).toEqual({ CASH: 8960, INVESTMENTS: 0, MANUAL_ASSETS: 50000, CARD_DEBT: -360, MANUAL_DEBTS: -2000 });
    expect(nw.total).toBe(56600);
    expect(nw.assets).toBe(58960);
    expect(nw.liabilities).toBe(2360);
  });

  it('mês por competência e por caixa: transferência entre contas fica fora; fatura paga conta no caixa', async () => {
    const m = (await position()).month;
    expect(m.accrual).toEqual({ income: 5000, expenses: 200, result: 4800 });
    expect(m.cash).toEqual({ inflow: 5000, outflow: 40, cardBillsPaid: 40, result: 4960 });
  });

  it('próximas faturas: fechada em aberto + atual, sem contar o saldo carregado duas vezes', async () => {
    const bills = (await position()).upcomingBills;
    expect(bills.map((b: { dueDate: string; total: number; isClosed: boolean }) => [b.dueDate, b.total, b.isClosed])).toEqual([
      ['2026-03-17', 60, true],
      ['2026-04-17', 100, false],
    ]);
  });

  it('compromissos: parcelas por mês de vencimento', async () => {
    const c = (await position()).commitments;
    expect(c.total).toBe(300);
    expect(c.activePlans).toBe(1);
    expect(c.months.slice(0, 4).map((m: { month: string; total: number }) => [m.month, m.total])).toEqual([
      ['2026-04', 100],
      ['2026-05', 100],
      ['2026-06', 100],
      ['2026-07', 0],
    ]);
  });

  it('média histórica usa só os meses anteriores com dados', async () => {
    expect((await position()).historicalAverage).toEqual({ months: 1, income: 3000, expense: 0, balance: 3000 });
  });

  it('sem conexões, sem histórico de saldos', async () => {
    const p = await position();
    expect(p.connections).toEqual([]);
    expect(p.netWorthHistory).toEqual([]);
  });
});

describe('ativos manuais', () => {
  it('nova avaliação atualiza o valor; histórico guardado; excluir a última avaliação não é possível', async () => {
    const car = (await call('POST', '/assets', { name: 'Carro', kind: 'VEHICLE', value: 50000, valuedAt: '2026-01-10' })).body.data;
    const updated = (await call('POST', `/assets/${car.id}/valuations`, { value: 48000, valuedAt: '2026-03-01' })).body.data;
    expect(updated).toMatchObject({ value: 48000, valuedAt: '2026-03-01' });
    expect(updated.valuations.map((v: { value: number }) => v.value)).toEqual([48000, 50000]);
    expect((await position()).netWorth.groups.MANUAL_ASSETS).toBe(48000);

    // Avaliação antiga lançada depois não muda o valor atual.
    const back = (await call('POST', `/assets/${car.id}/valuations`, { value: 51000, valuedAt: '2025-12-01' })).body.data;
    expect(back.value).toBe(48000);

    const latest = back.valuations[0];
    const afterDelete = (await call('DELETE', `/assets/${car.id}/valuations/${latest.id}`)).body.data;
    expect(afterDelete).toMatchObject({ value: 50000, valuedAt: '2026-01-10' });

    const only = (await call('POST', '/assets', { name: 'Moto', value: 9000 })).body.data;
    const kept = (await call('DELETE', `/assets/${only.id}/valuations/${only.valuations[0].id}`)).body.data;
    expect(kept.valuations).toHaveLength(1);
  });

  it('fora do patrimônio quando o dono desmarca; excluir remove tudo', async () => {
    const car = (await call('POST', '/assets', { name: 'Carro', kind: 'VEHICLE', value: 50000 })).body.data;
    await call('PATCH', `/assets/${car.id}`, { includeInNetWorth: false });
    expect((await position()).netWorth.groups.MANUAL_ASSETS).toBe(0);
    expect((await call('DELETE', `/assets/${car.id}`)).status).toBe(200);
    expect(await prisma.manualAssetValuation.count()).toBe(0);
  });

  it('valor negativo é recusado', async () => {
    expect((await call('POST', '/assets', { name: 'X', value: -1 })).status).toBe(400);
  });
});

describe('financiamento', () => {
  const create = async () =>
    (
      await call('POST', '/assets', {
        name: 'Financiamento do carro',
        kind: 'DEBT',
        financing: { installmentAmount: 1000, totalInstallments: 10, paidInstallments: 2, nextDueDate: '2026-03-15', paymentPattern: 'BANCO XZ', lateFee: 20, dailyInterest: 5 },
      })
    ).body.data;
  const boleto = (amount: number, date: string) =>
    tx((db) => createEntry(db, { accountId: checkingId, categoryName: 'LOANS', amount: dec(amount), date: d(date), description: 'Pagamento de boleto BANCO XZ SA' }));
  const status = async (id: string, now: string) => financingStatus(prisma, await prisma.manualAsset.findUniqueOrThrow({ where: { id } }), d(now));

  it('dívida = parcelas restantes × parcela; parcela atual vence hoje', async () => {
    const f = await create();
    expect(f.value).toBe(8000);
    expect(f.financing).toMatchObject({ paid: 2, remaining: 8, lastDueDate: '2026-10-15', next: { number: 3, dueDate: '2026-03-15', state: 'DUE_TODAY', amountDue: 1000 } });
    expect((await position()).netWorth.groups.MANUAL_DEBTS).toBe(-8000);
  });

  it('em atraso: multa uma vez + juros por dia entram no valor devido', async () => {
    const f = await create();
    const s = await status(f.id, '2026-03-18');
    expect(s?.next).toMatchObject({ state: 'OVERDUE', daysLate: 3, lateCharges: 35, amountDue: 1035 });
    expect(s?.outstanding).toBe(8035);
  });

  it('boleto do banco baixa uma parcela sozinho; valor menor ou pagamento antigo não contam', async () => {
    const f = await create();
    await boleto(1000, '2026-03-10'); // antes da contagem do dono
    await boleto(50, '2026-03-15'); // não cobre uma parcela
    await boleto(1000, '2026-03-15');
    const s = await status(f.id, '2026-03-15');
    expect(s).toMatchObject({ paid: 3, remaining: 7, outstanding: 7000, next: { number: 4, dueDate: '2026-04-15', state: 'UPCOMING' } });
    expect(s?.detectedPayments).toHaveLength(1);
    // Pago com atraso (valor maior por causa dos encargos) também conta.
    await boleto(1035, '2026-04-18');
    expect((await status(f.id, '2026-04-18'))?.paid).toBe(4);
  });

  it('última parcela paga encerra o financiamento', async () => {
    const f = (await call('POST', '/assets', { name: 'X', kind: 'DEBT', financing: { installmentAmount: 100, totalInstallments: 3, paidInstallments: 2, nextDueDate: '2026-03-20', paymentPattern: 'BANCO XZ' } })).body.data;
    await boleto(100, '2026-03-16');
    await boleto(100, '2026-04-16'); // a mais: ignorado
    expect(await status(f.id, '2026-04-20')).toMatchObject({ paid: 3, remaining: 0, outstanding: 0, next: null });
  });

  it('financiamento ligado ao bem; editar refaz a contagem; aparece na posição', async () => {
    const car = (await call('POST', '/assets', { name: 'Carro', kind: 'VEHICLE', value: 50000 })).body.data;
    const f = (await call('POST', '/assets', { name: 'Financiamento', kind: 'DEBT', securedByAssetId: car.id, financing: { installmentAmount: 1000, totalInstallments: 10, paidInstallments: 2, nextDueDate: '2026-03-15' } })).body.data;
    const p = await position();
    expect(p.financings[0]).toMatchObject({ name: 'Financiamento', securedBy: { id: car.id, name: 'Carro' }, remaining: 8 });
    // contas 8.960 − cartão 360 + carro 50.000 − financiamento 8.000
    expect(p.netWorth.total).toBe(50600);
    const edited = (await call('PATCH', `/assets/${f.id}`, { financing: { installmentAmount: 1000, totalInstallments: 10, paidInstallments: 5, nextDueDate: '2026-04-15' } })).body.data;
    expect(edited.financing).toMatchObject({ paid: 5, next: { number: 6, dueDate: '2026-04-15' } });
    expect(edited.value).toBe(5000);
  });
});

describe('cartão sem dados de fatura', () => {
  it('banco informa dívida mas não manda faturas nem compras: aparece no fim, sem entrar na previsão', async () => {
    const pp = await createAccount({ name: 'Banco X Card', type: 'CREDIT', creditLimit: 3000 });
    await prisma.account.update({ where: { id: pp.id }, data: { source: 'PLUGGY', providerBalance: dec(2000), availableCreditLimit: dec(1000) } });
    const bills = (await position()).upcomingBills;
    expect(bills[bills.length - 1]).toMatchObject({ accountName: 'Banco X Card', total: 2000, noBillData: true });
    const p = (await call('GET', '/dashboard/projection')).body.data;
    expect(p.events.some((e: { label: string }) => e.label.includes('Banco X'))).toBe(false);
  });
});

describe('orçamento sugerido', () => {
  it('média dos 3 meses anteriores por categoria, arredondada para cima de 50; criar aplica só os escolhidos', async () => {
    for (const date of ['2026-01-10', '2026-02-10', '2026-03-12']) {
      await tx((db) => createEntry(db, { accountId: cardId, categoryName: 'GROCERIES', amount: dec(300), date: d(date) }));
    }
    const s = (await call('POST', '/budgets/suggest', { month: '2026-04' })).body.data.suggestions;
    expect(s[0]).toMatchObject({ categoryName: 'GROCERIES', average: 333.33, suggested: 350 });
    expect(s.some((x: { categoryName: string }) => x.categoryName === 'ONLINE_SHOPPING')).toBe(false); // < R$ 50/mês
    const applied = (await call('POST', '/budgets/suggest', { month: '2026-04', apply: ['GROCERIES'] })).body.data;
    expect(applied.created).toBe(1);
    const again = (await call('POST', '/budgets/suggest', { month: '2026-04' })).body.data.suggestions;
    expect(again.some((x: { categoryName: string }) => x.categoryName === 'GROCERIES')).toBe(false); // já tem orçamento
  });
});

describe('meus, da família e tudo', () => {
  const markGroceriesAsFamily = async () => {
    const t = await prisma.transaction.findFirstOrThrow({ where: { accountId: cardId, category: { key: 'GROCERIES' } } });
    expect((await call('PATCH', `/transactions/${t.id}`, { isFamily: true })).status).toBe(200);
  };
  type Bill = { dueDate: string; total: number };
  const bills = async (who: string) =>
    ((await call('GET', `/dashboard/position?month=2026-03&who=${who}`)).body.data.expectedBills as Bill[]).map((b) => [b.dueDate, b.total]);

  it('faturas: a parte da família sai dos meus e vira a parte da família', async () => {
    await markGroceriesAsFamily();
    // Março: R$ 100 de mercado (família) − R$ 40 pagos = 60, todos da família. Abril: parcela minha.
    expect(await bills('all')).toEqual([['2026-03-17', 60], ['2026-04-17', 100]]);
    expect(await bills('mine')).toEqual([['2026-04-17', 100]]);
    expect(await bills('family')).toEqual([['2026-03-17', 60]]);
  });

  it('mês: despesas e mapa de calor separados', async () => {
    await markGroceriesAsFamily();
    const month = async (who: string) => (await call('GET', `/dashboard/position?month=2026-03&who=${who}`)).body.data.month.accrual;
    expect(await month('mine')).toEqual({ income: 5000, expenses: 100, result: 4900 });
    expect(await month('family')).toEqual({ income: 0, expenses: 100, result: -100 });
    const overview = (await call('GET', '/dashboard/overview?month=2026-03&who=mine')).body.data;
    expect(overview.summary).toMatchObject({ totalIncome: 5000, totalExpense: 100 });
    expect((await call('GET', '/transactions/heatmap?month=2026-03&who=family')).body.data.total).toBe(100);
  });

  it('projeção: meus partem do saldo sem a parte da família; família parte de zero', async () => {
    await markGroceriesAsFamily();
    const proj = async (who: string) => (await call('GET', `/dashboard/projection?who=${who}`)).body.data;
    const family = await proj('family');
    expect(family.expectedStartBalance).toBe(0);
    expect(family.events.filter((e: { kind: string }) => e.kind === 'CARD_BILL').map((e: { amount: number }) => e.amount)).toContain(-60);
    const mine = await proj('mine');
    expect(mine.expectedStartBalance).toBe((await proj('all')).expectedStartBalance);
    expect(mine.events.some((e: { kind: string; date: string }) => e.kind === 'CARD_BILL' && e.date === '2026-03-17')).toBe(false);
  });
});
