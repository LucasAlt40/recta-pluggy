/**
 * Categorization rules.
 *
 * For every bank transaction the result is recomputed from the stored provider payload:
 *   bank category mapped to Recta's → rules in priority order (USER 100 before LEARNED 200)
 *   → fields the owner edited (userLockedFields) always win.
 * Deterministic and explainable: each transaction records categorySource and ruleId.
 * Learning: when the owner gives the same merchant the same category twice, a LEARNED rule is
 * created and applied to past and future transactions.
 */
import type { CategorizationRule, Prisma, TransactionNature } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';
import { categoryKeyOf, counterpartyOf, natureOf } from '../sync/classify.js';
import type { PluggyTransaction } from '../pluggy/types.js';
import { audit } from './audit.js';
import { lockTransactionRow } from './lock.js';

type Db = Prisma.TransactionClient | typeof prisma;

/** Upper case, no accents, only letters/digits separated by single spaces. */
export function normalizeText(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

/**
 * Merchant core used by learned rules: first two words of the description, without the
 * installment marker, numbers and the trailing country code ("IFD*SABOR COMPA" → "IFD SABOR").
 */
export function merchantPattern(description: string | null | undefined): string {
  const words = normalizeText(description)
    .replace(/\bPARC(ELA)?\b/g, ' ')
    .split(' ')
    .filter((w) => w.length >= 2 && !/^\d+$/.test(w) && w !== 'BR');
  return words.slice(0, 2).join(' ');
}

export interface RuleInput {
  description: string | null;
  amount: number; // signed
  accountId: string;
}

type MatchFields = Pick<CategorizationRule, 'pattern' | 'direction' | 'accountId' | 'enabled'> &
  Partial<Pick<CategorizationRule, 'minAmount' | 'maxAmount'>>;

export function ruleMatches(rule: MatchFields, tx: RuleInput): boolean {
  if (!rule.enabled) return false;
  if (rule.accountId && rule.accountId !== tx.accountId) return false;
  const abs = Math.abs(tx.amount);
  if (rule.minAmount != null && abs < Number(rule.minAmount)) return false;
  if (rule.maxAmount != null && abs > Number(rule.maxAmount)) return false;
  if (rule.direction === 'OUT' && tx.amount >= 0) return false;
  if (rule.direction === 'IN' && tx.amount <= 0) return false;
  const pattern = normalizeText(rule.pattern);
  return pattern.length > 0 && ` ${normalizeText(tx.description)} `.includes(` ${pattern}`);
}

/** Purchases and refunds of a family card count as Família (bill payments never do). */
export function isFamilyCardRow(familyCard: boolean, nature: TransactionNature): boolean {
  return familyCard && (nature === 'EXPENSE' || nature === 'REFUND');
}

/**
 * Applies a card's Família setting to the rows it already has: bank rows go through applyRules
 * (rules still win), typed rows are set directly. Rows the owner tagged by hand keep their tag.
 * Returns how many rows changed.
 */
export async function applyFamilyCard(db: Db, accountId: string): Promise<number> {
  const account = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { familyCard: true } });
  const rows = await db.transaction.findMany({
    where: { accountId, deletedAt: null },
    select: { id: true, source: true, nature: true, isFamily: true, userLockedFields: true },
  });
  // Purchases and refunds follow the card; then rules get the last word on bank rows.
  let changed = 0;
  for (const r of rows) {
    if (r.nature !== 'EXPENSE' && r.nature !== 'REFUND') continue;
    if (lockedOf(r.userLockedFields).has('isFamily') || r.isFamily === account.familyCard) continue;
    // A sync or an owner edit may have touched it since the list was read: check again under the lock.
    await lockTransactionRow(db, r.id);
    const fresh = await db.transaction.findUnique({ where: { id: r.id }, select: { userLockedFields: true, deletedAt: true } });
    if (!fresh || fresh.deletedAt || lockedOf(fresh.userLockedFields).has('isFamily')) continue;
    await db.transaction.update({ where: { id: r.id }, data: { isFamily: account.familyCard } });
    changed += 1;
  }
  const bankIds = rows.filter((r) => r.source === 'PLUGGY').map((r) => r.id);
  if (bankIds.length) await applyRules(db, { transactionIds: bankIds });
  return changed;
}

const lockedOf = (value: unknown) => new Set<string>(Array.isArray(value) ? (value as string[]) : []);

/** What applyRules needs of each transaction. */
const ruleFields = {
  id: true,
  accountId: true,
  amount: true,
  nature: true,
  categoryId: true,
  categorySource: true,
  ruleId: true,
  isFamily: true,
  refundOfId: true,
  providerData: true,
  userLockedFields: true,
  account: { select: { type: true, familyCard: true } },
} satisfies Prisma.TransactionSelect;
type RuleRow = Prisma.TransactionGetPayload<{ select: typeof ruleFields }>;

/**
 * Re-applies bank mapping + rules to bank transactions (all, or the given ids).
 * Returns how many transactions changed.
 */
export async function applyRules(db: Db, opts: { transactionIds?: string[] } = {}): Promise<number> {
  const rules = await db.categorizationRule.findMany({ where: { enabled: true }, orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }] });
  const categories = new Map(
    (await db.category.findMany({ where: { isSystem: true }, select: { id: true, key: true } })).map((c) => [c.key!, c.id]),
  );
  const ownerSetting = await db.appSetting.findUnique({ where: { key: 'owner_document_hashes' } });
  const owners = new Set<string>(ownerSetting ? (JSON.parse(ownerSetting.value) as string[]) : []);
  const namesSetting = await db.appSetting.findUnique({ where: { key: 'owner_names' } });
  const ownerNames = namesSetting ? (JSON.parse(namesSetting.value) as string[]) : [];
  const txs = await db.transaction.findMany({
    where: { source: 'PLUGGY', deletedAt: null, ...(opts.transactionIds ? { id: { in: opts.transactionIds } } : {}) },
    select: ruleFields,
  });

  const hits = new Map<string, number>();
  /** What the row should have, or null when it already has it. */
  const resolve = (t: RuleRow, countHits: boolean) => {
    const raw = t.providerData as unknown as PluggyTransaction | null;
    if (!raw?.id) return null;
    const locked = lockedOf(t.userLockedFields);

    // 1. Bank baseline.
    const counterparty = counterpartyOf(raw);
    let nature: TransactionNature = natureOf({ accountType: t.account.type, tx: raw, counterpartyDocHash: counterparty.docHash, ownerDocHashes: owners, ownerNames });
    let categoryId: string | null;
    let source: string | null;
    if (t.refundOfId) {
      categoryId = t.categoryId; // inherited from the purchase it reverses
      source = 'PURCHASE';
    } else {
      const key = categoryKeyOf(nature, raw.category, raw.description ?? raw.descriptionRaw);
      categoryId = key ? categories.get(key) ?? null : null;
      source = categoryId ? 'BANK' : null;
    }
    let ruleId: string | null = null;
    let isFamily = t.isFamily;

    // 2. Rules (first rule wins per field).
    const input: RuleInput = { description: raw.description ?? raw.descriptionRaw ?? null, amount: t.amount.toNumber(), accountId: t.accountId };
    let catSet = false;
    let natureSet = false;
    let familySet = false;
    for (const r of rules) {
      if (!ruleMatches(r, input)) continue;
      if (countHits) hits.set(r.id, (hits.get(r.id) ?? 0) + 1);
      if (!natureSet && r.setNature) {
        nature = r.setNature;
        natureSet = true;
      }
      if (!catSet && r.setCategoryId) {
        categoryId = r.setCategoryId;
        source = 'RULE';
        ruleId = r.id;
        catSet = true;
      }
      if (!familySet && r.setIsFamily !== null) {
        isFamily = r.setIsFamily;
        familySet = true;
      }
    }

    // 3. Owner edits win.
    if (locked.has('nature')) nature = t.nature;
    if (locked.has('categoryId')) {
      categoryId = t.categoryId;
      source = 'USER';
      ruleId = null;
    }
    // Without a rule, purchases and refunds of a family card are Família. Other rows keep their
    // tag: turning the card setting off is handled by applyFamilyCard.
    if (!familySet) isFamily = t.account.type === 'CREDIT' && isFamilyCardRow(t.account.familyCard, nature) ? true : t.isFamily;
    if (locked.has('isFamily')) isFamily = t.isFamily;

    const same = nature === t.nature && categoryId === t.categoryId && source === t.categorySource && ruleId === t.ruleId && isFamily === t.isFamily;
    return same ? null : { nature, categoryId, categorySource: source, ruleId, isFamily };
  };

  let changed = 0;
  for (const t of txs) {
    if (!resolve(t, true)) continue;
    // The owner may have edited it since the list was read: decide again on the current row.
    await lockTransactionRow(db, t.id);
    const fresh = await db.transaction.findFirst({ where: { id: t.id, deletedAt: null }, select: ruleFields });
    const data = fresh && resolve(fresh, false);
    if (!data) continue;
    await db.transaction.update({ where: { id: t.id }, data });
    changed += 1;
  }

  if (!opts.transactionIds) {
    const now = new Date();
    for (const r of rules) {
      const count = hits.get(r.id) ?? 0;
      if (count !== r.hits) await db.categorizationRule.update({ where: { id: r.id }, data: { hits: count, ...(count > r.hits ? { lastHitAt: now } : {}) } });
    }
  }
  return changed;
}

/** Transactions a rule would match (for the preview in the rule form). */
export async function previewRule(
  db: Db,
  rule: Pick<CategorizationRule, 'pattern' | 'direction' | 'accountId'> & Partial<Pick<CategorizationRule, 'minAmount' | 'maxAmount'>>,
): Promise<{ count: number; sample: Array<{ id: string; description: string | null; amount: number; date: Date }> }> {
  const txs = await db.transaction.findMany({
    where: { source: 'PLUGGY', deletedAt: null, ...(rule.accountId ? { accountId: rule.accountId } : {}) },
    select: { id: true, accountId: true, amount: true, date: true, description: true, providerDescription: true, providerData: true },
    orderBy: { date: 'desc' },
  });
  const matched = txs.filter((t) =>
    ruleMatches({ ...rule, enabled: true }, {
      description: (t.providerData as unknown as PluggyTransaction | null)?.description ?? t.providerDescription ?? t.description,
      amount: t.amount.toNumber(),
      accountId: t.accountId,
    }),
  );
  return {
    count: matched.length,
    sample: matched.slice(0, 8).map((t) => ({ id: t.id, description: t.description, amount: t.amount.toNumber(), date: t.date })),
  };
}

/** Owner corrections with the same merchant and category needed before a rule is learned. */
export const LEARN_AFTER = 2;

/**
 * Called after the owner sets a category on a bank transaction. When the same merchant got the
 * same category from the owner LEARN_AFTER times and no rule covers it, a LEARNED rule is created.
 */
export async function learnFromCorrection(db: Db, transactionId: string): Promise<CategorizationRule | null> {
  const t = await db.transaction.findUnique({ where: { id: transactionId } });
  if (!t || t.source !== 'PLUGGY' || !t.categoryId) return null;
  const raw = t.providerData as unknown as PluggyTransaction | null;
  const pattern = merchantPattern(raw?.description ?? t.providerDescription);
  if (pattern.length < 4) return null;

  const existing = await db.categorizationRule.findFirst({ where: { pattern } });
  if (existing) return null;

  const corrected = await db.transaction.findMany({
    where: { source: 'PLUGGY', deletedAt: null, categoryId: t.categoryId, categorySource: 'USER' },
    select: { providerData: true, providerDescription: true, amount: true, accountId: true },
  });
  const same = corrected.filter((c) =>
    ruleMatches(
      { pattern, direction: 'ANY', accountId: null, enabled: true },
      { description: (c.providerData as unknown as PluggyTransaction | null)?.description ?? c.providerDescription, amount: c.amount.toNumber(), accountId: c.accountId },
    ),
  );
  if (same.length < LEARN_AFTER) return null;

  const rule = await db.categorizationRule.create({
    data: { pattern, direction: t.amount.isNegative() ? 'OUT' : 'IN', setCategoryId: t.categoryId, origin: 'LEARNED', priority: 200 },
  });
  await audit(db, { entity: 'rule', entityId: rule.id, action: 'create', actor: 'RULE', diff: { pattern, learnedFrom: transactionId } });
  await applyRules(db);
  return rule;
}
