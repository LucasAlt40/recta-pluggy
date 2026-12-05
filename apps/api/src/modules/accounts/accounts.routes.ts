import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../shared/db/prisma.js';
import { BadRequestError, NotFoundError } from '../../shared/errors/index.js';
import { calendarDate, positiveMoney } from '../../shared/http.js';
import { balanceOf, balancesFor } from '../../ledger/balances.js';
import { HOUSEHOLD_ID, toApiAccount, toApiTransactions } from '../../ledger/api-shape.js';
import { audit, changes } from '../../ledger/audit.js';
import { today } from '../../ledger/dates.js';
import { pendingEffects } from '../../ledger/pending.js';
import { applyFamilyCard } from '../../ledger/rules.js';
import { dec } from '../../ledger/money.js';
import { adjustBalanceTo, createTransfer, runInTransaction } from '../../ledger/transactions.js';

const accountType = z.enum(['CHECKING', 'SAVINGS', 'CREDIT', 'CASH', 'INVESTMENT']);
const color = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const day = z.number().int().min(1).max(31);

const createSchema = z.object({
  name: z.string().trim().min(1).max(100),
  type: accountType,
  // Starting balance. For cards: debt already owed (positive).
  balance: z.coerce.number().default(0),
  currency: z.string().length(3).default('BRL'),
  color: color.optional(),
  icon: z.string().max(50).optional(),
  creditLimit: z.coerce.number().positive().optional(),
  dueDay: day.optional(),
  closingDay: day.optional(),
  bestDayOffset: z.number().int().min(1).max(30).optional(),
  linkedAccountId: z.string().uuid().optional(),
});

const updateSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  // Setting `balance` books an adjustment so the history explains the change.
  balance: z.coerce.number().optional(),
  isActive: z.boolean().optional(),
  includeInNetWorth: z.boolean().optional(),
  color: color.nullable().optional(),
  icon: z.string().max(50).nullable().optional(),
  creditLimit: z.coerce.number().positive().nullable().optional(),
  dueDay: day.nullable().optional(),
  closingDay: day.nullable().optional(),
  bestDayOffset: z.number().int().min(1).max(30).nullable().optional(),
  linkedAccountId: z.string().uuid().nullable().optional(),
  // Cards: "available limit today" typed by the owner; the difference to the computed one
  // is booked as an adjustment of the used amount.
  availableLimit: z.coerce.number().min(0).optional(),
});

const idParam = z.object({ accountId: z.string().uuid() });

async function shapeAll(includeInactive: boolean) {
  const accounts = await prisma.account.findMany({
    where: includeInactive ? {} : { isActive: true },
    orderBy: [{ type: 'asc' }, { name: 'asc' }],
  });
  const [balances, effects] = await Promise.all([balancesFor(prisma, accounts), pendingEffects(prisma)]);
  return accounts.map((a) => toApiAccount(a, balances.get(a.id)!, effects));
}

async function shapeOne(accountId: string) {
  const account = await prisma.account.findUnique({ where: { id: accountId } });
  if (!account) throw new NotFoundError('Account');
  return toApiAccount(account, await balanceOf(prisma, account), await pendingEffects(prisma));
}

/** Balance as the owner types it: bank balance, or card debt (positive). */
function signedTarget(type: string, typed: number) {
  return type === 'CREDIT' ? dec(typed).neg() : dec(typed);
}

const OPEN_FINANCE_READ_ONLY = 'Esta conta vem do Open Finance e não pode ser editada nem excluída no Recta.';

export async function accountRoutes(app: FastifyInstance) {
  app.get('/', async (request) => {
    const { includeInactive } = z.object({ includeInactive: z.enum(['true', 'false']).default('false').transform((v) => v === 'true') }).parse(request.query);
    const accounts = await shapeAll(includeInactive);
    const totals = new Map<string, number>();
    for (const a of accounts) {
      if (!a.isActive || !a.includeInNetWorth) continue;
      const signed = a.type === 'CREDIT' ? -a.balance : a.balance;
      totals.set(a.currency, (totals.get(a.currency) ?? 0) + signed);
    }
    return { success: true, data: { accounts, totals: [...totals].map(([currency, amount]) => ({ currency, amount })) } };
  });

  app.get('/available', async (request) => {
    const { includeInactive } = z.object({ includeInactive: z.enum(['true', 'false']).default('false').transform((v) => v === 'true') }).parse(request.query);
    return { success: true, data: { accounts: await shapeAll(includeInactive), hasPersonalAccounts: false } };
  });

  app.get('/summary', async () => {
    const accounts = await shapeAll(false);
    const byType: Record<string, { count: number; total: number }> = {};
    const byCurrency: Record<string, number> = {};
    for (const a of accounts) {
      byType[a.type] ??= { count: 0, total: 0 };
      byType[a.type].count += 1;
      byType[a.type].total += a.balance;
      byCurrency[a.currency] = (byCurrency[a.currency] ?? 0) + (a.type === 'CREDIT' ? -a.balance : a.balance);
    }
    return { success: true, data: { totalAccounts: accounts.length, byType, byCurrency } };
  });

  app.get('/:accountId', async (request) => {
    const { accountId } = idParam.parse(request.params);
    return { success: true, data: await shapeOne(accountId) };
  });

  app.post('/', async (request, reply) => {
    const input = createSchema.parse(request.body);
    const isCard = input.type === 'CREDIT';
    let color = input.color;
    if (input.linkedAccountId) {
      const linked = await prisma.account.findUnique({ where: { id: input.linkedAccountId } });
      if (!linked || linked.type === 'CREDIT') throw new BadRequestError('Linked account must be a bank account');
      color ??= linked.color ?? undefined;
    }
    const account = await runInTransaction(async (db) => {
      const created = await db.account.create({
        data: {
          name: input.name,
          type: input.type,
          currency: input.currency,
          color,
          icon: input.icon,
          openingBalance: dec(input.balance),
          creditLimit: isCard && input.creditLimit ? dec(input.creditLimit) : null,
          dueDay: isCard ? input.dueDay : null,
          closingDay: isCard ? input.closingDay : null,
          bestDayOffset: isCard ? input.bestDayOffset ?? 10 : null,
          linkedAccountId: input.linkedAccountId,
        },
      });
      await audit(db, { entity: 'account', entityId: created.id, action: 'create', diff: created });
      return created;
    });
    return reply.status(201).send({ success: true, data: await shapeOne(account.id) });
  });

  app.patch('/:accountId', async (request) => {
    const { accountId } = idParam.parse(request.params);
    const input = updateSchema.parse(request.body);
    await runInTransaction(async (db) => {
      const current = await db.account.findUnique({ where: { id: accountId } });
      if (!current) throw new NotFoundError('Account');
      const { balance, availableLimit, ...fields } = input;
      // Open Finance accounts are the bank's: nothing about them is edited in Recta.
      if (current.source === 'PLUGGY') throw new BadRequestError(OPEN_FINANCE_READ_ONLY);
      const updated = await db.account.update({
        where: { id: accountId },
        data: {
          ...fields,
          creditLimit: fields.creditLimit === undefined ? undefined : fields.creditLimit === null ? null : dec(fields.creditLimit),
        },
      });
      await audit(db, { entity: 'account', entityId: accountId, action: 'update', diff: changes(current, updated) });
      if (balance !== undefined) {
        const now = await balanceOf(db, updated);
        await adjustBalanceTo(db, accountId, signedTarget(updated.type, balance), now.balance);
      } else if (availableLimit !== undefined && updated.type === 'CREDIT' && updated.creditLimit) {
        const now = await balanceOf(db, updated);
        const targetDebt = dec(updated.creditLimit).sub(availableLimit);
        await adjustBalanceTo(db, accountId, targetDebt.neg(), now.balance);
      }
    });
    return { success: true, data: await shapeOne(accountId) };
  });

  /**
   * PUT /accounts/:id/family-card — marks a card as the family's (its purchases count as Família
   * unless tagged otherwise). Also for Open Finance cards: it is the owner's tag, not bank data.
   */
  app.put('/:accountId/family-card', async (request) => {
    const { accountId } = idParam.parse(request.params);
    const { familyCard } = z.object({ familyCard: z.boolean() }).parse(request.body);
    const changed = await runInTransaction(async (db) => {
      const current = await db.account.findUnique({ where: { id: accountId } });
      if (!current) throw new NotFoundError('Account');
      if (current.type !== 'CREDIT') throw new BadRequestError('Só cartões de crédito podem ser da família.');
      if (current.familyCard === familyCard) return 0;
      await db.account.update({ where: { id: accountId }, data: { familyCard } });
      await audit(db, { entity: 'account', entityId: accountId, action: 'update', diff: { familyCard: [current.familyCard, familyCard] } });
      return applyFamilyCard(db, accountId);
    });
    return { success: true, data: { account: await shapeOne(accountId), changed } };
  });

  app.post('/:accountId/adjust-balance', async (request) => {
    const { accountId } = idParam.parse(request.params);
    const { newBalance } = z.object({ newBalance: z.coerce.number(), reason: z.string().max(255).optional() }).parse(request.body);
    await runInTransaction(async (db) => {
      const account = await db.account.findUnique({ where: { id: accountId } });
      if (!account) throw new NotFoundError('Account');
      if (account.source === 'PLUGGY') throw new BadRequestError('O saldo desta conta vem do banco (Pluggy) e não pode ser ajustado à mão');
      const now = await balanceOf(db, account);
      await adjustBalanceTo(db, accountId, signedTarget(account.type, newBalance), now.balance);
    });
    return { success: true, data: await shapeOne(accountId) };
  });

  app.delete('/:accountId', async (request) => {
    const { accountId } = idParam.parse(request.params);
    const account = await prisma.account.findUnique({ where: { id: accountId } });
    if (!account) throw new NotFoundError('Account');
    if (account.source === 'PLUGGY') throw new BadRequestError(`${OPEN_FINANCE_READ_ONLY} Para tirá-la do Recta, remova a conexão em Conexões.`);
    // Transactions belong to their account; deleting the account deletes its history.
    const deletedTransactions = await prisma.transaction.count({ where: { accountId } });
    await runInTransaction(async (db) => {
      await db.account.delete({ where: { id: accountId } });
      await audit(db, { entity: 'account', entityId: accountId, action: 'delete', diff: account });
    });
    return { success: true, data: { id: accountId, householdId: HOUSEHOLD_ID, deletedTransactions } };
  });

  app.post('/transfer', async (request, reply) => {
    const input = z
      .object({
        fromAccountId: z.string().uuid(),
        toAccountId: z.string().uuid(),
        amount: positiveMoney,
        description: z.string().max(255).optional(),
        date: calendarDate.optional(),
      })
      .parse(request.body);
    const legs = await runInTransaction((db) => createTransfer(db, { ...input, amount: dec(input.amount), date: input.date ?? today() }));
    return reply.status(201).send({ success: true, data: { transactions: await toApiTransactions(prisma, [legs.out, legs.in]) } });
  });
}

