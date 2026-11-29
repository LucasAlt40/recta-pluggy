import type { Prisma } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';

type Db = Prisma.TransactionClient | typeof prisma;
export type AuditActorName = 'USER' | 'SYNC' | 'RULE' | 'SYSTEM';

/** Records a change. `diff` is the created/deleted record or { field: [before, after] }. */
export async function audit(
  db: Db,
  entry: { entity: string; entityId: string; action: 'create' | 'update' | 'delete'; actor?: AuditActorName; diff?: unknown },
): Promise<void> {
  await db.auditLog.create({
    data: {
      entity: entry.entity,
      entityId: entry.entityId,
      action: entry.action,
      actor: entry.actor ?? 'USER',
      diff: entry.diff === undefined ? undefined : (JSON.parse(JSON.stringify(entry.diff)) as Prisma.InputJsonValue),
    },
  });
}

/** { field: [before, after] } for the fields that changed. */
export function changes(before: Record<string, unknown>, after: Record<string, unknown>): Record<string, [unknown, unknown]> {
  const out: Record<string, [unknown, unknown]> = {};
  for (const key of Object.keys(after)) {
    const a = before[key];
    const b = after[key];
    if (JSON.stringify(a) !== JSON.stringify(b)) out[key] = [a, b];
  }
  return out;
}
