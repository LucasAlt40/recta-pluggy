/**
 * Apple Pay taps (iPhone Shortcuts "Transação" automation) → pending entries.
 *
 * The Shortcut fires when a card is tapped, never retries and may run twice for one purchase, so
 * every call is stored. A tap becomes a pending expense on the account its Wallet card stands
 * for; the usual pending matching closes it when the bank sends the purchase. Taps that cannot
 * become an entry yet (unknown card, no amount, foreign currency) wait for the owner.
 *
 * A tap may be a purchase the bank declined: it shows "maybe declined" after a week and is
 * cleaned after 15 days, unless the bank has not sent anything new since the tap.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Prisma, type Account, type WalletCard, type WalletTap } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';
import { BadRequestError, NotFoundError } from '../shared/errors/index.js';
import { audit } from './audit.js';
import { addDays, monthKey, today, toYmd } from './dates.js';
import { num, type Money } from './money.js';
import { legsFor } from './pending-entries.js';
import { touchEntry } from './pending-match.js';
import { NOT_ARRIVED_DAYS } from './pending.js';
import { normalizeText } from './rules.js';
import { brazilDay, cleanText, parseWalletAmount } from './wallet-parse.js';

type Db = Prisma.TransactionClient;

export const TOKEN_SETTING_KEY = 'wallet_token_hash';
/** Same card, amount and merchant within this time: the automation ran twice. */
export const DUPLICATE_MS = 10 * 60_000;

// ---------------------------------------------------------------------------
// Token
// ---------------------------------------------------------------------------

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** A new token replaces the old one. Only its hash is kept; the token is shown once. */
export async function createWalletToken(): Promise<string> {
  const token = `rct_${randomBytes(32).toString('base64url')}`;
  await prisma.appSetting.upsert({
    where: { key: TOKEN_SETTING_KEY },
    create: { key: TOKEN_SETTING_KEY, value: sha256(token) },
    update: { value: sha256(token) },
  });
  await audit(prisma, { entity: 'wallet', entityId: '00000000-0000-0000-0000-000000000000', action: 'update', diff: { token: 'created' } });
  return token;
}

export async function revokeWalletToken(): Promise<void> {
  await prisma.appSetting.deleteMany({ where: { key: TOKEN_SETTING_KEY } });
  await audit(prisma, { entity: 'wallet', entityId: '00000000-0000-0000-0000-000000000000', action: 'update', diff: { token: 'revoked' } });
}

export async function walletTokenInfo(): Promise<{ active: boolean; createdAt: Date | null }> {
  const row = await prisma.appSetting.findUnique({ where: { key: TOKEN_SETTING_KEY } });
  return { active: !!row, createdAt: row?.updatedAt ?? null };
}

/** "Bearer <token>" → valid? Compares hashes in constant time. */
export async function checkWalletToken(header: string | undefined): Promise<boolean> {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header ?? '');
  if (!match) return false;
  const row = await prisma.appSetting.findUnique({ where: { key: TOKEN_SETTING_KEY } });
  if (!row) return false;
  const given = Buffer.from(sha256(match[1]), 'hex');
  const stored = Buffer.from(row.value, 'hex');
  return given.length === stored.length && timingSafeEqual(given, stored);
}

// ---------------------------------------------------------------------------
// Receiving a tap
// ---------------------------------------------------------------------------

export const cardKey = (name: string) => normalizeText(name).slice(0, 120);

export interface TapResult {
  status: WalletTap['status'];
  tapId: string;
  duplicate: boolean;
  pendingEntryId: string | null;
  message: string;
}

const MESSAGES: Record<WalletTap['status'], string> = {
  CREATED: 'Pendente criado.',
  DUPLICATE: 'Já recebido: esta compra já está no Recta.',
  UNMAPPED_CARD: 'Cartão ainda não ligado a uma conta. Ligue na aba Apple Pay.',
  NO_AMOUNT: 'A Carteira não mandou o valor. Complete na aba Apple Pay.',
  FOREIGN: 'Compra em moeda estrangeira: confira na aba Apple Pay.',
  IGNORED: 'Ignorado.',
};

/** Raw body as sent by the Shortcut; anything may be missing or of the wrong type. */
export type TapPayload = Record<string, unknown>;

/**
 * Stores the tap and, when possible, creates the pending entry. Run inside the serialized write
 * queue: the duplicate check relies on nothing else writing taps at the same time.
 */
export async function receiveTap(db: Db, payload: TapPayload, receivedAt = new Date()): Promise<TapResult> {
  // An unreadable amount is kept for the owner to type, like an empty one: the Shortcut never retries.
  const parsed = parseWalletAmount(payload.valor);
  // The Shortcut runs at the tap and sends no date: the purchase happened when the call arrived.
  const occurredAt = receivedAt;
  const merchant = cleanText(payload.estabelecimento, 120);
  const merchantKey = merchant ? normalizeText(merchant).slice(0, 120) || null : null;
  const cardName = cleanText(payload.cartao, 120);
  const amount = parsed.kind === 'ok' ? parsed.amount : null;
  const currency = parsed.kind === 'ok' ? parsed.currency : null;

  // Two runs of the automation for one purchase may arrive together: one at a time.
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('recta:wallet-tap'))`;

  let card: WalletCard | null = null;
  if (cardName && cardKey(cardName)) {
    card = await db.walletCard.upsert({
      where: { key: cardKey(cardName) },
      create: { key: cardKey(cardName), name: cardName, lastSeenAt: receivedAt },
      update: { name: cardName, lastSeenAt: receivedAt },
    });
  }

  const stored = { ...payload } as Prisma.InputJsonObject;
  const original = await db.walletTap.findFirst({
    where: {
      cardId: card?.id ?? null,
      amount: amount ?? null,
      merchantKey,
      status: { notIn: ['DUPLICATE', 'IGNORED'] },
      occurredAt: { gte: new Date(occurredAt.getTime() - DUPLICATE_MS), lte: new Date(occurredAt.getTime() + DUPLICATE_MS) },
    },
    orderBy: { receivedAt: 'asc' },
  });
  if (original) {
    const tap = await db.walletTap.create({
      data: { status: 'DUPLICATE', cardId: card?.id, amount, currency, merchant, merchantKey, occurredAt, receivedAt, payload: stored, duplicateOfId: original.id },
    });
    return { status: 'DUPLICATE', tapId: tap.id, duplicate: true, pendingEntryId: original.pendingEntryId, message: MESSAGES.DUPLICATE };
  }

  const tap = await db.walletTap.create({
    data: { status: 'UNMAPPED_CARD', cardId: card?.id, amount, currency, merchant, merchantKey, occurredAt, receivedAt, payload: stored },
  });
  const done = await settleTap(db, tap);
  return { status: done.status, tapId: done.id, duplicate: false, pendingEntryId: done.pendingEntryId, message: MESSAGES[done.status] };
}

/** The account the tap's card stands for, if it can still take pending entries. */
async function accountOf(db: Db, tap: WalletTap, override?: string): Promise<Account | null> {
  const id = override ?? (tap.cardId ? (await db.walletCard.findUnique({ where: { id: tap.cardId } }))?.accountId : null);
  if (!id) return null;
  const account = await db.account.findUnique({ where: { id } });
  return account && account.isActive && account.source === 'PLUGGY' ? account : null;
}

/**
 * Turns a waiting tap into a pending entry when it has what it needs; otherwise records what is
 * missing. The entry keeps the time of the tap, so a bank transaction that arrived in between
 * still closes it automatically.
 */
async function settleTap(db: Db, tap: WalletTap, override?: { accountId?: string; amount?: Money }): Promise<WalletTap> {
  const amount = override?.amount ?? tap.amount;
  const account = await accountOf(db, tap, override?.accountId);
  const status: WalletTap['status'] = !account ? 'UNMAPPED_CARD' : !amount ? 'NO_AMOUNT' : tap.currency && tap.currency !== 'BRL' && !override?.amount ? 'FOREIGN' : 'CREATED';
  if (status !== 'CREATED' || !account || !amount) {
    return tap.status === status ? tap : db.walletTap.update({ where: { id: tap.id }, data: { status } });
  }

  const date = brazilDay(tap.occurredAt);
  const input = {
    kind: 'EXPENSE' as const,
    accountId: account.id,
    amount,
    date: date.getTime() > today().getTime() ? today() : date,
    installments: 1,
    description: tap.merchant ?? 'Apple Pay',
    isFamily: account.familyCard,
  };
  const drafts = await legsFor(db, input);
  const entry = await db.pendingEntry.create({
    data: {
      // A fixed key per tap: settling the same tap twice cannot create two entries.
      requestKey: tap.id,
      origin: 'APPLE_PAY',
      kind: 'EXPENSE',
      date: input.date,
      amount,
      installments: 1,
      description: input.description,
      isFamily: input.isFamily,
      reviewMonth: monthKey(today()),
      createdAt: tap.receivedAt,
      legs: { create: drafts.map((l) => ({ accountId: l.account.id, amount: l.amount })) },
    },
  });
  await audit(db, { entity: 'pending', entityId: entry.id, action: 'create', actor: 'SYSTEM', diff: { origin: 'APPLE_PAY', tap: tap.id, account: account.id, amount: amount.toFixed(2) } });
  return db.walletTap.update({ where: { id: tap.id }, data: { status: 'CREATED', pendingEntryId: entry.id, amount } });
}

// ---------------------------------------------------------------------------
// The owner's side
// ---------------------------------------------------------------------------

const WAITING: WalletTap['status'][] = ['UNMAPPED_CARD', 'NO_AMOUNT', 'FOREIGN'];

/** Links a Wallet card to an account (or unlinks it) and settles the taps that waited for it. */
export async function mapCard(db: Db, cardId: string, accountId: string | null): Promise<{ created: number }> {
  const card = await db.walletCard.findUnique({ where: { id: cardId } });
  if (!card) throw new NotFoundError('Wallet card');
  if (accountId) {
    const account = await db.account.findUnique({ where: { id: accountId } });
    if (!account || !account.isActive) throw new NotFoundError('Account');
    if (account.source !== 'PLUGGY') throw new BadRequestError('Escolha uma conta ou cartão conectado ao banco: só eles confirmam o pendente.');
    if (!['CHECKING', 'SAVINGS', 'CREDIT'].includes(account.type)) throw new BadRequestError('Escolha uma conta corrente ou um cartão.');
  }
  await db.walletCard.update({ where: { id: cardId }, data: { accountId } });
  await audit(db, { entity: 'wallet', entityId: cardId, action: 'update', diff: { accountId: [card.accountId, accountId] } });
  if (!accountId) return { created: 0 };
  let created = 0;
  const waiting = await db.walletTap.findMany({ where: { cardId, status: 'UNMAPPED_CARD' }, orderBy: { receivedAt: 'asc' } });
  for (const tap of waiting) if ((await settleTap(db, tap)).status === 'CREATED') created += 1;
  return { created };
}

/** The owner completes a waiting tap: the amount in reais and, if the card is unknown, the account. */
export async function resolveTap(db: Db, tapId: string, input: { amount?: Money; accountId?: string }): Promise<string> {
  const tap = await db.walletTap.findUnique({ where: { id: tapId } });
  if (!tap) throw new NotFoundError('Apple Pay');
  if (!WAITING.includes(tap.status)) throw new BadRequestError('Esta compra já foi resolvida.');
  if (input.amount && input.amount.lte(0)) throw new BadRequestError('O valor precisa ser maior que zero.');
  if (input.accountId) {
    const account = await db.account.findUnique({ where: { id: input.accountId } });
    if (!account || !account.isActive || account.source !== 'PLUGGY') throw new BadRequestError('Escolha uma conta ou cartão conectado ao banco.');
  }
  const done = await settleTap(db, tap, { amount: input.amount?.toDecimalPlaces(2), accountId: input.accountId });
  if (done.status !== 'CREATED' || !done.pendingEntryId) {
    throw new BadRequestError(done.status === 'UNMAPPED_CARD' ? 'Escolha a conta ou o cartão.' : 'Informe o valor em reais.');
  }
  return done.pendingEntryId;
}

export async function ignoreTap(db: Db, tapId: string): Promise<void> {
  const tap = await db.walletTap.findUnique({ where: { id: tapId } });
  if (!tap) throw new NotFoundError('Apple Pay');
  if (!WAITING.includes(tap.status)) throw new BadRequestError('Esta compra já foi resolvida.');
  await db.walletTap.update({ where: { id: tapId }, data: { status: 'IGNORED' } });
  await audit(db, { entity: 'wallet', entityId: tapId, action: 'update', diff: { status: [tap.status, 'IGNORED'] } });
}

/** How far back the notice looks: older purchases are not news (also the first time ever). */
const NOTICE_DAYS = 7;
const SEEN_SETTING_KEY = 'wallet_seen_at';

/** Purchases that became a pending entry, still open, since the owner last said "seen". */
async function unseenTaps() {
  const row = await prisma.appSetting.findUnique({ where: { key: SEEN_SETTING_KEY } });
  const floor = new Date(Date.now() - NOTICE_DAYS * 86_400_000);
  const seen = row ? new Date(row.value) : floor;
  return prisma.walletTap.findMany({
    where: { status: 'CREATED', receivedAt: { gt: seen > floor ? seen : floor }, pendingEntry: { legs: { some: { status: 'OPEN' } } } },
    include: { card: true },
    orderBy: { receivedAt: 'desc' },
  });
}

/** `until` is the newest purchase the owner was shown: one that arrives meanwhile stays new. Never goes back. */
export async function markWalletSeen(db: Db, until: Date): Promise<void> {
  const row = await db.appSetting.findUnique({ where: { key: SEEN_SETTING_KEY } });
  if (row && new Date(row.value) >= until) return;
  const value = until.toISOString();
  await db.appSetting.upsert({ where: { key: SEEN_SETTING_KEY }, create: { key: SEEN_SETTING_KEY, value }, update: { value } });
}

export async function walletOverview() {
  const [token, accounts, cards, waiting, recent, unseen] = await Promise.all([
    walletTokenInfo(),
    prisma.account.findMany({
      where: { isActive: true, source: 'PLUGGY', type: { in: ['CHECKING', 'SAVINGS', 'CREDIT'] } },
      select: { id: true, name: true, type: true, numberMasked: true },
      orderBy: [{ type: 'asc' }, { name: 'asc' }],
    }),
    prisma.walletCard.findMany({ include: { account: { select: { id: true, name: true, type: true } } }, orderBy: { lastSeenAt: 'desc' } }),
    prisma.walletTap.findMany({ where: { status: { in: WAITING } }, include: { card: true }, orderBy: { receivedAt: 'desc' } }),
    prisma.walletTap.findMany({ include: { card: true }, orderBy: { receivedAt: 'desc' }, take: 20 }),
    unseenTaps(),
  ]);
  const shapeTap = (t: WalletTap & { card: WalletCard | null }) => ({
    id: t.id,
    status: t.status,
    cardId: t.cardId,
    cardName: t.card?.name ?? null,
    amount: t.amount ? num(t.amount) : null,
    currency: t.currency,
    merchant: t.merchant,
    occurredAt: t.occurredAt,
    receivedAt: t.receivedAt,
    pendingEntryId: t.pendingEntryId,
  });
  return {
    token,
    /** What a Wallet card can stand for: connected accounts and cards. */
    accounts,
    cards: cards.map((c) => ({ id: c.id, name: c.name, accountId: c.accountId, accountName: c.account?.name ?? null, lastSeenAt: c.lastSeenAt })),
    waiting: waiting.map(shapeTap),
    recent: recent.map(shapeTap),
    unseen: unseen.map(shapeTap),
  };
}

// ---------------------------------------------------------------------------
// Taps the bank never sent
// ---------------------------------------------------------------------------

/** Apple Pay entries still open after NOT_ARRIVED_DAYS. Lighter than loading them. */
export function notArrivedWhere(now = today()): Prisma.PendingEntryWhereInput {
  return { origin: 'APPLE_PAY', date: { lte: addDays(now, -NOT_ARRIVED_DAYS) }, legs: { some: { status: 'OPEN' } } };
}

/**
 * Cleans Apple Pay entries the bank never sent (probably declined), as "not arrived". Only when
 * the bank sent new data after the tap: no data says nothing about the purchase. Kept as
 * EXPIRED, so the owner can restore it.
 */
export async function expireNotArrived(db: Db, now = today()): Promise<number> {
  const entries = await db.pendingEntry.findMany({
    where: notArrivedWhere(now),
    include: { legs: { where: { status: 'OPEN' }, include: { account: { include: { connection: true } } } } },
  });
  let cleaned = 0;
  for (const entry of entries) {
    const heardSince = entry.legs.every((l) => {
      const at = l.account.connection?.lastIngestAt;
      return !!at && at.getTime() > entry.createdAt.getTime();
    });
    if (!heardSince) continue;
    const ids = entry.legs.map((l) => l.id);
    await db.pendingLeg.updateMany({ where: { id: { in: ids } }, data: { status: 'EXPIRED', closedAt: new Date() } });
    await db.pendingEntry.update({ where: { id: entry.id }, data: { expiredBy: 'NOT_ARRIVED' } });
    await touchEntry(db, entry.id);
    await audit(db, { entity: 'pending', entityId: entry.id, action: 'update', actor: 'SYSTEM', diff: { legs: ids, status: 'EXPIRED', expiredBy: 'NOT_ARRIVED', date: toYmd(entry.date) } });
    cleaned += 1;
  }
  return cleaned;
}
