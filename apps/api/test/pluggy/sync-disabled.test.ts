/** SYNC_ENABLED=false must stop every path to Pluggy, not only the schedule (used when moving servers). */
import { afterEach, describe, expect, it, vi } from 'vitest';

async function load(syncEnabled: string) {
  vi.resetModules();
  vi.stubEnv('PLUGGY_CLIENT_ID', 'test-id');
  vi.stubEnv('PLUGGY_CLIENT_SECRET', 'test-secret');
  vi.stubEnv('SYNC_ENABLED', syncEnabled);
  return import('../../src/sync/sync.service.js');
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('SYNC_ENABLED', () => {
  it('false: no client, no login check, no manual sync, even with credentials', async () => {
    const sync = await load('false');
    expect(sync.pluggyClient()).toBeNull();
    expect(sync.checkOnLogin()).toBe(false);
    await expect(sync.syncConnection('00000000-0000-4000-8000-000000000000', 'MANUAL', { force: true })).rejects.toThrow();
    expect(await sync.syncAll('SCHEDULE')).toEqual([]);
    expect(await sync.syncDueConnections()).toEqual([]);
  });

  it('true: the client is available', async () => {
    const sync = await load('true');
    expect(sync.pluggyClient()).not.toBeNull();
  });
});
