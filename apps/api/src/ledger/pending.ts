/**
 * Pending entries (M13): what the owner says already happened and the bank has not shown yet.
 *
 * They never change a bank number. Everything here feeds a second set of numbers ("with
 * pending"): account balances, card bills, card limits and the month-end projection.
 *
 * A leg counts while it is OPEN. In bank accounts it also counts while linked to a transaction
 * the bank is still processing: only settled movements are known to be in the bank's balance.
 * On cards "processing" is the normal state of the whole open bill, so the link is enough.
 */
import type { Account, CardBill, PendingEntry, PendingLeg, Prisma } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';
import { billMonth, billWindowFor, billWindowForMonth } from './bills.js';
import type { AccountBalance } from './balances.js';
import { monthKey, monthRange, shiftMonthKey, today, utcDate } from './dates.js';
import { splitInstallments, ZERO, type Money } from './money.js';

type Db = Prisma.TransactionClient | typeof prisma;

/** Legs that are part of the "with pending" numbers. */
export const COUNTING: Prisma.PendingLegWhereInput = {
  OR: [
    { status: 'OPEN' },
    { status: 'MATCHED', account: { type: { not: 'CREDIT' } }, transaction: { status: 'PENDING', deletedAt: null } },
  ],
};

// ---------------------------------------------------------------------------
// Monthly deadline
// ---------------------------------------------------------------------------

/** Last day (included) to answer the notice; legs still open the day after are cleaned. */
export const DEADLINE_DAY = 5;

export function reviewWindow(reviewMonth: string): { noticeFrom: Date; deadline: Date } {
  const [year, month] = reviewMonth.split('-').map(Number);
  return { noticeFrom: monthRange(reviewMonth).end, deadline: utcDate(year, month + 1, DEADLINE_DAY) };
}

export const isNoticeOpen = (reviewMonth: string, now = today()) => {
  const w = reviewWindow(reviewMonth);
  return now.getTime() >= w.noticeFrom.getTime() && now.getTime() <= w.deadline.getTime();
};

export const isPastDeadline = (reviewMonth: string, now = today()) => now.getTime() > reviewWindow(reviewMonth).deadline.getTime();

/**
 * "Still waiting": moves to the notice of the next month. Only once the current notice has
 * opened, so repeated taps cannot push the deadline further and further away.
 */
export const keptReviewMonth = (reviewMonth: string, now = today()) =>
  now.getTime() >= reviewWindow(reviewMonth).noticeFrom.getTime() ? shiftMonthKey(reviewMonth, 1) : reviewMonth;

/** Review month of something reopened: its own, unless that deadline is already gone. */
export const reopenedReviewMonth = (reviewMonth: string, now = today()) => (isPastDeadline(reviewMonth, now) ? monthKey(now) : reviewMonth);

// ---------------------------------------------------------------------------
// Apple Pay taps the bank does not send (probably declined)
// ---------------------------------------------------------------------------

/** An Apple Pay entry the bank has not sent after this many days may have been declined. */
export const MAYBE_DECLINED_DAYS = 7;
/** ...and is cleaned after this many, if the bank sent new data since the tap (wallet.ts). */
export const NOT_ARRIVED_DAYS = 15;

export const isMaybeDeclined = (entry: { origin: string; date: Date }, now = today()) =>
  entry.origin === 'APPLE_PAY' && Math.round((now.getTime() - entry.date.getTime()) / 86_400_000) >= MAYBE_DECLINED_DAYS;

// ---------------------------------------------------------------------------
// Effects on the numbers
// ---------------------------------------------------------------------------

export interface BillEffect {
  /** Reference month of the bill ("YYYY-MM", month it closes). */
  month: string;
  dueDate: Date;
  /** Signed change of what is owed: purchases add, refunds and payments subtract. */
  owed: Money;
}

export interface PendingEffects {
  /** By account, as registered (also for a card that shares another card's limit). */
  byAccount: Map<string, { amount: Money; count: number }>;
  /** By card that owns the limit: signed change (a purchase is negative). */
  cardLimit: Map<string, Money>;
  /** By card that owns the bill → bill month. */
  bills: Map<string, Map<string, BillEffect>>;
}

type CardFields = Pick<Account, 'id' | 'closingDay' | 'dueDay'>;

/**
 * Bill a pending purchase falls in: the one of its date, unless the bank already closed that bill
 * without it (or its due date passed). Then it can only come in the open one.
 */
export function pendingBillMonth(card: CardFields, date: Date, bills: CardBill[], now = today()): string {
  const openMonth = billWindowFor(card, now).month;
  const stored = bills.find((b) => b.periodStart.getTime() <= date.getTime() && date.getTime() < b.closingDate.getTime());
  if (stored) {
    const gone = stored.closingDate.getTime() <= now.getTime() && (stored.providerTotal !== null || stored.dueDate.getTime() < now.getTime());
    return gone ? openMonth : billMonth(stored, card);
  }
  const window = billWindowFor(card, date);
  return window.closingDate.getTime() <= now.getTime() && window.dueDate.getTime() < now.getTime() ? openMonth : window.month;
}

function dueDateOf(card: CardFields, month: string, bills: CardBill[]): Date {
  return bills.find((b) => billMonth(b, card) === month)?.dueDate ?? billWindowForMonth(card, month).dueDate;
}

export async function pendingEffects(db: Db, now = today()): Promise<PendingEffects> {
  const legs: Array<PendingLeg & { entry: PendingEntry; account: Account }> = await db.pendingLeg.findMany({
    where: { AND: [COUNTING, { account: { isActive: true } }] },
    include: { entry: true, account: true },
  });
  const out: PendingEffects = { byAccount: new Map(), cardLimit: new Map(), bills: new Map() };
  if (!legs.length) return out;

  const ownerOf = (a: Account) => a.sharedLimitAccountId ?? a.id;
  const cardIds = [...new Set(legs.filter((l) => l.account.type === 'CREDIT').map((l) => ownerOf(l.account)))];
  const cards = new Map((await db.account.findMany({ where: { id: { in: cardIds } } })).map((c) => [c.id, c]));
  const stored = cardIds.length ? await db.cardBill.findMany({ where: { accountId: { in: cardIds } }, orderBy: { closingDate: 'asc' } }) : [];

  for (const leg of legs) {
    const acc = out.byAccount.get(leg.accountId) ?? { amount: ZERO, count: 0 };
    out.byAccount.set(leg.accountId, { amount: acc.amount.add(leg.amount), count: acc.count + 1 });
    if (leg.account.type !== 'CREDIT') continue;

    const card = cards.get(ownerOf(leg.account)) ?? leg.account;
    out.cardLimit.set(card.id, (out.cardLimit.get(card.id) ?? ZERO).add(leg.amount));
    const bills = stored.filter((b) => b.accountId === card.id);
    const add = (month: string, owed: Money) => {
      if (!out.bills.has(card.id)) out.bills.set(card.id, new Map());
      const months = out.bills.get(card.id)!;
      const current = months.get(month);
      months.set(month, { month, dueDate: dueDateOf(card, month, bills), owed: (current?.owed ?? ZERO).add(owed) });
    };
    if (leg.entry.kind === 'BILL_PAYMENT') {
      if (leg.entry.billMonth) add(leg.entry.billMonth, leg.amount.neg());
      continue;
    }
    const first = pendingBillMonth(card, leg.entry.date, bills, now);
    splitInstallments(leg.amount.abs(), leg.entry.installments).forEach((part, i) => add(shiftMonthKey(first, i), leg.amount.isNegative() ? part : part.neg()));
  }
  return out;
}

/** Account numbers with the pending entries applied. */
export function withPending(account: Pick<Account, 'id' | 'type'>, b: AccountBalance, effects: PendingEffects) {
  const own = effects.byAccount.get(account.id) ?? { amount: ZERO, count: 0 };
  if (account.type !== 'CREDIT') {
    return { pendingAmount: own.amount, pendingCount: own.count, expectedBalance: b.balance.add(own.amount), expectedAvailableLimit: null };
  }
  const change = effects.cardLimit.get(account.id) ?? ZERO;
  const debt = (b.debt ?? ZERO).sub(change);
  return {
    pendingAmount: own.amount,
    pendingCount: own.count,
    expectedBalance: debt.isNegative() ? ZERO : debt,
    expectedAvailableLimit: b.availableLimit ? b.availableLimit.add(change) : null,
  };
}

/** Occurrences of expected movements a pending entry stands for ("<ref>|<YYYY-MM-DD>"). */
export async function replacedOccurrences(db: Db): Promise<Set<string>> {
  const rows = await db.pendingEntry.findMany({
    // Kept after the bank confirms it: a forecast typed by the owner does not move on by itself.
    where: { replacesRef: { not: null }, replacesDate: { not: null }, legs: { some: { status: { in: ['OPEN', 'MATCHED', 'SETTLED'] } } } },
    select: { replacesRef: true, replacesDate: true },
  });
  return new Set(rows.map((r) => occurrenceKey(r.replacesRef!, r.replacesDate!)));
}

export const occurrenceKey = (ref: string, date: Date) => `${ref}|${date.toISOString().slice(0, 10)}`;
