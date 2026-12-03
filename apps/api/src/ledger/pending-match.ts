/**
 * Closing pending entries with what the bank sends. Runs after every import, before transfers,
 * refunds and rules; idempotent.
 *
 * Automatic: same account, sign and amount, close dates, and the transaction reached Recta after
 * the entry was registered (an older purchase of the same amount is never taken). One to one.
 * Anything else that looks like it is only suggested.
 *
 * The category, Família tag and notes of the entry go to the transaction (never over the owner's
 * edits) and are locked; what was there before is kept to undo.
 */
import { Prisma, type Account, type MatchOrigin, type PendingEntry, type PendingLeg, type Transaction, type TransactionNature } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';
import { BadRequestError, NotFoundError } from '../shared/errors/index.js';
import { audit } from './audit.js';
import { addDays } from './dates.js';
import { lockTransactionRow } from './lock.js';
import { dec, splitInstallments, type Money } from './money.js';
import { reopenedReviewMonth } from './pending.js';
import { applyRules, normalizeText } from './rules.js';

type Db = Prisma.TransactionClient;
type AnyDb = Db | typeof prisma;

const DAY = 86_400_000;
/** Days the bank transaction may be before/after the entry. First guesses: review with real data. */
export const WINDOW = { account: { before: 2, after: 3 }, card: { before: 3, after: 7 } };
/** Same amount but further away: only suggested. */
const SUGGEST_DAYS = 15;
/** Different amount, close date: only suggested. */
const SUGGEST_DIFF = 0.1;
const ONE_CENT = dec('0.01');

type LegFull = PendingLeg & { entry: PendingEntry; account: Account };
type Candidate = Transaction;

const legInclude = { entry: true, account: true } as const;

export interface PendingMatchCounters {
  pendingMatched: number;
  pendingReopened: number;
}

// ---------------------------------------------------------------------------
// Comparing one leg with one transaction
// ---------------------------------------------------------------------------

const isCard = (leg: LegFull) => leg.account.type === 'CREDIT';

/** Positive = the bank transaction is after the entry. Cards use the purchase date when known. */
function gapInDays(leg: LegFull, t: Candidate): number {
  const date = isCard(leg) ? (t.purchaseDate ?? t.date) : t.date;
  return Math.round((date.getTime() - leg.entry.date.getTime()) / DAY);
}

function inWindow(leg: LegFull, t: Candidate): boolean {
  const w = isCard(leg) ? WINDOW.card : WINDOW.account;
  const gap = gapInDays(leg, t);
  return gap >= -w.before && gap <= w.after;
}

/** Could they be the same movement at all? On a card, a payment and a refund are both money in. */
function comparable(leg: LegFull, t: Candidate, groups: Map<string, string[]>): boolean {
  if (!(groups.get(leg.id) ?? [leg.accountId]).includes(t.accountId)) return false;
  if (leg.amount.isNegative() !== t.amount.isNegative()) return false;
  if ((t.installmentNumber ?? 1) > 1) return false;
  if (isCard(leg)) return (leg.entry.kind === 'BILL_PAYMENT') === (t.nature === 'CARD_BILL_PAYMENT');
  return true;
}

/**
 * An Apple Pay tap only knows the total. When the purchase was split on the card machine, the bank
 * sends installment 1 of n: it is the same purchase if n installments of the total give it.
 */
function tapInstallments(leg: LegFull, t: Candidate): number | null {
  const n = t.totalInstallments ?? 1;
  if (leg.entry.origin !== 'APPLE_PAY' || leg.entry.installments !== 1 || n <= 1 || t.installmentNumber !== 1 || !isCard(leg)) return null;
  const parts = splitInstallments(leg.amount.abs(), n);
  return [parts[0], parts[n - 1]].some((p) => p.sub(t.amount.abs()).abs().lte(ONE_CENT)) ? n : null;
}

function sameAmount(leg: LegFull, t: Candidate): boolean {
  const n = leg.entry.installments;
  const amount = t.amount.abs();
  if (tapInstallments(leg, t)) return true;
  if (n <= 1) return (t.totalInstallments ?? 1) <= 1 && amount.equals(leg.amount.abs());
  if (t.installmentNumber !== 1 || t.totalInstallments !== n) return false;
  const parts = splitInstallments(leg.amount.abs(), n);
  return [parts[0], parts[n - 1]].some((p) => p.sub(amount).abs().lte(ONE_CENT));
}

function similarAmount(leg: LegFull, t: Candidate): boolean {
  const total = leg.amount.abs();
  const references: Money[] = leg.entry.installments > 1 ? [total, total.div(leg.entry.installments)] : [total];
  return references.some((r) => r.sub(t.amount.abs()).abs().lte(r.mul(SUGGEST_DIFF)));
}

/** 0–1: how many words of the entry's description appear in the bank's texts. */
export function similarity(description: string | null, t: Pick<Transaction, 'description' | 'providerDescription' | 'merchantName' | 'counterpartyName'>): number {
  const words = normalizeText(description).split(' ').filter((w) => w.length >= 3);
  if (!words.length) return 0;
  const text = normalizeText([t.description, t.providerDescription, t.merchantName, t.counterpartyName].filter(Boolean).join(' '));
  // Banks often glue words together ("PAG*JOSEDASILVA", "PADARIAESTRELA").
  const compact = text.replace(/ /g, '');
  return words.filter((w) => text.includes(w) || compact.includes(w)).length / words.length;
}

const EXPECTED_NATURES: Record<PendingEntry['kind'], TransactionNature[]> = {
  EXPENSE: ['EXPENSE'],
  INCOME: ['INCOME', 'REFUND'],
  TRANSFER: ['INTERNAL_TRANSFER'],
  BILL_PAYMENT: ['CARD_BILL_PAYMENT'],
};

/** Best first: same kind of movement, then the most similar text, then the closest date. */
function preference(leg: LegFull) {
  const score = (t: Candidate) => (EXPECTED_NATURES[leg.entry.kind].includes(t.nature) ? 2 : 0) + similarity(leg.entry.description, t);
  return (a: Candidate, b: Candidate) => score(b) - score(a) || Math.abs(gapInDays(leg, a)) - Math.abs(gapInDays(leg, b)) || a.id.localeCompare(b.id);
}

/**
 * One-to-one assignment that closes as many legs as possible: each leg takes its best option, and
 * an earlier choice moves to another of its own options when that frees one for a later leg.
 */
export function assign<L extends { id: string }, T extends { id: string }>(options: Array<{ leg: L; choices: T[] }>): Array<[L, T]> {
  const takenBy = new Map<string, number>();
  const chosen = new Map<number, T>();
  const take = (i: number, seen: Set<string>): boolean => {
    // Free options first, so nothing moves when it does not have to.
    for (const t of options[i].choices) {
      if (takenBy.has(t.id) || seen.has(t.id)) continue;
      takenBy.set(t.id, i);
      chosen.set(i, t);
      return true;
    }
    for (const t of options[i].choices) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      if (!take(takenBy.get(t.id)!, seen)) continue;
      takenBy.set(t.id, i);
      chosen.set(i, t);
      return true;
    }
    return false;
  };
  options.forEach((_, i) => take(i, new Set()));
  return [...chosen].map(([i, t]) => [options[i].leg, t]);
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

/** A bill payment may be credited on any card of the same credit line. */
async function accountGroups(db: AnyDb, legs: LegFull[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const leg of legs) {
    if (!isCard(leg) || leg.entry.kind !== 'BILL_PAYMENT') continue;
    const main = leg.account.sharedLimitAccountId ?? leg.accountId;
    const cards = await db.account.findMany({ where: { OR: [{ id: main }, { sharedLimitAccountId: main }] }, select: { id: true } });
    out.set(leg.id, cards.map((c) => c.id));
  }
  return out;
}

/** Bank transactions near the legs that nothing is linked to, and the pairs the owner refused. */
async function loadCandidates(db: AnyDb, legs: LegFull[], groups: Map<string, string[]>) {
  const times = legs.map((l) => l.entry.date.getTime());
  const date = { gte: addDays(new Date(Math.min(...times)), -SUGGEST_DAYS), lte: addDays(new Date(Math.max(...times)), SUGGEST_DAYS) };
  const accountIds = [...new Set(legs.flatMap((l) => groups.get(l.id) ?? [l.accountId]))];
  const transactions: Candidate[] = await db.transaction.findMany({
    where: {
      source: 'PLUGGY',
      deletedAt: null,
      nature: { not: 'IGNORED' },
      pendingLeg: null,
      accountId: { in: accountIds },
      OR: [{ date }, { purchaseDate: date }],
    },
  });
  const refused = new Set(
    (await db.pendingMatchRejection.findMany({ where: { legId: { in: legs.map((l) => l.id) } } })).map((r) => `${r.legId}|${r.transactionId}`),
  );
  return { transactions, refused };
}

// ---------------------------------------------------------------------------
// Linking and undoing
// ---------------------------------------------------------------------------

const lockedOf = (value: unknown) => new Set<string>(Array.isArray(value) ? (value as string[]) : []);

interface UndoData {
  /** field → [value before, value copied from the entry] */
  copied: Record<string, [unknown, unknown]>;
  categorySource: string | null;
  ruleId: string | null;
  /** Apple Pay tap matched to installment 1 of n: its installments before the match. */
  installmentsBefore?: number;
}

/** The history shows the latest changes first, and those happen on the legs. */
export const touchEntry = (db: Db, id: string) => db.pendingEntry.update({ where: { id }, data: { updatedAt: new Date() } });

async function linkLeg(db: Db, leg: LegFull, candidate: Transaction, by: MatchOrigin): Promise<void> {
  const { entry } = leg;
  // The owner may have edited it since the candidates were read.
  await lockTransactionRow(db, candidate.id);
  const t = await db.transaction.findUniqueOrThrow({ where: { id: candidate.id } });
  const locked = lockedOf(t.userLockedFields);
  const copied: UndoData['copied'] = {};
  const data: Prisma.TransactionUncheckedUpdateInput = {};
  // Transfers and bill payments have no category or Família tag.
  const isPnl = entry.kind === 'EXPENSE' || entry.kind === 'INCOME';
  if (isPnl && entry.categoryId && !locked.has('categoryId')) {
    copied.categoryId = [t.categoryId, entry.categoryId];
    data.categoryId = entry.categoryId;
    data.categorySource = 'USER';
    data.ruleId = null;
  }
  if (isPnl && entry.isFamily && !locked.has('isFamily')) {
    copied.isFamily = [t.isFamily, true];
    data.isFamily = true;
  }
  if (entry.notes && !t.notes && !locked.has('notes')) {
    copied.notes = [t.notes, entry.notes];
    data.notes = entry.notes;
  }
  if (Object.keys(copied).length) {
    await db.transaction.update({ where: { id: t.id }, data: { ...data, userLockedFields: [...locked, ...Object.keys(copied)] } });
  }
  const installments = tapInstallments(leg, t);
  if (installments) {
    // The tap was a purchase in installments: the entry becomes one, and undoing goes back.
    await db.pendingEntry.update({ where: { id: entry.id }, data: { installments } });
  }
  const undoData: UndoData = { copied, categorySource: t.categorySource, ruleId: t.ruleId, ...(installments ? { installmentsBefore: 1 } : {}) };
  await db.pendingLeg.update({
    where: { id: leg.id },
    data: { status: 'MATCHED', transactionId: t.id, matchedBy: by, closedAt: new Date(), undoData: undoData as unknown as Prisma.InputJsonValue },
  });
  await touchEntry(db, entry.id);
  await audit(db, {
    entity: 'pending',
    entityId: entry.id,
    action: 'update',
    actor: by === 'AUTO' ? 'SYNC' : 'USER',
    diff: { leg: leg.id, matched: t.id, by, copied: Object.keys(copied) },
  });
}

/** Opens a leg again. If its deadline already passed, it goes to the next notice. */
async function reopenLeg(db: Db, leg: LegFull): Promise<void> {
  const undo = leg.undoData as unknown as UndoData | null;
  await db.pendingLeg.update({
    where: { id: leg.id },
    data: { status: 'OPEN', transactionId: null, matchedBy: null, closedAt: null, undoData: Prisma.DbNull, expirySeenAt: null },
  });
  const data: Prisma.PendingEntryUpdateInput = {};
  const reviewMonth = reopenedReviewMonth(leg.entry.reviewMonth);
  if (reviewMonth !== leg.entry.reviewMonth) data.reviewMonth = reviewMonth;
  if (leg.entry.expiredBy) data.expiredBy = null;
  if (undo?.installmentsBefore) data.installments = undo.installmentsBefore;
  if (Object.keys(data).length) await db.pendingEntry.update({ where: { id: leg.entryId }, data });
}

/** Gives the transaction back what the match changed, except what the owner edited since. */
async function restoreTransaction(db: Db, leg: LegFull): Promise<void> {
  const undo = leg.undoData as unknown as UndoData | null;
  if (!leg.transactionId || !undo) return;
  await lockTransactionRow(db, leg.transactionId);
  const t = await db.transaction.findUnique({ where: { id: leg.transactionId } });
  if (!t) return;
  const locked = lockedOf(t.userLockedFields);
  const data: Record<string, unknown> = {};
  for (const [field, [before, copied]] of Object.entries(undo.copied)) {
    if ((t as unknown as Record<string, unknown>)[field] !== copied) continue;
    data[field] = before;
    locked.delete(field);
    if (field === 'categoryId') Object.assign(data, { categorySource: undo.categorySource, ruleId: undo.ruleId });
  }
  if (!Object.keys(data).length) return;
  await db.transaction.update({ where: { id: t.id }, data: { ...data, userLockedFields: [...locked] } as Prisma.TransactionUncheckedUpdateInput });
  await applyRules(db, { transactionIds: [t.id] });
}

async function requireLeg(db: Db, legId: string): Promise<LegFull> {
  const leg = await db.pendingLeg.findUnique({ where: { id: legId }, include: legInclude });
  if (!leg) throw new NotFoundError('Pending entry');
  return leg;
}

/** The owner says which bank transaction this leg is. */
export async function linkManually(db: Db, legId: string, transactionId: string): Promise<void> {
  const leg = await requireLeg(db, legId);
  if (leg.status !== 'OPEN') throw new BadRequestError('Este pendente já foi resolvido.');
  const t = await db.transaction.findUnique({ where: { id: transactionId }, include: { pendingLeg: { select: { id: true } } } });
  if (!t || t.deletedAt || t.source !== 'PLUGGY') throw new NotFoundError('Transaction');
  if (t.pendingLeg) throw new BadRequestError('Esta transação já deu baixa em outro pendente.');
  if (!comparable(leg, t, await accountGroups(db, [leg]))) {
    throw new BadRequestError('Esta transação é de outra conta, de outro tipo ou tem o sentido oposto.');
  }
  await db.pendingMatchRejection.deleteMany({ where: { legId, transactionId } });
  const { pendingLeg: _none, ...row } = t;
  await linkLeg(db, leg, row, 'MANUAL');
}

/** Undoes a match: the leg opens again and this pair is never matched or suggested again. */
export async function unlink(db: Db, legId: string): Promise<void> {
  const leg = await requireLeg(db, legId);
  if (leg.status !== 'MATCHED') throw new BadRequestError('Este pendente não está ligado a uma transação.');
  await restoreTransaction(db, leg);
  const transactionId = leg.transactionId;
  await reopenLeg(db, leg);
  if (transactionId) await reject(db, legId, transactionId);
  await audit(db, { entity: 'pending', entityId: leg.entryId, action: 'update', diff: { leg: legId, unlinked: transactionId } });
}

export async function reject(db: Db, legId: string, transactionId: string): Promise<void> {
  const exists = await db.transaction.count({ where: { id: transactionId } });
  if (!exists || !(await db.pendingLeg.count({ where: { id: legId } }))) throw new NotFoundError('Pending entry');
  await db.pendingMatchRejection.upsert({
    where: { legId_transactionId: { legId, transactionId } },
    create: { legId, transactionId },
    update: {},
  });
}

// ---------------------------------------------------------------------------
// After every import
// ---------------------------------------------------------------------------

export async function runPendingMatching(db: Db): Promise<PendingMatchCounters> {
  const counters: PendingMatchCounters = { pendingMatched: 0, pendingReopened: 0 };

  // The bank deleted the transaction (e.g. recreated it under another id): open again, and the
  // new one can close it below.
  const lost = await db.pendingLeg.findMany({
    where: { status: 'MATCHED', OR: [{ transactionId: null }, { transaction: { deletedAt: { not: null } } }] },
    include: legInclude,
  });
  for (const leg of lost) {
    await restoreTransaction(db, leg);
    await reopenLeg(db, leg);
    await audit(db, { entity: 'pending', entityId: leg.entryId, action: 'update', actor: 'SYNC', diff: { leg: leg.id, reopened: leg.transactionId } });
    counters.pendingReopened += 1;
  }

  const legs = await db.pendingLeg.findMany({
    where: { status: 'OPEN' },
    include: legInclude,
    orderBy: [{ entry: { date: 'asc' } }, { entry: { createdAt: 'asc' } }, { id: 'asc' }],
  });
  if (!legs.length) return counters;
  const groups = await accountGroups(db, legs);
  const { transactions, refused } = await loadCandidates(db, legs, groups);

  const options = legs
    .map((leg) => ({
      leg,
      choices: transactions
        .filter(
          (t) =>
            !refused.has(`${leg.id}|${t.id}`) &&
            t.firstSeenAt !== null &&
            t.firstSeenAt.getTime() > leg.entry.createdAt.getTime() &&
            comparable(leg, t, groups) &&
            sameAmount(leg, t) &&
            inWindow(leg, t),
        )
        .sort(preference(leg)),
    }))
    .filter((o) => o.choices.length > 0)
    // Entries whose text matches the bank's choose first.
    .sort((a, b) => similarity(b.leg.entry.description, b.choices[0]) - similarity(a.leg.entry.description, a.choices[0]));

  for (const [leg, t] of assign(options)) {
    await linkLeg(db, leg, t, 'AUTO');
    counters.pendingMatched += 1;
  }
  return counters;
}

// ---------------------------------------------------------------------------
// Suggestions
// ---------------------------------------------------------------------------

/** "Parece ser este": at most one transaction per open leg. */
export async function suggestions(db: AnyDb): Promise<Array<{ legId: string; entryId: string; transaction: Transaction }>> {
  const legs = await db.pendingLeg.findMany({ where: { status: 'OPEN' }, include: legInclude, orderBy: { entry: { createdAt: 'asc' } } });
  if (!legs.length) return [];
  const groups = await accountGroups(db, legs);
  const { transactions, refused } = await loadCandidates(db, legs, groups);
  const options = legs
    .map((leg) => ({
      leg,
      choices: transactions
        .filter((t) => {
          if (refused.has(`${leg.id}|${t.id}`) || !comparable(leg, t, groups)) return false;
          if (sameAmount(leg, t)) return Math.abs(gapInDays(leg, t)) <= SUGGEST_DAYS;
          // A different amount must at least have arrived after the entry was registered.
          const isNew = t.firstSeenAt !== null && t.firstSeenAt.getTime() > leg.entry.createdAt.getTime();
          return isNew && inWindow(leg, t) && similarAmount(leg, t);
        })
        .sort((a, b) => Number(sameAmount(leg, b)) - Number(sameAmount(leg, a)) || preference(leg)(a, b)),
    }))
    .filter((o) => o.choices.length > 0);
  return assign(options).map(([leg, transaction]) => ({ legId: leg.id, entryId: leg.entryId, transaction }));
}

/** Transactions that already arrived and could be what the owner is about to register. */
export async function alreadyArrived(
  db: AnyDb,
  entry: Pick<PendingEntry, 'kind' | 'date' | 'installments' | 'description'>,
  legs: Array<{ account: Account; amount: Money }>,
): Promise<Array<{ accountId: string; transaction: Transaction }>> {
  const drafts = legs.map((l, i) => ({ id: `draft-${i}`, accountId: l.account.id, account: l.account, amount: l.amount, entry }) as unknown as LegFull);
  const groups = await accountGroups(db, drafts);
  const times = entry.date.getTime();
  const date = { gte: addDays(new Date(times), -SUGGEST_DAYS), lte: addDays(new Date(times), SUGGEST_DAYS) };
  const out: Array<{ accountId: string; transaction: Transaction }> = [];
  for (const leg of drafts) {
    const rows = await db.transaction.findMany({
      where: {
        source: 'PLUGGY',
        deletedAt: null,
        nature: { not: 'IGNORED' },
        pendingLeg: null,
        accountId: { in: groups.get(leg.id) ?? [leg.accountId] },
        OR: [{ date }, { purchaseDate: date }],
      },
    });
    rows
      .filter((t) => comparable(leg, t, groups) && sameAmount(leg, t) && inWindow(leg, t))
      .sort(preference(leg))
      .forEach((transaction) => out.push({ accountId: leg.accountId, transaction }));
  }
  return out;
}

/** Transactions the owner can pick for a leg ("Já caiu"): same account and sign, closest first. */
export async function linkChoices(db: AnyDb, legId: string): Promise<Transaction[]> {
  const leg = await db.pendingLeg.findUnique({ where: { id: legId }, include: legInclude });
  if (!leg) throw new NotFoundError('Pending entry');
  const groups = await accountGroups(db, [leg]);
  const rows = await db.transaction.findMany({
    where: {
      source: 'PLUGGY',
      deletedAt: null,
      nature: { not: 'IGNORED' },
      pendingLeg: null,
      accountId: { in: groups.get(legId) ?? [leg.accountId] },
      date: { gte: addDays(leg.entry.date, -SUGGEST_DAYS) },
    },
    take: 500,
    orderBy: { date: 'desc' },
  });
  const distance = (t: Transaction) => t.amount.sub(leg.amount).abs().toNumber();
  return rows
    .filter((t) => comparable(leg, t, groups))
    .sort((a, b) => Number(sameAmount(leg, b)) - Number(sameAmount(leg, a)) || distance(a) - distance(b) || Math.abs(gapInDays(leg, a)) - Math.abs(gapInDays(leg, b)))
    .slice(0, 20);
}

export { legInclude, reopenLeg };
