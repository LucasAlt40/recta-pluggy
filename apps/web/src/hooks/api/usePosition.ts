import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useWho, whoParam } from '../../context/WhoContext';
import { apiClient } from '../../utils/api';
import { useAuth } from '../../context/AuthContext';

export type AssetGroup = 'CASH' | 'INVESTMENTS' | 'MANUAL_ASSETS' | 'CARD_DEBT' | 'MANUAL_DEBTS';

export interface PositionItem {
  id: string;
  kind: 'ACCOUNT' | 'MANUAL';
  name: string;
  group: AssetGroup;
  amount: number;
  institution: string | null;
  asOf: string | null;
}

export interface UpcomingBill {
  accountId: string;
  accountName: string;
  institution: string | null;
  billId: string;
  /** Reference month ("YYYY-MM"); empty when the bank sends no bills. */
  month: string;
  closingDate: string;
  dueDate: string;
  total: number;
  status: 'OPEN' | 'CLOSED' | 'PARTIAL' | 'PAID' | 'OVERDUE';
  isClosed: boolean;
  minimumPayment: number | null;
  noBillData?: boolean;
}

export interface ConnectionFreshness {
  id: string;
  institution: string | null;
  color: string | null;
  health: 'OK' | 'PARTIAL' | 'SYNCING' | 'NEEDS_ACTION' | 'ERROR' | 'UNKNOWN';
  message: string | null;
  dataAt: string | null;
  hoursAgo: number | null;
}

export interface HistoricalAverage {
  months: number;
  income: number;
  expense: number;
  balance: number;
}

export interface FinancingStatus {
  installmentAmount: number;
  totalInstallments: number;
  paid: number;
  remaining: number;
  outstanding: number;
  remainingNominal: number;
  next: {
    number: number;
    dueDate: string;
    state: 'UPCOMING' | 'DUE_TODAY' | 'OVERDUE' | 'FINISHED';
    daysLate: number;
    lateCharges: number;
    amountDue: number;
  } | null;
  lastDueDate: string | null;
  detectedPayments: Array<{ id: string; date: string; amount: number; description: string | null }>;
  lateFee: number | null;
  dailyInterest: number | null;
}

export interface FinancingInput {
  installmentAmount: number;
  totalInstallments: number;
  paidInstallments: number;
  nextDueDate: string;
  paymentPattern?: string | null;
  lateFee?: number | null;
  dailyInterest?: number | null;
}

export interface Position {
  netWorth: { total: number; assets: number; liabilities: number; groups: Record<AssetGroup, number>; items: PositionItem[] };
  netWorthHistory: Array<{ date: string; total: number }>;
  month: {
    month: string;
    accrual: { income: number; expenses: number; result: number };
    cash: { inflow: number; outflow: number; cardBillsPaid: number; result: number };
  };
  upcomingBills: UpcomingBill[];
  /** The same bills with pending entries, plus the ones that only have pending entries. */
  expectedBills: Array<UpcomingBill & { expectedTotal: number }>;
  commitments: { total: number; beyondHorizon: number; activePlans: number; months: Array<{ month: string; total: number; family: number; count: number }> };
  connections: ConnectionFreshness[];
  historicalAverage: HistoricalAverage | null;
  financings: Array<FinancingStatus & { id: string; name: string; securedBy: { id: string; name: string } | null }>;
}

export function usePosition(month: string) {
  const { currentUser } = useAuth();
  const { who } = useWho();
  return useQuery({
    queryKey: ['dashboard', 'position', month, who],
    queryFn: async () => (await apiClient.get<Position>('/dashboard/position', { month, ...whoParam(who) })).data!,
    enabled: !!currentUser,
    // Changing the month keeps the cards on screen instead of flashing skeletons.
    placeholderData: keepPreviousData,
  });
}

export function useHistoricalAverage(month: string, enabled = true) {
  const { currentUser } = useAuth();
  return useQuery({
    queryKey: ['dashboard', 'historical-average', month],
    queryFn: async () => (await apiClient.get<HistoricalAverage | null>('/dashboard/historical-average', { month })).data ?? null,
    enabled: !!currentUser && enabled,
  });
}

export type AssetKind = 'VEHICLE' | 'REAL_ESTATE' | 'INVESTMENT' | 'OTHER' | 'DEBT';

export interface ManualAsset {
  id: string;
  name: string;
  kind: AssetKind;
  value: number;
  valuedAt: string;
  notes: string | null;
  includeInNetWorth: boolean;
  securedByAssetId: string | null;
  financing: (FinancingStatus & { paymentPattern: string | null; nextDueDate: string | null; countedPaid: number }) | null;
  valuations: Array<{ id: string; value: number; valuedAt: string }>;
}

export function useAssets() {
  const { currentUser } = useAuth();
  return useQuery({
    queryKey: ['assets'],
    queryFn: async () => (await apiClient.get<ManualAsset[]>('/assets')).data ?? [],
    enabled: !!currentUser,
  });
}

function useInvalidate() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: ['assets'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard'] });
  };
}

export function useCreateAsset() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (input: {
      name: string;
      kind: AssetKind;
      value?: number;
      valuedAt?: string;
      notes?: string | null;
      includeInNetWorth?: boolean;
      financing?: FinancingInput | null;
      securedByAssetId?: string | null;
    }) =>
      (await apiClient.post<ManualAsset>('/assets', input)).data!,
    onSuccess: invalidate,
  });
}

export function useUpdateAsset() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async ({
      id,
      ...input
    }: {
      id: string;
      name?: string;
      kind?: AssetKind;
      notes?: string | null;
      includeInNetWorth?: boolean;
      financing?: FinancingInput | null;
      securedByAssetId?: string | null;
    }) =>
      (await apiClient.patch<ManualAsset>(`/assets/${id}`, input)).data!,
    onSuccess: invalidate,
  });
}

export function useAddValuation() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async ({ id, value, valuedAt }: { id: string; value: number; valuedAt?: string }) =>
      (await apiClient.post<ManualAsset>(`/assets/${id}/valuations`, { value, valuedAt })).data!,
    onSuccess: invalidate,
  });
}

export function useDeleteValuation() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async ({ id, valuationId }: { id: string; valuationId: string }) =>
      (await apiClient.delete<ManualAsset>(`/assets/${id}/valuations/${valuationId}`)).data!,
    onSuccess: invalidate,
  });
}

export function useDeleteAsset() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (id: string) => apiClient.delete(`/assets/${id}`),
    onSuccess: invalidate,
  });
}
