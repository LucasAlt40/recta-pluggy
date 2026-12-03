/**
 * Apple Pay (iPhone Shortcuts): the token the Shortcut uses, which account each Wallet card
 * stands for, and the taps that could not become a pending entry on their own.
 */
import { useState } from 'react';
import { format } from 'date-fns';
import { Check, Copy, KeyRound, Smartphone, Trash2, X } from 'lucide-react';
import { Badge, Button, Input, MoneyText, Select } from '../ui';
import ConfirmModal from '../ConfirmModal';
import { useToastContext } from '../../context/ToastContext';
import { useWallet, useWalletAction, type WalletAction, type WalletOverview, type WalletTap } from '../../hooks/api/useWallet';

const when = (iso: string) => format(new Date(iso), 'dd/MM HH:mm');

const WAITING_REASON: Partial<Record<WalletTap['status'], string>> = {
  UNMAPPED_CARD: 'Cartão ainda não ligado a uma conta',
  NO_AMOUNT: 'A Carteira não mandou o valor',
  FOREIGN: 'Moeda estrangeira: informe quanto foi em reais',
};

const STATUS_LABEL: Record<WalletTap['status'], string> = {
  CREATED: 'Pendente criado',
  DUPLICATE: 'Repetido (ignorado)',
  UNMAPPED_CARD: 'Esperando cartão',
  NO_AMOUNT: 'Esperando valor',
  FOREIGN: 'Esperando valor em reais',
  IGNORED: 'Ignorado',
};

/** "12,34" / "1.234,56" / "12.34" → number; null when unreadable. */
function parseTyped(text: string): number | null {
  const t = text.replace(/\s|R\$/g, '');
  const normalized = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t;
  const n = Number(normalized);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

function WaitingTap({ tap, accounts, act, busy }: { tap: WalletTap; accounts: WalletOverview['accounts']; act: (a: WalletAction, ok: string) => Promise<void>; busy: boolean }) {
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

export function ApplePaySettings() {
  const { data } = useWallet();
  const action = useWalletAction();
  const { success, error } = useToastContext();
  const [token, setToken] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'replace' | 'revoke' | null>(null);
  const endpoint = `${window.location.origin}/api/wallet/apple-pay`;

  const act = async (a: WalletAction, ok: string) => {
    try {
      const result = await action.mutateAsync(a);
      if (a.type === 'createToken') setToken(result);
      if (a.type === 'revokeToken') setToken(null);
      success(ok);
    } catch (e) {
      error(e instanceof Error ? e.message : 'Não foi possível salvar');
    }
  };
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      success(`${what} copiado`);
    } catch {
      error('Não foi possível copiar. Selecione o texto e copie.');
    }
  };
  const busy = action.isPending;

  return (
    <div className="surface-card p-4 sm:p-6 mb-4 sm:mb-6">
      <h2 className="card-title mb-2 flex items-center">
        <Smartphone className="h-5 w-5 mr-2" />
        Apple Pay
      </h2>
      <p className="text-sm font-light text-content-tertiary mb-4">
        A automação "Transação" do app Atalhos manda cada aproximação para o Recta, que cria um pendente. Quando a compra chega do banco, o pendente dá baixa sozinho.
      </p>

      {/* Token */}
      <div className="space-y-2 rounded-xl bg-surface-sunken/70 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="flex items-center gap-2 text-sm font-medium text-content">
            <KeyRound className="h-4 w-4" aria-hidden="true" />
            Token do Atalhos
            {data?.token.active ? <Badge tone="positive">Ativo</Badge> : <Badge>Nenhum</Badge>}
          </p>
          <div className="flex gap-2">
            <Button size="sm" variant={data?.token.active ? 'secondary' : 'primary'} disabled={busy} onClick={() => (data?.token.active ? setConfirm('replace') : act({ type: 'createToken' }, 'Token criado'))}>
              {data?.token.active ? 'Gerar outro' : 'Gerar token'}
            </Button>
            {data?.token.active && (
              <Button size="sm" variant="ghost" icon={Trash2} disabled={busy} onClick={() => setConfirm('revoke')}>
                Revogar
              </Button>
            )}
          </div>
        </div>
        {token && (
          <div className="space-y-1.5">
            <p className="text-[12px] text-warning">Copie agora: o Recta não mostra este token de novo.</p>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 break-all rounded-lg bg-surface-elevated px-3 py-2 font-mono text-[12px] text-content">Bearer {token}</code>
              <Button size="sm" variant="tertiary" icon={Copy} onClick={() => copy(`Bearer ${token}`, 'Cabeçalho')}>
                Copiar
              </Button>
            </div>
          </div>
        )}
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 break-all text-[12px] text-content-secondary">POST {endpoint}</code>
          <Button size="sm" variant="ghost" icon={Copy} onClick={() => copy(endpoint, 'Endereço')}>
            Copiar
          </Button>
        </div>
      </div>

      {/* Cards */}
      <h3 className="mt-5 mb-1 text-sm font-semibold text-content">Cartões da Carteira</h3>
      {!data?.cards.length ? (
        <p className="text-sm font-light text-content-tertiary">Cada cartão aparece aqui na primeira aproximação.</p>
      ) : (
        <ul className="divide-y divide-line-subtle">
          {data.cards.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
              <div className="min-w-0">
                <p className="break-words text-[15px] text-content">{c.name}</p>
                <p className="text-[12px] text-content-tertiary">última aproximação {when(c.lastSeenAt)}</p>
              </div>
              <div className="w-full sm:w-64">
                <Select
                  size="sm"
                  aria-label={`Conta do cartão ${c.name}`}
                  placeholder="Não ligado"
                  value={c.accountId ?? ''}
                  onChange={(accountId) => act({ type: 'mapCard', cardId: c.id, accountId: accountId || null }, 'Cartão ligado')}
                  options={[{ value: '', label: 'Não ligado' }, ...data.accounts.map((a) => ({ value: a.id, label: a.name }))]}
                />
              </div>
            </li>
          ))}
        </ul>
      )}

      {/* Waiting */}
      {!!data?.waiting.length && (
        <>
          <h3 className="mt-5 mb-1 text-sm font-semibold text-content">Esperando você ({data.waiting.length})</h3>
          <ul className="divide-y divide-line-subtle">
            {data.waiting.map((t) => (
              <WaitingTap key={t.id} tap={t} accounts={data.accounts} act={act} busy={busy} />
            ))}
          </ul>
        </>
      )}

      {/* Recent */}
      {!!data?.recent.length && (
        <details className="mt-5">
          <summary className="cursor-pointer text-sm font-semibold text-content">Últimas aproximações</summary>
          <ul className="mt-1 divide-y divide-line-subtle">
            {data.recent.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-3 py-2 text-[13px]">
                <span className="min-w-0 break-words text-content-secondary">
                  {when(t.occurredAt)} · {t.merchant ?? 'Sem estabelecimento'} · {t.cardName ?? 'cartão sem nome'}
                  <span className="block text-[12px] text-content-tertiary">{STATUS_LABEL[t.status]}</span>
                </span>
                {t.amount !== null && <span className="shrink-0 tabular-nums text-content"><MoneyText value={t.amount} currency={t.currency ?? undefined} size="sm" /></span>}
              </li>
            ))}
          </ul>
        </details>
      )}

      <ConfirmModal
        isOpen={confirm !== null}
        onClose={() => setConfirm(null)}
        onConfirm={async () => {
          const which = confirm;
          setConfirm(null);
          await act(which === 'replace' ? { type: 'createToken' } : { type: 'revokeToken' }, which === 'replace' ? 'Novo token criado' : 'Token revogado');
        }}
        title={confirm === 'replace' ? 'Gerar outro token?' : 'Revogar o token?'}
        message={
          confirm === 'replace'
            ? 'O token atual para de funcionar na hora. Você vai precisar colar o novo no Atalhos.'
            : 'O Atalhos para de conseguir mandar compras até você gerar outro token.'
        }
        confirmText={confirm === 'replace' ? 'Gerar outro' : 'Revogar'}
        variant="warning"
        isLoading={busy}
      />
    </div>
  );
}
