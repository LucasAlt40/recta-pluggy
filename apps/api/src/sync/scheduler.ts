import cron from 'node-cron';
import type { FastifyBaseLogger } from 'fastify';
import { env, isTest } from '../shared/config/env.js';
import { pluggyClient, syncAll, syncDueConnections } from './sync.service.js';

/**
 * Background checks: a cheap status call per connection every few hours (SYNC_CRON) and one
 * shortly after start, so data missed while the app was down is picked up. Meu Pluggy
 * refreshes once a day, so checking more often only shortens the delay to see it.
 */
export function startSyncScheduler(log: FastifyBaseLogger): void {
  if (isTest || !env.SYNC_ENABLED) return;
  if (!pluggyClient()) {
    log.info('Pluggy credentials not set: bank sync disabled');
    return;
  }
  const run = (trigger: 'SCHEDULE' | 'STARTUP') =>
    syncAll(trigger)
      .then((results) => log.info({ results: results.map((r) => r.outcome) }, `sync ${trigger.toLowerCase()} done`))
      .catch((error) => log.error({ err: error }, 'sync failed'));

  cron.schedule(env.SYNC_CRON, () => void run('SCHEDULE'), { timezone: 'America/Sao_Paulo' });
  // Every 5 minutes: connections whose daily Pluggy refresh just happened.
  cron.schedule('*/5 * * * *', () => {
    syncDueConnections()
      .then((results) => results.length && log.info({ results: results.map((r) => r.outcome) }, 'sync after provider update done'))
      .catch((error) => log.error({ err: error }, 'sync after provider update failed'));
  });
  setTimeout(() => void run('STARTUP'), 15_000).unref();
  log.info(`Bank sync scheduled (${env.SYNC_CRON})`);
}
