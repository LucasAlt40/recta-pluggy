import type { Category, Prisma } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';
import { BadRequestError } from '../shared/errors/index.js';

type Db = Prisma.TransactionClient | typeof prisma;

export const CUSTOM_PREFIX = 'CUSTOM:';

/**
 * The web app addresses categories by "categoryName": the system key (e.g. "FOOD") or
 * "CUSTOM:<id>" for categories the owner created. In the database every category is a row.
 */
export function categoryNameOf(category: Pick<Category, 'id' | 'key'> | null | undefined): string | null {
  if (!category) return null;
  return category.key ?? `${CUSTOM_PREFIX}${category.id}`;
}

export async function findCategoryByName(db: Db, categoryName: string): Promise<Category | null> {
  if (categoryName.startsWith(CUSTOM_PREFIX)) {
    const id = categoryName.slice(CUSTOM_PREFIX.length);
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    return db.category.findUnique({ where: { id } });
  }
  return db.category.findUnique({ where: { key: categoryName } });
}

export async function requireCategoryByName(db: Db, categoryName: string): Promise<Category> {
  const category = await findCategoryByName(db, categoryName);
  if (!category) throw new BadRequestError(`Unknown category: ${categoryName}`);
  return category;
}

/** id → categoryName for a whole result set (one query). */
export async function categoryNameMap(db: Db = prisma): Promise<Map<string, { name: string; display: string; color: string | null; kind: string }>> {
  const rows = await db.category.findMany({ select: { id: true, key: true, name: true, color: true, kind: true } });
  return new Map(rows.map((c) => [c.id, { name: categoryNameOf(c)!, display: c.name, color: c.color, kind: c.kind }]));
}
