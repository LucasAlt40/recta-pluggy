/** Registering, editing, resolving and cleaning pending entries (rules in pending.ts). */
import type { Account, Category, PendingEntry, PendingKind, PendingLeg, Prisma, Transaction } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';
import { AppError, BadRequestError, NotFoundError } from '../shared/errors/index.js';
import { displayNameOf } from './api-shape.js';
import { audit, changes } from './audit.js';
import { billWindowFor } from './bills.js';
import { categoryNameOf, requireCategoryByName } from './categories.js';
import { monthKey, today, toYmd } from './dates.js';
import { dec, num, type Money } from './money.js';
import { isMaybeDeclined, isPastDeadline, keptReviewMonth, reopenedReviewMonth } from './pending.js';
import { alreadyArrived, linkManually, reject, reopenLeg, runPendingMatching, touchEntry } from './pending-match.js';
import { upcomingBills } from './position.js';

type Db = Prisma.TransactionClient;

export interface PendingInput {
  kind: PendingKind;
  accountId: string; // TRANSFER and BILL_PAYMENT: where the money leaves
  toAccountId?: string;
  amount: Money; // positive, total
  date: Date;
  installments: number;
  description?: string | null;
  notes?: string | null;
  categoryName?: string | null;
  isFamily: boolean;
  billMonth?: string | null;
  replaces?: { ref: string; date: Date; label: string } | null;
}

type LegDraft = { account: Account; amount: Money };

async function connectedAccount(db: Db | typeof prisma, id: string): Promise<Account> {
  const account = await db.account.findUnique({ where: { id } });
  if (!account || !account.isActive) throw new NotFoundError('Account');
  if (account.source !== 'PLUGGY') {
    throw new BadRequestError('Pendentes são só para contas conectadas ao banco. Em conta manual, o lançamento já vale na hora.');
  }
  return account;
}

/** Validates the input and says which accounts it touches and by how much. */
export async function legsFor(db: Db | typeof prisma, input: PendingInput): Promise<LegDraft[]> {
  const amount = input.amount.toDecimalPlaces(2);
  if (amount.lte(0)) throw new BadRequestError('O valor precisa ser maior que zero.');
  if (input.date.getTime() > today().getTime()) {
    throw new BadRequestError('Pendente é algo que já aconteceu: use a data de hoje ou anterior. O que é futuro vai em Lançamentos previstos.');
  }
  const account = await connectedAccount(db, input.accountId);

  if (input.kind === 'EXPENSE' || input.kind === 'INCOME') {
    if (input.installments > 1) {
      if (account.type !== 'CREDIT' || input.kind !== 'EXPENSE') throw new BadRequestError('Só compras no cartão podem ser parceladas.');
      if (amount.mul(100).lt(input.installments)) throw new BadRequestError('O valor é baixo demais para esse número de parcelas.');
    }
    return [{ account, amount: input.kind === 'EXPENSE' ? amount.neg() : amount }];
  }

  if (input.installments > 1) throw new BadRequestError('Só compras no cartão podem ser parceladas.');
  if (!input.toAccountId) throw new BadRequestError('Escolha a conta ou o cartão de destino.');
  if (input.toAccountId === input.accountId) throw new BadRequestError('Escolha contas diferentes.');
  if (account.type === 'CREDIT') throw new BadRequestError('O dinheiro precisa sair de uma conta, não de um cartão.');
  let to = await connectedAccount(db, input.toAccountId);
  if (input.kind === 'TRANSFER' && to.type === 'CREDIT') throw new BadRequestError('Para pagar um cartão, use "Pagar fatura".');
  if (input.kind === 'BILL_PAYMENT') {
    if (to.type !== 'CREDIT') throw new BadRequestError('Escolha o cartão que foi pago.');
    // Cards that share a credit line have one bill, on the main card.
    if (to.sharedLimitAccountId) to = await connectedAccount(db, to.sharedLimitAccountId);
  }
  return [
    { account, amount: amount.neg() },
    { account: to, amount },
  ];
}

async function entryFields(db: Db, input: PendingInput, legs: LegDraft[]) {
  const isPnl = input.kind === 'EXPENSE' || input.kind === 'INCOME';
  const category = isPnl && input.categoryName ? await requireCategoryByName(db, input.categoryName) : null;
  // A refund on a card belongs to the category of the purchase it reverses.
  const expectedKind = input.kind === 'INCOME' && legs[0].account.type !== 'CREDIT' ? 'INCOME' : 'EXPENSE';
  if (category && category.kind !== expectedKind) throw new BadRequestError('A categoria não combina com o tipo do lançamento.');
  return {
    kind: input.kind,
    date: input.date,
    amount: input.amount.toDecimalPlaces(2),
    installments: input.installments,
    description: input.description?.trim() || null,
    notes: input.notes?.trim() || null,
    categoryId: category?.id ?? null,
    isFamily: isPnl && input.isFamily,
    billMonth: input.kind === 'BILL_PAYMENT' ? (input.billMonth ?? (await defaultBillMonth(db, legs[1].account))) : null,
    replacesRef: input.replaces?.ref ?? null,
    replacesDate: input.replaces?.date ?? null,
    replacesLabel: input.replaces?.label ?? null,
  };
}

/** The bill a payment pays when the owner does not say: the oldest one waiting, or the open one. */
async function defaultBillMonth(db: Db, card: Account): Promise<string | null> {
  const bills = (await upcomingBills(db)).filter((b) => b.accountId === card.id);
  if (bills.some((b) => b.noBillData)) return null;
  return bills[0]?.month ?? billWindowFor(card, today()).month;
}

const include = { category: true, legs: { include: { account: true, transaction: true }, orderBy: { amount: 'asc' as const } } };
type EntryFull = PendingEntry & { category: Category | null; legs: Array<PendingLeg & { account: Account; transaction: Transaction | null }> };

async function requireEntry(db: Db, id: string): Promise<EntryFull> {
  const entry = await db.pendingEntry.findUnique({ where: { id }, include });
  if (!entry) throw new NotFoundError('Pending entry');
  return entry;
}

export interface ArrivedAnswer {
  /** "É esta": the entry starts already linked. */
  links: Array<{ accountId: string; transactionId: string }>;
  /** "Não é": never matched or suggested for this entry. */
  notThese: string[];
}

/** Creates the entry, or returns the existing one when the same request arrives twice. */
export async function createPending(db: Db, requestKey: string, input: PendingInput, answer: ArrivedAnswer): Promise<string> {
  const existing = await db.pendingEntry.findUnique({ where: { requestKey }, select: { id: true } });
  if (existing) return existing.id;

  const drafts = await legsFor(db, input);
  const fields = await entryFields(db, input, drafts);
  const arrived = await alreadyArrived(db, { ...fields }, drafts);
  const answered = new Set([...answer.notThese, ...answer.links.map((l) => l.transactionId)]);
  const linkedAccounts = new Set(answer.links.map((l) => l.accountId));
  if (arrived.some((a) => !answered.has(a.transaction.id) && !linkedAccounts.has(a.accountId))) {
    throw new AppError('Uma transação igual já chegou do banco. Confira se é a mesma.', 409, 'ALREADY_ARRIVED');
  }

  const entry = await db.pendingEntry.create({
    data: { ...fields, requestKey, reviewMonth: monthKey(today()), legs: { create: drafts.map((l) => ({ accountId: l.account.id, amount: l.amount })) } },
    include: { legs: true },
  });
  await audit(db, { entity: 'pending', entityId: entry.id, action: 'create', diff: entry });
  for (const link of answer.links) {
    const leg = entry.legs.find((l) => l.accountId === link.accountId);
    if (!leg) throw new BadRequestError('A transação escolhida não é de uma das contas do lançamento.');
    await linkManually(db, leg.id, link.transactionId);
  }
  for (const a of arrived) {
    if (!answer.notThese.includes(a.transaction.id)) continue;
    for (const leg of entry.legs.filter((l) => l.accountId === a.accountId)) await reject(db, leg.id, a.transaction.id);
  }
  return entry.id;
}

/** Only before anything was resolved; the type cannot change. */
export async function updatePending(db: Db, id: string, input: PendingInput): Promise<void> {
  const current = await requireEntry(db, id);
  if (current.kind !== input.kind) throw new BadRequestError('Para mudar o tipo, remova e registre de novo.');
  if (current.legs.some((l) => l.status !== 'OPEN')) throw new BadRequestError('Este pendente já foi resolvido e não pode mais ser editado.');
  const drafts = await legsFor(db, input);
  const { category: _category, legs, ...before } = current;
  const updated = await db.pendingEntry.update({ where: { id }, data: await entryFields(db, input, drafts) });
  // Same legs (outgoing first), so the pairs the owner refused stay refused.
  for (const [i, draft] of drafts.entries()) {
    await db.pendingLeg.update({ where: { id: legs[i].id }, data: { accountId: draft.account.id, amount: draft.amount } });
  }
  await audit(db, { entity: 'pending', entityId: id, action: 'update', diff: changes(before, updated) });
  // What was typed wrong may be what kept it from matching.
  await runPendingMatching(db);
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

/** "Ainda não caiu": stays pending until the notice of the next month. */
export async function keepPending(db: Db, id: string): Promise<void> {
  const entry = await requireEntry(db, id);
  if (!entry.legs.some((l) => l.status === 'OPEN')) throw new BadRequestError('Este pendente já foi resolvido.');
  const reviewMonth = keptReviewMonth(entry.reviewMonth);
  if (reviewMonth === entry.reviewMonth) return;
  await db.pendingEntry.update({ where: { id }, data: { reviewMonth } });
  await audit(db, { entity: 'pending', entityId: id, action: 'update', diff: { reviewMonth: [entry.reviewMonth, reviewMonth] } });
}

/** "Já caiu" without a transaction, or "Remover". Only touches the sides still open. */
export async function closePending(db: Db, id: string, status: 'SETTLED' | 'REMOVED', legId?: string): Promise<void> {
  const entry = await requireEntry(db, id);
  const open = entry.legs.filter((l) => l.status === 'OPEN' && (!legId || l.id === legId));
  if (!open.length) throw new BadRequestError('Este pendente já foi resolvido.');
  await db.pendingLeg.updateMany({ where: { id: { in: open.map((l) => l.id) } }, data: { status, closedAt: new Date() } });
  await touchEntry(db, id);
  await audit(db, { entity: 'pending', entityId: id, action: 'update', diff: { legs: open.map((l) => l.id), status } });
}

/** Brings back what was removed, settled without a transaction, or cleaned by the deadline. */
export async function restorePending(db: Db, id: string): Promise<void> {
  const entry = await requireEntry(db, id);
  const closed = entry.legs.filter((l) => l.status === 'REMOVED' || l.status === 'SETTLED' || l.status === 'EXPIRED');
  if (!closed.length) throw new BadRequestError('Não há nada para restaurar neste lançamento.');
  for (const leg of closed) await reopenLeg(db, { ...leg, entry });
  await db.pendingEntry.update({ where: { id }, data: { reviewMonth: reopenedReviewMonth(entry.reviewMonth) } });
  await audit(db, { entity: 'pending', entityId: id, action: 'update', diff: { restored: closed.map((l) => l.id) } });
  // The bank may have sent it in the meantime.
  await runPendingMatching(db);
}

/** Cleans what is still open after the 5th. Kept as EXPIRED: it can be restored. */
export async function expirePending(db: Db, now = today()): Promise<number> {
  const entries = await db.pendingEntry.findMany({ where: { legs: { some: { status: 'OPEN' } } }, include: { legs: { where: { status: 'OPEN' } } } });
  let cleaned = 0;
  for (const entry of entries) {
    if (!isPastDeadline(entry.reviewMonth, now)) continue;
    const ids = entry.legs.map((l) => l.id);
    await db.pendingLeg.updateMany({ where: { id: { in: ids } }, data: { status: 'EXPIRED', closedAt: new Date() } });
    await touchEntry(db, entry.id);
    await audit(db, { entity: 'pending', entityId: entry.id, action: 'update', actor: 'SYSTEM', diff: { legs: ids, status: 'EXPIRED', reviewMonth: entry.reviewMonth } });
    cleaned += 1;
  }
  return cleaned;
}

export async function hasExpired(now = today()): Promise<boolean> {
  const open = await prisma.pendingEntry.findMany({ where: { legs: { some: { status: 'OPEN' } } }, select: { reviewMonth: true }, distinct: ['reviewMonth'] });
  return open.some((e) => isPastDeadline(e.reviewMonth, now));
}

// ---------------------------------------------------------------------------
// API shape
// ---------------------------------------------------------------------------

export const shapeBankTransaction = (t: Transaction) => ({
  id: t.id,
  accountId: t.accountId,
  date: toYmd(t.purchaseDate ?? t.date),
  amount: num(t.amount),
  description: displayNameOf(t) || t.description || '',
  processing: t.status === 'PENDING',
});

function shapeEntry(e: EntryFull) {
  return {
    id: e.id,
    kind: e.kind,
    origin: e.origin,
    /** Apple Pay tap the bank has not sent after a week: maybe the purchase was declined. */
    maybeDeclined: e.legs.some((l) => l.status === 'OPEN') && isMaybeDeclined(e),
    /** EXPIRED legs: NOT_ARRIVED (Apple Pay never sent by the bank) or the monthly deadline. */
    expiredBy: e.expiredBy,
    date: toYmd(e.date),
    amount: num(e.amount),
    installments: e.installments,
    description: e.description,
    notes: e.notes,
    categoryName: categoryNameOf(e.category),
    isFamily: e.isFamily,
    billMonth: e.billMonth,
    replaces: e.replacesRef && e.replacesDate ? { ref: e.replacesRef, date: toYmd(e.replacesDate), label: e.replacesLabel ?? '' } : null,
    reviewMonth: e.reviewMonth,
    createdAt: e.createdAt,
    editable: e.legs.every((l) => l.status === 'OPEN'),
    legs: e.legs.map((l) => ({
      id: l.id,
      accountId: l.accountId,
      accountName: l.account.name,
      accountType: l.account.type,
      amount: num(l.amount),
      status: l.status,
      matchedBy: l.matchedBy,
      closedAt: l.closedAt,
      transaction: l.transaction ? shapeBankTransaction(l.transaction) : null,
      /** Linked, but still in the "with pending" numbers until the bank settles it. */
      processing: l.status === 'MATCHED' && l.account.type !== 'CREDIT' && l.transaction?.status === 'PENDING' && !l.transaction.deletedAt,
    })),
  };
}

export async function listPending(state: 'open' | 'history') {
  const open: Prisma.PendingEntryWhereInput = {
    legs: {
      some: {
        OR: [{ status: 'OPEN' }, { status: 'MATCHED', account: { type: { not: 'CREDIT' } }, transaction: { status: 'PENDING', deletedAt: null } }],
      },
    },
  };
  const rows = await prisma.pendingEntry.findMany({
    where: state === 'open' ? open : { NOT: open },
    include,
    orderBy: state === 'open' ? [{ date: 'desc' }, { createdAt: 'desc' }] : [{ updatedAt: 'desc' }],
    take: state === 'open' ? undefined : 100,
  });
  return rows.map(shapeEntry);
}

export async function getPending(id: string) {
  return shapeEntry(await requireEntry(prisma as unknown as Db, id));
}

export type ApiPending = ReturnType<typeof shapeEntry>;
