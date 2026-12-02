/**
 * Cash projection: how much is left in the bank accounts at the end of this
 * month and the next, day by day.
 *
 * Start: today's balance of the bank accounts (as the banks report it) plus what is pending
 * (M13). Expected movements a pending entry stands for are left out. Then, in date order:
 * - card bills to pay, pending purchases and payments included (the open bill as it is now — it may still grow until it closes);
 * - later bills of each card estimated as installments already booked + the card's subscriptions;
 * - financing installments;
 * - recurring series paid from the bank accounts (salary, bills, debit subscriptions), unless the
 *   owner ignored them; one that is a few days late is still expected today;
 * - the owner's manual forecasts (recurring rules).
 * Day-to-day spending that is not recurring is not projected.
 */
import type { Account, PendingKind, Prisma } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';
import { nextOccurrence } from '../modules/recurring-transactions/recurring-transactions.routes.js';
import { addDays, addMonths, daysInMonth, monthKey, parts, today, toYmd, utcDate } from './dates.js';
import { financingStatus } from './financing.js';
import { dec, num, type Money } from './money.js';
import { occurrenceKey, pendingEffects, replacedOccurrences } from './pending.js';
import { billsWithPending, historicalAverage, installmentCommitments, netWorth } from './position.js';
import { whoWhere, type Who } from './reports.js';

type Db = Prisma.TransactionClient | typeof prisma;

export type ProjectionKind = 'CARD_BILL' | 'FINANCING' | 'RECURRING' | 'FORECAST' | 'VARIABLE';

/**
 * Average monthly day-to-day spending of the last 3 full months: bank accounts (debit, Pix) and
 * per card. Leaves out recurring series (not ignored), installments, loans/financing and forecasts,
 * which the projection already has. Refunds lower it.
 */
export async function variableSpending(db: Db, now: Date, who: Who = 'all'): Promise<{ bank: number; cards: Map<string, number> }> {
  const start = utcDate(parts(now).year, parts(now).month, 1);
  const from = addMonths(start, -3);
  const to = addDays(start, -1);
  const ignored = new Set((await db.recurringSeries.findMany({ where: { status: 'IGNORED' }, select: { id: true } })).map((x) => x.id));
  const loans = await db.category.findFirst({ where: { key: 'LOANS' }, select: { id: true } });
  const rows = await db.transaction.findMany({
    where: { deletedAt: null, status: { not: 'SCHEDULED' }, nature: { in: ['EXPENSE', 'REFUND'] }, date: { gte: from, lte: to }, installmentPlanId: null, recurringRuleId: null, ...whoWhere(who) },
    select: { amount: true, accountId: true, categoryId: true, recurringSeriesId: true, account: { select: { type: true } } },
  });
  let bank = dec(0);
  const cards = new Map<string, ReturnType<typeof dec>>();
  for (const r of rows) {
    if (r.recurringSeriesId && !ignored.has(r.recurringSeriesId)) continue;
    if (loans && r.categoryId === loans.id) continue;
    if (r.account.type === 'CREDIT') cards.set(r.accountId, (cards.get(r.accountId) ?? dec(0)).sub(r.amount));
    else bank = bank.sub(r.amount);
  }
  const monthly = (v: ReturnType<typeof dec>) => Math.max(0, num(v.div(3)));
  return { bank: monthly(bank), cards: new Map([...cards].map(([k, v]) => [k, monthly(v)])) };
}

export interface ProjectionEvent {
  date: string;
  label: string;
  amount: number; // signed: + money in, − money out
  kind: ProjectionKind;
  estimated: boolean;
  note?: string;
}

/** An expected movement that a pending entry can stand for. */
interface Occurrence {
  ref: string;
  /** Its own date; the event may be shown today when it is late. */
  due: Date;
  accountId: string | null;
  event: ProjectionEvent;
}

const LATE_GRACE_DAYS = 10;

const endOfMonth = (d: Date) => utcDate(parts(d).year, parts(d).month, daysInMonth(parts(d).year, parts(d).month));
const sameDayIn = (month: string, day: number) => {
  const [y, m] = month.split('-').map(Number);
  return utcDate(y, m, Math.min(day, daysInMonth(y, m)));
};

const horizonOf = (now: Date) => endOfMonth(addMonths(utcDate(parts(now).year, parts(now).month, 1), 1));

/** Steps 3–5: what is expected to leave or enter the bank accounts, with where each one comes from. */
async function expectedOccurrences(db: Db, now: Date, horizonEnd: Date): Promise<Occurrence[]> {
  const out: Occurrence[] = [];
  const add = (ref: string, due: Date, accountId: string | null, event: ProjectionEvent) => out.push({ ref, due, accountId, event });

  // 3. Financings.
  const financed = await db.manualAsset.findMany({ where: { installmentAmount: { not: null } } });
  for (const f of financed) {
    const st = await financingStatus(db, f, now);
    if (!st?.next) continue;
    let n = st.next.number;
    let due = new Date(`${st.next.dueDate}T00:00:00Z`);
    let first = true;
    while (n <= st.totalInstallments) {
      const date = due.getTime() < now.getTime() ? now : due;
      if (date.getTime() > horizonEnd.getTime()) break;
      add(`FINANCING:${f.id}`, due, null, {
        date: toYmd(date),
        label: `${f.name} (${n}/${st.totalInstallments})`,
        amount: -(first ? st.next.amountDue : st.installmentAmount),
        kind: 'FINANCING',
        estimated: false,
        note: first && st.next.state === 'OVERDUE' ? `atrasada: inclui ${st.next.lateCharges.toFixed(2).replace('.', ',')} de encargos` : undefined,
      });
      first = false;
      n += 1;
      due = addMonths(f.firstDueDate!, n - 1);
    }
  }

  // 4. Recurring series paid from the bank accounts.
  const cards = await db.account.findMany({ where: { type: 'CREDIT', isActive: true }, select: { id: true } });
  const bankSeries = await db.recurringSeries.findMany({
    where: { isActive: true, status: { not: 'IGNORED' }, OR: [{ accountId: null }, { accountId: { notIn: cards.map((c) => c.id) } }] },
  });
  for (const s of bankSeries) {
    if (!s.nextExpectedAt) continue;
    let next = s.nextExpectedAt;
    let due = next;
    // Late by a few days: still expected (today). Later than that: skip to the next cycle.
    if (next.getTime() < now.getTime()) {
      next = now.getTime() - next.getTime() <= LATE_GRACE_DAYS * 86_400_000 ? now : addMonths(next, s.cadenceDays >= 360 ? 12 : 1);
      if (next !== now) due = next;
    }
    const day = parts(s.nextExpectedAt).day;
    while (next.getTime() <= horizonEnd.getTime()) {
      if (next.getTime() >= now.getTime()) {
        add(`SERIES:${s.id}`, due, s.accountId, {
          date: toYmd(next),
          label: s.name,
          amount: s.direction === 'IN' ? num(s.expectedAmount) : -num(s.expectedAmount),
          kind: 'RECURRING',
          estimated: s.kind !== 'SUBSCRIPTION',
          note: s.status === 'SUGGESTED' ? 'recorrência encontrada pelo Recta' : undefined,
        });
      }
      if (s.cadenceDays >= 360) break;
      next = sameDayIn(monthKey(addMonths(utcDate(parts(next).year, parts(next).month, 1), 1)), day);
      due = next;
    }
  }

  // 5. Manual forecasts.
  const rules = await db.recurringRule.findMany({ where: { isActive: true }, include: { account: { select: { type: true } } } });
  for (const r of rules) {
    if (r.account.type === 'CREDIT') continue; // lands in a card bill
    let d = r.nextDate;
    let guard = 0;
    while (d.getTime() < now.getTime() && guard++ < 400) d = nextOccurrence(d, r.frequency);
    while (d.getTime() <= horizonEnd.getTime() && (!r.endDate || d.getTime() <= r.endDate.getTime()) && guard++ < 800) {
      add(`RULE:${r.id}`, d, r.accountId, { date: toYmd(d), label: r.description || 'Lançamento previsto', amount: num(r.amount), kind: 'FORECAST', estimated: false });
      d = nextOccurrence(d, r.frequency);
    }
  }
  return out;
}

const REPLACE_DAYS = 10;
const REPLACE_DIFF = 0.1;

/**
 * Expected movements that a new pending entry may be (e.g. the rent registered before the bank
 * shows it), closest first. Same direction and account, close amount and date, not taken yet.
 */
export async function replaceableFor(
  db: Db,
  entry: { account: Account; amount: Money; date: Date; kind: PendingKind },
  now = today(),
): Promise<Array<{ ref: string; date: string; label: string; amount: number }>> {
  if (entry.account.type === 'CREDIT' || (entry.kind !== 'EXPENSE' && entry.kind !== 'INCOME')) return [];
  const replaced = await replacedOccurrences(db);
  const gap = (o: Occurrence) => Math.abs(o.due.getTime() - entry.date.getTime());
  return (await expectedOccurrences(db, now, horizonOf(now)))
    .filter(
      (o) =>
        !replaced.has(occurrenceKey(o.ref, o.due)) &&
        (o.accountId === null || o.accountId === entry.account.id) &&
        o.event.amount < 0 === entry.amount.isNegative() &&
        dec(o.event.amount).sub(entry.amount).abs().lte(dec(o.event.amount).abs().mul(REPLACE_DIFF)) &&
        gap(o) <= REPLACE_DAYS * 86_400_000,
    )
    .sort((a, b) => gap(a) - gap(b))
    .map((o) => ({ ref: o.ref, date: toYmd(o.due), label: o.event.label, amount: o.event.amount }));
}

/**
 * `who` narrows it to the owner's spending (bills without the Família purchases) or to the
 * family's (only Família purchases, starting from zero: what the family's part costs).
 */
export async function projection(db: Db, now = today(), who: Who = 'all') {
  const monthEnd = endOfMonth(now);
  const horizonEnd = horizonOf(now);
  const inHorizon = (d: Date) => d.getTime() >= now.getTime() && d.getTime() <= horizonEnd.getTime();
  const events: ProjectionEvent[] = [];

  const worth = await netWorth(db);
  const isFamilyView = who === 'family';
  const startBalance = isFamilyView ? 0 : worth.groups.CASH;
  const effects = await pendingEffects(db, now);
  const cashIds = new Set(worth.items.filter((i) => i.kind === 'ACCOUNT' && i.group === 'CASH').map((i) => i.id));
  const pendingCash = [...effects.byAccount].reduce((acc, [id, p]) => (cashIds.has(id) ? acc.add(p.amount) : acc), dec(0));
  const expectedStartBalance = isFamilyView ? 0 : num(dec(startBalance).add(pendingCash));

  // Day-to-day spending (what is not a series, an installment, a loan or a forecast), from the
  // last 3 full months: debit/Pix leaves the accounts every week; card spending grows the bills.
  const variable = await variableSpending(db, now, who);
  const cardDaysLeft = (closing: string) => Math.max(0, Math.round((new Date(`${closing}T00:00:00Z`).getTime() - now.getTime()) / 86_400_000));

  // 1. Card bills.
  const bills = await billsWithPending(db, effects, who);
  const coveredMonths = new Map<string, Set<string>>(); // card → due months already listed
  for (const b of bills) {
    if (b.noBillData) continue; // total debt, not a bill with a date: nothing to place in time
    const due = new Date(`${b.dueDate}T00:00:00Z`);
    if (!coveredMonths.has(b.accountId)) coveredMonths.set(b.accountId, new Set());
    coveredMonths.get(b.accountId)!.add(b.dueDate.slice(0, 7));
    const date = due.getTime() < now.getTime() ? now : due;
    if (!inHorizon(date)) continue;
    if (b.isClosed && b.expectedTotal <= 0) continue; // paid, waiting for the bank
    events.push({
      date: toYmd(date),
      label: `Fatura ${b.accountName}`,
      amount: -num(dec(b.expectedTotal).add(b.isClosed ? 0 : (variable.cards.get(b.accountId) ?? 0) * (cardDaysLeft(b.closingDate) / 30))),
      kind: 'CARD_BILL',
      estimated: !b.isClosed,
      note: b.isClosed
        ? due.getTime() < now.getTime()
          ? 'vencida'
          : undefined
        : (variable.cards.get(b.accountId) ?? 0) > 0
          ? 'aberta: inclui estimativa do dia a dia até o fechamento'
          : 'aberta: ainda pode crescer',
    });
  }

  // 2. Later bills: installments already booked + subscriptions charged on the card.
  const cards = await db.account.findMany({ where: { type: 'CREDIT', isActive: true } });
  const commitments = await installmentCommitments(db, 3);
  const cardSeries = await db.recurringSeries.findMany({
    where: { isActive: true, status: { not: 'IGNORED' }, direction: 'OUT', accountId: { in: cards.map((c) => c.id) } },
  });
  for (const card of cards) {
    const dueDay = card.dueDay ?? 10;
    for (let k = 0; k <= 2; k += 1) {
      const month = monthKey(addMonths(utcDate(parts(now).year, parts(now).month, 1), k));
      if (coveredMonths.get(card.id)?.has(month)) continue;
      const date = sameDayIn(month, dueDay);
      if (!inHorizon(date)) continue;
      const allInstallments = commitments.byCard.get(card.id)?.get(month) ?? dec(0);
      const familyInstallments = commitments.byCardFamily.get(card.id)?.get(month) ?? dec(0);
      const installments = who === 'all' ? allInstallments : who === 'family' ? familyInstallments : allInstallments.sub(familyInstallments);
      // Subscriptions and pending entries have no Família tag: they follow the card's setting.
      const cardCounts = who === 'all' || (who === 'family') === card.familyCard;
      const subs = !cardCounts ? dec(0) : cardSeries.filter((s) => s.accountId === card.id && s.cadenceDays < 360).reduce((acc, s) => acc.add(s.expectedAmount), dec(0));
      const pending = !cardCounts ? dec(0) : [...(effects.bills.get(card.id)?.values() ?? [])].filter((e) => monthKey(e.dueDate) === month).reduce((acc, e) => acc.add(e.owed), dec(0));
      const total = installments.add(subs).add(variable.cards.get(card.id) ?? 0).add(pending);
      if (total.lte(0)) continue;
      events.push({
        date: toYmd(date),
        label: `Fatura ${card.name}`,
        amount: -num(total),
        kind: 'CARD_BILL',
        estimated: true,
        note: 'estimativa: parcelas + assinaturas + média do dia a dia',
      });
    }
  }

  // 3–5. Financings, recurring series and the owner's forecasts, except what is already pending.
  const replaced = await replacedOccurrences(db);
  // They are the owner's (financing, salary, bills paid from the accounts): not in the family view.
  for (const o of isFamilyView ? [] : await expectedOccurrences(db, now, horizonEnd)) {
    if (!replaced.has(occurrenceKey(o.ref, o.due))) events.push(o.event);
  }

  // 6. Day-to-day spending from the accounts (debit, Pix), once a week.
  if (variable.bank > 0) {
    const weekly = num(dec(variable.bank).mul(12).div(52));
    for (let d = addDays(now, 1); d.getTime() <= horizonEnd.getTime(); d = addDays(d, 1)) {
      if (d.getUTCDay() !== 1) continue; // Mondays
      events.push({ date: toYmd(d), label: 'Gastos do dia a dia (débito e Pix)', amount: -weekly, kind: 'VARIABLE', estimated: true, note: 'média semanal dos últimos 3 meses' });
    }
  }

  events.sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount);

  // Day by day.
  const days: Array<{ date: string; balance: number }> = [];
  let balance = dec(expectedStartBalance);
  let lowest = { date: toYmd(now), balance: expectedStartBalance };
  let i = 0;
  const summary = (end: Date) => ({ date: toYmd(end), balance: 0, inflow: 0, outflow: 0 });
  const thisMonth = summary(monthEnd);
  const nextMonth = summary(horizonEnd);
  for (let d = now; d.getTime() <= horizonEnd.getTime(); d = addDays(d, 1)) {
    const ymd = toYmd(d);
    while (i < events.length && events[i].date === ymd) {
      const e = events[i];
      balance = balance.add(e.amount);
      const bucket = d.getTime() <= monthEnd.getTime() ? thisMonth : nextMonth;
      if (e.amount >= 0) bucket.inflow = num(dec(bucket.inflow).add(e.amount));
      else bucket.outflow = num(dec(bucket.outflow).sub(e.amount));
      i += 1;
    }
    days.push({ date: ymd, balance: num(balance) });
    if (num(balance) < lowest.balance) lowest = { date: ymd, balance: num(balance) };
    if (ymd === thisMonth.date) thisMonth.balance = num(balance);
  }
  nextMonth.balance = num(balance);

  // Income the history shows but no series/forecast covers (e.g. a new salary with 1–2 months).
  const average = await historicalAverage(db, monthKey(now));
  const expectedIncome = nextMonth.inflow;
  // Once a salary is projected, the old average (previous job, one-off transfers) is no reference.
  const salaryCategory = await db.category.findFirst({ where: { key: 'SALARY' }, select: { id: true } });
  const salarySeries = await db.recurringSeries.count({
    where: {
      isActive: true,
      status: { not: 'IGNORED' },
      kind: 'INCOME',
      OR: [{ name: { startsWith: 'Salário' } }, ...(salaryCategory ? [{ categoryId: salaryCategory.id }] : [])],
    },
  });
  const incomeGap =
    !isFamilyView &&
    !salarySeries && average && average.income > 0 && expectedIncome < average.income * 0.5 ? { averageIncome: average.income, expectedIncome } : null;
  return {
    today: toYmd(now),
    startBalance,
    expectedStartBalance,
    events,
    days,
    thisMonth,
    nextMonth,
    lowest,
    incomeGap,
    variableEstimate: { bankMonthly: variable.bank, cardMonthly: num([...variable.cards.values()].reduce((a, b) => a.add(b), dec(0))) },
  };
}
