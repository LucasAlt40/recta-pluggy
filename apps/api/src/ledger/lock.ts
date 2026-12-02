import type { Prisma } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';

/**
 * Holds one transaction row until the database transaction ends. The sync reads many rows and
 * writes them much later (minutes, on a Raspberry Pi), while the owner may be editing one of them.
 * Whoever writes the owner's fields locks the row and reads it AGAIN before deciding what to write,
 * so nobody works from an old copy. Locks only the row: edits do not wait for the whole sync.
 */
export async function lockTransactionRow(db: Prisma.TransactionClient | typeof prisma, id: string): Promise<void> {
  await db.$queryRaw`SELECT 1 FROM transactions WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
}
