import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PluggyClient, PluggyError } from '../../src/pluggy/client.js';
import { healthOf } from '../../src/sync/health.js';
import { displayNameOf, institutionOf } from '../../src/sync/institutions.js';
import { setPluggyClientForTests, syncAll, syncConnection } from '../../src/sync/sync.service.js';
import { balancesFor } from '../../src/ledger/balances.js';
import { addDays, today } from '../../src/ledger/dates.js';
import { num } from '../../src/ledger/money.js';
import { SECRET, bankAccount, cardAccount, createFakePluggy, item, type FakePluggy } from '../helpers/fake-pluggy.js';
import { prisma, resetDatabase } from '../helpers/db.js';

const ITEM = '6f7b3c0e-8d2a-4b8e-9a1c-2d4e6f8a0b1c';
let pluggy: FakePluggy & { invalidateKey: () => void };

beforeEach(async () => {
  await resetDatabase();
  pluggy = createFakePluggy() as FakePluggy & { invalidateKey: () => void };
  setPluggyClientForTests(pluggy.client);
  pluggy.items.set(ITEM, item(ITEM));
  pluggy.accounts.set(ITEM, [
    bankAccount('acc-checking', ITEM, 2500.75),
    bankAccount('acc-savings', ITEM, 10000, { subtype: 'SAVINGS_ACCOUNT', name: 'Poupança', marketingName: null }),
    cardAccount('acc-card', ITEM, 830.4, 8000, 6500),
  ]);
});
afterEach(() => setPluggyClientForTests(null));
afterAll(() => prisma.$disconnect());

const connect = async () => (await prisma.connection.create({ data: { pluggyItemId: ITEM } })).id;
const accounts = () => prisma.account.findMany({ orderBy: { name: 'asc' } });

describe('cliente Pluggy', () => {
  it('reaproveita a API key e renova quando a Pluggy responde 401', async () => {
    await pluggy.client.getItem(ITEM);
    await pluggy.client.getItem(ITEM);
    expect(pluggy.apiKeysIssued).toBe(1);
    pluggy.invalidateKey();
    await pluggy.client.getItem(ITEM);
    expect(pluggy.apiKeysIssued).toBe(2);
  });

  it('tenta de novo em 429 e 5xx, mas não em 404', async () => {
    pluggy.failNext.push({ status: 429, retryAfter: '60' }, { status: 503 });
    await expect(pluggy.client.getItem(ITEM)).resolves.toMatchObject({ id: ITEM });
    await expect(pluggy.client.getItem('nao-existe')).rejects.toMatchObject({ status: 404, retryable: false });
  });

  it('desiste depois das tentativas e o erro nunca contém o segredo', async () => {
    const client = new PluggyClient({
      clientId: 'x',
      clientSecret: SECRET,
      baseUrl: 'https://pluggy.test',
      sleep: async () => undefined,
      fetch: async () => new Response('{"message":"down"}', { status: 500 }),
    });
    const error = await client.getItem(ITEM).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PluggyError);
    expect(JSON.stringify(error) + String((error as Error).message)).not.toContain(SECRET);
  });
});

describe('saúde da conexão', () => {
  it.each([
    [{ status: 'UPDATED', executionStatus: 'SUCCESS' }, 'OK'],
    [{ status: 'UPDATED', executionStatus: 'PARTIAL_SUCCESS' }, 'PARTIAL'],
    [{ status: 'UPDATING', executionStatus: 'TRANSACTIONS_IN_PROGRESS' }, 'SYNCING'],
    [{ status: 'LOGIN_ERROR', executionStatus: 'INVALID_CREDENTIALS' }, 'NEEDS_ACTION'],
    [{ status: 'OUTDATED', executionStatus: 'USER_AUTHORIZATION_REVOKED' }, 'NEEDS_ACTION'],
    [{ status: 'OUTDATED', executionStatus: 'SITE_NOT_AVAILABLE' }, 'ERROR'],
    [{ status: 'UPDATED', executionStatus: 'SUCCESS', consentExpiresAt: '2020-01-01T00:00:00Z' }, 'NEEDS_ACTION'],
  ])('%o → %s', (input, expected) => {
    expect(healthOf(input)).toBe(expected);
  });
});

describe('instituição e nomes (formato real do Meu Pluggy)', () => {
  const meuPluggy = item(ITEM, { connector: { id: 200, name: 'MeuPluggy', isOpenFinance: false } });
  const withCompe = (compe: string) => bankAccount('x', ITEM, 1, { bankData: { transferNumber: `${compe}/0001/123-4` } });

  it.each([
    ['260', 'Nubank'],
    ['341', 'Itaú'],
    ['237', 'Bradesco'],
    ['001', 'Banco do Brasil'],
    ['380', 'PicPay'],
    ['999', 'Banco 999'],
  ])('COMPE %s → %s', (compe, name) => {
    expect(institutionOf(meuPluggy, [withCompe(compe)]).name).toBe(name);
  });

  it('cartão sem código COMPE herda o banco da conta da mesma conexão', () => {
    const card = cardAccount('c', ITEM, 10, 100, 90);
    expect(institutionOf(meuPluggy, [card, withCompe('260')]).name).toBe('Nubank');
  });

  it.each([
    [{ type: 'BANK', subtype: 'CHECKING_ACCOUNT', name: 'itau', marketingName: null }, 'Itaú', 'Itaú · Conta corrente'],
    [{ type: 'BANK', subtype: 'SAVINGS_ACCOUNT', name: 'Banco Bradesco', marketingName: null }, 'Bradesco', 'Bradesco · Poupança'],
    [{ type: 'CREDIT', subtype: 'CREDIT_CARD', name: 'basic', marketingName: null }, 'Nubank', 'Nubank · Basic'],
    [{ type: 'CREDIT', subtype: 'CREDIT_CARD', name: 'OUROCARD EXEMPLO', marketingName: null }, 'Banco do Brasil', 'Banco do Brasil · Ourocard Exemplo'],
    [{ type: 'CREDIT', subtype: 'CREDIT_CARD', name: 'Itaú Cartão Exemplo', marketingName: null }, 'Itaú', 'Itaú Cartão Exemplo'],
    [{ type: 'CREDIT', subtype: 'CREDIT_CARD', name: 'PIC PAY CARTAO EXEMPLO', marketingName: null }, 'PicPay', 'Pic Pay Cartao Exemplo'],
  ])('%o com %s → %s', (account, institution, expected) => {
    expect(displayNameOf(account as never, institution)).toBe(expected);
  });

  it('conexão do Meu Pluggy fica com o nome do banco, mesmo depois de nova verificação de status', async () => {
    pluggy.items.set(ITEM, meuPluggy);
    pluggy.accounts.set(ITEM, [withCompe('260')]);
    const id = await connect();
    await syncConnection(id, 'CONNECT', { force: true });
    await syncConnection(id, 'SCHEDULE');
    expect(await prisma.connection.findUniqueOrThrow({ where: { id } })).toMatchObject({ institutionName: 'Nubank', isOpenFinance: true });
    expect((await accounts())[0].name).toBe('Nubank · Conta corrente');
  });
});

describe('sincronização de contas e saldos', () => {
  it('importa contas, tipos e saldos do banco', async () => {
    const id = await connect();
    const result = await syncConnection(id, 'CONNECT', { force: true });
    expect(result.outcome).toBe('SUCCESS');

    const rows = await accounts();
    expect(rows.map((a) => [a.name, a.type, a.source]).sort()).toEqual([
      ['Itaú · Conta corrente', 'CHECKING', 'PLUGGY'],
      ['Itaú · Poupança', 'SAVINGS', 'PLUGGY'],
      ['Itaú Uniclass Visa', 'CREDIT', 'PLUGGY'],
    ].sort());
    const balances = await balancesFor(prisma, rows);
    const byName = Object.fromEntries(rows.map((a) => [a.name, balances.get(a.id)!]));
    expect(num(byName['Itaú · Conta corrente'].balance)).toBe(2500.75);
    // Dívida total = limite - disponível (inclui faturas anteriores não pagas), não só a fatura aberta.
    expect(num(byName['Itaú Uniclass Visa'].debt)).toBe(1500);
    expect(num(byName['Itaú Uniclass Visa'].availableLimit)).toBe(6500);

    const connection = await prisma.connection.findUniqueOrThrow({ where: { id } });
    expect(connection).toMatchObject({ institutionName: 'Itaú', health: 'OK', institutionColor: '#EC7000' });
    expect(await prisma.balanceSnapshot.count()).toBe(3);
  });

  it('é idempotente: rodar de novo não duplica contas nem snapshots do dia', async () => {
    const id = await connect();
    await syncConnection(id, 'CONNECT', { force: true });
    await syncConnection(id, 'MANUAL', { force: true });
    expect(await prisma.account.count()).toBe(3);
    expect(await prisma.balanceSnapshot.count()).toBe(3);
  });

  it('sem dado novo na Pluggy, só confere o status (NO_CHANGES)', async () => {
    const id = await connect();
    await syncConnection(id, 'CONNECT', { force: true });
    pluggy.calls.length = 0;
    const result = await syncConnection(id, 'SCHEDULE');
    expect(result.outcome).toBe('NO_CHANGES');
    expect(pluggy.calls.filter((c) => c.startsWith('GET /accounts'))).toHaveLength(0);
  });

  it('quando a Pluggy atualiza, o novo saldo entra e o nome dado pelo dono é mantido', async () => {
    const id = await connect();
    await syncConnection(id, 'CONNECT', { force: true });
    const checking = await prisma.account.findUniqueOrThrow({ where: { pluggyAccountId: 'acc-checking' } });
    await prisma.account.update({ where: { id: checking.id }, data: { name: 'Conta principal' } });

    pluggy.items.set(ITEM, item(ITEM, { lastUpdatedAt: new Date(Date.now() + 60_000).toISOString() }));
    pluggy.accounts.set(ITEM, [bankAccount('acc-checking', ITEM, 1999.9)]);
    const result = await syncConnection(id, 'SCHEDULE');
    expect(result.outcome).toBe('SUCCESS');

    const after = await prisma.account.findUniqueOrThrow({ where: { id: checking.id } });
    expect(after.name).toBe('Conta principal');
    expect(after.providerBalance?.toNumber()).toBe(1999.9);
    const run = await prisma.syncRun.findUniqueOrThrow({ where: { id: result.runId! } });
    expect(run.counters).toMatchObject({ accountsUpdated: 1, accountsCreated: 0, accountsMissing: 2 });
  });

  it('erro de login: conexão pede ação do dono e a tentativa fica registrada', async () => {
    pluggy.items.set(ITEM, item(ITEM, { status: 'LOGIN_ERROR', executionStatus: 'INVALID_CREDENTIALS' }));
    const id = await connect();
    await syncConnection(id, 'CONNECT', { force: true });
    const connection = await prisma.connection.findUniqueOrThrow({ where: { id } });
    expect(connection.health).toBe('NEEDS_ACTION');
    expect(connection.errorMessage).toContain('Reconecte');
    expect(await prisma.syncRun.count({ where: { connectionId: id } })).toBe(1);
  });

  it('item inexistente: FAILED com ITEM_NOT_FOUND, sem lançar erro', async () => {
    const id = (await prisma.connection.create({ data: { pluggyItemId: '00000000-0000-4000-8000-0000000000ff' } })).id;
    const result = await syncConnection(id, 'CONNECT', { force: true });
    expect(result.outcome).toBe('FAILED');
    expect(await prisma.connection.findUniqueOrThrow({ where: { id } })).toMatchObject({ health: 'NEEDS_ACTION', errorCode: 'ITEM_NOT_FOUND' });
  });

  it('Pluggy ainda coletando: não importa dados pela metade', async () => {
    pluggy.items.set(ITEM, item(ITEM, { status: 'UPDATING', executionStatus: 'ACCOUNTS_IN_PROGRESS' }));
    const id = await connect();
    const result = await syncConnection(id, 'CONNECT', { force: true });
    expect(result.outcome).toBe('NO_CHANGES');
    expect(await prisma.account.count()).toBe(0);
  });

  it('duas sincronizações simultâneas da mesma conexão: a segunda é pulada', async () => {
    const id = await connect();
    const [a, b] = await Promise.all([syncConnection(id, 'MANUAL', { force: true }), syncConnection(id, 'MANUAL', { force: true })]);
    expect([a.outcome, b.outcome].sort()).toEqual(['SKIPPED', 'SUCCESS']);
    expect(await prisma.account.count()).toBe(3);
  });

  it('dado do sandbox da Pluggy: saldo -1006,20 com pagamento mínimo e disponível = limite vira dívida de 1006,20', async () => {
    const card = cardAccount('sandbox-card', ITEM, -1006.2, 300000, 300000);
    card.creditData!.minimumPayment = 201.24;
    pluggy.accounts.set(ITEM, [card]);
    const id = await connect();
    await syncConnection(id, 'CONNECT', { force: true });
    const row = await prisma.account.findUniqueOrThrow({ where: { pluggyAccountId: 'sandbox-card' } });
    const b = (await balancesFor(prisma, [row])).get(row.id)!;
    expect(num(b.debt)).toBe(1006.2);
    expect(num(b.availableLimit)).toBe(298993.8);
  });

  it('cartão com saldo negativo e sem pagamento mínimo: crédito a favor, dívida zero', async () => {
    const card = cardAccount('overpaid', ITEM, -50, 1000, 1000);
    card.creditData!.minimumPayment = null;
    pluggy.accounts.set(ITEM, [card]);
    const id = await connect();
    await syncConnection(id, 'CONNECT', { force: true });
    const row = await prisma.account.findUniqueOrThrow({ where: { pluggyAccountId: 'overpaid' } });
    expect(num((await balancesFor(prisma, [row])).get(row.id)!.debt)).toBe(0);
  });

  it('fatura atual de cartão conectado, sem lançamentos importados, mostra a fatura aberta do banco', async () => {
    const { buildApp } = await import('../../src/app.js');
    const { setPassword, SESSION_COOKIE } = await import('../../src/modules/auth/auth.service.js');
    const { billWindowFor } = await import('../../src/ledger/bills.js');
    const { today } = await import('../../src/ledger/dates.js');
    const id = await connect();
    await syncConnection(id, 'CONNECT', { force: true });
    const card = await prisma.account.findUniqueOrThrow({ where: { pluggyAccountId: 'acc-card' } });
    const app = await buildApp();
    await setPassword('senha-de-teste-segura');
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-requested-with': 'r' }, payload: { password: 'senha-de-teste-segura' } });
    const cookie = `${SESSION_COOKIE}=${login.cookies.find((c) => c.name === SESSION_COOKIE)!.value}`;
    const month = billWindowFor(card, today()).month;
    const res = await app.inject({ method: 'GET', url: `/api/transactions/credit-cards/${card.id}/invoice/${month}`, headers: { cookie } });
    expect(res.json().data).toMatchObject({ source: 'PROVIDER', total: 830.4, minimumPayment: 120, status: 'OPEN' });
    const pay = await app.inject({ method: 'POST', url: `/api/transactions/credit-cards/${card.id}/pay-invoice`, headers: { cookie, 'x-requested-with': 'r' }, payload: { sourceAccountId: card.id, month } });
    expect(pay.statusCode).toBe(400);

    // O cartão já tem compras importadas; a fatura nova, aberta no dia do
    // fechamento, começa vazia. Não pode mostrar a dívida total do banco como se fosse ela.
    await prisma.transaction.create({ data: { accountId: card.id, date: addDays(today(), -40), amount: -50, nature: 'EXPENSE', source: 'PLUGGY', externalId: 'old-purchase' } });
    const billsBefore = await prisma.cardBill.count();
    const fresh = await app.inject({ method: 'GET', url: `/api/transactions/credit-cards/${card.id}/invoice/${month}`, headers: { cookie } });
    await app.inject({ method: 'GET', url: `/api/transactions/credit-cards/current`, headers: { cookie } });
    await app.inject({ method: 'GET', url: `/api/transactions/credit-cards/${card.id}/invoice/2030-01`, headers: { cookie } });
    expect(await prisma.cardBill.count()).toBe(billsBefore); // consultar não cria faturas
    expect(fresh.json().data).toMatchObject({ total: 0, invoiceTransactions: [] });
    expect(fresh.json().data.source).not.toBe('PROVIDER');
    await app.close();
  });

  it('cartões com o mesmo limite, disponível e saldo (limite compartilhado) contam a dívida uma vez só', async () => {
    // O primeiro vem sem vencimento nem mínimo; o segundo traz os dois e deve ser o principal.
    const a = cardAccount('card-a', ITEM, 6001, 10000, 3999);
    a.creditData!.minimumPayment = null;
    a.creditData!.balanceDueDate = null;
    const b = cardAccount('card-b', ITEM, 6001, 10000, 3999);
    const c = cardAccount('card-other', ITEM, 500, 3000, 2500);
    pluggy.accounts.set(ITEM, [a, b, c]);
    const id = await connect();
    await syncConnection(id, 'CONNECT', { force: true });
    const rows = await prisma.account.findMany({ where: { type: 'CREDIT' } });
    const byId = Object.fromEntries(rows.map((r) => [r.pluggyAccountId, r]));
    expect(byId['card-a'].sharedLimitAccountId).toBe(byId['card-b'].id);
    expect(byId['card-b'].sharedLimitAccountId).toBeNull();
    expect(byId['card-other'].sharedLimitAccountId).toBeNull();
    const balances = await balancesFor(prisma, rows);
    const totalDebt = rows.reduce((s, r) => s + num(balances.get(r.id)!.debt), 0);
    expect(totalDebt).toBe(6001 + 500);

    // A linha quitada continua agrupada enquanto os limites baterem.
    pluggy.items.set(ITEM, item(ITEM, { lastUpdatedAt: new Date(Date.now() + 120_000).toISOString() }));
    const paidA = cardAccount('card-a', ITEM, 0, 10000, 10000);
    paidA.creditData!.minimumPayment = null;
    paidA.creditData!.balanceDueDate = null;
    pluggy.accounts.set(ITEM, [paidA, cardAccount('card-b', ITEM, 0, 10000, 10000), c]);
    await syncConnection(id, 'SCHEDULE');
    expect((await prisma.account.findUniqueOrThrow({ where: { pluggyAccountId: 'card-a' } })).sharedLimitAccountId).toBe(byId['card-b'].id);

    // O banco atualizou um cartão e o outro não (6.070 × 6.000). Continua uma linha só.
    pluggy.items.set(ITEM, item(ITEM, { lastUpdatedAt: new Date(Date.now() + 240_000).toISOString() }));
    const staleA = cardAccount('card-a', ITEM, 6000, 10000, 4000);
    staleA.creditData!.minimumPayment = null;
    staleA.creditData!.balanceDueDate = null;
    pluggy.accounts.set(ITEM, [staleA, cardAccount('card-b', ITEM, 6070, 10000, 3930), c]);
    await syncConnection(id, 'SCHEDULE');
    expect((await prisma.account.findUniqueOrThrow({ where: { pluggyAccountId: 'card-a' } })).sharedLimitAccountId).toBe(byId['card-b'].id);
  });

  it('linha compartilhada com valores defasados entre os cartões é reconhecida na primeira importação', async () => {
    const first = cardAccount('card-a', ITEM, 6000, 10000, 4000);
    first.creditData!.minimumPayment = null;
    first.creditData!.balanceDueDate = null;
    pluggy.accounts.set(ITEM, [first, cardAccount('card-b', ITEM, 6070, 10000, 3930), cardAccount('other', ITEM, 9000, 10000, 1000)]);
    const id = await connect();
    await syncConnection(id, 'CONNECT', { force: true });
    const rows = Object.fromEntries((await prisma.account.findMany({ where: { type: 'CREDIT' } })).map((r) => [r.pluggyAccountId, r]));
    expect(rows['card-a'].sharedLimitAccountId).toBe(rows['card-b'].id);
    expect(rows['other'].sharedLimitAccountId).toBeNull();
  });

  it('conta criada com a cor do Meu Pluggy passa a usar a cor do banco; cor escolhida pelo dono fica', async () => {
    const id = await connect();
    await syncConnection(id, 'CONNECT', { force: true });
    await prisma.account.update({ where: { pluggyAccountId: 'acc-checking' }, data: { color: '#EF294B' } });
    await prisma.account.update({ where: { pluggyAccountId: 'acc-savings' }, data: { color: '#123456' } });
    await syncConnection(id, 'MANUAL', { force: true });
    expect((await prisma.account.findUniqueOrThrow({ where: { pluggyAccountId: 'acc-checking' } })).color).toBe('#EC7000');
    expect((await prisma.account.findUniqueOrThrow({ where: { pluggyAccountId: 'acc-savings' } })).color).toBe('#123456');
  });

  it('syncs simultâneos: um syncAll repetido reaproveita o que está rodando; duas conexões em paralelo não colidem', async () => {
    const OTHER = '7f7b3c0e-8d2a-4b8e-9a1c-2d4e6f8a0b1c';
    pluggy.items.set(OTHER, item(OTHER));
    pluggy.accounts.set(OTHER, [bankAccount('other-checking', OTHER, 10)]);
    await connect();
    await prisma.connection.create({ data: { pluggyItemId: OTHER } });
    const a = syncAll('STARTUP');
    const b = syncAll('LOGIN');
    expect(b).toBe(a);
    const results = await a;
    expect(results.map((r) => r.outcome)).toEqual(['SUCCESS', 'SUCCESS']);
    expect(await prisma.syncRun.count()).toBe(2);

    const ids = (await prisma.connection.findMany()).map((c) => c.id);
    const parallel = await Promise.all(ids.map((id) => syncConnection(id, 'MANUAL', { force: true })));
    expect(parallel.map((r) => r.outcome)).toEqual(['SUCCESS', 'SUCCESS']);
  });

  it('dois cartões sem uso e com o mesmo limite não são agrupados por coincidência', async () => {
    pluggy.accounts.set(ITEM, [cardAccount('x1', ITEM, 0, 5000, 5000), cardAccount('x2', ITEM, 0, 5000, 5000)]);
    const id = await connect();
    await syncConnection(id, 'CONNECT', { force: true });
    expect(await prisma.account.count({ where: { sharedLimitAccountId: { not: null } } })).toBe(0);
  });
});
