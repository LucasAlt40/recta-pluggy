/** Investments from Pluggy. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { SESSION_COOKIE, setPassword } from '../../src/modules/auth/auth.service.js';
import { setPluggyClientForTests, syncConnection } from '../../src/sync/sync.service.js';
import { netWorth, netWorthHistory } from '../../src/ledger/position.js';
import { bankAccount, createFakePluggy, investment, item, type FakePluggy } from '../helpers/fake-pluggy.js';
import { prisma, resetDatabase } from '../helpers/db.js';

const ITEM = '6f7b3c0e-8d2a-4b8e-9a1c-2d4e6f8a0b1c';
let app: FastifyInstance;
let cookie: string;
let pluggy: FakePluggy;

const sync = async () => {
  const id = (await prisma.connection.findFirst())?.id ?? (await prisma.connection.create({ data: { pluggyItemId: ITEM } })).id;
  return syncConnection(id, 'MANUAL', { force: true });
};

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
  pluggy.accounts.set(ITEM, [bankAccount('bb', ITEM, 500, { bankData: { transferNumber: '001/1/2', automaticallyInvestedBalance: 500 } as never })]);
});
afterEach(() => setPluggyClientForTests(null));

describe('investimentos', () => {
  it('posições entram no patrimônio; resgatadas não; aplicação automática não soma de novo', async () => {
    pluggy.investments.set(ITEM, [
      investment(ITEM, { balance: 1000 }),
      investment(ITEM, { name: 'FUNDO Y', type: 'MUTUAL_FUND', balance: 2500.5 }),
      investment(ITEM, { name: 'BOVA11', type: 'ETF', balance: 118.4, status: 'TOTAL_WITHDRAWAL', quantity: 0 }),
    ]);
    const result = await sync();
    expect(result.outcome).toBe('SUCCESS');
    const nw = await netWorth(prisma);
    expect(nw.groups.INVESTMENTS).toBe(3500.5);
    expect(nw.groups.CASH).toBe(500); // a aplicação automática já está no saldo da conta
    expect(nw.items.filter((i) => i.kind === 'INVESTMENT')).toHaveLength(2);
    expect(await prisma.investmentSnapshot.count()).toBe(3);

    const api = await app.inject({ method: 'GET', url: '/api/investments', headers: { 'x-requested-with': 'recta', cookie } });
    const body = api.json().data;
    expect(body.total).toBe(3500.5);
    expect(body.byType).toEqual({ FIXED_INCOME: 1000, MUTUAL_FUND: 2500.5 });
    expect(body.automaticallyInvested).toEqual([{ name: expect.any(String), amount: 500 }]);
  });

  it('posição que some do banco fica inativa e sai do patrimônio e da evolução', async () => {
    const cdb = investment(ITEM, { balance: 1000 });
    const fundo = investment(ITEM, { name: 'FUNDO Y', type: 'MUTUAL_FUND', balance: 200 });
    pluggy.investments.set(ITEM, [cdb, fundo]);
    await sync();
    expect((await netWorth(prisma)).groups.INVESTMENTS).toBe(1200);
    pluggy.investments.set(ITEM, [fundo]);
    await sync();
    expect((await netWorth(prisma)).groups.INVESTMENTS).toBe(200);
    expect(await prisma.investment.findUniqueOrThrow({ where: { pluggyInvestmentId: cdb.id } })).toMatchObject({ isActive: false });
    const history = await netWorthHistory(prisma);
    expect(history[history.length - 1].total).toBe(700);
  });

  it('lista vazia da Pluggy (falha momentânea) não zera as posições', async () => {
    const cdb = investment(ITEM, { balance: 1000 });
    pluggy.investments.set(ITEM, [cdb]);
    await sync();
    pluggy.investments.set(ITEM, []);
    await sync();
    expect((await netWorth(prisma)).groups.INVESTMENTS).toBe(1000);
    expect(await prisma.investment.findUniqueOrThrow({ where: { pluggyInvestmentId: cdb.id } })).toMatchObject({ isActive: true });
  });

  it('instituição sem investimentos (404) não quebra a sincronização', async () => {
    pluggy.investments.set(ITEM, null);
    expect((await sync()).outcome).toBe('SUCCESS');
    expect(await prisma.investment.count()).toBe(0);
  });

  it('dono pode tirar uma posição do patrimônio', async () => {
    pluggy.investments.set(ITEM, [investment(ITEM, { balance: 1000 })]);
    await sync();
    const id = (await prisma.investment.findFirstOrThrow()).id;
    await app.inject({ method: 'PATCH', url: `/api/investments/${id}`, headers: { 'x-requested-with': 'recta', cookie }, payload: { includeInNetWorth: false } });
    expect((await netWorth(prisma)).groups.INVESTMENTS).toBe(0);
  });
});
