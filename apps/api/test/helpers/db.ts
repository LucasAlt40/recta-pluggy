import { prisma } from '../../src/shared/db/prisma.js';
import { Prisma } from '../../src/generated/prisma/client.js';
import { parseYmd } from '../../src/ledger/dates.js';

/** Tables seeded by the baseline migration; kept (custom rows removed) on reset. */
const SEEDED = new Set(['_prisma_migrations', 'categories', 'preferences']);

/** Empties every table except the seeded ones. */
export async function resetDatabase(): Promise<void> {
  const rows = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public'`;
  const list = rows.filter((r) => !SEEDED.has(r.tablename)).map((r) => `"public"."${r.tablename}"`);
  if (list.length) await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list.join(', ')} RESTART IDENTITY CASCADE`);
  await prisma.category.deleteMany({ where: { isSystem: false } });
}

type AccountType = 'CHECKING' | 'SAVINGS' | 'CREDIT' | 'CASH' | 'INVESTMENT';

export async function createAccount(opts: {
  name?: string;
  type: AccountType;
  openingBalance?: number;
  creditLimit?: number;
  closingDay?: number;
  dueDay?: number;
}) {
  return prisma.account.create({
    data: {
      name: opts.name ?? opts.type,
      type: opts.type,
      openingBalance: new Prisma.Decimal(opts.openingBalance ?? 0),
      creditLimit: opts.creditLimit !== undefined ? new Prisma.Decimal(opts.creditLimit) : null,
      closingDay: opts.closingDay,
      dueDay: opts.dueDay,
    },
  });
}

/** Calendar date: d('2026-04-10'). */
export const d = (ymd: string) => parseYmd(ymd);

export { prisma };
