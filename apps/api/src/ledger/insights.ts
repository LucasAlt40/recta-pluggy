/**
 * Insights: findings computed from the ledger, never stored as truth.
 * Each one has a stable key: the owner can dismiss it (it does not come back) and the important
 * ones become one notification each after a sync.
 *
 * - Unusual spending per category: this month up to today vs the same days of the previous months.
 * - Subscription price increase (from the recurring series).
 * - Subscriptions running for a long time that the owner never reviewed.
 * - Possible duplicate charges: same account, merchant and amount within a day.
 * - Fixed commitments (financing, installments, bills, subscriptions) over the expected income.
 * - Income that stopped arriving.
 */
import type { Prisma } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';
import { categoryNameOf } from './categories.js';
import { addDays, daysInMonth, monthKey, parts, shiftMonthKey, today, toYmd, utcDate } from './dates.js';
import { financingStatus } from './financing.js';
import { dec, num } from './money.js';
import { historicalAverage, installmentCommitments } from './position.js';
import { counterpartyKey } from './recurring.js';
import { plural } from '../shared/text.js';

type Db = Prisma.TransactionClient | typeof prisma;

export type InsightType = 'UNUSUAL_CATEGORY' | 'PRICE_INCREASE' | 'SUBSCRIPTIONS_REVIEW' | 'DUPLICATE' | 'COMMITMENTS' | 'INCOME_STOPPED' | 'OVERDRAFT' | 'FINANCING_DUE';
export type Severity = 'info' | 'warning' | 'alert';

export interface Insight {
  key: string;
  type: InsightType;
  severity: Severity;
  title: string;
  message: string;
  amount?: number;
  link?: string;
  data?: Record<string, unknown>;
}

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const pct = (v: number) => `${Math.round(v * 100)}%`;
const ddmm = (d: Date) => toYmd(d).slice(8, 10) + '/' + toYmd(d).slice(5, 7);
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

/** Net expenses per category between two dates (purchases minus refunds). */
async function spendingByCategory(db: Db, from: Date, to: Date): Promise<Map<string, number>> {
  const rows = await db.transaction.groupBy({
    by: ['categoryId'],
    where: { deletedAt: null, status: { not: 'SCHEDULED' }, nature: { in: ['EXPENSE', 'REFUND'] }, date: { gte: from, lte: to } },
    _sum: { amount: true },
  });
  return new Map(rows.filter((r) => r.categoryId).map((r) => [r.categoryId!, num(dec(r._sum.amount).neg())]));
}

export async function unusualCategories(db: Db, now = today()): Promise<Insight[]> {
  const { year, month, day } = parts(now);
  const start = utcDate(year, month, 1);
  const current = await spendingByCategory(db, start, now);
  const previous: Array<Map<string, number>> = [];
  for (let k = 1; k <= 6; k += 1) {
    const m = shiftMonthKey(monthKey(now), -k);
    const [y, mm] = m.split('-').map(Number);
    const from = utcDate(y, mm, 1);
    const to = utcDate(y, mm, Math.min(day, daysInMonth(y, mm)));
    const hasData = await db.transaction.count({ where: { deletedAt: null, date: { gte: from, lte: utcDate(y, mm, daysInMonth(y, mm)) } } });
    if (hasData) previous.push(await spendingByCategory(db, from, to));
  }
  if (previous.length < 3) return [];
  const categories = new Map((await db.category.findMany()).map((c) => [c.id, c]));
  const out: Insight[] = [];
  for (const [categoryId, spent] of current) {
    const avg = previous.reduce((s, m) => s + (m.get(categoryId) ?? 0), 0) / previous.length;
    const excess = spent - avg;
    if (avg <= 0 || spent < avg * 1.5 || excess < 150) continue;
    const cat = categories.get(categoryId);
    if (!cat || cat.key === 'LOANS') continue; // financing has its own card
    const name = cat.name;
    out.push({
      key: `UNUSUAL_CATEGORY|${monthKey(now)}|${categoryId}`,
      type: 'UNUSUAL_CATEGORY',
      severity: spent >= avg * 2 ? 'warning' : 'info',
      title: `${name}: gasto acima do normal`,
      message: `${brl(spent)} até ${ddmm(now)} em ${MONTHS[month - 1]}. Nos ${previous.length} meses anteriores, até o mesmo dia, a média foi ${brl(avg)} (+${pct(excess / avg)}).`,
      amount: Math.round(excess * 100) / 100,
      link: `/app/transactions?categoryName=${encodeURIComponent(categoryNameOf(cat) ?? '')}`,
      data: { categoryId, spent, average: Math.round(avg * 100) / 100 },
    });
  }
  return out.sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0)).slice(0, 5);
}

export async function priceIncreases(db: Db, now = today()): Promise<Insight[]> {
  const series = await db.recurringSeries.findMany({
    where: { kind: 'SUBSCRIPTION', isActive: true, status: { not: 'IGNORED' }, priceChangedAt: { gte: addDays(now, -90) }, previousAmount: { not: null } },
  });
  return series
    .filter((s) => dec(s.lastAmount).gt(dec(s.previousAmount)))
    .map((s) => {
      const diff = num(dec(s.lastAmount).sub(dec(s.previousAmount)));
      const yearly = s.cadenceDays >= 360 ? diff : diff * 12;
      return {
        key: `PRICE_INCREASE|${s.id}|${toYmd(s.priceChangedAt!)}`,
        type: 'PRICE_INCREASE' as const,
        severity: 'info' as const,
        title: `${s.name} ficou mais cara`,
        message: `Passou de ${brl(num(s.previousAmount))} para ${brl(num(s.lastAmount))} em ${ddmm(s.priceChangedAt!)}: ${brl(yearly)} a mais por ano.`,
        amount: diff,
        link: '/app/series',
        data: { seriesId: s.id },
      };
    });
}

export async function subscriptionsReview(db: Db, now = today()): Promise<Insight[]> {
  const series = await db.recurringSeries.findMany({
    where: { kind: 'SUBSCRIPTION', isActive: true, status: 'SUGGESTED', occurrences: { gte: 6 } },
    orderBy: { expectedAmount: 'desc' },
  });
  if (!series.length) return [];
  const monthly = series.reduce((s, x) => s + num(x.expectedAmount) * (x.cadenceDays >= 360 ? 1 / 12 : 1), 0);
  const names = series.slice(0, 5).map((s) => s.name).join(', ') + (series.length > 5 ? '…' : '');
  return [
    {
      key: `SUBSCRIPTIONS_REVIEW|${monthKey(now)}`,
      type: 'SUBSCRIPTIONS_REVIEW',
      severity: 'info',
      title: `${plural(series.length, 'assinatura', 'assinaturas')} há mais de 6 meses`,
      message: `${names}: ${brl(monthly)}/mês (${brl(monthly * 12)}/ano). Ainda usa todas? Confirme ou ignore em Recorrências.`,
      amount: Math.round(monthly * 100) / 100,
      link: '/app/series',
      data: { seriesIds: series.map((s) => s.id) },
    },
  ];
}

export async function duplicates(db: Db, now = today()): Promise<Insight[]> {
  const rows = await db.transaction.findMany({
    where: {
      deletedAt: null,
      nature: 'EXPENSE',
      date: { gte: addDays(now, -45) },
      amount: { lte: -20 },
      OR: [{ totalInstallments: null }, { totalInstallments: { lte: 1 } }],
    },
    select: { id: true, date: true, amount: true, description: true, merchantName: true, counterpartyName: true, accountId: true },
    orderBy: { date: 'asc' },
  });
  const refunded = new Set(
    (await db.transaction.findMany({ where: { refundOfId: { in: rows.map((r) => r.id) } }, select: { refundOfId: true } })).map((r) => r.refundOfId!),
  );
  const accountNames = new Map((await db.account.findMany({ select: { id: true, name: true } })).map((a) => [a.id, a.name]));
  const out: Insight[] = [];
  const used = new Set<string>();
  for (let i = 0; i < rows.length; i += 1) {
    const a = rows[i];
    if (used.has(a.id) || refunded.has(a.id)) continue;
    const keyA = counterpartyKey(a);
    for (let j = i + 1; j < rows.length; j += 1) {
      const b = rows[j];
      if ((b.date.getTime() - a.date.getTime()) / 86_400_000 > 1) break;
      if (used.has(b.id) || refunded.has(b.id) || b.accountId !== a.accountId || !b.amount.equals(a.amount) || counterpartyKey(b) !== keyA || !keyA) continue;
      used.add(a.id);
      used.add(b.id);
      const value = num(a.amount.abs());
      out.push({
        key: `DUPLICATE|${a.id}|${b.id}`,
        type: 'DUPLICATE',
        severity: 'warning',
        title: `Cobrança repetida? ${brl(value)}`,
        message: `Duas cobranças iguais de ${a.description ?? keyA} em ${accountNames.get(a.accountId)} (${ddmm(a.date)} e ${ddmm(b.date)}). Se foi uma compra só, conteste no banco.`,
        amount: value,
        link: `/app/transactions?search=${encodeURIComponent(keyA.split(' ')[0] ?? '')}`,
        data: { transactionIds: [a.id, b.id] },
      });
      break;
    }
  }
  return out;
}

export async function commitments(db: Db, now = today()): Promise<Insight[]> {
  const financed = await db.manualAsset.findMany({ where: { installmentAmount: { not: null } } });
  let financing = 0;
  for (const f of financed) {
    const st = await financingStatus(db, f, now);
    if (st?.next) financing += st.installmentAmount;
  }
  const inst = (await installmentCommitments(db, 1)).months[0]?.total ?? 0;
  const series = await db.recurringSeries.findMany({ where: { isActive: true, status: { not: 'IGNORED' } } });
  const monthly = (s: (typeof series)[number]) => num(s.expectedAmount) * (s.cadenceDays >= 360 ? 1 / 12 : 1);
  const bills = series.filter((s) => s.direction === 'OUT').reduce((t, s) => t + monthly(s), 0);
  let income = series.filter((s) => s.kind === 'INCOME').reduce((t, s) => t + monthly(s), 0);
  let incomeSource = 'recorrências de receita';
  if (income <= 0) {
    income = (await historicalAverage(db, monthKey(now)))?.income ?? 0;
    incomeSource = 'média dos últimos meses';
  }
  const total = financing + inst + bills;
  if (total <= 0 || income <= 0) return [];
  const ratio = total / income;
  const severity: Severity = ratio > 0.7 ? 'alert' : ratio > 0.5 ? 'warning' : 'info';
  const next = shiftMonthKey(monthKey(now), 1);
  return [
    {
      key: `COMMITMENTS|${monthKey(now)}|${severity}`,
      type: 'COMMITMENTS',
      severity,
      title: `${pct(ratio)} da renda já está comprometida`,
      message:
        `No próximo mês: financiamento ${brl(financing)}, parcelas do cartão ${brl(inst)}, contas e assinaturas ${brl(bills)} = ${brl(total)}. ` +
        `Renda prevista: ${brl(income)} (${incomeSource}).`,
      amount: Math.round(total * 100) / 100,
      link: '/app',
      data: { month: next, financing, installments: inst, bills: Math.round(bills * 100) / 100, income: Math.round(income * 100) / 100, ratio },
    },
  ];
}

export async function stoppedIncome(db: Db, now = today()): Promise<Insight[]> {
  const series = await db.recurringSeries.findMany({
    where: { kind: 'INCOME', isActive: false, status: { not: 'IGNORED' }, lastSeenAt: { gte: addDays(now, -90) }, occurrences: { gte: 3 } },
  });
  return series.map((s) => ({
    key: `INCOME_STOPPED|${s.id}|${toYmd(s.lastSeenAt)}`,
    type: 'INCOME_STOPPED' as const,
    severity: 'info' as const,
    title: `${s.name} parou de entrar`,
    message: `A última foi em ${ddmm(s.lastSeenAt)} (${brl(num(s.lastAmount))}). Se foi de propósito, ignore em Recorrências.`,
    amount: num(s.expectedAmount),
    link: '/app/series',
    data: { seriesId: s.id },
  }));
}

/** Overdraft in use, as the bank reports it (Open Finance bankData.overdraftUsedLimit). */
export async function overdraft(db: Db, now = today()): Promise<Insight[]> {
  const accounts = await db.account.findMany({ where: { isActive: true, source: 'PLUGGY', type: { not: 'CREDIT' } } });
  const out: Insight[] = [];
  for (const a of accounts) {
    const used = Number((a.providerDetails as { bankData?: { overdraftUsedLimit?: number | null } } | null)?.bankData?.overdraftUsedLimit ?? 0);
    if (!(used > 0)) continue;
    out.push({
      key: `OVERDRAFT|${a.id}|${monthKey(now)}`,
      type: 'OVERDRAFT',
      severity: 'warning',
      title: `Cheque especial em uso: ${brl(used)}`,
      message: `${a.name} informa ${brl(used)} de cheque especial usado. Os juros do cheque especial estão entre os mais caros; se der, cubra com saldo de outra conta.`,
      amount: used,
      link: '/app/accounts',
      data: { accountId: a.id },
    });
  }
  return out;
}

/** Financing installment due today or overdue (fine + daily interest growing). */
export async function financingDue(db: Db, now = today()): Promise<Insight[]> {
  const rows = await db.manualAsset.findMany({ where: { installmentAmount: { not: null } } });
  const out: Insight[] = [];
  for (const f of rows) {
    const st = await financingStatus(db, f, now);
    const n = st?.next;
    if (!n || (n.state !== 'OVERDUE' && n.state !== 'DUE_TODAY')) continue;
    const overdue = n.state === 'OVERDUE';
    out.push({
      key: `FINANCING_DUE|${f.id}|${n.number}|${overdue ? n.daysLate : 0}`,
      type: 'FINANCING_DUE',
      severity: overdue ? 'alert' : 'warning',
      title: overdue ? `${f.name}: parcela ${n.number} atrasada ${plural(n.daysLate, 'dia', 'dias')}` : `${f.name}: parcela ${n.number} vence hoje`,
      message: overdue
        ? `Hoje o valor é ${brl(n.amountDue)} (inclui ${brl(n.lateCharges)} de multa e juros, que crescem ${brl(st!.dailyInterest ?? 0)} por dia). Se já pagou, o boleto aparece na próxima atualização do banco e a parcela é baixada sozinha.`
        : `Valor ${brl(n.amountDue)}. Se atrasar: multa ${brl(st!.lateFee ?? 0)} + ${brl(st!.dailyInterest ?? 0)} por dia.`,
      amount: n.amountDue,
      link: '/app/assets',
      data: { assetId: f.id, number: n.number },
    });
  }
  return out;
}

const ORDER: Record<Severity, number> = { alert: 0, warning: 1, info: 2 };

/** All current insights, minus the ones the owner dismissed. */
export async function insights(db: Db, now = today()): Promise<Insight[]> {
  const all = [
    ...(await financingDue(db, now)),
    ...(await commitments(db, now)),
    ...(await overdraft(db, now)),
    ...(await duplicates(db, now)),
    ...(await unusualCategories(db, now)),
    ...(await priceIncreases(db, now)),
    ...(await stoppedIncome(db, now)),
    ...(await subscriptionsReview(db, now)),
  ];
  const dismissed = new Set(
    (await db.notification.findMany({ where: { dedupeKey: { in: all.map((i) => i.key) }, status: 'ARCHIVED' }, select: { dedupeKey: true } })).map((n) => n.dedupeKey!),
  );
  return all.filter((i) => !dismissed.has(i.key)).sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
}

/** One notification per important insight (warnings, alerts and price increases), never twice. */
export async function notifyInsights(db: Db, now = today()): Promise<number> {
  const list = await insights(db, now);
  let created = 0;
  for (const i of list) {
    if (i.severity === 'info' && i.type !== 'PRICE_INCREASE') continue;
    const exists = await db.notification.findUnique({ where: { dedupeKey: i.key } });
    if (exists) continue;
    await db.notification.create({
      data: { type: 'INSIGHT', title: i.title, message: i.message, deepLink: i.link ?? null, dedupeKey: i.key, metadata: { insightType: i.type, severity: i.severity } },
    });
    created += 1;
  }
  return created;
}

/** The owner does not want to see this one again. */
export async function dismissInsight(db: Db, key: string, title = 'Insight dispensado'): Promise<void> {
  await db.notification.upsert({
    where: { dedupeKey: key },
    create: { type: 'INSIGHT', title, message: '', dedupeKey: key, status: 'ARCHIVED', archivedAt: new Date() },
    update: { status: 'ARCHIVED', archivedAt: new Date() },
  });
}
