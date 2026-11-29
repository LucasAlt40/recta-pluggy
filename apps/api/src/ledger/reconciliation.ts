/**
 * Does what Recta knows add up to what the bank says?
 * - Bank accounts: change of the bank balance between two daily snapshots vs the movements
 *   imported in between. A gap means missing or extra transactions.
 * - Connected cards: the open bill the bank reports vs the purchases Recta placed in it.
 * Differences are shown, never "fixed" silently.
 */
import type { Prisma } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';
import { billTotals } from './bills.js';
import { providerCardDebt } from './balances.js';
import { addDays, today, toYmd } from './dates.js';
import { dec, num, ZERO } from './money.js';

type Db = Prisma.TransactionClient | typeof prisma;

export interface ReconciliationItem {
  accountId: string;
  accountName: string;
  kind: 'BANK_BALANCE' | 'CARD_DEBT';
  status: 'OK' | 'DIVERGENT' | 'NOT_ENOUGH_DATA';
  expected: number | null; // what the bank says
  computed: number | null; // what Recta's transactions say
  difference: number | null;
  period?: { from: string; to: string };
  /** Cards: future installments Recta predicted because the bank did not send them yet. */
  projectedInstallments?: number;
  message: string;
}

/**
 * Remaining installments of every plan of a card that the bank has not sent yet:
 * (total - last installment number known) × the installment amount.
 */
export async function projectedInstallments(db: Db, accountId: string): Promise<ReturnType<typeof dec>> {
  // Banks that already send future installments (dated in coming bills) need no prediction.
  const sendsFuture = await db.transaction.count({
    where: { accountId, deletedAt: null, totalInstallments: { gt: 1 }, date: { gt: addDays(today(), 31) } },
  });
  if (sendsFuture > 0) return ZERO;
  const plans = await db.installmentPlan.findMany({
    where: { accountId },
    include: { transactions: { where: { deletedAt: null }, select: { installmentNumber: true, amount: true } } },
  });
  let total = ZERO;
  for (const p of plans) {
    if (!p.transactions.length) continue;
    const last = p.transactions.reduce((a, b) => ((a.installmentNumber ?? 0) >= (b.installmentNumber ?? 0) ? a : b));
    const missing = p.totalInstallments - (last.installmentNumber ?? p.totalInstallments);
    if (missing > 0) total = total.add(last.amount.abs().mul(missing));
  }
  return total;
}

const TOLERANCE = 0.01;

export async function reconcile(db: Db = prisma): Promise<ReconciliationItem[]> {
  const accounts = await db.account.findMany({ where: { source: 'PLUGGY', isActive: true }, orderBy: { name: 'asc' } });
  const items: ReconciliationItem[] = [];
  for (const a of accounts) {
    if (a.type === 'CREDIT') {
      if (a.sharedLimitAccountId || a.providerBalance === null) continue;
      // Open Finance reports the card's whole debt (limit - available): what is left of the last
      // closed bill + the open bill + installments already booked for coming bills.
      const bills = await db.cardBill.findMany({ where: { accountId: a.id }, orderBy: { closingDate: 'asc' } });
      if (!bills.length) continue;
      const now = today().getTime();
      const closed = bills.filter((b) => b.closingDate.getTime() <= now);
      const lastClosed = closed[closed.length - 1];
      const after = bills.filter((b) => !lastClosed || b.closingDate.getTime() > lastClosed.closingDate.getTime());
      // The first bill after the last closing carries whatever is left of it; later bills only
      // add their own charges (their totals would carry the same balance again).
      let computed = after.length ? (await billTotals(db, a, after[0])).total : ZERO;
      // A closed bill not yet due is still owed on its own (it only rolls into the next one after
      // the due date, and then it is already in the total above).
      if (lastClosed && (!after.length || lastClosed.dueDate.getTime() >= now)) computed = computed.add((await billTotals(db, a, lastClosed)).total);
      for (const b of after.slice(1)) {
        const sums = await db.transaction.aggregate({
          where: { cardBillId: b.id, deletedAt: null, status: { not: 'SCHEDULED' }, nature: { in: ['EXPENSE', 'REFUND', 'INCOME', 'ADJUSTMENT'] } },
          _sum: { amount: true },
        });
        computed = computed.sub(dec(sums._sum.amount ?? ZERO));
      }
      // Installments the bank has not sent yet (some banks only send the current one).
      const projected = await projectedInstallments(db, a.id);
      computed = computed.add(projected);
      const expected = providerCardDebt({ creditLimit: a.creditLimit, availableCreditLimit: a.availableCreditLimit, providerBalance: a.providerBalance, minimumPayment: a.minimumPayment });
      const diff = expected.sub(computed);
      items.push({
        accountId: a.id,
        accountName: a.name,
        kind: 'CARD_DEBT',
        status: diff.abs().lte(TOLERANCE) ? 'OK' : 'DIVERGENT',
        expected: num(expected),
        computed: num(computed),
        difference: num(diff),
        projectedInstallments: num(projected),
        message: diff.abs().lte(TOLERANCE)
          ? 'A dívida do cartão (fatura aberta + parcelas futuras) bate com as compras importadas.'
          : 'A dívida informada pelo banco difere da soma das faturas e parcelas importadas (compras que o banco ainda não enviou, encargos ou parcelas de compras antigas).',
      });
      continue;
    }
    const snaps = await db.balanceSnapshot.findMany({ where: { accountId: a.id }, orderBy: { date: 'desc' }, take: 2 });
    if (snaps.length < 2) {
      items.push({
        accountId: a.id,
        accountName: a.name,
        kind: 'BANK_BALANCE',
        status: 'NOT_ENOUGH_DATA',
        expected: null,
        computed: null,
        difference: null,
        message: 'Ainda não há dois dias de saldo guardados para comparar.',
      });
      continue;
    }
    const [last, prev] = snaps;
    // Snapshots are taken at sync time, transactions only carry a date: a movement on the day of
    // either snapshot may be before or after it. The gap is accepted when any reading matches.
    const sum = async (date: Prisma.DateTimeFilter) =>
      dec(
        (
          await db.transaction.aggregate({
            where: { accountId: a.id, deletedAt: null, status: 'POSTED', nature: { not: 'IGNORED' }, date },
            _sum: { amount: true },
          })
        )._sum.amount ?? ZERO,
      );
    const sameDay = prev.date.getTime() === last.date.getTime();
    const between = sameDay ? ZERO : await sum({ gt: prev.date, lt: last.date });
    const firstDay = await sum({ equals: prev.date });
    const lastDay = sameDay ? ZERO : await sum({ equals: last.date });
    const readings = [between.add(lastDay), between, between.add(firstDay).add(lastDay), between.add(firstDay)];
    const expected = dec(last.balance).sub(prev.balance);
    const computed = readings.reduce((best, r) => (expected.sub(r).abs().lt(expected.sub(best).abs()) ? r : best));
    const diff = expected.sub(computed);
    items.push({
      accountId: a.id,
      accountName: a.name,
      kind: 'BANK_BALANCE',
      status: diff.abs().lte(TOLERANCE) ? 'OK' : 'DIVERGENT',
      expected: num(expected),
      computed: num(computed),
      difference: num(diff),
      period: { from: toYmd(prev.date), to: toYmd(last.date) },
      message: diff.abs().lte(TOLERANCE)
        ? 'A variação do saldo bate com as transações do período.'
        : 'A variação do saldo no banco não bate com as transações importadas do período.',
    });
  }
  return items;
}
