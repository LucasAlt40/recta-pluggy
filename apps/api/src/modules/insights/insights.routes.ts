/** Insights (M11): findings over the ledger; the owner can dismiss each one. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../shared/db/prisma.js';
import { dismissInsight, insights } from '../../ledger/insights.js';
import { runInTransaction } from '../../ledger/transactions.js';

export async function insightRoutes(app: FastifyInstance) {
  app.get('/', async () => ({ success: true, data: await insights(prisma) }));

  app.post('/dismiss', async (request) => {
    const { key, title } = z.object({ key: z.string().min(3).max(200), title: z.string().max(200).optional() }).parse(request.body);
    await runInTransaction((db) => dismissInsight(db, key, title));
    return { success: true, data: { key } };
  });
}
