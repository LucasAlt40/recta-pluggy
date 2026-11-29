import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Budget, Category } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { ConflictError, NotFoundError } from '../../shared/errors/index.js';
import { calendarDate, categoryNameInput, monthParam, positiveMoney } from '../../shared/http.js';
import { HOUSEHOLD_ID } from '../../ledger/api-shape.js';
import { categoryNameOf, requireCategoryByName } from '../../ledger/categories.js';
import { monthKey, monthRange, parts, shiftMonthKey, utcDate } from '../../ledger/dates.js';
import { dec, num } from '../../ledger/money.js';
import { categoryTotals, pnlRows, totalsOf } from '../../ledger/reports.js';

const kind = z.enum(['INCOME', 'EXPENSE']);
const GENERAL = 'GENERAL';

const firstOfMonth = (d: Date) => utcDate(parts(d).year, parts(d).month, 1);

function toApi(b: Budget & { category: Category | null }) {
  return {
    id: b.id,
    householdId: HOUSEHOLD_ID,
    categoryName: b.category ? categoryNameOf(b.category)! : GENERAL,
    monthlyLimit: num(b.limit),
    month: b.month,
    type: b.kind,
    createdAt: b.createdAt,
    updatedAt: b.updatedAt,
  };
}

export async function budgetRoutes(app: FastifyInstance) {
  app.get('/', async () => {
    const rows = await prisma.budget.findMany({ include: { category: true }, orderBy: [{ month: 'desc' }] });
    return { success: true, data: rows.map(toApi) };
  });

  app.get('/summary', async (request) => {
    const q = z.object({ month: monthParam.optional(), startDate: calendarDate.optional() }).parse(request.query);
    const month = q.month ?? monthKey(q.startDate ?? new Date());
    const { start, end } = monthRange(month);
    const rows = await pnlRows(prisma, start, end);
    const totals = totalsOf(rows);
    const byCategory = new Map((await categoryTotals(prisma, rows)).map((c) => [c.categoryId, c]));
    const budgets = await prisma.budget.findMany({ where: { month: start }, include: { category: true } });
    const items = budgets.map((b) => {
      const c = b.categoryId ? byCategory.get(b.categoryId) : undefined;
      const spending = b.categoryId
        ? num(b.kind === 'EXPENSE' ? c?.expense ?? dec(0) : c?.income ?? dec(0))
        : num(b.kind === 'EXPENSE' ? totals.expenses : totals.income);
      const limit = num(b.limit);
      return {
        budgetId: b.id,
        categoryName: b.category ? categoryNameOf(b.category)! : GENERAL,
        categoryColor: b.category?.color ?? undefined,
        monthlyLimit: limit,
        spending,
        remaining: limit - spending,
        percentage: limit > 0 ? (spending / limit) * 100 : 0,
        isOverBudget: spending > limit,
      };
    });
    return {
      success: true,
      data: { budgets: items, totalLimit: items.reduce((s, b) => s + b.monthlyLimit, 0), totalSpending: items.reduce((s, b) => s + b.spending, 0) },
    };
  });

  app.get('/:budgetId', async (request) => {
    const { budgetId } = z.object({ budgetId: z.string().uuid() }).parse(request.params);
    const b = await prisma.budget.findUnique({ where: { id: budgetId }, include: { category: true } });
    if (!b) throw new NotFoundError('Budget');
    return { success: true, data: toApi(b) };
  });

  /**
   * Budget suggestions from real spending: average of the 3 full months before `month` per expense
   * category (refunds lower it), rounded up to R$ 50, categories from R$ 50/month on. Categories that
   * already have a budget that month are left out. With `apply`, the chosen ones are created.
   */
  app.post('/suggest', async (request) => {
    const input = z
      .object({ month: monthParam, apply: z.array(categoryNameInput).max(60).optional() })
      .parse(request.body);
    const { start } = monthRange(input.month);
    const from = monthRange(shiftMonthKey(input.month, -3)).start;
    const to = monthRange(shiftMonthKey(input.month, -1)).end;
    const cats = await categoryTotals(prisma, await pnlRows(prisma, from, to));
    const existing = new Set((await prisma.budget.findMany({ where: { month: start, kind: 'EXPENSE' } })).map((b) => b.categoryId));
    const categories = new Map((await prisma.category.findMany()).map((c) => [c.id, c]));
    const suggestions = cats
      .filter((c) => c.categoryId && !existing.has(c.categoryId))
      .map((c) => ({ category: categories.get(c.categoryId!)!, average: num(c.expense) / 3 }))
      .filter((c) => c.category && c.average >= 50)
      .map((c) => ({ categoryName: categoryNameOf(c.category)!, name: c.category.name, average: Math.round(c.average * 100) / 100, suggested: Math.ceil(c.average / 50) * 50 }))
      .sort((a, b) => b.average - a.average);
    if (!input.apply) return { success: true, data: { month: input.month, suggestions } };
    const chosen = suggestions.filter((s) => input.apply!.includes(s.categoryName));
    for (const s of chosen) {
      const category = await requireCategoryByName(prisma, s.categoryName);
      await prisma.budget.create({ data: { categoryId: category.id, kind: 'EXPENSE', month: start, limit: dec(s.suggested) } });
    }
    return { success: true, data: { month: input.month, created: chosen.length } };
  });

  app.post('/', async (request, reply) => {
    const input = z
      .object({ categoryName: z.union([z.literal(GENERAL), categoryNameInput]), monthlyLimit: positiveMoney, month: calendarDate, type: kind })
      .parse(request.body);
    const category = input.categoryName === GENERAL ? null : await requireCategoryByName(prisma, input.categoryName);
    const month = firstOfMonth(input.month);
    const exists = await prisma.budget.findFirst({ where: { categoryId: category?.id ?? null, kind: input.type, month } });
    if (exists) throw new ConflictError('There is already a budget for this category and month');
    const created = await prisma.budget.create({
      data: { categoryId: category?.id ?? null, kind: input.type, month, limit: dec(input.monthlyLimit) },
      include: { category: true },
    });
    return reply.status(201).send({ success: true, data: toApi(created) });
  });

  app.patch('/:budgetId', async (request) => {
    const { budgetId } = z.object({ budgetId: z.string().uuid() }).parse(request.params);
    const input = z.object({ monthlyLimit: positiveMoney.optional(), month: calendarDate.optional(), type: kind.optional() }).parse(request.body);
    const updated = await prisma.budget.update({
      where: { id: budgetId },
      data: {
        ...(input.monthlyLimit !== undefined ? { limit: dec(input.monthlyLimit) } : {}),
        ...(input.month ? { month: firstOfMonth(input.month) } : {}),
        ...(input.type ? { kind: input.type } : {}),
      },
      include: { category: true },
    });
    return { success: true, data: toApi(updated) };
  });

  app.delete('/:budgetId', async (request) => {
    const { budgetId } = z.object({ budgetId: z.string().uuid() }).parse(request.params);
    await prisma.budget.delete({ where: { id: budgetId } });
    return { success: true, data: { id: budgetId } };
  });
}
