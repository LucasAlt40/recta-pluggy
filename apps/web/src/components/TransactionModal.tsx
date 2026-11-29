import { useEffect, useState, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useTransactions } from '../context/TransactionsContext';
import { useCurrencyMask } from '../hooks/useCurrencyMask';
import { useToastContext } from '../context/ToastContext';
import { useI18n } from '../context/I18nContext';
import { Transaction } from '../types';
import { createSchemas, TransactionFormData } from '../schemas';
import { CategoryType, CategoryName, getCategoriesByType, getCategoryNameFromDisplay, AccountType, TransactionType } from '../lib/enums';
import { getAvailableBalance } from '../utils/accountBalance';
import { useDefaultHousehold } from '../hooks/useDefaultHousehold';
import { useAccounts, type Account as AccountWithPersonal } from '../hooks/api/useAccounts';
import { BankTransactionModal } from './transactions/BankTransactionModal';
import {
  TransactionModalHeader,
  TransactionTypeSelector,
  TransferFormFields,
  TransactionBasicFields,
  RecurringTransactionFields,
  InstallmentsField,
  TransactionModalFooter,
  AccountField,
} from './transactions';

interface TransactionModalProps {
  transaction: Transaction | null;
  onClose: () => void;
  defaultAccountId?: string | null;
  defaultPaid?: boolean;
  readOnly?: boolean;
}

const ManualTransactionModal = ({ transaction, onClose, defaultAccountId: requestedAccountId, defaultPaid, readOnly = false }: TransactionModalProps) => {
  const { addTransaction, updateTransaction, createInstallments, accounts: contextAccounts, addRecurringTransaction, createTransfer } = useTransactions();
  const { success, error: showError } = useToastContext();
  const { t } = useI18n();
  const currencyMask = useCurrencyMask();
  const { transactionSchema } = createSchemas(t);
  const { householdId } = useDefaultHousehold();
  const { data: regularAccountsData } = useAccounts({ householdId });
  // Manual entries go only into manual accounts: Open Finance ones get every movement from the
  // bank (the API refuses the rest). Editing an existing entry keeps showing its account.
  const accounts = useMemo(() => {
    const all = (regularAccountsData?.accounts ?? contextAccounts ?? []) as Array<AccountWithPersonal & { source?: string }>;
    return all.filter((a) => a.source !== 'PLUGGY' || a.id === transaction?.accountId);
  }, [regularAccountsData, contextAccounts, transaction?.accountId]);
  // A screen may open the form on an Open Finance account: start on a manual one instead.
  const defaultAccountId = requestedAccountId && accounts.some((a) => a.id === requestedAccountId) ? requestedAccountId : undefined;

  // Estado para controlar se é recorrente
  const [isRecurring, setIsRecurring] = useState(false);
  
  // Estados para campos de recorrência
  const [recurringFrequency, setRecurringFrequency] = useState<'daily' | 'weekly' | 'biweekly' | 'monthly' | 'yearly'>('monthly');
  const [recurringStartDate, setRecurringStartDate] = useState<Date>(new Date());
  const [recurringEndDate, setRecurringEndDate] = useState<Date | undefined>(undefined);
  const [recurringNextDueDate, setRecurringNextDueDate] = useState<Date>(new Date());

  // Função para calcular próxima data de vencimento baseada na frequência
  const calculateNextDueDate = useCallback((startDate: Date, frequency: 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'yearly'): Date => {
    const date = new Date(startDate);
    switch (frequency) {
      case 'daily':
        date.setDate(date.getDate() + 1);
        return date;
      case 'weekly':
        date.setDate(date.getDate() + 7);
        return date;
      case 'biweekly':
        date.setDate(date.getDate() + 14);
        return date;
      case 'monthly':
        date.setMonth(date.getMonth() + 1);
        return date;
      case 'yearly':
        date.setFullYear(date.getFullYear() + 1);
        return date;
      default:
        date.setMonth(date.getMonth() + 1);
        return date;
    }
  }, []);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
    reset,
    setValue,
    watch,
    control,
  } = useForm<TransactionFormData>({
    resolver: zodResolver(transactionSchema),
    defaultValues: {
      description: '',
      amount: 0,
      type: TransactionType.EXPENSE,
      category: '',
      date: new Date(),
      paid: true,
      accountId: '',
      installments: 1,
      fromAccountId: '',
      toAccountId: '',
    },
  });

  const transactionDate = watch('date');
  const transactionType = watch('type');
  const transactionCategory = watch('category');
  const selectedAccountId = watch('accountId');

  // Detectar se estamos no contexto de cartões de crédito
  const isCreditCardContext = useMemo(() => {
    if (defaultAccountId) {
      const account = accounts.find(a => a.id === defaultAccountId);
      return account?.type === AccountType.CREDIT;
    }
    return false;
  }, [defaultAccountId, accounts]);

  // Verificar se a conta selecionada é cartão de crédito
  const isSelectedAccountCreditCard = useMemo(() => {
    if (selectedAccountId) {
      const account = accounts.find(a => a.id === selectedAccountId);
      return account?.type === AccountType.CREDIT;
    }
    return isCreditCardContext;
  }, [selectedAccountId, accounts, isCreditCardContext]);

  // Filtrar contas baseado no contexto. Investimentos entram (rendimento, aporte, resgate; fdbk #162),
  // mas nunca viram a conta padrão (ver fallbackAccountId).
  const availableAccounts = useMemo(() => {
    if (isCreditCardContext) {
      // Se for contexto de cartão, mostrar apenas cartões de crédito
      return accounts.filter(account => 
        account.type === AccountType.CREDIT
      );
    } else {
      // Caso contrário, todas as contas; o campo de parcelas é controlado pela conta selecionada
      return accounts;
    }
  }, [accounts, isCreditCardContext]);

  // Conta usada quando nenhuma foi escolhida: a primeira que não é investimento
  const fallbackAccountId =
    (availableAccounts.find(account => account.type !== AccountType.INVESTMENT) ?? availableAccounts[0])?.id || '';

  // Verificar se há contas disponíveis para mostrar warning
  const hasNoAccountsAvailable = availableAccounts.length === 0 && !isCreditCardContext;

  // Forçar tipo EXPENSE quando for contexto de cartão de crédito
  useEffect(() => {
    if (isCreditCardContext && transactionType !== TransactionType.EXPENSE) {
      setValue('type', TransactionType.EXPENSE, { shouldValidate: true });
    }
  }, [isCreditCardContext, transactionType, setValue]);

  // Ajustar tipo automaticamente quando categoria muda (apenas se não for cartão de crédito)
  useEffect(() => {
    if (transactionCategory && !transaction && !isCreditCardContext) {
      const categoryName = getCategoryNameFromDisplay(transactionCategory, t as unknown as Record<string, string>);
      if (categoryName) {
        const incomeCategories = getCategoriesByType(CategoryType.INCOME);
        const expectedType = incomeCategories.includes(categoryName as CategoryName) ? TransactionType.INCOME : TransactionType.EXPENSE;
        if (transactionType !== expectedType) {
          setValue('type', expectedType, { shouldValidate: true });
        }
      }
    }
  }, [transactionCategory, transactionType, transaction, setValue, t, isCreditCardContext]);

  // Limpar categoria se não for compatível com o tipo selecionado
  // No contexto de cartão de crédito, apenas despesas são permitidas
  useEffect(() => {
    if (transactionCategory && transactionType && !transaction) {
      const categoryName = getCategoryNameFromDisplay(transactionCategory, t as unknown as Record<string, string>);
      if (categoryName) {
        const incomeCategories = getCategoriesByType(CategoryType.INCOME);
        const expenseCategories = getCategoriesByType(CategoryType.EXPENSE);
        const isIncomeCategory = incomeCategories.includes(categoryName as CategoryName);
        const isExpenseCategory = expenseCategories.includes(categoryName as CategoryName);
        
        // Se for cartão de crédito, limpar categoria se for receita
        if (isCreditCardContext && isIncomeCategory) {
          setValue('category', '', { shouldValidate: true });
        } else if (!isCreditCardContext) {
          // Para outros contextos, validar normalmente
          if ((transactionType === TransactionType.INCOME && !isIncomeCategory) || 
              (transactionType === TransactionType.EXPENSE && !isExpenseCategory)) {
            setValue('category', '', { shouldValidate: true });
          }
        }
      }
    }
  }, [transactionType, transactionCategory, transaction, setValue, t, isCreditCardContext]);

  // Limpar apenas os campos do "outro" tipo ao mudar: em TRANSFER limpamos accountId/category;
  // em INCOME/EXPENSE limpamos from/to. Não limpar from/to quando é TRANSFER para não apagar
  // os valores ao abrir uma transferência para edição.
  useEffect(() => {
    if (transactionType === TransactionType.TRANSFER) {
      setValue('accountId', '', { shouldValidate: false });
      setValue('category', '', { shouldValidate: false });
    } else {
      setValue('fromAccountId', '', { shouldValidate: false });
      setValue('toAccountId', '', { shouldValidate: false });
    }
  }, [transactionType, setValue]);

  // Atualizar data de início da recorrência quando a data da transação mudar
  useEffect(() => {
    if (isRecurring && !transaction && transactionDate) {
      const date = transactionDate instanceof Date ? transactionDate : new Date(transactionDate);
      setRecurringStartDate(date);
      setRecurringNextDueDate(calculateNextDueDate(date, recurringFrequency));
    }
  }, [transactionDate, isRecurring, transaction, recurringFrequency, calculateNextDueDate]);

  // Handler para fechar com ESC e prevenir scroll do body
  useEffect(() => {
    // Prevenir scroll do body quando modal estiver aberto
    const originalStyle = window.getComputedStyle(document.body).overflow;
    document.body.style.overflow = 'hidden';
    
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleEscape);
    
    return () => {
      document.body.style.overflow = originalStyle;
      window.removeEventListener('keydown', handleEscape);
    };
  }, [onClose]);

  // Escuta eventos para definir o tipo de transação (usado pelo onboarding)
  // Não permite alteração se for contexto de cartão de crédito
  useEffect(() => {
    const handleSetTransactionType = (event: CustomEvent) => {
      // Não permitir alteração de tipo se for cartão de crédito
      if (isCreditCardContext) {
        return;
      }
      if (event.detail?.type && (event.detail.type === TransactionType.INCOME || event.detail.type === TransactionType.EXPENSE)) {
        setValue('type', event.detail.type);
      }
    };
    
    window.addEventListener('setTransactionType', handleSetTransactionType as EventListener);
    
    return () => {
      window.removeEventListener('setTransactionType', handleSetTransactionType as EventListener);
    };
  }, [setValue, isCreditCardContext]);

  useEffect(() => {
    if (transaction) {
      const amount = transaction.amount || 0;
      const tDate = transaction.date instanceof Date ? transaction.date : new Date(transaction.date);
      const accountId = transaction.accountId || '';
      
      // Se for contexto de cartão de crédito, forçar tipo EXPENSE
      // Se a transação for INCOME ou TRANSFER, não permitir edição (será bloqueada)
      const transactionType = isCreditCardContext 
        ? TransactionType.EXPENSE 
        : (transaction.type || TransactionType.EXPENSE);
      
      reset({
        description: transaction.description || '',
        amount: amount,
        type: transactionType,
        category: transaction.categoryName ?? transaction.category ?? '',
        date: tDate,
        paid: transaction.paid !== undefined ? transaction.paid : true,
        accountId: accountId,
        installments: transaction.totalInstallments || 1,
        fromAccountId: transaction.fromAccountId ?? '',
        toAccountId: transaction.toAccountId ?? '',
      });
      currencyMask.setValue(amount);
      setValue('amount', amount);
      
      // Se for cartão de crédito e a transação for INCOME ou TRANSFER, limpar categoria
      if (isCreditCardContext && (transaction.type === TransactionType.INCOME || transaction.type === TransactionType.TRANSFER)) {
        setValue('category', '', { shouldValidate: true });
      }
    } else {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const defaultDate = new Date();
      // Se a data padrão for hoje ou passado, assume como pago (a menos que defaultPaid seja fornecido)
      const isPaidDefault = defaultPaid !== undefined ? defaultPaid : defaultDate >= today;
      
      setIsRecurring(false);
      setRecurringFrequency('monthly');
      setRecurringStartDate(defaultDate);
      setRecurringEndDate(undefined);
      setRecurringNextDueDate(calculateNextDueDate(defaultDate, 'monthly'));
      
      // Selecionar primeira conta disponível se não tiver defaultAccountId
      let selectedAccountId = defaultAccountId || '';
      if (!selectedAccountId && availableAccounts.length > 0) {
        selectedAccountId = fallbackAccountId;
      }

      // Se for contexto de cartão de crédito, sempre usar EXPENSE
      const defaultType = isCreditCardContext ? TransactionType.EXPENSE : TransactionType.EXPENSE;
      
      reset({
        description: '',
        amount: 0,
        type: defaultType,
        category: '',
        date: defaultDate,
        paid: isPaidDefault,
        accountId: selectedAccountId,
        installments: 1,
        fromAccountId: '',
        toAccountId: '',
      });
      currencyMask.setValue('');
      setValue('amount', 0);
      // Garantir que a conta seja definida mesmo se não houver defaultAccountId
      if (selectedAccountId && !defaultAccountId) {
        setValue('accountId', selectedAccountId);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transaction?.id, defaultAccountId, defaultPaid, reset, setValue, availableAccounts]);

  // Transferência existente: contas, tipo e valor travados; só descrição e data mudam.
  const isEditingTransfer = !!transaction && transaction.type === TransactionType.TRANSFER;

  const onSubmit = async (data: TransactionFormData, shouldCreateNew = false) => {
    if (readOnly) {
      return; // Não permitir submit em modo read-only
    }
    try {
      // Transferência existente: só descrição e data. O backend não refaz os saldos de uma
      // transferência editada, e recriar duplicava o movimento (contas e valor ficam travados).
      if (transaction?.id && data.type === TransactionType.TRANSFER) {
        await updateTransaction(transaction.id, {
          description: data.description ?? '',
          date: data.date,
        });
        success(t.transactionUpdated);
        onClose();
        return;
      }

      // Handle transfers separately
      if (data.type === TransactionType.TRANSFER) {
        if (!data.fromAccountId || !data.toAccountId) {
          showError(t.fromAccountRequired);
          return;
        }
        if (data.fromAccountId === data.toAccountId) {
          showError(t.sameAccountError);
          return;
        }
        
        // Validar saldo disponível na conta de origem e buscar nomes das contas
        const fromAccount = accounts.find(a => a.id === data.fromAccountId);
        const toAccount = accounts.find(a => a.id === data.toAccountId);
        
        if (fromAccount) {
          const availableBalance = getAvailableBalance(fromAccount);
          if (data.amount > availableBalance) {
            showError(t.insufficientAvailableBalance);
            return;
          }
        }
        
        // Se não houver descrição, criar automaticamente: "Banco origem → Banco destino"
        const fromAccountName = fromAccount?.name || t.fromAccountDefault;
        const toAccountName = toAccount?.name || t.toAccountDefault;
        const transferDescription = data.description || `${fromAccountName} → ${toAccountName}`;
        
        await createTransfer({
          fromAccountId: data.fromAccountId,
          toAccountId: data.toAccountId,
          amount: data.amount,
          description: transferDescription,
          date: data.date,
        });
        success(t.transferCreated);
        if (!shouldCreateNew) {
          onClose();
        } else {
          // Reset form for new transaction (transfer)
          const defaultDate = new Date();
          setIsRecurring(false);
          setRecurringFrequency('monthly');
          setRecurringStartDate(defaultDate);
          setRecurringEndDate(undefined);
          setRecurringNextDueDate(calculateNextDueDate(defaultDate, 'monthly'));
          reset({
            description: '',
            amount: 0,
            type: TransactionType.TRANSFER,
            category: '',
            date: defaultDate,
            paid: true,
            accountId: '',
            fromAccountId: '',
            toAccountId: '',
            installments: 1,
          });
          currencyMask.setValue('');
          setValue('amount', 0);
          setValue('fromAccountId', '');
          setValue('toAccountId', '');
        }
        return;
      }

      // Validar que há uma conta selecionada para transações INCOME/EXPENSE
      if (!data.accountId || data.accountId === '') {
        showError(t.accountOrCardRequired);
        return;
      }

      {
        // Validar saldo disponível para despesas pagas
        if (data.type === TransactionType.EXPENSE && data.paid && data.accountId) {
          const account = accounts.find(a => a.id === data.accountId);
          if (account) {
            // Não validar saldo para cartões de crédito (eles têm limite, não saldo)
            const isCreditCard = account.type === AccountType.CREDIT;
            if (!isCreditCard) {
              const availableBalance = getAvailableBalance(account);
              if (data.amount > availableBalance) {
                showError(t.insufficientAvailableBalance);
                return;
              }
            }
          }
        }
      }

      const transactionData = {
        description: data.description || '', // Garantir que seja string, não undefined
        amount: data.amount,
        type: data.type,
        category: data.category || undefined,
        date: data.date,
        // Credit card purchases always settle the limit immediately — never
        // mark them as pending, otherwise the "Atrasado" tag triggers even
        // when the purchase date falls inside the invoice period.
        paid: isCreditCardContext ? true : data.paid,
        accountId: data.accountId || undefined,
      };

      if (transaction) {
        if (transaction.id) {
          await updateTransaction(transaction.id, transactionData);
          success(t.transactionUpdated);
        }
        if (!shouldCreateNew) {
          onClose();
        }
      } else if (isRecurring) {
        // Criar transação recorrente
        await addRecurringTransaction({
          ...transactionData,
          category: transactionData.category || '', // Garantir que category seja string
          frequency: recurringFrequency,
          startDate: recurringStartDate,
          endDate: recurringEndDate,
          nextDueDate: recurringNextDueDate,
          isActive: true,
        });
        success(t.transactionCreated);
        if (!shouldCreateNew) {
          onClose();
        } else {
          // Reset form for new recurring transaction
          const defaultDate = new Date();
          setIsRecurring(false);
          setRecurringFrequency('monthly');
          setRecurringStartDate(defaultDate);
          setRecurringEndDate(undefined);
          setRecurringNextDueDate(calculateNextDueDate(defaultDate, 'monthly'));
          let selectedAccountId = defaultAccountId || '';
          if (!selectedAccountId && availableAccounts.length > 0) {
            selectedAccountId = fallbackAccountId;
          }
          reset({
            description: '',
            amount: 0,
            type: isCreditCardContext ? TransactionType.EXPENSE : TransactionType.EXPENSE,
            category: '',
            date: defaultDate,
            paid: defaultDate >= new Date(new Date().setHours(0, 0, 0, 0)),
            accountId: selectedAccountId,
            fromAccountId: '',
            toAccountId: '',
            installments: 1,
          });
          currencyMask.setValue('');
          setValue('amount', 0);
        }
      } else if (data.installments > 1 && (data.type === TransactionType.INCOME || data.type === TransactionType.EXPENSE)) {
        // Criar parcelas (não permitido para transferências)
        await createInstallments(transactionData, data.installments);
        success(t.installmentsCreated);
        if (!shouldCreateNew) {
          onClose();
        } else {
          // Reset form for new installment transaction
          const defaultDate = new Date();
          setIsRecurring(false);
          setRecurringFrequency('monthly');
          setRecurringStartDate(defaultDate);
          setRecurringEndDate(undefined);
          setRecurringNextDueDate(calculateNextDueDate(defaultDate, 'monthly'));
          let selectedAccountId = defaultAccountId || '';
          if (!selectedAccountId && availableAccounts.length > 0) {
            selectedAccountId = fallbackAccountId;
          }
          const defaultType = isCreditCardContext ? TransactionType.EXPENSE : TransactionType.EXPENSE;
          reset({
            description: '',
            amount: 0,
            type: defaultType,
            category: '',
            date: defaultDate,
            paid: defaultDate >= new Date(new Date().setHours(0, 0, 0, 0)),
            accountId: selectedAccountId,
            fromAccountId: '',
            toAccountId: '',
            installments: 1,
          });
          currencyMask.setValue('');
          setValue('amount', 0);
        }
      } else {
        // Criar transação simples
        await addTransaction(transactionData);
        success(t.transactionCreated);
        if (!shouldCreateNew) {
          onClose();
        } else {
          // Reset form for new transaction
          const defaultDate = new Date();
          setIsRecurring(false);
          setRecurringFrequency('monthly');
          setRecurringStartDate(defaultDate);
          setRecurringEndDate(undefined);
          setRecurringNextDueDate(calculateNextDueDate(defaultDate, 'monthly'));
          let selectedAccountId = defaultAccountId || '';
          if (!selectedAccountId && availableAccounts.length > 0) {
            selectedAccountId = fallbackAccountId;
          }
          const defaultType = isCreditCardContext ? TransactionType.EXPENSE : TransactionType.EXPENSE;
          reset({
            description: '',
            amount: 0,
            type: defaultType,
            category: '',
            date: defaultDate,
            paid: defaultDate >= new Date(new Date().setHours(0, 0, 0, 0)),
            accountId: selectedAccountId,
            fromAccountId: '',
            toAccountId: '',
            installments: 1,
          });
          currencyMask.setValue('');
          setValue('amount', 0);
        }
      }
    } catch (err: unknown) {
      const errorMessage = err instanceof Error ? err.message : t.error;
      showError(errorMessage);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[60] overflow-y-auto">
      {/* Backdrop */}
      <div 
        className="fixed inset-0 bg-black/40 backdrop-blur-[2px] animate-modal-backdrop" 
        onClick={onClose}
        aria-hidden="true"
      />
      
      {/* Scrollable Container */}
      <div className="flex min-h-full items-end sm:items-center justify-center sm:p-4">
        <div className="relative w-full sm:w-[450px] max-w-lg p-6 bg-surface-elevated max-h-[90vh] overflow-y-auto min-w-0 rounded-t-[28px] sm:rounded-2xl shadow-floating ring-1 ring-line-subtle animate-modal-panel">
          <TransactionModalHeader
            title={readOnly ? t.viewDetails : (transaction ? t.editTransaction : t.newTransaction)}
            onClose={onClose}
            readOnly={readOnly}
          />

          <form onSubmit={handleSubmit((data) => onSubmit(data, false))} className="space-y-4 min-w-0">
            {!isCreditCardContext && (
              <TransactionTypeSelector
                control={control}
                errors={errors}
                accounts={accounts}
                disabled={readOnly || isEditingTransfer}
              />
            )}

            {transactionType === TransactionType.TRANSFER && (
              <TransferFormFields
                control={control}
                watch={watch}
                setValue={setValue}
                errors={errors}
                accounts={accounts}
                disabled={readOnly || isEditingTransfer}
              />
            )}
            {isEditingTransfer && !readOnly && (
              <p className="text-xs font-light text-content-tertiary">{t.transferEditHint}</p>
            )}

            <TransactionBasicFields
              control={control}
              register={register}
              watch={watch}
              setValue={setValue}
              errors={errors}
              transactionType={transactionType}
              accounts={accounts}
              currencyMask={currencyMask}
              isCreditCardContext={isCreditCardContext}
              disabled={readOnly}
              amountLocked={isEditingTransfer}
              householdId={householdId ?? undefined}
            />

            {transactionType !== TransactionType.TRANSFER && (
              <AccountField
                control={control}
                watch={watch}
                errors={errors}
                availableAccounts={availableAccounts as AccountWithPersonal[]}
                isCreditCardContext={isCreditCardContext}
                hasNoAccountsAvailable={hasNoAccountsAvailable}
                disabled={readOnly}
              />
            )}

            {!transaction && transactionType !== TransactionType.TRANSFER && isSelectedAccountCreditCard && (
              <>
                <InstallmentsField
                  register={register}
                  errors={errors}
                  disabled={readOnly}
                />

                <div className="flex items-center">
                  <input
                    type="checkbox"
                    id="isRecurring"
                    checked={isRecurring}
                    onChange={(e) => {
                      if (!readOnly) {
                        setIsRecurring(e.target.checked);
                        if (e.target.checked) {
                          const selectedDate = watch('date') || new Date();
                          setRecurringStartDate(selectedDate);
                          setRecurringNextDueDate(calculateNextDueDate(selectedDate, recurringFrequency));
                        }
                      }
                    }}
                    disabled={readOnly}
                    className={`h-4 w-4 text-primary-600 focus:ring-primary-500 border-gray-300 rounded ${readOnly ? 'cursor-not-allowed opacity-60' : ''}`}
                  />
                  <label htmlFor="isRecurring" className="ml-2 block text-sm text-content cursor-pointer">
                    {t.recurring}
                  </label>
                </div>

                <RecurringTransactionFields
                  isRecurring={isRecurring}
                  frequency={recurringFrequency}
                  startDate={recurringStartDate}
                  endDate={recurringEndDate}
                  nextDueDate={recurringNextDueDate}
                  onFrequencyChange={(freq) => {
                    setRecurringFrequency(freq);
                  }}
                  onStartDateChange={(date) => {
                    setRecurringStartDate(date);
                  }}
                  onEndDateChange={(date) => setRecurringEndDate(date)}
                  onNextDueDateChange={(date) => setRecurringNextDueDate(date)}
                  disabled={readOnly}
                />
              </>
            )}

            <TransactionModalFooter
              readOnly={readOnly}
              onClose={onClose}
              isSubmitting={isSubmitting}
              hasErrors={false}
              isUpdate={!!transaction}
              onSaveAndCreateNew={!transaction ? () => {
                handleSubmit((data) => onSubmit(data, true))();
              } : undefined}
            />
          </form>
        </div>
      </div>
    </div>,
    document.body
  );
};

/** Transactions from the bank get their own editor (amount/date are the bank's); the rest, the manual form. */
const TransactionModal = (props: TransactionModalProps) =>
  props.transaction?.source === 'PLUGGY' ? (
    <BankTransactionModal transaction={props.transaction} onClose={props.onClose} readOnly={props.readOnly} />
  ) : (
    <ManualTransactionModal {...props} />
  );

export default TransactionModal;
