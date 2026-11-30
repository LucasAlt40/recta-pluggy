/** One "Registrar" for every screen: a pending entry, or a normal one when the account is manual. */
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import TransactionModal from '../TransactionModal';
import { useTransactions } from '../../context/TransactionsContext';
import type { PendingEntry } from '../../hooks/api/usePending';
import { PendingForm, type PendingDraft } from './PendingForm';

interface PendingUi {
  register: (draft?: PendingDraft) => void;
  edit: (entry: PendingEntry) => void;
}

const PendingContext = createContext<PendingUi | null>(null);

// eslint-disable-next-line react-refresh/only-export-components
export const usePendingUi = (): PendingUi => {
  const value = useContext(PendingContext);
  if (!value) throw new Error('usePendingUi must be used inside PendingProvider');
  return value;
};

type Open = { type: 'pending'; draft?: PendingDraft; entry?: PendingEntry } | { type: 'manual'; accountId: string | null } | null;

export function PendingProvider({ children }: { children: ReactNode }) {
  const { accounts } = useTransactions();
  const [open, setOpen] = useState<Open>(null);
  const close = () => setOpen(null);
  const hasManual = accounts.some((a) => a.source !== 'PLUGGY');

  const register = useCallback(
    (draft?: PendingDraft) => {
      const account = accounts.find((a) => a.id === draft?.accountId);
      const manual = account ? account.source !== 'PLUGGY' : !accounts.some((a) => a.source === 'PLUGGY');
      setOpen(manual ? { type: 'manual', accountId: account?.id ?? null } : { type: 'pending', draft });
    },
    [accounts],
  );
  const edit = useCallback((entry: PendingEntry) => setOpen({ type: 'pending', entry }), []);
  const value = useMemo(() => ({ register, edit }), [register, edit]);

  return (
    <PendingContext.Provider value={value}>
      {children}
      {open?.type === 'pending' && (
        <PendingForm
          draft={open.draft}
          entry={open.entry}
          onClose={close}
          onManual={hasManual ? () => setOpen({ type: 'manual', accountId: null }) : undefined}
        />
      )}
      {open?.type === 'manual' && <TransactionModal transaction={null} defaultAccountId={open.accountId} onClose={close} />}
    </PendingContext.Provider>
  );
}
