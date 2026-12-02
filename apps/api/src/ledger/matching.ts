/**
 * Matching across accounts. Runs after every sync; idempotent.
 *
 * - Bill payment: money leaving a bank account (CARD_BILL_PAYMENT) ↔ the payment credited on the
 *   card (same amount, up to 4 days apart). Linked as one transfer, so lists show it once.
 * - Internal transfer: money leaving one own account ↔ the same amount arriving in another own
 *   account (up to 2 days apart).
 * - Refund ↔ the purchase it reverses (same card, same amount, same merchant, up to 180 days
 *   before). The refund takes the purchase's category so the category nets out correctly.
 *
 * Links made by the owner (MANUAL) are never touched. Automatic links whose legs were deleted or
 * re-classified by the owner are dropped.
 */
import type { Prisma, Transaction, TransactionNature } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';
import { audit } from './audit.js';
import { lockTransactionRow } from './lock.js';

type Db = Prisma.TransactionClient;

const DAY = 86_400_000;

export interface MatchCounters {
  billPaymentsLinked: number;
  transfersLinked: number;
  refundsLinked: number;
  linksDropped: number;
}

type Leg = Pick<Transaction, 'id' | 'accountId' | 'date' | 'amount' | 'nature'> & { accountType: string };

/** Pairs outgoing and incoming legs: same amount, closest date within `maxDays`, one-to-one. */
export function pairLegs(outs: Leg[], ins: Leg[], maxDays: number, accept: (o: Leg, i: Leg) => boolean): Array<[Leg, Leg]> {
  const candidates: Array<{ o: Leg; i: Leg; gap: number }> = [];
  for (const o of outs) {
    for (const i of ins) {
      if (o.accountId === i.accountId || !o.amount.abs().equals(i.amount.abs()) || !accept(o, i)) continue;
      const gap = Math.abs(i.date.getTime() - o.date.getTime());
      if (gap <= maxDays * DAY) candidates.push({ o, i, gap });
    }
  }
  candidates.sort((a, b) => a.gap - b.gap);
  const usedO = new Set<string>();
  const usedI = new Set<string>();
  const pairs: Array<[Leg, Leg]> = [];
  for (const c of candidates) {
    if (usedO.has(c.o.id) || usedI.has(c.i.id)) continue;
    usedO.add(c.o.id);
    usedI.add(c.i.id);
    pairs.push([c.o, c.i]);
  }
  return pairs;
}

const TRANSFER_NATURES: TransactionNature[] = ['INTERNAL_TRANSFER', 'CARD_BILL_PAYMENT'];

async function unlinkedLegs(db: Db, nature: TransactionNature): Promise<Leg[]> {
  const rows = await db.transaction.findMany({
    where: { nature, deletedAt: null, status: { not: 'SCHEDULED' }, transferOut: null, transferIn: null },
    select: { id: true, accountId: true, date: true, amount: true, nature: true, account: { select: { type: true } } },
  });
  return rows.map((r) => ({ id: r.id, accountId: r.accountId, date: r.date, amount: r.amount, nature: r.nature, accountType: r.account.type }));
}

/** Merchant part of a description, to compare a refund with its purchase. */
export function merchantKey(description: string | null): string {
  return (description ?? '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/^(ESTORNO|CANCELAMENTO DE COMPRA|REVERSAO DE COMPRA|DEVOLUCAO)[\s:-]*/, '')
    .replace(/PARC\s*\d+\/\d+/g, '')
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 10);
}

export async function runMatching(db: Db = prisma as unknown as Db): Promise<MatchCounters> {
  const counters: MatchCounters = { billPaymentsLinked: 0, transfersLinked: 0, refundsLinked: 0, linksDropped: 0 };

  // Drop automatic links that no longer hold.
  const autoLinks = await db.transferLink.findMany({
    where: { matchedBy: 'AUTO' },
    include: { outTransaction: { select: { deletedAt: true, nature: true } }, inTransaction: { select: { deletedAt: true, nature: true } } },
  });
  for (const l of autoLinks) {
    const broken =
      l.outTransaction.deletedAt ||
      l.inTransaction.deletedAt ||
      !TRANSFER_NATURES.includes(l.outTransaction.nature) ||
      !TRANSFER_NATURES.includes(l.inTransaction.nature);
    if (broken) {
      await db.transferLink.delete({ where: { id: l.id } });
      counters.linksDropped += 1;
    }
  }

  // Bill payments: bank out → card in.
  const payments = await unlinkedLegs(db, 'CARD_BILL_PAYMENT');
  const billPairs = pairLegs(
    payments.filter((l) => l.amount.isNegative() && l.accountType !== 'CREDIT'),
    payments.filter((l) => l.amount.isPositive() && l.accountType === 'CREDIT'),
    4,
    () => true,
  );
  for (const [o, i] of billPairs) {
    await db.transferLink.create({ data: { outTransactionId: o.id, inTransactionId: i.id, matchedBy: 'AUTO' } });
    counters.billPaymentsLinked += 1;
  }

  // Internal transfers: own account out → own account in.
  const internal = await unlinkedLegs(db, 'INTERNAL_TRANSFER');
  const transferPairs = pairLegs(
    internal.filter((l) => l.amount.isNegative()),
    internal.filter((l) => l.amount.isPositive()),
    2,
    () => true,
  );
  for (const [o, i] of transferPairs) {
    await db.transferLink.create({ data: { outTransactionId: o.id, inTransactionId: i.id, matchedBy: 'AUTO' } });
    counters.transfersLinked += 1;
  }

  // Refunds ↔ purchases.
  const refunds = await db.transaction.findMany({
    where: { nature: 'REFUND', deletedAt: null, refundOfId: null },
    select: { id: true, accountId: true, date: true, amount: true, description: true },
  });
  const taken = new Set(
    (await db.transaction.findMany({ where: { refundOfId: { not: null } }, select: { refundOfId: true } })).map((r) => r.refundOfId!),
  );
  for (const r of refunds) {
    const key = merchantKey(r.description);
    if (key.length < 4) continue;
    const purchases = await db.transaction.findMany({
      where: {
        accountId: r.accountId,
        nature: 'EXPENSE',
        deletedAt: null,
        amount: r.amount.neg(),
        date: { lte: r.date, gte: new Date(r.date.getTime() - 180 * DAY) },
      },
      select: { id: true, description: true, categoryId: true, date: true },
      orderBy: { date: 'desc' },
    });
    const match = purchases.find((p) => !taken.has(p.id) && merchantKey(p.description) === key);
    if (!match) continue;
    taken.add(match.id);
    // The owner may have edited the refund since the list was read.
    await lockTransactionRow(db, r.id);
    const fresh = await db.transaction.findUniqueOrThrow({ where: { id: r.id }, select: { userLockedFields: true } });
    const locked = Array.isArray(fresh.userLockedFields) ? (fresh.userLockedFields as string[]) : [];
    await db.transaction.update({
      where: { id: r.id },
      data: { refundOfId: match.id, ...(locked.includes('categoryId') ? {} : { categoryId: match.categoryId }) },
    });
    counters.refundsLinked += 1;
  }

  if (counters.billPaymentsLinked + counters.transfersLinked + counters.refundsLinked + counters.linksDropped > 0) {
    await audit(db, { entity: 'system', entityId: '00000000-0000-4000-8000-000000000003', action: 'update', actor: 'SYNC', diff: { matching: counters } });
  }
  return counters;
}

/** Owner links two legs by hand (e.g. a transfer the matcher could not see). */
export async function linkManually(db: Db, outId: string, inId: string): Promise<void> {
  for (const id of [outId, inId].sort()) await lockTransactionRow(db, id);
  const [o, i] = await Promise.all([db.transaction.findUniqueOrThrow({ where: { id: outId } }), db.transaction.findUniqueOrThrow({ where: { id: inId } })]);
  if (!o.amount.isNegative() || !i.amount.isPositive()) throw new Error('Expected an outgoing and an incoming leg');
  const account = await db.account.findUniqueOrThrow({ where: { id: i.accountId } });
  const nature: TransactionNature = account.type === 'CREDIT' ? 'CARD_BILL_PAYMENT' : 'INTERNAL_TRANSFER';
  for (const t of [o, i]) {
    const locked = new Set(Array.isArray(t.userLockedFields) ? (t.userLockedFields as string[]) : []);
    locked.add('nature');
    await db.transaction.update({ where: { id: t.id }, data: { nature, userLockedFields: [...locked], reviewDismissedAt: new Date() } });
  }
  await db.transferLink.deleteMany({ where: { OR: [{ outTransactionId: { in: [outId, inId] } }, { inTransactionId: { in: [outId, inId] } }] } });
  await db.transferLink.create({ data: { outTransactionId: outId, inTransactionId: inId, matchedBy: 'MANUAL' } });
  await audit(db, { entity: 'transfer', entityId: outId, action: 'create', diff: { out: outId, in: inId, matchedBy: 'MANUAL' } });
}
