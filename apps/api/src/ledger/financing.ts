/**
 * Financing paid in fixed installments (e.g. the car).
 *
 * The owner says how many installments were paid on a given day; from that day on, every bank
 * payment whose description matches `paymentPattern` and covers at least one installment counts
 * as one more installment paid. The debt is what is left: remaining installments × installment,
 * plus late charges (fine once + interest per day) while the current one is overdue.
 */
import type { ManualAsset, Prisma } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';
import { addMonths, today, toYmd } from './dates.js';
import { dec, num, ZERO } from './money.js';
import { normalizeText } from './rules.js';

type Db = Prisma.TransactionClient | typeof prisma;

const DAY = 86_400_000;

export type InstallmentState = 'UPCOMING' | 'DUE_TODAY' | 'OVERDUE' | 'FINISHED';

export interface FinancingStatus {
  installmentAmount: number;
  totalInstallments: number;
  paid: number;
  remaining: number;
  /** Remaining installments × installment, plus late charges when overdue. */
  outstanding: number;
  /** Sum of the installments still to pay, without charges. */
  remainingNominal: number;
  next: {
    number: number;
    dueDate: string;
    state: InstallmentState;
    daysLate: number;
    lateCharges: number;
    amountDue: number;
  } | null;
  lastDueDate: string | null;
  /** Bank payments counted since the owner's count. */
  detectedPayments: Array<{ id: string; date: string; amount: number; description: string | null }>;
  lateFee: number | null;
  dailyInterest: number | null;
}

export const isFinancing = (a: Pick<ManualAsset, 'installmentAmount' | 'totalInstallments' | 'firstDueDate'>) =>
  !!a.installmentAmount && !!a.totalInstallments && !!a.firstDueDate;

export async function financingStatus(db: Db, a: ManualAsset, now = today()): Promise<FinancingStatus | null> {
  if (!isFinancing(a)) return null;
  const installment = dec(a.installmentAmount);
  const total = a.totalInstallments!;
  const counted = a.paidInstallments ?? 0;

  let detected: FinancingStatus['detectedPayments'] = [];
  if (a.paymentPattern && a.paidCountedAt) {
    const pattern = normalizeText(a.paymentPattern);
    const rows = await db.transaction.findMany({
      where: {
        deletedAt: null,
        status: { not: 'SCHEDULED' },
        nature: { not: 'IGNORED' },
        amount: { lte: installment.neg().add(0.01) }, // outgoing, at least one installment
        date: { gte: a.paidCountedAt },
      },
      select: { id: true, date: true, amount: true, description: true, providerDescription: true },
      orderBy: { date: 'asc' },
    });
    detected = rows
      .filter((r) => pattern.length > 0 && ` ${normalizeText(r.providerDescription ?? r.description)} `.includes(` ${pattern}`))
      .slice(0, Math.max(0, total - counted))
      .map((r) => ({ id: r.id, date: toYmd(r.date), amount: num(r.amount.abs()), description: r.description }));
  }

  const paid = Math.min(total, counted + detected.length);
  const remaining = total - paid;
  const remainingNominal = installment.mul(remaining);
  const lastDueDate = toYmd(addMonths(a.firstDueDate!, total - 1));

  let next: FinancingStatus['next'] = null;
  let charges = ZERO;
  if (remaining > 0) {
    const number = paid + 1;
    const due = addMonths(a.firstDueDate!, number - 1);
    const daysLate = Math.max(0, Math.round((now.getTime() - due.getTime()) / DAY));
    const state: InstallmentState = daysLate > 0 ? 'OVERDUE' : due.getTime() === now.getTime() ? 'DUE_TODAY' : 'UPCOMING';
    if (state === 'OVERDUE') charges = dec(a.lateFee).add(dec(a.dailyInterest).mul(daysLate));
    next = { number, dueDate: toYmd(due), state, daysLate, lateCharges: num(charges), amountDue: num(installment.add(charges)) };
  }

  return {
    installmentAmount: num(installment),
    totalInstallments: total,
    paid,
    remaining,
    outstanding: num(remainingNominal.add(charges)),
    remainingNominal: num(remainingNominal),
    next,
    lastDueDate,
    detectedPayments: detected,
    lateFee: a.lateFee ? num(a.lateFee) : null,
    dailyInterest: a.dailyInterest ? num(a.dailyInterest) : null,
  };
}

/** Current value of a manual item: financing → what is left to pay; otherwise its last valuation. */
export async function currentValue(db: Db, a: ManualAsset): Promise<{ value: number; financing: FinancingStatus | null }> {
  const financing = await financingStatus(db, a);
  return { value: financing ? financing.outstanding : num(a.value), financing };
}
