import { Transaction } from '../../types';
import { TransactionActionsMenu } from '../TransactionActionsMenu';
import { TransactionType, getCategoryColor, getCategoryDisplayName, getCategoryNameFromDisplay, type CustomCategoryInfo } from '../../lib/enums';
import { Clock, CreditCard, type LucideIcon, Landmark, Users, Wand2 } from 'lucide-react';
import { Badge, IconBadge, MoneyText } from '../ui';
import type React from 'react';

interface TransactionItemProps {
  transaction: Transaction;
  accounts: Array<{ id?: string; name: string; type?: string }>;
  baseCurrency: string;
  customCategories?: Array<{ id: string; name: string; icon?: string | null }>;
  onEdit: (transaction: Transaction) => void;
  onDelete: (id: string) => void;
  onMarkAsPaid: (id: string, paid: boolean) => Promise<void>;
  onView: (transaction: Transaction) => void;
  formatTransactionDescription: (transaction: Transaction) => string;
  getCategoryIcon: (categoryName: string | undefined, customCategories?: Array<{ id: string; name: string; icon?: string | null }>) => React.ComponentType<any>;
  readOnly?: boolean;
  t: Record<string, string>;
  /** Account statement: transfers show + (in) or − (out) for this account. */
  statementAccountId?: string;
}

/** +1 money into the statement's account, −1 out, 0 when it is not a transfer. */
export function statementTransferSign(transaction: Transaction, accountId: string): number {
  if (transaction.type !== TransactionType.TRANSFER) return 0;
  if (transaction.toAccountId === accountId) return 1;
  if (transaction.fromAccountId === accountId) return -1;
  return (transaction.signedAmount ?? -1) >= 0 ? 1 : -1;
}

export const TransactionItem = ({
  transaction,
  accounts,
  baseCurrency,
  customCategories,
  onEdit,
  onDelete,
  onMarkAsPaid,
  onView,
  formatTransactionDescription,
  getCategoryIcon,
  readOnly = false,
  t,
  statementAccountId,
}: TransactionItemProps) => {
  const categoryName = transaction.categoryName || getCategoryNameFromDisplay(transaction.category || '', t as unknown as Record<string, string>, customCategories);
  const IconComponent = getCategoryIcon(categoryName, customCategories);
  const isInvoicePayment = transaction.isBillPayment === true;
  const categoryDisplay = categoryName 
    ? getCategoryDisplayName(categoryName, t as unknown as Record<string, string>, customCategories)
    : "Sem categoria";

  // Verificar se a transação está atrasada (data <= hoje e pendente)
  const isOverdue = (() => {
    if (transaction.paid !== false) return false; // Só verifica se estiver pendente
    const transactionDate = transaction.date instanceof Date ? transaction.date : new Date(transaction.date);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const transDate = new Date(transactionDate);
    transDate.setHours(0, 0, 0, 0);
    return transDate.getTime() <= today.getTime();
  })();

  const account = accounts.find((acc) => acc.id === transaction.accountId);
  // Card purchases stay "pending" at the bank until the bill closes: only account movements are "processando".
  const processing = transaction.status === 'PENDING' && String(account?.type) !== 'CREDIT';
  const color = getCategoryColor(categoryName || '', customCategories as CustomCategoryInfo[] | undefined);
  const transferSign = statementAccountId ? statementTransferSign(transaction, statementAccountId) : 0;
  const isNeutral = (transaction.type === TransactionType.TRANSFER || transaction.type === TransactionType.ALLOCATION) && !transferSign;
  const signedAmount = transaction.type === TransactionType.INCOME
    ? Math.abs(transaction.amount || 0)
    : -Math.abs(transaction.amount || 0);

  return (
    <li className="flex items-center gap-3 px-4 py-3 min-h-[64px]">
      <IconBadge icon={IconComponent as LucideIcon} color={color} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 min-w-0">
          <p
            className="truncate text-[15px] font-medium text-content"
            title={transaction.displayName && transaction.displayName !== transaction.description ? transaction.description : undefined}
          >
            {transaction.type !== TransactionType.TRANSFER && transaction.displayName
              ? transaction.displayName
              : formatTransactionDescription(transaction)}
          </p>
          {isOverdue ? (
            <Badge tone="negative">{t.overdue || 'Atrasado'}</Badge>
          ) : transaction.paid === false ? (
            <Badge tone="warning">{t.pending}</Badge>
          ) : transaction.nature === 'IGNORED' ? (
            <span className="hidden shrink-0 sm:inline-flex" title="Fora dos relatórios. Para voltar a contar: Classificar › Como conta.">
              <Badge tone="neutral">Não conta</Badge>
            </span>
          ) : processing ? (
            <span className="hidden shrink-0 sm:inline-flex">
              <Badge tone="info">Processando</Badge>
            </span>
          ) : null}
        </div>
        <p className="mt-0.5 flex items-center gap-1.5 truncate text-[13px] text-content-secondary">
          {isInvoicePayment && (
            <span className="inline-flex items-center gap-1 text-brand font-medium" title="Pagamento de fatura de cartão de crédito">
              <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
              Fatura ·
            </span>
          )}
          {transaction.source === 'PLUGGY' && (
            <span
              title={`Importada do banco${transaction.providerCategory ? ` · categoria do banco: ${transaction.providerCategory}` : ''}${
                transaction.categorySource === 'USER' ? ' · categoria escolhida por você' : transaction.categorySource === 'RULE' ? ' · categoria por regra' : transaction.categorySource === 'PURCHASE' ? ' · categoria da compra estornada' : ''
              }`}
            >
              <Landmark className="h-3.5 w-3.5 text-content-tertiary" aria-label="Importada do banco" />
            </span>
          )}
          <span className="truncate">
            {processing && <span className="font-medium text-info sm:hidden">Processando · </span>}
            {[statementAccountId ? null : account?.name, categoryDisplay].filter(Boolean).join(' · ')}
          </span>
          {transaction.isFamily && (
            <span title="Gasto da família" className="inline-flex shrink-0 items-center gap-0.5 font-medium text-brand">
              <Users className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Família</span>
            </span>
          )}
          {transaction.categorySource === 'RULE' && (
            <span title="Categoria definida por uma regra (Regras)">
              <Wand2 className="h-3.5 w-3.5 shrink-0 text-brand" aria-label="Categoria por regra" />
            </span>
          )}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {transaction.paid === false && (
          <Clock className={`h-3.5 w-3.5 ${isOverdue ? 'text-negative' : 'text-warning'}`} aria-hidden="true" />
        )}
        {transferSign ? (
          <MoneyText value={transferSign * Math.abs(transaction.amount || 0)} currency={baseCurrency} sign="always" className="text-content-secondary" />
        ) : isNeutral ? (
          <MoneyText value={Math.abs(transaction.amount || 0)} currency={baseCurrency} sign="none" className="text-content-secondary" />
        ) : (
          <MoneyText value={signedAmount} currency={baseCurrency} sign="always" tone="semantic" />
        )}
        <TransactionActionsMenu
          transaction={transaction}
          onEdit={onEdit}
          onDelete={onDelete}
          onMarkAsPaid={onMarkAsPaid}
          onView={onView}
          readOnly={readOnly}
        />
      </div>
    </li>
  );
};
