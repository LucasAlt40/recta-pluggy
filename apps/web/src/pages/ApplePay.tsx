/**
 * Apple Pay (iPhone Shortcuts): what was tapped and where each purchase stands, which account each
 * Wallet card stands for, and the token the Shortcut uses.
 */
import { useEffect, useState } from 'react';
import { Copy, KeyRound, Trash2 } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { Badge, Button, MoneyText, Select } from '../components/ui';
import ConfirmModal from '../components/ConfirmModal';
import { PendingItem } from '../components/pending/PendingItem';
import { WaitingTap, when } from '../components/wallet/WaitingTap';
import { useToastContext } from '../context/ToastContext';
import { usePending } from '../hooks/api/usePending';
import { useMarkWalletSeen, useWallet, useWalletAction, type WalletAction, type WalletTap } from '../hooks/api/useWallet';

const STATUS_LABEL: Record<WalletTap['status'], string> = {
  CREATED: 'Pendente criado',
  DUPLICATE: 'Repetido (ignorado)',
  UNMAPPED_CARD: 'Esperando cartão',
  NO_AMOUNT: 'Esperando valor',
  FOREIGN: 'Esperando valor em reais',
  IGNORED: 'Ignorado',
};

const ApplePayPage = () => {
  const { data } = useWallet();
  const { data: pending } = usePending('open');
  const markSeen = useMarkWalletSeen();
  const entries = pending?.entries.filter((e) => e.origin === 'APPLE_PAY') ?? [];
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

  // Seeing this page is seeing the new purchases: no notice for them later.
  const newest = data?.unseen[0]?.receivedAt;
  const { mutate: seen } = markSeen;
  useEffect(() => {
    if (newest) seen(newest);
  }, [newest, seen]);

  return (
    <div>
      <PageHeader title="Apple Pay" description="Cada aproximação vira um pendente, que dá baixa sozinho quando a compra chega do banco." />

      {!!data?.waiting.length && (
        <div className="surface-card p-4 sm:p-6 mb-4 sm:mb-6">
          <h2 className="card-title mb-1">Esperando você ({data.waiting.length})</h2>
          <ul className="divide-y divide-line-subtle">
            {data.waiting.map((t) => (
              <WaitingTap key={t.id} tap={t} accounts={data.accounts} act={act} busy={busy} />
            ))}
          </ul>
        </div>
      )}

      <div className="surface-card p-4 sm:p-6 mb-4 sm:mb-6">
        <h2 className="card-title mb-1">Aguardando o banco</h2>
        {entries.length ? (
          <ul className="divide-y divide-line-subtle">
            {entries.map((e) => (
              <PendingItem key={e.id} entry={e} suggestions={pending?.suggestions.filter((s) => s.entryId === e.id)} />
            ))}
          </ul>
        ) : (
          <p className="text-sm font-light text-content-tertiary">Nenhuma compra do Apple Pay esperando o banco.</p>
        )}
      </div>

      {!!data?.recent.length && (
        <div className="surface-card p-4 sm:p-6 mb-4 sm:mb-6">
          <h2 className="card-title mb-1">Últimas aproximações</h2>
          <ul className="divide-y divide-line-subtle">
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
        </div>
      )}

      <div className="surface-card p-4 sm:p-6 mb-4 sm:mb-6">
        <h2 className="card-title mb-2">Cartões da Carteira</h2>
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
      </div>

      <div className="surface-card p-4 sm:p-6 mb-4 sm:mb-6">
        <h2 className="card-title mb-2">Configurar no iPhone</h2>
        <p className="text-sm font-light text-content-tertiary mb-4">
          A automação "Transação" do app Atalhos manda cada aproximação para este endereço, com o token.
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
      </div>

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
};

export default ApplePayPage;
