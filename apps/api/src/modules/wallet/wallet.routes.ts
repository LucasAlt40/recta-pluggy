/**
 * Apple Pay (iPhone Shortcuts). POST /api/wallet/apple-pay is called by the Shortcut with a Bearer
 * token instead of the session cookie; everything else here is the owner's, with a session.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { UnauthorizedError } from '../../shared/errors/index.js';
import { positiveMoney } from '../../shared/http.js';
import { dec } from '../../ledger/money.js';
import { checkWalletToken, createWalletToken, ignoreTap, mapCard, markWalletSeen, receiveTap, resolveTap, revokeWalletToken, walletOverview } from '../../ledger/wallet.js';
import { SYNC_TX_TIMEOUT_MS } from '../../sync/limits.js';
import { serialized } from '../../sync/queue.js';

/** Reached with the token, without session or CSRF header (see app.ts). */
export const WALLET_TAP_ROUTE = 'POST /api/wallet/apple-pay';

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });

const write = <T>(fn: (db: Prisma.TransactionClient) => Promise<T>) =>
  serialized(() => prisma.$transaction(fn, { timeout: SYNC_TX_TIMEOUT_MS, maxWait: 10_000 }));

const STATUS_CODE = { CREATED: 201, DUPLICATE: 200, UNMAPPED_CARD: 202, NO_AMOUNT: 202, FOREIGN: 202, IGNORED: 200 } as const;

export async function walletRoutes(app: FastifyInstance): Promise<void> {
  app.post('/apple-pay', { bodyLimit: 8 * 1024 }, async (request, reply) => {
    // The time of the purchase: taken on arrival, before any wait in the write queue.
    const receivedAt = new Date();
    if (!(await checkWalletToken(request.headers.authorization))) throw new UnauthorizedError('Token inválido');
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return reply.status(400).send({ success: false, error: { code: 'BAD_BODY', message: 'Envie um JSON com valor, estabelecimento e cartao.' } });
    }
    const result = await write((db) => receiveTap(db, body as Record<string, unknown>, receivedAt));
    request.log.info({ tap: result.tapId, status: result.status }, 'apple pay tap');
    return reply.status(STATUS_CODE[result.status]).send({ success: true, data: result });
  });

  app.get('/', async () => ({ success: true, data: await walletOverview() }));

  app.post('/seen', async (request) => {
    const { until } = z.object({ until: z.string().datetime() }).parse(request.body);
    await write((db) => markWalletSeen(db, new Date(until)));
    return { success: true, data: { seen: true } };
  });

  /** Shown once: only its hash is stored. A new one replaces the old. */
  app.post('/token', async (_request, reply) => reply.status(201).send({ success: true, data: { token: await createWalletToken() } }));

  app.delete('/token', async () => {
    await revokeWalletToken();
    return { success: true, data: { revoked: true } };
  });

  app.put('/cards/:id', async (request) => {
    const { id } = idParam.parse(request.params);
    const { accountId } = z.object({ accountId: uuid.nullable() }).parse(request.body);
    const result = await write((db) => mapCard(db, id, accountId));
    return { success: true, data: result };
  });

  app.post('/taps/:id/resolve', async (request) => {
    const { id } = idParam.parse(request.params);
    const body = z.object({ amount: positiveMoney.refine((v) => v < 1e9).optional(), accountId: uuid.optional() }).parse(request.body);
    const pendingEntryId = await write((db) => resolveTap(db, id, { amount: body.amount !== undefined ? dec(body.amount) : undefined, accountId: body.accountId }));
    return { success: true, data: { pendingEntryId } };
  });

  app.post('/taps/:id/ignore', async (request) => {
    const { id } = idParam.parse(request.params);
    await write((db) => ignoreTap(db, id));
    return { success: true, data: { ignored: true } };
  });
}
