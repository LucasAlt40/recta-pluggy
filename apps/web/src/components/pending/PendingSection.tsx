/** "Pendentes" card: everything (Transações) or only what touches some accounts (Contas, Cartões). */
import { useState } from 'react';
import { Button, Modal, Skeleton } from '../ui';
import { usePending, type PendingEntry } from '../../hooks/api/usePending';
import { Link } from 'react-router-dom';
import { useWallet } from '../../hooks/api/useWallet';
import { PendingItem } from './PendingItem';

/** Apple Pay taps that could not become a pending entry alone (unknown card, no amount). */
function WalletWaiting() {
  const { data } = useWallet();
  const n = data?.waiting.length ?? 0;
  if (!n) return null;
  return (
    <Link to="/app/apple-pay" className="mb-3 block rounded-xl bg-warning/10 px-3.5 py-2.5 text-[13px] font-medium text-warning hover:underline">
      {n === 1 ? '1 compra do Apple Pay está' : `${n} compras do Apple Pay estão`} esperando você na aba Apple Pay.
    </Link>
  );
}

const touches = (e: PendingEntry, accountIds?: string[]) => !accountIds || e.legs.some((l) => accountIds.includes(l.accountId));

function HistoryModal({ onClose }: { onClose: () => void }) {
  const { data, isLoading } = usePending('history');
  return (
    <Modal isOpen onClose={onClose} size="lg" title="Histórico de pendentes" description="Baixados, removidos e limpos pelo prazo (os 100 mais recentes).">
      {isLoading ? (
        <Skeleton className="h-24 rounded-xl" />
      ) : data?.entries.length ? (
        <ul className="divide-y divide-line-subtle">
          {data.entries.map((e) => (
            <PendingItem key={e.id} entry={e} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-content-secondary">Nada no histórico ainda.</p>
      )}
    </Modal>
  );
}

export function PendingSection({ accountIds, showHistory = false, className }: { accountIds?: string[]; showHistory?: boolean; className?: string }) {
  const { data } = usePending('open');
  const [history, setHistory] = useState(false);
  const entries = (data?.entries ?? []).filter((e) => touches(e, accountIds));
  const wallet = useWallet();
  const walletWaiting = !accountIds && !!wallet.data?.waiting.length;
  if (!entries.length && !showHistory && !walletWaiting) return null;

  return (
    <section id="pendentes" aria-label="Pendentes" className={className}>
      {!accountIds && <WalletWaiting />}
      {entries.length > 0 ? (
        <div className="surface-card p-4 sm:p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-[17px] leading-6 text-content">Pendentes ({entries.length})</h2>
              <p className="text-[12px] text-content-tertiary">Você registrou e o banco ainda não confirmou. Fora dos relatórios.</p>
            </div>
            {showHistory && (
              <Button size="sm" variant="ghost" onClick={() => setHistory(true)}>
                Histórico
              </Button>
            )}
          </div>
          <ul className="mt-1 divide-y divide-line-subtle">
            {entries.map((e) => (
              <PendingItem key={e.id} entry={e} suggestions={data?.suggestions.filter((s) => s.entryId === e.id)} />
            ))}
          </ul>
        </div>
      ) : (
        <button type="button" onClick={() => setHistory(true)} className="py-1 text-[13px] font-medium text-brand hover:underline">
          Histórico de pendentes
        </button>
      )}
      {history && <HistoryModal onClose={() => setHistory(false)} />}
    </section>
  );
}
