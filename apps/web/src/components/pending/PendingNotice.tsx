/**
 * Opens by itself when the owner enters Recta: pending entries near the monthly deadline, and the
 * ones already cleaned by it. "Ver depois" closes it until the next time Recta is opened or unlocked.
 */
import { useEffect, useRef, useState } from 'react';
import { format } from 'date-fns';
import { AlertTriangle, Hourglass } from 'lucide-react';
import { Button, Modal } from '../ui';
import { useAuth } from '../../context/AuthContext';
import { useToastContext } from '../../context/ToastContext';
import { usePending, usePendingAction, usePendingStatus } from '../../hooks/api/usePending';
import { parseDateFromAPI, plural } from '../../utils/format';
import { PendingItem } from './PendingItem';

type Bulk = 'keep' | 'settle' | 'remove';
const BULK: Record<Bulk, { label: string; confirm: string }> = {
  keep: { label: 'Nenhum caiu', confirm: 'Manter todos pendentes até o próximo aviso?' },
  settle: { label: 'Todos caíram', confirm: 'Dar baixa em todos, sem ligar a transações?' },
  remove: { label: 'Remover todos', confirm: 'Remover todos? Dá para restaurar no histórico.' },
};

export function PendingNotice({ blocked, onVisibleChange }: { blocked: boolean; onVisibleChange?: (visible: boolean) => void }) {
  const { status: session } = useAuth();
  const { data: status } = usePendingStatus();
  const { success, error } = useToastContext();
  const action = usePendingAction();
  const [later, setLater] = useState(false);
  const [confirming, setConfirming] = useState<Bulk | null>(null);

  // What was waiting when the owner came in. Something registered now is not asked about now.
  const [atEntry, setAtEntry] = useState<string[] | null>(null);
  useEffect(() => {
    if (status && atEntry === null) setAtEntry(status.notice?.entryIds ?? []);
  }, [status, atEntry]);

  // Unlocking with the password counts as entering again.
  const previous = useRef(session);
  useEffect(() => {
    if (previous.current === 'locked' && session === 'authenticated') {
      setLater(false);
      setAtEntry(null);
    }
    previous.current = session;
  }, [session]);

  const expiredIds = status?.expiredIds ?? [];
  const noticeIds = (status?.notice?.entryIds ?? []).filter((id) => atEntry?.includes(id));
  const showExpired = expiredIds.length > 0;
  const visible = !blocked && !later && session === 'authenticated' && (showExpired || noticeIds.length > 0);
  const { data: open } = usePending('open', visible && !showExpired);
  const { data: history } = usePending('history', visible && showExpired);
  useEffect(() => onVisibleChange?.(visible), [visible, onVisibleChange]);

  if (!visible) return null;

  if (showExpired) {
    const entries = (history?.entries ?? []).filter((e) => expiredIds.includes(e.id));
    return (
      <Modal
        isOpen
        onClose={() => action.mutate({ type: 'ackExpired' })}
        size="lg"
        icon={Hourglass}
        iconTone="warning"
        title="Pendentes limpos pelo prazo"
        description={`${plural(expiredIds.length, 'pendente passou', 'pendentes passaram')} do dia 5 sem resposta e não ${expiredIds.length === 1 ? 'conta' : 'contam'} mais. Dá para restaurar agora ou depois, no histórico.`}
        footer={<Button onClick={() => action.mutate({ type: 'ackExpired' })} isLoading={action.isPending}>Entendi</Button>}
      >
        <ul className="divide-y divide-line-subtle">
          {entries.map((e) => (
            <PendingItem key={e.id} entry={e} review />
          ))}
        </ul>
      </Modal>
    );
  }

  const notice = status!.notice!;
  const entries = (open?.entries ?? []).filter((e) => noticeIds.includes(e.id));
  const deadline = format(parseDateFromAPI(notice.deadline), 'dd/MM');
  const lastDay = notice.deadline === format(new Date(), 'yyyy-MM-dd');

  const runBulk = async (bulk: Bulk) => {
    try {
      await action.mutateAsync({ type: 'bulk', action: bulk, ids: noticeIds });
      success('Pronto');
    } catch (e) {
      error(e instanceof Error ? e.message : 'Não foi possível salvar');
    }
    setConfirming(null);
  };

  return (
    <Modal
      isOpen
      onClose={() => setLater(true)}
      size="lg"
      icon={Hourglass}
      iconTone="warning"
      title={plural(noticeIds.length, 'pendente para conferir', 'pendentes para conferir')}
      description={lastDay ? 'Hoje é o último dia. O que ficar sem resposta será limpo amanhã.' : `Responda até ${deadline}. Depois disso, o que ficar sem resposta será limpo.`}
      footer={
        confirming ? (
          <div className="w-full">
            <p className="mb-3 text-sm text-content">{BULK[confirming].confirm}</p>
            <div className="flex gap-2 sm:justify-end">
              <Button variant="secondary" className="flex-1 sm:flex-none" onClick={() => setConfirming(null)} disabled={action.isPending}>
                Voltar
              </Button>
              <Button className="flex-1 sm:flex-none" variant={confirming === 'remove' ? 'destructive' : 'primary'} isLoading={action.isPending} onClick={() => runBulk(confirming)}>
                Confirmar
              </Button>
            </div>
          </div>
        ) : (
          <Button variant="secondary" onClick={() => setLater(true)}>
            Ver depois
          </Button>
        )
      }
    >
      {notice.staleBanks.length > 0 && (
        <div className="mb-2 flex items-start gap-2 rounded-lg bg-warning/10 px-3 py-2 text-[13px] text-content">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
          <div>
            {notice.staleBanks.map((b) => (
              <p key={b.institution}>
                {b.institution} sem dados novos{b.dataAt ? ` desde ${format(new Date(b.dataAt), 'dd/MM')}` : ''}. Pode ser só atraso do banco.
              </p>
            ))}
          </div>
        </div>
      )}
      {noticeIds.length > 1 && (
        <div className="flex flex-wrap gap-1.5 pb-1">
          {(Object.keys(BULK) as Bulk[]).map((b) => (
            <Button key={b} size="sm" variant="tertiary" disabled={action.isPending} onClick={() => setConfirming(b)}>
              {BULK[b].label}
            </Button>
          ))}
        </div>
      )}
      <ul className="divide-y divide-line-subtle">
        {entries.map((e) => (
          <PendingItem key={e.id} entry={e} review suggestions={open?.suggestions.filter((s) => s.entryId === e.id)} />
        ))}
      </ul>
    </Modal>
  );
}
