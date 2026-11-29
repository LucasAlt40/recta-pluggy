import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SavingsGoal } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { NotFoundError } from '../../shared/errors/index.js';
import { calendarDate, positiveMoney } from '../../shared/http.js';
import { HOUSEHOLD_ID } from '../../ledger/api-shape.js';
import { dec, num } from '../../ledger/money.js';

const toApi = (g: SavingsGoal) => ({
  id: g.id,
  householdId: HOUSEHOLD_ID,
  name: g.name,
  targetAmount: num(g.targetAmount),
  currentAmount: num(g.currentAmount),
  targetDate: g.targetDate,
  accountId: g.accountId,
  createdAt: g.createdAt,
  updatedAt: g.updatedAt,
});

const idParam = z.object({ goalId: z.string().uuid() });

export async function savingsGoalRoutes(app: FastifyInstance) {
  app.get('/', async () => ({ success: true, data: (await prisma.savingsGoal.findMany({ orderBy: { createdAt: 'asc' } })).map(toApi) }));

  app.get('/:goalId', async (request) => {
    const { goalId } = idParam.parse(request.params);
    const g = await prisma.savingsGoal.findUnique({ where: { id: goalId } });
    if (!g) throw new NotFoundError('Savings goal');
    return { success: true, data: toApi(g) };
  });

  app.post('/', async (request, reply) => {
    const input = z
      .object({
        accountId: z.string().uuid().optional(),
        name: z.string().trim().min(1).max(100),
        targetAmount: positiveMoney,
        currentAmount: z.coerce.number().min(0).default(0),
        targetDate: calendarDate.optional(),
      })
      .parse(request.body);
    const g = await prisma.savingsGoal.create({
      data: { ...input, targetAmount: dec(input.targetAmount), currentAmount: dec(input.currentAmount) },
    });
    return reply.status(201).send({ success: true, data: toApi(g) });
  });

  app.patch('/:goalId', async (request) => {
    const { goalId } = idParam.parse(request.params);
    const input = z
      .object({
        accountId: z.string().uuid().nullable().optional(),
        name: z.string().trim().min(1).max(100).optional(),
        targetAmount: positiveMoney.optional(),
        currentAmount: z.coerce.number().min(0).optional(),
        targetDate: calendarDate.nullable().optional(),
      })
      .parse(request.body);
    const g = await prisma.savingsGoal.update({
      where: { id: goalId },
      data: {
        ...input,
        targetAmount: input.targetAmount !== undefined ? dec(input.targetAmount) : undefined,
        currentAmount: input.currentAmount !== undefined ? dec(input.currentAmount) : undefined,
      },
    });
    return { success: true, data: toApi(g) };
  });

  app.post('/:goalId/add', async (request) => {
    const { goalId } = idParam.parse(request.params);
    const { amount } = z.object({ amount: positiveMoney, description: z.string().max(255).optional() }).parse(request.body);
    const g = await prisma.savingsGoal.update({ where: { id: goalId }, data: { currentAmount: { increment: dec(amount) } } });
    return { success: true, data: toApi(g) };
  });

  app.delete('/:goalId', async (request) => {
    const { goalId } = idParam.parse(request.params);
    await prisma.savingsGoal.delete({ where: { id: goalId } });
    return { success: true, data: { id: goalId } };
  });
}
