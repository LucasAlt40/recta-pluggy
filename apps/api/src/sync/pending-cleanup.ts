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

export function cleanPending(now = today()): Promise<number> {
  running ??= (async () => {
    if (!(await hasExpired(now))) return 0;
    await lastSync();
    return serialized(() =>
      prisma.$transaction(
        async (db) => {
          await runPendingMatching(db);
          return expirePending(db, now);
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
