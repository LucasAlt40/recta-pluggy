/** Pending entries (M13): registered by the owner, waiting for the bank. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../../utils/api';
import { useAuth } from '../../context/AuthContext';

export type PendingKind = 'EXPENSE' | 'INCOME' | 'TRANSFER' | 'BILL_PAYMENT';
export type PendingLegStatus = 'OPEN' | 'MATCHED' | 'SETTLED' | 'REMOVED' | 'EXPIRED';

export interface BankTransaction {
  id: string;
  accountId: string;
  date: string;
  amount: number; // signed
  description: string;
  processing: boolean;
}

export interface PendingLeg {
  id: string;
  accountId: string;
  accountName: string;
  accountType: string;
  amount: number; // signed
  status: PendingLegStatus;
  matchedBy: 'AUTO' | 'MANUAL' | 'RULE' | null;
  closedAt: string | null;
  transaction: BankTransaction | null;
  /** Linked, but still counted until the bank settles the transaction. */
  processing: boolean;
}

export interface PendingReplaces {
  ref: string;
  date: string;
  label: string;
}

export interface PendingEntry {
  id: string;
  kind: PendingKind;
  origin: 'MANUAL' | 'APPLE_PAY';
  /** Apple Pay tap the bank has not sent after a week: maybe declined. */
  maybeDeclined: boolean;
  /** Why EXPIRED legs were cleaned: NOT_ARRIVED (Apple Pay never sent by the bank) or null (monthly deadline). */
  expiredBy: 'NOT_ARRIVED' | null;
  date: string;
  amount: number;
  installments: number;
  description: string | null;
  notes: string | null;
  categoryName: string | null;
  isFamily: boolean;
  billMonth: string | null;
  replaces: PendingReplaces | null;
  reviewMonth: string;
  editable: boolean;
  legs: PendingLeg[];
}

export interface PendingSuggestion {
  legId: string;
  entryId: string;
  transaction: BankTransaction;
}

export interface PendingInput {
  kind: PendingKind;
  accountId: string;
  toAccountId?: string;
  amount: number;
  date: string;
  installments: number;
  description: string | null;
  notes: string | null;
  categoryName: string | null;
  isFamily: boolean;
  billMonth: string | null;
  replaces: PendingReplaces | null;
}

export interface PendingCheck {
  arrived: Array<{ accountId: string; transaction: BankTransaction }>;
  replaces: Array<PendingReplaces & { amount: number }>;
}

export interface PendingStatus {
  notice: { deadline: string; entryIds: string[]; staleBanks: Array<{ institution: string; dataAt: string | null }> } | null;
  expiredIds: string[];
}

export function usePending(state: 'open' | 'history' = 'open', enabled = true) {
  const { currentUser } = useAuth();
  return useQuery({
    queryKey: ['pending', state],
    queryFn: async () => (await apiClient.get<{ entries: PendingEntry[]; suggestions: PendingSuggestion[] }>('/pending', { state })).data!,
    enabled: !!currentUser && enabled,
  });
}

export function usePendingStatus() {
  const { currentUser } = useAuth();
  return useQuery({
    queryKey: ['pending', 'status'],
    queryFn: async () => (await apiClient.get<PendingStatus>('/pending/status')).data!,
    enabled: !!currentUser,
    refetchOnWindowFocus: true,
  });
}

/** Transactions the owner can pick for one side of an entry. */
export function usePendingChoices(legId: string) {
  return useQuery({
    queryKey: ['pending', 'choices', legId],
    queryFn: async () => (await apiClient.get<BankTransaction[]>(`/pending/legs/${legId}/choices`)).data ?? [],
  });
}

export const checkPending = async (input: PendingInput) => (await apiClient.post<PendingCheck>('/pending/check', input)).data!;

export type PendingAction =
  | { type: 'create'; input: PendingInput; requestKey: string; links: Array<{ accountId: string; transactionId: string }>; notThese: string[] }
  | { type: 'update'; id: string; input: PendingInput }
  | { type: 'keep' | 'remove' | 'restore'; id: string }
  | { type: 'settle'; id: string; legId?: string }
  | { type: 'bulk'; action: 'keep' | 'settle' | 'remove'; ids: string[] }
  | { type: 'link' | 'reject'; legId: string; transactionId: string }
  | { type: 'unlink'; legId: string }
  | { type: 'ackExpired' };

function run(a: PendingAction) {
  switch (a.type) {
    case 'create':
      return apiClient.post('/pending', { ...a.input, requestKey: a.requestKey, links: a.links, notThese: a.notThese });
    case 'update':
      return apiClient.patch(`/pending/${a.id}`, a.input);
    case 'bulk':
      return apiClient.post('/pending/bulk', { action: a.action, ids: a.ids });
    case 'link':
    case 'reject':
      return apiClient.post(`/pending/legs/${a.legId}/${a.type}`, { transactionId: a.transactionId });
    case 'unlink':
      return apiClient.post(`/pending/legs/${a.legId}/unlink`, {});
    case 'ackExpired':
      return apiClient.post('/pending/expired/ack', {});
    case 'settle':
      return apiClient.post(`/pending/${a.id}/settle`, { legId: a.legId });
    default:
      return apiClient.post(`/pending/${a.id}/${a.type}`, {});
  }
}

/**
 * Every change to a pending entry. It moves balances, bills, the projection and sometimes a bank
 * transaction, so whatever is on screen is read again (even after an error: it may be stale).
 */
export function usePendingAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSettled: () => queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'sync-status' }),
  });
}
