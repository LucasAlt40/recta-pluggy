import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../../utils/api';
import { useAuth } from '../../context/AuthContext';

export interface InvestmentPosition {
  id: string;
  name: string;
  type: string;
  subtype: string | null;
  issuer: string | null;
  institution: string | null;
  balance: number;
  amountOriginal: number | null;
  amountProfit: number | null;
  rate: number | null;
  rateType: string | null;
  dueDate: string | null;
  positionDate: string | null;
  isActive: boolean;
  includeInNetWorth: boolean;
}

export interface InvestmentsData {
  positions: InvestmentPosition[];
  total: number;
  byType: Record<string, number>;
  automaticallyInvested: Array<{ name: string; amount: number }>;
}

export function useInvestments() {
  const { currentUser } = useAuth();
  return useQuery({
    queryKey: ['investments'],
    queryFn: async () => (await apiClient.get<InvestmentsData>('/investments')).data!,
    enabled: !!currentUser,
  });
}

export function useToggleInvestment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, includeInNetWorth }: { id: string; includeInNetWorth: boolean }) => apiClient.patch(`/investments/${id}`, { includeInNetWorth }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['investments'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });
}
