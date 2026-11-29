/** Recurring series and cash projection. */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { counterpartyKey, counterpartyName, detectRecurring } from '../../src/ledger/recurring.js';
import { projection, variableSpending } from '../../src/ledger/projection.js';
import { createEntry, runInTransaction } from '../../src/ledger/transactions.js';
import { dec } from '../../src/ledger/money.js';
import { createAccount, d, prisma, resetDatabase } from '../helpers/db.js';

let checkingId: string;
let cardId: string;

const entry = (accountId: string, description: string, amount: number, date: string, categoryName = 'OTHER_EXPENSES') =>
  runInTransaction((db) => createEntry(db, { accountId, categoryName, amount: dec(amount), date: d(date), description }));
const detect = () => runInTransaction((db) => detectRecurring(db));
const series = (name: RegExp) => prisma.recurringSeries.findMany().then((all) => all.find((s) => name.test(s.name)));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-06-20T15:00:00Z'));
  await resetDatabase();
  checkingId = (await createAccount({ name: 'Conta', type: 'CHECKING', openingBalance: 1000 })).id;
  cardId = (await createAccount({ name: 'Cartão', type: 'CREDIT', creditLimit: 5000, closingDay: 8, dueDay: 15 })).id;
  for (const m of ['01', '02', '03', '04', '05', '06']) {
    await entry(cardId, 'NETFLIX.COM            SAO PAULO     BR', 39.9, `2026-${m}-05`);
    await entry(cardId, 'EBN*SPOTIFY            CURITIBA      BR', ['01', '02', '03'].includes(m) ? 34.9 : 40.9, `2026-${m}-07`);
    for (const day of ['02', '09', '16', '23']) await entry(cardId, 'MERCADO BOM PRECO      RECIFE        BR', 80 + Number(day), `2026-${m}-${day}`, 'GROCERIES');
  }
  for (const [m, v] of [['03', 5000], ['04', 5100], ['05', 4900], ['06', 5000]] as const) {
    await entry(checkingId, 'Pix recebido EMPRESA ABC LTDA', v, `2026-${m}-05`, 'SALARY');
  }
  for (const m of ['01', '02', '03']) await entry(checkingId, 'PAG BOLETO      ACADEMIA FORCA', 99, `2026-${m}-10`);
  await entry(cardId, 'ANUIDADE CLUBE         SAO PAULO     BR', 199, '2025-06-10');
  await entry(cardId, 'ANUIDADE CLUBE         SAO PAULO     BR', 199, '2026-06-10');
});
afterEach(() => vi.useRealTimers());
afterAll(() => prisma.$disconnect());

describe('contraparte', () => {
  it('tira prefixos do banco, datas, cidade e país', () => {
    expect(counterpartyKey({ description: 'COMPRA C/CARTAO 02/01 10:00 NETFLIX ENTRETENIMEN' })).toBe('NETFLIX ENTRETENIMEN');
    expect(counterpartyKey({ description: 'PIX - ENVIADO   02/01 10:00 LOJA EXEMPLO FINANCIAM' })).toBe('LOJA EXEMPLO FINANCIAM');
    expect(counterpartyKey({ description: 'EBN*SPOTIFY            CURITIBA      BR' })).toBe('SPOTIFY');
    expect(counterpartyKey({ description: 'x', merchantName: 'SPOTIFY BRASIL SERVICOS DIGITAIS LTDA' })).toBe('SPOTIFY BRASIL SERVICOS');
    expect(counterpartyName({ description: 'Pagamento de boleto BANCO XZ SA' })).toBe('Banco XZ');
    expect(counterpartyKey({ description: 'PAG BOLETO      BANCO XZ SA' })).toBe('BANCO XZ');
    expect(counterpartyName({ description: 'PARCELA CREDITO PESSOAL - CONTR 123456789 PARC 001/008 - DOCTO: 1234567' })).toBe('Parcela Credito Pessoal');
    expect(counterpartyName({ description: 'x', counterpartyName: 'AB&C SOFTWARE S/A' })).toBe('AB&C Software');
    expect(counterpartyName({ description: 'x', counterpartyName: 'EXEMPLO S.A.' })).toBe('Exemplo');
    expect(counterpartyName({ description: 'LOJAONLINE*PEDID02/05' })).toBe('Lojaonline Pedid');
    expect(counterpartyName({ description: 'SUPER BOM LOJA 10A02/02' })).toBe('Super Bom Loja');
    expect(counterpartyName({ description: 'x', counterpartyName: 'XZ FINANCEIRA S/A - CREDITO, F' })).toBe('XZ Financeira');
    expect(counterpartyName({ description: 'PAGTO ELETRON  COBRANCA - BANCO EXEMPLO S/A - DOCTO: 12' })).toBe('Banco Exemplo');
    expect(counterpartyKey({ description: 'LOJA COM DE ALIMENTOS  RECIFE    BR' })).toBe('LOJA COM DE');
  });
});

describe('séries', () => {
  it('assinatura mensal no cartão: valor, próximo dia e mudança de preço', async () => {
    await detect();
    expect(await series(/Netflix/i)).toMatchObject({ kind: 'SUBSCRIPTION', cadenceDays: 30, occurrences: 6, isActive: true, nextExpectedAt: d('2026-07-05') });
    const spotify = await series(/Spotify/i);
    expect(Number(spotify?.expectedAmount)).toBe(40.9);
    expect(Number(spotify?.previousAmount)).toBe(34.9);
    expect(spotify?.priceChangedAt).toEqual(d('2026-04-07'));
  });

  it('salário com valor variável vira receita mensal; mercado do dia a dia não é série', async () => {
    await detect();
    const salary = await series(/Empresa ABC/i);
    expect(salary).toMatchObject({ kind: 'INCOME', direction: 'IN', occurrences: 4 });
    expect(Number(salary?.expectedAmount)).toBe(5000);
    expect(await series(/Mercado/i)).toBeUndefined();
  });

  it('assinatura que parou fica inativa; anual é reconhecida', async () => {
    await detect();
    expect(await series(/Academia/i)).toMatchObject({ isActive: false, kind: 'BILL' });
    expect(await series(/Anuidade/i)).toMatchObject({ cadenceDays: 365, nextExpectedAt: d('2027-06-10'), isActive: true });
  });

  it('é idempotente, liga as transações e mantém a decisão do dono', async () => {
    await detect();
    const netflix = (await series(/Netflix/i))!;
    expect(await prisma.transaction.count({ where: { recurringSeriesId: netflix.id } })).toBe(6);
    await prisma.recurringSeries.update({ where: { id: netflix.id }, data: { status: 'IGNORED', name: 'Netflix da casa' } });
    const again = await detect();
    expect(again.created).toBe(0);
    expect(await prisma.recurringSeries.findUnique({ where: { id: netflix.id } })).toMatchObject({ status: 'IGNORED', name: 'Netflix da casa' });
  });
});

describe('salário em duas partes', () => {
  const pay = (date: string, v: number) => entry(checkingId, 'TRANSF SALDO C/SAL P/CC - BCO 999 AGE 00001 - DOCTO: 100', v, date, 'SALARY');

  it('adiantamento e salário viram duas receitas mensais, já com 2 meses', async () => {
    await pay('2026-05-04', 1000);
    await pay('2026-05-19', 1800);
    await pay('2026-06-04', 1400);
    await pay('2026-06-17', 1600);
    await detect();
    const all = await prisma.recurringSeries.findMany({ where: { name: { startsWith: 'Salário' } }, orderBy: { nextExpectedAt: 'asc' } });
    expect(all.map((s) => [s.name, Number(s.expectedAmount), s.nextExpectedAt])).toEqual([
      ['Salário (dia 4)', 1200, d('2026-07-04')],
      ['Salário (dia 18)', 1700, d('2026-07-18')],
    ]);
    const p = await runInTransaction((db) => projection(db));
    expect(p.events.filter((e) => e.label.startsWith('Salário')).map((e) => [e.date, e.amount])).toEqual([
      ['2026-07-04', 1200],
      ['2026-07-18', 1700],
    ]);
  });

  it('com 3 meses continua dividido; receita comum com 2 meses ainda não é série', async () => {
    for (const [dt, v] of [['2026-04-04', 1000], ['2026-04-18', 800], ['2026-05-04', 1100], ['2026-05-18', 800], ['2026-06-03', 1050], ['2026-06-17', 850]] as const) await pay(dt, v);
    await entry(checkingId, 'Pix recebido FULANO DE TAL', 300, '2026-05-10', 'OTHER_INCOME');
    await entry(checkingId, 'Pix recebido FULANO DE TAL', 300, '2026-06-10', 'OTHER_INCOME');
    await detect();
    expect(await prisma.recurringSeries.count({ where: { name: { startsWith: 'Salário (dia' } } })).toBe(2);
    expect(await series(/Fulano/i)).toBeUndefined();
  });
});

describe('reembolso mensal', () => {
  it('alguém que paga de volta uma parcela todo mês vira entrada recorrente, por conta', async () => {
    for (const m of ['03', '04', '05', '06']) {
      const t = await entry(checkingId, 'PIX RECEBIDO - REM  FULANO DE TAL', 150.25, `2026-${m}-10`, 'LOANS');
      await prisma.transaction.update({ where: { id: t.id }, data: { nature: 'REFUND', amount: dec(150.25) } });
    }
    await detect();
    const s = await series(/Reembolso/);
    expect(s).toMatchObject({ kind: 'INCOME', direction: 'IN', occurrences: 4, isActive: true, nextExpectedAt: d('2026-07-10') });
    const p = await runInTransaction((db) => projection(db));
    expect(p.events.find((e) => e.label.startsWith('Reembolso'))).toMatchObject({ date: '2026-07-10', amount: 150.25 });
  });
});

describe('projeção', () => {
  it('saldo dia a dia: salário previsto entra, série ignorada sai', async () => {
    await detect();
    const p = await runInTransaction((db) => projection(db));
    const salary = p.events.find((e) => /Empresa ABC/i.test(e.label));
    expect(salary).toMatchObject({ date: '2026-07-05', amount: 5000, kind: 'RECURRING' });
    // Netflix é no cartão: entra na fatura, não sai direto da conta.
    expect(p.events.some((e) => e.kind === 'RECURRING' && /Netflix/i.test(e.label))).toBe(false);
    const total = p.events.reduce((s, e) => s + e.amount, 0);
    expect(p.days[p.days.length - 1].balance).toBeCloseTo(p.startBalance + total, 2);
    expect(p.incomeGap).toBeNull();

    const s = (await series(/Empresa ABC/i))!;
    await prisma.recurringSeries.update({ where: { id: s.id }, data: { status: 'IGNORED' } });
    const without = await runInTransaction((db) => projection(db));
    expect(without.events.some((e) => /Empresa ABC/i.test(e.label))).toBe(false);
    expect(without.incomeGap).not.toBeNull();
  });

  it('gasto do dia a dia: média dos 3 meses cheios anteriores, sem assinaturas; débito vira saída semanal', async () => {
    await detect();
    const v = await runInTransaction((db) => variableSpending(db, d('2026-06-20')));
    expect(v.cards.get(cardId)).toBeCloseTo(82 + 89 + 96 + 103, 2); // mercado (Netflix/Spotify são assinaturas)
    expect(v.bank).toBe(0); // academia é série
    await entry(checkingId, 'PADARIA DO ZE', 120, '2026-05-15');
    const p = await runInTransaction((db) => projection(db));
    const weekly = p.events.filter((e) => e.kind === 'VARIABLE');
    expect(weekly.length).toBeGreaterThan(0);
    expect(weekly[0].amount).toBeCloseTo(-((120 / 3) * 12) / 52, 2);
  });

  it('faturas: a aberta pelo valor atual; as seguintes estimadas com parcelas + assinaturas do cartão', async () => {
    await detect();
    const p = await runInTransaction((db) => projection(db));
    const bills = p.events.filter((e) => e.kind === 'CARD_BILL');
    expect(bills.length).toBeGreaterThan(0);
    expect(bills.every((b) => b.amount < 0 && b.label.includes('Cartão'))).toBe(true);
    const estimated = bills.find((b) => b.note?.startsWith('estimativa'));
    // Julho: Netflix 39,90 + Spotify 40,90 (a anuidade é anual e não entra).
    if (estimated) expect(estimated.amount).toBeCloseTo(-80.8, 2);
  });
});

describe('nome legível na lista', () => {
  it('limpa a descrição do banco; parcela, pagamento de fatura, transferência e edição do dono', async () => {
    const { displayNameOf } = await import('../../src/ledger/api-shape.js');
    const base = { source: 'PLUGGY', nature: 'EXPENSE', userLockedFields: [], merchantName: null, counterpartyName: null, totalInstallments: null, installmentNumber: null } as never as Parameters<typeof displayNameOf>[0];
    const t = (o: Record<string, unknown>) => displayNameOf({ ...(base as object), ...o } as typeof base);
    expect(t({ description: 'PIX QR CODE ESTATICO - DES: PAGAEXEMPLO INSTITUICA 10/01 - DOCTO: 1234567' })).toBe('Pagaexemplo Instituica');
    expect(t({ description: 'LOJAEXEMPLO* PARC 02/05 SAO PAULO BR', totalInstallments: 5, installmentNumber: 2 })).toBe('Lojaexemplo (2/5)');
    expect(t({ description: 'MAGAZINE EXEMPL PARC 03/03 RECIFE BR', totalInstallments: 3, installmentNumber: 3 })).toBe('Magazine Exempl (3/3)');
    expect(t({ description: 'PGTO CARTAO', nature: 'CARD_BILL_PAYMENT' })).toBe('Pagamento de fatura');
    expect(t({ description: 'Pix enviado JOAO EXEMPLO SILVA SOUZA', nature: 'INTERNAL_TRANSFER' })).toBe('Transferência entre suas contas');
    expect(t({ description: 'Meu nome', userLockedFields: ['description'] })).toBe('Meu nome');
    expect(t({ description: 'Mercado', source: 'MANUAL' })).toBe('Mercado');
  });
});
