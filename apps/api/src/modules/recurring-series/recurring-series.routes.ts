/** Recurring series found in the bank history (M10). */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../shared/db/prisma.js';
import { NotFoundError } from '../../shared/errors/index.js';
import { audit } from '../../ledger/audit.js';
import { toApiTransactions } from '../../ledger/api-shape.js';
import { dec } from '../../ledger/money.js';
import { detectRecurring, seriesToApi } from '../../ledger/recurring.js';
import { runInTransaction, LONG_TX_TIMEOUT_MS } from '../../ledger/transactions.js';

export async function recurringSeriesRoutes(app: FastifyInstance) {
  app.get('/', async () => {
    const rows = await prisma.recurringSeries.findMany({ orderBy: [{ isActive: 'desc' }, { expectedAmount: 'desc' }] });
    return { success: true, data: rows.map(seriesToApi) };
  });

  app.get('/:seriesId/transactions', async (request) => {
    const { seriesId } = z.object({ seriesId: z.string().uuid() }).parse(request.params);
    const rows = await prisma.transaction.findMany({ where: { recurringSeriesId: seriesId, deletedAt: null }, orderBy: { date: 'desc' } });
    return { success: true, data: await toApiTransactions(prisma, rows) };
  });

  /** Re-detects from the stored history (the sync does this too). */
  app.post('/detect', async () => {
    const counters = await runInTransaction((db) => detectRecurring(db), LONG_TX_TIMEOUT_MS);
    return { success: true, data: counters };
  });

  /** Owner's decision: confirm / ignore, rename, set the expected amount. */
  app.patch('/:seriesId', async (request) => {
    const { seriesId } = z.object({ seriesId: z.string().uuid() }).parse(request.params);
    const input = z
      .object({
        status: z.enum(['SUGGESTED', 'CONFIRMED', 'IGNORED']).optional(),
        name: z.string().trim().min(1).max(120).optional(),
        expectedAmount: z.coerce.number().positive().optional(),
      })
      .parse(request.body);
    const updated = await runInTransaction(async (db) => {
      const current = await db.recurringSeries.findUnique({ where: { id: seriesId } });
      if (!current) throw new NotFoundError('Recurring series');
      const row = await db.recurringSeries.update({
        where: { id: seriesId },
        // Renaming or adjusting the amount means the owner reviewed it: it is confirmed (unless a status was sent).
        data: {
          ...input,
          ...(input.expectedAmount !== undefined ? { expectedAmount: dec(input.expectedAmount) } : {}),
          ...(!input.status && (input.name || input.expectedAmount !== undefined) ? { status: 'CONFIRMED' as const } : {}),
        },
      });
      await audit(db, { entity: 'recurring_series', entityId: seriesId, action: 'update', diff: { before: { status: current.status, name: current.name }, after: input } });
      return row;
    });
    return { success: true, data: seriesToApi(updated) };
  });
}
