/**
 * Recurring series found in the bank history.
 *
 * Movements are grouped by counterparty (merchant/payee name from the bank, or the description
 * without bank prefixes, dates and the card's city/country). A group is a monthly series when it
 * shows up about once a month, in most of the months between its first and last occurrence, at
 * least 3 times, with a stable monthly amount. Yearly series: 2+ occurrences ~1 year apart with
 * the same amount. Card installments, transfers between own accounts and bill payments are left
 * out (they have their own models), and so are financings (see financing.ts).
 *
 * The owner's decisions (CONFIRMED / IGNORED, edited name) are kept; numbers are refreshed.
 */
import type { Prisma, RecurringKind, RecurringSeries } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';
import { addDays, addMonths, daysInMonth, monthKey, parts, today, toYmd, utcDate } from './dates.js';
import { dec, num } from './money.js';
import { normalizeText } from './rules.js';

type Db = Prisma.TransactionClient | typeof prisma;

const DAY = 86_400_000;
const LOOKBACK_DAYS = 400;

const PREFIXES = [
  'PAGTO ELETRON COBRANCA',
  'PAGTO ELETRON',
  'COMPRA C CARTAO',
  'COMPRA DEBITO',
  'COMPRA NO DEBITO',
  'PIX QR CODE ESTATICO',
  'PIX QR CODE DINAMICO',
  'PIX RECEBIDO',
  'PIX ENVIADO',
  'PIX QR CODE ESTATIC',
  'PIX QR CODE DINAMICO',
  'PAGAMENTO DE PIX QR CODE',
  'PAGAMENTO DE BOLETO',
  'PAG BOLETO',
  'PAGTO BOLETO',
  'PAGAMENTO DE CONTA',
  'DEBITO AUTOMATICO',
  'DEB AUTOMATICO',
  'TRANSFERENCIA ENVIADA',
  'TRANSFERENCIA RECEBIDA',
  'TED RECEBIDA',
  'TED ENVIADA',
  'COMPRA CARTAO',
  'COMPRA',
  'REM',
  'EBN',
  'DES',
].sort((a, b) => b.length - a.length);

function cleanDescription(value: string): string {
  let text = normalizeText(value.replace(/\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/g, ' ').replace(/\b\d{1,2}:\d{2}\b/g, ' '));
  let changed = true;
  while (changed) {
    changed = false;
    for (const p of PREFIXES) {
      if (text === p || text.startsWith(`${p} `)) {
        text = text.slice(p.length).trim();
        changed = true;
      }
    }
  }
  return text;
}

type Described = { description: string | null; merchantName?: string | null; counterpartyName?: string | null };

/** Counterparty of a movement, as a short normalized key ("SPOTIFY BRASIL SERVICOS"). */
export function counterpartyKey(t: Described): string {
  return counterpartyWords(t).slice(0, 3).join(' ');
}

/** Readable name of the counterparty ("Netflix Entretenimen"). */
export function counterpartyName(t: Described): string {
  // Names written with "&" (AB&C, C&A) keep their original form.
  const amp = new Map(
    [...`${t.merchantName ?? ''} ${t.counterpartyName ?? ''} ${t.description ?? ''}`.matchAll(/\b([A-Za-z0-9]+)&([A-Za-z0-9]+)\b/g)].map((m) => [
      normalizeText(m[1] + m[2]),
      `${m[1]}&${m[2]}`.toUpperCase(),
    ]),
  );
  return counterpartyWords(t)
    .slice(0, 4)
    .map((w, i) => {
      if (amp.has(w)) return amp.get(w)!;
      if (i > 0 && ['DA', 'DE', 'DO', 'DAS', 'DOS', 'E'].includes(w)) return w.toLowerCase();
      if (w.length <= 3 && !/[AEIOU]/.test(w)) return w; // BB, IOF-like abbreviations
      return w[0] + w.slice(1).toLowerCase();
    })
    .join(' ');
}

/** "AB&C SOFTWARE S/A" → "AB&C SOFTWARE"; joins "&" names so they stay one word ("ABC"). */
function withoutLegalSuffix(value: string): string {
  return value
    .replace(/\b([A-Za-z0-9]+)&([A-Za-z0-9]+)\b/g, '$1$2')
    .replace(/(^|\s)(S\/A|S\.A\.?|S\.\/A|LTDA\.?|EIRELI|EPP|ME)(?=\s|$|[-,.])/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function counterpartyWords(t: Described): string[] {
  const named = t.merchantName || t.counterpartyName;
  let text: string;
  if (named) {
    // Company names: drop legal suffixes and what comes after " - " ("XZ FINANCEIRA S/A - CREDITO, F").
    text = normalizeText(withoutLegalSuffix(named).split(/\s+-\s+/)[0]);
  } else {
    // Card descriptions are fixed width: merchant, then city and country after 2+ spaces.
    // Card installments: "MERCHANT PARC 03/07 CITY BR" → the merchant is what comes before PARC.
    const raw = (t.description ?? '')
      .replace(/^(.+?)\s+PARC(ELA)?\.?\s*\d{1,2}\s*\/\s*\d{1,2}\b.*$/i, '$1')
      // Installment glued to the name: "LOJAONLINE*PEDID02/05", "LOJA 10A02/02".
      .replace(/(\D)\d{1,2}\/\d{1,2}(?=\s|$)/g, '$1 ');
    const card = raw.match(/^(.+?)\s{2,}\S.*?\s{2,}[A-Z]{2}$/); // "MERCHANT   CITY   BR"
    text = cleanDescription(withoutLegalSuffix(card ? card[1] : raw));
    if (!text && card) text = cleanDescription(withoutLegalSuffix(raw));
  }
  // Bank references after the name ("DOCTO 1234567", "CONTR 123456789") are not part of it.
  text = text.replace(/\b(DOCTO|DOC|CONTR|CONTRATO|COBRANCA REFERENTE|REFERENTE)\b.*$/, '').trim();
  return text.split(' ').filter((w) => w && !/^\d{3,}$/.test(w) && !/^\d+[A-Z]?$/.test(w) && !['BR', 'LTDA', 'SA', 'S', 'PARC'].includes(w));
}

interface Occurrence {
  id: string;
  date: Date;
  amount: number; // positive
  accountId: string;
  accountType: string;
  categoryId: string | null;
  categoryKey: string | null;
  description: string | null;
  name: string;
  /** Paid with a card (credit, or debit card purchase on the account). */
  card: boolean;
}

interface Candidate {
  fingerprint: string;
  name: string;
  pattern: string;
  direction: 'IN' | 'OUT';
  kind: RecurringKind;
  cadenceDays: number;
  expectedAmount: number;
  minAmount: number;
  maxAmount: number;
  lastAmount: number;
  previousAmount: number | null;
  priceChangedAt: Date | null;
  occurrences: Occurrence[];
  firstSeenAt: Date;
  lastSeenAt: Date;
  nextExpectedAt: Date;
  isActive: boolean;
  accountId: string;
  categoryId: string | null;
}

const median = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const monthsBetween = (a: string, b: string) => {
  const [ya, ma] = a.split('-').map(Number);
  const [yb, mb] = b.split('-').map(Number);
  return (yb - ya) * 12 + (mb - ma) + 1;
};

/** Same day next month (clamped to the month's length). */
function nextMonthlyDate(last: Date, day: number): Date {
  const next = addMonths(utcDate(parts(last).year, parts(last).month, 1), 1);
  const { year, month } = parts(next);
  return utcDate(year, month, Math.min(day, daysInMonth(year, month)));
}

function title(occ: Occurrence[], key: string): string {
  const name = occ[occ.length - 1].name;
  return (name.length >= 3 ? name : key).slice(0, 120);
}

/** Finds series in a list of movements of one counterparty and direction. */
export function analyse(key: string, direction: 'IN' | 'OUT', occ: Occurrence[], now: Date): Candidate | null {
  if (occ.length < 2) return null;
  occ.sort((a, b) => a.date.getTime() - b.date.getTime());
  const first = occ[0];
  const last = occ[occ.length - 1];
  const amounts = occ.map((o) => o.amount);
  const base = {
    fingerprint: `${direction}|${key}`.slice(0, 200),
    name: title(occ, key),
    pattern: key,
    direction,
    occurrences: occ,
    firstSeenAt: first.date,
    lastSeenAt: last.date,
    accountId: last.accountId,
    categoryId: last.categoryId,
    lastAmount: last.amount,
  };

  // Yearly: two or more charges ~1 year apart with (almost) the same amount.
  if (occ.length <= 3) {
    const gaps = occ.slice(1).map((o, i) => (o.date.getTime() - occ[i].date.getTime()) / DAY);
    if (gaps.every((g) => g >= 340 && g <= 390) && Math.max(...amounts) <= Math.min(...amounts) * 1.15) {
      return {
        ...base,
        kind: direction === 'IN' ? 'INCOME' : 'SUBSCRIPTION',
        cadenceDays: 365,
        expectedAmount: last.amount,
        minAmount: Math.min(...amounts),
        maxAmount: Math.max(...amounts),
        previousAmount: null,
        priceChangedAt: null,
        nextExpectedAt: addMonths(last.date, 12),
        isActive: (now.getTime() - last.date.getTime()) / DAY <= 400,
      };
    }
  }

  // Monthly.
  const byMonth = new Map<string, Occurrence[]>();
  for (const o of occ) {
    const m = monthKey(o.date);
    if (!byMonth.has(m)) byMonth.set(m, []);
    byMonth.get(m)!.push(o);
  }
  const months = [...byMonth.keys()].sort();
  if (months.length < 3) return null;
  const span = monthsBetween(months[0], months[months.length - 1]);
  if (months.length / span < 0.6) return null; // too irregular
  const perMonth = occ.length / months.length;
  if (perMonth > (direction === 'IN' ? 2.5 : 1.4)) return null; // habitual spending, not a series
  const monthly = months.map((m) => byMonth.get(m)!.reduce((s, o) => s + o.amount, 0));
  const recent = monthly.slice(-3);
  const expected = median(recent);
  const stable = monthly.filter((v) => Math.abs(v - expected) <= Math.max(expected * 0.35, 1)).length / monthly.length;
  if (stable < 0.6) return null;

  const days = occ.map((o) => parts(o.date).day);
  const day = Math.round(median(days));
  const spread = Math.max(...amounts) / Math.max(Math.min(...amounts), 0.01);
  // Subscription: charged on the card (or a digital service), about the same amount every time.
  const subscriptionLike = last.card || last.categoryKey === 'DIGITAL_SERVICES';
  const kind: RecurringKind = direction === 'IN' ? 'INCOME' : subscriptionLike && spread <= 1.6 ? 'SUBSCRIPTION' : 'BILL';

  // Price change: the last charge differs from the previous ones, which were equal.
  let previousAmount: number | null = null;
  let priceChangedAt: Date | null = null;
  if (kind === 'SUBSCRIPTION' && occ.length >= 3) {
    const prev = occ[occ.length - 2].amount;
    const prev2 = occ[occ.length - 3].amount;
    if (Math.abs(prev - prev2) <= 0.01 && Math.abs(last.amount - prev) > Math.max(prev * 0.02, 0.5)) {
      previousAmount = prev;
      priceChangedAt = last.date;
    } else {
      // Keep the most recent change found earlier in the history.
      for (let i = occ.length - 1; i >= 2; i -= 1) {
        const a = occ[i].amount;
        const b = occ[i - 1].amount;
        if (Math.abs(a - b) > Math.max(b * 0.02, 0.5) && Math.abs(b - occ[i - 2].amount) <= 0.01 && occ.slice(i).every((o) => Math.abs(o.amount - a) <= 0.01)) {
          previousAmount = b;
          priceChangedAt = occ[i].date;
          break;
        }
      }
    }
  }

  return {
    ...base,
    kind,
    cadenceDays: 30,
    expectedAmount: kind === 'SUBSCRIPTION' ? last.amount : Math.round(expected * 100) / 100,
    minAmount: Math.min(...monthly),
    maxAmount: Math.max(...monthly),
    previousAmount,
    priceChangedAt,
    nextExpectedAt: nextMonthlyDate(last.date, day),
    isActive: (now.getTime() - last.date.getTime()) / DAY <= 45,
  };
}

const SALARY_WORDS = /\b(SALARIO|C SAL|FOLHA|PROVENTOS|ADIANTAMENTO|VENCIMENTOS)\b/;

/** Salary-like income: the bank says it is salary (category or description). */
const salaryLike = (occ: Occurrence[]) => occ.some((o) => o.categoryKey === 'SALARY' || SALARY_WORDS.test(normalizeText(o.description)));

/**
 * Salary paid in parts (e.g. advance on the 20th and the rest on the 5th): occurrences are split
 * by day of the month (days up to 5 apart are the same part) and each part becomes a monthly
 * series. Being salary, 2 months of history are enough.
 */
export function analyseSalary(key: string, occ: Occurrence[], now: Date): Candidate[] {
  if (occ.length < 2 || !salaryLike(occ)) return [];
  occ.sort((a, b) => a.date.getTime() - b.date.getTime());
  const months = new Set(occ.map((o) => monthKey(o.date)));
  const last = occ[occ.length - 1];
  if (months.size < 2 || (now.getTime() - last.date.getTime()) / DAY > 45) return [];

  const byDay = [...occ].sort((a, b) => parts(a.date).day - parts(b.date).day);
  const slots: Occurrence[][] = [];
  for (const o of byDay) {
    const slot = slots[slots.length - 1];
    if (slot && parts(o.date).day - parts(slot[slot.length - 1].date).day <= 5) slot.push(o);
    else slots.push([o]);
  }
  // A part that showed up only once long ago is not a pattern.
  const parts_ = slots.filter((s) => s.length >= 2 || (now.getTime() - s[0].date.getTime()) / DAY <= 45);
  if (!parts_.length || parts_.length > 3) return [];
  const split = parts_.length > 1;

  return parts_.map((slot) => {
    slot.sort((a, b) => a.date.getTime() - b.date.getTime());
    const amounts = slot.map((o) => o.amount);
    const recent = amounts.slice(-3);
    const day = Math.round(median(slot.map((o) => parts(o.date).day)));
    const lastOcc = slot[slot.length - 1];
    return {
      fingerprint: `IN|${key}${split ? `|D${day}` : ''}`.slice(0, 200),
      name: split ? `Salário (dia ${day})` : 'Salário',
      pattern: key,
      direction: 'IN' as const,
      kind: 'INCOME' as const,
      cadenceDays: 30,
      expectedAmount: Math.round(median(recent) * 100) / 100,
      minAmount: Math.min(...amounts),
      maxAmount: Math.max(...amounts),
      lastAmount: lastOcc.amount,
      previousAmount: null,
      priceChangedAt: null,
      occurrences: slot,
      firstSeenAt: slot[0].date,
      lastSeenAt: lastOcc.date,
      nextExpectedAt: nextMonthlyDate(lastOcc.date, day),
      isActive: (now.getTime() - lastOcc.date.getTime()) / DAY <= 45,
      accountId: lastOcc.accountId,
      categoryId: lastOcc.categoryId,
    };
  });
}

export interface DetectCounters {
  found: number;
  created: number;
  updated: number;
  deactivated: number;
}

/** Re-detects every series from the stored history. Idempotent. */
export async function detectRecurring(db: Db, now = today()): Promise<DetectCounters> {
  const counters: DetectCounters = { found: 0, created: 0, updated: 0, deactivated: 0 };
  const financings = await db.manualAsset.findMany({ where: { paymentPattern: { not: null } }, select: { paymentPattern: true } });
  const financingPatterns = financings.map((f) => normalizeText(f.paymentPattern)).filter(Boolean);

  const rows = await db.transaction.findMany({
    where: {
      deletedAt: null,
      status: { not: 'SCHEDULED' },
      // Refunds into a bank account (e.g. someone paying back a loan installment every month)
      // are money coming in too; card refunds are purchase reversals and stay out.
      OR: [{ nature: { in: ['EXPENSE', 'INCOME'] } }, { nature: 'REFUND', amount: { gt: 0 }, account: { type: { not: 'CREDIT' } } }],
      date: { gte: addDays(now, -LOOKBACK_DAYS), lte: now },
      AND: [{ OR: [{ totalInstallments: null }, { totalInstallments: { lte: 1 } }] }],
    },
    select: {
      nature: true,
      id: true,
      date: true,
      amount: true,
      description: true,
      providerDescription: true,
      merchantName: true,
      counterpartyName: true,
      accountId: true,
      categoryId: true,
      category: { select: { key: true } },
      account: { select: { type: true } },
    },
  });

  const groups = new Map<string, { key: string; direction: 'IN' | 'OUT'; occ: Occurrence[] }>();
  for (const r of rows) {
    const text = ` ${normalizeText(r.providerDescription ?? r.description)} `;
    if (financingPatterns.some((p) => text.includes(` ${p}`))) continue;
    const base = counterpartyKey(r);
    if (base.length < 3) continue;
    const direction = r.amount.isNegative() ? 'OUT' : 'IN';
    // A reimbursement is tracked per account: each one pays back a different debt.
    const key = r.nature === 'REFUND' ? `${base} REEMB ${r.accountId.slice(0, 8)}` : base;
    const g = `${direction}|${key}`;
    if (!groups.has(g)) groups.set(g, { key, direction, occ: [] });
    groups.get(g)!.occ.push({
      id: r.id,
      date: r.date,
      amount: num(r.amount.abs()),
      accountId: r.accountId,
      accountType: r.account.type,
      categoryId: r.categoryId,
      categoryKey: r.category?.key ?? null,
      description: r.description,
      name: r.nature === 'REFUND' ? `Reembolso · ${counterpartyName(r)}` : counterpartyName(r),
      card: r.account.type === 'CREDIT' || /^COMPRA\b/.test(normalizeText(r.providerDescription ?? r.description)),
    });
  }

  const existing = new Map((await db.recurringSeries.findMany()).map((s) => [s.fingerprint, s]));
  const seen = new Set<string>();
  const candidates: Candidate[] = [];
  for (const { key, direction, occ } of groups.values()) {
    const c = analyse(key, direction, [...occ], now);
    // Salary paid in parts stays split; a brand-new salary (2 months) is found only here.
    const salary = direction === 'IN' ? analyseSalary(key, [...occ], now) : [];
    if (salary.length > 1 || (salary.length && (!c || !c.isActive))) candidates.push(...salary);
    else if (c) candidates.push(c);
  }

  for (const c of candidates) {
    counters.found += 1;
    seen.add(c.fingerprint);
    const data = {
      pattern: c.pattern,
      direction: c.direction,
      kind: c.kind,
      accountId: c.accountId,
      categoryId: c.categoryId,
      cadenceDays: c.cadenceDays,
      expectedAmount: dec(c.expectedAmount),
      minAmount: dec(c.minAmount),
      maxAmount: dec(c.maxAmount),
      lastAmount: dec(c.lastAmount),
      previousAmount: c.previousAmount !== null ? dec(c.previousAmount) : null,
      priceChangedAt: c.priceChangedAt,
      occurrences: c.occurrences.length,
      firstSeenAt: c.firstSeenAt,
      lastSeenAt: c.lastSeenAt,
      nextExpectedAt: c.nextExpectedAt,
      isActive: c.isActive,
    };
    const current = existing.get(c.fingerprint);
    let series: RecurringSeries;
    if (current) {
      // Name and status are the owner's once they acted on the series; until then they follow the history.
      series = await db.recurringSeries.update({ where: { id: current.id }, data: current.status === 'SUGGESTED' ? { ...data, name: c.name } : data });
      counters.updated += 1;
    } else {
      series = await db.recurringSeries.create({ data: { ...data, fingerprint: c.fingerprint, name: c.name } });
      counters.created += 1;
    }
    const ids = c.occurrences.map((o) => o.id);
    await db.transaction.updateMany({ where: { recurringSeriesId: series.id, id: { notIn: ids } }, data: { recurringSeriesId: null } });
    await db.transaction.updateMany({ where: { id: { in: ids } }, data: { recurringSeriesId: series.id } });
  }

  // Series no longer found (history changed): dropped if the owner never acted on them,
  // otherwise kept (inactive) with their decision.
  for (const s of existing.values()) {
    if (seen.has(s.fingerprint)) continue;
    if (s.status === 'SUGGESTED') {
      await db.recurringSeries.delete({ where: { id: s.id } });
      counters.deactivated += 1;
    } else if (s.isActive) {
      await db.recurringSeries.update({ where: { id: s.id }, data: { isActive: false } });
      counters.deactivated += 1;
    }
  }
  return counters;
}

export const seriesToApi = (s: RecurringSeries & { category?: { key: string | null; id: string } | null }) => ({
  id: s.id,
  name: s.name,
  pattern: s.pattern,
  direction: s.direction,
  kind: s.kind,
  status: s.status,
  accountId: s.accountId,
  cadence: s.cadenceDays >= 360 ? ('YEARLY' as const) : ('MONTHLY' as const),
  expectedAmount: num(s.expectedAmount),
  minAmount: num(s.minAmount),
  maxAmount: num(s.maxAmount),
  lastAmount: num(s.lastAmount),
  previousAmount: s.previousAmount !== null ? num(s.previousAmount) : null,
  priceChangedAt: s.priceChangedAt ? toYmd(s.priceChangedAt) : null,
  occurrences: s.occurrences,
  firstSeenAt: toYmd(s.firstSeenAt),
  lastSeenAt: toYmd(s.lastSeenAt),
  nextExpectedAt: s.nextExpectedAt ? toYmd(s.nextExpectedAt) : null,
  isActive: s.isActive,
  monthlyAmount: num(dec(s.expectedAmount).mul(s.cadenceDays >= 360 ? 1 / 12 : 1)),
});
