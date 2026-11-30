import type { Account } from '../types';
import type { PendingEntry, PendingKind } from '../hooks/api/usePending';

export const PENDING_KIND_LABEL: Record<PendingKind, string> = {
  EXPENSE: 'Despesa',
  INCOME: 'Receita',
  TRANSFER: 'Transferência',
  BILL_PAYMENT: 'Pagamento de fatura',
};

const differs = (a: number | null | undefined, b: number | null | undefined) => a != null && b != null && Math.abs(a - b) > 0.004;

/** Do the pending entries change any number of this account? (Also the main card of a shared limit.) */
export const hasPending = (a: Account): boolean =>
  (a.pendingCount ?? 0) > 0 || differs(a.expectedBalance, a.balance) || differs(a.expectedAvailableLimit, a.availableLimit);

/** Balance with pending entries; the bank's own when there are none. */
export const expectedBalanceOf = (a: Account): number => a.expectedBalance ?? a.availableBalance ?? a.balance;

export const pendingTitle = (e: PendingEntry): string => {
  if (e.description) return e.description;
  if (e.kind === 'INCOME' && e.legs[0]?.accountType === 'CREDIT') return 'Estorno';
  return PENDING_KIND_LABEL[e.kind];
};

/** Random UUID that also works over plain HTTP, where `crypto.randomUUID` does not exist. */
export function newRequestKey(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
