import type { Account, Prisma, Transaction, TransactionNature, TransactionStatus } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';
import { BadRequestError, NotFoundError } from '../shared/errors/index.js';
import { audit, changes } from './audit.js';
import { billToPayOn, billTotals, billWindowForMonth, ensureBill, ensureBillForDate } from './bills.js';
import { requireCategoryByName } from './categories.js';
import { addMonths, today } from './dates.js';
import { lockTransactionRow } from './lock.js';
import { isFamilyCardRow } from './rules.js';
import { dec, splitInstallments, type Money } from './money.js';

type Db = Prisma.TransactionClient;

/** Natures that never count as income or expense. */
export const NON_PNL_NATURES: TransactionNature[] = ['INTERNAL_TRANSFER', 'CARD_BILL_PAYMENT', 'ADJUSTMENT', 'IGNORED'];
export const TRANSFER_NATURES: TransactionNature[] = ['INTERNAL_TRANSFER', 'CARD_BILL_PAYMENT'];

export type Direction = 'INCOME' | 'EXPENSE';

/**
 * Nature and sign of a plain entry. On a card, "income" is a refund/credit on the bill.
 * `amount` comes in positive (as typed in the form) and is returned signed.
 */
export function classify(account: Pick<Account, 'type'>, direction: Direction, amount: Money): { nature: TransactionNature; amount: Money } {
  const positive = amount.abs();
  if (direction === 'INCOME') {
    return { nature: account.type === 'CREDIT' ? 'REFUND' : 'INCOME', amount: positive };
  }
  return { nature: 'EXPENSE', amount: positive.neg() };
}

async function requireAccount(db: Db, id: string): Promise<Account> {
  const account = await db.account.findUnique({ where: { id } });
  if (!account) throw new NotFoundError('Account');
  return account;
}

/**
 * Manual entries only go into manual accounts: an Open Finance account already gets every
 * movement from the bank, so a manual copy would count twice.
 */
async function requireManualAccount(db: Db, id: string): Promise<Account> {
  const account = await requireAccount(db, id);
  if (account.source === 'PLUGGY') {
    throw new BadRequestError('Esta conta vem do Open Finance: os lançamentos chegam pelo banco. Use uma conta manual.');
  }
  return account;
}

async function cardBillIdFor(db: Db, account: Account, date: Date): Promise<string | null> {
  if (account.type !== 'CREDIT') return null;
  return (await ensureBillForDate(db, account, date)).id;
}

// ---------------------------------------------------------------------------
// Plain entries (income, expense, card purchase/refund)
// ---------------------------------------------------------------------------

export interface EntryInput {
  accountId: string;
  direction?: Direction; // inferred from the category kind when missing
  categoryName?: string | null;
  amount: Money; // positive
  date: Date;
  description?: string | null;
  notes?: string | null;
  status?: TransactionStatus;
  recurringRuleId?: string | null;
  installmentPlanId?: string | null;
  installmentNumber?: number | null;
  totalInstallments?: number | null;
}

export async function createEntry(db: Db, input: EntryInput): Promise<Transaction> {
  if (dec(input.amount).isZero()) throw new BadRequestError('Amount cannot be zero');
  const account = await requireManualAccount(db, input.accountId);
  const category = input.categoryName ? await requireCategoryByName(db, input.categoryName) : null;
  const direction: Direction = input.direction ?? (category?.kind === 'INCOME' ? 'INCOME' : 'EXPENSE');
  const { nature, amount } = classify(account, direction, dec(input.amount));

  const transaction = await db.transaction.create({
    data: {
      accountId: account.id,
      date: input.date,
      amount,
      nature,
      status: input.status ?? 'POSTED',
      categoryId: category?.id ?? null,
      description: input.description ?? null,
      notes: input.notes ?? null,
      cardBillId: await cardBillIdFor(db, account, input.date),
      // Purchases typed on a family card start as Família (the owner can still mark them as theirs).
      isFamily: isFamilyCardRow(account.familyCard, nature),
      recurringRuleId: input.recurringRuleId ?? null,
      installmentPlanId: input.installmentPlanId ?? null,
      installmentNumber: input.installmentNumber ?? null,
      totalInstallments: input.totalInstallments ?? null,
    },
  });
  await audit(db, { entity: 'transaction', entityId: transaction.id, action: 'create', diff: transaction });
  return transaction;
}

/**
 * A card purchase in installments: one plan plus one transaction per installment, each in
 * the bill of its own month. Cents left over go to the first installment.
 */
export async function createInstallmentPurchase(
  db: Db,
  input: Omit<EntryInput, 'installmentPlanId' | 'installmentNumber' | 'totalInstallments'> & { installments: number },
): Promise<Transaction[]> {
  if (input.installments < 2) return [await createEntry(db, input)];
  const account = await requireAccount(db, input.accountId);
  const total = dec(input.amount).abs();
  const plan = await db.installmentPlan.create({
    data: {
      accountId: account.id,
      description: input.description ?? null,
      purchaseDate: input.date,
      totalAmount: total,
      totalInstallments: input.installments,
    },
  });
  const parts = splitInstallments(total, input.installments);
  const created: Transaction[] = [];
  for (let i = 0; i < input.installments; i++) {
    created.push(
      await createEntry(db, {
        ...input,
        amount: parts[i],
        date: addMonths(input.date, i),
        installmentPlanId: plan.id,
        installmentNumber: i + 1,
        totalInstallments: input.installments,
      }),
    );
  }
  return created;
}

/** Plan for a group of installments created one by one by the client (legacy batch). */
export async function ensureInstallmentPlan(
  db: Db,
  input: { accountId: string; description?: string | null; purchaseDate: Date; totalAmount: Money; totalInstallments: number },
): Promise<string> {
  const plan = await db.installmentPlan.create({
    data: {
      accountId: input.accountId,
      description: input.description ?? null,
      purchaseDate: input.purchaseDate,
      totalAmount: dec(input.totalAmount).abs(),
      totalInstallments: input.totalInstallments,
    },
  });
  return plan.id;
}

// ---------------------------------------------------------------------------
// Transfers between own accounts and card bill payments
// ---------------------------------------------------------------------------

export interface TransferInput {
  fromAccountId: string;
  toAccountId: string;
  amount: Money; // positive
  date: Date;
  description?: string | null;
  notes?: string | null;
  /** Bill being paid when the destination is a card. Defaults to the bill waiting for payment. */
  billId?: string;
  source?: 'MANUAL' | 'SYSTEM';
}

/**
 * Creates both legs and links them. Paying a card is a transfer too (nature
 * CARD_BILL_PAYMENT) and is attached to the bill it pays, so the purchases already counted
 * as expenses are not counted again.
 */
export async function createTransfer(db: Db, input: TransferInput): Promise<{ out: Transaction; in: Transaction }> {
  if (input.fromAccountId === input.toAccountId) throw new BadRequestError('Cannot transfer to the same account');
  const amount = dec(input.amount).abs();
  if (amount.isZero()) throw new BadRequestError('Amount cannot be zero');
  const from = await requireManualAccount(db, input.fromAccountId);
  const to = await requireManualAccount(db, input.toAccountId);
  if (from.type === 'CREDIT') throw new BadRequestError('Transfers out of a credit card are not supported');

  const nature: TransactionNature = to.type === 'CREDIT' ? 'CARD_BILL_PAYMENT' : 'INTERNAL_TRANSFER';
  const common = { date: input.date, nature, description: input.description ?? null, notes: input.notes ?? null, source: input.source ?? 'MANUAL' } as const;

  const outLeg = await db.transaction.create({ data: { ...common, accountId: from.id, amount: amount.neg() } });
  const inLeg = await db.transaction.create({ data: { ...common, accountId: to.id, amount } });
  await db.transferLink.create({ data: { outTransactionId: outLeg.id, inTransactionId: inLeg.id } });

  if (to.type === 'CREDIT') {
    const bill = input.billId ? await db.cardBill.findUnique({ where: { id: input.billId } }) : await billToPayOn(db, to, input.date);
    if (!bill || bill.accountId !== to.id) throw new BadRequestError('Bill not found for this card');
    await db.billPayment.create({ data: { billId: bill.id, transactionId: inLeg.id, amount } });
  }
  await audit(db, { entity: 'transfer', entityId: outLeg.id, action: 'create', diff: { out: outLeg, in: inLeg } });
  return { out: outLeg, in: inLeg };
}

/** Pays the bill of `month` ("YYYY-MM") from a bank account. Amount defaults to what is due. */
export async function payBill(
  db: Db,
  input: { cardId: string; month: string; sourceAccountId: string; amount?: Money; date?: Date; description?: string | null },
): Promise<{ out: Transaction; in: Transaction }> {
  const card = await requireAccount(db, input.cardId);
  if (card.type !== 'CREDIT') throw new BadRequestError('Account is not a credit card');
  const bill = await ensureBill(db, card, billWindowForMonth(card, input.month));
  const due = (await billTotals(db, card, bill)).total;
  const amount = input.amount ? dec(input.amount) : due;
  if (amount.lte(0)) throw new BadRequestError('Payment amount must be greater than zero');
  return createTransfer(db, {
    fromAccountId: input.sourceAccountId,
    toAccountId: card.id,
    amount,
    date: input.date ?? today(),
    description: input.description ?? `Pagamento de fatura - ${input.month}`,
    billId: bill.id,
  });
}

/** The other leg of a transfer, if `transactionId` is one. */
export async function counterpartOf(db: Db, transactionId: string): Promise<Transaction | null> {
  const link = await db.transferLink.findFirst({
    where: { OR: [{ outTransactionId: transactionId }, { inTransactionId: transactionId }] },
    include: { outTransaction: true, inTransaction: true },
  });
  if (!link) return null;
  return link.outTransactionId === transactionId ? link.inTransaction : link.outTransaction;
}

// ---------------------------------------------------------------------------
// Update / delete
// ---------------------------------------------------------------------------

export interface EntryPatch {
  isFamily?: boolean;
  accountId?: string;
  direction?: Direction;
  categoryName?: string | null;
  amount?: Money; // positive
  date?: Date;
  description?: string | null;
  notes?: string | null;
  status?: TransactionStatus;
}

export async function updateTransaction(db: Db, id: string, patch: EntryPatch): Promise<Transaction> {
  const current = await db.transaction.findUnique({ where: { id } });
  if (!current || current.deletedAt) throw new NotFoundError('Transaction');

  const other = await counterpartOf(db, id);
  if (other) {
    // Transfer legs move together: amount, date and texts are shared.
    if (patch.accountId && patch.accountId !== current.accountId) {
      throw new BadRequestError('Change the accounts of a transfer by deleting it and creating it again');
    }
    const amount = patch.amount ? dec(patch.amount).abs() : current.amount.abs();
    const shared = {
      ...(patch.date ? { date: patch.date } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
      ...(patch.status ? { status: patch.status } : {}),
    };
    const updated = await db.transaction.update({ where: { id }, data: { ...shared, amount: current.amount.isNegative() ? amount.neg() : amount } });
    await db.transaction.update({ where: { id: other.id }, data: { ...shared, amount: other.amount.isNegative() ? amount.neg() : amount } });
    await db.billPayment.updateMany({ where: { transactionId: { in: [id, other.id] } }, data: { amount } });
    await audit(db, { entity: 'transaction', entityId: id, action: 'update', diff: changes(current, updated) });
    return updated;
  }

  const account = await requireAccount(db, patch.accountId ?? current.accountId);
  let categoryId = current.categoryId;
  let categoryKind: string | null = null;
  if (patch.categoryName !== undefined) {
    const category = patch.categoryName ? await requireCategoryByName(db, patch.categoryName) : null;
    categoryId = category?.id ?? null;
    categoryKind = category?.kind ?? null;
  }
  const currentDirection: Direction = current.amount.isNegative() ? 'EXPENSE' : 'INCOME';
  const direction: Direction = patch.direction ?? (categoryKind === 'INCOME' ? 'INCOME' : categoryKind === 'EXPENSE' ? 'EXPENSE' : currentDirection);
  const { nature, amount } = classify(account, direction, patch.amount ? dec(patch.amount) : current.amount);
  const date = patch.date ?? current.date;

  const data = {
    accountId: account.id,
    categoryId,
    amount,
    nature: current.nature === 'ADJUSTMENT' || current.nature === 'IGNORED' ? current.nature : nature,
    date,
    cardBillId: await cardBillIdFor(db, account, date),
    ...(patch.description !== undefined ? { description: patch.description } : {}),
    ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
    ...(patch.status ? { status: patch.status } : {}),
    ...(patch.isFamily !== undefined ? { isFamily: patch.isFamily } : {}),
  };
  const updated = await db.transaction.update({ where: { id }, data });
  await audit(db, { entity: 'transaction', entityId: id, action: 'update', diff: changes(current, updated) });
  return updated;
}

/**
 * Deletes a manual transaction; a transfer leg takes its manual counterpart (and bill payment)
 * with it. Bank transactions are never deleted: a bank counterpart only loses the link.
 */
export async function deleteTransaction(db: Db, id: string): Promise<string[]> {
  const current = await db.transaction.findUnique({ where: { id } });
  if (!current || current.deletedAt) throw new NotFoundError('Transaction');
  if (current.source === 'PLUGGY') {
    throw new BadRequestError('Transações do Open Finance não podem ser excluídas. Para não contá-la, escolha "Não contar" em "Como conta".');
  }
  const linked = await counterpartOf(db, id);
  const other = linked?.source === 'PLUGGY' ? null : linked;
  const ids = other ? [id, other.id] : [id];
  await db.transaction.deleteMany({ where: { id: { in: ids } } });
  await audit(db, { entity: 'transaction', entityId: id, action: 'delete', diff: other ? { leg: current, counterpart: other } : current });
  return ids;
}

/** Sets the balance of a manual account to `target` by booking an ADJUSTMENT for the difference. */
export async function adjustBalanceTo(db: Db, accountId: string, target: Money, currentBalance: Money): Promise<Transaction | null> {
  const diff = dec(target).sub(currentBalance);
  if (diff.isZero()) return null;
  const transaction = await db.transaction.create({
    data: { accountId, date: today(), amount: diff, nature: 'ADJUSTMENT', source: 'SYSTEM', description: 'Ajuste de saldo' },
  });
  await audit(db, { entity: 'transaction', entityId: transaction.id, action: 'create', diff: transaction });
  return transaction;
}

// ---------------------------------------------------------------------------
// Transactions imported from the bank (source = PLUGGY)
// ---------------------------------------------------------------------------

export interface ProviderPatch {
  isFamily?: boolean;
  description?: string | null;
  categoryName?: string | null;
  notes?: string | null;
  nature?: TransactionNature;
}

/**
 * Edits of bank transactions: only the owner's interpretation (text, category, notes, nature)
 * changes. Each edited field is locked so the next sync keeps it. Amount, date and account are
 * the bank's and cannot be edited.
 */
export async function updateProviderTransaction(db: Db, id: string, patch: ProviderPatch): Promise<Transaction> {
  await lockTransactionRow(db, id); // a sync may be writing this row
  const current = await db.transaction.findUnique({ where: { id } });
  if (!current || current.deletedAt) throw new NotFoundError('Transaction');
  const locked = new Set<string>(Array.isArray(current.userLockedFields) ? (current.userLockedFields as string[]) : []);
  const data: Prisma.TransactionUpdateInput = {};
  if (patch.description !== undefined) {
    data.description = patch.description;
    locked.add('description');
  }
  if (patch.notes !== undefined) {
    data.notes = patch.notes;
    locked.add('notes');
  }
  if (patch.categoryName !== undefined) {
    const category = patch.categoryName ? await requireCategoryByName(db, patch.categoryName) : null;
    data.category = category ? { connect: { id: category.id } } : { disconnect: true };
    data.categorySource = 'USER';
    data.ruleId = null;
    locked.add('categoryId');
  }
  if (patch.nature) {
    data.nature = patch.nature;
    locked.add('nature');
  }
  if (patch.isFamily !== undefined) {
    data.isFamily = patch.isFamily; // owner-only field, never synced
    locked.add('isFamily'); // rules no longer change it either
  }
  const updated = await db.transaction.update({ where: { id }, data: { ...data, userLockedFields: [...locked] } });
  await audit(db, { entity: 'transaction', entityId: id, action: 'update', diff: changes(current, updated) });
  return updated;
}

/** "Deleting" a bank transaction hides it from balances and reports (it would come back on sync). */
export async function ignoreProviderTransaction(db: Db, id: string): Promise<Transaction> {
  return updateProviderTransaction(db, id, { nature: 'IGNORED' });
}

/** Steps that walk the whole history (learning a rule, detecting series) need more on a Pi 3. */
export const LONG_TX_TIMEOUT_MS = 2 * 60_000;

export function runInTransaction<T>(fn: (db: Db) => Promise<T>, timeout = 20_000): Promise<T> {
  return prisma.$transaction(fn, { timeout });
}
