/** One pending entry in a list: what it is, where each side stands and what can be done. */
import { useState } from 'react';
import { format } from 'date-fns';
import { AlertTriangle, ArrowLeftRight, Check, CreditCard, Hourglass, Link2, Pencil, RotateCcw, Smartphone, Trash2, Undo2, type LucideIcon } from 'lucide-react';
import { Badge, Button, MoneyText } from '../ui';
import { useToastContext } from '../../context/ToastContext';
import { usePendingAction, type PendingAction, type PendingEntry, type PendingLeg, type PendingSuggestion } from '../../hooks/api/usePending';
import { parseDateFromAPI } from '../../utils/format';
import { pendingTitle } from '../../utils/pending';
import { usePendingUi } from './PendingProvider';
import { LinkModal } from './LinkModal';

const dayMonth = (ymd: string) => format(parseDateFromAPI(ymd), 'dd/MM');

const LEG_STATUS: Record<PendingLeg['status'], string> = {
  OPEN: 'aguardando o banco',
  MATCHED: 'chegou do banco',
  SETTLED: 'baixado sem transação',
  REMOVED: 'removido',
  EXPIRED: 'limpo pelo prazo',
};

const ICONS: Record<PendingEntry['kind'], LucideIcon> = { EXPENSE: Hourglass, INCOME: Hourglass, TRANSFER: ArrowLeftRight, BILL_PAYMENT: CreditCard };

const legText = (leg: PendingLeg, entry: PendingEntry) => {
  if (leg.processing) return 'banco processando (ainda conta)';
  if (leg.status === 'EXPIRED' && entry.expiredBy === 'NOT_ARRIVED') return 'não chegou do banco em 15 dias (talvez recusada)';
  const when = leg.transaction ? ` em ${dayMonth(leg.transaction.date)}` : '';
  return `${LEG_STATUS[leg.status]}${when}`;
};

export function PendingItem({ entry, suggestions = [], review = false }: { entry: PendingEntry; suggestions?: PendingSuggestion[]; review?: boolean }) {
  const ui = usePendingUi();
  const action = usePendingAction();
  const { success, error } = useToastContext();
  const [linking, setLinking] = useState(false);

  const act = async (a: PendingAction, message: string) => {
    try {
      await action.mutateAsync(a);
      success(message);
    } catch (e) {
      error(e instanceof Error ? e.message : 'Não foi possível salvar');
    }
  };

  const Icon = ICONS[entry.kind];
  const two = entry.legs.length > 1;
  const isOpen = entry.legs.some((l) => l.status === 'OPEN');
  const restorable = !isOpen && entry.legs.some((l) => l.status === 'REMOVED' || l.status === 'SETTLED' || l.status === 'EXPIRED');
  const linked = entry.legs.filter((l) => l.status === 'MATCHED');
  const busy = action.isPending;
  const showStatus = two || !isOpen;

  return (
    <li className="py-3">
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-warning/10 text-warning" aria-hidden="true">
          <Icon className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="break-words text-[15px] font-medium leading-5 text-content">{pendingTitle(entry)}</p>
          {(entry.origin === 'APPLE_PAY' || entry.maybeDeclined) && (
            <div className="mt-0.5 flex flex-wrap gap-1">
              {entry.origin === 'APPLE_PAY' && <Badge icon={Smartphone}>Apple Pay</Badge>}
              {entry.maybeDeclined && (
                <Badge tone="warning" icon={AlertTriangle}>
                  Não chegou do banco — talvez recusada
                </Badge>
              )}
            </div>
          )}
          <p className="text-[12px] text-content-secondary">
            {[dayMonth(entry.date), entry.legs.map((l) => l.accountName).join(' → '), entry.installments > 1 ? `${entry.installments}x` : null]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {showStatus &&
            entry.legs.map((l) => (
              <p key={l.id} className="break-words text-[12px] text-content-tertiary">
                {two ? `${l.accountName}: ` : ''}
                {legText(l, entry)}
                {l.transaction && Math.abs(l.transaction.amount) !== Math.abs(l.amount) && entry.installments === 1 && (
                  <>
                    {' · '}
                    <MoneyText value={Math.abs(l.transaction.amount)} size="sm" className="!text-[12px]" />
                  </>
                )}
              </p>
            ))}
          {entry.replaces && isOpen && <p className="break-words text-[12px] text-content-tertiary">Substitui o previsto: {entry.replaces.label}, {dayMonth(entry.replaces.date)}</p>}
        </div>
        <MoneyText
          value={two ? entry.amount : entry.legs[0].amount}
          sign={two ? 'none' : 'always'}
          tone={two ? 'neutral' : 'semantic'}
          className="shrink-0"
        />
      </div>

      {suggestions.map((s) => (
        <div key={s.legId} className="mt-2 rounded-xl bg-brand-soft px-3.5 py-3">
          <p className="break-words text-[13px] text-content">
            <span className="font-semibold">Parece ser este:</span> {s.transaction.description} · {dayMonth(s.transaction.date)} ·{' '}
            <MoneyText value={Math.abs(s.transaction.amount)} size="sm" className="!text-[13px]" />
          </p>
          <div className="mt-2 flex gap-2">
            <Button size="sm" icon={Check} disabled={busy} onClick={() => act({ type: 'link', legId: s.legId, transactionId: s.transaction.id }, 'Baixa feita')}>
              É este
            </Button>
            <Button size="sm" variant="tertiary" disabled={busy} onClick={() => act({ type: 'reject', legId: s.legId, transactionId: s.transaction.id }, 'Não será sugerido de novo')}>
              Não é
            </Button>
          </div>
        </div>
      ))}

      <div className="mt-2 flex flex-wrap gap-1 [&>button]:gap-1.5 [&>button]:px-2">
        {isOpen && review && (
          <Button size="sm" variant="secondary" icon={Hourglass} disabled={busy} onClick={() => act({ type: 'keep', id: entry.id }, 'Continua pendente até o próximo aviso')}>
            Ainda não caiu
          </Button>
        )}
        {isOpen && (
          <>
            <Button size="sm" variant="tertiary" icon={Link2} disabled={busy} onClick={() => setLinking(true)}>
              Ligar à transação
            </Button>
            {entry.editable && !review && (
              <Button size="sm" variant="ghost" icon={Pencil} disabled={busy} onClick={() => ui.edit(entry)}>
                Editar
              </Button>
            )}
            <Button size="sm" variant="ghost" icon={Trash2} disabled={busy} onClick={() => act({ type: 'remove', id: entry.id }, 'Removido. Dá para restaurar no histórico.')}>
              Remover
            </Button>
          </>
        )}
        {restorable && (
          <Button size="sm" variant="tertiary" icon={RotateCcw} disabled={busy} onClick={() => act({ type: 'restore', id: entry.id }, 'Pendente restaurado')}>
            Restaurar
          </Button>
        )}
        {!review &&
          linked.map((l) => (
            <Button key={l.id} size="sm" variant="ghost" icon={Undo2} disabled={busy} onClick={() => act({ type: 'unlink', legId: l.id }, 'Baixa desfeita')}>
              Desfazer baixa{two ? ` (${l.accountName})` : ''}
            </Button>
          ))}
      </div>
      {linking && <LinkModal entry={entry} onClose={() => setLinking(false)} />}
    </li>
  );
}
