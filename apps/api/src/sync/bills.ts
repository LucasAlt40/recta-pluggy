/**
 * Credit card bills of a connected card.
 *
 * 1. Provider bills (GET /bills) are stored with their real closing/due dates and totals. The
 *    stored ones keep their purchases when the answer does not bring them (the request failed, or
 *    the bill is too old for the provider's list).
 * 2. The card's closing/due day are derived from the latest bill.
 * 3. Every card movement gets exactly one bill: the provider's billId when present; otherwise
 *    the provider bill whose period contains the date, or an inferred bill (open bill, future
 *    installments) from the closing day.
 * 4. Card-side payments are linked to the bill they pay: the latest bill closed on or before
 *    the payment date. (The bank lists a payment inside the bill of the cycle it happened in,
 *    which is the next one, so the provider's own list is kept only for reference.)
 * 5. Installments are grouped into plans.
 */
import { SYNC_TX_TIMEOUT_MS } from './limits.js';
import type { Account, CardBill, Prisma } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';
import { addDays, addMonths, parts, toYmd } from '../ledger/dates.js';
import { BILL_CHARGE_NATURES, billWindowFor, ensureBill } from '../ledger/bills.js';
import { dec } from '../ledger/money.js';
import type { PluggyBill, PluggyTransaction } from '../pluggy/types.js';
import { calendarDateOf, sha256 } from './classify.js';

type Db = Prisma.TransactionClient;

export interface BillCounters {
  billsCreated: number;
  billsUpdated: number;
  purchasesAssigned: number;
  paymentsLinked: number;
  installmentPlans: number;
}

export const emptyBillCounters = (): BillCounters => ({ billsCreated: 0, billsUpdated: 0, purchasesAssigned: 0, paymentsLinked: 0, installmentPlans: 0 });

const json = (v: unknown) => (v === undefined || v === null ? undefined : (JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue));

/** Bank's closing date, or (rarely missing) a week before the due date. */
export function closingDateOf(b: PluggyBill): Date {
  return b.billClosingDate ? calendarDateOf(b.billClosingDate) : addDays(calendarDateOf(b.dueDate), -7);
}

async function upsertProviderBills(db: Db, card: Account, bills: PluggyBill[], counters: BillCounters): Promise<CardBill[]> {
  const sorted = [...bills].sort((a, b) => closingDateOf(a).getTime() - closingDateOf(b).getTime());
  let previousClosing: Date | null = null;
  if (sorted.length) {
    // The bill before the first one may have left the provider's list: the period still starts there.
    const first = closingDateOf(sorted[0]);
    const before = await db.cardBill.findFirst({
      where: {
        accountId: card.id,
        origin: 'PROVIDER',
        closingDate: { lt: first, gte: addDays(first, -45) },
        OR: [{ pluggyBillId: null }, { pluggyBillId: { notIn: bills.map((b) => b.id) } }],
      },
      orderBy: { closingDate: 'desc' },
    });
    previousClosing = before?.closingDate ?? null;
  }
  const stored: CardBill[] = [];
  for (const b of sorted) {
    const closingDate = closingDateOf(b);
    const data = {
      periodStart: previousClosing ?? addMonths(closingDate, -1),
      closingDate,
      dueDate: calendarDateOf(b.dueDate),
      origin: 'PROVIDER' as const,
      providerTotal: dec(b.totalAmount),
      minimumPayment: b.minimumPaymentAmount !== null && b.minimumPaymentAmount !== undefined ? dec(b.minimumPaymentAmount) : null,
      allowsInstallments: b.allowsInstallments ?? null,
      financeCharges: json(b.financeCharges),
      providerPayments: json(b.payments),
    };
    // Same bill already known by id, or an inferred bill with the same closing date.
    const existing =
      (await db.cardBill.findUnique({ where: { pluggyBillId: b.id } })) ??
      (await db.cardBill.findUnique({ where: { accountId_closingDate: { accountId: card.id, closingDate } } }));
    if (existing) {
      stored.push(await db.cardBill.update({ where: { id: existing.id }, data: { ...data, pluggyBillId: b.id } }));
      counters.billsUpdated += 1;
    } else {
      stored.push(await db.cardBill.create({ data: { ...data, accountId: card.id, pluggyBillId: b.id } }));
      counters.billsCreated += 1;
    }
    previousClosing = closingDate;
  }
  return stored;
}

/** Text of an installment without its "PARC 02/10" marker, to group the parts of one purchase. */
export function installmentBaseDescription(description: string | null): string {
  return (description ?? '')
    .toUpperCase()
    .replace(/\bPARC(ELA)?\.?\s*\d{1,2}\s*\/\s*\d{1,2}\b/g, ' ')
    .replace(/\b\d{1,2}\s*\/\s*\d{1,2}\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function syncCardBills(card: Account, bills: PluggyBill[]): Promise<BillCounters> {
  const counters = emptyBillCounters();
  await prisma.$transaction(
    async (db) => {
      const received = await upsertProviderBills(db, card, bills, counters);
      const kept = await db.cardBill.findMany({
        where: { accountId: card.id, origin: 'PROVIDER', id: { notIn: received.map((b) => b.id) } },
        orderBy: { closingDate: 'asc' },
      });
      // Received first: if the bank moved a closing date and two periods overlap, the new one wins.
      const providerBills = [...received, ...kept];
      const latest = received[received.length - 1] ?? kept[kept.length - 1];

      // Closing/due day follow the bank's latest bill (it moves with weekends and holidays).
      let settings = card;
      if (latest && (card.closingDay !== parts(latest.closingDate).day || card.dueDay !== parts(latest.dueDate).day)) {
        settings = await db.account.update({
          where: { id: card.id },
          data: { closingDay: parts(latest.closingDate).day, dueDay: parts(latest.dueDate).day },
        });
      }

      const byProviderId = new Map(providerBills.flatMap((b) => (b.pluggyBillId ? [[b.pluggyBillId, b] as const] : [])));
      const lastClosing = latest?.closingDate.getTime() ?? -Infinity;
      const movements = await db.transaction.findMany({
        where: { accountId: card.id, deletedAt: null },
        select: { id: true, date: true, nature: true, cardBillId: true, providerBillId: true, amount: true },
      });

      // 3. One bill per purchase/refund (payments and transfers belong to no bill as charges).
      for (const t of movements) {
        if (!(BILL_CHARGE_NATURES as readonly string[]).includes(t.nature)) {
          if (t.cardBillId) await db.transaction.update({ where: { id: t.id }, data: { cardBillId: null } });
          continue;
        }
        let bill: CardBill | undefined = t.providerBillId ? byProviderId.get(t.providerBillId) : undefined;
        if (!bill && t.date.getTime() < lastClosing) {
          bill = providerBills.find((b) => b.periodStart.getTime() <= t.date.getTime() && t.date.getTime() < b.closingDate.getTime());
        }
        if (!bill) bill = await ensureBill(db, settings, billWindowFor(settings, t.date));
        if (t.cardBillId !== bill.id) {
          await db.transaction.update({ where: { id: t.id }, data: { cardBillId: bill.id } });
          counters.purchasesAssigned += 1;
        }
      }

      // 4. Payments → the latest bill closed on or before the payment date.
      // An inferred bill left without purchases (they went back to the bank's bill) receives none.
      const allBills = await db.cardBill.findMany({
        where: { accountId: card.id, ...(providerBills.length ? { OR: [{ origin: 'PROVIDER' }, { transactions: { some: {} } }] } : {}) },
        orderBy: { closingDate: 'asc' },
      });
      for (const t of movements) {
        if (t.nature !== 'CARD_BILL_PAYMENT' || t.amount.lte(0)) continue;
        const target = [...allBills].reverse().find((b) => b.closingDate.getTime() <= t.date.getTime()) ?? allBills[0];
        if (!target) continue;
        const links = await db.billPayment.findMany({ where: { transactionId: t.id } });
        if (links.length === 1 && links[0].billId === target.id) continue;
        await db.billPayment.deleteMany({ where: { transactionId: t.id } });
        await db.billPayment.create({ data: { billId: target.id, transactionId: t.id, amount: t.amount } });
        counters.paymentsLinked += 1;
      }

      // Inferred bills left empty (e.g. after the closing day moved) are removed.
      await db.cardBill.deleteMany({
        where: { accountId: card.id, origin: 'INFERRED', transactions: { none: {} }, payments: { none: {} } },
      });

      // 5. Installment plans from bank data.
      const parts_ = await db.transaction.findMany({
        where: { accountId: card.id, deletedAt: null, totalInstallments: { gt: 1 }, source: 'PLUGGY' },
        select: { id: true, date: true, amount: true, description: true, installmentNumber: true, totalInstallments: true, purchaseDate: true, installmentPlanId: true, providerData: true },
      });
      const groups = new Map<string, typeof parts_>();
      for (const p of parts_) {
        const n = p.installmentNumber ?? 1;
        const anchor = p.purchaseDate ?? addMonths(p.date, -(n - 1));
        // Month of the purchase (not the day): banks post each installment on a slightly different day.
        const key = sha256([card.id, installmentBaseDescription(p.description), p.totalInstallments, toYmd(anchor).slice(0, 7)].join('|'));
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(p);
      }
      for (const [groupKey, items] of groups) {
        const first = items.reduce((a, b) => ((a.installmentNumber ?? 1) <= (b.installmentNumber ?? 1) ? a : b));
        const providerTotal = (first.providerData as unknown as PluggyTransaction | null)?.creditCardMetadata?.totalAmount;
        const each = items.map((i) => i.amount.abs()).reduce((a, b) => (a.gt(b) ? a : b));
        const total = providerTotal ? dec(providerTotal) : each.mul(first.totalInstallments ?? items.length);
        const anchor = first.purchaseDate ?? addMonths(first.date, -((first.installmentNumber ?? 1) - 1));
        const plan = await db.installmentPlan.upsert({
          where: { groupKey },
          create: {
            groupKey,
            accountId: card.id,
            description: installmentBaseDescription(first.description).slice(0, 255) || first.description,
            purchaseDate: anchor,
            totalAmount: total,
            totalInstallments: first.totalInstallments ?? items.length,
          },
          update: { totalAmount: total },
        });
        const toLink = items.filter((i) => i.installmentPlanId !== plan.id).map((i) => i.id);
        if (toLink.length) await db.transaction.updateMany({ where: { id: { in: toLink } }, data: { installmentPlanId: plan.id } });
        counters.installmentPlans += 1;
      }
      // Plans left without installments (regrouped or deleted) are removed.
      await db.installmentPlan.deleteMany({ where: { accountId: card.id, transactions: { none: {} } } });
    },
    { timeout: SYNC_TX_TIMEOUT_MS, maxWait: 10_000 },
  );
  return counters;
}
