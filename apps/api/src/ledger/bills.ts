import { randomUUID } from 'node:crypto';
import type { Account, CardBill, Prisma } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';
import { addDays, parts, today, utcDate } from './dates.js';
import { dec, ZERO, type Money } from './money.js';

type Db = Prisma.TransactionClient | typeof prisma;
type CardSettings = Pick<Account, 'id' | 'closingDay' | 'dueDay'>;

export interface BillWindow {
  periodStart: Date; // first day included
  closingDate: Date; // first day NOT included: a purchase on the closing day goes to the next bill
  dueDate: Date;
  month: string; // "YYYY-MM", the bill's reference month (month of the closing date)
}

/** Natures that are purchases/refunds on a card, i.e. what makes up a bill. */
export const BILL_CHARGE_NATURES = ['EXPENSE', 'REFUND', 'INCOME', 'ADJUSTMENT'] as const;

/**
 * The bill a card movement on `date` belongs to.
 * - With a closing day C: the bill closes on the first day C after `date`
 *   (C itself already belongs to the next bill). Day C is clamped to short months.
 * - Without a closing day: calendar month.
 */
export function billWindowFor(card: Pick<Account, 'closingDay' | 'dueDay'>, date: Date): BillWindow {
  const { year, month } = parts(date);
  if (card.closingDay) {
    const c = card.closingDay;
    const thisMonthClosing = utcDate(year, month, c);
    const closingDate = date.getTime() < thisMonthClosing.getTime() ? thisMonthClosing : utcDate(year, month + 1, c);
    const cp = parts(closingDate);
    const periodStart = utcDate(cp.year, cp.month - 1, c);
    const dueDate = card.dueDay
      ? card.dueDay > c
        ? utcDate(cp.year, cp.month, card.dueDay)
        : utcDate(cp.year, cp.month + 1, card.dueDay)
      : addDays(closingDate, 7);
    return { periodStart, closingDate, dueDate, month: `${cp.year}-${String(cp.month).padStart(2, '0')}` };
  }
  const periodStart = utcDate(year, month, 1);
  const closingDate = utcDate(year, month + 1, 1);
  const np = parts(closingDate);
  const dueDate = card.dueDay ? utcDate(np.year, np.month, card.dueDay) : addDays(closingDate, 7);
  return { periodStart, closingDate, dueDate, month: `${year}-${String(month).padStart(2, '0')}` };
}

/** The window of the bill whose reference month is `month` ("YYYY-MM"). */
export function billWindowForMonth(card: Pick<Account, 'closingDay' | 'dueDay'>, month: string): BillWindow {
  const [year, m] = month.split('-').map(Number);
  const anchor = card.closingDay ? addDays(utcDate(year, m, card.closingDay), -1) : utcDate(year, m, 1);
  return billWindowFor(card, anchor);
}

export function billMonth(bill: Pick<CardBill, 'closingDate' | 'periodStart'>, card: Pick<Account, 'closingDay'>): string {
  const reference = card.closingDay ? bill.closingDate : bill.periodStart;
  const p = parts(reference);
  return `${p.year}-${String(p.month).padStart(2, '0')}`;
}

/** Finds or creates the bill for a window. */
export async function ensureBill(db: Db, card: CardSettings, window: BillWindow): Promise<CardBill> {
  return db.cardBill.upsert({
    where: { accountId_closingDate: { accountId: card.id, closingDate: window.closingDate } },
    create: {
      accountId: card.id,
      periodStart: window.periodStart,
      closingDate: window.closingDate,
      dueDate: window.dueDate,
    },
    update: {},
  });
}

export async function ensureBillForDate(db: Db, card: CardSettings, date: Date): Promise<CardBill> {
  return ensureBill(db, card, billWindowFor(card, date));
}

/**
 * Which bill a payment made on `date` pays when the owner does not say: the latest bill
 * that has already closed (the one waiting for payment). Before the first closing, the
 * bill in progress.
 */
export async function billToPayOn(db: Db, card: CardSettings, date: Date): Promise<CardBill> {
  const current = billWindowFor(card, date);
  const lastClosed = billWindowFor(card, addDays(current.periodStart, -1));
  const hasCharges = await db.transaction.count({
    where: { accountId: card.id, deletedAt: null, date: { gte: lastClosed.periodStart, lt: lastClosed.closingDate } },
  });
  return ensureBill(db, card, hasCharges > 0 ? lastClosed : current);
}

export type BillStatus = 'OPEN' | 'CLOSED' | 'PARTIAL' | 'PAID' | 'OVERDUE';

export interface BillTotals {
  charges: Money; // purchases minus refunds in this bill (positive = owed)
  payments: Money; // payments linked to this bill
  previousBalance: Money; // unpaid amount carried from earlier bills and the opening debt
  total: Money; // what is still due on this bill (never negative)
  due: Money; // same, but negative when more was paid or credited than owed
  owed?: Money; // what the bill asked for before payments
  status: BillStatus;
}

/** Per bill: purchases (debits), credits (refunds etc.) and linked payments. */
async function billMovements(db: Db, cardId: string) {
  const base = {
    accountId: cardId,
    deletedAt: null,
    status: { not: 'SCHEDULED' as const },
    cardBillId: { not: null },
    nature: { in: [...BILL_CHARGE_NATURES] },
  };
  const debits = await db.transaction.groupBy({ by: ['cardBillId'], where: { ...base, amount: { lt: 0 } }, _sum: { amount: true } });
  const credits = await db.transaction.groupBy({ by: ['cardBillId'], where: { ...base, amount: { gt: 0 } }, _sum: { amount: true } });
  const payments = await db.billPayment.groupBy({
    by: ['billId'],
    where: { bill: { accountId: cardId }, transaction: { deletedAt: null } },
    _sum: { amount: true },
  });
  return {
    debits: new Map(debits.map((c) => [c.cardBillId!, dec(c._sum.amount).neg()])),
    credits: new Map(credits.map((c) => [c.cardBillId!, dec(c._sum.amount)])),
    payments: new Map(payments.map((p) => [p.billId, dec(p._sum.amount)])),
  };
}

/**
 * Totals of one bill, walking the card's bills in order:
 * - what a bill asks for: the bank's total when reported (already includes carried balance,
 *   interest and fees); otherwise the carried balance plus this cycle's purchases minus credits;
 * - a credit that arrives after a bill closed (e.g. a refund) settles what is left of that bill
 *   first, as the bank does; only the rest lowers the new bill.
 */
export async function billTotals(db: Db, card: Pick<Account, 'id' | 'openingBalance'>, bill: CardBill): Promise<BillTotals> {
  const bills = await db.cardBill.findMany({ where: { accountId: card.id }, orderBy: { closingDate: 'asc' } });
  const { debits, credits, payments } = await billMovements(db, card.id);

  const owed: Money[] = [];
  const paid: Money[] = [];
  const carriedIn: Money[] = [];
  const creditOnPrevious: Money[] = []; // per bill: credit that settled the previous bill instead of this one
  let carried = dec(card.openingBalance);
  let previousRemaining: Money | null = null;
  const nowMs = today().getTime();
  bills.forEach((b, i) => {
    const debit = debits.get(b.id) ?? ZERO;
    const credit = credits.get(b.id) ?? ZERO;
    let applied = ZERO;
    creditOnPrevious[i] = ZERO;
    if (i > 0 && previousRemaining && previousRemaining.gt(0)) {
      applied = previousRemaining.lt(credit) ? previousRemaining : credit;
      paid[i - 1] = paid[i - 1].add(applied);
      creditOnPrevious[i] = applied;
      carried = owed[i - 1].sub(paid[i - 1]);
    }
    // What is left of the previous bill only moves into this one after its due date passes
    // unpaid (until then it is still paid on its own bill, as the bank does).
    const previousStillDue = i > 0 && bills[i - 1].dueDate.getTime() >= nowMs;
    carriedIn[i] = carried.isNegative() || previousStillDue ? ZERO : carried;
    owed[i] = b.providerTotal ? dec(b.providerTotal) : carriedIn[i].add(debit).sub(credit.sub(applied));
    paid[i] = payments.get(b.id) ?? ZERO;
    // A payment larger than its bill settles older bills still open (oldest first), as when the
    // owner pays a leftover together with the next bill.
    let excess = paid[i].sub(owed[i]);
    for (let j = 0; j < i && excess.gt(0); j++) {
      const open = owed[j].sub(paid[j]);
      if (open.lte(0)) continue;
      const use = open.lt(excess) ? open : excess;
      paid[j] = paid[j].add(use);
      paid[i] = paid[i].sub(use);
      excess = excess.sub(use);
    }
    previousRemaining = owed[i].sub(paid[i]);
    carried = previousRemaining;
  });

  const t = bills.findIndex((b) => b.id === bill.id);
  const ownCharges = (debits.get(bill.id) ?? ZERO).sub(credits.get(bill.id) ?? ZERO);
  const ownOwed = t >= 0 ? owed[t] : ownCharges;
  const ownPayments = t >= 0 ? paid[t] : ZERO;
  // A credit that paid the previous bill never lowers this one, so it is not part of what the bank carried in.
  const usedOnPrevious = t >= 0 ? creditOnPrevious[t] : ZERO;
  const previousBalance = bill.providerTotal ? dec(bill.providerTotal).sub(ownCharges).sub(usedOnPrevious) : t >= 0 ? carriedIn[t] : ZERO;
  const due = ownOwed.sub(ownPayments);
  const total = due.isNegative() ? ZERO : due;

  const now = today().getTime();
  let status: BillStatus;
  if (now < bill.closingDate.getTime()) status = 'OPEN';
  else if (total.lte(0.005)) status = 'PAID'; // closed with nothing left (incl. bills of zero)
  else if (now > bill.dueDate.getTime()) status = ownPayments.gt(0) ? 'PARTIAL' : 'OVERDUE';
  else if (ownPayments.gt(0)) status = 'PARTIAL';
  else status = 'CLOSED';

  return {
    charges: ownCharges,
    payments: ownPayments,
    previousBalance: previousBalance.isNegative() ? ZERO : previousBalance,
    total,
    due,
    status,
    owed: ownOwed,
  };
}

/**
 * The bill whose reference month is `month`: an existing bill closing in that month, the bill of
 * that window, or (nothing stored yet) an unsaved bill for the window. Reading never creates rows:
 * an empty bill stored by a mere read would change how the card is treated elsewhere (e.g. a card
 * whose bank sends no bills at all).
 */
export async function billForMonth(db: Db, card: Pick<Account, 'id' | 'closingDay' | 'dueDay'>, month: string): Promise<CardBill> {
  const window = billWindowForMonth(card, month);
  if (card.closingDay) {
    const [y, m] = month.split('-').map(Number);
    const existing = await db.cardBill.findFirst({
      where: { accountId: card.id, closingDate: { gte: utcDate(y, m, 1), lt: utcDate(y, m + 1, 1) } },
      orderBy: { closingDate: 'desc' },
    });
    if (existing) return existing;
  }
  const stored = await db.cardBill.findUnique({ where: { accountId_closingDate: { accountId: card.id, closingDate: window.closingDate } } });
  return stored ?? unsavedBill(card, window);
}

/** A bill that exists only for this read (same shape as a stored one, never persisted). */
function unsavedBill(card: Pick<Account, 'id'>, window: BillWindow): CardBill {
  return {
    id: randomUUID(),
    accountId: card.id,
    pluggyBillId: null,
    periodStart: window.periodStart,
    closingDate: window.closingDate,
    dueDate: window.dueDate,
    origin: 'INFERRED',
    providerTotal: null,
    minimumPayment: null,
    allowsInstallments: null,
    financeCharges: null,
    providerPayments: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as unknown as CardBill;
}
