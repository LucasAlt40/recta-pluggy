import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { CategorizationRule, Category } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { BadRequestError, NotFoundError } from '../../shared/errors/index.js';
import { categoryNameInput } from '../../shared/http.js';
import { audit } from '../../ledger/audit.js';
import { dec } from '../../ledger/money.js';
import { categoryNameOf, requireCategoryByName } from '../../ledger/categories.js';
import { applyRules, normalizeText, previewRule } from '../../ledger/rules.js';
import { runInTransaction } from '../../ledger/transactions.js';

const direction = z.enum(['ANY', 'OUT', 'IN']);
const nature = z.enum(['INCOME', 'EXPENSE', 'REFUND', 'INTERNAL_TRANSFER', 'IGNORED']);

const ruleBody = z.object({
  pattern: z.string().trim().min(2).max(120),
  direction: direction.default('ANY'),
  accountId: z.string().uuid().nullish(),
  minAmount: z.coerce.number().min(0).nullish(),
  maxAmount: z.coerce.number().min(0).nullish(),
  categoryName: categoryNameInput.nullish(),
  setNature: nature.nullish(),
  setIsFamily: z.boolean().nullish(),
  priority: z.number().int().min(0).max(1000).optional(),
  enabled: z.boolean().optional(),
});

function toApi(r: CategorizationRule & { category?: Category | null }) {
  return {
    id: r.id,
    pattern: r.pattern,
    direction: r.direction,
    accountId: r.accountId,
    minAmount: r.minAmount !== null ? Number(r.minAmount) : null,
    maxAmount: r.maxAmount !== null ? Number(r.maxAmount) : null,
    categoryName: r.category ? categoryNameOf(r.category) : null,
    setNature: r.setNature,
    setIsFamily: r.setIsFamily,
    origin: r.origin,
    priority: r.priority,
    enabled: r.enabled,
    hits: r.hits,
    lastHitAt: r.lastHitAt,
    createdAt: r.createdAt,
  };
}

async function withCategories(rules: CategorizationRule[]) {
  const ids = rules.map((r) => r.setCategoryId).filter((x): x is string => !!x);
  const cats = new Map((await prisma.category.findMany({ where: { id: { in: ids } } })).map((c) => [c.id, c]));
  return rules.map((r) => toApi({ ...r, category: r.setCategoryId ? cats.get(r.setCategoryId) ?? null : null }));
}

async function data(input: z.infer<typeof ruleBody>) {
  if (!input.categoryName && !input.setNature && input.setIsFamily == null) {
    throw new BadRequestError('A regra precisa definir categoria, natureza ou família');
  }
  const category = input.categoryName ? await requireCategoryByName(prisma, input.categoryName) : null;
  return {
    pattern: normalizeText(input.pattern),
    direction: input.direction,
    accountId: input.accountId ?? null,
    minAmount: input.minAmount ?? null,
    maxAmount: input.maxAmount ?? null,
    setCategoryId: category?.id ?? null,
    setNature: input.setNature ?? null,
    setIsFamily: input.setIsFamily ?? null,
    ...(input.priority !== undefined ? { priority: input.priority } : {}),
    ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
  };
}

export async function ruleRoutes(app: FastifyInstance) {
  app.get('/', async () => {
    const rules = await prisma.categorizationRule.findMany({ orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }] });
    return { success: true, data: await withCategories(rules) };
  });

  /** How many bank transactions a rule would match, with a few examples. */
  app.post('/preview', async (request) => {
    const input = z
      .object({
        pattern: z.string().trim().min(1).max(120),
        direction: direction.default('ANY'),
        accountId: z.string().uuid().nullish(),
        minAmount: z.coerce.number().min(0).nullish(),
        maxAmount: z.coerce.number().min(0).nullish(),
      })
      .parse(request.body);
    return {
      success: true,
      data: await previewRule(prisma, {
        pattern: normalizeText(input.pattern),
        direction: input.direction,
        accountId: input.accountId ?? null,
        minAmount: input.minAmount != null ? dec(input.minAmount) : null,
        maxAmount: input.maxAmount != null ? dec(input.maxAmount) : null,
      }),
    };
  });

  /** Creates a rule and applies it to past transactions right away. */
  app.post('/', async (request, reply) => {
    const input = ruleBody.parse(request.body);
    const { rule, changed } = await runInTransaction(async (db) => {
      const created = await db.categorizationRule.create({ data: await data(input) });
      await audit(db, { entity: 'rule', entityId: created.id, action: 'create', diff: created });
      return { rule: created, changed: await applyRules(db) };
    });
    return reply.status(201).send({ success: true, data: { rule: (await withCategories([await prisma.categorizationRule.findUniqueOrThrow({ where: { id: rule.id } })]))[0], changed } });
  });

  app.patch('/:ruleId', async (request) => {
    const { ruleId } = z.object({ ruleId: z.string().uuid() }).parse(request.params);
    const input = ruleBody.parse(request.body);
    const changed = await runInTransaction(async (db) => {
      const current = await db.categorizationRule.findUnique({ where: { id: ruleId } });
      if (!current) throw new NotFoundError('Rule');
      await db.categorizationRule.update({ where: { id: ruleId }, data: { ...(await data(input)), origin: 'USER' } });
      return applyRules(db);
    });
    const rule = await prisma.categorizationRule.findUniqueOrThrow({ where: { id: ruleId } });
    return { success: true, data: { rule: (await withCategories([rule]))[0], changed } };
  });

  /** Deleting a rule returns its transactions to the bank's category (owner edits stay). */
  app.delete('/:ruleId', async (request) => {
    const { ruleId } = z.object({ ruleId: z.string().uuid() }).parse(request.params);
    const changed = await runInTransaction(async (db) => {
      const current = await db.categorizationRule.findUnique({ where: { id: ruleId } });
      if (!current) throw new NotFoundError('Rule');
      await db.categorizationRule.delete({ where: { id: ruleId } });
      await audit(db, { entity: 'rule', entityId: ruleId, action: 'delete', diff: current });
      return applyRules(db);
    });
    return { success: true, data: { id: ruleId, changed } };
  });
}
