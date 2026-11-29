import { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useTransactions } from '../context/TransactionsContext';
import { useI18n } from '../context/I18nContext';
import { useToastContext } from '../context/ToastContext';
import { useCurrency } from '../context/CurrencyContext';
import { useCurrencyMask } from '../hooks/useCurrencyMask';
import { createSchemas, AccountFormData } from '../schemas';
import { Account } from '../types';
import { AccountType } from '../lib/enums';
import { getAccountTypeLabel } from '../constants/accountTypes';
import {
  AccountModalHeader,
  AccountBasicFields,
  CreditCardFields,
  AccountModalFooter,
} from './accounts';

interface AccountModalProps {
  account: Account | null;
  onClose: () => void;
  defaultType?: AccountType;
}

export const AccountModal = ({ account, onClose, defaultType = AccountType.CHECKING }: AccountModalProps) => {
  const { addAccount, updateAccount, accounts } = useTransactions();
  const { t } = useI18n();
  const { baseCurrency } = useCurrency();
  const { success, error: showError } = useToastContext();
  const { accountSchema } = createSchemas(t);
  const currencyMask = useCurrencyMask();
  const creditLimitMask = useCurrencyMask();
  const [isLoading, setIsLoading] = useState<boolean>(false);
  
  // Filtrar contas bancárias para vincular (excluir cartões de crédito e investimentos)
  const bankAccountsForLinking = useMemo(() => {
    return accounts.filter(acc => 
      acc.id !== account?.id && // Não pode vincular a si mesmo
      acc.type !== AccountType.CREDIT && 
      acc.type !== AccountType.INVESTMENT
    );
  }, [accounts, account?.id]);

  // Account type options with i18n
  const accountTypeOptions = useMemo(() => {
    return Object.values(AccountType).map(type => ({
      value: type,
      label: getAccountTypeLabel(type, t as unknown as Record<string, string>),
    }));
  }, [t]);

  const form = useForm<AccountFormData>({
    resolver: zodResolver(accountSchema),
    defaultValues: {
      name: '',
      type: defaultType,
      balance: 0,
      color: '#3b82f6',
      creditLimit: undefined,
      dueDay: undefined,
      closingDay: undefined,
      linkedAccountId: undefined,
    },
  });

  const { handleSubmit, reset, setValue, watch, register } = form;
  const { errors: _errors, isSubmitting } = form.formState;

  useEffect(() => {
    if (account) {
      reset({
        name: account.name,
        type: account.type as AccountType, // Ensure it's the enum value
        balance: account.balance,
        color: account.color,
        creditLimit: account.creditLimit || undefined,
        dueDay: account.dueDay || undefined,
        closingDay: account.closingDay || undefined,
        linkedAccountId: account.linkedAccountId || undefined,
      });
      currencyMask.setValue(account.balance || 0);
      creditLimitMask.setValue(account.creditLimit || 0);
    } else {
      reset({
        name: '',
        type: defaultType,
        balance: 0,
        color: '#3b82f6',
        creditLimit: undefined,
        dueDay: undefined,
        closingDay: undefined,
        linkedAccountId: undefined,
      });
      currencyMask.setValue(0);
      creditLimitMask.setValue(0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account?.id, defaultType, reset]);

  const onSubmit = async (data: AccountFormData) => {
    if (isLoading) {
      return; // Prevenir múltiplos submits
    }
    
    setIsLoading(true);
    
    try {
      // Preparar dados da conta
      // Na edição, só enviamos nome, cor, closingDay e linkedAccountId (tipo não pode ser alterado)
      const accountData = account?.id
        ? {
            name: data.name,
            color: data.color,
            // Campos específicos de cartão de crédito podem ser editados
            ...(account.type === AccountType.CREDIT && {
              closingDay: data.closingDay,
              linkedAccountId: data.linkedAccountId || null,
            }),
            // Não enviar type, balance, creditLimit ou dueDay na edição
          }
        : {
            name: data.name,
            type: data.type as AccountType,
            color: data.color,
            balance: data.balance || 0,
            // Incluir campos específicos de cartão de crédito
            ...(data.type === AccountType.CREDIT && {
              creditLimit: data.creditLimit,
              dueDay: data.dueDay,
              closingDay: data.closingDay,
              linkedAccountId: data.linkedAccountId || undefined,
            }),
          };
          
          // Se linkedAccountId foi fornecido, herdar a cor do banco vinculado
          if (data.type === AccountType.CREDIT && data.linkedAccountId && !data.color) {
            const linkedAccount = bankAccountsForLinking.find(acc => acc.id === data.linkedAccountId);
            if (linkedAccount?.color) {
              accountData.color = linkedAccount.color;
            }
          }

      if (account?.id) {
        // Na edição, não enviamos balance (usa Partial)
        await updateAccount(account.id, accountData as Partial<Account>);

        success(t.accountUpdated);
        onClose();
      } else {
        // Na criação, balance é obrigatório
        await addAccount(accountData as Omit<Account, 'id' | 'userId'>);
        success(t.accountCreated);
        // Nota: Para compartilhar após criação, o usuário precisa editar a conta depois
        onClose();
      }
    } catch (err: unknown) {
      const errorMessage = err instanceof Error ? err.message : t.errorSavingAccount;
      showError(errorMessage);
      // Não fechar o modal em caso de erro para o usuário poder corrigir
    } finally {
      setIsLoading(false);
    }
  };

  // Handler para fechar com ESC e prevenir scroll do body
  useEffect(() => {
    const originalStyle = window.getComputedStyle(document.body).overflow;
    document.body.style.overflow = 'hidden';
    
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleEscape);
    
    return () => {
      document.body.style.overflow = originalStyle;
      window.removeEventListener('keydown', handleEscape);
    };
  }, [onClose]);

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
        {/* Modal Card */}
        <div className="relative w-full sm:w-96 max-w-md p-6 bg-surface-elevated rounded-t-[28px] sm:rounded-2xl shadow-floating ring-1 ring-line-subtle animate-modal-panel">
          <AccountModalHeader isEditing={!!account} onClose={onClose} />

          <form onSubmit={handleSubmit(
            (data) => {
              onSubmit(data);
            },
            (errors) => {
              // Mostrar primeiro erro encontrado
              const firstError = Object.values(errors)[0];
              if (firstError) {
                showError(firstError.message || t.formValidationError);
              }
            }
          )} className="space-y-4">
            <AccountBasicFields
              account={account}
              form={form}
              currencyMask={currencyMask}
              accountTypeOptions={accountTypeOptions}
              defaultType={defaultType}
              baseCurrency={baseCurrency || 'BRL'}
              setValue={setValue}
            />

            {/* Campos de cartão de crédito */}
            {(!account && watch('type') === AccountType.CREDIT) || (account?.type === AccountType.CREDIT) ? (
              <CreditCardFields
                account={account}
                form={form}
                creditLimitMask={creditLimitMask}
                bankAccountsForLinking={bankAccountsForLinking}
                setValue={setValue}
                isCreation={!account}
              />
            ) : null}

            {/* Campo de cor */}
            <div>
              <label className="block text-sm font-medium text-content-secondary mb-1">
                {t.color}
              </label>
              <input
                type="color"
                {...register('color')}
                className="block w-full h-10 p-1 border border-line rounded-md bg-surface-elevated"
              />
            </div>

            <AccountModalFooter
              isEditing={!!account}
              isLoading={isSubmitting || isLoading}
              onCancel={onClose}
            />
          </form>
        </div>
      </div>
    </div>,
    document.body
  );
};

