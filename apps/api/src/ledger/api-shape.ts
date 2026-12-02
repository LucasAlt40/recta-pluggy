/**
 * Shapes the ledger for the current web app, which still speaks the pre-M2 contract:
 * positive `amount` + `type` (INCOME/EXPENSE/TRANSFER), `categoryName`, `paid`, and a
 * `householdId` on everything. New fields (nature, status, source, signedAmount, cardBillId)
 * ride along so the web app can move to them gradually.
 */
import { counterpartyKey, counterpartyName } from './recurring.js';
import type { Account, Prisma, Transaction } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';
import { categoryNameMap } from './categories.js';
import { num } from './money.js';
import { TRANSFER_NATURES } from './transactions.js';
import type { AccountBalance } from './balances.js';
import { withPending, type PendingEffects } from './pending.js';

type Db = Prisma.TransactionClient | typeof prisma;

/** The web app still keys everything by household; there is exactly one. */
export const HOUSEHOLD_ID = '00000000-0000-4000-8000-000000000001';
export const HOUSEHOLD = { id: HOUSEHOLD_ID, name: 'Pessoal', role: 'OWNER' as const };

export type ApiType = 'INCOME' | 'EXPENSE' | 'TRANSFER';

export function apiTypeOf(t: Pick<Transaction, 'nature' | 'amount'>): ApiType {
  switch (t.nature) {
    case 'INCOME':
      return 'INCOME';
    case 'EXPENSE':
      return 'EXPENSE';
    case 'REFUND':
      // A refund on a card reads as money in (it lowers the bill).
      return 'INCOME';
    default:
      return 'TRANSFER';
  }
}

export interface ApiContext {
  categories: Awaited<ReturnType<typeof categoryNameMap>>;
  links: Map<string, { outId: string; inId: string; fromAccountId: string; toAccountId: string }>;
}

/** Loads what is needed to shape a set of transactions (categories + transfer links). */
export async function apiContextFor(db: Db, transactions: Pick<Transaction, 'id' | 'nature'>[]): Promise<ApiContext> {
  const transferIds = transactions.filter((t) => TRANSFER_NATURES.includes(t.nature)).map((t) => t.id);
  const links = transferIds.length
    ? await db.transferLink.findMany({
        where: { OR: [{ outTransactionId: { in: transferIds } }, { inTransactionId: { in: transferIds } }] },
        include: { outTransaction: { select: { accountId: true } }, inTransaction: { select: { accountId: true } } },
      })
    : [];
  const map = new Map<string, { outId: string; inId: string; fromAccountId: string; toAccountId: string }>();
  for (const l of links) {
    const value = { outId: l.outTransactionId, inId: l.inTransactionId, fromAccountId: l.outTransaction.accountId, toAccountId: l.inTransaction.accountId };
    map.set(l.outTransactionId, value);
    map.set(l.inTransactionId, value);
  }
  return { categories: await categoryNameMap(db), links: map };
}

export function toApiTransaction(t: Transaction, ctx: ApiContext) {
  const link = ctx.links.get(t.id);
  const category = t.categoryId ? ctx.categories.get(t.categoryId) : undefined;
  return {
    id: t.id,
    householdId: HOUSEHOLD_ID,
    type: apiTypeOf(t),
    nature: t.nature,
    status: t.status,
    source: t.source,
    description: t.description ?? '',
    displayName: displayNameOf(t),
    // Text to start a rule from this transaction (Regras): the payee words of the bank description.
    suggestedPattern: t.source === 'PLUGGY' ? counterpartyKey({ description: t.providerDescription ?? t.description }).split(' ').slice(0, 2).join(' ') : null,
    notes: t.notes,
    amount: Math.abs(num(t.amount)),
    signedAmount: num(t.amount),
    categoryName: category?.name ?? null,
    accountId: t.accountId,
    fromAccountId: link?.fromAccountId ?? null,
    toAccountId: link?.toAccountId ?? null,
    transferId: link?.outId ?? null,
    transferDirection: link ? (link.outId === t.id ? 'OUT' : 'IN') : null,
    isBillPayment: t.nature === 'CARD_BILL_PAYMENT',
    providerCategory: t.providerCategory,
    merchantName: t.merchantName,
    counterpartyName: t.counterpartyName,
    operationType: t.operationType,
    cardLast4: t.cardLast4,
    purchaseDate: t.purchaseDate,
    userLockedFields: Array.isArray(t.userLockedFields) ? t.userLockedFields : [],
    refundOfId: t.refundOfId,
    isFamily: t.isFamily,
    categorySource: t.categorySource,
    ruleId: t.ruleId,
    date: t.date,
    paid: t.status !== 'SCHEDULED',
    cardBillId: t.cardBillId,
    recurringTransactionId: t.recurringRuleId,
    installmentId: t.installmentPlanId,
    installmentNumber: t.installmentNumber,
    totalInstallments: t.totalInstallments,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

export async function toApiTransactions(db: Db, transactions: Transaction[]) {
  const ctx = await apiContextFor(db, transactions);
  return transactions.map((t) => toApiTransaction(t, ctx));
}

export function toApiAccount(a: Account, b: AccountBalance, effects?: PendingEffects) {
  const pending = effects ? withPending(a, b, effects) : null;
  const balance = a.type === 'CREDIT' ? num(b.debt) : num(b.balance);
  return {
    id: a.id,
    householdId: HOUSEHOLD_ID,
    name: a.name,
    type: a.type,
    source: a.source,
    // Legacy trio kept equal: allocations no longer exist (cards: debt as a positive number).
    balance,
    totalBalance: balance,
    availableBalance: balance,
    allocatedBalance: 0,
    openingBalance: num(a.openingBalance),
    currency: a.currency,
    isActive: a.isActive,
    status: a.isActive ? 'ACTIVE' : 'INACTIVE',
    includeInNetWorth: a.includeInNetWorth,
    color: a.color,
    icon: a.icon,
    // A card sharing another card's line reports no limit of its own (it is counted once).
    creditLimit: a.creditLimit && !a.sharedLimitAccountId ? num(a.creditLimit) : null,
    totalLimit: a.creditLimit && !a.sharedLimitAccountId ? num(a.creditLimit) : null,
    sharedLimitAccountId: a.sharedLimitAccountId,
    familyCard: a.familyCard,
    providerBalanceAt: a.providerBalanceAt,
    dueDate: a.balanceDueDate,
    minimumPayment: a.minimumPayment ? num(a.minimumPayment) : null,
    availableLimit: b.availableLimit ? num(b.availableLimit) : null,
    // "With pending" numbers (M13). The bank's, above, never include them. Cards: expected debt.
    ...(pending && {
      pendingAmount: num(pending.pendingAmount),
      pendingCount: pending.pendingCount,
      expectedBalance: num(pending.expectedBalance),
      expectedAvailableLimit: pending.expectedAvailableLimit ? num(pending.expectedAvailableLimit) : null,
    }),
    dueDay: a.dueDay,
    closingDay: a.closingDay,
    bestDayOffset: a.bestDayOffset,
    linkedAccountId: a.linkedAccountId,
    isPersonal: false,
    accountOwnerId: null,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
  };
}

/**
 * Readable name for lists: the merchant/payee without bank prefixes, dates, document numbers or
 * the card's city ("PIX QR CODE ESTATICO - DES: PAGAEXEMPLO … DOCTO: 1234" → "Pagaexemplo Instituica").
 * Owner-edited descriptions and manual entries are shown as written.
 */
export function displayNameOf(t: Transaction): string {
  const raw = t.description ?? '';
  const locked = Array.isArray(t.userLockedFields) && (t.userLockedFields as string[]).includes('description');
  if (t.source !== 'PLUGGY' || locked) return raw;
  if (t.nature === 'CARD_BILL_PAYMENT') return 'Pagamento de fatura';
  if (t.nature === 'INTERNAL_TRANSFER' && /\b(PIX|TED|TRANSF|TRANSFER)/i.test(raw) && !t.merchantName) return 'Transferência entre suas contas';
  const name = counterpartyName(t);
  if (name.length < 3) return raw;
  const parcel = t.totalInstallments && t.totalInstallments > 1 ? ` (${t.installmentNumber ?? '?'}/${t.totalInstallments})` : '';
  return `${name}${parcel}`;
}
