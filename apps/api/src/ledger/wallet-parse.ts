/**
 * What the iPhone Shortcuts "Transação" automation sends, made safe to store.
 *
 * The Wallet amount arrives as text formatted for Brazil ("R$ 1.234,56", often with a non-breaking
 * space), and may be empty depending on the bank. There is no date: the Shortcut runs right at the
 * tap, so the time the call arrives is the time of the purchase.
 */
import { Prisma } from '../generated/prisma/client.js';

export type ParsedAmount =
  | { kind: 'empty' }
  | { kind: 'ok'; amount: Prisma.Decimal; currency: string } // positive, two decimals
  | { kind: 'invalid'; reason: string };

/** Symbols and codes the Wallet may put before the number; anything else that is not a number is refused. */
const CURRENCIES: Array<[RegExp, string]> = [
  [/^R\$/i, 'BRL'],
  [/^BRL/i, 'BRL'],
  [/^US\$/i, 'USD'],
  [/^USD/i, 'USD'],
  [/^U\$/i, 'USD'],
  [/^\$/, 'USD'],
  [/^€|^EUR/i, 'EUR'],
  [/^£|^GBP/i, 'GBP'],
];

/**
 * "R$ 1.234,56" → 1234.56. With a comma, dots group thousands. Without one, a dot followed by
 * one or two digits is the decimal point ("12.5", "12.50") and one followed by three groups
 * thousands ("1.234"). A plain number (if the Shortcut sends a Number field) is taken as is.
 */
export function parseWalletAmount(value: unknown): ParsedAmount {
  if (value === null || value === undefined) return { kind: 'empty' };
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { kind: 'invalid', reason: 'not a number' };
    return finish(new Prisma.Decimal(value), 'BRL', false);
  }
  if (typeof value !== 'string') return { kind: 'invalid', reason: 'not text' };

  // Non-breaking and narrow spaces come from the iOS currency format.
  let text = value.replace(/[\s  ]+/g, '').trim();
  if (!text) return { kind: 'empty' };

  let negative = false;
  if (/^[-−]/.test(text)) {
    negative = true;
    text = text.slice(1);
  }
  let currency = 'BRL';
  let explicit = false;
  for (const [symbol, code] of CURRENCIES) {
    const match = symbol.exec(text);
    if (match) {
      currency = code;
      explicit = true;
      text = text.slice(match[0].length);
      break;
    }
  }
  // "R$ -10,00"
  if (!negative && /^[-−]/.test(text)) {
    negative = true;
    text = text.slice(1);
  }
  if (!explicit) {
    // Some formats put the code after the number ("10,00 BRL").
    const suffix = /(BRL|USD|EUR|GBP)$/i.exec(text);
    if (suffix) {
      currency = suffix[1].toUpperCase();
      text = text.slice(0, -suffix[1].length);
    }
  }

  let normalized: string;
  if (/^\d{1,3}(\.\d{3})*(,\d{1,2})?$/.test(text) || /^\d+(,\d{1,2})?$/.test(text)) {
    normalized = text.replace(/\./g, '').replace(',', '.');
  } else if (/^\d+\.\d{1,2}$/.test(text)) {
    normalized = text;
  } else {
    return { kind: 'invalid', reason: `unreadable amount "${value.slice(0, 40)}"` };
  }
  return finish(new Prisma.Decimal(normalized), currency, negative);
}

function finish(amount: Prisma.Decimal, currency: string, negative: boolean): ParsedAmount {
  if (negative || amount.isNegative()) return { kind: 'invalid', reason: 'negative amount (refunds are not sent by the Wallet)' };
  const rounded = amount.toDecimalPlaces(2);
  if (rounded.lte(0)) return { kind: 'invalid', reason: 'amount is zero' };
  if (rounded.gte(1e9)) return { kind: 'invalid', reason: 'amount is too large' };
  return { kind: 'ok', amount: rounded, currency };
}

/** Calendar day of a moment in Brazil, as the ledger stores dates (UTC midnight). */
export function brazilDay(moment: Date): Date {
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(moment);
  return new Date(`${ymd}T00:00:00.000Z`);
}

/** Text fields: trimmed, without control characters, at most `max` characters; empty → null. */
export function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, max) : null;
}
