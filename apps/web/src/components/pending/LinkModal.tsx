/**
 * Closes the open sides of a pending entry with the bank transaction each one became. There is no
 * closing by hand: without a bank transaction the entry stays pending.
 */
import { useState } from 'react';
import { format } from 'date-fns';
import { Link2 } from 'lucide-react';
import { Button, Modal, MoneyText, Skeleton, cn } from '../ui';
import { useToastContext } from '../../context/ToastContext';
import { usePendingAction, usePendingChoices, type PendingEntry, type PendingLeg } from '../../hooks/api/usePending';
import { parseDateFromAPI } from '../../utils/format';
import { pendingTitle } from '../../utils/pending';

function LegChoices({ leg, value, onChange }: { leg: PendingLeg; value?: string; onChange: (v: string) => void }) {
  const { data, isLoading } = usePendingChoices(leg.id);
  return (
    <fieldset>
      <legend className="mb-2 text-[15px] font-semibold text-content">{leg.accountName}</legend>
      <div className="space-y-2">
        {isLoading ? (
          <Skeleton className="h-11 rounded-xl" />
        ) : data?.length ? (
          data.map((t) => (
            <label
              key={t.id}
              className={cn(
                'flex cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-2.5 text-[14px]',
                value === t.id ? 'border-brand bg-brand-soft' : 'border-line hover:bg-surface-sunken',
              )}
            >
              <input type="radio" name={leg.id} checked={value === t.id} onChange={() => onChange(t.id)} className="h-4 w-4 shrink-0 accent-[#6D4CFF]" />
              <span className="min-w-0 flex-1 break-words text-content">
                {`${t.description} · ${format(parseDateFromAPI(t.date), 'dd/MM')}${t.processing ? ' · processando' : ''}`}
              </span>
              <MoneyText value={Math.abs(t.amount)} size="sm" className="shrink-0" />
            </label>
          ))
        ) : (
          <p className="text-[13px] text-content-secondary">O banco ainda não mandou nenhuma transação que sirva. Continua pendente.</p>
        )}
      </div>
    </fieldset>
  );
}

export function LinkModal({ entry, onClose }: { entry: PendingEntry; onClose: () => void }) {
  const open = entry.legs.filter((l) => l.status === 'OPEN');
  const action = usePendingAction();
  const { success, error } = useToastContext();
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    try {
      for (const leg of open) {
        if (chosen[leg.id]) await action.mutateAsync({ type: 'link', legId: leg.id, transactionId: chosen[leg.id] });
      }
      success('Baixa feita');
      onClose();
    } catch (e) {
      error(e instanceof Error ? e.message : 'Não foi possível salvar');
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      dismissible={!busy}
      icon={Link2}
      title={`Ligar à transação: ${pendingTitle(entry)}`}
      description="Escolha a transação que o banco mandou para esta compra ou movimento."
      footer={
        <div className="flex w-full gap-2 sm:justify-end">
          <Button variant="secondary" className="flex-1 sm:flex-none" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button className="flex-1 sm:flex-none" onClick={save} isLoading={busy} disabled={!open.some((l) => chosen[l.id])}>
            Confirmar
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        {open.map((leg) => (
          <LegChoices key={leg.id} leg={leg} value={chosen[leg.id]} onChange={(v) => setChosen((c) => ({ ...c, [leg.id]: v }))} />
        ))}
      </div>
    </Modal>
  );
}
