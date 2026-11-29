import { Account } from '../../types';
import { getAccountBalance } from '../../utils/accountBalance';
import { AccountActionsMenu } from '../AccountActionsMenu';
import { AccountType } from '../../lib/enums';
import { MoneyText, PaymentCard } from '../ui';

interface AccountSidebarProps {
  account: Account;
  accountBalance: ReturnType<typeof getAccountBalance>;
  baseCurrency: string;
  isAccountOwner: boolean;
  onEdit: (account: Account) => void;
  onDelete: (account: Account) => void;
  t: Record<string, string>;
}

export const AccountSidebar = ({
  account,
  accountBalance,
  baseCurrency,
  isAccountOwner,
  onEdit,
  onDelete,
  t,
}: AccountSidebarProps) => {
  return (
    <div className="surface-card p-5 sm:p-6">
      <div className="flex items-center justify-between gap-3 mb-4">
        <div className="min-w-0 flex-1">
          <h3 className="card-title">
            {t.account || "Conta"}
          </h3>
        </div>
        <AccountActionsMenu
          account={account}
          onEdit={onEdit}
          onDelete={onDelete}
          isAccountOwner={isAccountOwner}
        />
      </div>

      <PaymentCard
        type={account.type as AccountType}
        color={account.color}
        title={account.name}
        subtitle={t.currentBalance}
        amount={<MoneyText value={accountBalance.totalBalance} currency={baseCurrency} size="xl" className="text-white" />}
      />

      {accountBalance.allocatedBalance > 0 && (
        <div className="grid grid-cols-2 gap-3 mt-4">
          <div className="p-4 rounded-xl bg-surface-sunken/70">
            <div className="text-xs font-medium text-content-secondary mb-1">
              {t.availableBalance || "Disponível"}
            </div>
            <MoneyText value={accountBalance.availableBalance} currency={baseCurrency} className="text-positive" />
          </div>
          <div className="p-4 rounded-xl bg-surface-sunken/70">
            <div className="text-xs font-medium text-content-secondary mb-1">
              {t.allocatedBalance || "Alocado"}
            </div>
            <MoneyText value={accountBalance.allocatedBalance} currency={baseCurrency} className="text-info" />
          </div>
        </div>
      )}

    </div>
  );
};
