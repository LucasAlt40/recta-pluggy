/**
 * Income/expense reports. Rule: one economic event counts once.
 * - Card purchases are expenses on their own date (they are not skipped anymore).
 * - Bill payments and transfers between own accounts never count.
 * - Refunds lower the expense of their category.
 * - Scheduled (not yet paid) entries are left out of realized figures.
 */
import type { Prisma, TransactionNature } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';
import { categoryNameMap } from './categories.js';
import { daysInMonth, monthKey, monthRange, parts, shiftMonthKey, today, toYmd, utcDate } from './dates.js';
import { dec, num, ZERO, type Money } from './money.js';

type Db = Prisma.TransactionClient | typeof prisma;

export const PNL_NATURES: TransactionNature[] = ['INCOME', 'EXPENSE', 'REFUND'];
const EXPENSE_SIDE: TransactionNature[] = ['EXPENSE', 'REFUND'];

/** Whose spending a view shows: the owner's, the family's (Família tag) or everything. */
export type Who = 'mine' | 'family' | 'all';
export const WHO_VALUES = ['mine', 'family', 'all'] as const;
export const whoWhere = (who: Who): { isFamily?: boolean } => (who === 'all' ? {} : { isFamily: who === 'family' });

export interface PnlRow {
  id: string;
  date: Date;
  amount: Money; // signed
  nature: TransactionNature;
  categoryId: string | null;
  accountId: string;
  description: string | null;
  recurringRuleId: string | null;
  recurringSeriesId?: string | null;
  installmentPlanId?: string | null;
}

export async function pnlRows(db: Db, start: Date, end: Date, who: Who = 'all'): Promise<PnlRow[]> {
  return db.transaction.findMany({
    where: { deletedAt: null, status: { not: 'SCHEDULED' }, nature: { in: PNL_NATURES }, date: { gte: start, lte: end }, ...whoWhere(who) },
    select: {
      id: true,
      date: true,
      amount: true,
      nature: true,
      categoryId: true,
      accountId: true,
      description: true,
      recurringRuleId: true,
      recurringSeriesId: true,
      installmentPlanId: true,
    },
  });
}

export interface Totals {
  income: Money;
  expenses: Money; // positive
}

export function totalsOf(rows: PnlRow[]): Totals {
  let income = ZERO;
  let expenses = ZERO;
  for (const r of rows) {
    if (r.nature === 'INCOME') income = income.add(r.amount);
    else expenses = expenses.sub(r.amount); // expense rows are negative, refunds positive
  }
  return { income, expenses };
}

export async function monthTotals(db: Db, month: string, who: Who = 'all'): Promise<Totals & { count: number }> {
  const { start, end } = monthRange(month);
  const rows = await pnlRows(db, start, end, who);
  return { ...totalsOf(rows), count: rows.length };
}

export async function rangeSummary(db: Db, start: Date, end: Date) {
  const rows = await pnlRows(db, start, end);
  const { income, expenses } = totalsOf(rows);
  return { income: num(income), expenses: num(expenses), balance: num(income.sub(expenses)), transactionCount: rows.length };
}

export interface CategoryTotal {
  categoryId: string | null;
  categoryName: string | null;
  display: string;
  color: string | null;
  income: Money;
  expense: Money; // positive
  count: number;
}

export async function categoryTotals(db: Db, rows: PnlRow[]): Promise<CategoryTotal[]> {
  const names = await categoryNameMap(db);
  const map = new Map<string, CategoryTotal>();
  for (const r of rows) {
    const key = r.categoryId ?? 'none';
    let entry = map.get(key);
    if (!entry) {
      const c = r.categoryId ? names.get(r.categoryId) : undefined;
      entry = { categoryId: r.categoryId, categoryName: c?.name ?? null, display: c?.display ?? 'Sem categoria', color: c?.color ?? null, income: ZERO, expense: ZERO, count: 0 };
      map.set(key, entry);
    }
    if (r.nature === 'INCOME') entry.income = entry.income.add(r.amount);
    else entry.expense = entry.expense.sub(r.amount);
    entry.count += 1;
  }
  return [...map.values()];
}

/** Daily expenses of a month (net of refunds). */
export async function heatmap(db: Db, month: string, who: Who = 'all') {
  const { start, end } = monthRange(month);
  const rows = (await pnlRows(db, start, end, who)).filter((r) => EXPENSE_SIDE.includes(r.nature));
  const [year, m] = month.split('-').map(Number);
  const days = daysInMonth(year, m);
  const byDay = new Map<number, Money>();
  for (const r of rows) {
    const day = parts(r.date).day;
    byDay.set(day, (byDay.get(day) ?? ZERO).sub(r.amount));
  }
  // Days never show a negative amount, but the month total stays the net figure (refunds
  // included), so it matches the expense total shown elsewhere.
  const data = Array.from({ length: days }, (_, i) => ({ day: i + 1, amount: Math.max(0, num(byDay.get(i + 1) ?? ZERO)) }));
  const net = [...byDay.values()].reduce((s, v) => s.add(v), ZERO);
  return { month, data, total: num(net), daysInMonth: days };
}

const pctChange = (current: number, previous: number) =>
  previous !== 0 ? ((current - previous) / Math.abs(previous)) * 100 : current !== 0 ? (current > 0 ? 100 : -100) : 0;

export async function monthlyRecap(db: Db, month: string) {
  const { start, end } = monthRange(month);
  const rows = await pnlRows(db, start, end);
  const current = totalsOf(rows);
  const previous = await monthTotals(db, shiftMonthKey(month, -1));
  const income = num(current.income);
  const expenses = num(current.expenses);
  const prevIncome = num(previous.income);
  const prevExpenses = num(previous.expenses);

  const breakdown = (await categoryTotals(db, rows))
    .filter((c) => c.expense.gt(0))
    .sort((a, b) => b.expense.comparedTo(a.expense))
    .map((c) => ({ categoryName: c.categoryName ?? 'UNCATEGORIZED', categoryDisplayName: c.display, total: num(c.expense), count: c.count, color: c.color ?? '#94A3B8' }));

  const largest = rows
    .filter((r) => r.nature === 'EXPENSE')
    .sort((a, b) => a.amount.comparedTo(b.amount))[0];
  const names = await categoryNameMap(db);

  return {
    month,
    summary: { income, expenses, balance: income - expenses, transactionCount: rows.length },
    comparison: {
      incomeChange: pctChange(income, prevIncome),
      expenseChange: pctChange(expenses, prevExpenses),
      balanceChange: pctChange(income - expenses, prevIncome - prevExpenses),
      prevIncome,
      prevExpenses,
      prevBalance: prevIncome - prevExpenses,
    },
    topCategory: breakdown[0] ?? null,
    largestExpense: largest
      ? {
          amount: num(largest.amount.abs()),
          description: largest.description ?? '',
          categoryName: largest.categoryId ? names.get(largest.categoryId)?.name ?? null : null,
          date: toYmd(largest.date),
        }
      : null,
    categoryBreakdown: breakdown,
  };
}

// ---------------------------------------------------------------------------
// Dashboard overview
// ---------------------------------------------------------------------------

const MONTHLY_MULTIPLIER: Record<string, number> = { DAILY: 30, WEEKLY: 52 / 12, BIWEEKLY: 2, MONTHLY: 1, YEARLY: 1 / 12 };

function monthLabel(month: string): string {
  const [year, m] = month.split('-').map(Number);
  return new Date(Date.UTC(year, m - 1, 15)).toLocaleString('pt-BR', { month: 'short', timeZone: 'UTC' }).replace('.', '');
}

export async function dashboardOverview(db: Db, month: string, who: Who = 'all') {
  const { start, end } = monthRange(month);
  const rows = await pnlRows(db, start, end, who);
  const cur = totalsOf(rows);
  // The current month is compared with the same days of the previous month (1st to today),
  // not with the whole previous month.
  const prevMonth = shiftMonthKey(month, -1);
  const isCurrent = monthKey(today()) === month;
  const prevRange = monthRange(prevMonth);
  const prevEnd = isCurrent ? utcDate(parts(prevRange.start).year, parts(prevRange.start).month, Math.min(parts(today()).day, parts(prevRange.end).day)) : prevRange.end;
  const prev = totalsOf(await pnlRows(db, prevRange.start, prevEnd, who));
  const summary = { totalIncome: num(cur.income), totalExpense: num(cur.expenses), balance: num(cur.income.sub(cur.expenses)) };
  const prevSummary = { totalIncome: num(prev.income), totalExpense: num(prev.expenses) };

  const incomeChange = pctChange(summary.totalIncome, prevSummary.totalIncome);
  const expenseChange = pctChange(summary.totalExpense, prevSummary.totalExpense);
  const trend = {
    incomeChange,
    expenseChange,
    balanceChange: pctChange(summary.balance, prevSummary.totalIncome - prevSummary.totalExpense),
    incomeTrend: incomeChange > 0 ? 'up' : incomeChange < 0 ? 'down' : 'stable',
    expenseTrend: expenseChange > 0 ? 'up' : expenseChange < 0 ? 'down' : 'stable',
    // The base of the comparison (same days of the previous month while the month is running).
    previousIncome: prevSummary.totalIncome,
    previousExpense: prevSummary.totalExpense,
    previousUntil: toYmd(prevEnd),
    partialMonth: isCurrent,
  } as const;

  // Forecast: last month plus active recurring rules (per month).
  // The owner's manual forecasts are theirs: the family view leaves them out.
  const rules = who === 'family' ? [] : await db.recurringRule.findMany({ where: { isActive: true } });
  const fullPrev = isCurrent ? await monthTotals(db, prevMonth, who) : prev;
  let predictedIncome = num(fullPrev.income);
  let predictedExpense = num(fullPrev.expenses);
  for (const rule of rules) {
    if (!PNL_NATURES.includes(rule.nature)) continue;
    const monthly = num(rule.amount) * (MONTHLY_MULTIPLIER[rule.frequency] ?? 1);
    if (rule.nature === 'INCOME') predictedIncome += monthly;
    else predictedExpense += -monthly;
  }
  const forecast = { predictedIncome, predictedExpense, predictedBalance: predictedIncome - predictedExpense };

  const cats = await categoryTotals(db, rows);
  const categoryBreakdown = cats
    .filter((c) => c.categoryName)
    .map((c) => ({ name: c.categoryName!, income: num(c.income), expense: num(c.expense), total: num(c.income.sub(c.expense)) }))
    .filter((c) => c.income !== 0 || c.expense !== 0)
    .sort((a, b) => b.expense - a.expense);

  const months12 = Array.from({ length: 12 }, (_, i) => shiftMonthKey(month, i - 11));
  const series = [];
  for (const m of months12) {
    const t = await monthTotals(db, m, who);
    series.push({ month: m, income: num(t.income), expense: num(t.expenses) });
  }
  const monthlyComparison = series.slice(-6).map((s) => ({ month: monthLabel(s.month), income: s.income, expense: s.expense }));
  let running = 0;
  const balanceEvolution = series.map((s) => {
    running += s.income - s.expense;
    return { month: monthLabel(s.month), balance: running };
  });

  // Fixed = what repeats or was committed before: recurring series (not ignored), installments of
  // earlier purchases, loans and financing, manual forecasts. Variable = everything else.
  const ignored = new Set((await db.recurringSeries.findMany({ where: { status: 'IGNORED' }, select: { id: true } })).map((x) => x.id));
  const loanCategory = await db.category.findFirst({ where: { key: 'LOANS' }, select: { id: true } });
  const parts_ = { recurring: 0, installments: 0, loans: 0 };
  let variable = 0;
  for (const r of rows) {
    if (!EXPENSE_SIDE.includes(r.nature)) continue;
    const v = -num(r.amount);
    if (loanCategory && r.categoryId === loanCategory.id) parts_.loans += v;
    else if (r.installmentPlanId) parts_.installments += v;
    else if ((r.recurringSeriesId && !ignored.has(r.recurringSeriesId)) || r.recurringRuleId) parts_.recurring += v;
    else variable += v;
  }
  const fixed = parts_.recurring + parts_.installments + parts_.loans;
  const fixedTotal = fixed + variable;
  const fixedVsVariable = {
    fixed: Math.round(fixed * 100) / 100,
    variable: Math.round(variable * 100) / 100,
    fixedPercentage: fixedTotal > 0 ? (fixed / fixedTotal) * 100 : 0,
    variablePercentage: fixedTotal > 0 ? (variable / fixedTotal) * 100 : 0,
    fixedParts: { recurring: Math.round(parts_.recurring * 100) / 100, installments: Math.round(parts_.installments * 100) / 100, loans: Math.round(parts_.loans * 100) / 100 },
  };

  const budgets = await db.budget.findMany({ where: { month: start }, include: { category: true } });
  const byCategory = new Map(cats.map((c) => [c.categoryId, c]));
  const statusOrder = { exceeded: 0, warning: 1, ok: 2 } as const;
  const budgetVsRealized = budgets
    .map((b) => {
      const budgeted = num(b.limit);
      const c = b.categoryId ? byCategory.get(b.categoryId) : undefined;
      const spent = b.categoryId
        ? b.kind === 'EXPENSE' ? num(c?.expense ?? ZERO) : num(c?.income ?? ZERO)
        : b.kind === 'EXPENSE' ? summary.totalExpense : summary.totalIncome;
      const percentage = budgeted > 0 ? (spent / budgeted) * 100 : 0;
      const status: 'ok' | 'warning' | 'exceeded' = percentage >= 100 ? 'exceeded' : percentage >= 80 ? 'warning' : 'ok';
      return {
        category: b.category ? (b.category.key ?? `CUSTOM:${b.category.id}`) : 'GENERAL',
        type: b.kind,
        budgeted,
        spent,
        remaining: budgeted - spent,
        percentage: Math.min(percentage, 1000),
        status,
      };
    })
    .sort((a, b) => statusOrder[a.status] - statusOrder[b.status] || b.percentage - a.percentage);

  return {
    summary,
    trend,
    forecast,
    categoryBreakdown,
    monthlyComparison,
    balanceEvolution,
    fixedVsVariable,
    budgetVsRealized,
    heatmap: await heatmap(db, month, who),
  };
}

