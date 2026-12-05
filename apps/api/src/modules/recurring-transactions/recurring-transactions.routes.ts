import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Category, RecurringRule, RecurrenceFrequency } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { BadRequestError, NotFoundError } from '../../shared/errors/index.js';
import { calendarDate, categoryNameInput, nonZeroMoney } from '../../shared/http.js';
import { HOUSEHOLD_ID, toApiTransactions } from '../../ledger/api-shape.js';
import { categoryNameOf, requireCategoryByName } from '../../ledger/categories.js';
import { addDays, addMonths, today, toYmd } from '../../ledger/dates.js';
import { dec, num } from '../../ledger/money.js';
import { classify, createEntry, runInTransaction } from '../../ledger/transactions.js';

const frequency = z.enum(['DAILY', 'WEEKLY', 'BIWEEKLY', 'MONTHLY', 'YEARLY']);

export function nextOccurrence(date: Date, f: RecurrenceFrequency): Date {
  switch (f) {
    case 'DAILY':
      return addDays(date, 1);
    case 'WEEKLY':
      return addDays(date, 7);
    case 'BIWEEKLY':
      return addDays(date, 14);
    case 'MONTHLY':
      return addMonths(date, 1);
    case 'YEARLY':
      return addMonths(date, 12);
  }
}

/** k-th occurrence counted from `anchor` (monthly ones keep the anchor's day: 31/01 → 28/02 → 31/03). */
function occurrence(anchor: Date, f: RecurrenceFrequency, k: number): Date {
  switch (f) {
    case 'DAILY':
      return addDays(anchor, k);
    case 'WEEKLY':
      return addDays(anchor, 7 * k);
    case 'BIWEEKLY':
      return addDays(anchor, 14 * k);
    case 'MONTHLY':
      return addMonths(anchor, k);
    case 'YEARLY':
      return addMonths(anchor, 12 * k);
  }
}

function toApi(r: RecurringRule & { category: Category | null }) {
  return {
    id: r.id,
    householdId: HOUSEHOLD_ID,
    description: r.description ?? '',
    amount: Math.abs(num(r.amount)),
    signedAmount: num(r.amount),
    nature: r.nature,
    categoryName: categoryNameOf(r.category),
    accountId: r.accountId,
    frequency: r.frequency,
    startDate: r.startDate,
    endDate: r.endDate,
    nextRunAt: r.nextDate,
    isActive: r.isActive,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/** Nature and signed amount from account + category, like a normal entry. */
async function ruleMoney(accountId: string, categoryName: string, amount: number) {
  const account = await prisma.account.findUnique({ where: { id: accountId } });
  if (!account) throw new NotFoundError('Account');
  const category = await requireCategoryByName(prisma, categoryName);
  const { nature, amount: signed } = classify(account, category.kind === 'INCOME' ? 'INCOME' : 'EXPENSE', dec(amount));
  return { categoryId: category.id, nature, amount: signed };
}

const idParam = z.object({ recurringId: z.string().uuid() });

export async function recurringTransactionRoutes(app: FastifyInstance) {
  app.get('/', async (request) => {
    const { isActive } = z.object({ isActive: z.enum(['true', 'false']).optional() }).parse(request.query);
    const rows = await prisma.recurringRule.findMany({
      where: isActive ? { isActive: isActive === 'true' } : {},
      include: { category: true },
      orderBy: { nextDate: 'asc' },
    });
    return { success: true, data: rows.map(toApi) };
  });

  app.get('/due', async () => {
    const rows = await prisma.recurringRule.findMany({ where: { isActive: true, nextDate: { lte: today() } }, include: { category: true } });
    return { success: true, data: rows.map(toApi) };
  });

  // Future occurrences of the active rules (read-only, never touch balances). Used by the
  // "Futuras" tab of the transactions page; `isNext` marks the one POST /:id/execute launches.
  app.get('/projections', async (request) => {
    const { from, to } = z.object({ from: calendarDate, to: calendarDate }).parse(request.query);
    if (to < from) throw new BadRequestError('to must not be before from');
    if (to.getTime() - from.getTime() > 400 * 86_400_000) throw new BadRequestError('Range is limited to 400 days');
    const rows = await prisma.recurringRule.findMany({
      where: { isActive: true, nextDate: { lte: to } },
      include: { category: true, account: { select: { id: true, name: true, type: true } } },
      orderBy: { nextDate: 'asc' },
    });
    const out = [];
    for (const r of rows) {
      const anchor = r.nextDate;
      for (let k = 0; k < 500; k += 1) {
        const date = occurrence(anchor, r.frequency, k);
        if (date > to || (r.endDate && date > r.endDate)) break;
        if (date < from) continue;
        const ymd = toYmd(date);
        out.push({
          id: `${r.id}:${ymd}`,
          projected: true as const,
          isNext: k === 0,
          recurringTransactionId: r.id,
          date: ymd,
          type: num(r.amount) > 0 ? ('INCOME' as const) : ('EXPENSE' as const),
          amount: Math.abs(num(r.amount)),
          categoryName: categoryNameOf(r.category),
          description: r.description,
          accountId: r.accountId,
          account: r.account,
          frequency: r.frequency,
        });
      }
    }
    out.sort((a, b) => a.date.localeCompare(b.date));
    return { success: true, data: out };
  });

  app.get('/:recurringId', async (request) => {
    const { recurringId } = idParam.parse(request.params);
    const r = await prisma.recurringRule.findUnique({ where: { id: recurringId }, include: { category: true } });
    if (!r) throw new NotFoundError('Recurring transaction');
    return { success: true, data: toApi(r) };
  });

  app.post('/', async (request, reply) => {
    const input = z
      .object({
        accountId: z.string().uuid(),
        categoryName: categoryNameInput,
        amount: nonZeroMoney,
        description: z.string().max(255).optional(),
        frequency,
        startDate: calendarDate,
        endDate: calendarDate.optional(),
        nextRunAt: calendarDate.optional(),
        isActive: z.boolean().default(true),
      })
      .parse(request.body);
    const money = await ruleMoney(input.accountId, input.categoryName, input.amount);
    const r = await prisma.recurringRule.create({
      data: {
        accountId: input.accountId,
        ...money,
        description: input.description,
        frequency: input.frequency,
        startDate: input.startDate,
        endDate: input.endDate,
        nextDate: input.nextRunAt ?? input.startDate,
        isActive: input.isActive,
      },
      include: { category: true },
    });
    return reply.status(201).send({ success: true, data: toApi(r) });
  });

  app.patch('/:recurringId', async (request) => {
    const { recurringId } = idParam.parse(request.params);
    const input = z
      .object({
        accountId: z.string().uuid().optional(),
        categoryName: categoryNameInput.optional(),
        amount: nonZeroMoney.optional(),
        description: z.string().max(255).optional(),
        frequency: frequency.optional(),
        startDate: calendarDate.optional(),
        endDate: calendarDate.nullable().optional(),
        nextRunAt: calendarDate.optional(),
        isActive: z.boolean().optional(),
      })
      .parse(request.body);
    const current = await prisma.recurringRule.findUnique({ where: { id: recurringId }, include: { category: true } });
    if (!current) throw new NotFoundError('Recurring transaction');
    const accountId = input.accountId ?? current.accountId;
    const categoryName = input.categoryName ?? categoryNameOf(current.category);
    if (!categoryName) throw new BadRequestError('categoryName is required');
    const money = await ruleMoney(accountId, categoryName, input.amount ?? Math.abs(num(current.amount)));
    const r = await prisma.recurringRule.update({
      where: { id: recurringId },
      data: {
        accountId,
        ...money,
        description: input.description,
        frequency: input.frequency,
        startDate: input.startDate,
        endDate: input.endDate,
        nextDate: input.nextRunAt,
        isActive: input.isActive,
      },
      include: { category: true },
    });
    return { success: true, data: toApi(r) };
  });

  app.delete('/:recurringId', async (request) => {
    const { recurringId } = idParam.parse(request.params);
    await prisma.recurringRule.delete({ where: { id: recurringId } });
    return { success: true, data: { id: recurringId } };
  });

  /** Books the next occurrence as a real transaction and moves the rule forward. */
  app.post('/:recurringId/execute', async (request) => {
    const { recurringId } = idParam.parse(request.params);
    const input = z.object({ date: calendarDate.optional(), paid: z.boolean().optional() }).parse(request.body ?? {});
    const result = await runInTransaction(async (db) => {
      const rule = await db.recurringRule.findUnique({ where: { id: recurringId }, include: { category: true } });
      if (!rule) throw new NotFoundError('Recurring transaction');
      const transaction = await createEntry(db, {
        accountId: rule.accountId,
        direction: rule.amount.isNegative() ? 'EXPENSE' : 'INCOME',
        categoryName: categoryNameOf(rule.category),
        amount: rule.amount.abs(),
        date: input.date ?? rule.nextDate,
        description: rule.description,
        status: input.paid === false ? 'SCHEDULED' : 'POSTED',
        recurringRuleId: rule.id,
      });
      const next = nextOccurrence(rule.nextDate, rule.frequency);
      const finished = rule.endDate && next.getTime() > rule.endDate.getTime();
      await db.recurringRule.update({ where: { id: rule.id }, data: { nextDate: next, isActive: finished ? false : rule.isActive } });
      return { transaction, next };
    });
    return { success: true, data: { transaction: (await toApiTransactions(prisma, [result.transaction]))[0], nextRunAt: result.next } };
  });
}
