/**
 * Calendar dates (no time, no time zone).
 *
 * Postgres DATE columns come back from Prisma as JS Dates at UTC midnight, and Prisma writes
 * a Date using its UTC calendar day. So inside the ledger a calendar date is always a Date at
 * UTC midnight, and "YYYY-MM-DD" strings are the boundary format. Never use local-time
 * constructors (new Date(y, m, d)) here: that is what made a purchase on the closing day land
 * in two bills before M2.
 */

export type Ymd = string; // "YYYY-MM-DD"

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseYmd(value: string): Date {
  const match = YMD.exec(value.slice(0, 10));
  if (!match) throw new Error(`Invalid date: ${value}`);
  return utcDate(Number(match[1]), Number(match[2]), Number(match[3]));
}

/** UTC-midnight date. `month` is 1-12. Days past the end of the month are clamped. */
export function utcDate(year: number, month: number, day: number): Date {
  const normalizedYear = year + Math.floor((month - 1) / 12);
  const normalizedMonth = ((((month - 1) % 12) + 12) % 12) + 1;
  const last = daysInMonth(normalizedYear, normalizedMonth);
  return new Date(Date.UTC(normalizedYear, normalizedMonth - 1, Math.min(day, last)));
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function toYmd(date: Date): Ymd {
  return date.toISOString().slice(0, 10);
}

export function parts(date: Date): { year: number; month: number; day: number } {
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

/** Same day `n` months later, clamped to the month's last day (31/01 + 1 month = 28/02). */
export function addMonths(date: Date, n: number): Date {
  const { year, month, day } = parts(date);
  return utcDate(year, month + n, day);
}

export function addDays(date: Date, n: number): Date {
  return new Date(date.getTime() + n * 86_400_000);
}

/** "YYYY-MM" → first and last day of the month. */
export function monthRange(month: string): { start: Date; end: Date } {
  const [year, m] = month.split('-').map(Number);
  return { start: utcDate(year, m, 1), end: utcDate(year, m, daysInMonth(year, m)) };
}

export function monthKey(date: Date): string {
  return toYmd(date).slice(0, 7);
}

export function shiftMonthKey(month: string, n: number): string {
  const [year, m] = month.split('-').map(Number);
  return monthKey(utcDate(year, m + n, 1));
}

/** Today's calendar date in Brazil (America/Sao_Paulo), as a UTC-midnight Date. */
export function today(timeZone = 'America/Sao_Paulo'): Date {
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return parseYmd(ymd);
}

/** Accepts "YYYY-MM-DD", an ISO string or a Date and returns the calendar date. */
export function toCalendarDate(value: string | Date): Date {
  if (value instanceof Date) return parseYmd(toYmd(value));
  return parseYmd(value);
}
