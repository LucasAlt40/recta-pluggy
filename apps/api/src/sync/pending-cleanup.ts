/**
 * Cleans pending entries after the monthly deadline (the 5th). Before cleaning, gives the banks
 * one last chance: sync and match. A bank that fails or hangs does not hold the cleaning. Does
 * not depend on SYNC_ENABLED, except for that last sync.
 */
import cron from 'node-cron';
import type { FastifyBaseLogger } from 'fastify';
import { env, isTest } from '../shared/config/env.js';
import { prisma } from '../shared/db/prisma.js';
import { today } from '../ledger/dates.js';
import { expirePending, hasExpired } from '../ledger/pending-entries.js';
import { expireNotArrived, notArrivedWhere } from '../ledger/wallet.js';
import { runPendingMatching } from '../ledger/pending-match.js';
import { SYNC_TX_TIMEOUT_MS } from './limits.js';
import { serialized } from './queue.js';
import { pluggyClient, syncAll } from './sync.service.js';

const LAST_SYNC_MAX_MS = 5 * 60_000;

async function lastSync(): Promise<void> {
  if (!env.SYNC_ENABLED || !pluggyClient()) return;
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, LAST_SYNC_MAX_MS);
    timer.unref();
  });
  await Promise.race([syncAll('SCHEDULE').catch(() => undefined), timeout]);
  clearTimeout(timer);
}

let running: Promise<number> | null = null;

/** Apple Pay taps the bank never sent: no extra sync, the bank must have sent data since anyway. */
async function cleanNotArrived(now: Date): Promise<number> {
  if (!(await prisma.pendingEntry.count({ where: notArrivedWhere(now) }))) return 0;
  return serialized(() =>
    prisma.$transaction(
      async (db) => {
        await runPendingMatching(db);
        return expireNotArrived(db, now);
      },
      { timeout: SYNC_TX_TIMEOUT_MS },
    ),
  );
}

export function cleanPending(now = today()): Promise<number> {
  running ??= (async () => {
    const notArrived = await cleanNotArrived(now);
    if (!(await hasExpired(now))) return notArrived;
    await lastSync();
    return serialized(() =>
      prisma.$transaction(
        async (db) => {
          await runPendingMatching(db);
          return notArrived + (await expirePending(db, now));
        },
        { timeout: SYNC_TX_TIMEOUT_MS },
      ),
    );
  })().finally(() => {
    running = null;
  });
  return running;
}

export function startPendingCleanup(log: FastifyBaseLogger): void {
  if (isTest) return;
  const run = () =>
    cleanPending()
      .then((cleaned) => cleaned && log.info({ cleaned }, 'pending entries cleaned after the deadline'))
      .catch((error) => log.error({ err: error }, 'pending cleanup failed'));
  // Hourly (a no-op except after the 5th) and at start, in case Recta was off on the 6th.
  cron.schedule('1 * * * *', () => void run(), { timezone: 'America/Sao_Paulo' });
  setTimeout(() => void run(), 20_000).unref();
}
