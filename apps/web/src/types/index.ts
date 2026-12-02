import { TransactionType } from '../lib/enums';

export interface TransactionSplit {
  userId: string;
  amount: number;
  accountId?: string; // Account to pay from (optional)
}

export interface Transaction {
  id?: string;
  userId?: string;
  description: string;
  amount: number;
  type: TransactionType;
  category?: string; // Display name (for lists). Optional for transfers.
  categoryName?: string; // Enum or "CUSTOM:uuid" for API and forms.
  date: Date;
  paid?: boolean; // Flag para indicar se a transação já foi paga/recebida
  accountId?: string;
  fromAccountId?: string; // Para transferências
  toAccountId?: string; // Para transferências
  relatedEntityId?: string; // Para alocações (ID do cartão de crédito)
  isSplit?: boolean; // Indica se a transação é dividida entre membros
  splits?: TransactionSplit[]; // Array de splits quando isSplit é true
  recurringTransactionId?: string;
  installmentId?: string;
  installmentNumber?: number;
  totalInstallments?: number;
  /** Card bill payment (a transfer to the card): never income or expense in reports. */
  isBillPayment?: boolean;
  /** Ledger meaning (M2): INCOME, EXPENSE, REFUND, INTERNAL_TRANSFER, CARD_BILL_PAYMENT, ADJUSTMENT, IGNORED. */
  nature?: string;
  /** Where the record came from: MANUAL, PLUGGY or SYSTEM. */
  source?: string;
  /** POSTED, PENDING (authorized, not settled) or SCHEDULED. */
  status?: string;
  /** Category as the bank/Pluggy named it (before Recta's mapping). */
  providerCategory?: string;
  /** Why the category is what it is: BANK, RULE, USER (owner edit), PURCHASE (refund). */
  categorySource?: 'BANK' | 'RULE' | 'USER' | 'PURCHASE' | 'MANUAL' | null;
  ruleId?: string | null;
  /** Readable merchant/payee name from the server (raw bank text stays in `description`). */
  displayName?: string;
  /** Starting text for a rule created from this transaction. */
  suggestedPattern?: string | null;
  /** Signed amount from the API (+ in, − out), also for transfers. */
  signedAmount?: number;
  /** categoryName exactly as the API sent it (enum key or CUSTOM:id). */
  apiCategoryName?: string;
  /** Spent by the owner's family, not by the owner (owner-set tag). */
  isFamily?: boolean;
  notes?: string;
}

export interface Category {
  id?: string;
  userId?: string;
  name: string;
  description?: string;
}

export interface CategoryData {
  name: string;
  receita: number;
  despesa: number;
  total: number;
}

export interface MonthlyComparison {
  month: string;
  receita: number;
  despesa: number;
  saldo: number;
}

export interface Budget {
  id?: string;
  userId?: string;
  category: string;
  categoryName?: string; // Enum or "CUSTOM:uuid" for API and forms.
  amount: number;
  month: Date;
  type: TransactionType;
}

export interface RecurringTransaction {
  id?: string;
  userId?: string;
  description: string;
  amount: number;
  type: TransactionType;
  category: string;
  categoryName?: string; // Enum or "CUSTOM:uuid" for API and forms.
  frequency: 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'yearly';
  startDate: Date;
  endDate?: Date;
  nextDueDate: Date;
  accountId?: string;
  isActive: boolean;
}

import { AccountType } from '../constants/accountTypes';

export interface Account {
  id?: string;
  userId?: string;
  name: string;
  type: AccountType;
  balance: number; // Legacy field - mantido para compatibilidade
  totalBalance?: number; // Saldo total (available + allocated)
  availableBalance?: number; // Saldo disponível para uso
  allocatedBalance?: number; // Saldo alocado como garantia
  color?: string;
  icon?: string;
  // Campos específicos para cartões de crédito
  creditLimit?: number; // Limite do cartão
  totalLimit?: number; // Limite total (creditLimit + allocatedBalance)
  availableLimit?: number; // Limite disponível (totalLimit - dívida atual - limitAdjustment)
  limitAdjustment?: number; // Ajuste manual do valor usado (só afeta o disponível)
  dueDay?: number; // Dia de vencimento da fatura (1-31)
  closingDay?: number; // Dia de fechamento da fatura (1-31)
  bestDayOffset?: number; // Dias antes do vencimento para o melhor dia de compra (1-30)
  linkedAccountId?: string; // ID da conta bancária vinculada (para herdar cor)
  /** MANUAL or PLUGGY (synced with the bank). */
  source?: string;
  /** Card that shares this card's credit line (its debt/limit are counted there). */
  sharedLimitAccountId?: string | null;
  /** Card used by the family: its purchases count as Família unless the owner marks one as theirs. */
  familyCard?: boolean;
  /** With the pending entries (cards: expected debt). The other numbers never include them. */
  pendingCount?: number;
  expectedBalance?: number;
  expectedAvailableLimit?: number | null;
  // Campos para contas compartilhadas
  isPersonal?: boolean; // true se for conta pessoal compartilhada
  accountOwnerId?: string | null; // ID do dono da conta (null para contas da household, userId para contas compartilhadas)
}

export interface SavingsGoal {
  id?: string;
  userId?: string;
  name: string;
  targetAmount: number;
  currentAmount: number;
  targetDate?: Date;
  accountId?: string;
}


/** The single local owner. Fixed identity: there is no user management. */
export interface LocalUser {
  uid: string;
  email: string;
  displayName: string | null;
}

/**
 * loading: checking the session on startup
 * authenticated: valid session
 * locked: the session ended while the app was open; the app stays mounted behind the lock
 * unauthenticated: no session, show the login page
 */
export type SessionStatus = 'loading' | 'authenticated' | 'locked' | 'unauthenticated';

export interface AuthContextType {
  /** Non-null while authenticated or locked, so the app keeps its state behind the lock. */
  currentUser: LocalUser | null;
  status: SessionStatus;
  /** Session expiry in this browser's clock (epoch ms). */
  expiresAt: number | null;
  login: (password: string) => Promise<void>;
  /** Re-authenticates without leaving the current screen. */
  unlock: (password: string) => Promise<void>;
  logout: () => Promise<void>;
}

/** Minimal custom category for display/color/icon resolution. */
export interface CustomCategoryInfo {
  id: string;
  name: string;
  type?: string;
  color?: string | null;
  icon?: string | null;
}

export interface TransactionsContextType {
  transactions: Transaction[];
  categories: Category[];
  /** Custom categories (isSystem=false) for resolution in getCategoryDisplayName, etc. */
  customCategories: CustomCategoryInfo[];
  budgets: Budget[];
  recurringTransactions: RecurringTransaction[];
  accounts: Account[];
  savingsGoals: SavingsGoal[];
  loading: boolean;
  addTransaction: (transaction: Omit<Transaction, 'id' | 'userId'>) => Promise<void>;
  updateTransaction: (id: string, transaction: Partial<Transaction>) => Promise<void>;
  deleteTransaction: (id: string) => Promise<void>;
  addCategory: (category: Omit<Category, 'id' | 'userId'>) => Promise<void>;
  updateCategory: (id: string, category: Partial<Category>) => Promise<void>;
  deleteCategory: (id: string) => Promise<void>;
  addBudget: (budget: Omit<Budget, 'id' | 'userId'>) => Promise<void>;
  updateBudget: (id: string, budget: Partial<Budget>) => Promise<void>;
  deleteBudget: (id: string) => Promise<void>;
  addRecurringTransaction: (recurring: Omit<RecurringTransaction, 'id' | 'userId'>) => Promise<string>;
  updateRecurringTransaction: (id: string, recurring: Partial<RecurringTransaction>) => Promise<void>;
  deleteRecurringTransaction: (id: string) => Promise<void>;
  addAccount: (account: Omit<Account, 'id' | 'userId'>) => Promise<void>;
  updateAccount: (id: string, account: Partial<Account>) => Promise<void>;
  deleteAccount: (id: string, deleteTransactions?: boolean) => Promise<void>;
  addSavingsGoal: (goal: Omit<SavingsGoal, 'id' | 'userId'>) => Promise<void>;
  updateSavingsGoal: (id: string, goal: Partial<SavingsGoal>) => Promise<void>;
  deleteSavingsGoal: (id: string) => Promise<void>;
  createInstallments: (transaction: Omit<Transaction, 'id' | 'userId'>, installments: number) => Promise<void>;
  createTransfer: (data: {
    fromAccountId: string;
    toAccountId: string;
    amount: number;
    description?: string;
    date: Date;
    notes?: string;
  }) => Promise<void>;
  exportToCSV: (filters?: Record<string, unknown>) => Promise<void>;
  processRecurringTransactions: () => Promise<void>;
}

export type WidgetId = 
  | 'creditCards'
  | 'trends'
  | 'forecast'
  | 'savingsGoals'
  | 'projectedBalance'
  | 'balanceEvolution'
  | 'monthlyComparison'
  | 'insights'
  | 'budgetVsRealized'
  | 'fixedVsVariable'
  | 'dailyCashFlow'
  | 'spendingHeatmap';

export interface WidgetConfig {
  id: WidgetId;
  enabled: boolean;
  order: number;
}

export interface DashboardPreferences {
  widgets: WidgetConfig[];
  updatedAt?: Date;
}

