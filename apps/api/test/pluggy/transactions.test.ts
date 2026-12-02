import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { calendarDateOf, categoryKeyOf, documentHash, natureOf, signedAmount } from '../../src/sync/classify.js';
import { setPluggyClientForTests, syncConnection } from '../../src/sync/sync.service.js';
import { toYmd, today, addDays } from '../../src/ledger/dates.js';
import { num } from '../../src/ledger/money.js';
import { monthTotals } from '../../src/ledger/reports.js';
import { ignoreProviderTransaction, runInTransaction, updateProviderTransaction } from '../../src/ledger/transactions.js';
import { bankAccount, cardAccount, createFakePluggy, item, pluggyTx, type FakePluggy } from '../helpers/fake-pluggy.js';
import { prisma, resetDatabase } from '../helpers/db.js';

const ITEM = '6f7b3c0e-8d2a-4b8e-9a1c-2d4e6f8a0b1c';
const OWNER_CPF = '123.456.789-09';
let pluggy: FakePluggy;
let day = 0;

/** Items must look updated for a scheduled check to import again. */
const bump = () => pluggy.items.set(ITEM, item(ITEM, { lastUpdatedAt: new Date(Date.now() + 60_000 * ++day).toISOString() }));
const recent = (daysAgo: number) => `${toYmd(addDays(today(), -daysAgo))}T15:00:00.000Z`;

beforeEach(async () => {
  await resetDatabase();
  pluggy = createFakePluggy();
  setPluggyClientForTests(pluggy.client);
  pluggy.items.set(ITEM, item(ITEM));
  pluggy.accounts.set(ITEM, [bankAccount('bank', ITEM, 5000, { taxNumber: OWNER_CPF }), cardAccount('card', ITEM, 300, 5000, 4700)]);
});
afterEach(() => setPluggyClientForTests(null));
afterAll(() => prisma.$disconnect());

const connect = async () => (await prisma.connection.create({ data: { pluggyItemId: ITEM } })).id;
const local = (externalId: string) => prisma.transaction.findUniqueOrThrow({ where: { externalId } });

describe('classificação (formato do Open Finance)', () => {
  const owners = new Set([documentHash(OWNER_CPF)!]);
  const nature = (accountType: 'CHECKING' | 'CREDIT', tx: Parameters<typeof signedAmount>[0] & Record<string, unknown>, doc: string | null = null) =>
    natureOf({ accountType, tx: pluggyTx('x', tx as never), counterpartyDocHash: doc, ownerDocHashes: owners });

  it('sinal pelo tipo: cartão manda compra positiva, conta manda débito negativo; os dois viram negativo', () => {
    expect(signedAmount({ amount: 120, type: 'DEBIT' })).toBe(-120);
    expect(signedAmount({ amount: -120, type: 'DEBIT' })).toBe(-120);
    expect(signedAmount({ amount: -50, type: 'CREDIT' })).toBe(50);
  });

  it('cartão: compra = despesa; crédito de pagamento = pagamento de fatura; outro crédito = estorno', () => {
    expect(nature('CREDIT', { amount: 80, type: 'DEBIT', category: 'Groceries' })).toBe('EXPENSE');
    expect(nature('CREDIT', { amount: -900, type: 'CREDIT', operationType: 'PAGAMENTO_FATURA', category: 'Transfer - Cash' })).toBe('CARD_BILL_PAYMENT');
    expect(nature('CREDIT', { amount: -30, type: 'CREDIT', category: 'Shopping', operationType: 'PAGAMENTO' })).toBe('REFUND');
    // Pagamentos que o banco não marca como PAGAMENTO_FATURA (visto no Itaú e no Bradesco).
    expect(nature('CREDIT', { amount: -500, type: 'CREDIT', category: 'Transfers', operationType: 'OUTROS', description: 'PAGAMENTO COM SALDO' })).toBe('CARD_BILL_PAYMENT');
    expect(nature('CREDIT', { amount: -900, type: 'CREDIT', category: 'Shopping', operationType: 'PAGAMENTO', description: 'PAGTO ANTECIPADO PIX' })).toBe('CARD_BILL_PAYMENT');
    expect(nature('CREDIT', { amount: -120, type: 'CREDIT', category: 'Shopping', operationType: 'PAGAMENTO', description: 'REVERSAO DE COMPRA A VIST' })).toBe('REFUND');
    expect(nature('CREDIT', { amount: -60, type: 'CREDIT', category: 'Shopping', operationType: 'OUTROS', description: 'CANCELAMENTO DE COMPRA - LOJA' })).toBe('REFUND');
  });

  it('conta: pagamento de fatura, transferência para si mesmo, investimento automático e rendimento', () => {
    expect(nature('CHECKING', { amount: -900, type: 'DEBIT', category: 'Credit card payment' })).toBe('CARD_BILL_PAYMENT');
    expect(nature('CHECKING', { amount: -200, type: 'DEBIT', category: 'Same person transfer' })).toBe('INTERNAL_TRANSFER');
    expect(nature('CHECKING', { amount: -200, type: 'DEBIT', category: 'Transfer - PIX' }, documentHash('12345678909'))).toBe('INTERNAL_TRANSFER');
    expect(nature('CHECKING', { amount: -200, type: 'DEBIT', category: 'Transfer - PIX' }, documentHash('98765432100'))).toBe('EXPENSE');
    expect(nature('CHECKING', { amount: -500, type: 'DEBIT', category: 'Automatic investment' })).toBe('INTERNAL_TRANSFER');
    expect(nature('CHECKING', { amount: 500, type: 'CREDIT', operationType: 'RESGATE_APLIC_FINANCEIRA' })).toBe('INTERNAL_TRANSFER');
    expect(nature('CHECKING', { amount: 3.21, type: 'CREDIT', category: 'Proceeds interests and dividends' })).toBe('INCOME');
    expect(nature('CHECKING', { amount: -2000, type: 'DEBIT', category: 'Mutual funds' })).toBe('INTERNAL_TRANSFER');
  });

  it('categorias da Pluggy viram categorias do Recta, por direção', () => {
    expect(categoryKeyOf('EXPENSE', 'Food delivery')).toBe('FOOD_DELIVERY');
    expect(categoryKeyOf('EXPENSE', 'Transfer - PIX')).toBe('TRANSFERS_OUT');
    expect(categoryKeyOf('INCOME', 'Transfer - PIX')).toBe('TRANSFERS_IN');
    expect(categoryKeyOf('INCOME', 'Proceeds interests and dividends')).toBe('INVESTMENTS');
    expect(categoryKeyOf('REFUND', 'Shopping')).toBe('SHOPPING');
    expect(categoryKeyOf('INTERNAL_TRANSFER', 'Same person transfer')).toBeNull();
    expect(categoryKeyOf('EXPENSE', 'Categoria nova')).toBeNull();
  });

  it('data em horário de Brasília: 02:30 UTC ainda é o dia anterior', () => {
    expect(toYmd(calendarDateOf('2026-11-20T02:30:00.000Z'))).toBe('2026-11-19');
    expect(toYmd(calendarDateOf('2026-11-20T03:00:00.000Z'))).toBe('2026-11-20');
    // Data pura (meia-noite UTC), como vencimento e fechamento de fatura: não muda de dia.
    expect(toYmd(calendarDateOf('2026-11-17T00:00:00.000Z'))).toBe('2026-11-17');
    // Fim do dia anterior no horário de Brasília.
    expect(toYmd(calendarDateOf('2026-11-20T02:59:59.999Z'))).toBe('2026-11-19');
  });
});

describe('importação de transações', () => {
  it('importa, classifica, categoriza e não duplica ao rodar de novo', async () => {
    pluggy.transactions.set('bank', [
      pluggyTx('bank', { amount: 8000, type: 'CREDIT', category: 'Salary', date: recent(10), description: 'SALARIO' }),
      pluggyTx('bank', { amount: -150.5, type: 'DEBIT', category: 'Eating out', date: recent(9) }),
      pluggyTx('bank', { amount: -1000, type: 'DEBIT', category: 'Credit card payment', operationType: 'PAGAMENTO_FATURA', date: recent(8) }),
    ]);
    pluggy.transactions.set('card', [
      pluggyTx('card', { amount: 99.9, type: 'DEBIT', category: 'Groceries', date: recent(7), creditCardMetadata: { cardNumber: '1234', installmentNumber: 1, totalInstallments: 3 } }),
      pluggyTx('card', { amount: -1000, type: 'CREDIT', operationType: 'PAGAMENTO_FATURA', category: 'Credit card payment', date: recent(8) }),
    ]);
    const id = await connect();
    const first = await syncConnection(id, 'CONNECT', { force: true });
    expect(first.outcome).toBe('SUCCESS');
    const run = await prisma.syncRun.findUniqueOrThrow({ where: { id: first.runId! } });
    expect(run.counters).toMatchObject({ transactionsCreated: 5 });

    const rows = await prisma.transaction.findMany({ include: { category: true }, orderBy: { date: 'asc' } });
    const summary = rows.map((r) => [r.nature, num(r.amount), r.category?.key ?? null]);
    expect(summary).toEqual(
      expect.arrayContaining([
        ['INCOME', 8000, 'SALARY'],
        ['EXPENSE', -150.5, 'RESTAURANT'],
        ['CARD_BILL_PAYMENT', -1000, null],
        ['CARD_BILL_PAYMENT', 1000, null],
        ['EXPENSE', -99.9, 'GROCERIES'],
      ]),
    );
    const purchase = rows.find((r) => r.category?.key === 'GROCERIES')!;
    expect(purchase).toMatchObject({ source: 'PLUGGY', cardLast4: '1234', installmentNumber: 1, totalInstallments: 3 });

    const again = await syncConnection(id, 'MANUAL', { force: true });
    const run2 = await prisma.syncRun.findUniqueOrThrow({ where: { id: again.runId! } });
    expect(run2.counters).toMatchObject({ transactionsCreated: 0, transactionsUnchanged: 5 });
    expect(await prisma.transaction.count()).toBe(5);
  });

  it('resultado do mês: compra no cartão conta; os dois lados do pagamento da fatura não', async () => {
    const date = '2026-11-12T15:00:00.000Z';
    pluggy.transactions.set('bank', [pluggyTx('bank', { amount: -1000, type: 'DEBIT', category: 'Credit card payment', date })]);
    pluggy.transactions.set('card', [
      pluggyTx('card', { amount: 250, type: 'DEBIT', category: 'Shopping', date }),
      pluggyTx('card', { amount: -1000, type: 'CREDIT', operationType: 'PAGAMENTO_FATURA', date }),
    ]);
    await syncConnection(await connect(), 'CONNECT', { force: true });
    expect(num((await monthTotals(prisma, '2026-11')).expenses)).toBe(250);
  });

  it('paginação por cursor: segue o `next` até o fim', async () => {
    pluggy.pageSize = 2;
    pluggy.transactions.set('bank', Array.from({ length: 7 }, (_, i) => pluggyTx('bank', { amount: -(i + 1), type: 'DEBIT', date: recent(i + 1) })));
    await syncConnection(await connect(), 'CONNECT', { force: true });
    expect(await prisma.transaction.count()).toBe(7);
  });

  it('primeira carga busca ~400 dias; as seguintes, 45', async () => {
    const id = await connect();
    await syncConnection(id, 'CONNECT', { force: true });
    expect(pluggy.lastDateFrom.get('bank')).toBe(toYmd(addDays(today(), -400)));
    await syncConnection(id, 'MANUAL', { force: true });
    expect(pluggy.lastDateFrom.get('bank')).toBe(toYmd(addDays(today(), -45)));
  });

  it('pendente que vira postada (mesmo id) é atualizada, não duplicada', async () => {
    const tx = pluggyTx('card', { amount: 40, type: 'DEBIT', status: 'PENDING', date: recent(1) });
    pluggy.transactions.set('card', [tx]);
    const id = await connect();
    await syncConnection(id, 'CONNECT', { force: true });
    expect((await local(tx.id)).status).toBe('PENDING');
    pluggy.transactions.set('card', [{ ...tx, status: 'POSTED' }]);
    bump();
    await syncConnection(id, 'SCHEDULE');
    expect((await local(tx.id)).status).toBe('POSTED');
    expect(await prisma.transaction.count()).toBe(1);
  });

  it('pendente recriada pelo banco com outro id: a mesma linha passa para o id novo, sem duplicar', async () => {
    const pending = pluggyTx('card', { amount: 40, type: 'DEBIT', status: 'PENDING', date: recent(3) });
    pluggy.transactions.set('card', [pending]);
    const id = await connect();
    await syncConnection(id, 'CONNECT', { force: true });
    const posted = pluggyTx('card', { amount: 40, type: 'DEBIT', status: 'POSTED', date: recent(1) });
    pluggy.transactions.set('card', [posted]);
    bump();
    await syncConnection(id, 'SCHEDULE');
    expect(await prisma.transaction.count()).toBe(1);
    expect(await local(posted.id)).toMatchObject({ status: 'POSTED', deletedAt: null });
  });

  it('sumiu do banco: marcada na 1ª vez, removida se faltar em outra atualização da Pluggy, restaurada se voltar', async () => {
    const tx = pluggyTx('bank', { amount: -70, type: 'DEBIT', date: recent(2) });
    const other = pluggyTx('bank', { amount: -10, type: 'DEBIT', date: recent(1) });
    pluggy.transactions.set('bank', [tx, other]);
    const id = await connect();
    await syncConnection(id, 'CONNECT', { force: true });
    // Resposta vazia para uma janela que tinha movimentos = coleta incompleta: nada é marcado.
    pluggy.transactions.set('bank', []);
    await syncConnection(id, 'MANUAL', { force: true });
    expect(await local(tx.id)).toMatchObject({ deletedAt: null, missingSince: null });
    pluggy.transactions.set('bank', [other]);
    await syncConnection(id, 'MANUAL', { force: true });
    expect(await local(tx.id)).toMatchObject({ deletedAt: null });
    expect((await local(tx.id)).missingSince).not.toBeNull();
    // Ler de novo a mesma atualização não prova nada.
    await syncConnection(id, 'MANUAL', { force: true });
    expect((await local(tx.id)).deletedAt).toBeNull();
    bump();
    await syncConnection(id, 'MANUAL', { force: true });
    expect((await local(tx.id)).deletedAt).not.toBeNull();
    pluggy.transactions.set('bank', [tx, other]);
    await syncConnection(id, 'MANUAL', { force: true });
    expect(await local(tx.id)).toMatchObject({ deletedAt: null, missingSince: null });
  });

  it('edição do dono (descrição, categoria, natureza) sobrevive à sincronização', async () => {
    const tx = pluggyTx('bank', { amount: -200, type: 'DEBIT', category: 'Transfer - PIX', description: 'PIX ENVIADO', date: recent(2) });
    pluggy.transactions.set('bank', [tx]);
    const id = await connect();
    await syncConnection(id, 'CONNECT', { force: true });
    const row = await local(tx.id);
    await runInTransaction((db) => updateProviderTransaction(db, row.id, { description: 'Aluguel', categoryName: 'HOUSING', nature: 'EXPENSE' }));
    pluggy.transactions.set('bank', [{ ...tx, description: 'PIX ENVIADO - ALTERADO', category: 'Transfers' }]);
    await syncConnection(id, 'MANUAL', { force: true });
    const after = await prisma.transaction.findUniqueOrThrow({ where: { id: row.id }, include: { category: true } });
    expect(after.description).toBe('Aluguel');
    expect(after.category?.key).toBe('HOUSING');
    expect(after.providerDescription).toBe('PIX ENVIADO - ALTERADO');
  });

  it('“excluir” transação do banco a ignora (fora do saldo do mês) e não volta no sync', async () => {
    const tx = pluggyTx('bank', { amount: -300, type: 'DEBIT', category: 'Shopping', date: '2026-11-12T15:00:00.000Z' });
    pluggy.transactions.set('bank', [tx]);
    const id = await connect();
    await syncConnection(id, 'CONNECT', { force: true });
    const row = await local(tx.id);
    await runInTransaction((db) => ignoreProviderTransaction(db, row.id));
    await syncConnection(id, 'MANUAL', { force: true });
    expect((await local(tx.id)).nature).toBe('IGNORED');
    expect(num((await monthTotals(prisma, '2026-11')).expenses)).toBe(0);
  });

  it('documento do titular é guardado só como hash', async () => {
    await syncConnection(await connect(), 'CONNECT', { force: true });
    const setting = await prisma.appSetting.findUniqueOrThrow({ where: { key: 'owner_document_hashes' } });
    expect(setting.value).not.toContain('12345678909');
    expect(JSON.parse(setting.value)).toEqual([documentHash(OWNER_CPF)]);
  });

  it('mudança de regra reclassifica também transações antigas, fora da janela, sem buscar de novo', async () => {
    const old = pluggyTx('bank', { amount: -2000, type: 'DEBIT', category: 'Mutual funds', date: recent(200) });
    pluggy.transactions.set('bank', [old]);
    const id = await connect();
    await syncConnection(id, 'CONNECT', { force: true });
    // Simula uma linha gravada pela regra antiga (despesa, hash antigo).
    await prisma.transaction.update({ where: { externalId: old.id }, data: { nature: 'EXPENSE', contentHash: 'stale' } });
    pluggy.calls.length = 0;
    await syncConnection(id, 'MANUAL', { force: true });
    expect((await local(old.id)).nature).toBe('INTERNAL_TRANSFER');
    expect(pluggy.lastDateFrom.get('bank')).toBe(toYmd(addDays(today(), -45)));
  });

  it('marca "família" é do dono: sobrevive ao sync e não trava outros campos', async () => {
    const tx = pluggyTx('card', { amount: 55.2, type: 'DEBIT', category: 'Groceries', description: 'SUPERMERCADOS', date: recent(3) });
    pluggy.transactions.set('card', [tx]);
    const id = await connect();
    await syncConnection(id, 'CONNECT', { force: true });
    const row = await local(tx.id);
    await runInTransaction((db) => updateProviderTransaction(db, row.id, { isFamily: true }));
    pluggy.transactions.set('card', [{ ...tx, description: 'SUPERMERCADOS LTDA' }]);
    await syncConnection(id, 'MANUAL', { force: true });
    const after = await local(tx.id);
    expect(after.isFamily).toBe(true);
    expect(after.description).toBe('SUPERMERCADOS LTDA');
  });
});

describe('reconexão no Meu Pluggy (item e ids novos)', () => {
  const NEW_ITEM = '0b1c2d3e-4f50-4617-8899-aabbccddeeff';

  it('a conta e o histórico passam para a nova conexão, sem duplicar, e as edições do dono ficam', async () => {
    const salary = pluggyTx('bank', { amount: 8000, type: 'CREDIT', category: 'Salary', date: recent(100), description: 'SALARIO' });
    const lunch = pluggyTx('bank', { amount: -50, type: 'DEBIT', category: 'Eating out', date: recent(3), description: 'RESTAURANTE X' });
    const twinA = pluggyTx('bank', { amount: -20, type: 'DEBIT', date: recent(2), description: 'INGRESSO' });
    const twinB = pluggyTx('bank', { amount: -20, type: 'DEBIT', date: recent(2), description: 'INGRESSO' });
    pluggy.transactions.set('bank', [salary, lunch, twinA, twinB]);
    pluggy.transactions.set('card', []);
    const oldId = await connect();
    await syncConnection(oldId, 'CONNECT', { force: true });
    const account = await prisma.account.findUniqueOrThrow({ where: { pluggyAccountId: 'bank' } });
    const lunchRow = await local(lunch.id);
    await runInTransaction((db) => updateProviderTransaction(db, lunchRow.id, { categoryName: 'HOUSING' }));

    // O dono reconecta no Meu Pluggy: item novo, contas e transações com ids novos.
    pluggy.items.set(NEW_ITEM, item(NEW_ITEM));
    pluggy.accounts.set(NEW_ITEM, [bankAccount('bank-2', NEW_ITEM, 5000, { taxNumber: OWNER_CPF }), cardAccount('card-2', NEW_ITEM, 300, 5000, 4700)]);
    const re = (t: typeof salary, accountId: string) => ({ ...t, id: `${t.id}-new`, accountId });
    pluggy.transactions.set('bank-2', [re(salary, 'bank-2'), re(lunch, 'bank-2'), re(twinA, 'bank-2'), re(twinB, 'bank-2')]);
    pluggy.transactions.set('card-2', []);
    pluggy.items.delete(ITEM); // a Pluggy não encontra mais o item antigo
    await syncConnection(oldId, 'SCHEDULE');
    expect((await prisma.connection.findUniqueOrThrow({ where: { id: oldId } })).health).toBe('NEEDS_ACTION');

    const newId = (await prisma.connection.create({ data: { pluggyItemId: NEW_ITEM } })).id;
    const run = await syncConnection(newId, 'CONNECT', { force: true });
    expect((await prisma.syncRun.findUniqueOrThrow({ where: { id: run.runId! } })).counters).toMatchObject({ accountsReconnected: 2, transactionsCreated: 0, transactionsRekeyed: 4 });

    const moved = await prisma.account.findUniqueOrThrow({ where: { id: account.id } });
    expect(moved).toMatchObject({ pluggyAccountId: 'bank-2', connectionId: newId, isActive: true });
    expect(await prisma.account.count()).toBe(2);
    expect(await prisma.transaction.count({ where: { deletedAt: null } })).toBe(4);
    const lunchAfter = await prisma.transaction.findUniqueOrThrow({ where: { id: lunchRow.id }, include: { category: true } });
    expect(lunchAfter).toMatchObject({ externalId: `${lunch.id}-new` });
    expect(lunchAfter.category?.key).toBe('HOUSING');
    expect((await prisma.connection.findUniqueOrThrow({ where: { id: oldId } })).isActive).toBe(false);

    // Rodar de novo não muda nada.
    pluggy.items.set(NEW_ITEM, item(NEW_ITEM, { lastUpdatedAt: new Date(Date.now() + 60_000).toISOString() }));
    await syncConnection(newId, 'SCHEDULE');
    expect(await prisma.transaction.count({ where: { deletedAt: null, missingSince: null } })).toBe(4);
  });

  it('conta de outra conexão ainda ativa e saudável não é tomada', async () => {
    pluggy.transactions.set('bank', []);
    pluggy.transactions.set('card', []);
    await syncConnection(await connect(), 'CONNECT', { force: true });
    pluggy.items.set(NEW_ITEM, item(NEW_ITEM));
    pluggy.accounts.set(NEW_ITEM, [bankAccount('bank-2', NEW_ITEM, 5000)]);
    pluggy.transactions.set('bank-2', []);
    const newId = (await prisma.connection.create({ data: { pluggyItemId: NEW_ITEM } })).id;
    await syncConnection(newId, 'CONNECT', { force: true });
    expect(await prisma.account.findUniqueOrThrow({ where: { pluggyAccountId: 'bank' } })).toMatchObject({ isActive: true });
    expect(await prisma.account.count({ where: { type: 'CHECKING' } })).toBe(2);
  });
});

describe('transferências do próprio titular (M11)', () => {
  const names = ['JOAO EXEMPLO SILVA'];
  const nature = (tx: Record<string, unknown>, accountType: 'CHECKING' | 'CREDIT' = 'CHECKING') =>
    natureOf({ accountType, tx: pluggyTx('x', tx as never), counterpartyDocHash: null, ownerDocHashes: new Set(), ownerNames: names });

  it('Pix para/do próprio nome é transferência interna; empresa com nome parecido e terceiros não', async () => {
    const { ownerNameKey, mentionsOwner } = await import('../../src/sync/classify.js');
    expect(ownerNameKey('João Exemplo Silva Souza')).toBe('JOAO EXEMPLO SILVA');
    expect(mentionsOwner('J. EXEMPLO SILVA SOUZA LTDA', names)).toBe(false);
    expect(nature({ amount: -500, type: 'DEBIT', category: 'Groceries', description: 'PIX QR CODE ESTATICO - DES  JOAO EXEMPLO SILVA  10/01 - DOCTO: 1' })).toBe('INTERNAL_TRANSFER');
    expect(nature({ amount: 400, type: 'CREDIT', category: 'Transfer - PIX', description: 'PIX RECEBIDO - REM  Joao Exemplo Silva  10/01 - DOCTO: 1' })).toBe('INTERNAL_TRANSFER');
    expect(nature({ amount: -300, type: 'DEBIT', category: 'Transfer - Bank Slip', description: 'PIX ENVIADO - DES  J. EXEMPLO SILVA SOU 10/01' })).toBe('EXPENSE');
    expect(nature({ amount: -200, type: 'DEBIT', category: 'Transfer - PIX', description: 'PIX ENVIADO - DES  MARIA TESTE COSTA 10/01' })).toBe('EXPENSE');
    // Compra que só cita o nome (ex.: loja com o nome do titular) não vira transferência.
    expect(nature({ amount: -30, type: 'DEBIT', category: 'Groceries', description: 'MERCADO JOAO EXEMPLO SILVA' })).toBe('EXPENSE');
  });

  it('"Pagamento de fatura" na conta é pagamento de cartão', () => {
    expect(nature({ amount: -100, type: 'DEBIT', category: 'Transfers', description: 'Pagamento de fatura' })).toBe('CARD_BILL_PAYMENT');
  });
});

describe('categoria pela descrição (M11+)', () => {
  it('sem categoria do banco: tarifa, IOF, seguro; nada adivinhado fora disso', () => {
    expect(categoryKeyOf('EXPENSE', null, 'TARF.PENDENTES')).toBe('BANK_FEES');
    expect(categoryKeyOf('EXPENSE', null, 'COBRANCA I.O.F. Saldo Devedor')).toBe('TAXES');
    expect(categoryKeyOf('EXPENSE', null, 'SEGURO CART DEB')).toBe('INSURANCE');
    expect(categoryKeyOf('EXPENSE', null, 'MERCADO DO ZE')).toBeNull();
    expect(categoryKeyOf('EXPENSE', 'Groceries', 'TARIFA')).toBe('GROCERIES'); // a categoria do banco vence
    expect(categoryKeyOf('EXPENSE', 'Account fees', 'TARF.PENDENTES')).toBe('BANK_FEES');
    expect(categoryKeyOf('EXPENSE', 'Categoria nova do banco', 'TARIFA X')).toBe('BANK_FEES');
  });
});
