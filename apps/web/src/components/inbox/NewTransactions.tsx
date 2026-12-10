/**
 * "Novas transações": opens by itself when the banks send something new, so the owner sees what
 * moved in the accounts and can set the category and the Família tag right away. Also the header
 * pieces: next bank update (with a countdown when it is close) and the inbox button.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale/pt-BR';
import { Check, CheckCheck, Hourglass, Inbox, RefreshCw, Users } from 'lucide-react';
import { Button, Modal, MoneyText, cn } from '../ui';
import CategoryCombobox from '../CategoryCombobox';
import { useAccounts } from '../../hooks/api/useAccounts';
import { useDefaultHousehold } from '../../hooks/useDefaultHousehold';
import { useUpdateTransaction } from '../../hooks/api/useTransactions';
import { useAckInbox, useCheckOnLogin, useInbox, useSyncStatus, type PendingMatch } from '../../hooks/api/useInbox';
import { usePending, usePendingAction, type PendingEntry, type PendingSuggestion } from '../../hooks/api/usePending';
import { PendingNotice } from '../pending/PendingNotice';
import { ApplePayNotice } from '../wallet/ApplePayNotice';
import { TransactionType } from '../../lib/enums';
import { formatRemaining } from '../session/SessionTimer';
import type { Transaction } from '../../types';
import { formatCurrency, plural } from '../../utils/format';
import { pendingTitle } from '../../utils/pending';
import { useToastContext } from '../../context/ToastContext';

const brl = (v: number) => formatCurrency(v, 'BRL');

const SNOOZE_KEY = 'recta-inbox-snoozed';

/** The transaction closed a pending entry (undo), or looks like one (one tap). */
function PendingHint({ match, suggestion, entry }: { match?: PendingMatch; suggestion?: PendingSuggestion; entry?: PendingEntry }) {
  const action = usePendingAction();
  const { success, error } = useToastContext();
  const act = async (a: Parameters<typeof action.mutateAsync>[0], message: string) => {
    try {
      await action.mutateAsync(a);
      success(message);
    } catch (e) {
      error(e instanceof Error ? e.message : 'Não foi possível salvar');
    }
  };
  if (!match && !(suggestion && entry)) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-brand-soft px-3 py-2 text-[13px] text-content">
      <Hourglass className="h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
      {match ? (
        <>
          <span className="min-w-0 flex-1 break-words">Baixou seu pendente{match.description ? `: ${match.description}` : ''}</span>
          <Button size="sm" variant="ghost" disabled={action.isPending} onClick={() => act({ type: 'unlink', legId: match.legId }, 'Baixa desfeita')}>
            Desfazer
          </Button>
        </>
      ) : (
        <>
          <span className="min-w-[180px] flex-1 break-words">
            Parece ser este: {pendingTitle(entry!)} · <MoneyText value={entry!.amount} size="sm" className="!text-[13px]" />
          </span>
          <Button size="sm" disabled={action.isPending} onClick={() => act({ type: 'link', legId: suggestion!.legId, transactionId: suggestion!.transaction.id }, 'Baixa feita')}>
            É este
          </Button>
          <Button size="sm" variant="ghost" disabled={action.isPending} onClick={() => act({ type: 'reject', legId: suggestion!.legId, transactionId: suggestion!.transaction.id }, 'Não será sugerido de novo')}>
            Não é
          </Button>
        </>
      )}
    </div>
  );
}

function Row({ t, accountName, onDone, hint }: { t: Transaction; accountName: string; onDone: (id: string) => void; hint?: ReactNode }) {
  const update = useUpdateTransaction();
  const { householdId } = useDefaultHousehold();
  const isExpense = String(t.type) === 'EXPENSE';
  const [category, setCategory] = useState<string>(t.categoryName ?? '');
  const [family, setFamily] = useState<boolean>(!!t.isFamily);
  const date = t.date instanceof Date ? t.date : new Date(String(t.date).slice(0, 10) + 'T12:00:00');

  const save = (patch: { categoryName?: string; isFamily?: boolean }) => update.mutate({ id: t.id!, ...patch } as never);

  return (
    <li className="py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-[15px] font-medium text-content" title={t.description}>
            {t.displayName || t.description}
          </p>
          <p className="text-[12px] text-content-secondary">
            {format(date, "dd 'de' MMM", { locale: ptBR })} · {accountName}
            {t.status === 'PENDING' ? ' · processando' : ''}
          </p>
        </div>
        <MoneyText value={isExpense ? -Math.abs(t.amount) : Math.abs(t.amount)} sign="always" tone="semantic" className="shrink-0" />
      </div>
      {hint}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <div className="min-w-full flex-1 sm:min-w-[180px]">
          <CategoryCombobox
            value={category}
            onValueChange={(v) => {
              setCategory(v);
              save({ categoryName: v });
            }}
            type={isExpense ? TransactionType.EXPENSE : TransactionType.INCOME}
            householdId={householdId ?? undefined}
          />
        </div>
        {isExpense && (
          <button
            type="button"
            onClick={() => {
              setFamily(!family);
              save({ isFamily: !family });
            }}
            aria-pressed={family}
            className={cn(
              'inline-flex h-10 items-center gap-1.5 rounded-lg border px-3 text-[13px] font-medium transition-colors',
              family ? 'border-brand bg-brand-soft text-brand-on-soft' : 'border-line text-content-secondary hover:bg-surface-sunken',
            )}
          >
            <Users className="h-4 w-4" aria-hidden="true" />
            Família
          </button>
        )}
        <Button size="sm" variant="secondary" className="ms-auto h-10" icon={Check} onClick={() => onDone(t.id!)} isLoading={update.isPending}>
          OK
        </Button>
      </div>
    </li>
  );
}

export function NewTransactionsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data, isLoading } = useInbox(open);
  const { data: pending } = usePending('open', open);
  const ack = useAckInbox();
  const { householdId } = useDefaultHousehold();
  const { data: accountsData } = useAccounts({ householdId: householdId ?? '' });
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const rows = useMemo(() => (data?.transactions ?? []).filter((t) => !hidden.has(t.id!)), [data, hidden]);
  const accountName = (id?: string) => accountsData?.accounts.find((a) => a.id === id)?.name ?? '';
  const totalOut = rows.filter((t) => String(t.type) === 'EXPENSE').reduce((s, t) => s + Math.abs(t.amount), 0);
  const totalIn = rows.filter((t) => String(t.type) !== 'EXPENSE').reduce((s, t) => s + Math.abs(t.amount), 0);

  const hintFor = (id: string) => {
    const suggestion = pending?.suggestions.find((s) => s.transaction.id === id);
    return (
      <PendingHint
        match={data?.pendingMatches.find((m) => m.transactionId === id)}
        suggestion={suggestion}
        entry={pending?.entries.find((e) => e.id === suggestion?.entryId)}
      />
    );
  };

  const done = (id: string) => {
    setHidden((h) => new Set(h).add(id));
    ack.mutate([id]);
  };

  useEffect(() => {
    if (open && !isLoading && data && rows.length === 0 && data.count > 0) onClose();
  }, [open, isLoading, data, rows.length, onClose]);

  return (
    <Modal
      isOpen={open}
      onClose={onClose}
      title="Novas transações"
      description={
        rows.length
          ? [
              `${plural(rows.length, 'movimento novo', 'movimentos novos')} desde a última vez`,
              totalOut ? `saídas ${brl(totalOut)}` : null,
              totalIn ? `entradas ${brl(totalIn)}` : null,
            ]
              .filter(Boolean)
              .join(' · ')
          : 'Nada novo por enquanto.'
      }
      icon={Inbox}
      size="lg"
      footer={
        <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Ver depois
          </Button>
          {rows.length > 0 && (
            <Button
              icon={CheckCheck}
              isLoading={ack.isPending}
              onClick={async () => {
                await ack.mutateAsync(rows.map((t) => t.id!));
                onClose();
              }}
            >
              Marcar todas como vistas
            </Button>
          )}
        </div>
      }
    >
      <p className="text-[13px] text-content-secondary">
        Ajuste a categoria e marque o que foi da família. As mudanças são salvas na hora; "OK" tira da lista.
      </p>
      <ul className="mt-1 divide-y divide-line-subtle">
        {rows.map((t) => (
          <Row
            // Linking or undoing can change the category and Família: start again from the new values.
            key={`${t.id}-${data?.pendingMatches.find((m) => m.transactionId === t.id)?.legId ?? ''}`}
            t={t}
            accountName={accountName(t.accountId)}
            onDone={done}
            hint={hintFor(t.id!)}
          />
        ))}
      </ul>
    </Modal>
  );
}

/** Header: inbox button + next bank update. Opens the sheet by itself when something new arrives. */
export function SyncHeader() {
  useCheckOnLogin();
  const { data: status } = useSyncStatus();
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [pendingNotice, setPendingNotice] = useState(false);
  const count = status?.newTransactions ?? 0;

  useEffect(() => {
    const i = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(i);
  }, []);

  // Auto-open once per new batch (closing with "Ver depois" snoozes until more arrive).
  useEffect(() => {
    if (!status || count === 0) return;
    const signature = `${count}|${status.lastDataAt}`;
    if (sessionStorage.getItem(SNOOZE_KEY) === signature) return;
    setOpen(true);
  }, [status, count]);

  const close = () => {
    if (status) sessionStorage.setItem(SNOOZE_KEY, `${count}|${status.lastDataAt}`);
    setOpen(false);
  };

  const next = status?.nextUpdateAt ? new Date(status.nextUpdateAt).getTime() : null;
  const remaining = next ? next - now : null;
  let label: string | null = null;
  let short: string | null = null; // phones: just the time or the countdown
  let tone = 'bg-surface-sunken text-content-secondary';
  if (status?.running) {
    label = 'Atualizando…';
    short = '…';
    tone = 'bg-info/10 text-info';
  } else if (status?.late?.length && (!remaining || remaining > 60 * 60_000)) {
    // A bank's daily refresh is late: say which one (Recta keeps checking every 30 min).
    label = status.late.length > 2 ? `Aguardando ${status.late.length} bancos` : `Aguardando ${status.late.join(', ')}`;
    short = status.late.length > 1 ? `${status.late.length} bancos` : status.late[0];
    tone = 'bg-warning/10 text-warning';
  } else if (status?.overdue && (!remaining || remaining <= 0)) {
    label = 'Bancos: aguardando atualização';
    short = 'aguard.';
  } else if (remaining !== null && remaining > 0 && remaining <= 60 * 60_000) {
    label = `Bancos em ${formatRemaining(remaining)}`;
    short = formatRemaining(remaining);
    tone = 'bg-brand-soft text-brand-on-soft';
  } else if (next) {
    const d = new Date(next);
    const today = new Date().toDateString() === d.toDateString();
    label = `Bancos ${today ? 'às' : 'amanhã às'} ${format(d, 'HH:mm')}`;
    short = format(d, 'HH:mm');
  }

  return (
    <>
      {label && (
        <div
          className={cn('inline-flex min-w-0 items-center gap-1 sm:gap-1.5 rounded-full px-2 sm:px-2.5 py-1 text-xs font-medium tabular-nums', tone)}
          title={
            status?.late?.length
              ? `Atualização diária atrasada na Pluggy: ${status.late.join(', ')}. O Recta verifica de novo a cada 30 min.`
              : 'Próxima atualização dos dados dos bancos (Pluggy). O Recta busca os dados logo depois.'
          }
        >
          <RefreshCw className={cn('h-3.5 w-3.5 shrink-0', status?.running && 'animate-spin')} aria-hidden="true" />
          <span className="hidden whitespace-nowrap sm:inline">{label}</span>
          <span className="truncate sm:hidden">{short}</span>
        </div>
      )}
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="relative flex h-9 w-9 sm:h-10 sm:w-10 shrink-0 items-center justify-center rounded-lg text-content-secondary hover:bg-surface-sunken hover:text-content"
        aria-label={count ? `${count} novas transações` : 'Novas transações'}
        title="Novas transações"
      >
        <Inbox className="h-5 w-5" aria-hidden="true" />
        {count > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-brand px-1 text-[11px] font-semibold text-white">
            {count > 99 ? '99+' : count}
          </span>
        )}
      </button>
      <NewTransactionsSheet open={open} onClose={close} />
      <PendingNotice blocked={open} onVisibleChange={setPendingNotice} />
      {/* One window at a time: new transactions, then the deadline notice, then Apple Pay. */}
      <ApplePayNotice blocked={!status || open || pendingNotice} />
    </>
  );
}
