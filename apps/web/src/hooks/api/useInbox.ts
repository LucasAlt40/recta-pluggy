import { useEffect, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../../utils/api';
import { useAuth } from '../../context/AuthContext';
import type { Transaction } from '../../types';

export interface SyncStatus {
  nextUpdateAt: string | null;
  overdue: boolean;
  late?: string[];
  lastDataAt: string | null;
  lastImportAt?: string | null;
  running: boolean;
  newTransactions: number;
}

/** Header status. Polls every minute, every 15 s while a sync runs or a refresh is due. */
export function useSyncStatus() {
  const { currentUser } = useAuth();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['sync-status'],
    queryFn: async () => (await apiClient.get<SyncStatus>('/sync/status')).data!,
    enabled: !!currentUser,
    refetchInterval: (query) => {
      const d = query.state.data as SyncStatus | undefined;
      if (!d) return 60_000;
      const soon = d.nextUpdateAt ? new Date(d.nextUpdateAt).getTime() - Date.now() < 10 * 60_000 : false;
      return d.running || d.overdue || soon ? 15_000 : 60_000;
    },
    refetchOnWindowFocus: true,
  });

  // A background sync finished (or new bank data arrived): what is on screen may be stale, and
  // screens loaded at different moments would disagree. Refetch everything once.
  const previous = useRef<{ running: boolean; lastDataAt: string | null; lastImportAt: string | null } | null>(null);
  const data = query.data;
  useEffect(() => {
    if (!data) return;
    const before = previous.current;
    previous.current = { running: data.running, lastDataAt: data.lastDataAt, lastImportAt: data.lastImportAt ?? null };
    if (!before) return;
    const finished = before.running && !data.running;
    const newData = before.lastDataAt !== data.lastDataAt || before.lastImportAt !== (data.lastImportAt ?? null);
    if (finished || newData) {
      queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'sync-status' });
    }
  }, [data, queryClient]);

  return query;
}

/** Once per page load after login: ask the server to look for new bank data. */
export function useCheckOnLogin() {
  const { currentUser } = useAuth();
  const queryClient = useQueryClient();
  const done = useRef(false);
  useEffect(() => {
    if (!currentUser || done.current) return;
    done.current = true;
    apiClient
      .post<{ started: boolean }>('/sync/check', {})
      .then(() => queryClient.invalidateQueries({ queryKey: ['sync-status'] }))
      .catch(() => undefined);
  }, [currentUser, queryClient]);
}

export interface PendingMatch {
  legId: string;
  transactionId: string;
  matchedBy: string | null;
  description: string | null;
}

export function useInbox(enabled = true) {
  const { currentUser } = useAuth();
  return useQuery({
    queryKey: ['inbox'],
    queryFn: async () => (await apiClient.get<{ count: number; transactions: Transaction[]; pendingMatches: PendingMatch[] }>('/inbox')).data!,
    enabled: !!currentUser && enabled,
  });
}

export function useAckInbox() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (ids?: string[]) => (await apiClient.post<{ acknowledged: number }>('/inbox/ack', ids ? { ids } : {})).data!,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['inbox'] });
      queryClient.invalidateQueries({ queryKey: ['sync-status'] });
    },
  });
}
