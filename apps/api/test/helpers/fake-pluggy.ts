/**
 * In-memory Pluggy for tests: answers /auth, /items/:id and /accounts like the real API
 * (shapes from docs.pluggy.ai). Tests mutate `items` / `accounts` to simulate the bank.
 */
import { PluggyClient } from '../../src/pluggy/client.js';
import type { PluggyAccount, PluggyBill, PluggyInvestment, PluggyItem, PluggyTransaction } from '../../src/pluggy/types.js';

export interface FakePluggy {
  items: Map<string, PluggyItem>;
  accounts: Map<string, PluggyAccount[]>;
  /** By Pluggy account id. */
  transactions: Map<string, PluggyTransaction[]>;
  /** By Pluggy card account id. Missing = the institution offers no bills (404). */
  bills: Map<string, PluggyBill[]>;
  /** By item id. Missing = no investments (empty list); `null` = endpoint not offered (404). */
  investments: Map<string, PluggyInvestment[] | null>;
  /** Page size used by the fake /v2/transactions (to exercise the cursor). */
  pageSize: number;
  /** dateFrom received per account on the last call. */
  lastDateFrom: Map<string, string>;
  calls: string[];
  /** Status to force on the next N calls (e.g. 500, 429). */
  failNext: Array<{ status: number; retryAfter?: string }>;
  apiKeysIssued: number;
  client: PluggyClient;
}

export const SECRET = 'pluggy_sk_test_secret_value_never_logged';

export function createFakePluggy(): FakePluggy {
  const state: Omit<FakePluggy, 'client'> = {
    items: new Map(),
    accounts: new Map(),
    transactions: new Map(),
    bills: new Map(),
    investments: new Map(),
    pageSize: 500,
    lastDateFrom: new Map(),
    calls: [],
    failNext: [],
    apiKeysIssued: 0,
  };
  let validKey = '';

  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    state.calls.push(`${method} ${url.pathname}`);
    const forced = state.failNext.shift();
    if (forced) return json(forced.status, { message: 'forced', code: forced.status }, forced.retryAfter ? { 'retry-after': forced.retryAfter } : {});

    if (url.pathname === '/auth' && method === 'POST') {
      const body = JSON.parse(String(init?.body));
      if (body.clientSecret !== SECRET) return json(401, { message: 'invalid credentials' });
      state.apiKeysIssued += 1;
      validKey = `key-${state.apiKeysIssued}`;
      return json(200, { apiKey: validKey });
    }
    const headers = new Headers(init?.headers);
    if (headers.get('x-api-key') !== validKey) return json(401, { message: 'unauthorized' });

    const itemMatch = /^\/items\/([^/]+)$/.exec(url.pathname);
    if (itemMatch) {
      const item = state.items.get(itemMatch[1]);
      return item ? json(200, item) : json(404, { message: 'Item not found', codeDescription: 'ITEM_NOT_FOUND' });
    }
    if (url.pathname === '/v2/transactions') {
      const accountId = url.searchParams.get('accountId') ?? '';
      const dateFrom = url.searchParams.get('dateFrom') ?? '0000-00-00';
      state.lastDateFrom.set(accountId, dateFrom);
      const all = (state.transactions.get(accountId) ?? []).filter((t) => t.date.slice(0, 10) >= dateFrom);
      const offset = Number(url.searchParams.get('after') ?? 0);
      const results = all.slice(offset, offset + state.pageSize);
      const nextOffset = offset + state.pageSize;
      // Like the real API, `next` may be a URL; only its `after` must be sent back.
      const next = nextOffset < all.length ? `/v2/transactions?accountId=${accountId}&after=${nextOffset}` : null;
      return json(200, { results, next });
    }
    if (url.pathname === '/bills') {
      const list = state.bills.get(url.searchParams.get('accountId') ?? '');
      return list ? json(200, { total: list.length, totalPages: 1, page: 1, results: list }) : json(404, { message: 'not found' });
    }
    if (url.pathname === '/investments') {
      const list = state.investments.get(url.searchParams.get('itemId') ?? '');
      if (list === null) return json(404, { message: 'not found' });
      const results = list ?? [];
      return json(200, { total: results.length, totalPages: 1, page: 1, results });
    }
    if (url.pathname === '/accounts') {
      const results = state.accounts.get(url.searchParams.get('itemId') ?? '') ?? [];
      return json(200, { total: results.length, totalPages: 1, page: 1, results });
    }
    return json(404, { message: 'not found' });
  };

  const client = new PluggyClient({ clientId: 'test-client', clientSecret: SECRET, baseUrl: 'https://pluggy.test', fetch: fakeFetch, sleep: async () => undefined });
  return Object.assign(state, { client, invalidateKey: () => (validKey = 'expired') }) as FakePluggy & { invalidateKey: () => void };
}

export function item(id: string, overrides: Partial<PluggyItem> = {}): PluggyItem {
  return {
    id,
    connector: { id: 601, name: 'Itaú', imageUrl: 'https://cdn.pluggy.ai/itau.svg', primaryColor: 'EC7000', isOpenFinance: true },
    status: 'UPDATED',
    executionStatus: 'SUCCESS',
    error: null,
    lastUpdatedAt: new Date(Date.now() - 3_600_000).toISOString(),
    nextAutoSyncAt: null,
    consentExpiresAt: null,
    ...overrides,
  };
}

export function bankAccount(id: string, itemId: string, balance: number, overrides: Partial<PluggyAccount> = {}): PluggyAccount {
  return {
    id,
    itemId,
    type: 'BANK',
    subtype: 'CHECKING_ACCOUNT',
    number: '0001/12345-6',
    name: 'Conta Corrente',
    marketingName: 'Itaú Personnalité',
    balance,
    currencyCode: 'BRL',
    bankData: { transferNumber: '341/0001/12345-6', closingBalance: balance, automaticallyInvestedBalance: 0 },
    creditData: null,
    ...overrides,
  };
}

export function cardAccount(id: string, itemId: string, openBill: number, limit: number, available: number): PluggyAccount {
  return {
    id,
    itemId,
    type: 'CREDIT',
    subtype: 'CREDIT_CARD',
    number: '4321',
    name: 'Cartão Itaú',
    marketingName: 'Itaú Uniclass Visa',
    balance: openBill,
    currencyCode: 'BRL',
    bankData: null,
    creditData: {
      brand: 'VISA',
      balanceCloseDate: null,
      balanceDueDate: '2026-12-10',
      creditLimit: limit,
      availableCreditLimit: available,
      minimumPayment: 120,
      status: 'ACTIVE',
      holderType: 'MAIN',
    },
  };
}

let txSeq = 0;
/** Pluggy transaction in the shape Open Finance sends (bank: signed; card: charge positive). */
export function pluggyTx(accountId: string, overrides: Partial<PluggyTransaction> & { amount: number; type: 'DEBIT' | 'CREDIT' }): PluggyTransaction {
  txSeq += 1;
  return {
    id: `tx-${txSeq}-${Math.random().toString(36).slice(2, 8)}`,
    accountId,
    description: 'Movimento',
    descriptionRaw: null,
    currencyCode: 'BRL',
    date: '2026-11-20T03:00:00.000Z',
    category: null,
    categoryId: null,
    status: 'POSTED',
    operationType: null,
    paymentData: null,
    creditCardMetadata: null,
    merchant: null,
    ...overrides,
  };
}

let invSeq = 0;
/** Investment position in the shape Open Finance sends (a CDB). */
export function investment(itemId: string, overrides: Partial<PluggyInvestment> = {}): PluggyInvestment {
  invSeq += 1;
  return {
    id: `inv-${invSeq}-${Math.random().toString(36).slice(2, 8)}`,
    itemId,
    name: 'CDB - BANCO X',
    type: 'FIXED_INCOME',
    subtype: 'CDB',
    balance: 1000,
    amount: 1000,
    amountOriginal: 950,
    amountProfit: 50,
    rate: 100,
    rateType: 'CDI',
    date: '2026-11-24T15:00:00.000Z',
    dueDate: '2028-07-27T03:00:00.000Z',
    issuer: 'BANCO X',
    status: 'ACTIVE',
    ...overrides,
  };
}
