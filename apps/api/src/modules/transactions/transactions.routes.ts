import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { BadRequestError, NotFoundError } from '../../shared/errors/index.js';
import { calendarDate, categoryNameInput, monthParam, nonZeroMoney, optionalUuid, positiveMoney } from '../../shared/http.js';
import { toApiTransactions } from '../../ledger/api-shape.js';
import { learnFromCorrection } from '../../ledger/rules.js';
import { billForMonth, billMonth, billTotals, billWindowFor } from '../../ledger/bills.js';
import { providerOpenBill } from '../../ledger/balances.js';
import { findCategoryByName } from '../../ledger/categories.js';
import { monthRange, today } from '../../ledger/dates.js';
import { dec, num } from '../../ledger/money.js';
import { pendingEffects } from '../../ledger/pending.js';
import { categoryTotals, heatmap, monthlyRecap, pnlRows, rangeSummary, WHO_VALUES } from '../../ledger/reports.js';
import {
  counterpartOf,
  createEntry,
  createTransfer,
  deleteTransaction,
  ensureInstallmentPlan,
  ignoreProviderTransaction,
  payBill,
  updateProviderTransaction,
  runInTransaction,
  LONG_TX_TIMEOUT_MS,
  updateTransaction,
  type Direction,
} from '../../ledger/transactions.js';

const direction = z.enum(['INCOME', 'EXPENSE']);

const entrySchema = z.object({
  type: z.enum(['INCOME', 'EXPENSE', 'TRANSFER']).optional(),
  accountId: optionalUuid,
  categoryName: categoryNameInput.optional(),
  amount: nonZeroMoney,
  description: z.string().max(255).optional(),
  date: calendarDate,
  notes: z.string().max(1000).optional(),
  paid: z.boolean().default(true),
  fromAccountId: optionalUuid,
  toAccountId: optionalUuid,
  recurringTransactionId: optionalUuid,
  installmentId: z.string().max(64).optional(),
  installmentNumber: z.number().int().positive().optional(),
  totalInstallments: z.number().int().positive().optional(),
});

const patchSchema = z.object({
  accountId: z.string().uuid().optional(),
  categoryName: categoryNameInput.nullable().optional(),
  type: direction.optional(),
  amount: nonZeroMoney.optional(),
  description: z.string().max(255).optional(),
  date: calendarDate.optional(),
  notes: z.string().max(1000).nullable().optional(),
  paid: z.boolean().optional(),
  nature: z.enum(['INCOME', 'EXPENSE', 'REFUND', 'INTERNAL_TRANSFER', 'CARD_BILL_PAYMENT', 'ADJUSTMENT', 'IGNORED']).optional(),
  isFamily: z.boolean().optional(),
});

const listSchema = z.object({
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
  startDate: calendarDate.optional(),
  endDate: calendarDate.optional(),
  month: monthParam.optional(),
  type: z.enum(['INCOME', 'EXPENSE', 'TRANSFER']).optional(),
  categoryName: categoryNameInput.optional(),
  categoryNames: z.string().optional(),
  accountId: z.string().uuid().optional(),
  search: z.string().max(100).optional(),
  /** "Mostrar": mine (not family), family, or pending ("processando" at the bank). */
  show: z.enum(['mine', 'family', 'pending', 'ignored']).optional(),
});

const periodSchema = z.object({ month: monthParam.optional(), startDate: calendarDate.optional(), endDate: calendarDate.optional() });

function period(q: z.infer<typeof periodSchema>) {
  if (q.month) return monthRange(q.month);
  return { start: q.startDate ?? new Date('1970-01-01T00:00:00Z'), end: q.endDate ?? new Date('2999-12-31T00:00:00Z') };
}

async function categoryIdsFor(names: string[]): Promise<string[]> {
  const ids: string[] = [];
  for (const name of names) {
    const c = await findCategoryByName(prisma, name);
    if (c) ids.push(c.id);
  }
  return ids;
}

const statusFor = (paid: boolean | undefined) => (paid === false ? ('SCHEDULED' as const) : paid === true ? ('POSTED' as const) : undefined);

export async function transactionRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------------------
  // Listing and reports
  // ------------------------------------------------------------------------

  app.get('/', async (request) => {
    const q = listSchema.parse(request.query);
    const where: Prisma.TransactionWhereInput = { deletedAt: null, nature: { not: 'IGNORED' } };
    if (q.month || q.startDate || q.endDate) where.date = { gte: period(q).start, lte: period(q).end };
    if (q.accountId) where.accountId = q.accountId;
    // Without an account filter a transfer shows once (its outgoing leg).
    else where.transferIn = null;
    if (q.type === 'INCOME') where.nature = { in: ['INCOME', 'REFUND'] };
    if (q.type === 'EXPENSE') where.nature = 'EXPENSE';
    if (q.type === 'TRANSFER') where.nature = { in: ['INTERNAL_TRANSFER', 'CARD_BILL_PAYMENT'] };
    const names = [...(q.categoryName ? [q.categoryName] : []), ...(q.categoryNames ? q.categoryNames.split(',').filter(Boolean) : [])];
    if (names.length) where.categoryId = { in: await categoryIdsFor(names) };
    if (q.search) {
      // What the list shows (payee, merchant, owner's text) and the bank's raw text; "25,90" also finds the amount.
      const text = { contains: q.search.trim(), mode: 'insensitive' as const };
      const amount = Number(q.search.trim().replace(/\./g, '').replace(',', '.'));
      where.OR = [
        { description: text },
        { providerDescription: text },
        { counterpartyName: text },
        { merchantName: text },
        { notes: text },
        ...(Number.isFinite(amount) && amount > 0 && /\d/.test(q.search) ? [{ amount: { in: [dec(amount), dec(-amount)] } }] : []),
      ];
    }
    if (q.show === 'family') where.isFamily = true;
    if (q.show === 'mine') where.isFamily = false;
    if (q.show === 'pending') where.status = 'PENDING';
    // "Não contadas": the ones the owner (or a rule) took out of the reports, to find and undo.
    if (q.show === 'ignored') where.nature = 'IGNORED';

    const rows = await prisma.transaction.findMany({
      where,
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > q.limit;
    const page = hasMore ? rows.slice(0, q.limit) : rows;
    const total = await prisma.transaction.count({ where });
    return {
      success: true,
      data: await toApiTransactions(prisma, page),
      pagination: { nextCursor: hasMore ? page[page.length - 1].id : null, hasMore, total },
    };
  });

  app.get('/summary', async (request) => {
    const { start, end } = period(periodSchema.parse(request.query));
    return { success: true, data: await rangeSummary(prisma, start, end) };
  });

  app.get('/by-category', async (request) => {
    const { start, end } = period(periodSchema.parse(request.query));
    const totals = await categoryTotals(prisma, await pnlRows(prisma, start, end));
    const data = totals
      .filter((c) => c.categoryName && c.expense.gt(0))
      .sort((a, b) => b.expense.comparedTo(a.expense))
      .map((c) => ({ categoryName: c.categoryName, categoryColor: c.color ?? undefined, total: num(c.expense), count: c.count }));
    return { success: true, data };
  });

  app.get('/monthly-recap', async (request) => {
    const { month } = z.object({ month: monthParam.optional() }).parse(request.query);
    const target = month ?? today().toISOString().slice(0, 7);
    return { success: true, data: await monthlyRecap(prisma, target) };
  });

  app.get('/heatmap', async (request) => {
    const { month } = z.object({ month: monthParam.optional() }).parse(request.query);
    const { who } = z.object({ who: z.enum(WHO_VALUES).default('all') }).parse(request.query);
    return { success: true, data: await heatmap(prisma, month ?? today().toISOString().slice(0, 7), who) };
  });

  app.get('/:transactionId', async (request) => {
    const { transactionId } = z.object({ transactionId: z.string().uuid() }).parse(request.params);
    const t = await prisma.transaction.findUnique({ where: { id: transactionId } });
    if (!t || t.deletedAt) throw new NotFoundError('Transaction');
    return { success: true, data: (await toApiTransactions(prisma, [t]))[0] };
  });

  // ------------------------------------------------------------------------
  // Writes
  // ------------------------------------------------------------------------

  app.post('/', async (request, reply) => {
    const input = entrySchema.parse(request.body);
    const created = await runInTransaction(async (db) => {
      if (input.type === 'TRANSFER') {
        if (!input.fromAccountId || !input.toAccountId) throw new BadRequestError('fromAccountId and toAccountId are required');
        const legs = await createTransfer(db, {
          fromAccountId: input.fromAccountId,
          toAccountId: input.toAccountId,
          amount: dec(Math.abs(input.amount)),
          date: input.date,
          description: input.description,
          notes: input.notes,
        });
        return legs.out;
      }
      if (!input.accountId) throw new BadRequestError('accountId is required');
      return createEntry(db, {
        accountId: input.accountId,
        direction: input.type as Direction | undefined,
        categoryName: input.categoryName,
        amount: dec(Math.abs(input.amount)),
        date: input.date,
        description: input.description,
        notes: input.notes,
        status: statusFor(input.paid),
        recurringRuleId: input.recurringTransactionId,
      });
    });
    return reply.status(201).send({ success: true, data: (await toApiTransactions(prisma, [created]))[0] });
  });

  /** Several entries at once. Items sharing an installmentId become one installment plan. */
  app.post('/batch', async (request, reply) => {
    const { transactions } = z.object({ transactions: z.array(entrySchema).min(1).max(120) }).parse(request.body);
    const created = await runInTransaction(async (db) => {
      const plans = new Map<string, string>();
      const out = [];
      for (const item of transactions) {
        if (!item.accountId) throw new BadRequestError('accountId is required');
        let installmentPlanId: string | undefined;
        if (item.installmentId && item.totalInstallments && item.totalInstallments > 1) {
          if (!plans.has(item.installmentId)) {
            const group = transactions.filter((t) => t.installmentId === item.installmentId);
            const first = group.reduce((a, b) => ((a.installmentNumber ?? 1) <= (b.installmentNumber ?? 1) ? a : b));
            plans.set(
              item.installmentId,
              await ensureInstallmentPlan(db, {
                accountId: item.accountId,
                description: item.description,
                purchaseDate: first.date,
                totalAmount: dec(group.reduce((s, t) => s + Math.abs(t.amount), 0)),
                totalInstallments: item.totalInstallments,
              }),
            );
          }
          installmentPlanId = plans.get(item.installmentId);
        }
        out.push(
          await createEntry(db, {
            accountId: item.accountId,
            direction: item.type === 'INCOME' || item.type === 'EXPENSE' ? item.type : undefined,
            categoryName: item.categoryName,
            amount: dec(Math.abs(item.amount)),
            date: item.date,
            description: item.description,
            notes: item.notes,
            status: statusFor(item.paid),
            installmentPlanId,
            installmentNumber: item.installmentNumber,
            totalInstallments: item.totalInstallments,
          }),
        );
      }
      return out;
    });
    return reply.status(201).send({ success: true, data: { created: created.length, transactions: await toApiTransactions(prisma, created) } });
  });

  app.patch('/:transactionId', async (request) => {
    const { transactionId } = z.object({ transactionId: z.string().uuid() }).parse(request.params);
    const input = patchSchema.parse(request.body);
    const existing = await prisma.transaction.findUnique({ where: { id: transactionId }, select: { source: true, amount: true, date: true, accountId: true } });
    if (existing?.source === 'PLUGGY') {
      const changesBankData =
        (input.amount !== undefined && Math.abs(input.amount) !== Math.abs(existing.amount.toNumber())) ||
        (input.date !== undefined && input.date.getTime() !== existing.date.getTime()) ||
        (input.accountId !== undefined && input.accountId !== existing.accountId);
      if (changesBankData) throw new BadRequestError('Valor, data e conta vêm do banco e não podem ser alterados');
      // The bank's description stays as is; the owner classifies (category, Família, notes, how it counts).
      if (input.description !== undefined) throw new BadRequestError('A descrição vem do banco e não pode ser alterada');
      const { updated, learned } = await runInTransaction(async (db) => {
        const row = await updateProviderTransaction(db, transactionId, {
          description: input.description,
          categoryName: input.categoryName,
          notes: input.notes,
          nature: input.nature,
          isFamily: input.isFamily,
        });
        // Same merchant corrected to the same category again → learn a rule.
        const rule = input.categoryName ? await learnFromCorrection(db, transactionId) : null;
        return { updated: row, learned: rule };
      }, LONG_TX_TIMEOUT_MS);
      return {
        success: true,
        data: (await toApiTransactions(prisma, [updated]))[0],
        learnedRule: learned ? { id: learned.id, pattern: learned.pattern } : null,
      };
    }
    const updated = await runInTransaction((db) =>
      updateTransaction(db, transactionId, {
        accountId: input.accountId,
        direction: input.type,
        categoryName: input.categoryName,
        amount: input.amount !== undefined ? dec(Math.abs(input.amount)) : undefined,
        date: input.date,
        description: input.description,
        notes: input.notes,
        status: statusFor(input.paid),
        isFamily: input.isFamily,
      }),
    );
    return { success: true, data: (await toApiTransactions(prisma, [updated]))[0] };
  });

  app.delete('/batch', async (request) => {
    const { ids } = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) }).parse(request.body);
    const deleted = await runInTransaction(async (db) => {
      const done = new Set<string>();
      for (const id of ids) {
        if (done.has(id)) continue;
        const exists = await db.transaction.findUnique({ where: { id }, select: { id: true, source: true } });
        if (!exists) continue;
        if (exists.source === 'PLUGGY') {
          await ignoreProviderTransaction(db, id);
          done.add(id);
          continue;
        }
        for (const removed of await deleteTransaction(db, id)) done.add(removed);
      }
      return done.size;
    });
    return { success: true, data: { deleted } };
  });

  app.delete('/:transactionId', async (request, reply) => {
    const { transactionId } = z.object({ transactionId: z.string().uuid() }).parse(request.params);
    const existing = await prisma.transaction.findUnique({ where: { id: transactionId }, select: { source: true } });
    if (existing?.source === 'PLUGGY') {
      throw new BadRequestError('Transações do Open Finance não podem ser excluídas. Para não contá-la, escolha "Não contar" em "Como conta".');
    }
    await runInTransaction((db) => deleteTransaction(db, transactionId));
    return reply.status(204).send();
  });

  app.post('/transfers', async (request, reply) => {
    const input = z
      .object({
        fromAccountId: z.string().uuid(),
        toAccountId: z.string().uuid(),
        amount: positiveMoney,
        description: z.string().max(255).optional(),
        notes: z.string().max(1000).optional(),
        date: calendarDate,
      })
      .parse(request.body);
    const legs = await runInTransaction((db) => createTransfer(db, { ...input, amount: dec(input.amount) }));
    return reply.status(201).send({ success: true, data: (await toApiTransactions(prisma, [legs.out]))[0] });
  });

  // ------------------------------------------------------------------------
  // Credit card bills
  // ------------------------------------------------------------------------

  /**
   * The bill that matters now, per card: one that already closed, is not paid yet and is not
   * past due; otherwise the one being filled (containing today). Cards close on different days,
   * so "this month" differs.
   */
  app.get('/credit-cards/current', async () => {
    const cards = await prisma.account.findMany({ where: { type: 'CREDIT', isActive: true } });
    // kind: CLOSED = closed, still to be paid; BILL = the bill being filled now; DEBT_ONLY = connected card whose bank sends neither
    // bills nor purchases (the total is the debt it reports); SHARED = counted on another card.
    const effects = await pendingEffects(prisma);
    const expectedOf = (cardId: string, month: string, due: ReturnType<typeof dec>) => Math.max(0, num(due.add(effects.bills.get(cardId)?.get(month)?.owed ?? 0)));
    const data: Record<string, { month: string; total: number; expectedTotal: number; status: string; dueDate: Date; kind: 'BILL' | 'CLOSED' | 'DEBT_ONLY' | 'SHARED'; sharedWithId: string | null }> = {};
    for (const card of cards) {
      // Right after closing, the new cycle is almost empty: it must not hide the bill to pay.
      const toPay = card.sharedLimitAccountId
        ? []
        : await prisma.cardBill.findMany({
            where: { accountId: card.id, closingDate: { lte: today() }, dueDate: { gte: today() } },
            orderBy: { closingDate: 'asc' },
          });
      let closed: (typeof data)[string] | null = null;
      for (const b of toPay) {
        const t = await billTotals(prisma, card, b);
        if (t.total.lte(0.005)) continue;
        closed = { month: billMonth(b, card), total: num(t.total), expectedTotal: expectedOf(card.id, billMonth(b, card), t.due), status: t.status, dueDate: b.dueDate, kind: 'CLOSED', sharedWithId: null };
        break;
      }
      if (closed) {
        data[card.id] = closed;
        continue;
      }
      const month = billWindowFor(card, today()).month;
      const bill = await billForMonth(prisma, card, month);
      const totals = await billTotals(prisma, card, bill);
      let total = num(totals.total);
      let expectedTotal = expectedOf(card.id, month, totals.due);
      let kind: 'BILL' | 'DEBT_ONLY' | 'SHARED' = card.sharedLimitAccountId ? 'SHARED' : 'BILL';
      // Connected card with nothing imported in the open bill (e.g. no bills at the institution).
      if (card.source === 'PLUGGY' && card.providerBalance !== null && totals.charges.isZero() && !card.sharedLimitAccountId) {
        const hasBills = await prisma.cardBill.count({ where: { accountId: card.id, origin: 'PROVIDER' } });
        if (!hasBills) {
          total = num(providerOpenBill({ providerBalance: card.providerBalance, minimumPayment: card.minimumPayment }));
          expectedTotal = Math.max(0, num(dec(total).sub(effects.cardLimit.get(card.id) ?? 0)));
          kind = 'DEBT_ONLY';
        }
      }
      data[card.id] = { month, total, expectedTotal, status: totals.status, dueDate: bill.dueDate, kind, sharedWithId: card.sharedLimitAccountId };
    }
    return { success: true, data };
  });

  app.get('/credit-cards/:accountId/invoice/:month', async (request) => {
    const { accountId, month } = z.object({ accountId: z.string().uuid(), month: monthParam }).parse(request.params);
    const card = await prisma.account.findUnique({ where: { id: accountId } });
    if (!card) throw new NotFoundError('Account');
    if (card.type !== 'CREDIT') throw new BadRequestError('Account is not a credit card');

    const bill = await billForMonth(prisma, card, month);
    const totals = await billTotals(prisma, card, bill);
    const effects = await pendingEffects(prisma);
    const pendingOwed = effects.bills.get(card.id)?.get(month)?.owed ?? dec(0);
    const charges = await prisma.transaction.findMany({
      where: { cardBillId: bill.id, deletedAt: null },
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
    });
    const paymentLegs = await prisma.transaction.findMany({
      where: { billPayments: { some: { billId: bill.id } }, deletedAt: null },
      orderBy: { date: 'desc' },
    });
    const invoiceTransactions = await toApiTransactions(prisma, [...charges, ...paymentLegs]);
    const paymentTransactions = invoiceTransactions.filter((t) => t.isBillPayment);

    // Connected card whose bank sends neither purchases nor bills (e.g. PicPay): show the debt the
    // bank reports instead of a misleading zero. A card that has imported purchases keeps its real
    // (possibly empty) bill: on the closing day the new bill starts at zero, and the reported
    // "balance" is the whole debt, not this bill.
    const isCurrentBill = billWindowFor(card, today()).month === month;
    const hasImportedData =
      charges.length > 0 ||
      (await prisma.transaction.count({ where: { accountId: card.id, deletedAt: null } })) > 0 ||
      (await prisma.cardBill.count({ where: { accountId: card.id, origin: 'PROVIDER' } })) > 0;
    if (card.source === 'PLUGGY' && card.providerBalance !== null && isCurrentBill && !hasImportedData) {
      const open = card.sharedLimitAccountId ? dec(0) : providerOpenBill({ providerBalance: card.providerBalance, minimumPayment: card.minimumPayment });
      return {
        success: true,
        data: {
          accountId,
          month,
          billId: bill.id,
          periodStart: bill.periodStart,
          closingDate: card.balanceCloseDate ?? bill.closingDate,
          dueDate: card.balanceDueDate ?? bill.dueDate,
          status: open.gt(0) ? 'OPEN' : 'PAID',
          source: 'PROVIDER',
          sharedLimitAccountId: card.sharedLimitAccountId,
          minimumPayment: card.minimumPayment ? num(card.minimumPayment) : null,
          previousBalance: 0,
          currentExpenses: num(open),
          currentPayments: 0,
          total: num(open),
          expectedTotal: Math.max(0, num(open.sub(effects.cardLimit.get(card.id) ?? 0))),
          isPaid: false,
          paymentTransactions: [],
          invoiceTransactions: [],
        },
        pagination: { nextCursor: null, hasMore: false, total: 0 },
      };
    }

    return {
      success: true,
      data: {
        accountId,
        month: billMonth(bill, card),
        billId: bill.id,
        periodStart: bill.periodStart,
        closingDate: bill.closingDate,
        dueDate: bill.dueDate,
        status: totals.status,
        source: bill.origin === 'PROVIDER' ? 'PROVIDER_BILL' : 'LEDGER',
        owed: totals.owed ? num(totals.owed) : null,
        minimumPayment: bill.minimumPayment ? num(bill.minimumPayment) : null,
        financeCharges: bill.financeCharges ?? [],
        previousBalance: num(totals.previousBalance),
        currentExpenses: num(totals.charges),
        currentPayments: num(totals.payments),
        total: num(totals.total),
        expectedTotal: Math.max(0, num(totals.due.add(pendingOwed))),
        isPaid: totals.status === 'PAID',
        paymentTransactions,
        invoiceTransactions,
      },
      pagination: { nextCursor: null, hasMore: false, total: invoiceTransactions.length },
    };
  });

  app.post('/credit-cards/:accountId/pay-invoice', async (request, reply) => {
    const { accountId } = z.object({ accountId: z.string().uuid() }).parse(request.params);
    const input = z
      .object({
        sourceAccountId: z.string().uuid(),
        amount: positiveMoney.optional(),
        month: monthParam,
        description: z.string().max(255).optional(),
        date: calendarDate.optional(),
      })
      .parse(request.body);
    const card = await prisma.account.findUnique({ where: { id: accountId }, select: { source: true } });
    if (card?.source === 'PLUGGY') {
      throw new BadRequestError('Este cartão é sincronizado com o banco: o pagamento aparece sozinho quando o banco informar');
    }
    const legs = await runInTransaction((db) =>
      payBill(db, {
        cardId: accountId,
        month: input.month,
        sourceAccountId: input.sourceAccountId,
        amount: input.amount !== undefined ? dec(input.amount) : undefined,
        date: input.date,
        description: input.description,
      }),
    );
    return reply.status(201).send({ success: true, data: { success: true, transactions: await toApiTransactions(prisma, [legs.out, legs.in]) } });
  });

  app.delete('/credit-cards/:accountId/undo-payment/:transactionId', async (request) => {
    const { accountId, transactionId } = z.object({ accountId: z.string().uuid(), transactionId: z.string().uuid() }).parse(request.params);
    await runInTransaction(async (db) => {
      const leg = await db.transaction.findUnique({ where: { id: transactionId } });
      if (!leg || leg.nature !== 'CARD_BILL_PAYMENT') throw new NotFoundError('Payment');
      const other = await counterpartOf(db, transactionId);
      if (leg.accountId !== accountId && other?.accountId !== accountId) throw new BadRequestError('Payment is not for this card');
      await deleteTransaction(db, transactionId);
    });
    return { success: true, data: { success: true } };
  });
}
