import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { env } from '../../shared/config/env.js';
import { prisma } from '../../shared/db/prisma.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../shared/errors/index.js';
import { balancesFor } from '../../ledger/balances.js';
import { toApiAccount } from '../../ledger/api-shape.js';
import { audit } from '../../ledger/audit.js';
import { pluggyClient, syncConnection } from '../../sync/sync.service.js';

const idParam = z.object({ connectionId: z.string().uuid() });

async function listConnections() {
  const connections = await prisma.connection.findMany({
    where: { isActive: true },
    orderBy: { createdAt: 'asc' },
    include: {
      accounts: { orderBy: { name: 'asc' } },
      syncRuns: { orderBy: { startedAt: 'desc' }, take: 1 },
    },
  });
  const accounts = connections.flatMap((c) => c.accounts);
  const balances = await balancesFor(prisma, accounts);
  return connections.map(({ accounts: accs, syncRuns, ...c }) => ({
    ...c,
    accounts: accs.map((a) => ({ ...toApiAccount(a, balances.get(a.id)!), numberMasked: a.numberMasked, providerBalanceAt: a.providerBalanceAt })),
    lastRun: syncRuns[0] ?? null,
  }));
}

/** Clear message instead of a generic error when Recta cannot (or must not) talk to Pluggy. */
function requirePluggy(): void {
  if (pluggyClient()) return;
  throw new BadRequestError(
    env.SYNC_ENABLED
      ? 'Configure PLUGGY_CLIENT_ID e PLUGGY_CLIENT_SECRET no .env do servidor'
      : 'A sincronização está desligada neste servidor (SYNC_ENABLED=false)',
  );
}

export async function connectionRoutes(app: FastifyInstance) {
  app.get('/', async () => ({
    success: true,
    data: { configured: pluggyClient() !== null, connections: await listConnections() },
  }));

  /** Registers a Meu Pluggy item by id and imports it right away. */
  app.post('/', async (request, reply) => {
    const { itemId } = z.object({ itemId: z.string().trim().uuid('O ID do item tem formato de UUID') }).parse(request.body);
    requirePluggy();
    const existing = await prisma.connection.findUnique({ where: { pluggyItemId: itemId } });
    if (existing?.isActive) throw new ConflictError('Esta conexão já está cadastrada');
    const connection = existing
      ? await prisma.connection.update({ where: { id: existing.id }, data: { isActive: true } })
      : await prisma.connection.create({ data: { pluggyItemId: itemId, mode: 'MEUPLUGGY' } });
    await audit(prisma, { entity: 'connection', entityId: connection.id, action: 'create', diff: { pluggyItemId: itemId } });
    // A reconnection in Meu Pluggy replaces an item: check the others first (one cheap status call
    // each), so an item Pluggy no longer finds hands its accounts over instead of being duplicated.
    const others = await prisma.connection.findMany({ where: { isActive: true, id: { not: connection.id } } });
    for (const other of others) await syncConnection(other.id, 'SCHEDULE').catch(() => undefined);
    const result = await syncConnection(connection.id, 'CONNECT', { force: true });
    return reply.status(201).send({ success: true, data: { connectionId: connection.id, result } });
  });

  app.post('/:connectionId/sync', async (request) => {
    const { connectionId } = idParam.parse(request.params);
    requirePluggy();
    const connection = await prisma.connection.findUnique({ where: { id: connectionId } });
    if (!connection || !connection.isActive) throw new NotFoundError('Connection');
    return { success: true, data: await syncConnection(connectionId, 'MANUAL', { force: true }) };
  });

  app.get('/:connectionId/runs', async (request) => {
    const { connectionId } = idParam.parse(request.params);
    const runs = await prisma.syncRun.findMany({ where: { connectionId }, orderBy: { startedAt: 'desc' }, take: 50 });
    return { success: true, data: runs };
  });

  /**
   * Stops syncing a connection. Imported accounts and their history stay (marked inactive);
   * the authorization itself is managed in Meu Pluggy.
   */
  app.delete('/:connectionId', async (request) => {
    const { connectionId } = idParam.parse(request.params);
    const connection = await prisma.connection.findUnique({ where: { id: connectionId } });
    if (!connection) throw new NotFoundError('Connection');
    await prisma.$transaction([
      prisma.connection.update({ where: { id: connectionId }, data: { isActive: false } }),
      prisma.account.updateMany({ where: { connectionId }, data: { isActive: false } }),
    ]);
    await audit(prisma, { entity: 'connection', entityId: connectionId, action: 'delete', diff: { pluggyItemId: connection.pluggyItemId } });
    return { success: true, data: { id: connectionId } };
  });
}
