/** "Já caiu": closes the open sides, each with the bank transaction it became, when there is one. */
import { useState } from 'react';
import { format } from 'date-fns';
import { Check } from 'lucide-react';
import { Button, Modal, MoneyText, Skeleton, cn } from '../ui';
import { useToastContext } from '../../context/ToastContext';
import { usePendingAction, usePendingChoices, type PendingEntry, type PendingLeg } from '../../hooks/api/usePending';
import { parseDateFromAPI } from '../../utils/format';
import { pendingTitle } from '../../utils/pending';

/** Not arrived yet · closed without a transaction · the transaction's id. */
const WAIT = 'WAIT';
const NO_LINK = 'NO_LINK';

function LegChoices({ leg, canWait, value, onChange }: { leg: PendingLeg; canWait: boolean; value: string; onChange: (v: string) => void }) {
  const { data, isLoading } = usePendingChoices(leg.id);
  const option = (id: string, label: string, amount?: number) => (
    <label
      key={id}
      className={cn(
        'flex cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-2.5 text-[14px]',
        value === id ? 'border-brand bg-brand-soft' : 'border-line hover:bg-surface-sunken',
      )}
    >
      <input type="radio" checked={value === id} onChange={() => onChange(id)} className="h-4 w-4 shrink-0 accent-[#6D4CFF]" />
      <span className="min-w-0 flex-1 break-words text-content">{label}</span>
      {amount !== undefined && <MoneyText value={Math.abs(amount)} size="sm" className="shrink-0" />}
    </label>
  );
  return (
    <fieldset>
      <legend className="mb-2 text-[15px] font-semibold text-content">{leg.accountName}</legend>
      <div className="space-y-2">
        {option(NO_LINK, 'Já caiu, sem ligar a uma transação')}
        {canWait && option(WAIT, 'Este lado ainda não caiu')}
        {isLoading ? (
          <Skeleton className="h-11 rounded-xl" />
        ) : (
          data?.map((t) => option(t.id, `${t.description} · ${format(parseDateFromAPI(t.date), 'dd/MM')}${t.processing ? ' · processando' : ''}`, t.amount))
        )}
      </div>
    </fieldset>
  );
}

export function SettleModal({ entry, onClose }: { entry: PendingEntry; onClose: () => void }) {
  const open = entry.legs.filter((l) => l.status === 'OPEN');
  const action = usePendingAction();
  const { success, error } = useToastContext();
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const choiceOf = (leg: PendingLeg) => chosen[leg.id] ?? NO_LINK;
  const nothing = open.every((l) => choiceOf(l) === WAIT);

  const save = async () => {
    setBusy(true);
    try {
      for (const leg of open) {
        const choice = choiceOf(leg);
        if (choice === WAIT) continue;
        await action.mutateAsync(
          choice === NO_LINK ? { type: 'settle', id: entry.id, legId: leg.id } : { type: 'link', legId: leg.id, transactionId: choice },
        );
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
      icon={Check}
      title={`Já caiu: ${pendingTitle(entry)}`}
      description="Sai do valor com pendentes. Se a transação estiver na lista, escolha-a."
      footer={
        <div className="flex w-full gap-2 sm:justify-end">
          <Button variant="secondary" className="flex-1 sm:flex-none" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button className="flex-1 sm:flex-none" onClick={save} isLoading={busy} disabled={nothing}>
            Confirmar
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        {open.map((leg) => (
          <LegChoices key={leg.id} leg={leg} canWait={open.length > 1} value={choiceOf(leg)} onChange={(v) => setChosen((c) => ({ ...c, [leg.id]: v }))} />
        ))}
      </div>
    </Modal>
  );
}
