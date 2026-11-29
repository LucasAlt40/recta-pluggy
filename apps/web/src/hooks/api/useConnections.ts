import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../../utils/api';
import { useAuth } from '../../context/AuthContext';
import type { Account } from './useAccounts';

export type ConnectionHealth = 'OK' | 'SYNCING' | 'PARTIAL' | 'NEEDS_ACTION' | 'ERROR' | 'UNKNOWN';
export type SyncOutcome = 'RUNNING' | 'SUCCESS' | 'NO_CHANGES' | 'PARTIAL' | 'FAILED' | 'SKIPPED';

export interface SyncRun {
  id: string;
  trigger: 'SCHEDULE' | 'MANUAL' | 'STARTUP' | 'CONNECT';
  outcome: SyncOutcome;
  startedAt: string;
  finishedAt: string | null;
  counters: Record<string, number> | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface Connection {
  id: string;
  pluggyItemId: string;
  mode: 'MEUPLUGGY' | 'DIRECT';
  institutionName: string | null;
  institutionColor: string | null;
  isOpenFinance: boolean | null;
  health: ConnectionHealth;
  providerStatus: string | null;
  executionStatus: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  providerUpdatedAt: string | null;
  nextAutoSyncAt: string | null;
  consentExpiresAt: string | null;
  lastCheckAt: string | null;
  lastIngestAt: string | null;
  lastSuccessAt: string | null;
  accounts: Array<Account & { source?: string; numberMasked?: string | null; providerBalanceAt?: string | null; sharedLimitAccountId?: string | null }>;
  lastRun: SyncRun | null;
}

export interface ConnectionsResponse {
  configured: boolean;
  connections: Connection[];
}

const invalidateAll = (queryClient: ReturnType<typeof useQueryClient>) => {
  queryClient.invalidateQueries({ queryKey: ['connections'] });
  queryClient.invalidateQueries({ queryKey: ['accounts'] });
  queryClient.invalidateQueries({ queryKey: ['transactions'] });
  queryClient.invalidateQueries({ queryKey: ['dashboard'] });
};

export function useConnections() {
  const { currentUser } = useAuth();
  return useQuery({
    queryKey: ['connections'],
    queryFn: async () => (await apiClient.get<ConnectionsResponse>('/connections')).data!,
    enabled: !!currentUser,
    // Status changes on the server (scheduler); keep the page fresh while it is open.
    refetchInterval: 60_000,
  });
}

export function useConnectionRuns(connectionId: string | null) {
  return useQuery({
    queryKey: ['connections', connectionId, 'runs'],
    queryFn: async () => (await apiClient.get<SyncRun[]>(`/connections/${connectionId}/runs`)).data ?? [],
    enabled: !!connectionId,
  });
}

export function useAddConnection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (itemId: string) =>
      (await apiClient.post<{ connectionId: string; result: { outcome: SyncOutcome } }>('/connections', { itemId })).data!,
    onSuccess: () => invalidateAll(queryClient),
  });
}

export function useSyncConnection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (connectionId: string) =>
      (await apiClient.post<{ outcome: SyncOutcome }>(`/connections/${connectionId}/sync`, {})).data!,
    onSettled: () => invalidateAll(queryClient),
  });
}

export function useRemoveConnection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (connectionId: string) => apiClient.delete(`/connections/${connectionId}`),
    onSuccess: () => invalidateAll(queryClient),
  });
}
