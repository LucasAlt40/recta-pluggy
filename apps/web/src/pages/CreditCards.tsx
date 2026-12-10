import { fromApiTransaction, isTransaction, type ApiTransaction } from '../utils/apiTransaction';
import { MoneyText, PaymentCard, SegmentedControl, Switch, buttonClasses } from '../components/ui';
import { useMemo, useState, useEffect, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import { useTransactions } from "../context/TransactionsContext";
import { useI18n } from "../context/I18nContext";
import { useCurrency } from "../context/CurrencyContext";
import { PageHeader } from "../components/PageHeader";
import { formatCurrency, formatDateHeader } from "../utils/format";
import {
  CreditCard,
  Calendar,
  Clock,
  CheckCircle2,
  AlertCircle,
  Plus,
  HelpCircle,
  Lock,
  Users,
} from "lucide-react";
import { AccountActionsMenu } from "../components/AccountActionsMenu";
import { format, addMonths } from "date-fns";
import { ptBR as ptBRLocale } from "date-fns/locale/pt-BR";
import { enUS as enUSLocale } from "date-fns/locale/en-US";
import { es as esLocale } from "date-fns/locale/es";
import { fr as frLocale } from "date-fns/locale/fr";
import { ru as ruLocale } from "date-fns/locale/ru";
import { ja as jaLocale } from "date-fns/locale/ja";
import { zhCN as zhCNLocale } from "date-fns/locale/zh-CN";
import { arSA as arSALocale } from "date-fns/locale/ar-SA";
import { Transaction, Account } from "../types";
import { EmptyState } from "../components/EmptyState";
import { AccountsSkeleton } from "../components/PageSkeletons";
import { useToastContext } from "../context/ToastContext";
import TransactionModal from "../components/TransactionModal";
import { PendingSection } from "../components/pending/PendingSection";
import { usePendingUi } from "../components/pending/PendingProvider";
import { hasPending } from "../utils/pending";
import { CreditCardModal } from "../components/CreditCardModal";
import { InvoiceBreakdown } from "../components/credit-cards/InvoiceBreakdown";
import { PageButton } from "../components/PageButton";
import ConfirmModal from "../components/ConfirmModal";
import InstallmentDeleteModal from "../components/InstallmentDeleteModal";
import { AccountType, TransactionType } from "../lib/enums";
import { CreditCardsSummary } from "../components/CreditCardsSummary";
import { TransactionActionsMenu } from "../components/TransactionActionsMenu";
import SelectCombobox from "../components/SelectCombobox";
import { MonthNavigator, TransactionSearchBar } from "../components/shared";
import {
  useCreditCardInvoice,
  useCreditCardInvoiceTotals,
  useCurrentCardBills,
  useSetFamilyTag,
  useSetFamilyCard,
  usePayCreditCardInvoice, 
  useUndoCreditCardPayment 
} from "../hooks/api/useTransactions";
import { useDefaultHousehold } from "../hooks/useDefaultHousehold";
import { getCreditCardUsage } from "../utils/accountBalance";

/**
 * Best day to buy: the closing day itself (a purchase on it already goes to the next bill).
 * Cards without a known closing day fall back to "due day − offset" (the owner's setting).
 */
function bestDayToBuy(card: { closingDay?: number | null; dueDay?: number | null; bestDayOffset?: number | null }): number {
  if (card.closingDay) return card.closingDay;
  const result = (card.dueDay ?? 1) - (card.bestDayOffset ?? 10);
  return result <= 0 ? 30 + result : result;
}

/** Bill status pill on the big card: closed bills get a solid, high-contrast label. */
function BillStatusBadge({ status, label }: { status: 'OPEN' | 'CLOSED' | 'PARTIAL' | 'PAID' | 'OVERDUE'; label: string }) {
  const Icon = status === 'OPEN' ? Clock : status === 'PAID' ? CheckCircle2 : status === 'OVERDUE' ? AlertCircle : Lock;
  const tone =
    status === 'OPEN'
      ? 'bg-black/25 text-white'
      : status === 'PAID'
      ? 'bg-positive text-white'
      : status === 'OVERDUE'
      ? 'bg-negative text-white'
      : 'bg-white text-[#16161d]';
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide shadow-sm ${tone}`}>
      <Icon className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden="true" />
      {label}
    </span>
  );
}

const CreditCards = () => {
  const {
    accounts,
    transactions,
    loading,
    deleteTransaction,
    deleteAccount,
    updateTransaction,
    customCategories,
  } = useTransactions();
  const { t, locale } = useI18n();
  const { baseCurrency } = useCurrency();
  const { success, error: showError } = useToastContext();
  const { householdId } = useDefaultHousehold();
  
  const payInvoiceMutation = usePayCreditCardInvoice();
  const undoPaymentMutation = useUndoCreditCardPayment();

  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(
    null
  );
  const [selectedMonth, setSelectedMonth] = useState(new Date());
  
  // Format month for API: "YYYY-MM"
  const selectedMonthKey = format(selectedMonth, "yyyy-MM");
  
  // Whole invoice from the backend (every page)
  const { data: invoiceData, isLoading: invoiceLoading } = useCreditCardInvoice({
    accountId: selectedAccountId,
    month: selectedMonthKey,
    householdId,
  });
  const [invoiceSearch, setInvoiceSearch] = useState("");
  // Which purchases the bill list shows: all, one-off (à vista) or installments.
  const [invoiceKind, setInvoiceKind] = useState<'all' | 'single' | 'installments'>('all');
  // Who made the purchase: everyone, only the owner, or the family (owner-set tag).
  const [invoiceWho, setInvoiceWho] = useState<'all' | 'mine' | 'family'>('all');
  const setFamilyTag = useSetFamilyTag();
  const setFamilyCard = useSetFamilyCard();
  const [isPayModalOpen, setIsPayModalOpen] = useState(false);
  const [isUndoModalOpen, setIsUndoModalOpen] = useState(false);
  const [paymentSourceAccountId, setPaymentAccountSourceId] =
    useState<string>("");
  const [paymentAmount, setPaymentAmount] = useState<number>(0);
  const [isTransactionModalOpen, setIsTransactionModalOpen] = useState(false);
  const [isAccountModalOpen, setIsAccountModalOpen] = useState(false);
  const [editingTransaction, setEditingTransaction] =
    useState<Transaction | null>(null);
  const [viewingTransaction, setViewingTransaction] =
    useState<Transaction | null>(null);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [confirmDeleteModal, setConfirmDeleteModal] = useState<{
    isOpen: boolean;
    transactionId: string | null;
  }>({
    isOpen: false,
    transactionId: null,
  });
  const [confirmDeleteAccountModal, setConfirmDeleteAccountModal] = useState<{
    isOpen: boolean;
    accountId: string | null;
  }>({
    isOpen: false,
    accountId: null,
  });
  const [installmentDeleteModal, setInstallmentDeleteModal] = useState<{
    isOpen: boolean;
    transaction: Transaction | null;
  }>({
    isOpen: false,
    transaction: null,
  });

  const currentLocale = useMemo(() => {
    switch (locale) {
      case "pt-BR":
        return ptBRLocale;
      case "es-ES":
        return esLocale;
      case "fr-FR":
        return frLocale;
      case "ru-RU":
        return ruLocale;
      case "ja-JP":
        return jaLocale;
      case "zh-CN":
        return zhCNLocale;
      case "ar-SA":
        return arSALocale;
      default:
        return enUSLocale;
    }
  }, [locale]);

  // Cards with debt first (largest first); cards with nothing (e.g. sharing another card's limit) last.
  const creditCards = useMemo(() => {
    return accounts
      .filter((account) => account.type === AccountType.CREDIT)
      .sort((a, b) => Math.abs(Number(b.balance ?? 0)) - Math.abs(Number(a.balance ?? 0)));
  }, [accounts]);

  // Selecionar o primeiro cartão se nenhum estiver selecionado
  useEffect(() => {
    if (creditCards.length > 0 && !selectedAccountId) {
      setSelectedAccountId(creditCards[0].id || null);
    }
  }, [creditCards, selectedAccountId]);

  const selectedAccount = useMemo(() => {
    return creditCards.find((acc) => acc.id === selectedAccountId);
  }, [creditCards, selectedAccountId]);


  const convertTransaction = useCallback(
    (tx: ApiTransaction) => fromApiTransaction(tx, t, customCategories),
    [t, customCategories],
  );

  // Use invoice transactions from backend
  // Convert backend format to frontend format
  const invoiceTransactions = useMemo(() => {
    if (!invoiceData?.invoiceTransactions) return [];
    return invoiceData.invoiceTransactions
      .map((tx) => convertTransaction(tx as ApiTransaction))
      .filter(isTransaction)
  }, [invoiceData, convertTransaction]);

  // Search over the whole invoice: description, category, notes or amount (fdbk #175)
  const isInstallment = (item: Transaction) => (item.totalInstallments ?? 0) > 1;

  const visibleInvoiceTransactions = useMemo(() => {
    const query = invoiceSearch.trim().toLocaleLowerCase();
    const byKind = invoiceTransactions
      .filter((item: Transaction) =>
        invoiceKind === 'all' ? true : item.isBillPayment ? false : invoiceKind === 'installments' ? isInstallment(item) : !isInstallment(item)
      )
      .filter((item: Transaction) =>
        invoiceWho === 'all' ? true : item.isBillPayment ? false : invoiceWho === 'family' ? item.isFamily === true : item.isFamily !== true
      );
    if (!query) return byKind;
    return byKind.filter((item: Transaction) =>
      [item.description, item.category, formatCurrency(item.amount, baseCurrency), String(item.amount)]
        .some((field) => !!field && String(field).toLocaleLowerCase().includes(query))
    );
  }, [invoiceTransactions, invoiceSearch, invoiceKind, invoiceWho, baseCurrency]);

  // One group per day, newest first. The API sends the payments after all the purchases, so the
  // list is grouped here instead of following its order (a day would show up twice).
  const visibleInvoiceDays = useMemo(() => {
    const days = new Map<string, { key: string; date: Date; items: Transaction[] }>();
    for (const item of visibleInvoiceTransactions) {
      const key = format(item.date, 'yyyy-MM-dd');
      const day = days.get(key);
      if (day) day.items.push(item);
      else days.set(key, { key, date: item.date, items: [item] });
    }
    return [...days.values()].sort((a, b) => b.key.localeCompare(a.key));
  }, [visibleInvoiceTransactions]);

  // One-off vs installments in this bill, and what installments still commit in future bills.
  const invoiceSplit = useMemo(() => {
    let single = 0;
    let installments = 0;
    let future = 0;
    let installmentCount = 0;
    const mine = { purchases: 0, credits: 0, count: 0 };
    const family = { purchases: 0, credits: 0, count: 0 };
    let familyCount = 0;
    for (const item of invoiceTransactions) {
      if (item.isBillPayment) continue;
      const value = item.type === TransactionType.INCOME ? -Math.abs(item.amount) : Math.abs(item.amount);
      const person = item.isFamily ? family : mine;
      if (value < 0) person.credits -= value;
      else {
        person.purchases += value;
        person.count += 1;
      }
      if (item.isFamily) familyCount += 1; // what the Família filter lists, credits included
      if (isInstallment(item)) {
        installments += value;
        installmentCount += 1;
        future += Math.abs(item.amount) * Math.max(0, (item.totalInstallments ?? 0) - (item.installmentNumber ?? 0));
      } else {
        single += value;
      }
    }
    return { single, installments, future, installmentCount, mine, family, familyCount };
  }, [invoiceTransactions]);

  // Use invoice stats from backend
  const invoiceStats = useMemo(() => {
    if (!invoiceData) {
      return {
        expenses: 0,
        incomes: 0,
        total: 0,
        previousBalance: 0,
        isPaid: false,
        creditToPrevious: 0,
        paymentTransactions: [],
      };
    }
    
    // Convert payment transactions
    const paymentTransactions = (invoiceData.paymentTransactions || [])
      .map((tx) => convertTransaction(tx as ApiTransaction))
      .filter(isTransaction)
    
    return {
      expenses: invoiceData.currentExpenses || 0,
      incomes: invoiceData.currentPayments || 0,
      total: invoiceData.total || 0,
      previousBalance: invoiceData.previousBalance || 0,
      isPaid: invoiceData.isPaid || false,
      // What the bill asks for beyond its own purchases and the carried balance.
      creditToPrevious:
        invoiceData.owed == null ? 0 : invoiceData.owed - (invoiceData.previousBalance || 0) - (invoiceData.currentExpenses || 0),
      paymentTransactions,
    };
  }, [invoiceData, convertTransaction]);

  // A credit that paid the previous bill (e.g. a refund) goes back to the limit: it is no discount on
  // anyone's share of this bill. Taken from the owner's credits first, then the family's.
  const shownSplit = useMemo(() => {
    let rest = Math.max(0, invoiceStats.creditToPrevious);
    const take = (p: { purchases: number; credits: number; count: number }) => {
      const used = Math.min(p.credits, rest);
      rest -= used;
      return { ...p, credits: p.credits - used };
    };
    const mine = take(invoiceSplit.mine);
    const family = take(invoiceSplit.family);
    return { mine, family };
  }, [invoiceSplit, invoiceStats.creditToPrevious]);

  // Where the selected bill stands, so a closed bill is impossible to miss (owner, 2026-12-02).
  // Dates come as UTC midnights: read the day and month straight from the string.
  const billState = useMemo(() => {
    if (!invoiceData?.status || invoiceData.source === 'PROVIDER') return null;
    const ddmm = (iso?: string) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : null);
    const closing = ddmm(invoiceData.closingDate);
    const due = ddmm(invoiceData.dueDate);
    const closed = invoiceData.status !== 'OPEN';
    const labels = { OPEN: 'Aberta', CLOSED: 'Fechada', PARTIAL: 'Paga em parte', PAID: 'Paga', OVERDUE: 'Vencida' } as const;
    return {
      status: invoiceData.status,
      closed,
      label: labels[invoiceData.status],
      closing,
      due,
      // The card subtitle: when it closes, or that it closed and when it is due.
      subtitle: closed
        ? `Fatura fechada${due ? ` · vence ${due}` : ''}`
        : `Fatura aberta${closing ? ` · fecha ${closing}` : ''}`,
    };
  }, [invoiceData]);

  // Invoice of each card in the selected month (shown on the card picker tiles)
  const creditCardsInvoices = useCreditCardInvoiceTotals(
    creditCards.map((card) => card.id || "").filter(Boolean),
    selectedMonthKey,
    householdId
  );

  const cardDetails = useMemo(() => {
    if (!selectedAccountId) return null;
    const currentAccount = accounts.find(acc => acc.id === selectedAccountId);
    if (!currentAccount) return null;
    const { limit, used, available, usagePercent } = getCreditCardUsage(currentAccount);
    return { totalDebt: used, limit, available, usagePercent };
  }, [selectedAccountId, accounts]);

  const handleMonthChange = (month: Date) => setSelectedMonth(month);

  // Each card is filling its own bill now; open the selected card on that bill.
  const { data: currentBills } = useCurrentCardBills();
  const openedCardRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedAccountId || !currentBills?.[selectedAccountId]) return;
    if (openedCardRef.current === selectedAccountId) return;
    openedCardRef.current = selectedAccountId;
    const [y, m] = currentBills[selectedAccountId].month.split('-').map(Number);
    setSelectedMonth(new Date(y, m - 1, 1));
  }, [selectedAccountId, currentBills]);

  const { register } = usePendingUi();
  const handleNewTransaction = () => {
    register({ accountId: selectedAccountId ?? creditCards[0]?.id });
  };

  const handleEditTransaction = (transaction: Transaction) => {
    setEditingTransaction(transaction);
    setIsTransactionModalOpen(true);
  };

  const handleMarkAsPaid = async (id: string, paid: boolean): Promise<void> => {
    const transaction = transactions.find(t => t.id === id);
    if (transaction) {
      await updateTransaction(id, { paid });
    }
  };

  const handleEditAccount = (account: Account) => {
    setEditingAccount(account);
    setIsAccountModalOpen(true);
  };

  const handleDeleteAccountClick = (accountId: string) => {
    setConfirmDeleteAccountModal({ isOpen: true, accountId });
  };

  const handleConfirmDeleteAccount = async (deleteTransactions = false) => {
    if (!confirmDeleteAccountModal.accountId) return;

    try {
      await deleteAccount(confirmDeleteAccountModal.accountId, deleteTransactions);
      success(t.accountDeleted);
      setConfirmDeleteAccountModal({ isOpen: false, accountId: null });
      setSelectedAccountId(null);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : t.errorDeletingAccount;
      showError(message);
    }
  };

  const handleDeleteClick = (e: React.MouseEvent, transaction: Transaction) => {
    e.stopPropagation();
    if (transaction.installmentId) {
      setInstallmentDeleteModal({ isOpen: true, transaction });
    } else {
      setConfirmDeleteModal({
        isOpen: true,
        transactionId: transaction.id || null,
      });
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteModal.transactionId) return;

    try {
      await deleteTransaction(confirmDeleteModal.transactionId);
      success(t.transactionDeleted);
      setConfirmDeleteModal({ isOpen: false, transactionId: null });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : t.errorDeletingTransaction;
      showError(message);
    }
  };

  const handleDeleteOnlyThis = async () => {
    const transaction = installmentDeleteModal.transaction;
    if (!transaction || !transaction.id) return;

    try {
      await deleteTransaction(transaction.id);
      success(t.transactionDeleted);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : t.errorDeletingTransaction;
      showError(message);
    }
  };

  const handleDeleteSubsequent = async () => {
    const currentTransaction = installmentDeleteModal.transaction;
    if (!currentTransaction || !currentTransaction.installmentId) return;

    try {
      // Encontrar todas as parcelas subsequentes (mesmo installmentId e installmentNumber >= atual)
      const subsequentInstallments = transactions.filter(
        (t_item) =>
          t_item.installmentId === currentTransaction.installmentId &&
          (t_item.installmentNumber || 0) >=
            (currentTransaction.installmentNumber || 0)
      );

      for (const inst of subsequentInstallments) {
        if (inst.id) {
          await deleteTransaction(inst.id);
        }
      }

      success(t.transactionDeleted);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : t.errorDeletingTransactions;
      showError(message);
    }
  };

  const handlePayInvoiceClick = () => {
    // Valor padrão = Total da fatura (vem do backend)
    const totalToPay = Math.max(0, invoiceStats.total);
    
    setPaymentAmount(totalToPay);
    setIsPayModalOpen(true);
  };

  const handlePayInvoice = async () => {
    if (!selectedAccount || !paymentSourceAccountId || paymentAmount <= 0)
      return;

    try {
      const monthName = format(selectedMonth, "MMMM", {
        locale: currentLocale,
      });
      const yearName = format(selectedMonth, "yyyy");
      const description = `${t.invoicePaymentDescription} - ${monthName}/${yearName}`;

      await payInvoiceMutation.mutateAsync({
        accountId: selectedAccount.id!,
        sourceAccountId: paymentSourceAccountId,
        amount: paymentAmount,
        month: selectedMonthKey,
        description,
        householdId: householdId || undefined,
      });

      success(t.confirmInvoicePayment);
      setIsPayModalOpen(false);
      setPaymentAccountSourceId("");
      setPaymentAmount(0);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t.errorPayingInvoice;
      showError(message);
    }
  };

  const handleUndoPayment = async () => {
    if (!selectedAccount) return;

    try {
      // Find payment transaction for this month
      const paymentTransaction = invoiceStats.paymentTransactions?.[0];
      
      if (!paymentTransaction || !paymentTransaction.id) {
        showError(t.errorUndoingPayment || 'Payment transaction not found');
        return;
      }

      await undoPaymentMutation.mutateAsync({
        accountId: selectedAccount.id!,
        transactionId: paymentTransaction.id,
      });

      success(t.invoicePaymentUndone);
      setIsUndoModalOpen(false);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : t.errorUndoingPayment;
      showError(message);
    }
  };

  if (loading) return <AccountsSkeleton />;

  if (creditCards.length === 0) {
    return (
      <div className="px-4 sm:px-6 lg:px-8 dashboard-fade-in">
        <PageHeader
          title={t.creditCards}
          description={t.creditCardsDescription}
        />
        <EmptyState
          title={t.noCreditCards}
          description={t.creditCardsDescription}
          icon={CreditCard}
          action={{
            label: t.newCreditCard || "Adicionar Cartão",
            onClick: () => {
              setEditingAccount(null);
              setIsAccountModalOpen(true);
            },
          }}
        />
        {isAccountModalOpen && (
          <CreditCardModal
            account={editingAccount}
            onClose={() => {
              setIsAccountModalOpen(false);
              setEditingAccount(null);
            }}
          />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6 dashboard-fade-in">
      <PageHeader title={t.creditCards} description={t.creditCardsDescription}>
        <PageButton
          onClick={handleNewTransaction}
          variant="primary"
          icon={Plus}
        >
          Registrar
        </PageButton>
      </PageHeader>

      {/* Seletor de Cartões: carrossel no celular; no computador todos aparecem, em linhas */}
      <div className="-mx-4 !-mb-5 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 pb-8 pt-2 scrollbar-hide sm:mx-0 sm:!mb-0 sm:grid sm:pb-2 sm:grid-cols-[repeat(auto-fill,minmax(210px,1fr))] sm:overflow-visible sm:px-0">
        {creditCards.map((card) => (
          <div key={card.id} className="w-[220px] flex-shrink-0 snap-start sm:w-auto">
            <PaymentCard
              compact
              type={AccountType.CREDIT}
              color={card.color}
              selected={selectedAccountId === card.id}
              onClick={() => setSelectedAccountId(card.id || null)}
              className={selectedAccountId === card.id ? undefined : 'opacity-75 hover:opacity-100'}
              title={card.name}
              subtitle={(() => {
                const current = currentBills?.[card.id || ''];
                if (!current) return `${t.invoice} ${format(selectedMonth, "MMM", { locale: currentLocale })}`;
                if (current.kind === 'SHARED') return `Limite do ${creditCards.find((c) => c.id === current.sharedWithId)?.name ?? 'outro cartão'}`;
                if (current.kind === 'DEBT_ONLY') return 'Dívida total · sem fatura do banco';
                if (current.kind === 'CLOSED') {
                  const [, dueMonth, dueDay] = current.dueDate.slice(0, 10).split('-');
                  return `Fechada · vence ${dueDay}/${dueMonth}`;
                }
                const [y, m] = current.month.split('-').map(Number);
                return `${t.invoice} ${format(new Date(y, m - 1, 1), "MMM", { locale: currentLocale })} · atual`;
              })()}
              amount={<MoneyText value={currentBills?.[card.id || '']?.total ?? creditCardsInvoices[card.id || ""] ?? 0} currency={baseCurrency} className="text-white" />}
            />
          </div>
        ))}

        {/* Botão para Adicionar Novo Cartão */}
        <button
          onClick={() => {
            setEditingAccount(null);
            setIsAccountModalOpen(true);
          }}
          className="group flex h-[120px] w-[220px] flex-shrink-0 snap-start sm:w-auto flex-col items-center justify-center gap-2 rounded-[20px] border-2 border-dashed border-line text-content-tertiary transition-colors hover:border-brand hover:bg-brand-soft hover:text-brand"
        >
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-surface-sunken group-hover:bg-brand group-hover:text-white transition-colors">
            <Plus className="h-5 w-5" aria-hidden="true" />
          </span>
          <span className="text-sm font-semibold">{t.newCreditCard}</span>
        </button>
      </div>

      {/* Componente de resumo consolidado de todos os cartões */}
      <CreditCardsSummary />

      {selectedAccount && cardDetails ? (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          {/* Sidebar Stats (Limit Usage) - Agora primeiro no mobile (até 1280px) */}
          <div className="space-y-6 order-1 xl:order-2">
            <div className="surface-card p-5 sm:p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="card-title">
                  {t.limitUsage}
                </h3>
                <AccountActionsMenu
                  account={selectedAccount}
                  onEdit={handleEditAccount}
                  onDelete={(account) => handleDeleteAccountClick(account.id!)}
                />
              </div>

              <PaymentCard
                showChip
                type={AccountType.CREDIT}
                color={selectedAccount.color}
                title={selectedAccount.name}
                subtitle={billState?.subtitle ?? t.invoice}
                badge={billState ? <BillStatusBadge status={billState.status} label={billState.label} /> : undefined}
                amount={<MoneyText value={invoiceStats.total} currency={baseCurrency} size="xl" className="text-white" />}
                className={billState?.closed ? 'mb-4' : 'mb-6'}
              />

              {billState?.closed && (
                <div
                  role="status"
                  className={`mb-6 flex items-start gap-3 rounded-xl border p-3 text-sm ${
                    billState.status === 'PAID'
                      ? 'border-positive/30 bg-positive-soft'
                      : billState.status === 'OVERDUE'
                      ? 'border-negative/30 bg-negative-soft'
                      : 'border-warning/40 bg-warning/10'
                  }`}
                >
                  {billState.status === 'PAID' ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-positive" aria-hidden="true" />
                  ) : billState.status === 'OVERDUE' ? (
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-negative" aria-hidden="true" />
                  ) : (
                    <Lock className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                  )}
                  <div className="min-w-0">
                    <div className="font-semibold text-content">
                      {billState.status === 'PAID'
                        ? 'Fatura fechada e paga'
                        : billState.status === 'OVERDUE'
                        ? `Fatura vencida${billState.due ? ` em ${billState.due}` : ''}`
                        : `Fatura fechada${billState.closing ? ` em ${billState.closing}` : ''}`}
                    </div>
                    <div className="text-content-secondary">
                      {billState.status === 'PAID'
                        ? 'Nada a pagar nesta fatura.'
                        : <>
                            <span className="font-semibold tabular-nums text-content">{formatCurrency(invoiceStats.total, baseCurrency)}</span>
                            {billState.status === 'PARTIAL' ? ' ainda a pagar' : ' a pagar'}
                            {billState.due && billState.status !== 'OVERDUE' ? ` até ${billState.due}` : ''}.
                          </>}{' '}
                      Compras novas já entram na próxima fatura.
                    </div>
                  </div>
                </div>
              )}

              <div className="space-y-6">
                <div>
                  <div className="flex justify-between text-sm mb-2">
                    <span className="font-medium text-content-secondary">
                      {t.usedLimit}
                    </span>
                    <span className="font-rounded font-semibold tabular-nums text-content">
                      {cardDetails.usagePercent.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%
                    </span>
                  </div>
                  <div className="h-2 w-full bg-line rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${
                        cardDetails.usagePercent > 90
                          ? "bg-negative"
                          : cardDetails.usagePercent > 70
                          ? "bg-[#F79009]"
                          : "bg-brand"
                      }`}
                      style={{
                        width: `${Math.min(100, cardDetails.usagePercent)}%`,
                      }}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 sm:gap-4">
                  <div className="p-3 sm:p-4 rounded-xl bg-surface-sunken/70">
                    <div className="text-xs font-medium text-content-secondary mb-2">
                      {t.availableLimit}
                    </div>
                    <div className="text-[15px] font-rounded font-semibold tabular-nums text-positive">
                      {formatCurrency(cardDetails.available, baseCurrency)}
                    </div>
                    {hasPending(selectedAccount) && selectedAccount.expectedAvailableLimit != null && (
                      <div className="mt-1 text-xs text-content-secondary">
                        com pendentes <MoneyText value={selectedAccount.expectedAvailableLimit} size="sm" className="!text-xs" />
                      </div>
                    )}
                  </div>
                  <div className="p-3 sm:p-4 rounded-xl bg-surface-sunken/70">
                    <div className="text-xs font-medium text-content-secondary mb-2">
                      {t.totalLimit}
                    </div>
                    <div className="text-[15px] font-rounded font-semibold tabular-nums text-content">
                      {formatCurrency(cardDetails.limit, baseCurrency)}
                    </div>
                  </div>
                </div>

                {!!selectedAccount.limitAdjustment && Math.round(selectedAccount.limitAdjustment * 100) !== 0 && (
                  <p className="-mt-3 text-xs font-light text-content-tertiary">
                    {t.limitAdjustmentNote.replace(
                      '{{amount}}',
                      formatCurrency(Math.abs(selectedAccount.limitAdjustment), baseCurrency),
                    )}
                  </p>
                )}

                <div className="pt-6 border-t border-line-subtle space-y-4">
                  <div className="flex justify-between items-center">
                    <div className="flex items-center gap-2 text-sm font-medium text-content-secondary">
                      <Clock className="h-4 w-4" />
                      {t.dueDay}
                    </div>
                    <span className="text-[15px] font-semibold tabular-nums text-content">
                      {selectedAccount.dueDay || "--"}
                    </span>
                  </div>

                  {selectedAccount.closingDay && (
                    <div className="flex justify-between items-center">
                      <div className="flex items-center gap-2 text-sm font-medium text-content-secondary">
                        <Calendar className="h-4 w-4" />
                        {t.closingDay}
                      </div>
                      <span className="text-[15px] font-semibold tabular-nums text-content">
                        {selectedAccount.closingDay}
                      </span>
                    </div>
                  )}

                  {selectedAccount.dueDay && (
                    <div className="flex justify-between items-center">
                      <div className="flex items-center gap-2 text-sm font-medium text-content-secondary">
                        <CheckCircle2 className="h-4 w-4" />
                        {t.bestDayToBuy}
                      </div>
                      <span className="text-[15px] font-semibold tabular-nums text-positive">
                        {bestDayToBuy(selectedAccount)}
                      </span>
                    </div>
                  )}
                </div>

                {/* Whole card for the family (e.g. a store card only a relative uses). */}
                <div className="pt-6 border-t border-line-subtle">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 text-sm font-medium text-content-secondary">
                      <Users className="h-4 w-4" aria-hidden="true" />
                      Cartão da família
                    </div>
                    <Switch
                      checked={selectedAccount.familyCard === true}
                      disabled={setFamilyCard.isPending}
                      label="Cartão da família"
                      onChange={(familyCard) =>
                        setFamilyCard.mutate(
                          { accountId: selectedAccount.id!, familyCard },
                          {
                            onSuccess: () => success(familyCard ? 'Compras deste cartão agora contam como Família' : 'Compras deste cartão voltaram para Meus'),
                            onError: (err) => showError(err instanceof Error ? err.message : 'Não foi possível salvar'),
                          },
                        )
                      }
                    />
                  </div>
                  <p className="mt-2 text-xs text-content-tertiary">
                    {selectedAccount.familyCard
                      ? 'Todas as compras contam como Família. Se uma foi sua, toque em "Família" nela para passar para Meus.'
                      : 'Ligue se o cartão é usado só pela família: as compras passam a contar como Família.'}
                  </p>
                </div>

                {/* Botão de Pagamento agora dentro do card */}
                <div className="pt-6 border-t border-line-subtle">
                  {selectedAccount.sharedLimitAccountId ? (
                    <p className="text-sm text-content-secondary">
                      Limite compartilhado com{' '}
                      <span className="font-semibold text-content">
                        {creditCards.find((c) => c.id === selectedAccount.sharedLimitAccountId)?.name ?? 'outro cartão'}
                      </span>
                      . A fatura e o limite usados são contados naquele cartão.
                    </p>
                  ) : selectedAccount.source === 'PLUGGY' ? (
                    <div className="space-y-3">
                      <p className="text-sm text-content-secondary">
                        O pagamento aparece sozinho quando o banco informar. Já pagou? Registre para ver o valor previsto.
                      </p>
                      <button
                        type="button"
                        onClick={() => register({ kind: 'BILL_PAYMENT', toAccountId: selectedAccount.id })}
                        className={buttonClasses({ variant: 'secondary', fullWidth: true })}
                      >
                        Já paguei a fatura
                      </button>
                    </div>
                  ) : invoiceStats.isPaid ? (
                    <button
                      onClick={() => setIsUndoModalOpen(true)}
                      className={buttonClasses({ variant: 'tertiary', fullWidth: true }) + ' !text-negative'}
                    >
                      <AlertCircle className="h-[18px] w-[18px]" aria-hidden="true" />
                      {t.undoInvoicePayment}
                    </button>
                  ) : (
                    <button
                      onClick={handlePayInvoiceClick}
                      disabled={invoiceStats.total <= 0}
                      className={buttonClasses({ variant: 'primary', fullWidth: true })}
                    >
                      <CheckCircle2 className="h-[18px] w-[18px]" aria-hidden="true" />
                      {t.payInvoice}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Card Summary (Lista de Transações) - Segundo no mobile (até 1280px) */}
          <div className="xl:col-span-2 space-y-6 order-2 xl:order-1">
            {/* A card that shares this card's limit is counted here too. */}
            <PendingSection accountIds={creditCards.filter((c) => c.id === selectedAccount.id || c.sharedLimitAccountId === selectedAccount.id).map((c) => c.id!)} />
            <div className="surface-card overflow-hidden">
              <div className="p-5 sm:p-6 border-b border-line-subtle flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex flex-col gap-2">
                  <MonthNavigator
                    selectedMonth={selectedMonth}
                    onMonthChange={handleMonthChange}
                    locale={locale}
                  />
                  {selectedAccount.dueDay && (
                    <span className="ps-1 text-xs font-medium text-brand">
                      {t.bestDayToBuy}:{" "}
                      {bestDayToBuy(selectedAccount)}
                    </span>
                  )}
                </div>

                <div className="sm:text-end">
                  <div className="flex items-center gap-2 text-sm font-medium text-content-secondary sm:justify-end">
                    <span>
                      {t.invoice} (
                      {format(selectedMonth, "MMMM", { locale: currentLocale })})
                    </span>
                    {billState && (
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide ${
                          billState.status === 'OPEN'
                            ? 'bg-surface-sunken text-content-secondary'
                            : billState.status === 'PAID'
                            ? 'bg-positive-soft text-positive'
                            : billState.status === 'OVERDUE'
                            ? 'bg-negative-soft text-negative'
                            : 'bg-warning/15 text-warning'
                        }`}
                      >
                        {billState.closed && billState.status !== 'PAID' && <Lock className="h-3 w-3" aria-hidden="true" />}
                        {billState.label}
                      </span>
                    )}
                  </div>
                  <div className="text-2xl font-rounded font-semibold tabular-nums text-content">
                    {formatCurrency(invoiceStats.total, baseCurrency)}
                  </div>
                  {invoiceData?.expectedTotal !== undefined && Math.abs(invoiceData.expectedTotal - invoiceStats.total) > 0.004 && (
                    <div className="text-[13px] text-content-secondary">
                      com pendentes <MoneyText value={invoiceData.expectedTotal} currency={baseCurrency} size="sm" />
                    </div>
                  )}
                  {/* What this month alone added, without the carried-over balance (fdbk #176) */}
                  {invoiceStats.previousBalance !== 0 && (
                    <div className="text-xs text-content-secondary">
                      {t.invoiceMonthSpend}:{" "}
                      <span className="font-rounded font-semibold tabular-nums text-content">
                        {formatCurrency(invoiceStats.expenses, baseCurrency)}
                      </span>
                    </div>
                  )}
                  {billState?.due ? (
                  <div className="text-xs text-content-tertiary">
                    {billState.closed && billState.closing ? `Fechou ${billState.closing} · ` : billState.closing ? `Fecha ${billState.closing} · ` : ''}
                    {t.dueDay} {billState.due}
                  </div>
                  ) : selectedAccount.dueDay ? (
                  <div className="text-xs text-content-tertiary">
                    {t.dueDay} {selectedAccount.dueDay}/
                    {/* The invoice month is the month it closes in: due later that month, or in the next one. */}
                    {format(
                      addMonths(
                        selectedMonth,
                        selectedAccount.closingDay && selectedAccount.dueDay && selectedAccount.dueDay > selectedAccount.closingDay ? 0 : 1
                      ),
                      "MM"
                    )}
                  </div>
                  ) : (
                  <div className="text-xs text-content-tertiary">Vencimento não informado pelo banco</div>
                  )}
                </div>
              </div>

              <div className="p-5 sm:p-6">
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-[13px] font-semibold text-content-secondary">
                    {t.creditCardTransactions}
                  </h3>
                  <span className="text-xs text-content-tertiary">
                    {invoiceSearch.trim() || invoiceKind !== 'all' || invoiceWho !== 'all'
                      ? `${visibleInvoiceTransactions.length} / ${invoiceTransactions.length}`
                      : invoiceTransactions.length}{" "}
                    {t.items}
                  </span>
                </div>

                {invoiceTransactions.length > 0 && (
                  <div className="mb-3 space-y-3">
                    <SegmentedControl
                      label="Tipo de compra"
                      size="sm"
                      fullWidth
                      value={invoiceKind}
                      onChange={setInvoiceKind}
                      options={[
                        { value: 'all', label: 'Todas' },
                        { value: 'single', label: 'À vista' },
                        { value: 'installments', label: `Parceladas${invoiceSplit.installmentCount ? ` (${invoiceSplit.installmentCount})` : ''}` },
                      ]}
                    />
                    <SegmentedControl
                      label="Quem comprou"
                      size="sm"
                      fullWidth
                      value={invoiceWho}
                      onChange={setInvoiceWho}
                      options={[
                        { value: 'all', label: 'Todos' },
                        { value: 'mine', label: 'Meus' },
                        { value: 'family', label: `Família${invoiceSplit.familyCount ? ` (${invoiceSplit.familyCount})` : ''}` },
                      ]}
                    />
                    <InvoiceBreakdown
                      single={invoiceSplit.single}
                      installments={invoiceSplit.installments}
                      future={invoiceSplit.future}
                      mine={shownSplit.mine}
                      family={shownSplit.family}
                      previousBalance={invoiceStats.previousBalance}
                      payments={invoiceStats.incomes}
                      creditToPrevious={invoiceStats.creditToPrevious}
                      total={invoiceStats.total}
                    />
                  </div>
                )}

                {invoiceTransactions.length > 0 && (
                  <TransactionSearchBar
                    value={invoiceSearch}
                    onChange={setInvoiceSearch}
                    placeholder={t.invoiceSearchPlaceholder}
                    debounceMs={150}
                    className="mb-2"
                  />
                )}

                <div>
                  {invoiceLoading ? (
                    <div className="space-y-4 animate-pulse">
                      {[1, 2, 3, 4, 5].map((i) => (
                        <div key={i} className="flex items-center justify-between p-3">
                          <div className="flex items-center gap-3 flex-1">
                            <div className="w-10 h-10 bg-gray-200 dark:bg-gray-700 rounded-lg"></div>
                            <div className="flex-1">
                              <div className="h-4 bg-gray-200 dark:bg-gray-700 rounded w-3/4 mb-2"></div>
                              <div className="h-3 bg-gray-200 dark:bg-gray-700 rounded w-1/2"></div>
                            </div>
                          </div>
                          <div className="h-4 bg-gray-200 dark:bg-gray-700 rounded w-20"></div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <>
                      {/* Saldo Anterior */}
                      {invoiceStats.previousBalance !== 0 && !invoiceSearch.trim() && (
                        <div className="flex items-center justify-between gap-3 py-3 border-b border-line-subtle">
                          <div className="flex min-w-0 items-center gap-3">
                            <Clock className="h-4 w-4 text-content-tertiary" />
                            <div>
                              <div className="text-[15px] text-content-secondary flex items-center gap-1.5">
                                {t.previousBalance}
                                <span
                                  className="inline-flex text-content-tertiary cursor-help"
                                  title={t.previousBalanceTooltip}
                                  aria-label={t.previousBalanceTooltip}
                                >
                                  <HelpCircle className="h-3.5 w-3.5" />
                                </span>
                              </div>
                            </div>
                          </div>
                          <div className="font-rounded text-[15px] font-semibold tabular-nums text-content">
                            {formatCurrency(
                              invoiceStats.previousBalance,
                              baseCurrency
                            )}
                          </div>
                        </div>
                      )}

                      {invoiceTransactions.length === 0 &&
                      invoiceStats.previousBalance === 0 ? (
                        <div className="text-center py-8 text-content-tertiary">
                          {t.noInvoiceTransactions}
                        </div>
                      ) : (
                        <>
                          {(invoiceSearch.trim() || invoiceKind !== 'all' || invoiceWho !== 'all') && visibleInvoiceTransactions.length === 0 && (
                            <div className="text-center py-8 text-content-tertiary">
                              {t.invoiceSearchNoResults}
                            </div>
                          )}
                          {visibleInvoiceDays.map((day) => (
                            <section key={day.key} aria-label={formatDateHeader(day.date)} className="mt-3 first:mt-0">
                              <h4 className="-mx-2 rounded-lg bg-surface-sunken px-2 py-1.5 text-[13px] font-semibold tabular-nums text-content-secondary">
                                {formatDateHeader(day.date)}
                              </h4>
                              {day.items.map((t_item: Transaction) => {
                      // Identificar transação de pagamento de fatura
                      const isPayment = t_item.isBillPayment === true;
                      // Payments and refunds lower the bill; purchases raise it.
                      const isCredit = isPayment || t_item.type === TransactionType.INCOME;
                      return (
                        <div
                          key={t_item.id}
                          className="flex items-center justify-between gap-3 group px-2 py-3 -mx-2 transition-colors hover:bg-surface-sunken/70 border-b border-line-subtle last:border-0"
                        >
                          <div className="flex items-center gap-3 flex-1 min-w-0">
                            <div className="min-w-0 flex-1">
                              <div className="text-[15px] font-medium text-content truncate mb-0.5" title={t_item.description}>
                                {t_item.displayName || t_item.description}
                              </div>
                              {/* Pieces wrap whole to the next line on phones instead of squeezing into columns. */}
                              <div className="text-[13px] text-content-secondary flex flex-wrap items-center gap-x-2 gap-y-1">
                                {t_item.category && <span className="whitespace-nowrap">{t_item.category}</span>}
                                {t_item.installmentNumber && (t_item.totalInstallments ?? 0) > 1 && (
                                  <span className="whitespace-nowrap text-content-tertiary">
                                    {t_item.installmentNumber}/{t_item.totalInstallments}
                                    {(() => {
                                      const left = (t_item.totalInstallments ?? 0) - (t_item.installmentNumber ?? 0);
                                      return left > 0
                                        ? ` · faltam ${left} (${formatCurrency(Math.abs(t_item.amount) * left, baseCurrency)})`
                                        : ' · última';
                                    })()}
                                  </span>
                                )}
                                {!isPayment && (
                                  <button
                                    type="button"
                                    onClick={() => setFamilyTag.mutate({ id: t_item.id!, isFamily: !t_item.isFamily })}
                                    aria-pressed={t_item.isFamily === true}
                                    title={t_item.isFamily ? 'Gasto da família (clique para marcar como seu)' : 'Marcar como gasto da família'}
                                    className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                                      t_item.isFamily
                                        ? 'bg-brand-soft text-brand-on-soft'
                                        : selectedAccount.familyCard
                                        ? 'bg-surface-sunken text-content-secondary'
                                        : '-ms-2 text-content-tertiary opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 hover:bg-surface-sunken'
                                    }`}
                                  >
                                    <Users className="h-3 w-3" aria-hidden="true" />
                                    {/* On a family card, a purchase the owner took for themself shows as theirs. */}
                                    {!t_item.isFamily && selectedAccount.familyCard ? 'Meu' : 'Família'}
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1 xl:gap-2 ml-2 sm:ml-4">
                            <div
                              className={`font-rounded text-[15px] font-semibold tabular-nums whitespace-nowrap ${
                                isCredit
                                  ? "text-positive"
                                  : "text-negative"
                              }`}
                            >
                              {isCredit ? "-" : ""}
                              {formatCurrency(Math.abs(t_item.amount), baseCurrency)}
                            </div>

                            <TransactionActionsMenu
                              transaction={t_item}
                              onEdit={handleEditTransaction}
                              onDelete={(id: string) => {
                                const transaction = invoiceTransactions.find((t: Transaction) => t.id === id);
                                if (transaction) {
                                  handleDeleteClick({ stopPropagation: () => {} } as React.MouseEvent, transaction);
                                }
                              }}
                              onMarkAsPaid={handleMarkAsPaid}
                              onView={(transaction) => {
                                setViewingTransaction(transaction);
                                setEditingTransaction(null);
                                setIsTransactionModalOpen(true);
                              }}
                            />
                          </div>
                        </div>
                      );
                              })}
                            </section>
                          ))}
                      </>
                    )}
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : selectedAccountId && invoiceLoading ? (
        // Skeleton quando tem cartão selecionado mas está carregando fatura
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          {/* Sidebar Stats skeleton */}
          <div className="space-y-6 order-1 xl:order-2">
            <div className="surface-card p-6 animate-pulse">
              <div className="h-6 bg-gray-200 dark:bg-gray-700 rounded w-32 mb-6"></div>
              <div className="space-y-6">
                <div>
                  <div className="h-3 bg-gray-200 dark:bg-gray-700 rounded w-24 mb-2"></div>
                  <div className="h-8 bg-gray-200 dark:bg-gray-700 rounded w-32"></div>
                </div>
                <div className="grid grid-cols-2 gap-4 pt-4 border-t border-line-subtle">
                  <div className="p-4 rounded-lg bg-surface-sunken">
                    <div className="h-3 bg-gray-200 dark:bg-gray-700 rounded w-16 mb-2"></div>
                    <div className="h-4 bg-gray-200 dark:bg-gray-700 rounded w-20"></div>
                  </div>
                  <div className="p-4 rounded-lg bg-surface-sunken">
                    <div className="h-3 bg-gray-200 dark:bg-gray-700 rounded w-16 mb-2"></div>
                    <div className="h-4 bg-gray-200 dark:bg-gray-700 rounded w-20"></div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Lista de transações skeleton */}
          <div className="xl:col-span-2 space-y-6 order-2 xl:order-1">
            <div className="surface-card overflow-hidden">
              <div className="p-6 border-b border-line-subtle">
                <div className="flex items-center gap-4">
                  <div className="h-5 w-5 bg-gray-200 dark:bg-gray-700 rounded"></div>
                  <div className="h-6 bg-gray-200 dark:bg-gray-700 rounded w-32"></div>
                </div>
              </div>
              <div className="p-6">
                <div className="flex items-center justify-between mb-4">
                  <div className="h-4 bg-gray-200 dark:bg-gray-700 rounded w-24"></div>
                  <div className="h-3 bg-gray-200 dark:bg-gray-700 rounded w-16"></div>
                </div>
                <div className="space-y-4">
                  {[1, 2, 3, 4, 5].map((i) => (
                    <div key={i} className="flex items-center justify-between p-3">
                      <div className="flex items-center gap-3 flex-1">
                        <div className="w-10 h-10 bg-gray-200 dark:bg-gray-700 rounded-lg"></div>
                        <div className="flex-1">
                          <div className="h-4 bg-gray-200 dark:bg-gray-700 rounded w-3/4 mb-2"></div>
                          <div className="h-3 bg-gray-200 dark:bg-gray-700 rounded w-1/2"></div>
                        </div>
                      </div>
                      <div className="h-4 bg-gray-200 dark:bg-gray-700 rounded w-20"></div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Modal de Pagamento de Fatura */}
      {isPayModalOpen && createPortal(
        <div className="fixed inset-0 z-[60] overflow-y-auto">
          <div
            className="fixed inset-0 bg-black/40 backdrop-blur-[2px] animate-modal-backdrop"
            onClick={() => setIsPayModalOpen(false)}
            aria-hidden="true"
          />
          <div className="flex min-h-full items-end sm:items-center justify-center sm:p-4">
            <div className="relative w-full sm:w-96 max-w-md p-6 bg-surface-elevated rounded-t-[28px] sm:rounded-2xl shadow-floating ring-1 ring-line-subtle animate-modal-panel">
              <h3 className="font-rounded text-lg font-semibold text-content mb-4 pb-4 border-b border-line-subtle">
                {t.payInvoice}
              </h3>
              <p className="text-sm font-light text-content-secondary mb-6">
                {t.payInvoiceDescription}{" "}
                <span className="font-light text-content">
                  {formatCurrency(invoiceStats.total, baseCurrency)}
                </span>
                .
              </p>

              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-light text-content-tertiary mb-2">
                    {t.paymentAccount}
                  </label>
                  <SelectCombobox
                    value={paymentSourceAccountId}
                    onValueChange={(value) => setPaymentAccountSourceId(value)}
                    options={[
                      { value: '', label: t.selectAccount },
                      ...accounts
                        .filter((acc) => acc.type !== AccountType.CREDIT)
                        .map((acc) => ({
                          value: acc.id || '',
                          label: acc.name
                        }))
                    ]}
                    placeholder={t.selectAccount}
                  />
                </div>

                <div>
                  <label className="block text-sm font-light text-content-tertiary mb-2">
                    {t.amount}
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      value={
                        paymentAmount > 0
                          ? formatCurrency(paymentAmount, baseCurrency)
                              .replace(/[^\d,.-]/g, "")
                              .trim()
                          : ""
                      }
                      onChange={(e) => {
                        const val = e.target.value.replace(/\D/g, "");
                        setPaymentAmount(Number(val) / 100);
                      }}
                      placeholder={formatCurrency(
                        invoiceStats.total,
                        baseCurrency
                      )}
                      className="field-control"
                    />
                  </div>
                  <p className="mt-1 text-[10px] font-light text-content-tertiary">
                    {t.paymentAmountHint}
                  </p>
                </div>

                <div className="flex flex-col gap-3 pt-6 border-t border-line-subtle">
                  <button
                    onClick={handlePayInvoice}
                    disabled={!paymentSourceAccountId || paymentAmount <= 0}
                    className="w-full px-4 py-2.5 text-sm font-light tracking-tight text-white bg-brand-fill border border-brand rounded-md hover:opacity-80 transition-opacity disabled:opacity-50 disabled:cursor-not-allowed order-1"
                  >
                    {t.confirmInvoicePayment}
                  </button>
                  <button
                    onClick={() => setIsPayModalOpen(false)}
                    className="w-full px-4 py-2.5 border border-line-subtle rounded-md text-sm font-light tracking-tight text-content bg-surface-elevated hover:opacity-70 transition-opacity order-2"
                  >
                    {t.cancel}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Modal de Desfazer Pagamento */}
      {isUndoModalOpen && createPortal(
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="bg-surface-elevated border border-line-subtle rounded-lg w-full max-w-md p-6">
            <div className="flex items-center gap-3 text-negative mb-6 pb-6 border-b border-line-subtle">
              <AlertCircle className="h-6 w-6" />
              <h3 className="font-rounded text-lg font-semibold text-content">{t.undoInvoicePayment}</h3>
            </div>
            <p className="text-sm font-light text-content-secondary mb-8">
              {t.undoInvoicePaymentDescription}
            </p>

            <div className="flex flex-col gap-3">
              <button
                onClick={handleUndoPayment}
                className="w-full px-4 py-2.5 text-sm font-light tracking-tight text-white bg-red-500 dark:bg-red-500 border border-red-500 dark:border-red-500 rounded-md hover:opacity-80 transition-opacity order-1"
              >
                {t.undoInvoicePayment}
              </button>
              <button
                onClick={() => setIsUndoModalOpen(false)}
                className="w-full px-4 py-2.5 border border-line-subtle rounded-md text-sm font-light tracking-tight text-content bg-surface-elevated hover:opacity-70 transition-opacity order-2"
              >
                {t.cancel}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Modal de Transação */}
      {isTransactionModalOpen && selectedAccountId && (
        <TransactionModal
          transaction={editingTransaction || viewingTransaction}
          defaultAccountId={selectedAccountId}
          defaultPaid={false}
          onClose={() => {
            setIsTransactionModalOpen(false);
            setEditingTransaction(null);
            setViewingTransaction(null);
          }}
          readOnly={!!viewingTransaction}
        />
      )}

      {/* Modal de Cartão de Crédito */}
      {isAccountModalOpen && (
        <CreditCardModal
          account={editingAccount}
          onClose={() => {
            setIsAccountModalOpen(false);
            setEditingAccount(null);
          }}
        />
      )}

      {/* Modal de Confirmação de Exclusão */}
      <ConfirmModal
        isOpen={confirmDeleteModal.isOpen}
        onClose={() =>
          setConfirmDeleteModal({ isOpen: false, transactionId: null })
        }
        onConfirm={handleConfirmDelete}
        title={t.delete}
        message={
          t.confirmDeleteTransaction ||
          "Tem certeza que deseja excluir esta transação?"
        }
        variant="danger"
      />

      {/* Modal de Confirmação de Exclusão de Conta */}
      <ConfirmModal
        isOpen={confirmDeleteAccountModal.isOpen}
        onClose={() =>
          setConfirmDeleteAccountModal({ isOpen: false, accountId: null })
        }
        onConfirm={handleConfirmDeleteAccount}
        title={t.delete}
        message={
          t.confirmDeleteAccount || "Tem certeza que deseja excluir esta conta?"
        }
        variant="danger"
      />

      {/* Modal de Exclusão de Parcelas */}
      <InstallmentDeleteModal
        isOpen={installmentDeleteModal.isOpen}
        onClose={() =>
          setInstallmentDeleteModal({ isOpen: false, transaction: null })
        }
        onDeleteOnly={handleDeleteOnlyThis}
        onDeleteAll={handleDeleteSubsequent}
      />
    </div>
  );
};

export default CreditCards;
