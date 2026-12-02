/**
 * Where the owner stands (M8): net worth, the month by accrual and by cash, the projection,
 * installments ahead and how fresh each bank's data is. Bills to pay are in HomeOverview. All numbers come from the server.
 */
import { useWho } from '../../context/WhoContext';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale/pt-BR';
import { AlertTriangle, Car, CheckCircle2, ChevronDown, Landmark, RefreshCw, Users } from 'lucide-react';
import { Badge, Card, MoneyText, Skeleton } from '../ui';
import { parseDateFromAPI } from '../../utils/format';
import { usePosition, type AssetGroup, type ConnectionFreshness, type Position } from '../../hooks/api/usePosition';
import { useProjection, type Projection } from '../../hooks/api/useRecurringSeries';
import { plural } from '../../utils/format';

const GROUPS: Array<{ id: AssetGroup; label: string }> = [
  { id: 'CASH', label: 'Contas' },
  { id: 'INVESTMENTS', label: 'Investimentos' },
  { id: 'MANUAL_ASSETS', label: 'Bens' },
  { id: 'CARD_DEBT', label: 'Cartões (inclui parcelas futuras)' },
  { id: 'MANUAL_DEBTS', label: 'Financiamentos e outras dívidas' },
];

const monthName = (ym: string) => format(parseDateFromAPI(`${ym}-01`), 'MMM yy', { locale: ptBR });
const dayMonth = (ymd: string) => format(parseDateFromAPI(ymd), "dd 'de' MMM", { locale: ptBR });

export function freshnessLabel(hoursAgo: number | null): string {
  if (hoursAgo === null) return 'sem dados ainda';
  if (hoursAgo < 1) return 'agora há pouco';
  if (hoursAgo < 24) return `há ${hoursAgo}h`;
  const days = Math.floor(hoursAgo / 24);
  return days === 1 ? 'há 1 dia' : `há ${days} dias`;
}

function Sparkline({ points }: { points: number[] }) {
  if (points.length < 2) return null;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const d = points.map((v, i) => `${(i / (points.length - 1)) * 100},${28 - ((v - min) / span) * 26}`).join(' ');
  return (
    <svg viewBox="0 0 100 30" preserveAspectRatio="none" className="mt-3 h-10 w-full" aria-hidden="true">
      <polyline points={d} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" className="text-brand" />
    </svg>
  );
}

function NetWorthCard({ data }: { data: Position }) {
  const [open, setOpen] = useState(false);
  const nw = data.netWorth;
  const history = data.netWorthHistory.map((p) => p.total);
  return (
    <Card padding="lg" className="flex flex-col">
      <p className="text-sm font-medium text-content-secondary">Patrimônio</p>
      <MoneyText value={nw.total} size="xl" className="mt-1" />
      <p className="mt-1 text-[13px] text-content-secondary">
        Bens <MoneyText value={nw.assets} size="sm" className="font-medium" /> · Dívidas <MoneyText value={nw.liabilities} size="sm" className="font-medium" />
      </p>
      <Sparkline points={history} />
      {history.length > 0 && history.length < 2 && (
        <p className="mt-2 text-[12px] text-content-tertiary">A evolução aparece a partir do 2º dia de dados dos bancos.</p>
      )}
      <ul className="mt-3 space-y-1.5 text-[14px]">
        {GROUPS.filter((g) => nw.groups[g.id] !== 0 || g.id === 'INVESTMENTS').map((g) => (
          <li key={g.id} className="flex justify-between gap-3">
            <span className="text-content-secondary">{g.label}</span>
            <MoneyText value={nw.groups[g.id]} size="sm" />
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[12px] text-content-tertiary">
        Investimentos vêm dos bancos (<Link to="/app/investments" className="text-brand hover:underline">ver posições</Link>); os de fora entram em{' '}
        <Link to="/app/assets" className="text-brand hover:underline">Bens</Link>.
      </p>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="mt-3 inline-flex items-center gap-1 self-start text-[13px] font-medium text-brand hover:underline"
        aria-expanded={open}
      >
        {open ? 'Esconder detalhes' : 'Ver por conta'}
        <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open && (
        <ul className="mt-2 divide-y divide-line-subtle text-[13px]">
          {[...nw.items].sort((a, b) => b.amount - a.amount).map((i) => (
            <li key={i.id} className="flex justify-between gap-3 py-1.5">
              <span className="truncate text-content-secondary">{i.name}</span>
              <MoneyText value={i.amount} size="sm" className="font-medium" />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Cash view of the month. The accrual one (purchases on their day) is the income/expense card next to it. */
function CashCard({ data }: { data: Position }) {
  const { cash } = data.month;
  // The average mixes the owner's and the family's spending: shown only with everything.
  const { who } = useWho();
  const avg = who === 'all' ? data.historicalAverage : null;
  const Row = ({ label, value, strong }: { label: string; value: number; strong?: boolean }) => (
    <li className={`flex justify-between gap-3 ${strong ? 'border-t border-line-subtle pt-1.5 font-semibold text-content' : 'text-content-secondary'}`}>
      <span>{label}</span>
      <MoneyText value={value} size="sm" tone={strong ? 'semantic' : 'neutral'} />
    </li>
  );
  return (
    <Card padding="lg">
      <p className="text-[15px] font-semibold text-content">Caixa</p>
      <p className="text-[12px] text-content-tertiary">O que entrou e saiu das contas</p>
      <ul className="mt-2 space-y-1.5 text-[14px]">
        <Row label="Entradas" value={cash.inflow} />
        <Row label="Saídas" value={-cash.outflow} />
        <Row label="Resultado" value={cash.result} strong />
      </ul>
      {cash.cardBillsPaid > 0 && (
        <p className="mt-1.5 text-[12px] text-content-tertiary">
          Das saídas, <MoneyText value={cash.cardBillsPaid} size="sm" className="!text-[12px] font-medium" /> foram faturas de cartão.
        </p>
      )}
      {avg && (
        <p className="mt-4 text-[12px] text-content-tertiary">
          {avg.months === 1 ? 'Média de 1 mês anterior' : `Média dos ${avg.months} meses anteriores`}: receitas <MoneyText value={avg.income} size="sm" className="!text-[12px]" /> · despesas{' '}
          <MoneyText value={avg.expense} size="sm" className="!text-[12px]" />
        </p>
      )}
    </Card>
  );
}

function CommitmentsCard({ data }: { data: Position }) {
  const c = data.commitments;
  const { who } = useWho();
  // Each month split into the owner's and the family's installments.
  const shown = c.months.map((m) => ({ ...m, total: who === 'all' ? m.total : who === 'family' ? m.family : m.total - m.family, family: who === 'all' ? m.family : 0 }));
  const months = shown.slice(0, 6);
  const total = who === 'all' ? c.total : shown.reduce((sum, m) => sum + m.total, 0);
  const max = Math.max(...months.map((m) => m.total), 1);
  return (
    <Card padding="lg">
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-[15px] font-semibold text-content">
          {who === 'mine' ? 'Suas parcelas a vencer' : who === 'family' ? 'Parcelas da família' : 'Parcelas a vencer'}
        </p>
        <MoneyText value={total} size="sm" />
      </div>
      <p className="text-[12px] text-content-tertiary">{plural(c.activePlans, 'compra parcelada', 'compras parceladas')} em andamento · por mês de vencimento</p>
      {total === 0 ? (
        <p className="mt-3 text-sm text-content-secondary">Nenhuma parcela futura.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {months.map((m) => (
            <li key={m.month} className="grid grid-cols-[52px_1fr_auto] items-center gap-2 text-[13px]">
              <span className="capitalize text-content-secondary">{monthName(m.month)}</span>
              <span className="relative h-2 overflow-hidden rounded-full bg-surface-sunken" aria-hidden="true">
                <span className="absolute inset-y-0 left-0 rounded-full bg-brand/70" style={{ width: `${(m.total / max) * 100}%` }} />
                <span className="absolute inset-y-0 left-0 rounded-full bg-brand" style={{ width: `${(m.family / max) * 100}%` }} />
              </span>
              <MoneyText value={m.total} size="sm" className="!text-[13px]" />
            </li>
          ))}
        </ul>
      )}
      {months.some((m) => m.family > 0) && (
        <p className="mt-2 flex items-center gap-1 text-[12px] text-content-tertiary">
          <Users className="h-3 w-3" aria-hidden="true" /> Parte escura: compras da família
        </p>
      )}
    </Card>
  );
}

function BalanceLine({ days }: { days: Projection['days'] }) {
  if (days.length < 2) return null;
  const values = days.map((d) => d.balance);
  const min = Math.min(...values, 0);
  const max = Math.max(...values, 0);
  const span = max - min || 1;
  const y = (v: number) => 38 - ((v - min) / span) * 36;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * 100},${y(v)}`).join(' ');
  return (
    <svg viewBox="0 0 100 40" preserveAspectRatio="none" className="mt-3 h-16 w-full" aria-hidden="true">
      <line x1="0" x2="100" y1={y(0)} y2={y(0)} stroke="currentColor" strokeDasharray="2 2" strokeWidth="1" vectorEffect="non-scaling-stroke" className="text-content-tertiary/50" />
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.75" vectorEffect="non-scaling-stroke" className={values[values.length - 1] < 0 ? 'text-negative' : 'text-brand'} />
    </svg>
  );
}

function ProjectionCard() {
  const { data: p } = useProjection();
  const { who } = useWho();
  const [all, setAll] = useState(false);
  if (!p) return null;
  if (who === 'family') return <FamilyProjectionCard p={p} />;
  const month = (ymd: string) => format(parseDateFromAPI(ymd), 'MMMM', { locale: ptBR });
  const events = all ? p.events : p.events.slice(0, 6);
  return (
    <Card padding="lg">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-[15px] font-semibold text-content">Quanto sobra nas contas</p>
        <p className="text-[12px] text-content-tertiary">
          {who === 'mine' ? 'Só seus gastos: faturas sem a parte da família, financiamento e recorrências' : 'Previsão com faturas, financiamento e recorrências'}
        </p>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2 sm:gap-3">
        <div>
          <p className="text-[12px] text-content-secondary">Hoje</p>
          <MoneyText value={p.startBalance} size="lg" className="!text-[15px] sm:!text-lg" />
          {p.expectedStartBalance !== p.startBalance && (
            <p className="text-[12px] text-content-tertiary">
              com pendentes <MoneyText value={p.expectedStartBalance} size="sm" className="!text-[12px]" />
            </p>
          )}
        </div>
        <div>
          <p className="text-[12px] text-content-secondary">Fim de {month(p.thisMonth.date)}</p>
          <MoneyText value={p.thisMonth.balance} size="lg" tone="semantic" className="!text-[15px] sm:!text-lg" />
        </div>
        <div>
          <p className="text-[12px] text-content-secondary">Fim de {month(p.nextMonth.date)}</p>
          <MoneyText value={p.nextMonth.balance} size="lg" tone="semantic" className="!text-[15px] sm:!text-lg" />
        </div>
      </div>
      <BalanceLine days={p.days} />
      <ul className="mt-3 divide-y divide-line-subtle text-[13px]">
        {events.map((e, i) => (
          <li key={`${e.date}-${i}`} className="flex items-center justify-between gap-3 py-1.5">
            <span className="min-w-0 truncate text-content-secondary">
              <span className="tabular-nums text-content-tertiary">{format(parseDateFromAPI(e.date), 'dd/MM')}</span> · {e.label}
              {e.note ? <span className="text-content-tertiary"> · {e.note}</span> : null}
            </span>
            <MoneyText value={e.amount} size="sm" sign="always" tone="semantic" className="shrink-0" />
          </li>
        ))}
      </ul>
      {p.events.length > 6 && (
        <button type="button" onClick={() => setAll((v) => !v)} className="mt-2 text-[13px] font-medium text-brand hover:underline">
          {all ? 'Mostrar menos' : `Ver todos os ${p.events.length} lançamentos previstos`}
        </button>
      )}
      <p className="mt-2 text-[12px] text-content-tertiary">
        Gastos do dia a dia que não se repetem não entram. <Link to="/app/series" className="text-brand hover:underline">Ver recorrências</Link>
      </p>
    </Card>
  );
}

/** The family's part ahead: what its purchases add to each bill, this month and the next. */
function FamilyProjectionCard({ p }: { p: Projection }) {
  const month = (ymd: string) => format(parseDateFromAPI(ymd), 'MMMM', { locale: ptBR });
  const events = p.events.filter((e) => e.amount < 0);
  return (
    <Card padding="lg">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-[15px] font-semibold text-content">Gastos previstos da família</p>
        <p className="text-[12px] text-content-tertiary">Compras marcadas como Família nas faturas</p>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2 sm:gap-3">
        <div>
          <p className="text-[12px] text-content-secondary">Até o fim de {month(p.thisMonth.date)}</p>
          <MoneyText value={p.thisMonth.outflow} size="lg" className="!text-[15px] sm:!text-lg" />
        </div>
        <div>
          <p className="text-[12px] text-content-secondary">Em {month(p.nextMonth.date)}</p>
          <MoneyText value={p.nextMonth.outflow} size="lg" className="!text-[15px] sm:!text-lg" />
        </div>
        <div>
          <p className="text-[12px] text-content-secondary">Total</p>
          <MoneyText value={p.thisMonth.outflow + p.nextMonth.outflow} size="lg" className="!text-[15px] sm:!text-lg" />
        </div>
      </div>
      {events.length === 0 ? (
        <p className="mt-3 text-sm text-content-secondary">Nenhum gasto da família previsto.</p>
      ) : (
        <ul className="mt-3 divide-y divide-line-subtle text-[13px]">
          {events.map((e, i) => (
            <li key={`${e.date}-${i}`} className="flex items-center justify-between gap-3 py-1.5">
              <span className="min-w-0 truncate text-content-secondary">
                <span className="tabular-nums text-content-tertiary">{format(parseDateFromAPI(e.date), 'dd/MM')}</span> · {e.label}
                {e.note ? <span className="text-content-tertiary"> · {e.note}</span> : null}
              </span>
              <MoneyText value={e.amount} size="sm" sign="always" tone="semantic" className="shrink-0" />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function FinancingCard({ data }: { data: Position }) {
  if (!data.financings.length) return null;
  const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  return (
    <Card padding="lg">
      <p className="text-[15px] font-semibold text-content">Financiamentos</p>
      <ul className="mt-2 divide-y divide-line-subtle">
        {data.financings.map((f) => {
          const n = f.next;
          return (
            <li key={f.id} className="py-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 text-[15px] font-medium text-content">
                    <span>
                      <Car className="me-2 inline h-4 w-4 align-[-2px] text-content-tertiary" aria-hidden="true" />
                      {f.name}
                    </span>
                    {n?.state === 'DUE_TODAY' && <Badge tone="warning">Vence hoje</Badge>}
                    {n?.state === 'OVERDUE' && <Badge tone="negative" icon={AlertTriangle}>Atrasada {plural(n.daysLate, 'dia', 'dias')}</Badge>}
                    {!n && <Badge tone="positive" icon={CheckCircle2}>Quitado</Badge>}
                  </p>
                  {n && (
                    <p className="text-[13px] text-content-secondary">
                      Parcela {n.number}/{f.totalInstallments} · vence {dayMonth(n.dueDate)}
                    </p>
                  )}
                </div>
                {n && (
                  <div className="shrink-0 sm:text-right">
                    <MoneyText value={n.amountDue} size="md" />
                    {n.lateCharges > 0 && (
                      <p className="text-[12px] text-negative">
                        inclui {brl(n.lateCharges)} de multa e juros
                      </p>
                    )}
                  </div>
                )}
              </div>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-surface-sunken" aria-hidden="true">
                <div className="h-full rounded-full bg-brand" style={{ width: `${(f.paid / f.totalInstallments) * 100}%` }} />
              </div>
              <p className="mt-1.5 text-[12px] text-content-secondary">
                {f.paid} de {f.totalInstallments} pagas · faltam {f.remaining} ({brl(f.remainingNominal)})
                {f.lastDueDate ? ` · última em ${format(parseDateFromAPI(f.lastDueDate), 'MMM/yyyy', { locale: ptBR })}` : ''}
              </p>
              {n && n.state !== 'OVERDUE' && (f.lateFee || f.dailyInterest) ? (
                <p className="text-[12px] text-content-tertiary">
                  Se atrasar: multa {brl(f.lateFee ?? 0)} + {brl(f.dailyInterest ?? 0)} por dia
                </p>
              ) : null}
              {n?.state === 'DUE_TODAY' && (
                <p className="text-[12px] text-content-tertiary">Quando o boleto aparecer no banco, a parcela é baixada sozinha.</p>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

const HEALTH_TONE: Record<ConnectionFreshness['health'], 'positive' | 'warning' | 'negative' | 'info' | 'neutral'> = {
  OK: 'positive',
  PARTIAL: 'warning',
  SYNCING: 'info',
  NEEDS_ACTION: 'negative',
  ERROR: 'negative',
  UNKNOWN: 'neutral',
};

function ConnectionsStrip({ data }: { data: Position }) {
  if (!data.connections.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-[13px]">
      <span className="inline-flex items-center gap-1 text-content-secondary">
        <Landmark className="h-3.5 w-3.5" aria-hidden="true" /> Dados dos bancos:
      </span>
      {data.connections.map((c) => {
        const stale = c.hoursAgo !== null && c.hoursAgo >= 30;
        const tone = stale && c.health === 'OK' ? 'warning' : HEALTH_TONE[c.health];
        return (
          <Link key={c.id} to="/app/connections" title={c.message ?? undefined}>
            <Badge tone={tone} icon={c.health === 'OK' && !stale ? RefreshCw : AlertTriangle}>
              {c.institution ?? 'Banco'} · {freshnessLabel(c.hoursAgo)}
            </Badge>
          </Link>
        );
      })}
    </div>
  );
}

/** The month by cash (follows the month picker). */
export function MonthPosition({ month }: { month: string }) {
  const { data, isLoading } = usePosition(month);
  if (isLoading) return <Skeleton className="h-[260px] rounded-xl" />;
  return data ? <CashCard data={data} /> : null;
}

/** Longer view, always as of today: projection, net worth, installments, financings, data freshness. */
export function PositionPanel() {
  const { data, isLoading } = usePosition(format(new Date(), 'yyyy-MM'));
  const { who } = useWho();
  if (isLoading) {
    return (
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Skeleton className="h-[260px] rounded-xl" />
        <Skeleton className="h-[260px] rounded-xl" />
      </div>
    );
  }
  if (!data) return null;
  return (
    <div className="space-y-4">
      <ProjectionCard />
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        <NetWorthCard data={data} />
        <div className="space-y-4">
          <CommitmentsCard data={data} />
          {who !== 'family' && <FinancingCard data={data} />}
        </div>
      </div>
      <ConnectionsStrip data={data} />
    </div>
  );
}
