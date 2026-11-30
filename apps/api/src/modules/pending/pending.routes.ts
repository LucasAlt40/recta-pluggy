/** Pending entries (M13): registered by the owner, closed by what the bank sends. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { calendarDate, categoryNameInput, monthParam, optionalUuid, positiveMoney } from '../../shared/http.js';
import { today, toYmd } from '../../ledger/dates.js';
import { dec } from '../../ledger/money.js';
import { isNoticeOpen, reviewWindow } from '../../ledger/pending.js';
import {
  closePending,
  createPending,
  getPending,
  keepPending,
  legsFor,
  listPending,
  restorePending,
  shapeBankTransaction,
  updatePending,
  type PendingInput,
} from '../../ledger/pending-entries.js';
import { alreadyArrived, linkChoices, linkManually, reject, runPendingMatching, suggestions, unlink } from '../../ledger/pending-match.js';
import { replaceableFor } from '../../ledger/projection.js';
import { SYNC_TX_TIMEOUT_MS } from '../../sync/limits.js';
import { serialized } from '../../sync/queue.js';

const uuid = z.string().uuid();

const entrySchema = z.object({
  kind: z.enum(['EXPENSE', 'INCOME', 'TRANSFER', 'BILL_PAYMENT']),
  accountId: uuid,
  toAccountId: optionalUuid,
  amount: positiveMoney.refine((v) => v < 1e12, 'Amount is too large'),
  date: calendarDate,
  installments: z.number().int().min(1).max(72).default(1),
  description: z.string().max(255).nullish(),
  notes: z.string().max(1000).nullish(),
  categoryName: categoryNameInput.nullish(),
  isFamily: z.boolean().default(false),
  billMonth: monthParam.nullish(),
  replaces: z
    .object({ ref: z.string().regex(/^(SERIES|RULE|FINANCING):[0-9a-f-]{36}$/i), date: calendarDate, label: z.string().max(255) })
    .nullish(),
});

const createSchema = entrySchema.extend({
  requestKey: uuid,
  links: z.array(z.object({ accountId: uuid, transactionId: uuid })).max(2).default([]),
  notThese: z.array(uuid).max(200).default([]),
});

const toInput = (body: z.infer<typeof entrySchema>): PendingInput => ({ ...body, amount: dec(body.amount) });

/** Every write waits for the sync's post-processing, so both never touch the same row. */
const write = <T>(fn: (db: Prisma.TransactionClient) => Promise<T>) =>
  serialized(() => prisma.$transaction(fn, { timeout: SYNC_TX_TIMEOUT_MS, maxWait: 10_000 }));

const idParam = z.object({ id: uuid });
const legParam = z.object({ legId: uuid });

export async function pendingRoutes(app: FastifyInstance) {
  app.get('/', async (request) => {
    const { state } = z.object({ state: z.enum(['open', 'history']).default('open') }).parse(request.query);
    const [entries, suggested] = await Promise.all([listPending(state), state === 'open' ? suggestions(prisma) : []]);
    return {
      success: true,
      data: { entries, suggestions: suggested.map((s) => ({ legId: s.legId, entryId: s.entryId, transaction: shapeBankTransaction(s.transaction) })) },
    };
  });

  /** What to tell the owner when Recta opens: the monthly notice and what was cleaned. */
  app.get('/status', async () => {
    const now = today();
    const waiting = (await listPending('open')).filter((e) => e.legs.some((l) => l.status === 'OPEN') && isNoticeOpen(e.reviewMonth, now));
    const deadlines = waiting.map((e) => toYmd(reviewWindow(e.reviewMonth).deadline)).sort();
    const accountIds = [...new Set(waiting.flatMap((e) => e.legs.filter((l) => l.status === 'OPEN').map((l) => l.accountId)))];
    const accounts = await prisma.account.findMany({
      where: { id: { in: accountIds } },
      select: { connection: { select: { id: true, institutionName: true, providerUpdatedAt: true, lastSuccessAt: true } } },
    });
    // Banks without new data for more than a day: the entry may only be waiting for them.
    const stale = new Map<string, { institution: string; dataAt: string | null }>();
    for (const { connection: c } of accounts) {
      if (!c) continue;
      const dataAt = c.providerUpdatedAt ?? c.lastSuccessAt;
      if (!dataAt || Date.now() - dataAt.getTime() > 30 * 3_600_000) stale.set(c.id, { institution: c.institutionName ?? 'Banco', dataAt: dataAt?.toISOString() ?? null });
    }
    const expired = await prisma.pendingEntry.findMany({
      where: { legs: { some: { status: 'EXPIRED', expirySeenAt: null } } },
      select: { id: true },
    });
    return {
      success: true,
      data: {
        notice: waiting.length ? { deadline: deadlines[0], entryIds: waiting.map((e) => e.id), staleBanks: [...stale.values()] } : null,
        expiredIds: expired.map((e) => e.id),
      },
    };
  });

  app.post('/expired/ack', async () => {
    await prisma.pendingLeg.updateMany({ where: { status: 'EXPIRED', expirySeenAt: null }, data: { expirySeenAt: new Date() } });
    return { success: true, data: { acknowledged: true } };
  });

  /** Before saving: did it already arrive? Does it stand for something already expected? */
  app.post('/check', async (request) => {
    const input = toInput(entrySchema.parse(request.body));
    const legs = await legsFor(prisma, input);
    const arrived = await alreadyArrived(prisma, { kind: input.kind, date: input.date, installments: input.installments, description: input.description ?? null }, legs);
    return {
      success: true,
      data: {
        arrived: arrived.map((a) => ({ accountId: a.accountId, transaction: shapeBankTransaction(a.transaction) })),
        replaces: await replaceableFor(prisma, { account: legs[0].account, amount: legs[0].amount, date: input.date, kind: input.kind }),
      },
    };
  });

  app.post('/', async (request, reply) => {
    const { requestKey, links, notThese, ...body } = createSchema.parse(request.body);
    const id = await write((db) => createPending(db, requestKey, toInput(body), { links, notThese }));
    return reply.status(201).send({ success: true, data: await getPending(id) });
  });

  app.patch('/:id', async (request) => {
    const { id } = idParam.parse(request.params);
    const input = toInput(entrySchema.parse(request.body));
    await write((db) => updatePending(db, id, input));
    return { success: true, data: await getPending(id) };
  });

  const action = z.enum(['keep', 'settle', 'remove', 'restore']);
  const act = async (db: Prisma.TransactionClient, id: string, name: z.infer<typeof action>, legId?: string) => {
    if (name === 'keep') return keepPending(db, id);
    if (name === 'restore') return restorePending(db, id);
    return closePending(db, id, name === 'settle' ? 'SETTLED' : 'REMOVED', legId);
  };

  /** Several at once ("resolver todos"); all or nothing. */
  app.post('/bulk', async (request) => {
    const body = z.object({ action: z.enum(['keep', 'settle', 'remove']), ids: z.array(uuid).min(1).max(500) }).parse(request.body);
    await write(async (db) => {
      for (const id of new Set(body.ids)) await act(db, id, body.action);
    });
    return { success: true, data: { updated: new Set(body.ids).size } };
  });

  app.post('/:id/:action', async (request) => {
    const params = idParam.extend({ action }).parse(request.params);
    const { legId } = z.object({ legId: optionalUuid }).parse(request.body ?? {});
    await write((db) => act(db, params.id, params.action, legId));
    return { success: true, data: await getPending(params.id) };
  });

  // --------------------------------------------------------------------------
  // One side and one bank transaction
  // --------------------------------------------------------------------------

  app.get('/legs/:legId/choices', async (request) => {
    const { legId } = legParam.parse(request.params);
    return { success: true, data: (await linkChoices(prisma, legId)).map(shapeBankTransaction) };
  });

  app.post('/legs/:legId/link', async (request) => {
    const { legId } = legParam.parse(request.params);
    const { transactionId } = z.object({ transactionId: uuid }).parse(request.body);
    await write((db) => linkManually(db, legId, transactionId));
    return { success: true, data: { legId } };
  });

  app.post('/legs/:legId/unlink', async (request) => {
    const { legId } = legParam.parse(request.params);
    await write(async (db) => {
      await unlink(db, legId);
      await runPendingMatching(db); // another transaction may be the right one
    });
    return { success: true, data: { legId } };
  });

  app.post('/legs/:legId/reject', async (request) => {
    const { legId } = legParam.parse(request.params);
    const { transactionId } = z.object({ transactionId: uuid }).parse(request.body);
    await write((db) => reject(db, legId, transactionId));
    return { success: true, data: { legId } };
  });
}
