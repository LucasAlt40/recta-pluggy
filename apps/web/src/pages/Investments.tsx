/** Investment positions imported from the banks (M12). */
import { Link } from 'react-router-dom';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale/pt-BR';
import { LineChart, Info } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { Badge, Card, EmptyState, MoneyText, Switch } from '../components/ui';
import { parseDateFromAPI } from '../utils/format';
import { useInvestments, useToggleInvestment, type InvestmentPosition } from '../hooks/api/useInvestments';

const TYPE_LABEL: Record<string, string> = {
  FIXED_INCOME: 'Renda fixa',
  MUTUAL_FUND: 'Fundos',
  SECURITY: 'Previdência e títulos',
  EQUITY: 'Ações e FIIs',
  ETF: 'ETFs',
  COE: 'COE',
  OTHER: 'Outros',
};
const label = (t: string) => TYPE_LABEL[t] ?? t;
const fmt = (ymd: string) => format(parseDateFromAPI(ymd), 'dd/MM/yyyy', { locale: ptBR });


/** "CDB - NU FINANCEIRA S.A. - SOCIEDADE DE CREDITO…" → "CDB · Nu Financeira". */
function investmentName(raw: string): string {
  const [kind, ...rest] = raw.split(/\s+-\s+/);
  const issuer = rest.join(' - ').replace(/\s+(S\.?\s?A\.?|LTDA)(?=\s|$).*$/i, '').trim();
  if (!issuer || kind.length > 12) return raw;
  const pretty = issuer.toLocaleLowerCase('pt-BR').replace(/(^|\s)(\p{L})/gu, (_m, sp: string, l: string) => sp + l.toLocaleUpperCase('pt-BR'));
  return `${kind} · ${pretty}`;
}

function rateText(p: InvestmentPosition) {
  if (p.rate == null) return null;
  if (p.rateType === 'CDI' || p.rateType === 'SELIC') return `${p.rate.toLocaleString('pt-BR')}% do ${p.rateType}`;
  if (p.rateType) return `${p.rateType} + ${p.rate.toLocaleString('pt-BR')}%`;
  return `${p.rate.toLocaleString('pt-BR')}% a.a.`;
}

function Row({ p }: { p: InvestmentPosition }) {
  const toggle = useToggleInvestment();
  const details = [p.institution, p.subtype, rateText(p), p.dueDate ? `vence ${fmt(p.dueDate)}` : null].filter(Boolean).join(' · ');
  return (
    <li className={`flex items-center justify-between gap-3 py-3 ${p.isActive && p.includeInNetWorth ? '' : 'opacity-60'}`}>
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 text-[15px] font-medium text-content">
          <span className="truncate" title={p.name}>{investmentName(p.name)}</span>
          {!p.isActive && <Badge tone="neutral">Resgatado</Badge>}
        </p>
        <p className="text-[13px] text-content-secondary">{details}</p>
        {p.amountOriginal != null && p.isActive && (
          <p className="text-[12px] text-content-tertiary">
            Aplicado {p.amountOriginal.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
            {p.amountProfit != null ? ` · rendimento ${p.amountProfit.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}` : ''}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-3">
        <MoneyText value={p.isActive ? p.balance : 0} size="md" />
        {p.isActive && (
          <Switch checked={p.includeInNetWorth} onChange={(v) => toggle.mutate({ id: p.id, includeInNetWorth: v })} label="Contar no patrimônio" />
        )}
      </div>
    </li>
  );
}

const Investments = () => {
  const { data, isLoading } = useInvestments();
  const positions = data?.positions ?? [];
  const types = [...new Set(positions.map((p) => p.type))];
  const automatic = data?.automaticallyInvested ?? [];
  return (
    <div className="space-y-6">
      <PageHeader title="Investimentos" description={isLoading ? 'Carregando…' : 'Posições informadas pelos bancos via Open Finance · entram no patrimônio'} />

      <Card padding="lg">
        <div className="flex items-baseline justify-between">
          <p className="text-sm text-content-secondary">Total investido</p>
          <MoneyText value={data?.total ?? 0} size="xl" />
        </div>
        {data && Object.keys(data.byType).length > 1 && (
          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-content-secondary">
            {Object.entries(data.byType).map(([t, v]) => (
              <li key={t}>
                {label(t)}: <MoneyText value={v} size="sm" className="!text-[13px]" />
              </li>
            ))}
          </ul>
        )}
        {automatic.length > 0 && (
          <p className="mt-3 flex items-start gap-1.5 text-[12px] text-content-tertiary">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              Aplicação automática do banco já está no saldo das contas (não soma de novo):{' '}
              {automatic.map((a) => `${a.name} ${a.amount.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}`).join(' · ')}.
            </span>
          </p>
        )}
      </Card>

      {positions.length === 0 && !isLoading ? (
        <Card padding="lg">
          <EmptyState
            icon={LineChart}
            title="Nenhum investimento informado pelos bancos"
            description="Quando houver CDB, fundos, Tesouro ou previdência nas contas conectadas, eles aparecem aqui sozinhos."
          />
        </Card>
      ) : (
        types.map((t) => (
          <Card key={t} padding="lg">
            <h2 className="font-rounded text-lg font-semibold text-content">{label(t)}</h2>
            <ul className="mt-1 divide-y divide-line-subtle">
              {positions.filter((p) => p.type === t).map((p) => (
                <Row key={p.id} p={p} />
              ))}
            </ul>
          </Card>
        ))
      )}
      <p className="text-[12px] text-content-tertiary">
        Investimentos fora dos bancos conectados (corretoras, por exemplo) podem ser cadastrados em{' '}
        <Link to="/app/assets" className="text-brand hover:underline">Bens e dívidas</Link>.
      </p>
    </div>
  );
};

export default Investments;
