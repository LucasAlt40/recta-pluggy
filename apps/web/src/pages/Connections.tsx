import { FormEvent, useState } from 'react';
import { formatDistanceToNow, format } from 'date-fns';
import { ptBR } from 'date-fns/locale/pt-BR';
import { AlertTriangle, CheckCircle2, CircleDashed, ExternalLink, Landmark, Loader2, Plug, RefreshCw, Trash2 } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import ConfirmModal from '../components/ConfirmModal';
import { Badge, Button, Card, EmptyState, Field, Input, MoneyText } from '../components/ui';
import type { Tone } from '../components/ui';
import { useToastContext } from '../context/ToastContext';
import {
  Connection,
  ConnectionHealth,
  useAddConnection,
  useConnections,
  useRemoveConnection,
  useSyncConnection,
} from '../hooks/api/useConnections';

const HEALTH: Record<ConnectionHealth, { label: string; tone: Tone; icon: typeof CheckCircle2 }> = {
  OK: { label: 'Em dia', tone: 'positive', icon: CheckCircle2 },
  SYNCING: { label: 'Atualizando', tone: 'info', icon: Loader2 },
  PARTIAL: { label: 'Parcial', tone: 'warning', icon: AlertTriangle },
  NEEDS_ACTION: { label: 'Precisa de atenção', tone: 'negative', icon: AlertTriangle },
  ERROR: { label: 'Falhou', tone: 'warning', icon: AlertTriangle },
  UNKNOWN: { label: 'Aguardando', tone: 'neutral', icon: CircleDashed },
};

const ACCOUNT_TYPE: Record<string, string> = {
  CHECKING: 'Conta corrente',
  SAVINGS: 'Poupança',
  CREDIT: 'Cartão de crédito',
  INVESTMENT: 'Investimento',
  CASH: 'Dinheiro',
};

const ago = (iso: string | null) => (iso ? formatDistanceToNow(new Date(iso), { addSuffix: true, locale: ptBR }) : 'nunca');
const at = (iso: string | null) => (iso ? format(new Date(iso), "dd/MM 'às' HH:mm", { locale: ptBR }) : '');

/** Data older than this is flagged as stale (Meu Pluggy refreshes once a day). */
const STALE_MS = 36 * 3_600_000;

function ConnectionCard({ connection }: { connection: Connection }) {
  const { success, error, info } = useToastContext();
  const sync = useSyncConnection();
  const remove = useRemoveConnection();
  const [confirmRemove, setConfirmRemove] = useState(false);
  const health = HEALTH[connection.health];
  const stale = connection.providerUpdatedAt && Date.now() - new Date(connection.providerUpdatedAt).getTime() > STALE_MS;
  // The daily Pluggy refresh did not happen at its time: "Em dia" would be misleading.
  const next = connection.nextAutoSyncAt ? new Date(connection.nextAutoSyncAt) : null;
  const late = connection.health === 'OK' && next !== null && next.getTime() < Date.now() - 15 * 60_000;
  const badge = late ? { label: 'Atualização atrasada', tone: 'warning' as Tone, icon: AlertTriangle } : health;
  const BadgeIcon = badge.icon;
  const initial = (connection.institutionName ?? '?').charAt(0).toUpperCase();

  const handleSync = async () => {
    try {
      const result = await sync.mutateAsync(connection.id);
      if (result.outcome === 'FAILED') error('A verificação falhou. Veja o motivo no cartão.');
      else if (result.outcome === 'SKIPPED') info('Já existe uma verificação em andamento.');
      else success('Conexão verificada.');
    } catch (e) {
      error(e instanceof Error ? e.message : 'Não foi possível verificar agora.');
    }
  };

  return (
    <Card padding="lg" className="space-y-4">
      {/* Phones: buttons go to their own row so the text keeps the full width. */}
      <div className="flex flex-wrap items-start gap-3">
        <div
          className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl font-rounded text-lg font-bold text-white"
          style={{ backgroundColor: connection.institutionColor ?? '#5B3DF5' }}
          aria-hidden="true"
        >
          {initial}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-rounded text-lg font-semibold text-content truncate">{connection.institutionName ?? 'Instituição'}</h2>
            <Badge tone={badge.tone} icon={BadgeIcon}>{badge.label}</Badge>
            {connection.isOpenFinance && <Badge tone="neutral">Open Finance</Badge>}
          </div>
          <p className="mt-1 text-sm text-content-secondary">
            Dados do banco atualizados {ago(connection.providerUpdatedAt)}
            {stale && <span className="ms-1 font-medium text-warning">(desatualizados)</span>}
            <span className="text-content-tertiary"> · verificado {ago(connection.lastCheckAt)}</span>
          </p>
          {next && (
            <p className="text-[13px] text-content-tertiary">
              {late
                ? `A Pluggy devia ter atualizado ${at(next.toISOString())}; o Recta tenta de novo a cada 30 min.`
                : `Próxima atualização pela Pluggy: ${at(next.toISOString())}.`}
            </p>
          )}
        </div>
        <div className="flex w-full flex-shrink-0 justify-end gap-1 sm:w-auto">
          <Button variant="secondary" size="sm" icon={RefreshCw} isLoading={sync.isPending} onClick={handleSync}>
            Verificar
          </Button>
          <Button variant="ghost" size="sm" icon={Trash2} aria-label="Remover conexão" onClick={() => setConfirmRemove(true)} />
        </div>
      </div>

      {connection.errorMessage && (
        <div className={`rounded-xl px-4 py-3 text-sm ${connection.health === 'NEEDS_ACTION' ? 'bg-negative-soft text-negative-on-soft' : 'bg-surface-sunken text-content-secondary'}`}>
          {connection.errorMessage}
          {connection.errorCode && <span className="ms-1 opacity-70">({connection.errorCode})</span>}
          {connection.health === 'NEEDS_ACTION' && (
            <a href="https://meu.pluggy.ai" target="_blank" rel="noopener noreferrer" className="ms-2 inline-flex items-center gap-1 font-semibold underline">
              Abrir Meu Pluggy <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          )}
        </div>
      )}

      {connection.accounts.length > 0 ? (
        <ul className="divide-y divide-line-subtle">
          {connection.accounts.map((account) => (
            <li key={account.id} className="flex items-center justify-between gap-3 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-[15px] font-medium text-content">{account.name}</p>
                <p className="text-[13px] text-content-tertiary">
                  {ACCOUNT_TYPE[account.type] ?? account.type}
                  {account.numberMasked ? ` · ${account.numberMasked}` : ''}
                  {!account.isActive ? ' · inativa' : ''}
                </p>
              </div>
              <div className="text-right">
                {account.type === 'CREDIT' && account.sharedLimitAccountId ? (
                  <p className="text-[12px] text-content-tertiary">
                    usa o limite do {connection.accounts.find((a) => a.id === account.sharedLimitAccountId)?.name ?? 'outro cartão'}
                  </p>
                ) : account.type === 'CREDIT' ? (
                  <>
                    <MoneyText value={account.balance} className="text-[15px] font-semibold text-content" />
                    <p className="text-[12px] text-content-tertiary">
                      usado{account.availableLimit !== null && account.availableLimit !== undefined ? ' · ' : ''}
                      {account.availableLimit !== null && account.availableLimit !== undefined && (
                        <>disponível <MoneyText value={account.availableLimit} /></>
                      )}
                    </p>
                  </>
                ) : (
                  <MoneyText value={account.balance} className="text-[15px] font-semibold text-content" />
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-content-tertiary">Nenhuma conta importada ainda.</p>
      )}

      <p className="text-[12px] text-content-tertiary">
        Item {connection.pluggyItemId}
        {connection.lastRun && (
          <>
            {' · '}última verificação {at(connection.lastRun.startedAt)}: {OUTCOME[connection.lastRun.outcome] ?? connection.lastRun.outcome}
          </>
        )}
        {connection.consentExpiresAt && <> · consentimento até {format(new Date(connection.consentExpiresAt), 'dd/MM/yyyy')}</>}
      </p>

      <ConfirmModal
        isOpen={confirmRemove}
        onClose={() => setConfirmRemove(false)}
        onConfirm={async () => {
          await remove.mutateAsync(connection.id);
          setConfirmRemove(false);
          success('Conexão removida. As contas importadas ficaram como inativas.');
        }}
        title="Remover conexão?"
        message="O Recta para de sincronizar esta instituição. As contas e o histórico já importados continuam salvos, como inativos. A autorização em si é gerenciada no Meu Pluggy."
        confirmText="Remover"
        variant="danger"
        isLoading={remove.isPending}
      />
    </Card>
  );
}

const OUTCOME: Record<string, string> = {
  SUCCESS: 'dados importados',
  NO_CHANGES: 'sem novidades',
  PARTIAL: 'importação parcial',
  FAILED: 'falhou',
  SKIPPED: 'ignorada (já em andamento)',
  RUNNING: 'em andamento',
};

function AddConnectionForm({ compact }: { compact?: boolean }) {
  const [itemId, setItemId] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const add = useAddConnection();
  const { success, error } = useToastContext();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    try {
      const result = await add.mutateAsync(itemId.trim());
      setItemId('');
      if (result.result.outcome === 'FAILED') error('Conexão cadastrada, mas a primeira importação falhou. Veja o motivo abaixo.');
      else success('Conexão cadastrada e importada.');
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Não foi possível cadastrar.');
    }
  };

  return (
    <Card padding="lg">
      <h2 className="font-rounded text-lg font-semibold text-content">Adicionar conexão do Meu Pluggy</h2>
      {!compact && (
        <ol className="mt-2 list-decimal space-y-1 ps-5 text-sm text-content-secondary">
          <li>
            Conecte o banco no{' '}
            <a className="font-semibold text-brand underline" href="https://meu.pluggy.ai" target="_blank" rel="noopener noreferrer">
              Meu Pluggy
            </a>
            .
          </li>
          <li>No Dashboard da Pluggy, conecte esse item ao app de demonstração e copie o ID do item.</li>
          <li>Cole o ID aqui. O Recta importa as contas e passa a verificar sozinho a cada poucas horas.</li>
        </ol>
      )}
      <form onSubmit={submit} className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-start">
        <Field label="ID do item" error={formError} className="flex-1">
          <Input value={itemId} onChange={(e) => setItemId(e.target.value)} placeholder="00000000-0000-0000-0000-000000000000" autoComplete="off" spellCheck={false} />
        </Field>
        <Button type="submit" icon={Plug} isLoading={add.isPending} disabled={!itemId.trim()} className="sm:mt-7">
          Conectar
        </Button>
      </form>
    </Card>
  );
}

const Connections = () => {
  const { data, isLoading } = useConnections();
  const connections = data?.connections ?? [];
  const attention = connections.filter((c) => c.health === 'NEEDS_ACTION' || c.health === 'ERROR').length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Conexões"
        description={
          attention > 0
            ? `${attention} ${attention === 1 ? 'conexão precisa' : 'conexões precisam'} de atenção`
            : 'Suas instituições conectadas pelo Meu Pluggy'
        }
      />

      {data && !data.configured && (
        <Card padding="lg" className="border border-warning/30">
          <h2 className="font-rounded text-lg font-semibold text-content">Pluggy não configurada</h2>
          <p className="mt-1 text-sm text-content-secondary">
            Defina <code>PLUGGY_CLIENT_ID</code> e <code>PLUGGY_CLIENT_SECRET</code> em <code>apps/api/.env</code> com as credenciais do
            app do Meu Pluggy e reinicie a API.
          </p>
        </Card>
      )}

      {isLoading ? null : connections.length === 0 ? (
        <>
          <Card padding="lg">
            <EmptyState
              icon={Landmark}
              title="Nenhuma instituição conectada"
              description="Conecte seus bancos para que saldos e movimentações entrem sozinhos no Recta."
            />
          </Card>
          {data?.configured && <AddConnectionForm />}
        </>
      ) : (
        <>
          {connections.map((c) => (
            <ConnectionCard key={c.id} connection={c} />
          ))}
          {data?.configured && <AddConnectionForm compact />}
        </>
      )}
    </div>
  );
};

export default Connections;
