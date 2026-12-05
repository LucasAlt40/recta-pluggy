/**
 * Investment positions of a connection.
 *
 * - Upsert by Pluggy id; one snapshot per day for the net worth history.
 * - Fully withdrawn positions (status TOTAL_WITHDRAWAL or zero) and positions the provider no
 *   longer returns become inactive (kept for history, out of net worth).
 * - "Automatically invested" money of checking accounts is already inside the account balance
 *   (bankData.automaticallyInvestedBalance) and is not a position here, so nothing is counted twice.
 */
import { SYNC_TX_TIMEOUT_MS } from './limits.js';
import type { Connection, Prisma } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';
import { dec } from '../ledger/money.js';
import { today } from '../ledger/dates.js';
import { PluggyError, type PluggyClient } from '../pluggy/client.js';
import type { PluggyInvestment } from '../pluggy/types.js';
import { calendarDateOf } from './classify.js';

export interface InvestmentCounters {
  investmentsCreated: number;
  investmentsUpdated: number;
  investmentsClosed: number;
  investmentErrors: number;
}

const money = (v: number | null | undefined) => (v === null || v === undefined ? null : dec(v));
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;

/** Value Recta counts: the current balance; `amount` only when the balance is missing. */
export const positionValue = (i: PluggyInvestment) => i.balance ?? i.amount ?? 0;

export async function importInvestments(pluggy: PluggyClient, connection: Connection): Promise<InvestmentCounters> {
  const counters: InvestmentCounters = { investmentsCreated: 0, investmentsUpdated: 0, investmentsClosed: 0, investmentErrors: 0 };
  let list: PluggyInvestment[];
  try {
    list = await pluggy.listInvestments(connection.pluggyItemId);
  } catch (error) {
    // Not offered by the institution / product not enabled: the rest of the sync goes on.
    if (!(error instanceof PluggyError) || (error.status !== 404 && error.status !== 403)) counters.investmentErrors += 1;
    return counters;
  }
  // An empty answer is more likely a provider hiccup than every position closing at once
  // (withdrawn positions keep coming back with TOTAL_WITHDRAWAL), so it changes nothing.
  if (list.length === 0) return counters;
  const day = today();
  await prisma.$transaction(
    async (db) => {
      const seen = new Set<string>();
      for (const i of list) {
        seen.add(i.id);
        const value = positionValue(i);
        const closed = i.status === 'TOTAL_WITHDRAWAL' || value === 0;
        const data = {
          connectionId: connection.id,
          name: (i.name || i.code || 'Investimento').slice(0, 255),
          type: (i.type || 'OTHER').slice(0, 40),
          subtype: i.subtype?.slice(0, 60) ?? null,
          issuer: i.issuer?.slice(0, 255) ?? null,
          balance: dec(value),
          amountOriginal: money(i.amountOriginal),
          amountProfit: money(i.amountProfit),
          rate: money(i.rate),
          rateType: i.rateType?.slice(0, 40) ?? null,
          dueDate: i.dueDate ? calendarDateOf(i.dueDate) : null,
          positionDate: i.date ? calendarDateOf(i.date) : null,
          status: i.status?.slice(0, 30) ?? null,
          isActive: !closed,
          providerData: json(i),
          lastSeenAt: new Date(),
        };
        const current = await db.investment.findUnique({ where: { pluggyInvestmentId: i.id } });
        const row = current
          ? await db.investment.update({ where: { id: current.id }, data })
          : await db.investment.create({ data: { ...data, pluggyInvestmentId: i.id } });
        if (current) counters.investmentsUpdated += 1;
        else counters.investmentsCreated += 1;
        if (closed && current?.isActive) counters.investmentsClosed += 1;
        await db.investmentSnapshot.upsert({
          where: { investmentId_date: { investmentId: row.id, date: day } },
          create: { investmentId: row.id, date: day, balance: dec(closed ? 0 : value) },
          update: { balance: dec(closed ? 0 : value) },
        });
      }
      const gone = await db.investment.findMany({ where: { connectionId: connection.id, isActive: true, pluggyInvestmentId: { notIn: [...seen] } } });
      for (const g of gone) {
        await db.investment.update({ where: { id: g.id }, data: { isActive: false } });
        await db.investmentSnapshot.upsert({
          where: { investmentId_date: { investmentId: g.id, date: day } },
          create: { investmentId: g.id, date: day, balance: dec(0) },
          update: { balance: dec(0) },
        });
        counters.investmentsClosed += 1;
      }
    },
    { timeout: SYNC_TX_TIMEOUT_MS },
  );
  return counters;
}
