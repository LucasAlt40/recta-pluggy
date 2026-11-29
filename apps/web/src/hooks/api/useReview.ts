import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../../utils/api';
import { useAuth } from '../../context/AuthContext';
import type { Transaction } from './useTransactions';

export interface ReconciliationItem {
  accountId: string;
  accountName: string;
  kind: 'BANK_BALANCE' | 'CARD_DEBT';
  status: 'OK' | 'DIVERGENT' | 'NOT_ENOUGH_DATA';
  expected: number | null;
  computed: number | null;
  difference: number | null;
  period?: { from: string; to: string };
  message: string;
}

export interface ReviewData {
  unmatchedTransfers: Transaction[];
  reconciliation: ReconciliationItem[];
  counts: { unmatchedTransfers: number; divergences: number };
}

export function useReview() {
  const { currentUser } = useAuth();
  return useQuery({
    queryKey: ['review'],
    queryFn: async () => (await apiClient.get<ReviewData>('/review')).data!,
    enabled: !!currentUser,
  });
}

function useInvalidate() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: ['review'] });
    queryClient.invalidateQueries({ queryKey: ['transactions'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard'] });
  };
}

export function useDismissReviewItem() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (transactionId: string) => apiClient.post(`/review/transactions/${transactionId}/dismiss`, {}),
    onSuccess: invalidate,
  });
}

export function useSetReviewNature() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async ({ transactionId, nature }: { transactionId: string; nature: 'INCOME' | 'EXPENSE' | 'INTERNAL_TRANSFER' | 'IGNORED' }) =>
      apiClient.post(`/review/transactions/${transactionId}/nature`, { nature }),
    onSuccess: invalidate,
  });
}

/** "Está tudo certo": dismisses every transfer still without a counterpart. */
export function useDismissAllReview() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async () => (await apiClient.post<{ dismissed: number }>('/review/transactions/dismiss-all', {})).data!,
    onSuccess: invalidate,
  });
}
