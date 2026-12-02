/**
 * Connection sync.
 *
 * Per connection, idempotent:
 *  1. GET /items/{id}: refresh status/health (cheap; done on every check).
 *  2. If Pluggy has data newer than the version last imported in full (item.lastUpdatedAt), or the run is forced,
 *     import accounts and balances (upsert by Pluggy account id) and record a daily snapshot.
 *  3. Close a SyncRun with counters, so every attempt is visible in the UI.
 *
 * Meu Pluggy refreshes the bank data once a day; Recta only reads it. There is no PATCH here.
 */
import { runPendingMatching } from '../ledger/pending-match.js';
import { serialized } from './queue.js';
import { SYNC_TX_TIMEOUT_MS } from './limits.js';
import type { Account, Connection, Prisma, SyncTrigger } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';
import { audit } from '../ledger/audit.js';
import { parseYmd, parts, today } from '../ledger/dates.js';
import { dec } from '../ledger/money.js';
import { PluggyClient, PluggyError } from '../pluggy/client.js';
import type { PluggyAccount, PluggyItem } from '../pluggy/types.js';
import { healthMessage, healthOf } from './health.js';
import { MEUPLUGGY_CONNECTOR_ID, displayNameOf, institutionOf, providerName } from './institutions.js';
import { documentHash } from './classify.js';
import { emptyTransactionCounters, importAccountTransactions, type TransactionCounters } from './transactions.js';
import { emptyBillCounters, syncCardBills, type BillCounters } from './bills.js';
import { importInvestments } from './investments.js';
import { runMatching } from '../ledger/matching.js';
import { ownerNameKey } from './classify.js';
import type { Owners } from './transactions.js';
import { applyRules } from '../ledger/rules.js';
import { detectRecurring } from '../ledger/recurring.js';
import { notifyInsights } from '../ledger/insights.js';
import { addDays } from '../ledger/dates.js';
import { env } from '../shared/config/env.js';

/** Brand color of the "MeuPluggy" connector, which early imports gave to every account. */
const MEUPLUGGY_COLOR = '#ef294b';

let client: PluggyClient | null = null;
let clientOverride: PluggyClient | null = null;

/**
 * The configured client, or null when Pluggy credentials are not set or sync is turned off.
 * Every path to Pluggy goes through here, so SYNC_ENABLED=false really stops them all.
 */
export function pluggyClient(): PluggyClient | null {
  if (clientOverride) return clientOverride;
  if (!env.SYNC_ENABLED) return null;
  if (!env.PLUGGY_CLIENT_ID || !env.PLUGGY_CLIENT_SECRET) return null;
  client ??= new PluggyClient({ clientId: env.PLUGGY_CLIENT_ID, clientSecret: env.PLUGGY_CLIENT_SECRET, baseUrl: env.PLUGGY_BASE_URL });
  return client;
}

/** Tests inject a client talking to a simulated Pluggy. */
export function setPluggyClientForTests(c: PluggyClient | null): void {
  clientOverride = c;
}

export class PluggyNotConfiguredError extends Error {
  constructor() {
    super('Pluggy credentials are not configured (PLUGGY_CLIENT_ID / PLUGGY_CLIENT_SECRET)');
  }
}

// ---------------------------------------------------------------------------
// Mapping provider data
// ---------------------------------------------------------------------------

function accountTypeOf(a: PluggyAccount): Account['type'] {
  if (a.type === 'CREDIT') return 'CREDIT';
  if (a.subtype === 'SAVINGS_ACCOUNT') return 'SAVINGS';
  return 'CHECKING';
}

const dateOrNull = (value?: string | null) => (value ? parseYmd(value.slice(0, 10)) : null);
const money = (value?: number | null) => (value === null || value === undefined ? null : dec(value));

/** Provider-owned fields: always overwritten on sync. Owner edits (name, color, days) are kept. */
function providerFields(a: PluggyAccount, connectionId: string) {
  return {
    connectionId,
    subtype: a.subtype ?? null,
    numberMasked: a.number ? (a.type === 'CREDIT' ? a.number : `•••${a.number.slice(-4)}`) : null,
    currency: a.currencyCode ?? 'BRL',
    providerBalance: dec(a.balance),
    providerBalanceAt: new Date(),
    creditLimit: a.type === 'CREDIT' ? money(a.creditData?.creditLimit) : undefined,
    availableCreditLimit: money(a.creditData?.availableCreditLimit),
    balanceCloseDate: dateOrNull(a.creditData?.balanceCloseDate),
    balanceDueDate: dateOrNull(a.creditData?.balanceDueDate),
    minimumPayment: money(a.creditData?.minimumPayment),
    holderType: a.creditData?.holderType ?? null,
    cardStatus: a.creditData?.status ?? null,
    providerDetails: { bankData: a.bankData ?? null, creditData: a.creditData ?? null } as Prisma.InputJsonValue,
  };
}

function connectionFields(item: PluggyItem) {
  const health = healthOf(item);
  return {
    connectorId: item.connector?.id ?? null,
    ...(item.connector && item.connector.id !== MEUPLUGGY_CONNECTOR_ID
      ? {
          institutionName: item.connector.name,
          institutionLogo: item.connector.imageUrl ?? null,
          institutionColor: item.connector.primaryColor ? `#${item.connector.primaryColor.replace('#', '').slice(0, 6)}` : null,
          isOpenFinance: item.connector.isOpenFinance ?? null,
        }
      : {}),
    health,
    providerStatus: item.status,
    executionStatus: item.executionStatus ?? null,
    statusDetail: (item.statusDetail ?? undefined) as Prisma.InputJsonValue | undefined,
    errorCode: item.error?.code ?? (health === 'NEEDS_ACTION' || health === 'ERROR' ? item.executionStatus ?? null : null),
    errorMessage: healthMessage(health, item),
    providerUpdatedAt: item.lastUpdatedAt ? new Date(item.lastUpdatedAt) : null,
    nextAutoSyncAt: item.nextAutoSyncAt ? new Date(item.nextAutoSyncAt) : null,
    consentExpiresAt: item.consentExpiresAt ? new Date(item.consentExpiresAt) : null,
    lastCheckAt: new Date(),
  };
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

interface Counters {
  accountsCreated: number;
  accountsUpdated: number;
  accountsReconnected: number;
  accountsMissing: number;
  snapshots: number;
}

/**
 * Reconnecting a bank in Meu Pluggy creates a new item with new account ids. The account already
 * known (same institution, type and number) that lost its connection (removed, or Pluggy no longer
 * finds the item) is moved to the new connection instead of importing the history twice. Its old
 * transactions are matched to the new ids by date and amount (see transactions.ts).
 */
async function adoptReconnectedAccount(
  db: Prisma.TransactionClient,
  connection: Connection,
  a: PluggyAccount,
  numberMasked: string | null,
  institution: string | null,
): Promise<Account | null> {
  if (!numberMasked || !institution) return null;
  const candidates = await db.account.findMany({
    where: {
      source: 'PLUGGY',
      type: accountTypeOf(a),
      subtype: a.subtype ?? null,
      numberMasked,
      connectionId: { not: connection.id },
      connection: { institutionName: institution },
      OR: [{ isActive: false }, { connection: { isActive: false } }, { connection: { health: 'NEEDS_ACTION' } }],
    },
  });
  if (candidates.length !== 1) return null; // none, or ambiguous: import as a new account
  const old = candidates[0];
  // Re-read the history of the new item: old rows are re-keyed, not duplicated.
  const adopted = await db.account.update({
    where: { id: old.id },
    data: { pluggyAccountId: a.id, connectionId: connection.id, isActive: true, transactionsBackfilledAt: null },
  });
  await audit(db, {
    entity: 'account',
    entityId: old.id,
    action: 'update',
    actor: 'SYNC',
    diff: { reconnected: true, fromConnection: old.connectionId, toConnection: connection.id, pluggyAccountId: { from: old.pluggyAccountId, to: a.id } },
  });
  // The old connection is superseded once it has no accounts left.
  if (old.connectionId && (await db.account.count({ where: { connectionId: old.connectionId } })) === 0) {
    await db.connection.update({ where: { id: old.connectionId }, data: { isActive: false } });
    await audit(db, { entity: 'connection', entityId: old.connectionId, action: 'update', actor: 'SYNC', diff: { supersededBy: connection.id } });
  }
  return adopted;
}

async function importAccounts(connection: Connection, accounts: PluggyAccount[], institution: string | null): Promise<Counters> {
  const counters: Counters = { accountsCreated: 0, accountsUpdated: 0, accountsReconnected: 0, accountsMissing: 0, snapshots: 0 };
  const day = today();

  await prisma.$transaction(async (db) => {
    for (const a of accounts) {
      const fields = providerFields(a, connection.id);
      let existing = await db.account.findUnique({ where: { pluggyAccountId: a.id } });
      if (!existing) {
        existing = await adoptReconnectedAccount(db, connection, a, fields.numberMasked, institution);
        if (existing) counters.accountsReconnected += 1;
      }
      let account: Account;
      if (existing) {
        // Names still equal to the raw provider name were never edited by the owner: tidy them.
        const rename = existing.name === providerName(a) ? { name: displayNameOf(a, institution) } : {};
        // Accounts created before the bank was recognized got Meu Pluggy's own color (or none).
        const recolor =
          connection.institutionColor && (!existing.color || existing.color.toLowerCase() === MEUPLUGGY_COLOR)
            ? { color: connection.institutionColor.slice(0, 7) }
            : {};
        account = await db.account.update({ where: { id: existing.id }, data: { ...fields, ...rename, ...recolor, isActive: true } });
        counters.accountsUpdated += 1;
      } else {
        const closing = a.creditData?.balanceCloseDate ? parts(parseYmd(a.creditData.balanceCloseDate.slice(0, 10))).day : null;
        const due = a.creditData?.balanceDueDate ? parts(parseYmd(a.creditData.balanceDueDate.slice(0, 10))).day : null;
        account = await db.account.create({
          data: {
            ...fields,
            pluggyAccountId: a.id,
            name: displayNameOf(a, institution),
            type: accountTypeOf(a),
            source: 'PLUGGY',
            color: connection.institutionColor?.slice(0, 7) ?? null,
            closingDay: accountTypeOf(a) === 'CREDIT' ? closing : null,
            dueDay: accountTypeOf(a) === 'CREDIT' ? due : null,
          },
        });
        counters.accountsCreated += 1;
        await audit(db, { entity: 'account', entityId: account.id, action: 'create', actor: 'SYNC', diff: { pluggyAccountId: a.id, name: account.name } });
      }
      await db.balanceSnapshot.upsert({
        where: { accountId_date: { accountId: account.id, date: day } },
        create: { accountId: account.id, date: day, balance: dec(a.balance), availableCreditLimit: money(a.creditData?.availableCreditLimit) },
        update: { balance: dec(a.balance), availableCreditLimit: money(a.creditData?.availableCreditLimit) },
      });
      counters.snapshots += 1;
    }
    await markSharedLimits(db, connection.id);
    counters.accountsMissing = await db.account.count({
      where: { connectionId: connection.id, pluggyAccountId: { notIn: accounts.map((a) => a.id) } },
    });
  });
  return counters;
}

/**
 * Cards of one connection reporting identical limit, available limit and balance share a credit
 * line: the first (stable order) keeps the numbers, the others point to it. Once grouped, a card
 * stays grouped while the limits keep matching (a fully paid line would otherwise look separate).
 */
async function markSharedLimits(db: Prisma.TransactionClient, connectionId: string): Promise<void> {
  // Primary = the card with the most bill data (due date, minimum payment); then a stable order.
  const score = (a: Account) => (a.balanceDueDate ? 2 : 0) + (a.minimumPayment ? 1 : 0);
  const cards = (
    await db.account.findMany({
      where: { connectionId, type: 'CREDIT', source: 'PLUGGY', isActive: true, creditLimit: { not: null } },
      orderBy: { pluggyAccountId: 'asc' },
    })
  ).sort((a, b) => score(b) - score(a));
  // The bank does not refresh every card of a line at the same moment (e.g. R$ 6.070 on
  // one card, R$ 6.000 on the other, same R$ 10.000 limit), so "same line" tolerates a small gap.
  const close = (a: Account['availableCreditLimit'], b: Account['availableCreditLimit'], limit: NonNullable<Account['creditLimit']>) => {
    if (!a || !b) return a === b;
    const tolerance = Math.max(50, limit.toNumber() * 0.01);
    return a.sub(b).abs().toNumber() <= tolerance;
  };
  const sameLine = (x: Account, y: Account) =>
    x.creditLimit!.equals(y.creditLimit!) && close(x.availableCreditLimit, y.availableCreditLimit, x.creditLimit!) && close(x.providerBalance, y.providerBalance, x.creditLimit!);
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    const primary = cards
      .slice(0, i)
      .find(
        (p) =>
          !p.sharedLimitAccountId &&
          // Already grouped: stays while the limit is the same (a paid-off line looks separate).
          ((card.sharedLimitAccountId === p.id && p.creditLimit!.equals(card.creditLimit!)) ||
            (sameLine(p, card) && !(p.providerBalance?.isZero() ?? true))),
      );
    const target = primary?.id ?? null;
    if (target !== card.sharedLimitAccountId) {
      await db.account.update({ where: { id: card.id }, data: { sharedLimitAccountId: target } });
      card.sharedLimitAccountId = target;
    }
  }
}

// ---------------------------------------------------------------------------
// Transactions
// ---------------------------------------------------------------------------

const OWNER_DOCS_KEY = 'owner_document_hashes';
/** First import goes back this far (Open Finance usually keeps ~12 months). */
export const BACKFILL_DAYS = 400;
/** Later imports re-read this window: covers Pluggy's lookback, pending items and a bill cycle. */
export const ROLLING_DAYS = 45;

const OWNER_NAMES_KEY = 'owner_names';

/** Owner's documents (hashed) and names seen on the connected accounts. */
async function ownersOf(accounts: PluggyAccount[]): Promise<Owners> {
  const docHashes = await ownerDocumentHashes(accounts);
  const row = await prisma.appSetting.findUnique({ where: { key: OWNER_NAMES_KEY } });
  const names = new Set<string>(row ? (JSON.parse(row.value) as string[]) : []);
  const before = names.size;
  for (const a of accounts) {
    const key = ownerNameKey(a.owner);
    if (key) names.add(key);
  }
  if (names.size !== before) {
    const value = JSON.stringify([...names]);
    await prisma.appSetting.upsert({ where: { key: OWNER_NAMES_KEY }, create: { key: OWNER_NAMES_KEY, value }, update: { value } });
  }
  return { docHashes, names: [...names] };
}

/** Hashes of the owner's CPF/CNPJ seen on any connected account (never the documents themselves). */
async function ownerDocumentHashes(accounts: PluggyAccount[]): Promise<Set<string>> {
  const row = await prisma.appSetting.findUnique({ where: { key: OWNER_DOCS_KEY } });
  const known = new Set<string>(row ? (JSON.parse(row.value) as string[]) : []);
  const before = known.size;
  for (const a of accounts) {
    const h = documentHash(a.taxNumber);
    if (h) known.add(h);
  }
  if (known.size !== before) {
    const value = JSON.stringify([...known]);
    await prisma.appSetting.upsert({ where: { key: OWNER_DOCS_KEY }, create: { key: OWNER_DOCS_KEY, value }, update: { value } });
  }
  return known;
}

async function importTransactions(pluggy: PluggyClient, accounts: PluggyAccount[], dataAt: Date | null): Promise<TransactionCounters> {
  const total = emptyTransactionCounters();
  const owners = await ownersOf(accounts);
  for (const a of accounts) {
    const local = await prisma.account.findUnique({ where: { pluggyAccountId: a.id } });
    if (!local || !local.isActive) continue;
    const windowFrom = addDays(today(), -(local.transactionsBackfilledAt ? ROLLING_DAYS : BACKFILL_DAYS));
    const txs = await pluggy.listTransactions(a.id, { dateFrom: windowFrom.toISOString().slice(0, 10) });
    // The first import of an account is history: it does not go to "Novas transações".
    const counters = await importAccountTransactions(local, txs, windowFrom, owners, { history: !local.transactionsBackfilledAt, dataAt });
    for (const k of Object.keys(total) as (keyof TransactionCounters)[]) total[k] += counters[k];
    if (!local.transactionsBackfilledAt) {
      await prisma.account.update({ where: { id: local.id }, data: { transactionsBackfilledAt: new Date() } });
    }
  }
  return total;
}

/**
 * Bills of every connected card (cards sharing another card's line have none of their own).
 * `billRetries` counts failures worth trying again (network, 429, 5xx).
 */
async function importBills(pluggy: PluggyClient, accounts: PluggyAccount[]): Promise<BillCounters & { billErrors: number; billRetries: number }> {
  const total = { ...emptyBillCounters(), billErrors: 0, billRetries: 0 };
  for (const a of accounts) {
    if (a.type !== 'CREDIT') continue;
    const card = await prisma.account.findUnique({ where: { pluggyAccountId: a.id } });
    if (!card || !card.isActive) continue;
    if (card.sharedLimitAccountId) {
      // Its bill is the other card's; drop empty bills left on it.
      await prisma.cardBill.deleteMany({ where: { accountId: card.id, origin: 'INFERRED', transactions: { none: {} }, payments: { none: {} } } });
      continue;
    }
    let bills: Awaited<ReturnType<PluggyClient['listBills']>> = [];
    try {
      bills = await pluggy.listBills(a.id);
    } catch (error) {
      // Some institutions do not offer bills; purchases still get inferred bills below. After any
      // failure, the bills already stored keep their purchases.
      if (!(error instanceof PluggyError) || error.status !== 404) total.billErrors += 1;
      if (!(error instanceof PluggyError) || error.retryable) total.billRetries += 1;
    }
    const counters = await syncCardBills(card, bills);
    for (const k of Object.keys(counters) as (keyof BillCounters)[]) total[k] += counters[k];
  }
  return total;
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

const running = new Set<string>();

export interface SyncResult {
  connectionId: string;
  outcome: 'SUCCESS' | 'NO_CHANGES' | 'PARTIAL' | 'FAILED' | 'SKIPPED';
  runId: string | null;
}

/** Is some other active connection still waiting for its first attempt (e.g. right after a clean start)? */
async function othersNeverTried(connectionId: string): Promise<boolean> {
  const waiting = await prisma.connection.count({
    where: { isActive: true, id: { not: connectionId }, lastIngestAt: null, health: 'UNKNOWN' },
  });
  return waiting > 0;
}

export async function syncConnection(connectionId: string, trigger: SyncTrigger, opts: { force?: boolean } = {}): Promise<SyncResult> {
  const pluggy = pluggyClient();
  if (!pluggy) throw new PluggyNotConfiguredError();
  // One sync per connection at a time (single process: an in-memory guard is enough).
  if (running.has(connectionId)) return { connectionId, outcome: 'SKIPPED', runId: null };
  running.add(connectionId);

  let connection: Connection;
  let run: { id: string };
  try {
    connection = await prisma.connection.findUniqueOrThrow({ where: { id: connectionId } });
    run = await prisma.syncRun.create({ data: { connectionId, trigger } });
  } catch (error) {
    running.delete(connectionId);
    throw error;
  }
  const finish = async (outcome: SyncResult['outcome'], extra: Prisma.SyncRunUpdateInput = {}) => {
    await prisma.syncRun.update({ where: { id: run.id }, data: { outcome, finishedAt: new Date(), ...extra } });
    return { connectionId, outcome, runId: run.id };
  };

  try {
    const item = await pluggy.getItem(connection.pluggyItemId);
    const updated = await prisma.connection.update({ where: { id: connectionId }, data: connectionFields(item) });
    const base = { itemStatus: item.status, executionStatus: item.executionStatus ?? null };

    if (item.status === 'UPDATING') return await finish('NO_CHANGES', { ...base, errorMessage: 'Pluggy está atualizando; os dados entram na próxima verificação.' });

    const providerUpdated = updated.providerUpdatedAt?.getTime() ?? 0;
    // Compares versions, not clocks: if Pluggy updates while the import runs, the new version is
    // later than the one read here and comes in the next check.
    const hasNewData = !connection.lastIngestAt || !connection.ingestedVersionAt || providerUpdated > connection.ingestedVersionAt.getTime();
    if (!opts.force && !hasNewData) return await finish('NO_CHANGES', base);

    const accounts = await pluggy.listAccounts(connection.pluggyItemId);
    const institution = institutionOf(item, accounts);
    const named = await prisma.connection.update({
      where: { id: connectionId },
      data: {
        institutionName: institution.name ?? updated.institutionName,
        institutionColor: institution.color ?? updated.institutionColor,
        // Meu Pluggy connections are Open Finance consents of the original items.
        ...(item.connector?.id === MEUPLUGGY_CONNECTOR_ID ? { isOpenFinance: true } : {}),
      },
    });
    const accountCounters = await importAccounts(named, accounts, named.institutionName);
    const imported = {
      ...accountCounters,
      ...(await importTransactions(pluggy, accounts, updated.providerUpdatedAt)),
      ...(await importBills(pluggy, accounts)),
      ...(await importInvestments(pluggy, named)),
    };
    const counters = await serialized(async () => ({
      ...imported,
      // First: what the owner already said about these transactions (category, Família, notes).
      ...(await prisma.$transaction((db) => runPendingMatching(db), { timeout: SYNC_TX_TIMEOUT_MS })),
      // Across all accounts: a transfer may leave one bank and arrive in another.
      ...(await prisma.$transaction((db) => runMatching(db), { timeout: SYNC_TX_TIMEOUT_MS })),
      // Bank mapping + the owner's rules, over everything (rules may cover any account).
      rulesApplied: await prisma.$transaction((db) => applyRules(db), { timeout: SYNC_TX_TIMEOUT_MS }),
      recurringSeries: (await prisma.$transaction((db) => detectRecurring(db), { timeout: SYNC_TX_TIMEOUT_MS })).found,
      // While another bank still waits for its first import, totals are partial: no alerts from them.
      insightNotifications: (await othersNeverTried(connectionId))
        ? 0
        : await prisma.$transaction((db) => notifyInsights(db), { timeout: SYNC_TX_TIMEOUT_MS }),
    }));
    const ok = updated.health === 'OK' || updated.health === 'PARTIAL';
    await prisma.connection.update({
      where: { id: connectionId },
      data: {
        lastIngestAt: new Date(),
        // Bills that failed are tried again in the next check, even without new data.
        ingestedVersionAt: imported.billRetries > 0 ? null : new Date(providerUpdated),
        ...(ok ? { lastSuccessAt: new Date() } : {}),
      },
    });
    return await finish(updated.health === 'PARTIAL' || imported.billRetries > 0 ? 'PARTIAL' : 'SUCCESS', { ...base, counters: counters as unknown as Prisma.InputJsonValue });
  } catch (error) {
    const e = error instanceof PluggyError ? error : null;
    const notFound = e?.status === 404;
    await prisma.connection.update({
      where: { id: connectionId },
      data: {
        health: notFound ? 'NEEDS_ACTION' : 'ERROR',
        errorCode: notFound ? 'ITEM_NOT_FOUND' : e?.code ?? 'INTERNAL',
        errorMessage: notFound
          ? 'A Pluggy não encontrou esta conexão. Confira o ID do item no Meu Pluggy.'
          : e
            ? 'Falha ao falar com a Pluggy. Uma nova tentativa acontece na próxima verificação.'
            : 'Erro interno ao importar os dados.',
        lastCheckAt: new Date(),
      },
    });
    return await finish('FAILED', { errorCode: notFound ? 'ITEM_NOT_FOUND' : e?.code ?? 'INTERNAL', errorMessage: error instanceof Error ? error.message.slice(0, 500) : 'unknown' });
  } finally {
    running.delete(connectionId);
  }
}

/** Checks every active connection, one after another (keeps well under Pluggy's rate limits). */
let allInFlight: Promise<SyncResult[]> | null = null;

/** Checks every active connection; a call while one is running shares it instead of starting another. */
export function syncAll(trigger: SyncTrigger): Promise<SyncResult[]> {
  if (allInFlight) return allInFlight;
  allInFlight = syncAllNow(trigger).finally(() => {
    allInFlight = null;
  });
  return allInFlight;
}

async function syncAllNow(trigger: SyncTrigger): Promise<SyncResult[]> {
  if (!pluggyClient()) return [];
  const connections = await prisma.connection.findMany({ where: { isActive: true }, orderBy: { createdAt: 'asc' } });
  const results: SyncResult[] = [];
  for (const c of connections) results.push(await syncConnection(c.id, trigger));
  return results;
}

/** True while any connection is being synced (the header shows "atualizando…"). */
export const isSyncRunning = () => running.size > 0;

let lastLoginCheck = 0;
/**
 * The owner opened Recta: check every connection for new data (cheap when there is none), at most
 * once every 10 minutes, in the background.
 */
export function checkOnLogin(): boolean {
  if (!pluggyClient() || Date.now() - lastLoginCheck < 10 * 60_000) return false;
  lastLoginCheck = Date.now();
  void syncAll('LOGIN').catch(() => undefined);
  return true;
}

/**
 * Pluggy refreshes each item once a day at `nextAutoSyncAt`. A few minutes after that, the item is
 * checked so new transactions show up right away instead of at the next periodic check.
 */
export async function syncDueConnections(): Promise<SyncResult[]> {
  if (!pluggyClient()) return [];
  const now = Date.now();
  const due = await prisma.connection.findMany({
    where: { isActive: true, nextAutoSyncAt: { not: null, lte: new Date(now - 5 * 60_000) } },
  });
  const results: SyncResult[] = [];
  for (const c of due) {
    const target = c.nextAutoSyncAt!.getTime() + 5 * 60_000;
    // Checked after the refresh time: wait. If Pluggy is late (nextAutoSyncAt did not move), retry every 30 min.
    if (c.lastCheckAt && c.lastCheckAt.getTime() >= target && now - c.lastCheckAt.getTime() < 30 * 60_000) continue;
    results.push(await syncConnection(c.id, 'AFTER_PROVIDER_UPDATE'));
  }
  return results;
}
