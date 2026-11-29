import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPluggyClientForTests, syncConnection } from '../../src/sync/sync.service.js';
import { merchantKey, runMatching } from '../../src/ledger/matching.js';
import { reconcile } from '../../src/ledger/reconciliation.js';
import { runInTransaction, updateProviderTransaction } from '../../src/ledger/transactions.js';
import { num } from '../../src/ledger/money.js';
import { addDays, toYmd, today } from '../../src/ledger/dates.js';
import { bankAccount, cardAccount, createFakePluggy, item, pluggyTx, type FakePluggy } from '../helpers/fake-pluggy.js';
import { prisma, resetDatabase } from '../helpers/db.js';

const ITEM = '6f7b3c0e-8d2a-4b8e-9a1c-2d4e6f8a0b1c';
let pluggy: FakePluggy;
const at = (ymd: string) => `${ymd}T15:00:00.000Z`;

beforeEach(async () => {
  await resetDatabase();
  pluggy = createFakePluggy();
  setPluggyClientForTests(pluggy.client);
  pluggy.items.set(ITEM, item(ITEM));
  pluggy.accounts.set(ITEM, [
    bankAccount('bb', ITEM, 5000),
    bankAccount('itau', ITEM, 300, { subtype: 'CHECKING_ACCOUNT', bankData: { transferNumber: '341/1/2' } }),
    cardAccount('card', ITEM, 0, 5000, 5000),
  ]);
});
afterEach(() => setPluggyClientForTests(null));
afterAll(() => prisma.$disconnect());

const sync = async () => {
  const id = (await prisma.connection.findFirst())?.id ?? (await prisma.connection.create({ data: { pluggyItemId: ITEM } })).id;
  return syncConnection(id, 'MANUAL', { force: true });
};
const tx = (externalId: string) => prisma.transaction.findUniqueOrThrow({ where: { externalId }, include: { transferOut: true, transferIn: true } });

describe('casamento de transferências', () => {
  it('pagamento de fatura: saída da conta + crédito no cartão viram uma transferência só', async () => {
    pluggy.transactions.set('bb', [pluggyTx('bb', { id: 'bank-pay', amount: -900, type: 'DEBIT', category: 'Credit card payment', date: at('2026-11-05') })]);
    pluggy.transactions.set('card', [pluggyTx('card', { id: 'card-pay', amount: -900, type: 'CREDIT', operationType: 'PAGAMENTO_FATURA', date: at('2026-11-06') })]);
    await sync();
    const out = await tx('bank-pay');
    expect(out.transferOut?.inTransactionId).toBe((await tx('card-pay')).id);
  });

  it('transferência entre contas próprias (mesmo valor, até 2 dias); valores iguais escolhem a data mais próxima', async () => {
    pluggy.transactions.set('bb', [
      pluggyTx('bb', { id: 'out-1', amount: -200, type: 'DEBIT', category: 'Same person transfer', date: at('2026-11-10') }),
      pluggyTx('bb', { id: 'out-2', amount: -200, type: 'DEBIT', category: 'Same person transfer', date: at('2026-11-14') }),
    ]);
    pluggy.transactions.set('itau', [
      pluggyTx('itau', { id: 'in-2', amount: 200, type: 'CREDIT', category: 'Same person transfer', date: at('2026-11-14') }),
      pluggyTx('itau', { id: 'in-1', amount: 200, type: 'CREDIT', category: 'Same person transfer', date: at('2026-11-11') }),
    ]);
    await sync();
    expect((await tx('out-1')).transferOut?.inTransactionId).toBe((await tx('in-1')).id);
    expect((await tx('out-2')).transferOut?.inTransactionId).toBe((await tx('in-2')).id);
  });

  it('não casa valores diferentes nem datas distantes; aplicação em investimento fica sem par', async () => {
    pluggy.transactions.set('bb', [
      pluggyTx('bb', { id: 'far', amount: -200, type: 'DEBIT', category: 'Same person transfer', date: at('2026-11-01') }),
      pluggyTx('bb', { id: 'invest', amount: -1000, type: 'DEBIT', category: 'Automatic investment', date: at('2026-11-01') }),
    ]);
    pluggy.transactions.set('itau', [pluggyTx('itau', { id: 'in', amount: 200, type: 'CREDIT', category: 'Same person transfer', date: at('2026-11-09') })]);
    await sync();
    expect((await tx('far')).transferOut).toBeNull();
    expect((await tx('invest')).transferOut).toBeNull();
  });

  it('é idempotente e desfaz o vínculo automático quando o dono reclassifica uma perna', async () => {
    pluggy.transactions.set('bb', [pluggyTx('bb', { id: 'o', amount: -50, type: 'DEBIT', category: 'Same person transfer', date: at('2026-11-10') })]);
    pluggy.transactions.set('itau', [pluggyTx('itau', { id: 'i', amount: 50, type: 'CREDIT', category: 'Same person transfer', date: at('2026-11-10') })]);
    await sync();
    await sync();
    expect(await prisma.transferLink.count()).toBe(1);
    const leg = await tx('o');
    await runInTransaction((db) => updateProviderTransaction(db, leg.id, { nature: 'EXPENSE' }));
    const counters = await runInTransaction((db) => runMatching(db));
    expect(counters.linksDropped).toBe(1);
    expect(await prisma.transferLink.count()).toBe(0);
  });

  it('lista sem filtro mostra a transferência casada uma vez só', async () => {
    pluggy.transactions.set('bb', [pluggyTx('bb', { id: 'o', amount: -50, type: 'DEBIT', category: 'Same person transfer', date: at('2026-11-10') })]);
    pluggy.transactions.set('itau', [pluggyTx('itau', { id: 'i', amount: 50, type: 'CREDIT', category: 'Same person transfer', date: at('2026-11-10') })]);
    await sync();
    const visible = await prisma.transaction.count({ where: { deletedAt: null, transferIn: null } });
    expect(visible).toBe(1);
  });
});

describe('estornos', () => {
  it('estorno é ligado à compra do mesmo lugar e herda a categoria dela', async () => {
    pluggy.transactions.set('card', [
      pluggyTx('card', { id: 'buy', amount: 320.15, type: 'DEBIT', category: 'Electronics', description: 'LOJA EXEMPLO SAO PAULO BR', date: at('2026-10-15') }),
      pluggyTx('card', { id: 'other', amount: 320.15, type: 'DEBIT', category: 'Groceries', description: 'MERCADO X', date: at('2026-10-20') }),
      pluggyTx('card', { id: 'refund', amount: -320.15, type: 'CREDIT', category: 'Transfers', description: 'LOJA EXEMPLO SAO PAULO BR', date: at('2026-11-03') }),
    ]);
    await sync();
    const refund = await prisma.transaction.findUniqueOrThrow({ where: { externalId: 'refund' }, include: { category: true } });
    expect(refund.refundOfId).toBe((await tx('buy')).id);
    expect(refund.category?.key).toBe('SHOPPING');
    expect(merchantKey('ESTORNO LOJA EXEMPLO')).toBe(merchantKey('LOJA EXEMPLO SAO PAULO'));
  });
});

describe('reconciliação', () => {
  it('cartão: dívida informada pelo banco vs fatura aberta + parcelas futuras importadas', async () => {
    pluggy.accounts.set(ITEM, [cardAccount('card', ITEM, 250, 5000, 4750)]);
    const d = addDays(today(), -1).toISOString().slice(0, 10);
    pluggy.transactions.set('card', [pluggyTx('card', { id: 'b', amount: 250, type: 'DEBIT', category: 'Groceries', date: at(d) })]);
    await sync();
    expect((await reconcile(prisma))[0]).toMatchObject({ kind: 'CARD_DEBT', status: 'OK', difference: 0 });
    pluggy.items.set(ITEM, item(ITEM, { lastUpdatedAt: new Date(Date.now() + 60_000).toISOString() }));
    pluggy.accounts.set(ITEM, [cardAccount('card', ITEM, 400, 5000, 4600)]);
    await sync();
    expect((await reconcile(prisma))[0]).toMatchObject({ status: 'DIVERGENT', expected: 400, computed: 250, difference: 150 });
  });

  it('conta: variação do saldo entre dois dias vs transações do período', async () => {
    pluggy.accounts.set(ITEM, [bankAccount('bb', ITEM, 1000)]);
    await sync();
    const acc = await prisma.account.findUniqueOrThrow({ where: { pluggyAccountId: 'bb' } });
    // Simula o saldo de ontem e uma transação de hoje que explica a diferença.
    await prisma.balanceSnapshot.create({ data: { accountId: acc.id, date: addDays(today(), -1), balance: 1100 } });
    pluggy.transactions.set('bb', [pluggyTx('bb', { id: 't', amount: -100, type: 'DEBIT', category: 'Groceries', date: at(today().toISOString().slice(0, 10)) })]);
    await sync();
    const item_ = (await reconcile(prisma)).find((r) => r.accountId === acc.id)!;
    expect(item_).toMatchObject({ kind: 'BANK_BALANCE', status: 'OK', expected: -100, computed: -100 });
    expect(num((await prisma.transaction.findUniqueOrThrow({ where: { externalId: 't' } })).amount)).toBe(-100);
  });

  it('conta: movimento no dia da foto anterior (depois do horário dela) não vira diferença; falta real continua aparecendo', async () => {
    pluggy.accounts.set(ITEM, [bankAccount('bb', ITEM, 1000)]);
    await sync();
    const acc = await prisma.account.findUniqueOrThrow({ where: { pluggyAccountId: 'bb' } });
    await prisma.balanceSnapshot.create({ data: { accountId: acc.id, date: addDays(today(), -1), balance: 1100 } });
    const yesterday = toYmd(addDays(today(), -1));
    pluggy.transactions.set('bb', [
      pluggyTx('bb', { id: 'y', amount: -40, type: 'DEBIT', category: 'Groceries', date: at(yesterday) }),
      pluggyTx('bb', { id: 't', amount: -60, type: 'DEBIT', category: 'Groceries', date: at(today().toISOString().slice(0, 10)) }),
    ]);
    await sync();
    expect((await reconcile(prisma)).find((r) => r.accountId === acc.id)).toMatchObject({ status: 'OK', expected: -100, computed: -100, period: { from: yesterday } });

    await prisma.balanceSnapshot.update({ where: { accountId_date: { accountId: acc.id, date: addDays(today(), -1) } }, data: { balance: 1300 } });
    expect((await reconcile(prisma)).find((r) => r.accountId === acc.id)).toMatchObject({ status: 'DIVERGENT', expected: -300 });
  });
});
