import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useWho, whoParam } from '../../context/WhoContext';
import { apiClient } from '../../utils/api';
import { useAuth } from '../../context/AuthContext';

export interface RecurringSeries {
  id: string;
  name: string;
  pattern: string;
  direction: 'IN' | 'OUT' | 'ANY';
  kind: 'SUBSCRIPTION' | 'BILL' | 'INCOME';
  status: 'SUGGESTED' | 'CONFIRMED' | 'IGNORED';
  accountId: string | null;
  cadence: 'MONTHLY' | 'YEARLY';
  expectedAmount: number;
  minAmount: number;
  maxAmount: number;
  lastAmount: number;
  previousAmount: number | null;
  priceChangedAt: string | null;
  occurrences: number;
  firstSeenAt: string;
  lastSeenAt: string;
  nextExpectedAt: string | null;
  isActive: boolean;
  monthlyAmount: number;
}

export interface ProjectionEvent {
  date: string;
  label: string;
  amount: number;
  kind: 'CARD_BILL' | 'FINANCING' | 'RECURRING' | 'FORECAST' | 'VARIABLE';
  estimated: boolean;
  note?: string;
}

export interface Projection {
  today: string;
  startBalance: number;
  /** startBalance plus pending entries: where the projection starts. */
  expectedStartBalance: number;
  events: ProjectionEvent[];
  days: Array<{ date: string; balance: number }>;
  thisMonth: { date: string; balance: number; inflow: number; outflow: number };
  nextMonth: { date: string; balance: number; inflow: number; outflow: number };
  lowest: { date: string; balance: number };
  incomeGap: { averageIncome: number; expectedIncome: number } | null;
}

export function useRecurringSeries() {
  const { currentUser } = useAuth();
  return useQuery({
    queryKey: ['recurring-series'],
    queryFn: async () => (await apiClient.get<RecurringSeries[]>('/recurring-series')).data ?? [],
    enabled: !!currentUser,
  });
}

export function useProjection() {
  const { currentUser } = useAuth();
  const { who } = useWho();
  return useQuery({
    queryKey: ['dashboard', 'projection', who],
    queryFn: async () => (await apiClient.get<Projection>('/dashboard/projection', whoParam(who))).data!,
    enabled: !!currentUser,
  });
}

function useInvalidate() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: ['recurring-series'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard'] });
  };
}

export function useUpdateSeries() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async ({ id, ...input }: { id: string; status?: RecurringSeries['status']; name?: string; expectedAmount?: number }) =>
      (await apiClient.patch<RecurringSeries>(`/recurring-series/${id}`, input)).data!,
    onSuccess: invalidate,
  });
}

export function useDetectSeries() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async () => (await apiClient.post<{ found: number; created: number }>('/recurring-series/detect', {})).data!,
    onSuccess: invalidate,
  });
}
