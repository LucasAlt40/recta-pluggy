/** A tap that could not become a pending entry alone: the owner completes it or ignores it. */
import { useState } from 'react';
import { format } from 'date-fns';
import { Check, X } from 'lucide-react';
import { Button, Input, MoneyText, Select } from '../ui';
import type { WalletAction, WalletOverview, WalletTap } from '../../hooks/api/useWallet';

// eslint-disable-next-line react-refresh/only-export-components
export const when = (iso: string) => format(new Date(iso), 'dd/MM HH:mm');

const WAITING_REASON: Partial<Record<WalletTap['status'], string>> = {
  UNMAPPED_CARD: 'Cartão ainda não ligado a uma conta',
  NO_AMOUNT: 'A Carteira não mandou o valor',
  FOREIGN: 'Moeda estrangeira: informe quanto foi em reais',
};

/** "12,34" / "1.234,56" / "12.34" → number; null when unreadable. */
function parseTyped(text: string): number | null {
  const t = text.replace(/\s|R\$/g, '');
  const normalized = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t;
  const n = Number(normalized);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

export function WaitingTap({ tap, accounts, act, busy }: { tap: WalletTap; accounts: WalletOverview['accounts']; act: (a: WalletAction, ok: string) => Promise<void>; busy: boolean }) {
  const needsAmount = tap.status === 'NO_AMOUNT' || tap.status === 'FOREIGN';
  const needsAccount = tap.status === 'UNMAPPED_CARD';
  const [amount, setAmount] = useState('');
  const [accountId, setAccountId] = useState('');
  const typed = parseTyped(amount);
  const ready = (!needsAmount || typed !== null) && (!needsAccount || !!accountId);

  return (
    <li className="py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="break-words text-[15px] font-medium text-content">{tap.merchant ?? 'Sem estabelecimento'}</p>
          <p className="text-[12px] text-content-secondary">
            {[when(tap.occurredAt), tap.cardName ?? 'cartão sem nome'].join(' · ')}
          </p>
          <p className="text-[12px] text-warning">{WAITING_REASON[tap.status]}</p>
        </div>
        {tap.amount !== null && (
          <span className="shrink-0 text-[15px] font-semibold tabular-nums text-content">
            <MoneyText value={tap.amount} currency={tap.currency ?? undefined} />
          </span>
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        {needsAccount && (
          <div className="min-w-[200px] flex-1">
            <Select
              size="sm"
              aria-label="Conta ou cartão"
              placeholder="Escolha a conta ou o cartão"
              value={accountId}
              onChange={setAccountId}
              options={accounts.map((a) => ({ value: a.id, label: a.name }))}
            />
          </div>
        )}
        {needsAmount && (
          <div className="w-36">
            <Input inputMode="decimal" aria-label="Valor em reais" placeholder="R$ 0,00" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
        )}
        <Button
          size="sm"
          icon={Check}
          disabled={busy || !ready}
          onClick={() => act({ type: 'resolve', tapId: tap.id, amount: typed ?? undefined, accountId: accountId || undefined }, 'Pendente criado')}
        >
          Criar pendente
        </Button>
        <Button size="sm" variant="ghost" icon={X} disabled={busy} onClick={() => act({ type: 'ignore', tapId: tap.id }, 'Ignorado')}>
          Ignorar
        </Button>
      </div>
    </li>
  );
}
