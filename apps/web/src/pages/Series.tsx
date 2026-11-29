/** Subscriptions, fixed bills and income found in the bank history (M10). */
import { useMemo, useState } from 'react';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale/pt-BR';
import { Check, EyeOff, RefreshCw, TrendingUp, Undo2, Pencil, Repeat } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { Badge, Button, Card, EmptyState, IconButton, MoneyText, SegmentedControl } from '../components/ui';
import { useToastContext } from '../context/ToastContext';
import { parseDateFromAPI } from '../utils/format';
import { useDetectSeries, useRecurringSeries, useUpdateSeries, type RecurringSeries } from '../hooks/api/useRecurringSeries';
import { plural } from '../utils/format';

const fmt = (ymd: string | null) => (ymd ? format(parseDateFromAPI(ymd), "dd 'de' MMM", { locale: ptBR }) : '');
const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const GROUPS: Array<{ kind: RecurringSeries['kind']; title: string; hint: string }> = [
  { kind: 'INCOME', title: 'Receitas', hint: 'Entram todo mês' },
  { kind: 'SUBSCRIPTION', title: 'Assinaturas', hint: 'Mesmo valor, no cartão' },
  { kind: 'BILL', title: 'Contas fixas', hint: 'Boletos, débitos, tarifas e empréstimos' },
];

function SeriesRow({ s }: { s: RecurringSeries }) {
  const update = useUpdateSeries();
  const { success } = useToastContext();
  const set = async (status: RecurringSeries['status'], message: string) => {
    await update.mutateAsync({ id: s.id, status });
    success(message);
  };
  const rename = async () => {
    const name = window.prompt('Nome', s.name)?.trim();
    if (name && name !== s.name) await update.mutateAsync({ id: s.id, name });
  };
  const variable = s.kind !== 'SUBSCRIPTION' && s.maxAmount > s.minAmount * 1.05;
  return (
    <li className={`flex items-center justify-between gap-3 py-3 ${s.status === 'IGNORED' || !s.isActive ? 'opacity-60' : ''}`}>
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 text-[15px] font-medium text-content">
          {s.name}
          {s.status === 'CONFIRMED' && <Badge tone="positive" icon={Check}>Confirmada</Badge>}
          {s.status === 'IGNORED' && <Badge tone="neutral">Ignorada</Badge>}
          {s.cadence === 'YEARLY' && <Badge tone="info">Anual</Badge>}
          {s.previousAmount !== null && s.priceChangedAt && (
            <Badge tone={s.lastAmount > s.previousAmount ? 'warning' : 'positive'} icon={TrendingUp}>
              {s.lastAmount > s.previousAmount ? 'Subiu' : 'Baixou'} de {brl(s.previousAmount)} em {fmt(s.priceChangedAt)}
            </Badge>
          )}
        </p>
        <p className="text-[13px] text-content-secondary">
          {s.isActive
            ? `Próxima ${s.nextExpectedAt ? `por volta de ${fmt(s.nextExpectedAt)}` : ''}`
            : `Parou: a última foi em ${fmt(s.lastSeenAt)}`}
          {` · ${s.occurrences}x desde ${format(parseDateFromAPI(s.firstSeenAt), 'MMM/yy', { locale: ptBR })}`}
          {variable ? ` · varia de ${brl(s.minAmount)} a ${brl(s.maxAmount)}` : ''}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <MoneyText value={s.direction === 'IN' ? s.expectedAmount : -s.expectedAmount} size="md" tone="semantic" />
        {s.status !== 'CONFIRMED' && s.status !== 'IGNORED' && (
          <IconButton icon={Check} label="Confirmar" variant="ghost" onClick={() => set('CONFIRMED', 'Confirmada')} />
        )}
        {s.status !== 'IGNORED' ? (
          <IconButton icon={EyeOff} label="Não é recorrente (ignorar)" variant="ghost" onClick={() => set('IGNORED', 'Ignorada: sai da previsão')} />
        ) : (
          <IconButton icon={Undo2} label="Voltar a considerar" variant="ghost" onClick={() => set('SUGGESTED', 'Voltou para a previsão')} />
        )}
        <IconButton icon={Pencil} label="Renomear" variant="ghost" onClick={rename} />
      </div>
    </li>
  );
}

const Series = () => {
  const { data: series = [], isLoading } = useRecurringSeries();
  const detect = useDetectSeries();
  const { success } = useToastContext();
  const [show, setShow] = useState<'ACTIVE' | 'STOPPED' | 'IGNORED'>('ACTIVE');

  const visible = useMemo(
    () =>
      series.filter((s) =>
        show === 'IGNORED' ? s.status === 'IGNORED' : s.status !== 'IGNORED' && (show === 'ACTIVE' ? s.isActive : !s.isActive),
      ),
    [series, show],
  );
  const active = series.filter((s) => s.isActive && s.status !== 'IGNORED');
  const monthlyOut = active.filter((s) => s.direction === 'OUT').reduce((t, s) => t + s.monthlyAmount, 0);
  const subscriptions = active.filter((s) => s.kind === 'SUBSCRIPTION').reduce((t, s) => t + s.monthlyAmount, 0);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Recorrências"
        description={isLoading ? 'Carregando…' : `Encontradas no histórico dos bancos · ${brl(monthlyOut)}/mês em contas e assinaturas (${brl(subscriptions)} de assinaturas)`}
      >
        <Button
          variant="secondary"
          icon={RefreshCw}
          isLoading={detect.isPending}
          onClick={async () => {
            const r = await detect.mutateAsync();
            success(`${plural(r.found, 'recorrência', 'recorrências')} no histórico`);
          }}
        >
          Procurar de novo
        </Button>
      </PageHeader>

      <SegmentedControl
        label="Mostrar"
        options={[
          { value: 'ACTIVE', label: 'Ativas' },
          { value: 'STOPPED', label: 'Pararam' },
          { value: 'IGNORED', label: 'Ignoradas' },
        ]}
        value={show}
        onChange={(v) => setShow(v as typeof show)}
      />

      {visible.length === 0 && !isLoading ? (
        <Card padding="lg">
          <EmptyState icon={Repeat} title="Nada aqui" description="As recorrências aparecem depois de 3 meses de histórico com o mesmo pagamento." />
        </Card>
      ) : (
        GROUPS.map((g) => {
          const rows = visible.filter((s) => s.kind === g.kind);
          if (!rows.length) return null;
          const total = rows.reduce((t, s) => t + s.monthlyAmount, 0);
          return (
            <Card key={g.kind} padding="lg">
              <div className="flex items-baseline justify-between gap-3">
                <div>
                  <h2 className="font-rounded text-lg font-semibold text-content">{g.title}</h2>
                  <p className="text-[13px] text-content-secondary">{g.hint}</p>
                </div>
                {show === 'ACTIVE' && <span className="text-sm text-content-secondary">{brl(total)}/mês</span>}
              </div>
              <ul className="mt-2 divide-y divide-line-subtle">
                {rows.map((s) => (
                  <SeriesRow key={s.id} s={s} />
                ))}
              </ul>
            </Card>
          );
        })
      )}
      <p className="text-[12px] text-content-tertiary">
        O que estiver aqui (menos as ignoradas) entra na previsão de saldo do Início. Receitas e despesas que o Recta não encontrou podem ser
        cadastradas em <a href="/app/recurring" className="text-brand hover:underline">Lançamentos previstos</a>.
      </p>
    </div>
  );
};

export default Series;
