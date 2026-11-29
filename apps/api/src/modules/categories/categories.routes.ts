import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../shared/db/prisma.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../shared/errors/index.js';
import { HOUSEHOLD_ID } from '../../ledger/api-shape.js';
import { audit } from '../../ledger/audit.js';
import type { Category } from '../../generated/prisma/client.js';

const kind = z.enum(['INCOME', 'EXPENSE']);
const color = z.string().regex(/^#[0-9A-Fa-f]{6}$/);

/** System categories are addressed by key (id = "FOOD"), custom ones by uuid. */
function toApi(c: Category) {
  return {
    id: c.key ?? c.id,
    name: c.name,
    type: c.kind,
    color: c.color,
    icon: c.icon,
    isSystem: c.isSystem,
    householdId: c.isSystem ? undefined : HOUSEHOLD_ID,
  };
}

async function findByApiId(id: string) {
  return /^[0-9a-f-]{36}$/i.test(id) ? prisma.category.findUnique({ where: { id } }) : prisma.category.findUnique({ where: { key: id } });
}

export async function categoryRoutes(app: FastifyInstance) {
  app.get('/', async (request) => {
    const { type } = z.object({ type: kind.optional() }).parse(request.query);
    const rows = await prisma.category.findMany({
      where: { archived: false, ...(type ? { kind: type } : {}) },
      orderBy: [{ isSystem: 'desc' }, { name: 'asc' }],
    });
    return { success: true, data: rows.map(toApi) };
  });

  app.get('/:id', async (request) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const category = await findByApiId(id);
    if (!category) throw new NotFoundError('Category');
    return { success: true, data: toApi(category) };
  });

  app.post('/', async (request, reply) => {
    const input = z
      .object({ name: z.string().trim().min(1).max(100), type: kind, icon: z.string().max(50).nullish(), color: color.nullish() })
      .parse(request.body);
    const exists = await prisma.category.findFirst({ where: { name: input.name, kind: input.type } });
    if (exists) throw new ConflictError('A category with this name already exists');
    const created = await prisma.category.create({
      data: { name: input.name, kind: input.type, icon: input.icon ?? null, color: input.color ?? null },
    });
    await audit(prisma, { entity: 'category', entityId: created.id, action: 'create', diff: created });
    return reply.status(201).send({ success: true, data: toApi(created) });
  });

  app.patch('/:categoryId', async (request) => {
    const { categoryId } = z.object({ categoryId: z.string().uuid() }).parse(request.params);
    const input = z
      .object({ name: z.string().trim().min(1).max(100).optional(), icon: z.string().max(50).nullish(), color: color.nullish() })
      .parse(request.body);
    const current = await prisma.category.findUnique({ where: { id: categoryId } });
    if (!current) throw new NotFoundError('Category');
    if (current.isSystem) throw new BadRequestError('System categories cannot be edited');
    const updated = await prisma.category.update({ where: { id: categoryId }, data: input });
    return { success: true, data: toApi(updated) };
  });

  app.delete('/:categoryId', async (request, reply) => {
    const { categoryId } = z.object({ categoryId: z.string().uuid() }).parse(request.params);
    const current = await prisma.category.findUnique({ where: { id: categoryId } });
    if (!current) throw new NotFoundError('Category');
    if (current.isSystem) throw new BadRequestError('System categories cannot be deleted');
    const inUse = await prisma.transaction.count({ where: { categoryId } });
    if (inUse > 0) {
      return reply.status(400).send({ success: false, error: { code: 'CATEGORY_IN_USE', message: 'Category is used by transactions' } });
    }
    await prisma.category.delete({ where: { id: categoryId } });
    await audit(prisma, { entity: 'category', entityId: categoryId, action: 'delete', diff: current });
    return reply.status(204).send();
  });
}
