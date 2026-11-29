import type { Account, Prisma } from '../generated/prisma/client.js';
import { prisma } from '../shared/db/prisma.js';
import { dec, ZERO, type Money } from './money.js';

type Db = Prisma.TransactionClient | typeof prisma;

export interface AccountBalance {
  /** Signed: what the account holds. A card with debt has a negative balance. */
  balance: Money;
  /** Cards only: amount owed (positive), including future installments already booked. */
  debt: Money | null;
  /** Cards only: creditLimit - debt (never negative). */
  availableLimit: Money | null;
}

/** Sum of every booked movement per account (posted + pending; scheduled ones do not count). */
async function movementTotals(db: Db, accountIds?: string[]): Promise<Map<string, Money>> {
  const rows = await db.transaction.groupBy({
    by: ['accountId'],
    where: {
      deletedAt: null,
      status: { not: 'SCHEDULED' },
      nature: { not: 'IGNORED' },
      ...(accountIds ? { accountId: { in: accountIds } } : {}),
    },
    _sum: { amount: true },
  });
  return new Map(rows.map((r) => [r.accountId, dec(r._sum.amount)]));
}

/**
 * Manual accounts: opening balance + movements. Never stored, so it cannot drift.
 * Card opening balance is the debt already owed (positive), hence the sign flip.
 */
type BalanceFields = Pick<Account, 'type' | 'openingBalance' | 'creditLimit'> &
  Partial<Pick<Account, 'source' | 'providerBalance' | 'availableCreditLimit' | 'minimumPayment' | 'sharedLimitAccountId'>>;

/**
 * Debt of a connected card from what the provider reports.
 * - Preferred: creditLimit - availableCreditLimit (covers the open bill and unpaid earlier ones).
 * - Some institutions (and Pluggy's sandbox) do not lower availableCreditLimit; then the
 *   reported balance is used. Its sign is not consistent across sources: the docs say a
 *   negative card balance means overpayment, but the sandbox reports -1006.20 with a minimum
 *   payment of 201.24, i.e. a debt. A negative balance counts as debt when a minimum payment
 *   is due, and as credit (no debt) otherwise. Revisit when bills arrive (M5).
 */
export function providerCardDebt(a: { creditLimit?: Money | null; availableCreditLimit?: Money | null; providerBalance: Money; minimumPayment?: Money | null }): Money {
  const limit = a.creditLimit ? dec(a.creditLimit) : null;
  const available = a.availableCreditLimit !== null && a.availableCreditLimit !== undefined ? dec(a.availableCreditLimit) : null;
  if (limit && available && available.lt(limit)) return limit.sub(available);
  const balance = dec(a.providerBalance);
  if (balance.gt(0)) return balance;
  if (balance.lt(0) && a.minimumPayment && dec(a.minimumPayment).gt(0)) return balance.abs();
  return ZERO;
}

/**
 * Open (current) bill of a connected card as the provider reports it: Pluggy's card balance.
 * Same sign caveat as providerCardDebt.
 */
export function providerOpenBill(a: { providerBalance: Money; minimumPayment?: Money | null }): Money {
  const balance = dec(a.providerBalance);
  if (balance.gt(0)) return balance;
  if (balance.lt(0) && a.minimumPayment && dec(a.minimumPayment).gt(0)) return balance.abs();
  return ZERO;
}

export function deriveBalance(account: BalanceFields, movements: Money): AccountBalance {
  // Connected accounts: the bank's number is the truth. Movements explain it; they do not replace it.
  if (account.source === 'PLUGGY' && account.providerBalance !== null && account.providerBalance !== undefined) {
    // Shares the credit line of another card: its debt and limit are counted there.
    if (account.type === 'CREDIT' && account.sharedLimitAccountId) return { balance: ZERO, debt: ZERO, availableLimit: null };
    if (account.type === 'CREDIT') {
      const debt = providerCardDebt({ ...account, providerBalance: account.providerBalance });
      const limit = account.creditLimit ? dec(account.creditLimit) : null;
      const reported = account.availableCreditLimit !== null && account.availableCreditLimit !== undefined ? dec(account.availableCreditLimit) : null;
      // When the bank did not lower the available limit, derive it from the debt we trust.
      const available = limit ? (reported && reported.lt(limit) ? reported : limit.sub(debt)) : reported;
      return { balance: debt.neg(), debt, availableLimit: available && available.isNegative() ? ZERO : available };
    }
    return { balance: dec(account.providerBalance), debt: null, availableLimit: null };
  }
  if (account.type === 'CREDIT') {
    const balance = dec(account.openingBalance).neg().add(movements);
    const debt = balance.isNegative() ? balance.neg() : ZERO;
    const limit = account.creditLimit ? dec(account.creditLimit) : null;
    const available = limit ? limit.sub(debt) : null;
    return { balance, debt, availableLimit: available && available.isNegative() ? ZERO : available };
  }
  return { balance: dec(account.openingBalance).add(movements), debt: null, availableLimit: null };
}

export async function balancesFor<T extends Pick<Account, 'id'> & BalanceFields>(
  db: Db,
  accounts: T[],
): Promise<Map<string, AccountBalance>> {
  const totals = await movementTotals(db, accounts.map((a) => a.id));
  return new Map(accounts.map((a) => [a.id, deriveBalance(a, totals.get(a.id) ?? ZERO)]));
}

export async function balanceOf(db: Db, account: Pick<Account, 'id'> & BalanceFields): Promise<AccountBalance> {
  return (await balancesFor(db, [account])).get(account.id)!;
}
