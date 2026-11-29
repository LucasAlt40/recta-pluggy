import type { Account, Transaction } from '../types';

/**
 * Title of a transfer in lists. Linked legs show both accounts ("Itaú · Conta corrente → Nubank ·
 * Gold"); a leg the matcher could not pair shows the readable name the API sends (payee, or
 * "Transferência entre suas contas") instead of the raw bank text.
 */
export function transferTitle(transaction: Transaction, accounts: Pick<Account, 'id' | 'name'>[]): string {
  const from = transaction.fromAccountId ? accounts.find((a) => a.id === transaction.fromAccountId) : undefined;
  const to = transaction.toAccountId ? accounts.find((a) => a.id === transaction.toAccountId) : undefined;
  if (from && to) return transaction.isBillPayment ? `Pagamento de fatura: ${from.name} → ${to.name}` : `${from.name} → ${to.name}`;
  if (transaction.isBillPayment) return 'Pagamento de fatura';
  return transaction.displayName || transaction.description || 'Transferência';
}
