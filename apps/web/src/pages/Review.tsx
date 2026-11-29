import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale/pt-BR';
import { CheckCircle2, AlertTriangle, CircleDashed, ArrowLeftRight } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { Badge, Button, Card, EmptyState, MoneyText } from '../components/ui';
import { useToastContext } from '../context/ToastContext';
import { parseDateFromAPI } from '../utils/format';
import { useDismissAllReview, useDismissReviewItem, useReview, useSetReviewNature, type ReconciliationItem } from '../hooks/api/useReview';
import { useAccounts } from '../hooks/api/useAccounts';
import { useDefaultHousehold } from '../hooks/useDefaultHousehold';
import { plural } from '../utils/format';

const STATUS = {
  OK: { label: 'Confere', tone: 'positive' as const, icon: CheckCircle2 },
  DIVERGENT: { label: 'Diferença', tone: 'warning' as const, icon: AlertTriangle },
  NOT_ENOUGH_DATA: { label: 'Aguardando dados', tone: 'neutral' as const, icon: CircleDashed },
};

const ddmm = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}`;

function ReconciliationRow({ item }: { item: ReconciliationItem }) {
  const s = STATUS[item.status];
  return (
    <li className="flex items-start justify-between gap-3 py-3">
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 text-[15px] font-medium text-content">
          {item.accountName}
          <Badge tone={s.tone} icon={s.icon}>{s.label}</Badge>
        </p>
        <p className="mt-0.5 text-[13px] text-content-secondary">
          {item.kind === 'CARD_DEBT' ? 'Dívida do cartão' : 'Variação do saldo'}
          {item.period ? ` entre os saldos de ${ddmm(item.period.from)} e ${ddmm(item.period.to)}` : ''} · {item.message}
        </p>
      </div>
      {item.expected !== null && (
        <div className="shrink-0 text-right text-[13px] tabular-nums">
          <div className="text-content-secondary">Banco <MoneyText value={item.expected} /></div>
          <div className="text-content-secondary">Recta <MoneyText value={item.computed} /></div>
          {item.status === 'DIVERGENT' && (
            <div className="font-semibold text-warning">Diferença <MoneyText value={item.difference} /></div>
          )}
        </div>
      )}
    </li>
  );
}

const Review = () => {
  const { data, isLoading } = useReview();
  const { householdId } = useDefaultHousehold();
  const { data: accountsData } = useAccounts({ householdId: householdId ?? '' });
  const accounts = accountsData?.accounts ?? [];
  const dismiss = useDismissReviewItem();
  const dismissAll = useDismissAllReview();
  const setNature = useSetReviewNature();
  const { success } = useToastContext();

  const unmatched = data?.unmatchedTransfers ?? [];
  const divergences = data?.reconciliation.filter((r) => r.status === 'DIVERGENT').length ?? 0;
  const accountName = (id?: string) => accounts.find((a) => a.id === id)?.name ?? '';

  return (
    <div className="space-y-6">
      <PageHeader
        title="Pendências"
        description={
          isLoading
            ? 'Conferindo…'
            : unmatched.length + divergences === 0
              ? 'Nada para revisar: tudo confere com os bancos'
              : `${plural(unmatched.length, 'transferência sem par', 'transferências sem par')} · ${plural(divergences, 'diferença', 'diferenças')} com o banco`
        }
      />

      <Card padding="lg">
        <h2 className="font-rounded text-lg font-semibold text-content">Conferência com os bancos</h2>
        <p className="mt-1 text-sm text-content-secondary">
          Compara o que o banco informa com o que as transações importadas somam. Diferenças são mostradas, nunca corrigidas sozinhas.
        </p>
        <ul className="mt-2 divide-y divide-line-subtle">
          {(data?.reconciliation ?? []).map((item) => (
            <ReconciliationRow key={`${item.accountId}-${item.kind}`} item={item} />
          ))}
        </ul>
      </Card>

      <Card padding="lg">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-rounded text-lg font-semibold text-content">Transferências sem par</h2>
          {unmatched.length > 1 && (
            <Button
              variant="secondary"
              size="sm"
              isLoading={dismissAll.isPending}
              onClick={async () => {
                if (!window.confirm(`Marcar as ${unmatched.length} transferências como certas? Elas continuam como estão, só saem desta lista.`)) return;
                const r = await dismissAll.mutateAsync();
                success(`${plural(r.dismissed, 'transferência marcada como certa', 'transferências marcadas como certas')}`);
              }}
            >
              Está tudo certo
            </Button>
          )}
        </div>
        <p className="mt-1 text-sm text-content-secondary">
          Movimentos entre suas contas (ou pagamentos de fatura) em que o Recta não achou o outro lado — normalmente contas que não
          estão conectadas. Não contam como receita nem despesa. Aplicações e rendimentos automáticos não aparecem aqui.
        </p>
        {unmatched.length === 0 ? (
          <EmptyState icon={ArrowLeftRight} title="Nenhuma transferência pendente" />
        ) : (
          <ul className="mt-2 divide-y divide-line-subtle">
            {unmatched.map((t) => {
              const out = (t.signedAmount ?? 0) < 0;
              return (
                <li key={t.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="truncate text-[15px] font-medium text-content">{t.description}</p>
                    <p className="text-[13px] text-content-secondary">
                      {format(parseDateFromAPI(String(t.date)), 'dd/MM/yyyy', { locale: ptBR })} · {accountName(t.accountId)} ·{' '}
                      {t.isBillPayment ? 'pagamento de fatura' : 'transferência interna'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <MoneyText value={t.signedAmount ?? 0} sign="always" tone="semantic" className="me-2 font-semibold" />
                    <Button size="sm" variant="secondary" isLoading={dismiss.isPending} onClick={async () => { await dismiss.mutateAsync(t.id); success('Mantida como transferência.'); }}>
                      Está certo
                    </Button>
                    <Button
                      size="sm"
                      variant="tertiary"
                      onClick={async () => {
                        await setNature.mutateAsync({ transactionId: t.id, nature: out ? 'EXPENSE' : 'INCOME' });
                        success(out ? 'Agora conta como despesa.' : 'Agora conta como receita.');
                      }}
                    >
                      {out ? 'É despesa' : 'É receita'}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
};

export default Review;
