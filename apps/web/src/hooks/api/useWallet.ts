/** Apple Pay (iPhone Shortcuts): token, Wallet cards → accounts, taps waiting for the owner. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../../utils/api';
import { useAuth } from '../../context/AuthContext';

export type WalletTapStatus = 'CREATED' | 'DUPLICATE' | 'UNMAPPED_CARD' | 'NO_AMOUNT' | 'FOREIGN' | 'IGNORED';

export interface WalletTap {
  id: string;
  status: WalletTapStatus;
  cardId: string | null;
  cardName: string | null;
  amount: number | null;
  currency: string | null;
  merchant: string | null;
  occurredAt: string;
  receivedAt: string;
  pendingEntryId: string | null;
}

export interface WalletOverview {
  token: { active: boolean; createdAt: string | null };
  accounts: Array<{ id: string; name: string; type: string; numberMasked: string | null }>;
  cards: Array<{ id: string; name: string; accountId: string | null; accountName: string | null; lastSeenAt: string }>;
  waiting: WalletTap[];
  recent: WalletTap[];
  /** Became a pending entry since the owner last saw the purchases (newest first). */
  unseen: WalletTap[];
}

export function useWallet() {
  const { currentUser } = useAuth();
  return useQuery({
    queryKey: ['wallet'],
    queryFn: async () => (await apiClient.get<WalletOverview>('/wallet')).data!,
    enabled: !!currentUser,
    // A tap happens outside the app: read again every time the owner comes back to it.
    refetchOnWindowFocus: 'always',
  });
}

export type WalletAction =
  | { type: 'createToken' }
  | { type: 'revokeToken' }
  | { type: 'mapCard'; cardId: string; accountId: string | null }
  | { type: 'resolve'; tapId: string; amount?: number; accountId?: string }
  | { type: 'ignore'; tapId: string };

async function run(a: WalletAction): Promise<string | null> {
  switch (a.type) {
    case 'createToken':
      return (await apiClient.post<{ token: string }>('/wallet/token', {})).data!.token;
    case 'revokeToken':
      await apiClient.delete('/wallet/token');
      return null;
    case 'mapCard':
      await apiClient.put(`/wallet/cards/${a.cardId}`, { accountId: a.accountId });
      return null;
    case 'resolve':
      await apiClient.post(`/wallet/taps/${a.tapId}/resolve`, { amount: a.amount, accountId: a.accountId });
      return null;
    case 'ignore':
      await apiClient.post(`/wallet/taps/${a.tapId}/ignore`, {});
      return null;
  }
}

/** Creating pending entries moves balances and bills: everything on screen is read again. */
export function useWalletAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSettled: () => queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'sync-status' }),
  });
}

/** The owner saw the new purchases up to `until`. */
export function useMarkWalletSeen() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (until: string) => apiClient.post('/wallet/seen', { until }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['wallet'] }),
  });
}
