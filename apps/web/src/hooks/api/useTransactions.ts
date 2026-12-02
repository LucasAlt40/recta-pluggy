import { useQuery, useQueries, useMutation, useQueryClient } from '@tanstack/react-query';
import { useWho, whoParam } from '../../context/WhoContext';
import { useState, useEffect } from 'react';
import { apiClient } from '../../utils/api';
import { CategoryType, CategoryName } from '../../lib/enums';
import { formatDateForAPI } from '../../utils/format';
import { useAuth } from '../../context/AuthContext';
import { useToastContext } from '../../context/ToastContext';

export interface TransactionSplit {
  id: string;
  transactionId: string;
  userId: string;
  amount: number;
  paid: boolean;
  paidAt?: string | null;
  createdAt: string;
  updatedAt: string;
  user: {
    id: string;
    email: string;
    displayName?: string | null;
  };
}

export interface Transaction {
  id: string;
  householdId: string;
  type?: 'INCOME' | 'EXPENSE' | 'TRANSFER' | 'ALLOCATION'; // Transaction type from backend
  description: string;
  amount: number;
  categoryName?: CategoryName; // Optional for TRANSFER/ALLOCATION
  accountId?: string; // Optional for TRANSFER
  fromAccountId?: string; // For TRANSFER
  toAccountId?: string; // For TRANSFER
  relatedEntityId?: string; // For ALLOCATION (credit card ID)
  date: string;
  paid: boolean;
  isSplit?: boolean; // Indicates if transaction is split between members
  splits?: TransactionSplit[]; // Array of splits when isSplit is true
  recurringTransactionId?: string;
  installmentId?: string;
  installmentNumber?: number;
  totalInstallments?: number;
  isBillPayment?: boolean;
  nature?: string;
  source?: string;
  signedAmount?: number;
  isFamily?: boolean;
  /** Why the category is what it is: BANK (bank mapping), RULE, USER (owner edit), PURCHASE (refund). */
  categorySource?: 'BANK' | 'RULE' | 'USER' | 'PURCHASE' | 'MANUAL' | null;
  ruleId?: string | null;
  displayName?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TransactionSummary {
  income: number; // Backend retorna 'income', não 'totalIncome'
  expenses: number; // Backend retorna 'expenses', não 'totalExpense'
  balance: number;
  transactionCount: number; // Backend retorna 'transactionCount'
  // Campos calculados no frontend para compatibilidade
  totalIncome?: number;
  totalExpense?: number;
  period?: {
    start: string;
    end: string;
  };
}

export interface SpendingByCategory {
  categoryName: CategoryName;
  categoryColor?: string;
  total: number;
  count: number;
}

export interface ListTransactionsParams {
  householdId?: string;
  /** Mine / family / pending (Transações › Mostrar). */
  show?: 'mine' | 'family' | 'pending' | 'ignored';
  cursor?: string;
  limit?: number;
  startDate?: Date | string;
  endDate?: Date | string;
  month?: string; // YYYY-MM format
  type?: CategoryType;
  categoryName?: CategoryName;
  /** Comma separated categoryNames; a transaction matches any of them (fdbk #123). */
  categoryNames?: string;
  accountId?: string;
  search?: string;
}

export interface TransactionSummaryParams {
  householdId?: string;
  startDate?: Date | string;
  endDate?: Date | string;
  month?: string; // YYYY-MM format
  type?: CategoryType;
}

export interface PaginatedTransactionsResponse {
  data: Transaction[];
  pagination: {
    nextCursor: string | null;
    hasMore: boolean;
    total?: number;
  };
}

/**
 * List transactions with cursor-based pagination
 */
export function useTransactions(params: ListTransactionsParams) {
  const { currentUser } = useAuth();
  const isAuthenticated = !!currentUser;
  
  return useQuery({
    queryKey: ['transactions', 'list', params],
    enabled: isAuthenticated && !!params.householdId, // Only fetch when authenticated and householdId is available
    refetchOnMount: true, // Refetch quando a página é montada (pode ter novas transações do cronjob)
    refetchOnWindowFocus: false, // Não refetch ao focar na janela (evitar refetches desnecessários)
    staleTime: 0, // Sempre considerar stale para garantir refetch após mutações ou cronjob
    queryFn: async () => {
      // Convert dates to YYYY-MM-DD format using local time (not UTC) to avoid timezone issues
      const queryParams: Record<string, unknown> = {
        ...params,
        startDate: params.startDate ? formatDateForAPI(params.startDate) : params.startDate,
        endDate: params.endDate ? formatDateForAPI(params.endDate) : params.endDate,
      };
      
      // Remove undefined values
      Object.keys(queryParams).forEach(key => {
        if (queryParams[key] === undefined) {
          delete queryParams[key];
        }
      });

      const response = await apiClient.get<any>('/transactions', queryParams);
      // Backend returns { success: true, data: [...], pagination: {...} }
      // But ApiResponse type doesn't include pagination, so we need to access it directly
      const pagination = (response as any).pagination;
      
      // We need to return { data: [...], pagination: {...} }
      if (response.success && response.data) {
        return {
          data: response.data,
          pagination: pagination || {
            nextCursor: null,
            hasMore: false,
          },
        } as PaginatedTransactionsResponse;
      }
      // Fallback: if response is already in the correct format
      return response as unknown as PaginatedTransactionsResponse;
    },
  });
}

/**
 * Load more transactions (for infinite scroll or load more button)
 */
export function useLoadMoreTransactions() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (params: ListTransactionsParams & { cursor: string }) => {
      // Convert dates to YYYY-MM-DD format using local time (not UTC) to avoid timezone issues
      const queryParams: Record<string, unknown> = {
        ...params,
        startDate: params.startDate ? formatDateForAPI(params.startDate) : params.startDate,
        endDate: params.endDate ? formatDateForAPI(params.endDate) : params.endDate,
      };
      
      Object.keys(queryParams).forEach(key => {
        if (queryParams[key] === undefined) {
          delete queryParams[key];
        }
      });

      const response = await apiClient.get<any>('/transactions', queryParams);
      // Backend returns { success: true, data: [...], pagination: {...} }
      // But ApiResponse type doesn't include pagination, so we need to access it directly
      const pagination = (response as any).pagination;
      
      // We need to return { data: [...], pagination: {...} }
      if (response.success && response.data) {
        return {
          data: response.data,
          pagination: pagination || {
            nextCursor: null,
            hasMore: false,
          },
        } as PaginatedTransactionsResponse;
      }
      // Fallback: if response is already in the correct format
      return response as unknown as PaginatedTransactionsResponse;
    },
    onSuccess: (newData, variables) => {
      // Append new data to existing cache
      // Build query key without cursor to match the original query
      const { cursor: _cursor, ...queryParamsWithoutCursor } = variables;
      
      // Find all matching queries and update them
      // This handles the case where Date objects might not match exactly
      const queryCache = queryClient.getQueryCache();
      const allListQueries = queryCache.findAll({
        queryKey: ['transactions', 'list'],
        exact: false,
      });
      
      let updated = false;
      for (const query of allListQueries) {
        const queryParams = query.queryKey[2] as ListTransactionsParams | undefined;
        if (!queryParams) continue;
        
        // Check if params match (excluding cursor)
        const paramsMatch = 
          queryParams.householdId === queryParamsWithoutCursor.householdId &&
          queryParams.limit === queryParamsWithoutCursor.limit &&
          queryParams.search === queryParamsWithoutCursor.search &&
          queryParams.type === queryParamsWithoutCursor.type &&
          queryParams.categoryName === queryParamsWithoutCursor.categoryName &&
          queryParams.categoryNames === queryParamsWithoutCursor.categoryNames &&
          queryParams.accountId === queryParamsWithoutCursor.accountId &&
          // Compare dates by converting to ISO strings
          (!queryParams.startDate || !queryParamsWithoutCursor.startDate || 
           new Date(queryParams.startDate).toISOString().split('T')[0] === 
           new Date(queryParamsWithoutCursor.startDate).toISOString().split('T')[0]) &&
          (!queryParams.endDate || !queryParamsWithoutCursor.endDate || 
           new Date(queryParams.endDate).toISOString().split('T')[0] === 
           new Date(queryParamsWithoutCursor.endDate).toISOString().split('T')[0]);
        
        if (paramsMatch) {
          const oldData = query.state.data as PaginatedTransactionsResponse | undefined;
          if (oldData) {
            const updatedData: PaginatedTransactionsResponse = {
              data: [...oldData.data, ...newData.data],
              pagination: newData.pagination,
            };
            queryClient.setQueryData(query.queryKey, updatedData);
            updated = true;
          }
        }
      }
      
      if (!updated) {
        // Fallback: try to update directly
        queryClient.setQueryData<PaginatedTransactionsResponse>(
          ['transactions', 'list', queryParamsWithoutCursor],
          (oldData) => {
            if (!oldData) return newData;
            return {
              data: [...oldData.data, ...newData.data],
              pagination: newData.pagination,
            };
          }
        );
      }
    },
  });
}

/**
 * Fetch all transactions for a date range using automatic pagination
 * This hook automatically loads all pages until all transactions are fetched
 */
export function useAllTransactions(params: ListTransactionsParams) {
  const { currentUser } = useAuth();
  const isAuthenticated = !!currentUser;
  const [allTransactions, setAllTransactions] = useState<Transaction[]>([]);
  const key = JSON.stringify(params);

  // Fetches every page directly (500 per page, the server's maximum) and publishes the list only
  // when it is complete. It must not go through the list cache: merging pages there made the
  // first page grow while the loop also appended them, so totals came out doubled while loading.
  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    (async () => {
      const byId = new Map<string, Transaction>();
      let cursor: string | undefined;
      for (let page = 0; page < 200; page++) {
        const query: Record<string, unknown> = {
          ...params,
          startDate: params.startDate ? formatDateForAPI(params.startDate) : undefined,
          endDate: params.endDate ? formatDateForAPI(params.endDate) : undefined,
          limit: 500,
          ...(cursor ? { cursor } : {}),
        };
        Object.keys(query).forEach((k) => query[k] === undefined && delete query[k]);
        const res = (await apiClient.get<Transaction[]>('/transactions', query)) as unknown as PaginatedTransactionsResponse;
        for (const t of res.data ?? []) byId.set(t.id, t);
        cursor = res.pagination?.hasMore ? res.pagination?.nextCursor ?? undefined : undefined;
        if (!cursor || cancelled) break;
      }
      if (!cancelled) setAllTransactions([...byId.values()]);
    })().catch((error) => console.error('Error loading transactions:', error));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, isAuthenticated]);

  return allTransactions;
}

/**
 * Get transaction by ID
 */
export function useTransaction(transactionId: string) {
  return useQuery({
    queryKey: ['transactions', transactionId],
    queryFn: async () => {
      const response = await apiClient.get<Transaction>(`/transactions/${transactionId}`);
      return response.data!;
    },
    enabled: !!transactionId,
  });
}

/**
 * Get transaction summary
 */
export function useTransactionSummary(params: TransactionSummaryParams) {
  const { currentUser } = useAuth();
  const isAuthenticated = !!currentUser;
  
  return useQuery({
    queryKey: ['transactions', 'summary', params],
    enabled: isAuthenticated && !!params.householdId && (!!params.startDate || !!params.endDate || !!params.month), // Permite usar month ou startDate/endDate
    queryFn: async () => {
      // Convert dates to YYYY-MM-DD format using local time (not UTC) to avoid timezone issues
      const queryParams: Record<string, unknown> = {
        householdId: params.householdId,
        ...(params.month && { month: params.month }),
        ...(params.startDate && { startDate: formatDateForAPI(params.startDate) }),
        ...(params.endDate && { endDate: formatDateForAPI(params.endDate) }),
      };
      
      const response = await apiClient.get<{ income: number; expenses: number; balance: number; transactionCount: number }>('/transactions/summary', queryParams);
      const backendSummary = response.data!;
      
      // Mapear resposta do backend para formato esperado pelo frontend
      return {
        income: backendSummary.income,
        expenses: backendSummary.expenses,
        balance: backendSummary.balance,
        transactionCount: backendSummary.transactionCount,
        // Campos calculados para compatibilidade
        totalIncome: backendSummary.income,
        totalExpense: backendSummary.expenses,
        period: {
          start: params.startDate ? formatDateForAPI(params.startDate) : (params.month ? `${params.month}-01` : ''),
          end: params.endDate ? formatDateForAPI(params.endDate) : (params.month ? `${params.month}-31` : ''),
        },
      } as TransactionSummary;
    },
  });
}

/**
 * Monthly recap data
 */
export interface MonthlyRecap {
  month: string;
  summary: {
    income: number;
    expenses: number;
    balance: number;
    transactionCount: number;
  };
  comparison: {
    incomeChange: number;
    expenseChange: number;
    balanceChange: number;
    prevIncome: number;
    prevExpenses: number;
    prevBalance: number;
  };
  topCategory: {
    categoryName: string;
    categoryDisplayName: string;
    total: number;
    count: number;
    color: string;
  } | null;
  largestExpense: {
    amount: number;
    description: string;
    categoryName: string | null;
    date: string;
  } | null;
  categoryBreakdown: Array<{
    categoryName: string;
    categoryDisplayName: string;
    total: number;
    count: number;
    color: string;
  }>;
}

export interface MonthlyRecapParams {
  householdId?: string;
  month?: string;
}

/**
 * Get monthly recap
 */
export function useMonthlyRecap(params: MonthlyRecapParams) {
  const { currentUser } = useAuth();
  const isAuthenticated = !!currentUser;
  
  return useQuery({
    queryKey: ['transactions', 'monthly-recap', params],
    enabled: isAuthenticated && !!params.householdId,
    queryFn: async () => {
      const queryParams: Record<string, unknown> = {
        ...(params.householdId && { householdId: params.householdId }),
        ...(params.month && { month: params.month }),
      };
      
      const response = await apiClient.get<MonthlyRecap>('/transactions/monthly-recap', queryParams);
      return response.data!;
    },
  });
}

/**
 * Get spending by category
 */
export function useSpendingByCategory(params: TransactionSummaryParams) {
  const { currentUser } = useAuth();
  const isAuthenticated = !!currentUser;
  
  return useQuery({
    queryKey: ['transactions', 'by-category', params],
    enabled: isAuthenticated && !!params.householdId && !!params.startDate && !!params.endDate, // Only fetch when authenticated and all params are available
    queryFn: async () => {
      // Convert dates to YYYY-MM-DD format using local time (not UTC) to avoid timezone issues
      const queryParams: Record<string, unknown> = {
        ...params,
        startDate: params.startDate ? formatDateForAPI(params.startDate) : params.startDate,
        endDate: params.endDate ? formatDateForAPI(params.endDate) : params.endDate,
      };
      const response = await apiClient.get<SpendingByCategory[]>('/transactions/by-category', queryParams);
      return response.data!;
    },
  });
}

/**
 * Create transaction mutation
 */
export function useCreateTransaction() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (data: {
      householdId?: string; // Optional - backend will create personal household if not provided
      description?: string;
      amount: number;
      categoryName: CategoryName;
      accountId?: string; // Optional - required for INCOME/EXPENSE, not for TRANSFER/ALLOCATION
      date: string;
      paid?: boolean;
      isSplit?: boolean; // Indicates if transaction is split between members
      splits?: Array<{ userId: string; amount: number }>; // Array of splits when isSplit is true
      recurringTransactionId?: string;
      installmentId?: string;
      installmentNumber?: number;
      totalInstallments?: number;
    }) => {
      const response = await apiClient.post<Transaction>('/transactions', data);
      return response.data!;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['transactions', 'summary'] });
      queryClient.invalidateQueries({ queryKey: ['transactions', 'by-category'] });
      queryClient.invalidateQueries({ queryKey: ['transactions', 'heatmap'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] }); // Invalidate all dashboard data
      queryClient.invalidateQueries({ queryKey: ['budgets', 'summary'] });
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
      // Invalidate auth/me to refresh household list
      queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
    },
  });
}

/**
 * Update transaction mutation
 */
export function useUpdateTransaction() {
  const queryClient = useQueryClient();
  const { info } = useToastContext();

  return useMutation({
    mutationFn: async ({ id, ...data }: { id: string } & Partial<Transaction>) => {
      const response = await apiClient.patch<Transaction>(`/transactions/${id}`, data);
      // Same merchant corrected to the same category twice → the API learned a rule.
      const learned = (response as { learnedRule?: { pattern: string } | null }).learnedRule;
      if (learned) {
        info(`Regra aprendida: "${learned.pattern}" vai receber essa categoria daqui pra frente (veja em Regras)`);
        queryClient.invalidateQueries({ queryKey: ['rules'] });
      }
      return response.data!;
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['transactions', variables.id] });
      queryClient.invalidateQueries({ queryKey: ['transactions', 'summary'] });
      queryClient.invalidateQueries({ queryKey: ['transactions', 'by-category'] });
      queryClient.invalidateQueries({ queryKey: ['transactions', 'heatmap'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] }); // Invalidate all dashboard data
      queryClient.invalidateQueries({ queryKey: ['budgets', 'summary'] });
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
    },
  });
}

/**
 * Delete transaction mutation
 */
export function useDeleteTransaction() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (transactionId: string) => {
      await apiClient.delete(`/transactions/${transactionId}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['transactions', 'summary'] });
      queryClient.invalidateQueries({ queryKey: ['transactions', 'by-category'] });
      queryClient.invalidateQueries({ queryKey: ['transactions', 'heatmap'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] }); // Invalidate all dashboard data
      queryClient.invalidateQueries({ queryKey: ['budgets', 'summary'] });
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
    },
  });
}

/**
 * Batch create transactions mutation
 */
export function useBatchCreateTransactions() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (data: {
      householdId?: string; // Optional - backend will create personal household if not provided
      transactions: Array<{
        description?: string;
        amount: number;
        categoryName: CategoryName | string;
        accountId: string;
        date: string;
        paid?: boolean;
        installmentId?: string;
        installmentNumber?: number;
        totalInstallments?: number;
      }>;
    }) => {
      const response = await apiClient.post<{ created: number; transactions: Transaction[] }>('/transactions/batch', data);
      return response.data!;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['transactions', 'summary'] });
      queryClient.invalidateQueries({ queryKey: ['transactions', 'heatmap'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] }); // Invalidate all dashboard data
      queryClient.invalidateQueries({ queryKey: ['budgets', 'summary'] });
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
      // Invalidate auth/me to refresh household list
      queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
    },
  });
}

/**
 * Batch delete transactions mutation
 */
export function useBatchDeleteTransactions() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (data: {
      householdId: string;
      transactionIds: string[];
    }) => {
      const response = await apiClient.delete<{ deleted: number }>('/transactions/batch', data);
      return response.data!;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['transactions', 'summary'] });
      queryClient.invalidateQueries({ queryKey: ['transactions', 'by-category'] });
      queryClient.invalidateQueries({ queryKey: ['transactions', 'heatmap'] });
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
    },
  });
}

export interface CreditCardInvoiceResponse {
  /** OPEN: still taking purchases · CLOSED: closed, not paid · PARTIAL: closed, partly paid · PAID · OVERDUE: past due, unpaid. */
  status?: 'OPEN' | 'CLOSED' | 'PARTIAL' | 'PAID' | 'OVERDUE';
  closingDate?: string;
  dueDate?: string;
  /** PROVIDER: the bank sends no bills, the total is its reported debt. */
  source?: 'PROVIDER' | 'PROVIDER_BILL' | 'LEDGER';
  /** What the bill asked for before payments. */
  owed?: number | null;
  invoiceTransactions: Transaction[];
  currentExpenses: number;
  currentPayments: number;
  total: number;
  expectedTotal?: number;
  previousBalance: number;
  isPaid: boolean;
  paymentTransactions: Transaction[];
}

export interface CreditCardInvoiceParams {
  accountId: string | null;
  month: string;
  householdId?: string;
}

/**
 * Get credit card invoice for a specific month
 */
/**
 * Invoice total of several cards for one month, straight from the backend's invoice
 * view (the same number the card's own invoice screen shows).
 */
export interface CurrentCardBill {
  month: string; // "YYYY-MM": reference month of this bill
  total: number;
  expectedTotal: number;
  status: string;
  dueDate: string;
  /** CLOSED: closed and still to be paid · BILL: the bill being filled now · DEBT_ONLY: the bank sends no bills, total is the debt · SHARED: counted on another card. */
  kind?: 'BILL' | 'CLOSED' | 'DEBT_ONLY' | 'SHARED';
  sharedWithId?: string | null;
}

/** Per card: the closed bill still to be paid or, if none, the one being filled. Cards close on different days, so the month differs per card. */
export function useCurrentCardBills() {
  const { currentUser } = useAuth();
  return useQuery({
    queryKey: ['transactions', 'credit-card-invoice', 'current'],
    queryFn: async () => (await apiClient.get<Record<string, CurrentCardBill>>('/transactions/credit-cards/current')).data ?? {},
    enabled: !!currentUser,
  });
}

export function useCreditCardInvoiceTotals(accountIds: string[], month: string, householdId?: string | null) {
  const results = useQueries({
    queries: accountIds.map((accountId) => ({
      queryKey: ['transactions', 'credit-card-invoice', accountId, month, householdId, 'total'],
      queryFn: async () => {
        const response = await apiClient.get<CreditCardInvoiceResponse>(
          `/transactions/credit-cards/${accountId}/invoice/${month}`,
          { ...(householdId && { householdId }), limit: 1 }
        );
        return Number(response.data?.total ?? 0);
      },
      enabled: !!month,
    })),
  });
  const totals: Record<string, number> = {};
  accountIds.forEach((id, i) => {
    totals[id] = results[i]?.data ?? 0;
  });
  return totals;
}

export function useCreditCardInvoice(params: CreditCardInvoiceParams) {
  const { accountId, month, householdId } = params;

  return useQuery({
    queryKey: ['transactions', 'credit-card-invoice', accountId, month, householdId, 'all'],
    queryFn: async () => {
      if (!accountId) return null;
      // The whole invoice, page by page: search, item count and totals need every row,
      // and a single page used to leave a "load more" that never appended (fdbk #174).
      let first: CreditCardInvoiceResponse | undefined;
      const rows: Transaction[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 50; page++) {
        const response = await apiClient.get<CreditCardInvoiceResponse>(
          `/transactions/credit-cards/${accountId}/invoice/${month}`,
          { ...(householdId && { householdId }), limit: 100, ...(cursor ? { cursor } : {}) }
        );
        const pageData = response.data!;
        first = first ?? pageData;
        rows.push(...(pageData.invoiceTransactions || []));
        const pagination = (response as any).pagination as { hasMore?: boolean; nextCursor?: string | null } | undefined;
        if (!pagination?.hasMore || !pagination.nextCursor) break;
        cursor = pagination.nextCursor;
      }
      return first ? { ...first, invoiceTransactions: rows } : null;
    },
    enabled: !!accountId && !!month,
  });
}

/**
 * Pay credit card invoice mutation
 */
export function usePayCreditCardInvoice() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (data: {
      accountId: string;
      sourceAccountId: string;
      amount?: number;
      month: string;
      description?: string;
      householdId?: string;
    }) => {
      const response = await apiClient.post<{ success: boolean }>(
        `/transactions/credit-cards/${data.accountId}/pay-invoice`,
        {
          sourceAccountId: data.sourceAccountId,
          amount: data.amount,
          month: data.month,
          description: data.description,
          householdId: data.householdId,
        }
      );
      return response.data!;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['transactions', 'summary'] });
      queryClient.invalidateQueries({ queryKey: ['transactions', 'credit-card-invoice'] });
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
    },
  });
}

/**
 * Undo credit card payment mutation
 */
export function useUndoCreditCardPayment() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (data: {
      accountId: string;
      transactionId: string;
    }) => {
      const response = await apiClient.delete<{ success: boolean }>(
        `/transactions/credit-cards/${data.accountId}/undo-payment/${data.transactionId}`
      );
      return response.data!;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['transactions', 'summary'] });
      queryClient.invalidateQueries({ queryKey: ['transactions', 'credit-card-invoice'] });
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
    },
  });
}

/**
 * Create transfer mutation
 */
export function useCreateTransfer() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (data: {
      householdId?: string;
      fromAccountId: string;
      toAccountId: string;
      amount: number;
      description?: string;
      date: string;
      notes?: string;
    }) => {
      const response = await apiClient.post<Transaction>('/transactions/transfers', data);
      return response.data!;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['transactions', 'summary'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] }); // Invalidate all dashboard data
      queryClient.invalidateQueries({ queryKey: ['budgets', 'summary'] });
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
    },
  });
}



/**
 * Get transaction splits
 */
export function useTransactionSplits(transactionId: string, householdId?: string) {
  const { currentUser } = useAuth();
  const isAuthenticated = !!currentUser;

  return useQuery({
    queryKey: ['transactions', transactionId, 'splits', householdId],
    enabled: isAuthenticated && !!transactionId && !!householdId,
    queryFn: async () => {
      const response = await apiClient.get<TransactionSplit[]>(
        `/transactions/${transactionId}/splits`,
        householdId ? { householdId } : {}
      );
      return response.data!;
    },
  });
}

/**
 * Update transaction split (mark as paid/unpaid)
 */
export function useUpdateTransactionSplit() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ splitId, paid }: { splitId: string; paid: boolean }) => {
      const response = await apiClient.patch<TransactionSplit>(
        `/transactions/splits/${splitId}`,
        { paid }
      );
      return response.data!;
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['transactions', data.transactionId, 'splits'] });
      queryClient.invalidateQueries({ queryKey: ['transactions', data.transactionId] });
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
    },
  });
}

/**
 * Heatmap data response from backend
 */
export interface HeatmapData {
  month: string;
  data: Array<{ day: number; amount: number }>;
  total: number;
  daysInMonth: number;
}

export interface HeatmapParams {
  householdId?: string;
  month?: string; // YYYY-MM format
}

/**
 * Get spending heatmap data for a month
 * Uses optimized backend endpoint that aggregates spending by day
 * 
 * Cache strategy:
 * - staleTime: 30 minutes - data is considered fresh for 30 minutes
 * - gcTime: 1 hour - cached data kept for 1 hour before garbage collection
 * - refetchOnWindowFocus: false - no refetch when switching tabs
 * - refetchOnMount: false - reuses cached data when component remounts
 * - Cache is invalidated automatically when transactions are created/updated/deleted
 */
export function useSpendingHeatmap(params: HeatmapParams) {
  const { currentUser } = useAuth();
  const isAuthenticated = !!currentUser;
  const { who } = useWho();

  return useQuery({
    queryKey: ['transactions', 'heatmap', params, who],
    enabled: isAuthenticated && !!params.householdId,
    staleTime: 30 * 60 * 1000, // 30 minutes - heatmap data doesn't change often
    gcTime: 60 * 60 * 1000, // 1 hour - keep cached data longer
    refetchOnWindowFocus: false,
    refetchOnMount: false, // Reuse cached data when component remounts
    refetchOnReconnect: false, // Don't refetch on reconnect
    queryFn: async () => {
      const queryParams: Record<string, string> = { ...whoParam(who) };
      
      if (params.householdId) {
        queryParams.householdId = params.householdId;
      }
      if (params.month) {
        queryParams.month = params.month;
      }

      const response = await apiClient.get<HeatmapData>('/transactions/heatmap', queryParams);
      return response.data!;
    },
  });
}

/**
 * Dashboard Overview data types
 */
export interface DashboardSummary {
  totalIncome: number;
  totalExpense: number;
  balance: number;
}

export interface DashboardTrend {
  incomeChange: number;
  expenseChange: number;
  balanceChange: number;
  incomeTrend: 'up' | 'down' | 'stable';
  expenseTrend: 'up' | 'down' | 'stable';
  /** Base of the comparison: the previous month (same days while the month is running). */
  previousIncome?: number;
  previousExpense?: number;
  previousUntil?: string;
  partialMonth?: boolean;
}

export interface ForecastMonthItem {
  month: string; // YYYY-MM
  predictedIncome: number;
  predictedExpense: number;
  predictedBalance: number;
}

export interface DashboardForecast {
  predictedIncome: number;
  predictedExpense: number;
  predictedBalance: number;
  next6Months?: ForecastMonthItem[];
}

export interface CategoryBreakdown {
  name: string;
  income: number;
  expense: number;
  total: number;
}

export interface MonthlyComparisonItem {
  month: string;
  income: number;
  expense: number;
}

export interface BalanceEvolutionItem {
  month: string;
  balance: number;
}

export interface FixedVsVariable {
  fixed: number;
  variable: number;
  fixedPercentage: number;
  variablePercentage: number;
  fixedParts?: { recurring: number; installments: number; loans: number };
}

export interface BudgetVsRealized {
  category: string;
  type: 'INCOME' | 'EXPENSE';
  budgeted: number;
  spent: number;
  remaining: number;
  percentage: number;
  status: 'ok' | 'warning' | 'exceeded';
}

export interface DashboardOverviewData {
  summary: DashboardSummary;
  trend: DashboardTrend;
  forecast: DashboardForecast;
  categoryBreakdown: CategoryBreakdown[];
  monthlyComparison: MonthlyComparisonItem[];
  balanceEvolution: BalanceEvolutionItem[];
  fixedVsVariable: FixedVsVariable;
  budgetVsRealized: BudgetVsRealized[];
  heatmap: HeatmapData;
}

export interface DashboardOverviewParams {
  householdId?: string;
  month: string; // YYYY-MM format
}

/**
 * Get complete dashboard overview with all aggregated data
 * This single endpoint replaces multiple individual data fetches
 * 
 * Cache strategy:
 * - staleTime: 5 minutes - data is considered fresh for 5 minutes
 * - gcTime: 30 minutes - cached data kept for 30 minutes before garbage collection
 * - refetchOnWindowFocus: true - refetch when user comes back to tab
 * - Cache is invalidated automatically when transactions are created/updated/deleted
 */
export function useDashboardOverview(params: DashboardOverviewParams) {
  const { currentUser } = useAuth();
  const isAuthenticated = !!currentUser;

  const { who } = useWho();
  return useQuery({
    queryKey: ['dashboard', 'overview', params, who],
    enabled: isAuthenticated && !!params.householdId && !!params.month,
    staleTime: 5 * 60 * 1000, // 5 minutes
    gcTime: 30 * 60 * 1000, // 30 minutes
    refetchOnWindowFocus: true,
    refetchOnMount: true,
    queryFn: async () => {
      const queryParams: Record<string, string> = {
        month: params.month,
        ...whoParam(who),
      };
      
      if (params.householdId) {
        queryParams.householdId = params.householdId;
      }

      const response = await apiClient.get<DashboardOverviewData>('/dashboard/overview', queryParams);
      return response.data!;
    },
  });
}

/** Tags (or untags) a transaction as spent by the family. */
/** Marks a whole card as the family's (or not). Purchases the owner tagged by hand keep their tag. */
export function useSetFamilyCard() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ accountId, familyCard }: { accountId: string; familyCard: boolean }) =>
      (await apiClient.put<{ changed: number }>(`/accounts/${accountId}/family-card`, { familyCard })).data!,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });
}

export function useSetFamilyTag() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, isFamily }: { id: string; isFamily: boolean }) =>
      (await apiClient.patch<Transaction>(`/transactions/${id}`, { isFamily })).data!,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
    },
  });
}
