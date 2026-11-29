/**
 * Edit a transaction that came from the bank (Open Finance). Amount, date and account belong to
 * the bank and are shown read-only; the owner sets what is theirs: name, category, Família, how it
 * counts (expense / transfer between own accounts / not counted) and notes.
 */
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale/pt-BR';
import { Landmark, Users, Wand2 } from 'lucide-react';
import { Button, Field, Modal, MoneyText, Select, Textarea, cn } from '../ui';
import CategoryCombobox from '../CategoryCombobox';
import { useTransactions } from '../../context/TransactionsContext';
import { useDefaultHousehold } from '../../hooks/useDefaultHousehold';
import { useUpdateTransaction } from '../../hooks/api/useTransactions';
import { useToastContext } from '../../context/ToastContext';
import { TransactionType } from '../../lib/enums';
import { parseDateFromAPI } from '../../utils/format';
import type { Transaction } from '../../types';

const OUT_NATURES = [
  { value: 'EXPENSE', label: 'Despesa' },
  { value: 'INTERNAL_TRANSFER', label: 'Transferência entre minhas contas' },
  { value: 'IGNORED', label: 'Não contar (fora dos relatórios)' },
];
const IN_NATURES = [
  { value: 'INCOME', label: 'Receita' },
  { value: 'REFUND', label: 'Reembolso / estorno (abate a despesa)' },
  { value: 'INTERNAL_TRANSFER', label: 'Transferência entre minhas contas' },
  { value: 'IGNORED', label: 'Não contar (fora dos relatórios)' },
];

export function BankTransactionModal({ transaction, onClose, readOnly = false }: { transaction: Transaction; onClose: () => void; readOnly?: boolean }) {
  const { accounts } = useTransactions();
  const { householdId } = useDefaultHousehold();
  const update = useUpdateTransaction();
  const { success, error } = useToastContext();
  const navigate = useNavigate();

  const account = accounts.find((a) => a.id === transaction.accountId);
  const isCard = String(account?.type) === 'CREDIT';
  const signed = String(transaction.type) === 'INCOME' ? Math.abs(Number(transaction.amount)) : -Math.abs(Number(transaction.amount));
  const isOut = signed < 0;
  const natures = isOut ? OUT_NATURES : IN_NATURES;
  const initialNature = transaction.nature && natures.some((n) => n.value === transaction.nature) ? transaction.nature : natures[0].value;

  const initialCategory = transaction.apiCategoryName ?? transaction.categoryName ?? '';
  const [category, setCategory] = useState<string>(initialCategory);
  const [family, setFamily] = useState(!!transaction.isFamily);
  const [nature, setNature] = useState<string>(initialNature);
  const [notes, setNotes] = useState(transaction.notes ?? '');

  const date = useMemo(() => {
    const d = transaction.date instanceof Date ? transaction.date : parseDateFromAPI(String(transaction.date).slice(0, 10));
    return format(d, "dd 'de' MMMM 'de' yyyy", { locale: ptBR });
  }, [transaction.date]);

  const counts = nature === 'EXPENSE' || nature === 'INCOME' || nature === 'REFUND';
  const changed = {
    ...(category && category !== initialCategory ? { categoryName: category } : {}),
    ...(family !== !!transaction.isFamily ? { isFamily: family } : {}),
    ...(nature !== initialNature ? { nature } : {}),
    ...(notes !== (transaction.notes ?? '') ? { notes: notes || null } : {}),
  };

  const save = async () => {
    if (!Object.keys(changed).length) return onClose();
    try {
      await update.mutateAsync({ id: transaction.id!, ...changed } as never);
      success('Transação atualizada');
      onClose();
    } catch (e) {
      error(e instanceof Error ? e.message : 'Não foi possível salvar');
    }
  };

  const createRule = () => {
    const params = new URLSearchParams({ new: '1', pattern: transaction.suggestedPattern ?? '', direction: isOut ? 'OUT' : 'IN' });
    onClose();
    navigate(`/app/rules?${params}`);
  };

  const status = transaction.status === 'PENDING' ? (isCard ? 'na fatura aberta' : 'processando no banco') : null;
  const parcel = transaction.totalInstallments && transaction.totalInstallments > 1 ? `parcela ${transaction.installmentNumber}/${transaction.totalInstallments}` : null;

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={transaction.displayName || transaction.description}
      description={[account?.name, date, parcel, status].filter(Boolean).join(' · ')}
      icon={Landmark}
      footer={
        <div className="flex w-full flex-col gap-2 sm:flex-row sm:items-center">
          {!readOnly && (
            <Button variant="ghost" size="sm" icon={Wand2} onClick={createRule}>
              Criar regra
            </Button>
          )}
          <div className="flex gap-2 sm:ms-auto">
            <Button variant="secondary" onClick={onClose} className="flex-1 sm:flex-none">
              {readOnly ? 'Fechar' : 'Cancelar'}
            </Button>
            {!readOnly && (
              <Button onClick={save} isLoading={update.isPending} className="flex-1 sm:flex-none">
                Salvar
              </Button>
            )}
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-col-reverse gap-1.5 rounded-xl bg-surface-sunken px-4 py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
          <div className="min-w-0 text-[12px] leading-relaxed text-content-tertiary">
            <p className="break-words sm:truncate" title={transaction.description}>
              No banco: {transaction.description}
            </p>
            {transaction.providerCategory && <p>Categoria do banco: {transaction.providerCategory}</p>}
            <p>Valor, data, conta e descrição vêm do Open Finance e não mudam aqui.</p>
          </div>
          <MoneyText value={signed} size="xl" sign="always" tone="semantic" className="shrink-0" />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Categoria">
            <CategoryCombobox
              value={category}
              onValueChange={setCategory}
              type={isOut ? TransactionType.EXPENSE : TransactionType.INCOME}
              householdId={householdId ?? undefined}
              disabled={readOnly || !counts}
            />
          </Field>
          <Field label="Como conta">
            <Select value={nature} onChange={(v) => setNature(v)} options={natures} disabled={readOnly} />
          </Field>
        </div>

        {isOut && counts && (
          <button
            type="button"
            disabled={readOnly}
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

        <Field label="Observações">
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} disabled={readOnly} placeholder="Ex.: dividido com alguém, nota fiscal…" />
        </Field>
      </div>
    </Modal>
  );
}
