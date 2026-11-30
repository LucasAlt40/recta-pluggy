import { fromApiTransaction, isTransaction, type ApiTransaction } from '../utils/apiTransaction';
import { transferTitle } from '../utils/transferLabel';
import { MoneyText } from '../components/ui';
import { useState, useEffect, useMemo, useCallback } from "react";
import { createPortal } from "react-dom";
import { useTransactions } from "../context/TransactionsContext";
import { useCurrency } from "../context/CurrencyContext";
import { useI18n } from "../context/I18nContext";
import { useCommandMenu } from "../context/CommandMenuContext";
import { parseDateFromAPI } from "../utils/format";
import { useTransactions as useTransactionsQuery, useLoadMoreTransactions } from "../hooks/api/useTransactions";
import { useDefaultHousehold } from "../hooks/useDefaultHousehold";
import {
  Plus,
  Wallet,
  Info,
  X,
  Circle,
  Briefcase,
  TrendingUp,
  ShoppingBag,
  Home,
  DollarSign,
  UtensilsCrossed,
  Car,
  House,
  Heart,
  GraduationCap,
  Film,
  Shirt,
  Zap,
  CreditCard,
  ShoppingCart,
  ShoppingBasket,
  Utensils,
  Droplet,
  Pill,
  MoreHorizontal,
  ArrowLeftRight,
} from "lucide-react";
import DeleteAccountModal from "../components/DeleteAccountModal";
import { AccountModal } from "../components/AccountModal";
import { TransactionList } from "../components/transactions/TransactionList";
import { AccountSelector, AccountSidebar } from "../components/accounts";
import { MonthNavigator } from "../components/shared";
import { Account, Transaction } from "../types";
import { PageHeader } from "../components/PageHeader";
import { PageButton } from "../components/PageButton";
import { AccountsSkeleton } from "../components/PageSkeletons";
import { getAccountBalance } from "../utils/accountBalance";
import TransactionModal from "../components/TransactionModal";
import { PendingSection } from "../components/pending/PendingSection";
import { usePendingUi } from "../components/pending/PendingProvider";
import { expectedBalanceOf, hasPending } from "../utils/pending";
import ConfirmModal from "../components/ConfirmModal";
import { TransactionType, getCategoryIconName } from "../lib/enums";
import { EmptyState } from "../components/EmptyState";
import type React from "react";

const Accounts = () => {
  const { accounts: allAccounts, deleteAccount, deleteTransaction, updateTransaction, loading, customCategories } = useTransactions();
  const { baseCurrency } = useCurrency();
  const { t, locale } = useI18n();
  const { registerHandler, unregisterHandler } = useCommandMenu();
  const { householdId } = useDefaultHousehold();

  // Filtrar contas bancárias e investimentos (excluir apenas cartões de crédito)
  const accounts = useMemo(() => {
    if (!allAccounts || !Array.isArray(allAccounts)) {
      return [];
    }
    return allAccounts.filter(
      (account) => account && account.type !== "CREDIT"
    );
  }, [allAccounts]);

  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [selectedMonth, setSelectedMonth] = useState(new Date());
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [isTransactionModalOpen, setIsTransactionModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [editingTransaction, setEditingTransaction] = useState<Transaction | null>(null);
  const [viewingTransaction, setViewingTransaction] = useState<Transaction | null>(null);
  const [deleteModal, setDeleteModal] = useState<{
    isOpen: boolean;
    account: Account | null;
  }>({
    isOpen: false,
    account: null,
  });
  const [confirmDeleteModal, setConfirmDeleteModal] = useState<{
    isOpen: boolean;
    transactionId: string | null;
  }>({
    isOpen: false,
    transactionId: null,
  });
  const [isHelpModalOpen, setIsHelpModalOpen] = useState<boolean>(false);

  // Selecionar a primeira conta se nenhuma estiver selecionada
  useEffect(() => {
    if (accounts.length > 0 && !selectedAccountId) {
      setSelectedAccountId(accounts[0].id || null);
    }
  }, [accounts, selectedAccountId]);

  const handleCloseHelpModal = () => {
    setIsHelpModalOpen(false);
    localStorage.setItem('accountsHelpSeen', 'true');
  };

  const selectedAccount = useMemo(() => {
    return accounts.find((acc) => acc.id === selectedAccountId);
  }, [accounts, selectedAccountId]);

  // Single owner: every account is editable (Open Finance ones are read-only by the API).
  const isAccountOwner = true;

  // Build query params for transactions
  const transactionsQuery = useMemo(() => {
    const monthStart = new Date(selectedMonth.getFullYear(), selectedMonth.getMonth(), 1);
    const monthEnd = new Date(selectedMonth.getFullYear(), selectedMonth.getMonth() + 1, 0);
    
    return {
      householdId,
      accountId: selectedAccountId || undefined,
      startDate: monthStart,
      endDate: monthEnd,
      limit: 25,
    };
  }, [householdId, selectedAccountId, selectedMonth]);

  // Fetch transactions with pagination
  const { data: transactionsData, isLoading: transactionsLoading } = useTransactionsQuery(transactionsQuery);
  const loadMoreMutation = useLoadMoreTransactions();

  // Convert backend transactions to frontend format
  const transactions = useMemo(() => {
    if (!transactionsData?.data) return [];
    return (transactionsData.data as ApiTransaction[])
      .map((tx) => fromApiTransaction(tx, t, customCategories))
      .filter(isTransaction);
  }, [transactionsData, customCategories, t]);

  // Helper function to get icon component for category
  const getCategoryIcon = useCallback((categoryName: string | undefined, customCategories?: Array<{ id: string; name: string; icon?: string | null }>) => {
    if (!categoryName) return Circle;
    const iconName = getCategoryIconName(categoryName, customCategories);
    const iconMap: Record<string, React.ComponentType<any>> = {
      Wallet, Briefcase, TrendingUp, ShoppingBag, Home, DollarSign,
      UtensilsCrossed, Car, House, Heart, GraduationCap, Film, Shirt,
      Zap, CreditCard, ShoppingCart, ShoppingBasket, Utensils, Droplet, Pill, MoreHorizontal, Circle,
      ArrowLeftRight
    };
    return iconMap[iconName] || Circle;
  }, []);

  // Format transaction description
  const formatTransactionDescription = useCallback((transaction: Transaction): string => {
    // Statement of one account: "Para X" / "De Y" (the other side), without the generic prefix.
    if (transaction.type === TransactionType.TRANSFER && selectedAccountId) {
      const other = transaction.toAccountId === selectedAccountId ? transaction.fromAccountId : transaction.fromAccountId === selectedAccountId ? transaction.toAccountId : undefined;
      const otherName = other ? accounts.find((a) => a.id === other)?.name : undefined;
      if (otherName) return transaction.toAccountId === selectedAccountId ? `De ${otherName}` : `Para ${otherName}`;
      if (transaction.isBillPayment) return 'Pagamento de fatura';
      return transaction.displayName || transaction.description || 'Transferência';
    }
    if (transaction.type === TransactionType.TRANSFER) return transferTitle(transaction, accounts);

    if (transaction.type === TransactionType.ALLOCATION) {
      const allocationLabel = t.categoryALLOCATION || 'Alocação';
      let accountNames = '';
      
      if (transaction.relatedEntityId && transaction.accountId) {
        const account = accounts.find(a => a.id === transaction.accountId);
        const creditCard = accounts.find(a => a.id === transaction.relatedEntityId);
        if (account && creditCard) {
          const isDeallocation = transaction.amount < 0;
          if (isDeallocation) {
            accountNames = `${creditCard.name} → ${account.name}`;
          } else {
            accountNames = `${account.name} → ${creditCard.name}`;
          }
        }
      }
      
      if (!accountNames) {
        const desc = transaction.description || '';
        const cleanDesc = desc.replace(/^(?:Allocation|Deallocation|Alocar\s+Saldo|Desalocar\s+Saldo|Alocação):\s*/i, '').trim();
        const arrowMatch = cleanDesc.match(/(.+?)\s*→\s*(.+)/);
        if (arrowMatch) {
          accountNames = `${arrowMatch[1].trim()} → ${arrowMatch[2].trim()}`;
        } else if (cleanDesc) {
          accountNames = cleanDesc;
        }
      }
      
      if (accountNames) {
        const cleanNames = accountNames.replace(/^(?:Allocation|Deallocation|Alocar\s+Saldo|Desalocar\s+Saldo|Alocação):\s*/i, '').trim();
        return `${allocationLabel}: ${cleanNames}`;
      }
      return `${allocationLabel}:`;
    }
    
    return transaction.description || t.noDescription || '';
  }, [accounts, t, selectedAccountId]);

  // Get date key for grouping
  const getDateKey = useCallback((date: Date): string => {
    try {
      const d = date instanceof Date ? date : (typeof date === 'string' ? parseDateFromAPI(date) : new Date(date));
      if (isNaN(d.getTime())) {
        const fallback = new Date();
        const year = fallback.getFullYear();
        const month = String(fallback.getMonth() + 1).padStart(2, '0');
        const day = String(fallback.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
      }
      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;
    } catch (error) {
      const fallback = new Date();
      const year = fallback.getFullYear();
      const month = String(fallback.getMonth() + 1).padStart(2, '0');
      const day = String(fallback.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;
    }
  }, []);

  // Group transactions by date
  const groupedTransactions = useMemo(() => {
    const groups: { [key: string]: Transaction[] } = {};
    
    const validTransactions = transactions.filter(transaction => {
      if (!transaction.date) return false;
      const date = transaction.date instanceof Date ? transaction.date : (typeof transaction.date === 'string' ? parseDateFromAPI(transaction.date) : new Date(transaction.date));
      return !isNaN(date.getTime());
    });
    
    validTransactions.forEach(transaction => {
      const dateKey = getDateKey(transaction.date);
      if (!groups[dateKey]) {
        groups[dateKey] = [];
      }
      groups[dateKey].push(transaction);
    });

    Object.keys(groups).forEach(key => {
      groups[key].sort((a, b) => {
        const dateA = a.date instanceof Date ? a.date : new Date(a.date);
        const dateB = b.date instanceof Date ? b.date : new Date(b.date);
        return dateB.getTime() - dateA.getTime();
      });
    });

    return Object.entries(groups)
      .sort(([keyA], [keyB]) => keyB.localeCompare(keyA))
      .map(([dateKey, transactions]) => {
        try {
          const date = parseDateFromAPI(dateKey);
          if (isNaN(date.getTime())) {
            return null;
          }
          return {
            dateKey,
            date,
            transactions
          };
        } catch (error) {
          return null;
        }
      })
      .filter((group): group is { dateKey: string; date: Date; transactions: Transaction[] } => group !== null);
  }, [transactions, getDateKey]);

  // Handle load more
  const handleLoadMore = useCallback(async () => {
    if (loadMoreMutation.isPending) {
      return;
    }
    
    if (!transactionsData?.pagination?.nextCursor) {
      return;
    }
    
    const nextCursor = transactionsData.pagination.nextCursor;
    
    const params: any = {
      ...transactionsQuery,
      cursor: nextCursor,
    };
    
    try {
      await loadMoreMutation.mutateAsync(params);
    } catch (error) {
      console.error('[Accounts] Erro ao carregar mais transações:', error);
    }
  }, [
    transactionsData?.pagination?.nextCursor,
    transactionsQuery,
    loadMoreMutation,
  ]);

  useEffect(() => {
    const handleNewAccount = () => {
      setEditingAccount(null);
      setIsModalOpen(true);
    };

    registerHandler("newAccount", handleNewAccount);

    const handleTriggerCommand = (event: CustomEvent) => {
      if (event.detail?.handlerKey === "newAccount") {
        handleNewAccount();
      }
    };

    window.addEventListener(
      "triggerCommandHandler",
      handleTriggerCommand as EventListener
    );

    return () => {
      unregisterHandler("newAccount");
      window.removeEventListener(
        "triggerCommandHandler",
        handleTriggerCommand as EventListener
      );
    };
  }, [registerHandler, unregisterHandler]);

  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (isModalOpen) {
          setIsModalOpen(false);
          setEditingAccount(null);
        }
        if (isHelpModalOpen) {
          handleCloseHelpModal();
        }
      }
    };
    if (isModalOpen || isHelpModalOpen) {
      window.addEventListener("keydown", handleEscape);
      return () => window.removeEventListener("keydown", handleEscape);
    }
  }, [isModalOpen, isHelpModalOpen]);

  useEffect(() => {
    if (!isModalOpen) return;
    const originalStyle = window.getComputedStyle(document.body).overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = originalStyle;
    };
  }, [isModalOpen]);

  // Calculate account balances (commented out - not currently used)
  // const accountBalances = useMemo(() => {
  //   const balances: Record<string, number> = {};
  //   accounts.forEach((account) => {
  //     const accountBalance = getAccountBalance(account);
  //     balances[account.id || ""] = accountBalance.totalBalance;
  //   });
  //   return balances;
  // }, [accounts]);

  const totalBalance = useMemo(() => {
    return accounts.reduce((sum, account) => {
      if (account.type === "CREDIT") {
        return sum;
      }
      const balances = getAccountBalance(account);
      return sum + balances.availableBalance;
    }, 0);
  }, [accounts]);

  const handleDelete = (account: Account) => {
    setDeleteModal({ isOpen: true, account });
  };

  const handleConfirmDelete = async (deleteTransactions: boolean) => {
    if (deleteModal.account?.id) {
      await deleteAccount(deleteModal.account.id, deleteTransactions);
      setDeleteModal({ isOpen: false, account: null });
      if (deleteModal.account.id === selectedAccountId) {
        setSelectedAccountId(null);
      }
    }
  };

  const handleDeleteClick = (e: React.MouseEvent, transaction: Transaction) => {
    e.stopPropagation();
    setConfirmDeleteModal({
      isOpen: true,
      transactionId: transaction.id || null,
    });
  };

  const handleConfirmDeleteTransaction = async () => {
    if (!confirmDeleteModal.transactionId) return;
    try {
      await deleteTransaction(confirmDeleteModal.transactionId);
      setConfirmDeleteModal({ isOpen: false, transactionId: null });
    } catch (err: unknown) {
      // Error deleting transaction
    }
  };

  const handleEditTransaction = (transaction: Transaction) => {
    setEditingTransaction(transaction);
    setIsTransactionModalOpen(true);
  };

  const { register } = usePendingUi();
  const handleNewTransaction = () => {
    register({ accountId: selectedAccountId });
  };

  const handleMarkAsPaid = async (id: string, paid: boolean): Promise<void> => {
    const transaction = transactions.find(t => t.id === id);
    if (transaction) {
      await updateTransaction(id, { paid });
    }
  };

  const handleMonthChange = (month: Date) => setSelectedMonth(month);

  if (loading) {
    return <AccountsSkeleton />;
  }

  if (accounts.length === 0) {
    return (
      <div className="px-4 sm:px-6 lg:px-8 dashboard-fade-in">
        <PageHeader title={t.accounts} description={t.accountsDescription}>
          <PageButton
            onClick={() => {
              setEditingAccount(null);
              setIsModalOpen(true);
            }}
            variant="primary"
            icon={Plus}
            aria-label={t.newAccount}
          >
            {t.newAccount}
          </PageButton>
        </PageHeader>
        <EmptyState
          title={t.noAccounts}
          description={t.accountsDescription}
          icon={Wallet}
          action={{
            label: t.newAccount || "Adicionar Conta",
            onClick: () => {
              setEditingAccount(null);
              setIsModalOpen(true);
            },
          }}
        />
        {isModalOpen && (
          <AccountModal
            account={editingAccount}
            onClose={() => {
              setIsModalOpen(false);
              setEditingAccount(null);
            }}
          />
        )}
      </div>
    );
  }

  const selectedAccountBalance = selectedAccount
    ? getAccountBalance(selectedAccount)
    : null;

  return (
    <div className="space-y-6 dashboard-fade-in">
      <PageHeader
        title={t.accounts}
        description={
          <span>
            {t.accountsDescription}
            {' '}
            <button
              onClick={() => setIsHelpModalOpen(true)}
              className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-brand-soft text-brand-on-soft hover:bg-brand/15 transition-colors text-xs font-semibold"
              aria-label={t.accountsHelperTitle || "Novidades"}
            >
              ?
            </button>
          </span>
        }
      >
        <PageButton
          onClick={handleNewTransaction}
          variant="primary"
          icon={Plus}
        >
          Registrar
        </PageButton>
      </PageHeader>

      {/* Seletor de Contas */}
      <AccountSelector
        accounts={accounts}
        selectedAccountId={selectedAccountId}
        onSelectAccount={setSelectedAccountId}
        onAddAccount={() => {
          setEditingAccount(null);
          setIsModalOpen(true);
        }}
        baseCurrency={baseCurrency}
        selectedMonth={selectedMonth}
        t={t}
      />

      {/* Resumo Consolidado */}
      <div>
        <div className="text-[15px] text-content-secondary mb-1">
          {t.totalAvailableBalance}
        </div>
        <MoneyText value={totalBalance} currency={baseCurrency} size="display" />
        {accounts.some(hasPending) && (
          <p className="mt-1 text-[15px] text-content-secondary">
            Com pendentes: <MoneyText value={accounts.reduce((sum, a) => sum + expectedBalanceOf(a), 0)} currency={baseCurrency} className="text-content" />
          </p>
        )}
      </div>

      {selectedAccount && selectedAccountBalance ? (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          {/* Sidebar Stats - Card Lateral */}
          <div className="space-y-6 order-1 xl:order-2">
            <AccountSidebar
              account={selectedAccount}
              accountBalance={selectedAccountBalance}
              baseCurrency={baseCurrency}
              isAccountOwner={isAccountOwner}
              onEdit={(account) => {
                setEditingAccount(account);
                setIsModalOpen(true);
              }}
              onDelete={handleDelete}
              t={t}
            />
          </div>

          {/* Lista de Transações */}
          <div className="xl:col-span-2 space-y-6 order-2 xl:order-1">
            <PendingSection accountIds={[selectedAccount.id!]} />
            <div>
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 mb-4">
                <h2 className="font-rounded text-xl font-semibold text-content">
                  {t.transactions}
                </h2>
                <MonthNavigator
                  selectedMonth={selectedMonth}
                  onMonthChange={handleMonthChange}
                  locale={locale}
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  {transactionsData?.pagination?.total && (
                    <span className="ms-auto text-xs text-content-tertiary">
                      {transactions.length} de {transactionsData.pagination.total} {t.items}
                    </span>
                  )}
                </div>

                {transactionsLoading && transactions.length === 0 ? (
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
                  <TransactionList
                    groupedTransactions={groupedTransactions}
                    accounts={accounts}
                    baseCurrency={baseCurrency}
                    customCategories={customCategories}
                    onEdit={handleEditTransaction}
                    onDelete={(id: string) => {
                      const t = transactions.find((tr) => tr.id === id);
                      if (t) {
                        handleDeleteClick({ stopPropagation: () => {} } as React.MouseEvent, t);
                      }
                    }}
                    onMarkAsPaid={handleMarkAsPaid}
                    onView={(transaction) => {
                      setViewingTransaction(transaction);
                      setEditingTransaction(null);
                      setIsTransactionModalOpen(true);
                    }}
                    formatTransactionDescription={formatTransactionDescription}
                    statementAccountId={selectedAccountId ?? undefined}
                    getCategoryIcon={getCategoryIcon}
                    hasMore={transactionsData?.pagination?.hasMore || false}
                    isLoadingMore={loadMoreMutation.isPending}
                    totalCount={transactionsData?.pagination?.total}
                    currentCount={transactions.length}
                    onLoadMore={handleLoadMore}
                    t={t}
                  />
                )}
              </div>
            </div>
          </div>
        </div>
      ) : selectedAccountId && transactionsLoading ? (
        // Skeleton quando tem conta selecionada mas está carregando transações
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

      <DeleteAccountModal
        isOpen={deleteModal.isOpen}
        onClose={() => setDeleteModal({ isOpen: false, account: null })}
        onConfirm={handleConfirmDelete}
        accountName={deleteModal.account?.name || ""}
      />

      {isModalOpen && (
        <AccountModal
          account={editingAccount}
          onClose={() => {
            setIsModalOpen(false);
            setEditingAccount(null);
          }}
        />
      )}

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


      <ConfirmModal
        isOpen={confirmDeleteModal.isOpen}
        onClose={() =>
          setConfirmDeleteModal({ isOpen: false, transactionId: null })
        }
        onConfirm={handleConfirmDeleteTransaction}
        title={t.delete}
        message={
          t.confirmDeleteTransaction ||
          "Tem certeza que deseja excluir esta transação?"
        }
        variant="danger"
      />

      {/* Modal de Novidades */}
      {isHelpModalOpen && createPortal(
        <div className="fixed inset-0 z-50 overflow-y-auto">
          <div
            className="fixed inset-0 bg-black/40 backdrop-blur-[2px] animate-modal-backdrop"
            onClick={handleCloseHelpModal}
            aria-hidden="true"
          />
          <div className="flex min-h-full items-end sm:items-center justify-center sm:p-4">
            <div className="relative w-full sm:w-96 max-w-md p-4 sm:p-5 bg-surface-elevated max-h-[90vh] overflow-y-auto rounded-t-[28px] sm:rounded-2xl shadow-floating ring-1 ring-line-subtle animate-modal-panel">
              <div className="flex items-center justify-between mb-6 pb-6 border-b border-line-subtle">
                <div className="flex items-center gap-2">
                  <Info className="h-5 w-5 text-info" />
                  <h3 className="font-rounded text-lg font-semibold text-content">
                    {t.accountsHelperTitle || "Novidades na Tela de Contas"}
                  </h3>
                </div>
                <button
                  onClick={handleCloseHelpModal}
                  className="text-content-tertiary hover:opacity-70 transition-opacity p-1"
                  aria-label={t.close}
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="space-y-4">
                <div className="space-y-3 text-sm font-light text-content-secondary">
                  <p>
                    <strong className="font-medium text-content">
                      {t.accountsHelper1 || "Nova interface similar aos cartões de crédito!"}
                    </strong>
                  </p>
                  <p>
                    {t.accountsHelper2 || "Agora você pode visualizar suas contas bancárias de forma mais organizada:"}
                  </p>
                  <ul className="space-y-2 ml-4 list-disc">
                    <li>
                      {t.accountsHelper3 || "Seletor de contas no topo para navegação rápida"}
                    </li>
                    <li>
                      {t.accountsHelper4 || "Resumo consolidado com saldo total disponível"}
                    </li>
                    <li>
                      {t.accountsHelper5 || "Card lateral com informações detalhadas da conta selecionada"}
                    </li>
                    <li>
                      {t.accountsHelper6 || "Lista de transações paginadas do mês selecionado"}
                    </li>
                    <li>
                      {t.accountsHelper7 || "Navegação por mês para visualizar histórico"}
                    </li>
                  </ul>
                  <p className="pt-2 border-t border-line-subtle">
                    {t.accountsHelper8 || "Tudo isso para facilitar o gerenciamento das suas finanças!"}
                  </p>
                </div>
                <button
                  onClick={handleCloseHelpModal}
                  className="w-full px-4 py-2.5 text-sm font-light tracking-tight text-white bg-brand-fill border border-brand rounded-md hover:opacity-80 transition-opacity"
                >
                  {t.close}
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};

export default Accounts;
