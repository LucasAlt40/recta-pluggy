/**
 * Where the owner stands. Everything is computed on the server from the
 * ledger and from what the banks report; the web only draws it.
 *
 * Net worth = bank balances (as the bank reports them) + investment accounts + manual assets
 *             − card debt (limit − available: open bill + closed unpaid + future installments)
 *             − manual debts.
 */
import { Prisma, type Account, type ManualAsset, type TransactionNature } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';
import { healthMessage } from '../sync/health.js';
import { currentValue, financingStatus } from './financing.js';
import { balancesFor, providerCardDebt } from './balances.js';
import { billForMonth, billMonth, billTotals, billWindowFor } from './bills.js';
import { pendingEffects, type PendingEffects } from './pending.js';
import { addDays, addMonths, monthKey, monthRange, shiftMonthKey, today, toYmd } from './dates.js';
import { dec, num, ZERO, type Money } from './money.js';
import { monthTotals, type Who } from './reports.js';

type Db = Prisma.TransactionClient | typeof prisma;

export type AssetGroup = 'CASH' | 'INVESTMENTS' | 'MANUAL_ASSETS' | 'CARD_DEBT' | 'MANUAL_DEBTS';

export interface PositionItem {
  id: string;
  kind: 'ACCOUNT' | 'MANUAL' | 'INVESTMENT';
  name: string;
  group: AssetGroup;
  /** Signed contribution to net worth. */
  amount: number;
  institution: string | null;
  /** When this number was last confirmed (bank update or valuation date). */
  asOf: string | null;
}

const GROUP_OF_ACCOUNT: Record<Account['type'], AssetGroup> = {
  CHECKING: 'CASH',
  SAVINGS: 'CASH',
  CASH: 'CASH',
  INVESTMENT: 'INVESTMENTS',
  CREDIT: 'CARD_DEBT',
};

export const manualSign = (a: Pick<ManualAsset, 'kind'>) => (a.kind === 'DEBT' ? -1 : 1);

export async function netWorth(db: Db) {
  const accounts = await db.account.findMany({
    where: { isActive: true, includeInNetWorth: true },
    include: { connection: { select: { institutionName: true, providerUpdatedAt: true, lastSuccessAt: true } } },
  });
  const balances = await balancesFor(db, accounts);
  const items: PositionItem[] = [];
  for (const a of accounts) {
    const b = balances.get(a.id)!;
    // Secondary card sharing a credit line: its debt is counted on the main card.
    if (a.type === 'CREDIT' && a.sharedLimitAccountId) continue;
    const amount = a.type === 'CREDIT' ? (b.debt ?? ZERO).neg() : b.balance;
    const asOf = a.source === 'PLUGGY' ? (a.providerBalanceAt ?? a.connection?.providerUpdatedAt ?? a.connection?.lastSuccessAt ?? null) : null;
    items.push({
      id: a.id,
      kind: 'ACCOUNT',
      name: a.name,
      group: GROUP_OF_ACCOUNT[a.type],
      amount: num(amount),
      institution: a.connection?.institutionName ?? null,
      asOf: asOf ? asOf.toISOString() : null,
    });
  }
  const assets = await db.manualAsset.findMany({ where: { includeInNetWorth: true }, orderBy: { name: 'asc' } });
  for (const m of assets) {
    const { value, financing } = await currentValue(db, m);
    items.push({
      id: m.id,
      kind: 'MANUAL',
      name: m.name,
      group: m.kind === 'DEBT' ? 'MANUAL_DEBTS' : m.kind === 'INVESTMENT' ? 'INVESTMENTS' : 'MANUAL_ASSETS',
      amount: num(dec(value).mul(manualSign(m))),
      institution: null,
      asOf: financing ? toYmd(today()) : toYmd(m.valuedAt),
    });
  }
  // Positions from the banks (M12). Money "invested automatically" is already in the account balance.
  const investments = await db.investment.findMany({
    where: { isActive: true, includeInNetWorth: true, connection: { isActive: true } },
    include: { connection: { select: { institutionName: true } } },
    orderBy: { balance: 'desc' },
  });
  for (const inv of investments) {
    items.push({
      id: inv.id,
      kind: 'INVESTMENT',
      name: inv.name,
      group: 'INVESTMENTS',
      amount: num(inv.balance),
      institution: inv.connection.institutionName,
      asOf: inv.positionDate ? toYmd(inv.positionDate) : inv.lastSeenAt.toISOString(),
    });
  }
  const groups: Record<AssetGroup, number> = { CASH: 0, INVESTMENTS: 0, MANUAL_ASSETS: 0, CARD_DEBT: 0, MANUAL_DEBTS: 0 };
  let total = ZERO;
  for (const i of items) {
    groups[i.group] = num(dec(groups[i.group]).add(i.amount));
    total = total.add(i.amount);
  }
  const assetsTotal = groups.CASH + groups.INVESTMENTS + groups.MANUAL_ASSETS;
  const liabilitiesTotal = -(groups.CARD_DEBT + groups.MANUAL_DEBTS);
  return { total: num(total), assets: num(dec(assetsTotal)), liabilities: num(dec(liabilitiesTotal)), groups, items };
}

/**
 * Net worth per day from the daily balance snapshots (connected accounts), manual accounts'
 * current balance and the manual assets' valuations, carrying the last known value forward.
 */
export async function netWorthHistory(db: Db, days = 90) {
  const end = today();
  const start = addDays(end, -(days - 1));
  const accounts = await db.account.findMany({ where: { isActive: true, includeInNetWorth: true } });
  const connected = accounts.filter((a) => a.source === 'PLUGGY' && !(a.type === 'CREDIT' && a.sharedLimitAccountId));
  const manual = accounts.filter((a) => a.source !== 'PLUGGY');
  const manualNow = [...(await balancesFor(db, manual)).entries()].reduce(
    (acc, [id, b]) => acc.add(manual.find((a) => a.id === id)!.type === 'CREDIT' ? (b.debt ?? ZERO).neg() : b.balance),
    ZERO,
  );
  const snapshots = await db.balanceSnapshot.findMany({
    where: { accountId: { in: connected.map((a) => a.id) }, date: { lte: end } },
    orderBy: { date: 'asc' },
  });
  const financed = await db.manualAsset.findMany({ where: { includeInNetWorth: true, installmentAmount: { not: null } } });
  let financedNow = ZERO;
  for (const f of financed) financedNow = financedNow.add(dec((await currentValue(db, f)).value).mul(manualSign(f)));
  const valuations = await db.manualAssetValuation.findMany({
    where: { asset: { includeInNetWorth: true, installmentAmount: null }, valuedAt: { lte: end } },
    include: { asset: { select: { kind: true } } },
    orderBy: { valuedAt: 'asc' },
  });
  const invSnapshots = await db.investmentSnapshot.findMany({
    where: { date: { lte: end }, investment: { includeInNetWorth: true, connection: { isActive: true } } },
    orderBy: { date: 'asc' },
  });
  const firstSnapshot = snapshots[0]?.date;

  const accountValue = (accountId: string, s: (typeof snapshots)[number]): Money => {
    const a = connected.find((x) => x.id === accountId)!;
    if (a.type !== 'CREDIT') return dec(s.balance);
    return providerCardDebt({ creditLimit: a.creditLimit, availableCreditLimit: s.availableCreditLimit, providerBalance: dec(s.balance), minimumPayment: a.minimumPayment }).neg();
  };

  const lastAccount = new Map<string, Money>();
  const lastAsset = new Map<string, Money>();
  const lastInvestment = new Map<string, Money>();
  let ii = 0;
  let si = 0;
  let vi = 0;
  const series: Array<{ date: string; total: number }> = [];
  for (let d = start; d.getTime() <= end.getTime(); d = addDays(d, 1)) {
    while (si < snapshots.length && snapshots[si].date.getTime() <= d.getTime()) {
      lastAccount.set(snapshots[si].accountId, accountValue(snapshots[si].accountId, snapshots[si]));
      si += 1;
    }
    while (ii < invSnapshots.length && invSnapshots[ii].date.getTime() <= d.getTime()) {
      lastInvestment.set(invSnapshots[ii].investmentId, dec(invSnapshots[ii].balance));
      ii += 1;
    }
    while (vi < valuations.length && valuations[vi].valuedAt.getTime() <= d.getTime()) {
      lastAsset.set(valuations[vi].assetId, dec(valuations[vi].value).mul(manualSign(valuations[vi].asset)));
      vi += 1;
    }
    if (!firstSnapshot || d.getTime() < firstSnapshot.getTime()) continue; // no bank data yet
    let total = manualNow.add(financedNow);
    for (const v of lastAccount.values()) total = total.add(v);
    for (const v of lastAsset.values()) total = total.add(v);
    for (const v of lastInvestment.values()) total = total.add(v);
    series.push({ date: toYmd(d), total: num(total) });
  }
  return series;
}

const CASH_EXCLUDED: TransactionNature[] = ['INTERNAL_TRANSFER', 'IGNORED', 'ADJUSTMENT'];

/**
 * The month two ways:
 * - accrual ("competência"): income and expenses on the day they happened, card purchases included;
 * - cash ("caixa"): money that entered/left the bank accounts, card bills paid included, transfers
 *   between own accounts excluded.
 */
export async function monthViews(db: Db, month: string, who: Who = 'all') {
  const accrual = await monthTotals(db, month, who);
  const { start, end } = monthRange(month);
  const base = {
    deletedAt: null,
    status: { not: 'SCHEDULED' as const },
    nature: { notIn: CASH_EXCLUDED },
    date: { gte: start, lte: end },
    account: { type: { not: 'CREDIT' as const } },
  };
  const [cashIn, cashOut, billPaid] = await Promise.all([
    db.transaction.aggregate({ where: { ...base, amount: { gt: 0 } }, _sum: { amount: true } }),
    db.transaction.aggregate({ where: { ...base, amount: { lt: 0 } }, _sum: { amount: true } }),
    db.transaction.aggregate({ where: { ...base, amount: { lt: 0 }, nature: 'CARD_BILL_PAYMENT' }, _sum: { amount: true } }),
  ]);
  const inflow = dec(cashIn._sum.amount);
  const outflow = dec(cashOut._sum.amount).neg();
  return {
    month,
    accrual: { income: num(accrual.income), expenses: num(accrual.expenses), result: num(accrual.income.sub(accrual.expenses)) },
    cash: { inflow: num(inflow), outflow: num(outflow), cardBillsPaid: num(dec(billPaid._sum.amount).neg()), result: num(inflow.sub(outflow)) },
  };
}

/**
 * Bills to pay, next due first: per card, closed bills not fully paid (recently overdue
 * included) and the current open bill. Later bills are installments only ("commitments").
 * When a closed bill is still unpaid, the open bill shows only its own amount, so the carried
 * balance is not counted twice.
 */
export async function upcomingBills(db: Db) {
  const rows = await billsWithPending(db, { byAccount: new Map(), cardLimit: new Map(), bills: new Map() });
  return rows.map(({ expectedTotal: _expected, ...bill }) => bill);
}

/**
 * The same bills plus the ones that only have pending entries (total 0). `expectedTotal` is what
 * the bill should ask for once the bank shows the pending entries.
 */
export async function billsWithPending(db: Db, effects: PendingEffects, who: Who = 'all') {
  const now = today();
  /**
   * The part of an amount that belongs to `who`, given the Família purchases in it. The family's
   * part is at most its purchases; the owner's part is the rest. Amounts without purchases
   * (a debt the bank reports, pending-only bills) follow the card's Família setting.
   */
  const shareOf = (amount: Money, family: Money): Money =>
    who === 'all' ? amount : who === 'family' ? Prisma.Decimal.min(amount, Prisma.Decimal.max(ZERO, family)) : Prisma.Decimal.max(ZERO, amount.sub(Prisma.Decimal.max(ZERO, family)));
  const wholeCardShare = (amount: Money, familyCard: boolean): Money => (who === 'all' || (who === 'family') === familyCard ? amount : ZERO);
  const cards = await db.account.findMany({
    where: { type: 'CREDIT', isActive: true },
    include: { connection: { select: { institutionName: true } } },
  });
  const out: Array<{
    accountId: string;
    accountName: string;
    institution: string | null;
    billId: string;
    /** Reference month ("YYYY-MM"); empty when the bank sends no bills. */
    month: string;
    closingDate: string;
    dueDate: string;
    total: number;
    expectedTotal: number;
    status: string;
    isClosed: boolean;
    minimumPayment: number | null;
    /** The bank reports debt but no bills or purchases (e.g. PicPay): amount is the total debt. */
    noBillData?: boolean;
  }> = [];
  const expectedOf = (due: Money, change: Money) => num(Prisma.Decimal.max(ZERO, due.add(change)));
  for (const card of cards) {
    const changes = effects.bills.get(card.id);
    const bills = await db.cardBill.findMany({ where: { accountId: card.id, dueDate: { gte: addDays(now, -10) } }, orderBy: { closingDate: 'asc' } });
    // The bank sends neither purchases nor bills for this card (e.g. PicPay): show its total debt.
    const noBillData =
      card.source === 'PLUGGY' &&
      !card.sharedLimitAccountId &&
      card.providerBalance !== null &&
      (await db.cardBill.count({ where: { accountId: card.id, origin: 'PROVIDER' } })) === 0 &&
      (await db.transaction.count({ where: { accountId: card.id, deletedAt: null } })) === 0;
    if (noBillData) {
      const fullDebt = providerCardDebt({ ...card, providerBalance: card.providerBalance! });
      const debt = wholeCardShare(fullDebt, card.familyCard);
      const expectedTotal = num(wholeCardShare(dec(expectedOf(fullDebt, (effects.cardLimit.get(card.id) ?? ZERO).neg())), card.familyCard));
      if (debt.gt(0) || expectedTotal > 0) {
        out.push({
          accountId: card.id,
          accountName: card.name,
          institution: card.connection?.institutionName ?? null,
          billId: `debt-${card.id}`,
          month: '',
          closingDate: '',
          dueDate: '',
          total: num(debt),
          expectedTotal,
          status: 'OPEN',
          isClosed: false,
          minimumPayment: card.minimumPayment ? num(card.minimumPayment) : null,
          noBillData: true,
        });
      }
      continue;
    }
    let closedUnpaid = false;
    const seen = new Set<string>();
    for (const bill of bills) {
      const isClosed = bill.closingDate.getTime() <= now.getTime();
      const t = await billTotals(db, card, bill);
      let total = t.total;
      let due = t.due;
      if (!isClosed && closedUnpaid) {
        total = Prisma.Decimal.max(ZERO, t.total.sub(t.previousBalance));
        due = t.due.sub(t.previousBalance);
      }
      const month = billMonth(bill, card);
      const change = changes?.get(month)?.owed ?? ZERO;
      seen.add(month);
      const owes = t.status !== 'PAID' && total.gt(0);
      const fullExpected = change.isZero() ? num(total) : expectedOf(due, change);
      const family = who === 'all' ? ZERO : await familyCharges(db, bill.id);
      const shownTotal = shareOf(total, family);
      const expectedTotal = num(shareOf(dec(fullExpected), family));
      if ((owes || (!change.isZero() && fullExpected > 0)) && (who === 'all' || shownTotal.gt(0) || expectedTotal > 0)) {
        out.push({
          accountId: card.id,
          accountName: card.name,
          institution: card.connection?.institutionName ?? null,
          billId: bill.id,
          month,
          closingDate: toYmd(bill.closingDate),
          dueDate: toYmd(bill.dueDate),
          total: num(shownTotal),
          expectedTotal,
          status: t.status,
          isClosed,
          minimumPayment: bill.minimumPayment ? num(bill.minimumPayment) : null,
        });
      }
      // Set even when this view hides the bill (e.g. all of it is the family's): the open bill
      // still must not count the carried balance again.
      if (isClosed && owes) closedUnpaid = true;
      if (!isClosed) break; // only the current open bill
    }
    // Bills that exist only because of pending entries (nothing from the bank in them yet).
    const openMonth = billWindowFor(card, now).month;
    for (const [month, change] of changes ?? []) {
      if (seen.has(month) || month > openMonth || change.owed.lte(0)) continue;
      if (wholeCardShare(change.owed, card.familyCard).lte(0)) continue;
      const bill = await billForMonth(db, card, month);
      out.push({
        accountId: card.id,
        accountName: card.name,
        institution: card.connection?.institutionName ?? null,
        billId: `pending-${card.id}-${month}`,
        month,
        closingDate: toYmd(bill.closingDate),
        dueDate: toYmd(bill.dueDate),
        total: 0,
        expectedTotal: num(change.owed),
        status: bill.closingDate.getTime() <= now.getTime() ? 'CLOSED' : 'OPEN',
        isClosed: bill.closingDate.getTime() <= now.getTime(),
        minimumPayment: null,
      });
    }
  }
  // Cards without bill data go last (no due date).
  return out.sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999'));
}

/**
 * Installments still to come, by month of the bill they fall in.
 * Banks that send future installments (dated in coming bills) are read as is; for the others the
 * missing installments are projected from the last one received, one per month.
 */
export async function installmentCommitments(db: Db, months = 12) {
  const now = today();
  const thisMonth = monthKey(now);
  const plans = await db.installmentPlan.findMany({
    include: {
      account: { select: { id: true, name: true, isActive: true } },
      transactions: {
        where: { deletedAt: null },
        select: { installmentNumber: true, amount: true, date: true, isFamily: true, cardBill: { select: { dueDate: true, closingDate: true } } },
      },
    },
  });
  const byMonth = new Map<string, { total: Money; family: Money; count: number }>();
  const byCard = new Map<string, Map<string, Money>>(); // card → due month → installments
  const byCardFamily = new Map<string, Map<string, Money>>(); // the same, Família installments only
  const add = (m: string, amount: Money, family: boolean, cardId?: string) => {
    if (cardId && m > thisMonth) {
      for (const [map, counts] of [[byCard, true], [byCardFamily, family]] as const) {
        if (!counts) continue;
        if (!map.has(cardId)) map.set(cardId, new Map());
        const cm = map.get(cardId)!;
        cm.set(m, (cm.get(m) ?? ZERO).add(amount));
      }
    }
    if (m <= thisMonth) return; // this month's bill is already in "next bills"
    const cur = byMonth.get(m) ?? { total: ZERO, family: ZERO, count: 0 };
    cur.total = cur.total.add(amount);
    if (family) cur.family = cur.family.add(amount);
    cur.count += 1;
    byMonth.set(m, cur);
  };
  let activePlans = 0;
  for (const p of plans) {
    if (!p.account.isActive || !p.transactions.length) continue;
    const dueMonth = (t: (typeof p.transactions)[number]) => monthKey(t.cardBill?.dueDate ?? addMonths(t.date, 1));
    let future = 0;
    for (const t of p.transactions) {
      if (t.cardBill && t.cardBill.closingDate.getTime() > now.getTime()) {
        add(dueMonth(t), t.amount.abs(), t.isFamily, p.account.id);
        future += 1;
      }
    }
    const last = p.transactions.reduce((a, b) => ((a.installmentNumber ?? 0) >= (b.installmentNumber ?? 0) ? a : b));
    const missing = p.totalInstallments - (last.installmentNumber ?? p.totalInstallments);
    for (let k = 1; k <= missing; k += 1) {
      add(shiftMonthKey(dueMonth(last), k), last.amount.abs(), last.isFamily, p.account.id);
      future += 1;
    }
    if (future > 0) activePlans += 1;
  }
  const horizon = Array.from({ length: months }, (_, i) => shiftMonthKey(thisMonth, i + 1));
  const series = horizon.map((m) => {
    const v = byMonth.get(m);
    return { month: m, total: num(v?.total ?? ZERO), family: num(v?.family ?? ZERO), count: v?.count ?? 0 };
  });
  const beyond = [...byMonth.entries()].filter(([m]) => m > horizon[horizon.length - 1]).reduce((acc, [, v]) => acc.add(v.total), ZERO);
  const total = [...byMonth.values()].reduce((acc, v) => acc.add(v.total), ZERO);
  return { total: num(total), beyondHorizon: num(beyond), activePlans, months: series, byCard, byCardFamily };
}

/** How fresh each connection's data is. */
export async function connectionFreshness(db: Db) {
  const connections = await db.connection.findMany({ where: { isActive: true }, orderBy: { institutionName: 'asc' } });
  const now = Date.now();
  return connections.map((c) => {
    const dataAt = c.providerUpdatedAt ?? c.lastSuccessAt;
    return {
      id: c.id,
      institution: c.institutionName,
      color: c.institutionColor,
      health: c.health,
      message: healthMessage(c.health, { executionStatus: c.executionStatus, error: c.errorMessage ? { code: c.errorCode ?? '', message: c.errorMessage } : null } as never),
      dataAt: dataAt?.toISOString() ?? null,
      hoursAgo: dataAt ? Math.floor((now - dataAt.getTime()) / 3_600_000) : null,
      lastCheckAt: c.lastCheckAt?.toISOString() ?? null,
    };
  });
}

/** Average income/expenses of the `n` months before `month` (the selected month is left out). */
export async function historicalAverage(db: Db, month: string, n = 6) {
  const months = Array.from({ length: n }, (_, i) => shiftMonthKey(month, -(i + 1)));
  let income = ZERO;
  let expenses = ZERO;
  let counted = 0;
  for (const m of months) {
    const t = await monthTotals(db, m);
    if (t.count === 0) continue; // before the history starts
    income = income.add(t.income);
    expenses = expenses.add(t.expenses);
    counted += 1;
  }
  if (!counted) return null;
  return {
    months: counted,
    income: num(income.div(counted)),
    expense: num(expenses.div(counted)),
    balance: num(income.sub(expenses).div(counted)),
  };
}

/** Financings (e.g. the car): installment due, late charges and what is left. */
export async function financings(db: Db) {
  const rows = await db.manualAsset.findMany({ where: { installmentAmount: { not: null } }, include: { securedBy: { select: { id: true, name: true } } }, orderBy: { name: 'asc' } });
  const out = [];
  for (const r of rows) {
    const status = await financingStatus(db, r);
    if (status) out.push({ id: r.id, name: r.name, securedBy: r.securedBy, ...status });
  }
  return out;
}

/** What the Família purchases and refunds of a bill add to it (positive when they raise it). */
export async function familyCharges(db: Db, billId: string): Promise<Money> {
  const agg = await db.transaction.aggregate({
    where: { cardBillId: billId, deletedAt: null, isFamily: true, nature: { in: ['EXPENSE', 'REFUND'] } },
    _sum: { amount: true },
  });
  return dec(agg._sum.amount).neg();
}

export async function position(db: Db, month: string, who: Who = 'all') {
  const effects = await pendingEffects(db);
  const [worth, history, views, bills, expectedBills, commitments, connections, average] = [
    await netWorth(db),
    await netWorthHistory(db),
    await monthViews(db, month, who),
    await upcomingBills(db),
    await billsWithPending(db, effects, who),
    await installmentCommitments(db),
    await connectionFreshness(db),
    await historicalAverage(db, month),
  ];
  return { netWorth: worth, netWorthHistory: history, month: views, upcomingBills: bills, expectedBills, commitments: { ...commitments, byCard: undefined, byCardFamily: undefined }, connections, historicalAverage: average, financings: await financings(db) };
}
