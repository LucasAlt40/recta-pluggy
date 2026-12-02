/**
 * Transaction import for one connected account.
 *
 * - Upsert by Pluggy id (`externalId`); unchanged rows are detected by a content hash.
 * - PENDING → POSTED keeps the same id and is a plain update. When the bank recreates a pending
 *   movement under a new id (same amount, ±5 days, the old id not returned anymore), the same row
 *   takes the new id, so the owner's edits and links stay. When it is not clear which pending row
 *   it was, the stale one is only retired, so nothing counts twice.
 * - A row missing from the provider window is only flagged (`missingSince`) the first time and
 *   soft-deleted when it is still missing in a LATER Pluggy update (reading the same update again
 *   proves nothing): Pluggy documents that deleted transactions can reappear. Rows that come back
 *   are restored.
 * - Fields the owner edited (userLockedFields) are never overwritten.
 */
import { SYNC_TX_TIMEOUT_MS } from './limits.js';
import { Prisma, type Account, type Transaction } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';
import { audit } from '../ledger/audit.js';
import { lockTransactionRow } from '../ledger/lock.js';
import { dec } from '../ledger/money.js';
import type { PluggyTransaction } from '../pluggy/types.js';
import { calendarDateOf, categoryKeyOf, contentHashOf, counterpartyOf, natureOf, signedAmount } from './classify.js';

export interface TransactionCounters {
  transactionsCreated: number;
  transactionsUpdated: number;
  transactionsUnchanged: number;
  transactionsMissing: number;
  transactionsDeleted: number;
  transactionsRestored: number;
  pendingReplaced: number;
  transactionsRekeyed: number;
  transactionsReclassified: number;
}

export const emptyTransactionCounters = (): TransactionCounters => ({
  transactionsCreated: 0,
  transactionsUpdated: 0,
  transactionsUnchanged: 0,
  transactionsMissing: 0,
  transactionsDeleted: 0,
  transactionsRestored: 0,
  pendingReplaced: 0,
  transactionsRekeyed: 0,
  transactionsReclassified: 0,
});

/** Fields owned by the provider (refreshed on every change). */
export interface Owners {
  docHashes: Set<string>;
  names: string[];
}

const providerText = (tx: PluggyTransaction) => (tx.descriptionRaw ?? tx.description ?? '').slice(0, 255) || null;

function providerFields(account: Account, tx: PluggyTransaction, owners: Owners, categories: Map<string, string>) {
  const counterparty = counterpartyOf(tx);
  const nature = natureOf({ accountType: account.type, tx, counterpartyDocHash: counterparty.docHash, ownerDocHashes: owners.docHashes, ownerNames: owners.names });
  const categoryKey = categoryKeyOf(nature, tx.category, tx.description ?? tx.descriptionRaw);
  const cc = tx.creditCardMetadata;
  return {
    date: calendarDateOf(tx.date),
    amount: dec(signedAmount(tx)),
    status: tx.status === 'PENDING' ? ('PENDING' as const) : ('POSTED' as const),
    nature,
    categoryId: categoryKey ? categories.get(categoryKey) ?? null : null,
    description: (tx.description || tx.descriptionRaw || '').slice(0, 255) || null,
    providerDescription: providerText(tx),
    providerCategory: tx.category?.slice(0, 80) ?? null,
    providerCategoryId: tx.categoryId?.slice(0, 20) ?? null,
    operationType: tx.operationType?.slice(0, 60) ?? null,
    paymentMethod: tx.paymentData?.paymentMethod?.slice(0, 20) ?? null,
    merchantName: (tx.merchant?.businessName ?? tx.merchant?.name)?.slice(0, 120) ?? null,
    mcc: cc?.payeeMCC !== undefined && cc?.payeeMCC !== null ? String(cc.payeeMCC).slice(0, 8) : null,
    counterpartyName: counterparty.name,
    counterpartyDocHash: counterparty.docHash,
    cardLast4: cc?.cardNumber ? cc.cardNumber.replace(/\D/g, '').slice(-4) || null : null,
    purchaseDate: cc?.purchaseDate ? calendarDateOf(cc.purchaseDate) : null,
    providerBillId: cc?.billId?.slice(0, 64) ?? null,
    installmentNumber: cc?.installmentNumber ?? null,
    totalInstallments: cc?.totalInstallments ?? null,
    providerData: JSON.parse(JSON.stringify(tx)) as Prisma.InputJsonValue,
    contentHash: contentHashOf(tx),
  };
}

const LOCKABLE = ['description', 'categoryId', 'nature', 'notes'] as const;

/** Drops owner-edited fields from an update. */
function withoutLocked<T extends Record<string, unknown>>(data: T, locked: unknown): T {
  const fields = Array.isArray(locked) ? (locked as string[]) : [];
  const out = { ...data };
  for (const f of LOCKABLE) if (fields.includes(f)) delete out[f];
  return out;
}

/** Locks the row and reads which fields the owner edited, including edits made during this import. */
async function currentLocks(db: Prisma.TransactionClient, id: string): Promise<unknown> {
  await lockTransactionRow(db, id);
  return (await db.transaction.findUniqueOrThrow({ where: { id }, select: { userLockedFields: true } })).userLockedFields;
}

const DAY = 86_400_000;
/** Days between a pending movement and the one the bank recreates in its place. */
const RECREATED_DAYS = 5;

/** What tells movements apart when the provider id changed. */
interface MovementKey {
  id: string;
  date: Date;
  amount: Prisma.Decimal;
  text: string | null;
}

/**
 * Pairs new settled movements with the pending rows they replace, one to one: same text first,
 * then the closest date. `sure` = same text, or the only possible pair on both sides. Only then
 * may the new movement inherit what the owner wrote on the old one.
 */
export function pairRecreated(fresh: MovementKey[], stale: MovementKey[]): Map<string, { staleId: string; sure: boolean }> {
  const gap = (a: MovementKey, b: MovementKey) => Math.abs(a.date.getTime() - b.date.getTime());
  const candidates = fresh
    .flatMap((f) => stale.filter((s) => s.amount.equals(f.amount) && gap(f, s) <= RECREATED_DAYS * DAY).map((s) => ({ f, s })))
    .map((c) => ({ ...c, sameText: !!c.f.text && c.f.text === c.s.text }))
    .sort((a, b) => Number(b.sameText) - Number(a.sameText) || gap(a.f, a.s) - gap(b.f, b.s));
  const options = new Map<string, number>();
  for (const c of candidates) {
    options.set(`f${c.f.id}`, (options.get(`f${c.f.id}`) ?? 0) + 1);
    options.set(`s${c.s.id}`, (options.get(`s${c.s.id}`) ?? 0) + 1);
  }
  const pairs = new Map<string, { staleId: string; sure: boolean }>();
  const used = new Set<string>();
  for (const c of candidates) {
    if (pairs.has(c.f.id) || used.has(c.s.id)) continue;
    const onlyOption = options.get(`f${c.f.id}`) === 1 && options.get(`s${c.s.id}`) === 1;
    pairs.set(c.f.id, { staleId: c.s.id, sure: c.sameText || onlyOption });
    used.add(c.s.id);
  }
  return pairs;
}

export async function importAccountTransactions(
  account: Account,
  txs: PluggyTransaction[],
  windowFrom: Date,
  owners: Owners,
  /** `dataAt`: when Pluggy collected this data. */
  opts: { history?: boolean; dataAt?: Date | null } = {},
): Promise<TransactionCounters> {
  const counters = emptyTransactionCounters();
  const now = new Date();
  const categories = new Map(
    (await prisma.category.findMany({ where: { isSystem: true }, select: { id: true, key: true } })).map((c) => [c.key!, c.id]),
  );
  const ids = txs.map((t) => t.id);

  await prisma.$transaction(
    async (db) => {
      const existing = await db.transaction.findMany({
        where: { accountId: account.id, source: 'PLUGGY', OR: [{ externalId: { in: ids } }, { date: { gte: windowFrom } }] },
      });
      const byExternal = new Map(existing.filter((e) => e.externalId).map((e) => [e.externalId!, e]));
      const seen = new Set(ids);
      const unchanged: string[] = [];
      // Local rows whose provider id changed (reconnected item, or a movement recreated by the
      // bank): re-keyed to the new id instead of counted twice.
      const rekeyed = new Set<string>();
      const unreturned = existing.filter((e) => !e.deletedAt && e.externalId && !seen.has(e.externalId));
      const rekeyOf = new Map<string, (typeof existing)[number]>();
      const recreated: MovementKey[] = [];
      for (const tx of unreturned.length ? txs : []) {
        if (byExternal.has(tx.id)) continue;
        const key: MovementKey = { id: tx.id, date: calendarDateOf(tx.date), amount: dec(signedAmount(tx)).toDecimalPlaces(2), text: providerText(tx) };
        const same = unreturned.filter((e) => !rekeyed.has(e.id) && e.amount.equals(key.amount) && e.date.getTime() === key.date.getTime());
        const old = same.find((e) => e.providerDescription === key.text) ?? (same.length === 1 ? same[0] : undefined);
        if (old) {
          rekeyOf.set(tx.id, old);
          rekeyed.add(old.id);
        } else if (tx.status !== 'PENDING') {
          recreated.push(key);
        }
      }
      // Pending movements the bank recreated under another id and date.
      const stalePending = unreturned.filter((e) => e.status === 'PENDING' && !rekeyed.has(e.id));
      const retireFor = new Map<string, (typeof existing)[number]>();
      const pairs = pairRecreated(recreated, stalePending.map((e) => ({ id: e.id, date: e.date, amount: e.amount, text: e.providerDescription })));
      for (const [txId, { staleId, sure }] of pairs) {
        const old = stalePending.find((e) => e.id === staleId)!;
        counters.pendingReplaced += 1;
        if (sure) {
          rekeyOf.set(txId, old);
          rekeyed.add(old.id);
        } else {
          retireFor.set(txId, old);
        }
      }

      for (const tx of txs) {
        const fields = providerFields(account, tx, owners, categories);
        let current = byExternal.get(tx.id);
        if (!current) {
          const old = rekeyOf.get(tx.id);
          if (old) {
            await db.transaction.update({ where: { id: old.id }, data: { externalId: tx.id } });
            await audit(db, { entity: 'transaction', entityId: old.id, action: 'update', actor: 'SYNC', diff: { externalId: { from: old.externalId, to: tx.id } } });
            current = { ...old, externalId: tx.id, contentHash: null };
            counters.transactionsRekeyed += 1;
          }
        }

        if (!current) {
          // It replaces one of several look-alike pending rows: one leaves, so nothing counts twice.
          const stale = retireFor.get(tx.id);
          if (stale) {
            await db.transaction.update({ where: { id: stale.id }, data: { deletedAt: now, missingSince: stale.missingSince ?? now } });
            stale.deletedAt = now;
          }
          await db.transaction.create({
            data: {
              ...fields,
              accountId: account.id,
              source: 'PLUGGY',
              externalId: tx.id,
              firstSeenAt: now,
              lastSeenAt: now,
              // New to the owner ("Novas transações"), unless it is the account's history or old.
              // Installments after the 1st and future-dated rows are parts of a purchase already shown.
              acknowledgedAt:
                opts.history ||
                fields.date.getTime() < now.getTime() - 15 * DAY ||
                fields.date.getTime() > now.getTime() + DAY ||
                (fields.installmentNumber ?? 1) > 1
                  ? now
                  : null,
            },
          });
          counters.transactionsCreated += 1;
          continue;
        }

        const wasGone = !!current.deletedAt || !!current.missingSince;
        if (current.contentHash === fields.contentHash && !wasGone) {
          unchanged.push(current.id);
          counters.transactionsUnchanged += 1;
          continue;
        }
        const data = withoutLocked(fields, await currentLocks(db, current.id));
        await db.transaction.update({
          where: { id: current.id },
          data: { ...data, lastSeenAt: now, missingSince: null, deletedAt: null },
        });
        if (current.deletedAt) {
          counters.transactionsRestored += 1;
          await audit(db, { entity: 'transaction', entityId: current.id, action: 'update', actor: 'SYNC', diff: { restored: true } });
        } else {
          counters.transactionsUpdated += 1;
        }
      }

      if (unchanged.length) await db.transaction.updateMany({ where: { id: { in: unchanged } }, data: { lastSeenAt: now } });

      // Rows inside the window the provider did not return this time.
      const gone = existing.filter(
        (e) => e.externalId && !seen.has(e.externalId) && !rekeyed.has(e.id) && !e.deletedAt && e.date.getTime() >= windowFrom.getTime(),
      );
      // An empty answer for a window that had movements is an incomplete collection (bank or
      // Pluggy hiccup), not "everything was deleted": nothing is flagged this time.
      for (const e of txs.length === 0 ? [] : gone) {
        if (!e.missingSince) {
          await db.transaction.update({ where: { id: e.id }, data: { missingSince: now } });
          counters.transactionsMissing += 1;
        } else if (!opts.dataAt || opts.dataAt.getTime() > e.missingSince.getTime()) {
          await db.transaction.update({ where: { id: e.id }, data: { deletedAt: now } });
          counters.transactionsDeleted += 1;
          await audit(db, { entity: 'transaction', entityId: e.id, action: 'delete', actor: 'SYNC', diff: { reason: 'missing from provider twice', externalId: e.externalId } });
        }
      }

      // Older rows (outside the window) still follow the current rules: re-classify them from
      // the provider payload already stored, without asking Pluggy again.
      const older = await db.transaction.findMany({
        where: { accountId: account.id, source: 'PLUGGY', date: { lt: windowFrom }, providerData: { not: Prisma.AnyNull } },
      });
      for (const row of older) {
        const raw = row.providerData as unknown as PluggyTransaction;
        if (!raw?.id || row.contentHash === contentHashOf(raw)) continue;
        const data = withoutLocked(providerFields(account, raw, owners, categories), await currentLocks(db, row.id));
        await db.transaction.update({ where: { id: row.id }, data });
        counters.transactionsReclassified += 1;
      }

      if (counters.transactionsCreated > 0) {
        await audit(db, { entity: 'account', entityId: account.id, action: 'update', actor: 'SYNC', diff: { imported: counters.transactionsCreated } });
      }
    },
    { timeout: SYNC_TX_TIMEOUT_MS, maxWait: 10_000 },
  );
  return counters;
}

export type { Transaction };
