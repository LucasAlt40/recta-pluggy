/**
 * Opens by itself when the owner enters (or comes back to) Recta: purchases made with Apple Pay
 * since the last time, and taps that need an answer. "Ver depois" closes it until the next time.
 */
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Smartphone } from 'lucide-react';
import { Button, Modal } from '../ui';
import { useAuth } from '../../context/AuthContext';
import { useToastContext } from '../../context/ToastContext';
import { usePending } from '../../hooks/api/usePending';
import { useMarkWalletSeen, useWallet, useWalletAction, type WalletAction } from '../../hooks/api/useWallet';
import { plural } from '../../utils/format';
import { PendingItem } from '../pending/PendingItem';
import { WaitingTap } from './WaitingTap';

export function ApplePayNotice({ blocked }: { blocked: boolean }) {
  const { status: session } = useAuth();
  const { data } = useWallet();
  const { success, error } = useToastContext();
  const action = useWalletAction();
  const markSeen = useMarkWalletSeen();
  const navigate = useNavigate();
  const onPage = useLocation().pathname === '/app/apple-pay';
  const [snoozed, setSnoozed] = useState<string[]>([]);

  // Unlocking with the password counts as entering again.
  const previous = useRef(session);
  useEffect(() => {
    if (previous.current === 'locked' && session === 'authenticated') setSnoozed([]);
    previous.current = session;
  }, [session]);

  const waiting = data?.waiting ?? [];
  const unseen = data?.unseen ?? [];
  const ids = [...waiting, ...unseen].map((t) => t.id);
  const visible = !blocked && !onPage && session === 'authenticated' && ids.some((id) => !snoozed.includes(id));
  const { data: open } = usePending('open', visible && unseen.length > 0);

  if (!visible) return null;

  const entries = (open?.entries ?? []).filter((e) => unseen.some((t) => t.pendingEntryId === e.id));
  const later = () => setSnoozed(ids);
  const done = () => {
    later();
    if (unseen[0]) markSeen.mutate(unseen[0].receivedAt);
  };
  const act = async (a: WalletAction, ok: string) => {
    try {
      await action.mutateAsync(a);
      success(ok);
    } catch (e) {
      error(e instanceof Error ? e.message : 'Não foi possível salvar');
    }
  };

  return (
    <Modal
      isOpen
      onClose={later}
      size="lg"
      icon={Smartphone}
      title={plural(ids.length, 'compra no Apple Pay', 'compras no Apple Pay')}
      description={waiting.length ? `${plural(waiting.length, 'precisa', 'precisam')} de você para entrar no Recta.` : 'Já estão pendentes, esperando o banco.'}
      footer={
        <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button
            variant="secondary"
            onClick={() => {
              later();
              navigate('/app/apple-pay');
            }}
          >
            Abrir Apple Pay
          </Button>
          <Button onClick={done}>{unseen.length ? 'Entendi' : 'Ver depois'}</Button>
        </div>
      }
    >
      <ul className="divide-y divide-line-subtle">
        {waiting.map((t) => (
          <WaitingTap key={t.id} tap={t} accounts={data!.accounts} act={act} busy={action.isPending} />
        ))}
        {entries.map((e) => (
          <PendingItem key={e.id} entry={e} />
        ))}
      </ul>
    </Modal>
  );
}
