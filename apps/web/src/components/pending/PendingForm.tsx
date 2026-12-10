/**
 * Registers (or edits) something that already happened and the bank has not shown yet. Saving
 * first asks the server whether it already arrived and whether it stands for something expected.
 */
import { useMemo, useRef, useState } from 'react';
import { format } from 'date-fns';
import { AlertTriangle, Hourglass, Users } from 'lucide-react';
import { AmountInput, Button, Field, Input, Modal, MoneyText, SegmentedControl, Select, Textarea, cn } from '../ui';
import CategoryCombobox from '../CategoryCombobox';
import { useTransactions } from '../../context/TransactionsContext';
import { useToastContext } from '../../context/ToastContext';
import { useCurrencyMask } from '../../hooks/useCurrencyMask';
import { useDefaultHousehold } from '../../hooks/useDefaultHousehold';
import { usePosition } from '../../hooks/api/usePosition';
import {
  checkPending,
  usePendingAction,
  type PendingCheck,
  type PendingEntry,
  type PendingInput,
  type PendingKind,
  type PendingReplaces,
} from '../../hooks/api/usePending';
import { AccountType, TransactionType } from '../../lib/enums';
import { formatCurrency, parseDateFromAPI } from '../../utils/format';
import { newRequestKey } from '../../utils/pending';

const dayMonth = (ymd: string) => format(parseDateFromAPI(ymd), 'dd/MM');
const NONE = '';
const LAST_ACCOUNT_KEY = 'recta-pending-account';

export interface PendingDraft {
  kind?: PendingKind;
  accountId?: string | null;
  toAccountId?: string | null;
}

interface Props {
  draft?: PendingDraft;
  entry?: PendingEntry;
  onClose: () => void;
  /** Shown when the owner also has manual accounts. */
  onManual?: () => void;
}

/** One question of the second step, answered with one option. */
function Question({ title, options, value, onChange }: {
  title: string;
  options: Array<{ value: string; label: string; amount?: number }>;
  /** undefined = not answered yet */
  value: string | undefined;
  onChange: (v: string) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-2 text-[15px] font-semibold text-content">{title}</legend>
      <div className="space-y-2">
        {options.map((o) => (
          <label
            key={o.value || 'none'}
            className={cn(
              'flex cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-3 text-[15px]',
              value === o.value ? 'border-brand bg-brand-soft' : 'border-line hover:bg-surface-sunken',
            )}
          >
            <input type="radio" checked={value === o.value} onChange={() => onChange(o.value)} className="h-4 w-4 shrink-0 accent-[#6D4CFF]" />
            <span className="min-w-0 flex-1 break-words text-content">{o.label}</span>
            {o.amount !== undefined && <MoneyText value={Math.abs(o.amount)} className="shrink-0" />}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function PendingForm({ draft, entry, onClose, onManual }: Props) {
  const { accounts: all } = useTransactions();
  const { success, error } = useToastContext();
  const { householdId } = useDefaultHousehold();
  const { data: position } = usePosition(format(new Date(), 'yyyy-MM'));
  const action = usePendingAction();
  const money = useCurrencyMask(entry?.amount ?? '');

  const accounts = useMemo(() => all.filter((a) => a.source === 'PLUGGY' && a.id), [all]);
  const banks = accounts.filter((a) => a.type !== AccountType.CREDIT);
  const cards = accounts.filter((a) => a.type === AccountType.CREDIT);

  const today = format(new Date(), 'yyyy-MM-dd');
  const [kind, setKind] = useState<PendingKind>(entry?.kind ?? draft?.kind ?? 'EXPENSE');
  const [accountId, setAccountId] = useState(() => {
    const wanted = entry?.legs[0].accountId ?? draft?.accountId ?? localStorage.getItem(LAST_ACCOUNT_KEY);
    return accounts.some((a) => a.id === wanted) ? wanted! : (banks[0]?.id ?? accounts[0]?.id ?? NONE);
  });
  const [toAccountId, setToAccountId] = useState(entry?.legs[1]?.accountId ?? draft?.toAccountId ?? NONE);
  const [date, setDate] = useState(entry?.date ?? today);
  const [description, setDescription] = useState(entry?.description ?? '');
  const [category, setCategory] = useState(entry?.categoryName ?? NONE);
  const [installments, setInstallments] = useState(String(entry?.installments ?? 1));
  const [family, setFamily] = useState(entry?.isFamily ?? false);
  const [notes, setNotes] = useState(entry?.notes ?? '');
  const [bill, setBill] = useState(entry?.billMonth ?? NONE);

  // Second step: what the server found.
  const [check, setCheck] = useState<PendingCheck | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [replaces, setReplaces] = useState(NONE);
  const [busy, setBusy] = useState(false);
  const request = useRef({ payload: '', key: '' });

  const movesMoney = kind === 'TRANSFER' || kind === 'BILL_PAYMENT';
  const fromOptions = movesMoney ? banks : accounts;
  const from = fromOptions.find((a) => a.id === accountId) ?? fromOptions[0];
  const toOptions = kind === 'BILL_PAYMENT' ? cards.filter((c) => !c.sharedLimitAccountId) : banks.filter((a) => a.id !== from?.id);
  // A card that shares another card's limit is paid on the main one.
  const mainCard = cards.find((c) => c.id === toAccountId)?.sharedLimitAccountId ?? toAccountId;
  const to = movesMoney ? (toOptions.find((a) => a.id === mainCard) ?? toOptions[0]) : undefined;
  const isCard = !movesMoney && from?.type === AccountType.CREDIT;
  const isRefund = isCard && kind === 'INCOME';
  const parcels = isCard && kind === 'EXPENSE' ? Math.min(72, Math.max(1, Number.parseInt(installments, 10) || 1)) : 1;
  const amount = money.numericValue;

  const bills = (position?.expectedBills ?? []).filter((b) => kind === 'BILL_PAYMENT' && b.accountId === to?.id && b.month);
  const billOptions = bills.map((b) => ({
    value: b.month,
    label: `${b.isClosed ? 'Fechada' : 'Aberta'} · vence ${dayMonth(b.dueDate)} · ${formatCurrency(b.expectedTotal)}`,
  }));
  if (entry?.billMonth && entry.legs[1]?.accountId === to?.id && !billOptions.some((o) => o.value === entry.billMonth)) {
    billOptions.unshift({ value: entry.billMonth, label: `Fatura de ${entry.billMonth.split('-').reverse().join('/')}` });
  }
  const billMonth = kind === 'BILL_PAYMENT' ? (billOptions.find((o) => o.value === bill)?.value ?? billOptions[0]?.value ?? null) : null;

  // Only warns: the bank may know something Recta does not.
  const limitOwner = isCard ? (cards.find((c) => c.id === from?.sharedLimitAccountId) ?? from) : undefined;
  const available = isCard ? limitOwner?.expectedAvailableLimit : from?.expectedBalance;
  const short = !entry && kind !== 'INCOME' && amount > 0 && available != null && amount > available + 0.004;
  const noPurchases = isCard && (position?.expectedBills ?? []).some((b) => b.accountId === (limitOwner?.id ?? from?.id) && b.noBillData);

  const inputWith = (r: PendingReplaces | null): PendingInput => ({
    kind,
    accountId: from?.id ?? NONE,
    ...(to ? { toAccountId: to.id } : {}),
    amount,
    date,
    installments: parcels,
    description: description.trim() || null,
    notes: notes.trim() || null,
    categoryName: movesMoney ? null : category || null,
    isFamily: !movesMoney && family,
    billMonth,
    replaces: r,
  });

  // What the entry already replaces stays an option while it is edited.
  const replaceOptions: PendingReplaces[] = check
    ? [...(entry?.replaces ? [entry.replaces] : []), ...check.replaces.map(({ ref, date: d, label }) => ({ ref, date: d, label }))]
    : [];
  const replaceKey = (r: PendingReplaces) => `${r.ref}|${r.date}`;

  const save = async (found: PendingCheck, chosen: PendingReplaces | null, picked: Record<string, string>) => {
    const input = inputWith(chosen);
    if (entry) {
      await action.mutateAsync({ type: 'update', id: entry.id, input });
      success('Pendente atualizado');
    } else {
      const links = Object.entries(picked)
        .filter(([, transactionId]) => transactionId)
        .map(([id, transactionId]) => ({ accountId: id, transactionId }));
      // In an account where one was picked, the others stay free for other entries.
      const notThese = found.arrived.filter((a) => !picked[a.accountId]).map((a) => a.transaction.id);
      const payload = JSON.stringify([input, links, notThese]);
      // Sending the same thing again (double tap, lost answer) never creates a second entry.
      if (request.current.payload !== payload) request.current = { payload, key: newRequestKey() };
      await action.mutateAsync({ type: 'create', input, requestKey: request.current.key, links, notThese });
      if (from?.id) localStorage.setItem(LAST_ACCOUNT_KEY, from.id);
      success(links.length ? 'Registrado e ligado à transação do banco' : 'Registrado como pendente');
    }
    onClose();
  };

  const submit = async () => {
    if (busy) return;
    if (!from || (movesMoney && !to)) return error('Escolha as contas.');
    if (!(amount > 0)) return error('Informe um valor maior que zero.');
    if (!date || date > today) return error('Use a data de hoje ou anterior.');
    setBusy(true);
    try {
      if (check) {
        await save(check, replaceOptions.find((r) => replaceKey(r) === replaces) ?? null, answers);
        return;
      }
      const found = await checkPending(inputWith(null));
      if (entry) found.arrived = []; // matching already looks at entries that exist
      if (!found.arrived.length && !found.replaces.length && !entry?.replaces) {
        await save(found, null, {});
        return;
      }
      setAnswers({}); // no default: a hurried "Salvar" must not count the same purchase twice
      setReplaces(entry?.replaces ? replaceKey(entry.replaces) : found.replaces[0] ? replaceKey(found.replaces[0]) : NONE);
      setCheck(found);
    } catch (e) {
      // Something arrived between the two steps: ask again.
      if ((e as { code?: string }).code === 'ALREADY_ARRIVED') setCheck(null);
      error(e instanceof Error ? e.message : 'Não foi possível salvar');
    } finally {
      setBusy(false);
    }
  };

  const arrivedAccounts = check ? [...new Set(check.arrived.map((a) => a.accountId))] : [];
  const accountOptions = (list: typeof accounts) => list.map((a) => ({ value: a.id!, label: a.name, color: a.color }));

  return (
    <Modal
      isOpen
      onClose={onClose}
      dismissible={!busy}
      icon={Hourglass}
      title={check ? 'Só para confirmar' : entry ? 'Editar pendente' : 'Registrar'}
      description={check ? undefined : 'Fica pendente até o banco enviar. Não muda o saldo do banco.'}
      footer={
        <div className="flex w-full gap-2 sm:justify-end">
          <Button variant="secondary" className="flex-1 sm:flex-none" disabled={busy} onClick={check ? () => setCheck(null) : onClose}>
            {check ? 'Voltar' : 'Cancelar'}
          </Button>
          <Button className="flex-1 sm:flex-none" isLoading={busy} disabled={arrivedAccounts.some((id) => answers[id] === undefined)} onClick={submit}>
            Salvar
          </Button>
        </div>
      }
    >
      {check ? (
        <div className="space-y-6">
          {arrivedAccounts.map((id) => (
            <Question
              key={id}
              title={`Já chegou do banco (${accounts.find((a) => a.id === id)?.name ?? 'conta'}). É esta?`}
              value={answers[id]}
              onChange={(v) => setAnswers((cur) => ({ ...cur, [id]: v }))}
              options={[
                ...check.arrived
                  .filter((a) => a.accountId === id)
                  .map(({ transaction: t }) => ({ value: t.id, label: `${t.description} · ${dayMonth(t.date)}`, amount: t.amount })),
                { value: NONE, label: 'Não, é outra' },
              ]}
            />
          ))}
          {replaceOptions.length > 0 && (
            <Question
              title="Isto já estava previsto?"
              value={replaces}
              onChange={setReplaces}
              options={[
                ...replaceOptions.map((r) => ({ value: replaceKey(r), label: `Sim, substitui: ${r.label}, ${dayMonth(r.date)}` })),
                { value: NONE, label: 'Não, é outra coisa' },
              ]}
            />
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <SegmentedControl<PendingKind>
            label="Tipo"
            size="sm"
            fullWidth
            disabled={!!entry}
            value={kind}
            onChange={(v) => {
              setKind(v);
              setCategory(NONE);
            }}
            options={[
              { value: 'EXPENSE', label: 'Despesa' },
              { value: 'INCOME', label: 'Receita' },
              { value: 'TRANSFER', label: 'Transferir' },
              { value: 'BILL_PAYMENT', label: 'Fatura' },
            ]}
            className="[&>button]:px-1"
          />
          <AmountInput
            currencySymbol=""
            aria-label="Valor"
            inputMode="numeric"
            placeholder="R$ 0,00"
            value={money.value}
            onChange={money.onChange}
            className="!text-4xl"
          />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label={movesMoney ? 'Saiu de' : kind === 'INCOME' ? 'Entrou em' : 'Conta ou cartão'}>
              <Select
                value={from?.id}
                onChange={(v) => {
                  setAccountId(v);
                  // Categories of a refund and of an income are different lists.
                  if (kind === 'INCOME') setCategory(NONE);
                }}
                options={accountOptions(fromOptions)}
              />
            </Field>
            {movesMoney && (
              <Field label={kind === 'BILL_PAYMENT' ? 'Cartão pago' : 'Foi para'}>
                <Select value={to?.id} onChange={setToAccountId} options={accountOptions(toOptions)} placeholder="Nenhuma conta disponível" />
              </Field>
            )}
            <Field label="Quando foi">
              <Input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} />
            </Field>
            {kind === 'BILL_PAYMENT' && billOptions.length > 0 && (
              <Field label="Qual fatura">
                <Select value={billMonth} onChange={setBill} options={billOptions} />
              </Field>
            )}
            {!movesMoney && (
              <Field label="Categoria">
                <CategoryCombobox
                  value={category}
                  onValueChange={setCategory}
                  type={kind === 'EXPENSE' || isRefund ? TransactionType.EXPENSE : TransactionType.INCOME}
                  householdId={householdId ?? undefined}
                />
              </Field>
            )}
            {isCard && kind === 'EXPENSE' && (
              <Field label="Parcelas" hint={parcels > 1 && amount > 0 ? `${parcels}x de cerca de ${formatCurrency(amount / parcels)}` : 'O valor acima é o total da compra.'}>
                <Input type="number" inputMode="numeric" min={1} max={72} value={installments} onChange={(e) => setInstallments(e.target.value)} />
              </Field>
            )}
          </div>
          <Field label="Descrição" hint="Ajuda a reconhecer a transação quando o banco enviar.">
            <Input value={description} maxLength={255} onChange={(e) => setDescription(e.target.value)} placeholder="Ex.: mercado" />
          </Field>
          {!movesMoney && kind === 'EXPENSE' && (
            <button
              type="button"
              onClick={() => setFamily((f) => !f)}
              aria-pressed={family}
              className={cn(
                'inline-flex h-10 items-center gap-2 rounded-lg border px-3 text-sm font-medium transition-colors',
                family ? 'border-brand bg-brand-soft text-brand-on-soft' : 'border-line text-content-secondary hover:bg-surface-sunken',
              )}
            >
              <Users className="h-4 w-4" aria-hidden="true" />
              {family ? 'Gasto da família' : 'Marcar como família'}
            </button>
          )}
          <Field label="Anotação">
            <Textarea value={notes} maxLength={1000} rows={2} onChange={(e) => setNotes(e.target.value)} placeholder="Opcional" />
          </Field>
          {isRefund && <p className="text-[13px] text-content-secondary">No cartão, receita é um estorno: diminui a fatura e devolve o limite.</p>}
          {noPurchases && (
            <p className="text-[13px] text-content-secondary">
              O banco não envia as compras deste cartão. Quando a dívida dele já incluir esta compra, use "Remover" no pendente.
            </p>
          )}
          {short && (
            <p role="status" className="flex items-start gap-2 rounded-lg bg-warning/10 px-3 py-2 text-[13px] text-content">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
              <span>
                Passa do {isCard ? 'limite' : 'saldo'} com pendentes (<MoneyText value={available} size="sm" className="!text-[13px]" />). Dá para salvar mesmo assim.
              </span>
            </p>
          )}
          {onManual && !entry && (
            <button type="button" onClick={onManual} className="py-1 text-[13px] font-medium text-brand hover:underline">
              Foi em uma conta manual (ex.: dinheiro)
            </button>
          )}
        </div>
      )}
    </Modal>
  );
}
