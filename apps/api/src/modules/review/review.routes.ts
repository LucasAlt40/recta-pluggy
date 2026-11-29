import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { toApiTransactions } from '../../ledger/api-shape.js';
import { linkManually, runMatching } from '../../ledger/matching.js';
import { reconcile } from '../../ledger/reconciliation.js';
import { addDays, today } from '../../ledger/dates.js';
import { runInTransaction, updateProviderTransaction } from '../../ledger/transactions.js';

/**
 * "Pendências": what Recta could not settle on its own and the owner may want to look at.
 */
/**
 * Investment moves inside one account (automatic investment, its yield, fund applications) never
 * have a counterpart in another account: they are not something to review.
 */
const INVESTMENT_CATEGORIES = ['Automatic investment', 'Proceeds interests and dividends', 'Mutual funds', 'Investments', 'Fixed income', 'Variable income', 'Pension'];

const unmatchedWhere = () =>
  ({
    nature: { in: ['INTERNAL_TRANSFER', 'CARD_BILL_PAYMENT'] },
    deletedAt: null,
    reviewDismissedAt: null,
    transferOut: null,
    transferIn: null,
    date: { lte: addDays(today(), -4), gte: addDays(today(), -120) },
    OR: [{ providerCategory: null }, { providerCategory: { notIn: INVESTMENT_CATEGORIES } }],
  }) satisfies Prisma.TransactionWhereInput;

export async function reviewRoutes(app: FastifyInstance) {
  app.get('/', async () => {
    // Transfer legs without a counterpart, settled for a few days (fresh ones may still match).
    const unmatched = await prisma.transaction.findMany({ where: unmatchedWhere(), orderBy: { date: 'desc' }, take: 200 });
    const reconciliation = await reconcile(prisma);
    return {
      success: true,
      data: {
        unmatchedTransfers: await toApiTransactions(prisma, unmatched),
        reconciliation,
        counts: {
          unmatchedTransfers: unmatched.length,
          divergences: reconciliation.filter((r) => r.status === 'DIVERGENT').length,
        },
      },
    };
  });

  /** "Está tudo certo": dismisses every transfer currently in the list (e.g. accounts not connected). */
  app.post('/transactions/dismiss-all', async () => {
    const { count } = await prisma.transaction.updateMany({ where: unmatchedWhere(), data: { reviewDismissedAt: new Date() } });
    return { success: true, data: { dismissed: count } };
  });

  /** Dismiss an item: it stays as it is and leaves the list. */
  app.post('/transactions/:transactionId/dismiss', async (request) => {
    const { transactionId } = z.object({ transactionId: z.string().uuid() }).parse(request.params);
    await prisma.transaction.update({ where: { id: transactionId }, data: { reviewDismissedAt: new Date() } });
    return { success: true, data: { id: transactionId } };
  });

  /** Re-classify an unmatched leg (e.g. it was really an expense or income). */
  app.post('/transactions/:transactionId/nature', async (request) => {
    const { transactionId } = z.object({ transactionId: z.string().uuid() }).parse(request.params);
    const { nature } = z.object({ nature: z.enum(['INCOME', 'EXPENSE', 'INTERNAL_TRANSFER', 'IGNORED']) }).parse(request.body);
    const updated = await runInTransaction(async (db) => {
      const t = await updateProviderTransaction(db, transactionId, { nature });
      return db.transaction.update({ where: { id: t.id }, data: { reviewDismissedAt: new Date() } });
    });
    return { success: true, data: (await toApiTransactions(prisma, [updated]))[0] };
  });

  /** Link two legs by hand. */
  app.post('/links', async (request) => {
    const { outTransactionId, inTransactionId } = z.object({ outTransactionId: z.string().uuid(), inTransactionId: z.string().uuid() }).parse(request.body);
    await runInTransaction((db) => linkManually(db, outTransactionId, inTransactionId));
    return { success: true, data: { outTransactionId, inTransactionId } };
  });

  /** Run matching now (normally runs after each sync). */
  app.post('/match', async () => ({ success: true, data: await runInTransaction((db) => runMatching(db)) }));
}
