/** After a clean start, alerts wait until every bank has been tried once (totals are partial before that). */
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as insightsModule from '../../src/ledger/insights.js';
import { setPluggyClientForTests, syncConnection } from '../../src/sync/sync.service.js';
import { bankAccount, createFakePluggy, item } from '../helpers/fake-pluggy.js';
import { prisma, resetDatabase } from '../helpers/db.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

beforeEach(resetDatabase);
afterEach(() => {
  setPluggyClientForTests(null);
  vi.restoreAllMocks();
});
afterAll(() => prisma.$disconnect());

it('avisos só depois que todos os bancos foram tentados', async () => {
  const fake = createFakePluggy();
  for (const id of [A, B]) {
    fake.items.set(id, item(id));
    fake.accounts.set(id, [bankAccount(`acc-${id}`, id, 100)]);
  }
  setPluggyClientForTests(fake.client);
  const a = await prisma.connection.create({ data: { pluggyItemId: A } });
  const b = await prisma.connection.create({ data: { pluggyItemId: B } });
  const runCounters = async (id: string) =>
    (await prisma.syncRun.findFirstOrThrow({ where: { connectionId: id }, orderBy: { startedAt: 'desc' } })).counters as Record<string, number>;

  // Overdue financing: an alert that exists from the start, whatever the banks send.
  const financing = { kind: 'DEBT' as const, value: 1000, valuedAt: new Date('2026-01-01') };
  await prisma.manualAsset.create({
    data: {
      ...financing, name: 'Financiamento', installmentAmount: 100, totalInstallments: 10, paidInstallments: 0,
      paidCountedAt: new Date(Date.now() - 90 * 86_400_000), firstDueDate: new Date(Date.now() - 60 * 86_400_000),
    },
  });
  expect((await insightsModule.insights(prisma)).some((i) => i.severity !== 'info')).toBe(true);

  await syncConnection(a.id, 'STARTUP');
  expect((await runCounters(a.id)).insightNotifications).toBe(0);
  expect(await prisma.notification.count()).toBe(0);

  await syncConnection(b.id, 'STARTUP');
  expect((await runCounters(b.id)).insightNotifications).toBeGreaterThan(0);
});
