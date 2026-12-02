/** O que uma sincronização nunca pode estragar: faturas, edições do dono e dados novos. Dados fictícios. */
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { SESSION_COOKIE, setPassword } from '../../src/modules/auth/auth.service.js';
import { PluggyError } from '../../src/pluggy/client.js';
import { setPluggyClientForTests, syncConnection } from '../../src/sync/sync.service.js';
import { pairRecreated } from '../../src/sync/transactions.js';
import { applyRules } from '../../src/ledger/rules.js';
import { linkManually } from '../../src/ledger/matching.js';
import { createEntry, deleteTransaction, runInTransaction, updateProviderTransaction } from '../../src/ledger/transactions.js';
import { addDays, today, toYmd } from '../../src/ledger/dates.js';
import { dec } from '../../src/ledger/money.js';
import { bankAccount, cardAccount, createFakePluggy, item, pluggyTx, type FakePluggy } from '../helpers/fake-pluggy.js';
import { createAccount, d, prisma, resetDatabase } from '../helpers/db.js';

const ITEM = '6f7b3c0e-8d2a-4b8e-9a1c-2d4e6f8a0b1c';
let pluggy: FakePluggy;

const recent = (daysAgo: number) => `${toYmd(addDays(today(), -daysAgo))}T15:00:00.000Z`;
const connect = async () => (await prisma.connection.findFirst())?.id ?? (await prisma.connection.create({ data: { pluggyItemId: ITEM } })).id;
const sync = async () => syncConnection(await connect(), 'MANUAL', { force: true });
const check = async () => (await syncConnection(await connect(), 'SCHEDULE')).outcome;
const local = (externalId: string) => prisma.transaction.findUniqueOrThrow({ where: { externalId }, include: { category: true } });

beforeEach(async () => {
  await resetDatabase();
  pluggy = createFakePluggy();
  setPluggyClientForTests(pluggy.client);
  pluggy.items.set(ITEM, item(ITEM));
  pluggy.accounts.set(ITEM, [bankAccount('bank', ITEM, 5000), cardAccount('card', ITEM, 300, 5000, 4700)]);
});
afterEach(() => setPluggyClientForTests(null));
afterAll(() => prisma.$disconnect());

describe('faturas já guardadas', () => {
  const bill = (id: string, closing: string, due: string, total: number) => ({
    id,
    billClosingDate: `${closing}T00:00:00.000Z`,
    dueDate: `${due}T00:00:00.000Z`,
    totalAmount: total,
    minimumPaymentAmount: 100,
    payments: [],
  });
  const october = bill('b-oct', '2026-10-28', '2026-11-10', 950);
  const billOf = async (id: string) => (await prisma.transaction.findUniqueOrThrow({ where: { externalId: id }, include: { cardBill: true } })).cardBill;

  beforeEach(async () => {
    pluggy.bills.set('card', [bill('b-sep', '2026-09-29', '2026-10-10', 1230), october]);
    pluggy.transactions.set('card', [
      pluggyTx('card', { id: 'p1', amount: 1200, type: 'DEBIT', date: '2026-09-15T15:00:00.000Z', creditCardMetadata: { billId: 'b-sep' } }),
      // Sem billId, no último dia do ciclo: só o fechamento real (29) a deixa em setembro.
      pluggyTx('card', { id: 'p2', amount: 30, type: 'DEBIT', date: '2026-09-28T15:00:00.000Z' }),
      pluggyTx('card', { id: 'p3', amount: 950, type: 'DEBIT', date: '2026-07-02T15:00:00.000Z', creditCardMetadata: { billId: 'b-oct' } }),
    ]);
    await sync();
  });

  const expectRealBills = async () => {
    expect((await billOf('p1'))?.pluggyBillId).toBe('b-sep');
    expect((await billOf('p2'))?.pluggyBillId).toBe('b-sep');
    expect((await billOf('p3'))?.pluggyBillId).toBe('b-oct');
    expect(await prisma.cardBill.count({ where: { origin: 'INFERRED' } })).toBe(0);
  };

  it('falha ao buscar faturas: as compras não mudam, a rodada fica parcial e a próxima verificação tenta de novo', async () => {
    await expectRealBills();
    const real = pluggy.client.listBills;
    pluggy.client.listBills = async () => {
      throw new PluggyError('fora do ar', 503, 'HTTP_503', true);
    };
    expect((await sync()).outcome).toBe('PARTIAL');
    await expectRealBills();

    pluggy.client.listBills = real;
    expect(await check()).toBe('SUCCESS');
    expect(await check()).toBe('NO_CHANGES');
    await expectRealBills();
  });

  it('banco que recusa faturas de vez (403) não fica sendo importado de novo', async () => {
    pluggy.client.listBills = async () => {
      throw new PluggyError('não oferecido', 403, 'HTTP_403', false);
    };
    expect((await sync()).outcome).toBe('SUCCESS');
    expect(await check()).toBe('NO_CHANGES');
  });

  it('fatura antiga que sai da lista da Pluggy continua com as compras, e a seguinte mantém o início', async () => {
    const start = (await billOf('p3'))!.periodStart;
    pluggy.bills.set('card', [october]);
    await sync();
    await expectRealBills();
    expect((await billOf('p3'))!.periodStart).toEqual(start);
  });

  it('compras e pagamento já presos a uma fatura estimada voltam para a do banco', async () => {
    const account = await prisma.account.findUniqueOrThrow({ where: { pluggyAccountId: 'card' } });
    const wrong = await prisma.cardBill.create({
      data: { accountId: account.id, periodStart: d('2026-09-30'), closingDate: d('2026-10-30'), dueDate: d('2026-11-10') },
    });
    await prisma.transaction.update({ where: { externalId: 'p3' }, data: { cardBillId: wrong.id } });
    pluggy.transactions.get('card')!.push(pluggyTx('card', { id: 'pay', amount: -950, type: 'CREDIT', operationType: 'PAGAMENTO_FATURA', date: '2026-11-05T15:00:00.000Z' }));
    await sync();
    await expectRealBills();
    const payment = await prisma.billPayment.findFirstOrThrow({ include: { bill: true } });
    expect(payment.bill.pluggyBillId).toBe('b-oct');
  });
});

describe('versão dos dados da Pluggy', () => {
  it('atualização que chega durante a importação entra na verificação seguinte', async () => {
    const real = pluggy.client.listTransactions.bind(pluggy.client);
    let updated = false;
    pluggy.client.listTransactions = async (accountId, range) => {
      const rows = await real(accountId, range);
      if (accountId === 'card' && !updated) {
        updated = true; // a conta já foi lida; agora a Pluggy termina outra coleta
        pluggy.items.set(ITEM, item(ITEM, { lastUpdatedAt: new Date().toISOString() }));
        pluggy.transactions.set('bank', [pluggyTx('bank', { id: 'late', amount: -5, type: 'DEBIT', date: recent(1) })]);
      }
      return rows;
    };
    expect(await check()).toBe('SUCCESS');
    expect(await check()).toBe('SUCCESS');
    expect((await local('late')).deletedAt).toBeNull();
    expect(await check()).toBe('NO_CHANGES');
  });

  it('conexão de antes desta coluna é lida mais uma vez; item sem data de atualização não se repete', async () => {
    await sync();
    await prisma.connection.updateMany({ data: { ingestedVersionAt: null } });
    expect(await check()).toBe('SUCCESS');
    expect(await check()).toBe('NO_CHANGES');
    pluggy.items.set(ITEM, item(ITEM, { lastUpdatedAt: null }));
    await sync();
    expect(await check()).toBe('NO_CHANGES');
  });
});

describe('edição do dono durante a sincronização', () => {
  const shop = { amount: -80, type: 'DEBIT' as const, description: 'LOJA FICTICIA', category: 'Shopping' };

  /** Waits until some query is really blocked by another transaction's lock. */
  const untilBlocked = async () => {
    for (let i = 0; i < 200; i++) {
      const [{ n }] = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if (n > 0) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('nothing was blocked');
  };

  it('regras: a escolha feita depois que elas leram a transação vence', async () => {
    pluggy.transactions.set('bank', [pluggyTx('bank', { ...shop, id: 'x', date: recent(3) })]);
    await sync();
    const t = await local('x');
    const groceries = await prisma.category.findFirstOrThrow({ where: { key: 'GROCERIES' } });
    await prisma.categorizationRule.create({ data: { pattern: 'LOJA FICTICIA', direction: 'ANY', setCategoryId: groceries.id, origin: 'USER', priority: 100 } });

    await prisma.$transaction(async (db) => {
      const transaction = new Proxy(db.transaction, {
        get: (target, key) =>
          key === 'findMany'
            ? async (args: never) => {
                const rows = await target.findMany(args);
                // Another connection, like the owner's request.
                await runInTransaction((other) => updateProviderTransaction(other, t.id, { categoryName: 'HEALTHCARE' }));
                return rows;
              }
            : Reflect.get(target, key),
      });
      const wrapped = new Proxy(db, { get: (target, key) => (key === 'transaction' ? transaction : Reflect.get(target, key)) });
      await applyRules(wrapped);
    });
    const after = await local('x');
    expect(after.category?.key).toBe('HEALTHCARE');
    expect(after).toMatchObject({ categorySource: 'USER', userLockedFields: ['categoryId'] });
  });

  it('importação: espera a edição em andamento e a respeita', async () => {
    const tx = pluggyTx('bank', { ...shop, id: 'x', date: recent(3) });
    pluggy.transactions.set('bank', [tx]);
    await sync();
    const t = await local('x');
    pluggy.transactions.set('bank', [{ ...tx, category: 'Groceries' }]);

    let save!: () => void;
    let edited!: () => void;
    const saved = new Promise<void>((r) => (save = r));
    const ready = new Promise<void>((r) => (edited = r));
    const editing = prisma.$transaction(
      async (db) => {
        await updateProviderTransaction(db, t.id, { categoryName: 'HEALTHCARE' });
        edited();
        await saved;
      },
      { timeout: 15_000 },
    );
    await ready;
    const syncing = sync();
    try {
      await untilBlocked();
    } finally {
      save();
    }
    await editing;
    expect((await syncing).outcome).toBe('SUCCESS');
    const after = await local('x');
    expect(after.providerCategory).toBe('Groceries');
    expect(after.category?.key).toBe('HEALTHCARE');
  });
});

describe('"processando" recriada com outro id e outra data', () => {
  const pending = (id: string, daysAgo: number, description: string) =>
    pluggyTx('bank', { id, amount: -80, type: 'DEBIT', status: 'PENDING', date: recent(daysAgo), description, category: 'Shopping' });
  const posted = (id: string, daysAgo: number, description: string) => ({ ...pending(id, daysAgo, description), status: 'POSTED' as const });

  it('mantém categoria, anotação, Família e o "já vi"', async () => {
    pluggy.transactions.set('bank', [pending('pend', 3, 'LOJA FICTICIA')]);
    await sync();
    const before = await local('pend');
    await runInTransaction((db) => updateProviderTransaction(db, before.id, { categoryName: 'HEALTHCARE', notes: 'minha nota', isFamily: true }));
    await prisma.transaction.update({ where: { id: before.id }, data: { acknowledgedAt: new Date() } });

    pluggy.transactions.set('bank', [posted('post', 2, 'LOJA FICTICIA SAO PAULO')]);
    await sync();
    const after = await local('post');
    expect(after).toMatchObject({ id: before.id, status: 'POSTED', notes: 'minha nota', isFamily: true, deletedAt: null });
    expect(after.category?.key).toBe('HEALTHCARE');
    expect(after.acknowledgedAt).not.toBeNull();
    expect(toYmd(after.date)).toBe(toYmd(addDays(today(), -2)));
    expect(await prisma.transaction.count()).toBe(1);
  });

  it('duas do mesmo valor: o texto decide de quem é a edição', async () => {
    pluggy.transactions.set('bank', [pending('a', 3, 'LOJA A'), pending('b', 3, 'LOJA B')]);
    await sync();
    const [a, b] = [await local('a'), await local('b')];
    await runInTransaction((db) => updateProviderTransaction(db, a.id, { notes: 'da A' }));
    await runInTransaction((db) => updateProviderTransaction(db, b.id, { notes: 'da B' }));
    pluggy.transactions.set('bank', [posted('b2', 2, 'LOJA B'), posted('a2', 1, 'LOJA A')]);
    await sync();
    expect((await local('a2')).notes).toBe('da A');
    expect((await local('b2')).notes).toBe('da B');
  });

  it('sem como saber qual é: não duplica nem passa a edição para a compra errada', async () => {
    pluggy.transactions.set('bank', [pending('a', 3, 'LOJA A'), pending('b', 4, 'LOJA B')]);
    await sync();
    await runInTransaction(async (db) => updateProviderTransaction(db, (await local('a')).id, { notes: 'da A' }));
    pluggy.transactions.set('bank', [posted('x', 2, 'COMPRA 1'), posted('y', 1, 'COMPRA 2')]);
    await sync();
    expect(await prisma.transaction.count({ where: { deletedAt: null } })).toBe(2);
    expect((await local('x')).notes).toBeNull();
    expect((await local('y')).notes).toBeNull();
  });

  it('só liga valores iguais com até 5 dias de diferença', () => {
    const key = (id: string, ymd: string, amount: number) => ({ id, date: d(ymd), amount: dec(amount), text: id });
    expect(pairRecreated([key('n', '2026-11-10', -80)], [key('p', '2026-11-05', -80)]).get('n')).toEqual({ staleId: 'p', sure: true });
    expect(pairRecreated([key('n', '2026-11-10', -80)], [key('p', '2026-11-04', -80)]).size).toBe(0);
    expect(pairRecreated([key('n', '2026-11-10', -80)], [key('p', '2026-11-10', -81)]).size).toBe(0);
  });
});

describe('transação do banco nunca é apagada', () => {
  const bankPayment = async () => {
    pluggy.transactions.set('card', [pluggyTx('card', { id: 'pay', amount: -500, type: 'CREDIT', operationType: 'PAGAMENTO_FATURA', date: recent(3) })]);
    pluggy.transactions.set('bank', [pluggyTx('bank', { id: 'pay-out', amount: -500, type: 'DEBIT', operationType: 'PAGAMENTO_FATURA', date: recent(3) })]);
    await sync();
  };

  it('"desfazer pagamento" recusa pagamento que veio do banco', async () => {
    await bankPayment();
    await setPassword('senha-de-teste-segura');
    const app = await buildApp();
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-requested-with': 'recta' }, payload: { password: 'senha-de-teste-segura' } });
    const cookie = `${SESSION_COOKIE}=${login.cookies.find((c) => c.name === SESSION_COOKIE)!.value}`;
    const pay = await local('pay');
    for (const id of [pay.id, (await local('pay-out')).id]) {
      const res = await app.inject({
        method: 'DELETE',
        url: `/api/transactions/credit-cards/${pay.accountId}/undo-payment/${id}`,
        headers: { cookie, 'x-requested-with': 'recta' },
      });
      expect(res.statusCode).toBe(400);
    }
    await app.close();
    expect(await prisma.transaction.count({ where: { externalId: { in: ['pay', 'pay-out'] }, deletedAt: null } })).toBe(2);
  });

  it('apagar o lado manual de uma transferência deixa o lado do banco', async () => {
    pluggy.transactions.set('bank', [pluggyTx('bank', { id: 'out', amount: -90, type: 'DEBIT', date: recent(3) })]);
    await sync();
    const wallet = await createAccount({ type: 'CASH' });
    const manual = await runInTransaction((db) => createEntry(db, { accountId: wallet.id, direction: 'INCOME', amount: dec(90), date: addDays(today(), -3) }));
    const bank = await local('out');
    await runInTransaction((db) => linkManually(db, bank.id, manual.id));
    expect(await runInTransaction((db) => deleteTransaction(db, manual.id))).toEqual([manual.id]);
    expect((await local('out')).deletedAt).toBeNull();
    expect(await prisma.transferLink.count()).toBe(0);
  });
});
