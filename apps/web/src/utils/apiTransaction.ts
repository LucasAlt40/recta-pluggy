import type { Transaction } from '../types';
import { CategoryName, TransactionType, getCategoryDisplayName, type CustomCategoryInfo } from '../lib/enums';
import { parseDateFromAPI } from './format';

/** A transaction as `GET /api/transactions` (and the card invoice) sends it. */
export interface ApiTransaction {
  id: string;
  description: string;
  amount: number | string;
  categoryName?: string | null;
  type?: string;
  date: string | Date;
  paid: boolean;
  accountId?: string;
  fromAccountId?: string | null;
  toAccountId?: string | null;
  recurringTransactionId?: string | null;
  installmentId?: string | null;
  installmentNumber?: number | null;
  totalInstallments?: number | null;
  notes?: string | null;
  isBillPayment?: boolean;
  nature?: string;
  source?: string;
  status?: string;
  providerCategory?: string | null;
  categorySource?: Transaction['categorySource'];
  ruleId?: string | null;
  displayName?: string;
  suggestedPattern?: string | null;
  signedAmount?: number;
  isFamily?: boolean;
}

const API_TYPES = new Set<string>([TransactionType.INCOME, TransactionType.EXPENSE, TransactionType.TRANSFER]);

/**
 * Converts an API transaction to the web app's shape (one place for every screen).
 * Returns null when the date cannot be read.
 */
export function fromApiTransaction(
  t: ApiTransaction,
  translations: Record<string, string>,
  customCategories?: CustomCategoryInfo[],
): Transaction | null {
  let date: Date;
  try {
    date = parseDateFromAPI(t.date);
  } catch {
    return null;
  }
  if (isNaN(date.getTime())) return null;

  const type = t.type && API_TYPES.has(t.type) ? (t.type as TransactionType) : TransactionType.EXPENSE;
  const categoryName = t.categoryName || (type === TransactionType.TRANSFER ? CategoryName.TRANSFER : '');
  return {
    id: t.id,
    description: t.description,
    amount: typeof t.amount === 'string' ? parseFloat(t.amount) : Number(t.amount),
    type,
    category: categoryName ? getCategoryDisplayName(categoryName, translations, customCategories) : '',
    categoryName: categoryName || undefined,
    date,
    paid: t.paid,
    accountId: t.accountId,
    fromAccountId: t.fromAccountId ?? undefined,
    toAccountId: t.toAccountId ?? undefined,
    recurringTransactionId: t.recurringTransactionId ?? undefined,
    installmentId: t.installmentId ?? undefined,
    installmentNumber: t.installmentNumber ?? undefined,
    totalInstallments: t.totalInstallments ?? undefined,
    notes: t.notes ?? undefined,
    isBillPayment: t.isBillPayment,
    nature: t.nature,
    source: t.source,
    status: t.status,
    providerCategory: t.providerCategory ?? undefined,
    categorySource: t.categorySource ?? null,
    ruleId: t.ruleId ?? null,
    displayName: t.displayName,
    suggestedPattern: t.suggestedPattern ?? null,
    signedAmount: t.signedAmount,
    apiCategoryName: t.categoryName ?? undefined,
    isFamily: t.isFamily ?? false,
  };
}

export const isTransaction = (t: Transaction | null): t is Transaction => t !== null;
