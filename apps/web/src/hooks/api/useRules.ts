import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../../utils/api';
import { useAuth } from '../../context/AuthContext';

export type RuleDirection = 'ANY' | 'OUT' | 'IN';
export type RuleNature = 'INCOME' | 'EXPENSE' | 'REFUND' | 'INTERNAL_TRANSFER' | 'IGNORED';

export interface Rule {
  id: string;
  pattern: string;
  direction: RuleDirection;
  accountId: string | null;
  minAmount: number | null;
  maxAmount: number | null;
  categoryName: string | null;
  setNature: RuleNature | null;
  setIsFamily: boolean | null;
  origin: 'USER' | 'LEARNED';
  priority: number;
  enabled: boolean;
  hits: number;
  lastHitAt: string | null;
  createdAt: string;
}

export interface RuleInput {
  pattern: string;
  direction: RuleDirection;
  accountId?: string | null;
  minAmount?: number | null;
  maxAmount?: number | null;
  categoryName?: string | null;
  setNature?: RuleNature | null;
  setIsFamily?: boolean | null;
  priority?: number;
  enabled?: boolean;
}

export interface RulePreview {
  count: number;
  sample: Array<{ id: string; description: string | null; amount: number; date: string }>;
}

export function useRules() {
  const { currentUser } = useAuth();
  return useQuery({
    queryKey: ['rules'],
    queryFn: async () => (await apiClient.get<Rule[]>('/rules')).data ?? [],
    enabled: !!currentUser,
  });
}

export async function previewRule(input: Pick<RuleInput, 'pattern' | 'direction' | 'accountId' | 'minAmount' | 'maxAmount'>): Promise<RulePreview> {
  return (await apiClient.post<RulePreview>('/rules/preview', input)).data!;
}

function useInvalidate() {
  const queryClient = useQueryClient();
  return () => {
    for (const key of ['rules', 'transactions', 'dashboard', 'review', 'creditCards']) queryClient.invalidateQueries({ queryKey: [key] });
  };
}

type Changed = { changed: number };

export function useSaveRule() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async ({ id, ...input }: RuleInput & { id?: string }) =>
      (id ? await apiClient.patch<{ rule: Rule } & Changed>(`/rules/${id}`, input) : await apiClient.post<{ rule: Rule } & Changed>('/rules', input)).data!,
    onSuccess: invalidate,
  });
}

export function useDeleteRule() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (id: string) => (await apiClient.delete<{ id: string } & Changed>(`/rules/${id}`)).data!,
    onSuccess: invalidate,
  });
}

/** Rule fields kept when only toggling `enabled`. */
export const ruleToInput = (r: Rule): RuleInput => ({
  pattern: r.pattern,
  direction: r.direction,
  accountId: r.accountId,
  minAmount: r.minAmount,
  maxAmount: r.maxAmount,
  categoryName: r.categoryName,
  setNature: r.setNature,
  setIsFamily: r.setIsFamily,
  priority: r.priority,
  enabled: r.enabled,
});
