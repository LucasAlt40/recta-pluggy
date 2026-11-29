/**
 * Turns a Pluggy transaction into ledger terms: signed amount, nature, category, calendar date.
 * Rules follow what the banks send through Open Finance and favor safe defaults: when in
 * doubt a movement is income/expense, never silently dropped from reports.
 */
import { createHash } from 'node:crypto';
import type { TransactionNature } from '../generated/prisma/client.js';
import { parseYmd } from '../ledger/dates.js';
import type { PluggyTransaction } from '../pluggy/types.js';

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** Documents are compared only as hashes of their digits. */
export const documentHash = (value?: string | null): string | null => {
  const digits = value?.replace(/\D/g, '') ?? '';
  return digits.length >= 11 ? sha256(digits) : null;
};

/** Calendar date in Brazil for a Pluggy ISO timestamp (UTC). */
export function calendarDateOf(iso: string, timeZone = 'America/Sao_Paulo'): Date {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return parseYmd(iso);
  // Exactly midnight UTC means "just a date" (bills' due/closing dates come like this);
  // converting it to Brazil time would move it to the previous day.
  if (/T00:00:00(\.0+)?Z$/.test(iso)) return parseYmd(iso.slice(0, 10));
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
  return parseYmd(ymd);
}

/**
 * Signed amount from the owner's point of view (money out / card purchase = negative).
 * Pluggy's sign differs between bank and card accounts, but DEBIT/CREDIT does not.
 */
export function signedAmount(t: Pick<PluggyTransaction, 'amount' | 'type'>): number {
  const abs = Math.abs(t.amount);
  return t.type === 'DEBIT' ? -abs : abs;
}

const BILL_PAYMENT_CATEGORIES = new Set(['Credit card payment']);
/** Money moving between the owner's own accounts or into/out of the owner's investments. */
const INTERNAL_CATEGORIES = new Set(['Same person transfer', 'Transfer - Internal', 'Automatic investment', 'Mutual funds', 'Investments']);

/**
 * Bump when classification rules change: it is part of the content hash, so the next sync
 * re-classifies stored rows (fields the owner edited stay locked).
 */
export const CLASSIFIER_VERSION = 5; // 5: transfers to/from the owner's own name
const INVESTMENT_MOVES = new Set(['RESGATE_APLIC_FINANCEIRA', 'APLICACAO_FINANCEIRA']);

/**
 * Card credits that are payments even when the bank does not tag them as PAGAMENTO_FATURA
 * (seen in practice: Itaú "PAGAMENTO COM SALDO" as OUTROS/Transfers, Bradesco
 * "PAGTO ANTECIPADO PIX" as PAGAMENTO/Shopping). Reversals and cancellations stay refunds.
 */
export function looksLikeCardPayment(description?: string | null): boolean {
  const d = (description ?? '').normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().trim();
  if (/REVERS|CANCEL|ESTORNO|DEVOLU/.test(d)) return false;
  return /^(PAGTO|PGTO|PAGAMENTO|PAG\b|PAG FATURA)/.test(d);
}

export interface ClassifyInput {
  accountType: 'CHECKING' | 'SAVINGS' | 'CREDIT' | 'CASH' | 'INVESTMENT';
  tx: PluggyTransaction;
  /** Hash of the counterparty document (payer for money in, receiver for money out). */
  counterpartyDocHash: string | null;
  ownerDocHashes: Set<string>;
  /** Owner's name as the banks report it (normalized), to spot Pix between own accounts. */
  ownerNames?: string[];
}

const normalizeName = (v: string | null | undefined) =>
  (v ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();

/** "JOAO EXEMPLO SILVA SOUZA" → "JOAO EXEMPLO SILVA": banks cut long names. */
export function ownerNameKey(name: string | null | undefined): string | null {
  const words = normalizeName(name).split(' ').filter((w) => w.length >= 2);
  return words.length >= 2 ? words.slice(0, 3).join(' ') : null;
}

/** True when the text names the owner (first three names, in order). Companies ("J. E SILVA ... LTDA") do not match. */
export function mentionsOwner(text: string | null | undefined, ownerNames: string[] = []): boolean {
  const t = ` ${normalizeName(text)} `;
  return ownerNames.some((n) => n && t.includes(` ${n} `));
}

export function natureOf({ accountType, tx, counterpartyDocHash, ownerDocHashes, ownerNames }: ClassifyInput): TransactionNature {
  const amount = signedAmount(tx);
  const category = tx.category ?? '';
  const op = tx.operationType ?? '';
  const isBillPayment = op === 'PAGAMENTO_FATURA' || BILL_PAYMENT_CATEGORIES.has(category);

  if (accountType === 'CREDIT') {
    if (amount < 0) return 'EXPENSE';
    return isBillPayment || looksLikeCardPayment(tx.description) ? 'CARD_BILL_PAYMENT' : 'REFUND';
  }
  if (isBillPayment && amount < 0) return 'CARD_BILL_PAYMENT';
  // Digital banks list the bill payment as "Pagamento de fatura" under Transfers (Nubank, PicPay).
  if (amount < 0 && /^PAGAMENTO DE FATURA\b/i.test((tx.description ?? '').trim())) return 'CARD_BILL_PAYMENT';
  if (INTERNAL_CATEGORIES.has(category) || INVESTMENT_MOVES.has(op)) return 'INTERNAL_TRANSFER';
  if (counterpartyDocHash && ownerDocHashes.has(counterpartyDocHash)) return 'INTERNAL_TRANSFER';
  // Pix to/from the owner's own name (accounts at other banks, or the bank sent no document).
  const party = amount < 0 ? tx.paymentData?.receiver?.name : tx.paymentData?.payer?.name;
  const isTransfer = /transfer|pix|ted|doc/i.test(category) || /\b(PIX|TED|TRANSF)/i.test(tx.description ?? '');
  if (isTransfer && (mentionsOwner(party, ownerNames) || mentionsOwner(tx.description, ownerNames))) return 'INTERNAL_TRANSFER';
  return amount >= 0 ? 'INCOME' : 'EXPENSE';
}

/** Pluggy category → Recta system category key, per direction. Unknown → none (uncategorized). */
const EXPENSE_MAP: Record<string, string> = {
  Groceries: 'GROCERIES',
  Shopping: 'SHOPPING',
  'Online shopping': 'ONLINE_SHOPPING',
  'Office supplies': 'SHOPPING',
  Electronics: 'SHOPPING',
  'Sports goods': 'SHOPPING',
  Houseware: 'HOUSING',
  Housing: 'HOUSING',
  Rent: 'HOUSING',
  'Digital services': 'DIGITAL_SERVICES',
  'Video streaming': 'SUBSCRIPTIONS',
  'Music streaming': 'SUBSCRIPTIONS',
  Gaming: 'ENTERTAINMENT',
  Leisure: 'ENTERTAINMENT',
  Tickets: 'ENTERTAINMENT',
  'Cinema, theater and concerts': 'ENTERTAINMENT',
  'Food delivery': 'FOOD_DELIVERY',
  'Eating out': 'RESTAURANT',
  'Food and drinks': 'FOOD',
  Clothing: 'CLOTHING',
  'Tax on financial operations': 'TAXES',
  'Income taxes': 'TAXES',
  Taxes: 'TAXES',
  'Vehicle ownership taxes and fees': 'TAXES',
  'Bank fees': 'BANK_FEES',
  'Account fees': 'BANK_FEES',
  'Credit card fees': 'BANK_FEES',
  'Interests charged': 'BANK_FEES',
  'Gas stations': 'FUEL',
  'Tolls and in vehicle payment': 'TRANSPORTATION',
  Parking: 'TRANSPORTATION',
  'Taxi and ride-hailing': 'TRANSPORTATION',
  'Public transportation': 'TRANSPORTATION',
  Automotive: 'TRANSPORTATION',
  'Vehicle maintenance': 'TRANSPORTATION',
  Transportation: 'TRANSPORTATION',
  'Airport and airlines': 'TRAVEL',
  Travel: 'TRAVEL',
  Accommodation: 'TRAVEL',
  'Loans and financing': 'LOANS',
  Financing: 'LOANS',
  Loans: 'LOANS',
  Insurance: 'INSURANCE',
  'Life insurance': 'INSURANCE',
  'Kids and toys': 'SHOPPING',
  Optometry: 'HEALTHCARE',
  Healthcare: 'HEALTHCARE',
  Dentist: 'HEALTHCARE',
  Hospital: 'HEALTHCARE',
  Pharmacy: 'PHARMACY',
  Telecommunications: 'UTILITIES',
  Internet: 'UTILITIES',
  Electricity: 'UTILITIES',
  Water: 'UTILITIES',
  Utilities: 'UTILITIES',
  Bookstore: 'EDUCATION',
  Education: 'EDUCATION',
  'Pet supplies and vet': 'PETS',
  Services: 'OTHER_EXPENSES',
  Donations: 'OTHER_EXPENSES',
  'Transfer - PIX': 'TRANSFERS_OUT',
  Transfers: 'TRANSFERS_OUT',
  'Transfer - Bank Slip': 'TRANSFERS_OUT',
  'Transfer - Cash': 'TRANSFERS_OUT',
  'Transfer - Foreign Exchange': 'TRANSFERS_OUT',
};

const INCOME_MAP: Record<string, string> = {
  Salary: 'SALARY',
  Pension: 'SALARY',
  'Proceeds interests and dividends': 'INVESTMENTS',
  Cashback: 'OTHER_INCOME',
  'Transfer - PIX': 'TRANSFERS_IN',
  Transfers: 'TRANSFERS_IN',
  'Transfer - Bank Slip': 'TRANSFERS_IN',
  'Transfer - Cash': 'TRANSFERS_IN',
  'Transfer - Foreign Exchange': 'TRANSFERS_IN',
};

/** System category key for a classified transaction, or null. Refunds keep the expense category. */
/** When the bank sends no category: a few unambiguous words of the description. */
const DESCRIPTION_HINTS: Array<[RegExp, string]> = [
  [/\b(TARIFA|TARF|TAR PACOTE|TAR MSG|ANUIDADE|MENSALIDADE PACOTE)\b/, 'BANK_FEES'],
  [/\bJUROS\b/, 'BANK_FEES'],
  [/\bI ?O ?F\b/, 'TAXES'],
  [/\bSEGURO\b/, 'INSURANCE'],
];

export function categoryKeyOf(nature: TransactionNature, providerCategory: string | null | undefined, description?: string | null): string | null {
  const fromDescription = () => {
    if (nature !== 'EXPENSE' || !description) return null;
    const d = description.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ');
    return DESCRIPTION_HINTS.find(([re]) => re.test(d))?.[1] ?? null;
  };
  if (!providerCategory) return fromDescription();
  if (nature === 'INCOME') return INCOME_MAP[providerCategory] ?? 'OTHER_INCOME';
  if (nature === 'EXPENSE' || nature === 'REFUND') return EXPENSE_MAP[providerCategory] ?? fromDescription();
  return null;
}

/** Counterparty of a movement: who received money out, or who sent money in. */
export function counterpartyOf(tx: PluggyTransaction): { name: string | null; docHash: string | null } {
  const party = signedAmount(tx) < 0 ? tx.paymentData?.receiver : tx.paymentData?.payer;
  return {
    name: party?.name?.slice(0, 120) ?? tx.merchant?.businessName?.slice(0, 120) ?? tx.merchant?.name?.slice(0, 120) ?? null,
    docHash: documentHash(party?.documentNumber?.value ?? null),
  };
}

/** Hash of the provider fields Recta stores, to skip unchanged rows cheaply. */
export function contentHashOf(tx: PluggyTransaction): string {
  return sha256(
    JSON.stringify([
      CLASSIFIER_VERSION,
      tx.description,
      tx.amount,
      tx.type,
      tx.date,
      tx.status,
      tx.category,
      tx.operationType,
      tx.paymentData?.paymentMethod,
      tx.creditCardMetadata?.installmentNumber,
      tx.creditCardMetadata?.totalInstallments,
      tx.creditCardMetadata?.billId,
      tx.merchant?.name,
    ]),
  );
}
