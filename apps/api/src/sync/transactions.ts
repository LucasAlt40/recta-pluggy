/**
 * Transaction import for one connected account.
 *
 * - Upsert by Pluggy id (`externalId`); unchanged rows are detected by a content hash.
 * - PENDING → POSTED keeps the same id and is a plain update. When the bank recreates a pending
 *   movement under a new id, the stale pending row (same amount, ±5 days, not returned anymore)
 *   is retired right away so nothing counts twice.
 * - A row missing from the provider window is only flagged (`missingSince`) the first time and
 *   soft-deleted the second time: Pluggy documents that deleted transactions can reappear.
 *   Rows that come back are restored.
 * - Fields the owner edited (userLockedFields) are never overwritten.
 */
import { SYNC_TX_TIMEOUT_MS } from './limits.js';
import { Prisma, type Account, type Transaction } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';
import { audit } from '../ledger/audit.js';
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
    providerDescription: (tx.descriptionRaw ?? tx.description ?? '').slice(0, 255) || null,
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

const DAY = 86_400_000;

export async function importAccountTransactions(
  account: Account,
  txs: PluggyTransaction[],
  windowFrom: Date,
  owners: Owners,
  opts: { history?: boolean } = {},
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
      const rekeyCandidate = (fields: ReturnType<typeof providerFields>) => {
        const same = existing.filter(
          (e) =>
            !e.deletedAt &&
            e.externalId &&
            !seen.has(e.externalId) &&
            !rekeyed.has(e.id) &&
            e.amount.equals(fields.amount) &&
            e.date.getTime() === fields.date.getTime(),
        );
        return same.find((e) => e.providerDescription === fields.providerDescription) ?? (same.length === 1 ? same[0] : undefined);
      };

      for (const tx of txs) {
        const fields = providerFields(account, tx, owners, categories);
        let current = byExternal.get(tx.id);
        if (!current) {
          const old = rekeyCandidate(fields);
          if (old) {
            rekeyed.add(old.id);
            await db.transaction.update({ where: { id: old.id }, data: { externalId: tx.id } });
            await audit(db, { entity: 'transaction', entityId: old.id, action: 'update', actor: 'SYNC', diff: { externalId: { from: old.externalId, to: tx.id } } });
            current = { ...old, externalId: tx.id, contentHash: null };
            counters.transactionsRekeyed += 1;
          }
        }

        if (!current) {
          // A pending movement recreated by the bank under a new id: retire the stale one.
          if (fields.status === 'POSTED') {
            const stale = existing.find(
              (e) =>
                e.status === 'PENDING' &&
                !e.deletedAt &&
                e.externalId &&
                !seen.has(e.externalId) &&
                !rekeyed.has(e.id) &&
                e.amount.equals(fields.amount) &&
                Math.abs(e.date.getTime() - fields.date.getTime()) <= 5 * DAY,
            );
            if (stale) {
              await db.transaction.update({ where: { id: stale.id }, data: { deletedAt: now, missingSince: stale.missingSince ?? now } });
              stale.deletedAt = now;
              counters.pendingReplaced += 1;
            }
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
        const data = withoutLocked(fields, current.userLockedFields);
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
        } else {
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
        const data = withoutLocked(providerFields(account, raw, owners, categories), row.userLockedFields);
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
