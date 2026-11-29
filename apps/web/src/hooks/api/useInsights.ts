import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../../utils/api';
import { useAuth } from '../../context/AuthContext';

export interface Insight {
  key: string;
  type: 'UNUSUAL_CATEGORY' | 'PRICE_INCREASE' | 'SUBSCRIPTIONS_REVIEW' | 'DUPLICATE' | 'COMMITMENTS' | 'INCOME_STOPPED' | 'OVERDRAFT' | 'FINANCING_DUE';
  severity: 'info' | 'warning' | 'alert';
  title: string;
  message: string;
  amount?: number;
  link?: string;
}

export function useInsights() {
  const { currentUser } = useAuth();
  return useQuery({
    queryKey: ['insights'],
    queryFn: async () => (await apiClient.get<Insight[]>('/insights')).data ?? [],
    enabled: !!currentUser,
  });
}

export function useDismissInsight() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (i: Pick<Insight, 'key' | 'title'>) => apiClient.post('/insights/dismiss', { key: i.key, title: i.title }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['insights'] });
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
  });
}
