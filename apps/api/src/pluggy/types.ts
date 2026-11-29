/**
 * Subset of the Pluggy API used by Recta (docs.pluggy.ai, checked 2026-11-24).
 * Fields marked optional really are optional: availability depends on the institution
 * and on whether the connection is Open Finance or a direct connector.
 */

export type ItemStatus = 'UPDATED' | 'UPDATING' | 'WAITING_USER_INPUT' | 'LOGIN_ERROR' | 'OUTDATED' | (string & {});

export interface PluggyItem {
  id: string;
  connector?: {
    id: number;
    name: string;
    imageUrl?: string;
    primaryColor?: string;
    isOpenFinance?: boolean;
  };
  status: ItemStatus;
  executionStatus?: string;
  error?: { code?: string; message?: string } | null;
  statusDetail?: Record<string, unknown> | null;
  lastUpdatedAt?: string | null;
  nextAutoSyncAt?: string | null;
  consentExpiresAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface PluggyAccount {
  id: string;
  itemId: string;
  type: 'BANK' | 'CREDIT' | (string & {});
  subtype?: 'CHECKING_ACCOUNT' | 'SAVINGS_ACCOUNT' | 'CREDIT_CARD' | (string & {});
  number?: string | null;
  name: string;
  marketingName?: string | null;
  balance: number;
  currencyCode?: string;
  owner?: string | null;
  /** Account holder's CPF/CNPJ (used only as a hash, to spot transfers to oneself). */
  taxNumber?: string | null;
  bankData?: {
    transferNumber?: string | null;
    closingBalance?: number | null;
    automaticallyInvestedBalance?: number | null;
    overdraftContractedLimit?: number | null;
    overdraftUsedLimit?: number | null;
    unarrangedOverdraftAmount?: number | null;
  } | null;
  creditData?: {
    level?: string | null;
    brand?: string | null;
    balanceCloseDate?: string | null;
    balanceDueDate?: string | null;
    availableCreditLimit?: number | null;
    creditLimit?: number | null;
    isLimitFlexible?: boolean | null;
    minimumPayment?: number | null;
    status?: string | null;
    holderType?: string | null;
  } | null;
}

export interface PluggyPage<T> {
  total: number;
  totalPages: number;
  page: number;
  results: T[];
}

export interface PluggyConnector {
  id: number;
  name: string;
  isSandbox?: boolean;
  isOpenFinance?: boolean;
  credentials?: Array<{ name: string; label?: string; type?: string; optional?: boolean }>;
}

export interface PluggyDocument {
  type?: string | null;
  value?: string | null;
}

export interface PluggyParty {
  name?: string | null;
  documentNumber?: PluggyDocument | null;
  accountNumber?: string | null;
  branchNumber?: string | null;
  routingNumber?: string | null;
}

/** GET /v2/transactions item. Amount sign differs by account type; `type` (DEBIT/CREDIT) does not. */
export interface PluggyTransaction {
  id: string;
  accountId: string;
  description: string;
  descriptionRaw?: string | null;
  currencyCode?: string;
  amount: number;
  amountInAccountCurrency?: number | null;
  date: string; // ISO, UTC
  category?: string | null;
  categoryId?: string | null;
  balance?: number | null;
  status?: 'POSTED' | 'PENDING' | (string & {});
  type: 'DEBIT' | 'CREDIT' | (string & {});
  operationType?: string | null;
  providerId?: string | null;
  paymentData?: {
    payer?: PluggyParty | null;
    receiver?: PluggyParty | null;
    paymentMethod?: string | null;
    reason?: string | null;
    referenceNumber?: string | null;
  } | null;
  creditCardMetadata?: {
    installmentNumber?: number | null;
    totalInstallments?: number | null;
    totalAmount?: number | null;
    purchaseDate?: string | null;
    payeeMCC?: string | number | null;
    cardNumber?: string | null;
    billId?: string | null;
  } | null;
  merchant?: { name?: string | null; businessName?: string | null; cnpj?: string | null; category?: string | null } | null;
  createdAt?: string;
  updatedAt?: string;
}

/** GET /bills item (credit card bill). */
export interface PluggyBill {
  id: string;
  dueDate: string;
  billClosingDate?: string | null;
  totalAmount: number;
  totalAmountCurrencyCode?: string | null;
  minimumPaymentAmount?: number | null;
  allowsInstallments?: boolean | null;
  financeCharges?: Array<{ type?: string; amount?: number; currencyCode?: string; additionalInfo?: string | null }> | null;
  payments?: Array<{ id?: string; valueType?: string; paymentDate?: string; paymentMode?: string; amount?: number }> | null;
}

/** GET /investments (fields Recta reads; Pluggy may send more). */
export interface PluggyInvestment {
  id: string;
  itemId: string;
  name: string;
  code?: string | null;
  isin?: string | null;
  number?: string | null;
  type: 'FIXED_INCOME' | 'SECURITY' | 'MUTUAL_FUND' | 'EQUITY' | 'ETF' | 'COE' | 'OTHER' | string;
  subtype?: string | null;
  currencyCode?: string | null;
  /** Current gross value of the position. */
  balance: number | null;
  /** Net value (after taxes), when the institution reports it. */
  amount?: number | null;
  amountOriginal?: number | null;
  amountProfit?: number | null;
  amountWithdrawal?: number | null;
  quantity?: number | null;
  value?: number | null;
  date?: string | null;
  dueDate?: string | null;
  issueDate?: string | null;
  issuer?: string | null;
  rate?: number | null;
  rateType?: string | null;
  fixedAnnualRate?: number | null;
  annualRate?: number | null;
  lastMonthRate?: number | null;
  lastTwelveMonthsRate?: number | null;
  status?: 'ACTIVE' | 'PENDING' | 'TOTAL_WITHDRAWAL' | string | null;
  institution?: { name?: string | null; number?: string | null } | null;
  updatedAt?: string | null;
}
