/**
 * "Novas transações": what the banks sent since the owner last looked, to categorize and tag
 * Família right away. Plus the sync status the header shows (next Pluggy update, running).
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { toApiTransactions } from '../../ledger/api-shape.js';
import { checkOnLogin, isSyncRunning } from '../../sync/sync.service.js';

/** Money that moved in or out (transfers between own accounts and bill payments are left out). */
const inboxWhere = {
  source: 'PLUGGY',
  deletedAt: null,
  acknowledgedAt: null,
  nature: { in: ['EXPENSE', 'INCOME', 'REFUND'] },
} satisfies Prisma.TransactionWhereInput;

export async function inboxRoutes(app: FastifyInstance) {
  app.get('/', async () => {
    const rows = await prisma.transaction.findMany({ where: inboxWhere, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], take: 200 });
    // Which of them closed a pending entry, so the owner can undo it.
    const matched = await prisma.pendingLeg.findMany({
      where: { status: 'MATCHED', transactionId: { in: rows.map((r) => r.id) } },
      select: { id: true, transactionId: true, matchedBy: true, entry: { select: { description: true } } },
    });
    const pendingMatches = matched.map((m) => ({ legId: m.id, transactionId: m.transactionId!, matchedBy: m.matchedBy, description: m.entry.description }));
    return { success: true, data: { count: rows.length, transactions: await toApiTransactions(prisma, rows), pendingMatches } };
  });

  /** Marks as seen the given transactions, or everything in the inbox. */
  app.post('/ack', async (request) => {
    const { ids } = z.object({ ids: z.array(z.string().uuid()).max(500).optional() }).parse(request.body ?? {});
    const { count } = await prisma.transaction.updateMany({
      where: ids ? { id: { in: ids }, acknowledgedAt: null } : { acknowledgedAt: null, deletedAt: null, source: 'PLUGGY' },
      data: { acknowledgedAt: new Date() },
    });
    return { success: true, data: { acknowledged: count } };
  });
}

export async function syncStatusRoutes(app: FastifyInstance) {
  app.get('/status', async () => {
    const connections = await prisma.connection.findMany({ where: { isActive: true } });
    const now = Date.now();
    const upcoming = connections.map((c) => c.nextAutoSyncAt?.getTime()).filter((t): t is number => !!t);
    const future = upcoming.filter((t) => t > now);
    const dataAt = connections.map((c) => c.providerUpdatedAt?.getTime() ?? 0);
    return {
      success: true,
      data: {
        // Earliest next daily refresh by Pluggy; if one is overdue, Recta is waiting for it.
        nextUpdateAt: future.length ? new Date(Math.min(...future)).toISOString() : null,
        overdue: upcoming.some((t) => t <= now),
        // Banks whose daily Pluggy refresh is more than 15 min late.
        late: connections.filter((c) => c.nextAutoSyncAt && c.nextAutoSyncAt.getTime() < now - 15 * 60_000).map((c) => c.institutionName ?? 'Banco'),
        lastDataAt: dataAt.length ? new Date(Math.max(...dataAt)).toISOString() : null,
        // Last time Recta imported anything: the web app refetches its screens when it moves.
        lastImportAt: (() => {
          const at = connections.map((c) => c.lastIngestAt?.getTime() ?? 0).filter(Boolean);
          return at.length ? new Date(Math.max(...at)).toISOString() : null;
        })(),
        running: isSyncRunning(),
        newTransactions: await prisma.transaction.count({ where: inboxWhere }),
      },
    };
  });

  /** Called when the owner opens Recta: looks for new data in the background (at most every 10 min). */
  app.post('/check', async () => ({ success: true, data: { started: checkOnLogin() } }));
}
