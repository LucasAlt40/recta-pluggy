/** Apple Pay (Atalhos do iPhone) → pendentes e conciliação. Todos os dados são fictícios. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { SESSION_COOKIE, setPassword } from '../../src/modules/auth/auth.service.js';
import { setPluggyClientForTests, syncConnection } from '../../src/sync/sync.service.js';
import { cleanPending } from '../../src/sync/pending-cleanup.js';
import { addDays, today, toYmd } from '../../src/ledger/dates.js';
import { parseWalletAmount } from '../../src/ledger/wallet-parse.js';
import { bankAccount, cardAccount, createFakePluggy, item, pluggyTx, type FakePluggy } from '../helpers/fake-pluggy.js';
import { prisma, resetDatabase } from '../helpers/db.js';

// ---------------------------------------------------------------------------
// Valor em formato brasileiro
// ---------------------------------------------------------------------------

describe('parse do valor da Carteira', () => {
  const ok = (value: unknown) => {
    const r = parseWalletAmount(value);
    if (r.kind !== 'ok') throw new Error(`esperava valor, veio ${JSON.stringify(r)}`);
    return [r.amount.toFixed(2), r.currency];
  };

  it.each([
    ['R$ 1.234,56', '1234.56'],
    ['R$ 1.234,56', '1234.56'], // espaço não separável do iOS
    ['R$ 12,30', '12.30'],
    ['R$1.234,56', '1234.56'],
    ['R$ 0,50', '0.50'],
    ['R$ 10', '10.00'],
    ['R$ 1.234.567,89', '1234567.89'],
    ['1234,56', '1234.56'],
    ['12,5', '12.50'],
    ['1.234', '1234.00'],
    ['12.50', '12.50'],
    ['12.5', '12.50'],
    ['  R$ 7,00  ', '7.00'],
    ['7,00 BRL', '7.00'],
    ['BRL 7,00', '7.00'],
  ])('%j → %s', (input, expected) => {
    expect(ok(input)).toEqual([expected, 'BRL']);
  });

  it('número puro (campo Número no Atalhos)', () => {
    expect(ok(42.9)).toEqual(['42.90', 'BRL']);
    expect(ok(0.015)).toEqual(['0.02', 'BRL']);
  });

  it.each([
    ['US$ 10,00', 'USD'],
    ['$ 10.00', 'USD'],
    ['€ 9,99', 'EUR'],
    ['£5,00', 'GBP'],
  ])('moeda estrangeira %j', (input, currency) => {
    expect(ok(input)[1]).toBe(currency);
  });

  it.each([null, undefined, '', '   ', ' '])('vazio %j', (input) => {
    expect(parseWalletAmount(input).kind).toBe('empty');
  });

  it.each(['abc', 'R$', 'R$ 1,234,56', '1.23.4', 'R$ 12,345', '-R$ 10,00', 'R$ -10,00', 'R$ 0,00', '0', {}, true, Number.NaN, 'R$ 1.000.000.000,00'])(
    'inválido %j',
    (input) => {
      expect(parseWalletAmount(input).kind).toBe('invalid');
    },
  );
});

// ---------------------------------------------------------------------------
// Endpoint e conciliação
// ---------------------------------------------------------------------------

const ITEM = '6f7b3c0e-8d2a-4b8e-9a1c-2d4e6f8a0b1c';
let app: FastifyInstance;
let cookie: string;
let token: string;
let pluggy: FakePluggy;
let CONTA: string;
let CARTAO: string;

const day = (offset = 0) => toYmd(addDays(today(), offset));
const at = (offset = 0) => `${day(offset)}T15:00:00.000Z`;
const call = async (method: string, url: string, payload?: unknown) => {
  const res = await app.inject({ method: method as never, url: `/api${url}`, headers: { 'x-requested-with': 'recta', cookie }, payload: payload as never });
  return { status: res.statusCode, body: res.body ? res.json() : null };
};
/** As aproximações já gravadas passam a ter acontecido `minutes` minutos antes. */
const earlier = (minutes: number) =>
  prisma.$executeRaw`UPDATE wallet_taps SET occurred_at = occurred_at - make_interval(mins => ${minutes}), received_at = received_at - make_interval(mins => ${minutes})`;
/** Como o Atalhos chama: só o token, sem cookie nem X-Requested-With. */
const tap = async (body: Record<string, unknown>, auth = `Bearer ${token}`) => {
  const res = await app.inject({ method: 'POST', url: '/api/wallet/apple-pay', headers: { authorization: auth, 'content-type': 'application/json' }, payload: JSON.stringify(body) });
  return { status: res.statusCode, body: res.json() };
};
const compra = (over: Record<string, unknown> = {}) => ({ valor: 'R$ 50,00', estabelecimento: 'Padaria Estrela', cartao: 'Cartão Roxo', ...over });
const sync = async () => {
  const id = (await prisma.connection.findFirst())?.id ?? (await prisma.connection.create({ data: { pluggyItemId: ITEM } })).id;
  const result = await syncConnection(id, 'MANUAL', { force: true });
  expect(result.outcome).toBe('SUCCESS');
};
const send = (acc: string, ...txs: ReturnType<typeof pluggyTx>[]) => pluggy.transactions.set(acc, [...(pluggy.transactions.get(acc) ?? []), ...txs]);
const buy = (amount: number, over: Record<string, unknown> = {}) => pluggyTx('card', { amount, type: 'DEBIT', date: at(), status: 'PENDING', ...over });
const pendings = async () => (await call('GET', '/pending')).body.data.entries;
const history = async () => (await call('GET', '/pending?state=history')).body.data.entries;
const legOf = async (entryId: string) => (await prisma.pendingLeg.findFirstOrThrow({ where: { entryId } }));
const mapCard = async (name: string, accountId: string) => {
  const card = await prisma.walletCard.findFirstOrThrow({ where: { name } });
  return call('PUT', `/wallet/cards/${card.id}`, { accountId });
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
  pluggy.accounts.set(ITEM, [bankAccount('a', ITEM, 1000, { number: '0001/11111-1' }), cardAccount('card', ITEM, 0, 5000, 5000)]);
  send('card', buy(30, { id: 'old', status: 'POSTED', description: 'MERCADO', date: at(-60) }));
  await sync();
  const ids = new Map((await prisma.account.findMany()).map((x) => [x.pluggyAccountId, x.id]));
  [CONTA, CARTAO] = [ids.get('a')!, ids.get('card')!];
  await prisma.transaction.updateMany({ data: { nature: 'ADJUSTMENT', amount: 0 } });
  await prisma.account.update({ where: { id: CARTAO }, data: { closingDay: null, dueDay: 10 } });
  token = (await call('POST', '/wallet/token')).body.data.token;
});

describe('autenticação do endpoint', () => {
  it('sem token, token errado ou revogado: 401 e nada gravado', async () => {
    expect((await tap(compra(), '')).status).toBe(401);
    expect((await tap(compra(), 'Bearer rct_errado')).status).toBe(401);
    expect((await tap(compra(), token)).status).toBe(401); // sem "Bearer"
    await call('DELETE', '/wallet/token');
    expect((await tap(compra())).status).toBe(401);
    expect(await prisma.walletTap.count()).toBe(0);
  });

  it('um token novo invalida o anterior', async () => {
    const old = token;
    token = (await call('POST', '/wallet/token')).body.data.token;
    expect((await tap(compra(), `Bearer ${old}`)).status).toBe(401);
    expect((await tap(compra())).status).toBe(202);
  });

  it('o token não dá acesso ao resto da API, e a sessão não basta para o endpoint', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/pending', headers: { authorization: `Bearer ${token}` } });
    expect(res.statusCode).toBe(401);
    const viaSession = await call('POST', '/wallet/apple-pay', compra());
    expect(viaSession.status).toBe(401);
  });

  it('corpo que não é objeto: 400', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/wallet/apple-pay', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, payload: '[1]' });
    expect(res.statusCode).toBe(400);
  });
});

describe('recebendo a aproximação', () => {
  it('cartão desconhecido fica esperando; ao ligar o cartão, vira pendente', async () => {
    const first = await tap(compra());
    expect(first.status).toBe(202);
    expect(first.body.data).toMatchObject({ status: 'UNMAPPED_CARD', duplicate: false, pendingEntryId: null });
    expect(await pendings()).toEqual([]);

    const mapped = await mapCard('Cartão Roxo', CARTAO);
    expect(mapped.body.data).toEqual({ created: 1 });
    const [entry] = await pendings();
    expect(entry).toMatchObject({ origin: 'APPLE_PAY', kind: 'EXPENSE', amount: 50, description: 'Padaria Estrela', date: day(), maybeDeclined: false });
    expect(entry.legs[0]).toMatchObject({ accountId: CARTAO, amount: -50, status: 'OPEN' });

    // Daí em diante, o mesmo cartão (com outra grafia) cria o pendente na hora.
    const next = await tap(compra({ valor: 'R$ 12,30', estabelecimento: 'Café', cartao: '  cartao roxo ' }));
    expect(next.status).toBe(201);
    expect(next.body.data.status).toBe('CREATED');
    expect(await pendings()).toHaveLength(2);
  });

  it('só aceita conta ou cartão conectado', async () => {
    await tap(compra());
    const manual = await prisma.account.create({ data: { name: 'Carteira', type: 'CASH' } });
    expect((await mapCard('Cartão Roxo', manual.id)).status).toBe(400);
  });

  it('cartão de débito: pendente na conta corrente', async () => {
    await tap(compra({ cartao: 'Débito Azul' }));
    await mapCard('Débito Azul', CONTA);
    const [entry] = await pendings();
    expect(entry.legs[0]).toMatchObject({ accountId: CONTA, amount: -50 });
    expect((await call('GET', `/accounts/${CONTA}`)).body.data.balance).toBe(1000); // saldo do banco intacto
  });

  it('cartão da família: o pendente já nasce como Família', async () => {
    await prisma.account.update({ where: { id: CARTAO }, data: { familyCard: true } });
    await tap(compra());
    await mapCard('Cartão Roxo', CARTAO);
    expect((await pendings())[0].isFamily).toBe(true);
  });

  it('duplicata: mesmo cartão, valor e estabelecimento em poucos minutos', async () => {
    await tap(compra({ valor: 'R$ 1,00', estabelecimento: 'Setup' }));
    await mapCard('Cartão Roxo', CARTAO);
    await earlier(30);
    const a = await tap(compra());
    await earlier(1);
    const b = await tap(compra({ estabelecimento: 'PADARIA  estrela' }));
    expect(a.status).toBe(201);
    expect(b.status).toBe(200);
    expect(b.body.data).toMatchObject({ status: 'DUPLICATE', duplicate: true, pendingEntryId: a.body.data.pendingEntryId });
    // Outro valor, outro lugar ou depois da janela: compra nova.
    expect((await tap(compra({ valor: 'R$ 51,00' }))).status).toBe(201);
    expect((await tap(compra({ estabelecimento: 'Posto' }))).status).toBe(201);
    await earlier(11);
    expect((await tap(compra())).status).toBe(201);
    expect(await pendings()).toHaveLength(5); // Setup, a, 51,00, Posto e a de 11 min depois
  });

  it('duas execuções ao mesmo tempo gravam uma compra só', async () => {
    await tap(compra({ valor: 'R$ 1,00' }));
    await mapCard('Cartão Roxo', CARTAO);
    const body = compra({ valor: 'R$ 99,90', estabelecimento: 'Livraria' });
    const results = await Promise.all([tap(body), tap(body), tap(body)]);
    expect(results.map((r) => r.body.data.status).sort()).toEqual(['CREATED', 'DUPLICATE', 'DUPLICATE']);
    expect((await pendings()).filter((e: { amount: number }) => e.amount === 99.9)).toHaveLength(1);
  });

  it('sem valor (ou ilegível): espera o dono digitar', async () => {
    await tap(compra({ valor: 'R$ 2,00' }));
    await mapCard('Cartão Roxo', CARTAO);
    const empty = await tap(compra({ valor: '', estabelecimento: null }));
    const junk = await tap(compra({ valor: 'R$ abc', estabelecimento: 'Banca' }));
    expect(empty.status).toBe(202);
    expect(empty.body.data.status).toBe('NO_AMOUNT');
    expect(junk.body.data.status).toBe('NO_AMOUNT');
    const resolved = await call('POST', `/wallet/taps/${empty.body.data.tapId}/resolve`, { amount: 18.5 });
    expect(resolved.status).toBe(200);
    const entry = (await pendings()).find((e: { id: string }) => e.id === resolved.body.data.pendingEntryId);
    expect(entry).toMatchObject({ amount: 18.5, description: 'Apple Pay', origin: 'APPLE_PAY' });
    expect((await call('POST', `/wallet/taps/${junk.body.data.tapId}/ignore`)).status).toBe(200);
    expect((await call('POST', `/wallet/taps/${junk.body.data.tapId}/resolve`, { amount: 1 })).status).toBe(400);
    expect((await call('GET', '/wallet')).body.data.waiting).toEqual([]);
  });

  it('moeda estrangeira espera o valor em reais', async () => {
    await tap(compra({ valor: 'R$ 2,00' }));
    await mapCard('Cartão Roxo', CARTAO);
    const res = await tap(compra({ valor: 'US$ 10,00', estabelecimento: 'Shop' }));
    expect(res.body.data.status).toBe('FOREIGN');
    const resolved = await call('POST', `/wallet/taps/${res.body.data.tapId}/resolve`, { amount: 58.3 });
    expect(resolved.status).toBe(200);
  });

  it('a data é sempre a da chegada, mesmo se o Atalhos mandar uma', async () => {
    await tap(compra({ valor: 'R$ 2,00' }));
    await mapCard('Cartão Roxo', CARTAO);
    const before = Date.now();
    await tap(compra({ valor: 'R$ 3,00', data: '2020-01-01T10:00:00-03:00' }));
    expect((await pendings()).find((e: { amount: number }) => e.amount === 3).date).toBe(day());
    const row = await prisma.walletTap.findFirstOrThrow({ where: { amount: 3 } });
    expect(row.occurredAt.getTime()).toBe(row.receivedAt.getTime());
    expect(row.receivedAt.getTime()).toBeGreaterThanOrEqual(before);
  });

  it('guarda o que chegou, sem o token', async () => {
    await tap(compra());
    const row = await prisma.walletTap.findFirstOrThrow();
    expect(JSON.stringify(row.payload)).not.toContain(token);
    expect(row.payload).toMatchObject({ valor: 'R$ 50,00', cartao: 'Cartão Roxo' });
  });
});

describe('conciliação com o banco', () => {
  beforeEach(async () => {
    await tap(compra({ valor: 'R$ 1,00', estabelecimento: 'Setup' }));
    await mapCard('Cartão Roxo', CARTAO);
    await call('POST', `/pending/${(await pendings())[0].id}/remove`);
  });
  const entryOf = async (res: { body: { data: { pendingEntryId: string } } }) => res.body.data.pendingEntryId;

  it('valor igual, nome diferente no banco: baixa automática e a transação segue normal', async () => {
    const id = await entryOf(await tap(compra()));
    send('card', buy(50, { description: 'PAG*PADARIAESTRELA SAO PAULO', date: at(1) }));
    await sync();
    const leg = await legOf(id);
    expect(leg).toMatchObject({ status: 'MATCHED', matchedBy: 'AUTO' });
    expect(await pendings()).toEqual([]);
    const t = await prisma.transaction.findUniqueOrThrow({ where: { id: leg.transactionId! } });
    expect(t).toMatchObject({ nature: 'EXPENSE', deletedAt: null });
    expect(t.amount.toNumber()).toBe(-50);
  });

  it('data de lançamento até 7 dias depois casa; fora da janela, não', async () => {
    const id = await entryOf(await tap(compra()));
    send('card', buy(50, { description: 'PADARIA', date: at(9) }));
    await sync();
    expect((await legOf(id)).status).toBe('OPEN');
  });

  it('cartão errado ou valor diferente não dão baixa', async () => {
    const id = await entryOf(await tap(compra()));
    send('a', pluggyTx('a', { amount: -50, type: 'DEBIT', date: at(), description: 'PADARIA ESTRELA' }));
    send('card', buy(52, { description: 'PADARIA ESTRELA' }));
    await sync();
    expect((await legOf(id)).status).toBe('OPEN');
    // R$ 52 está a menos de 10%: aparece como sugestão.
    const suggestions = (await call('GET', '/pending')).body.data.suggestions;
    expect(suggestions.map((s: { entryId: string }) => s.entryId)).toContain(id);
  });

  it('dois valores iguais: cada um com o estabelecimento mais parecido', async () => {
    const padaria = await entryOf(await tap(compra({ valor: 'R$ 25,00' })));
    const posto = await entryOf(await tap(compra({ valor: 'R$ 25,00', estabelecimento: 'Posto Shell' })));
    send('card', buy(25, { id: 'tx-posto', description: 'SHELL POSTO 123' }), buy(25, { id: 'tx-pad', description: 'PADARIAESTRELA' }));
    await sync();
    const external = async (entryId: string) => (await prisma.transaction.findUniqueOrThrow({ where: { id: (await legOf(entryId)).transactionId! } })).externalId;
    expect(await external(padaria)).toBe('tx-pad');
    expect(await external(posto)).toBe('tx-posto');
  });

  it('só uma de duas compras iguais chegou: a outra continua pendente', async () => {
    await tap(compra({ valor: 'R$ 8,00', estabelecimento: 'Café' }));
    await earlier(20);
    await tap(compra({ valor: 'R$ 8,00', estabelecimento: 'Café' }));
    send('card', buy(8, { description: 'CAFE' }));
    await sync();
    expect((await pendings()).filter((e: { amount: number }) => e.amount === 8)).toHaveLength(1);
  });

  it('compra antiga do mesmo valor (que já estava no banco) não dá baixa', async () => {
    send('card', buy(50, { description: 'PADARIA ESTRELA', date: at(-1) }));
    await sync();
    const id = await entryOf(await tap(compra()));
    await sync();
    expect((await legOf(id)).status).toBe('OPEN');
  });

  it('parcelado na maquininha: a 1ª parcela dá baixa e o pendente vira 3x; desfazer volta', async () => {
    const id = await entryOf(await tap(compra({ valor: 'R$ 100,00', estabelecimento: 'Loja' })));
    send('card', buy(33.34, { description: 'LOJA', creditCardMetadata: { installmentNumber: 1, totalInstallments: 3 } as never }));
    await sync();
    const leg = await legOf(id);
    expect(leg.status).toBe('MATCHED');
    expect((await prisma.pendingEntry.findUniqueOrThrow({ where: { id } })).installments).toBe(3);
    expect((await call('POST', `/pending/legs/${leg.id}/unlink`)).status).toBe(200);
    expect((await prisma.pendingEntry.findUniqueOrThrow({ where: { id } })).installments).toBe(1);
  });

  it('desfazer reabre e o par não volta a casar', async () => {
    const id = await entryOf(await tap(compra()));
    send('card', buy(50, { description: 'PADARIA ESTRELA' }));
    await sync();
    const leg = await legOf(id);
    await call('POST', `/pending/legs/${leg.id}/unlink`);
    await sync();
    expect((await legOf(id)).status).toBe('OPEN');
  });
});

describe('o banco nunca mandou (provável recusa)', () => {
  let id: string;
  const age = async (days: number) => {
    await prisma.pendingEntry.update({ where: { id }, data: { date: addDays(today(), -days), createdAt: addDays(new Date(), -days) } });
  };
  const bankHeard = (at: Date | null) => prisma.connection.updateMany({ data: { lastIngestAt: at } });

  beforeEach(async () => {
    await tap(compra({ valor: 'R$ 1,00', estabelecimento: 'Setup' }));
    await mapCard('Cartão Roxo', CARTAO);
    await prisma.pendingLeg.updateMany({ data: { status: 'REMOVED' } });
    id = (await tap(compra())).body.data.pendingEntryId;
  });

  it('selo "talvez recusada" a partir de 7 dias', async () => {
    await age(6);
    expect((await pendings())[0].maybeDeclined).toBe(false);
    await age(7);
    expect((await pendings())[0].maybeDeclined).toBe(true);
  });

  it('expira aos 15 dias como "não chegou" e pode ser restaurado', async () => {
    await age(14);
    await bankHeard(new Date());
    await cleanPending();
    expect((await legOf(id)).status).toBe('OPEN');

    await age(15);
    await cleanPending();
    expect((await legOf(id)).status).toBe('EXPIRED');
    const [entry] = (await history()).filter((e: { id: string }) => e.id === id);
    expect(entry).toMatchObject({ expiredBy: 'NOT_ARRIVED', maybeDeclined: false });

    expect((await call('POST', `/pending/${id}/restore`)).status).toBe(200);
    expect((await prisma.pendingEntry.findUniqueOrThrow({ where: { id } })).expiredBy).toBeNull();
    expect((await legOf(id)).status).toBe('OPEN');
  });

  it('não expira se o banco não mandou nada desde a aproximação', async () => {
    await age(20);
    await bankHeard(addDays(new Date(), -21));
    await cleanPending();
    expect((await legOf(id)).status).toBe('OPEN');
    await bankHeard(null);
    await cleanPending();
    expect((await legOf(id)).status).toBe('OPEN');
  });

  it('pendente digitado à mão não expira por esta regra', async () => {
    await prisma.pendingEntry.update({ where: { id }, data: { origin: 'MANUAL' } });
    await age(20);
    await bankHeard(new Date());
    await cleanPending();
    expect((await legOf(id)).status).toBe('OPEN');
  });
});

describe('aviso de compras novas', () => {
  const unseen = async () => (await call('GET', '/wallet')).body.data.unseen as Array<{ merchant: string; receivedAt: string }>;

  it('mostra a compra que virou pendente até o dono marcar como vista; a seguinte volta a avisar', async () => {
    await tap(compra());
    await mapCard('Cartão Roxo', CARTAO);
    await tap(compra({ estabelecimento: 'Mercado Lua' }));
    const first = await unseen();
    expect(first.map((t) => t.merchant)).toContain('Mercado Lua');

    expect((await call('POST', '/wallet/seen', { until: first[0].receivedAt })).status).toBe(200);
    expect(await unseen()).toHaveLength(0);

    await new Promise((r) => setTimeout(r, 5));
    await tap(compra({ estabelecimento: 'Posto Sol' }));
    expect((await unseen()).map((t) => t.merchant)).toEqual(['Posto Sol']);
  });

  it('não avisa de compra com mais de 7 dias, nem de pendente removido', async () => {
    await tap(compra());
    await mapCard('Cartão Roxo', CARTAO);
    const [row] = await unseen();
    expect(row).toBeDefined();
    await earlier(8 * 24 * 60);
    expect(await unseen()).toHaveLength(0);

    await tap(compra({ estabelecimento: 'Mercado Lua' }));
    const entry = await prisma.walletTap.findFirstOrThrow({ where: { merchant: 'Mercado Lua' } });
    await call('POST', `/pending/${entry.pendingEntryId}/remove`, {});
    expect(await unseen()).toHaveLength(0);
  });

  it('exige sessão', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/wallet/seen', headers: { authorization: `Bearer ${token}`, 'x-requested-with': 'recta' }, payload: { until: new Date().toISOString() } });
    expect(res.statusCode).toBe(401);
  });
});
