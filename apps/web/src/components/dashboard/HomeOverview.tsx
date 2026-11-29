/**
 * Top of the home, in the order the owner reads it: available balance, each account, card bills
 * (with their totals), what is due and what is expected to come in. Always about today: the month
 * picker further down does not change these numbers.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale/pt-BR';
import { AlertTriangle, ChevronRight, Eye, EyeOff } from 'lucide-react';
import { BrandCard, Card, MoneyText, Skeleton, cardStyleFor, cn } from '../ui';
import RectaMark from '../RectaMark';
import { useDemoBlur } from '../../context/DemoBlurContext';
import { useI18n } from '../../context/I18nContext';
import { useTransactions } from '../../context/TransactionsContext';
import { usePosition, type UpcomingBill } from '../../hooks/api/usePosition';
import { useProjection, type ProjectionEvent } from '../../hooks/api/useRecurringSeries';
import { AccountType } from '../../lib/enums';
import { getAccountBalance, getCreditCardUsage } from '../../utils/accountBalance';
import { parseDateFromAPI } from '../../utils/format';
import type { Account } from '../../types';

const dayMonth = (ymd: string) => format(parseDateFromAPI(ymd), 'dd/MM');
const monthLong = (ymd: string) => format(parseDateFromAPI(ymd), 'MMMM', { locale: ptBR });

/** Card title with its total on the right and a link to the full screen. */
function SectionHeader({ title, hint, to, total }: { title: string; hint?: string; to: string; total?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-[17px] leading-6 text-content">
          <Link to={to} className="inline-flex items-center gap-0.5 hover:text-brand">
            {title}
            <ChevronRight className="h-4 w-4 shrink-0 text-content-tertiary" aria-hidden="true" />
          </Link>
        </h2>
        {hint && <p className="text-[12px] text-content-tertiary">{hint}</p>}
      </div>
      {total && <div className="shrink-0 text-end">{total}</div>}
    </div>
  );
}

function ColorMark({ account }: { account: Account }) {
  const style = cardStyleFor(account.type, account.color);
  const Icon = style.icon;
  return (
    <span
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-white"
      style={{ backgroundImage: `linear-gradient(135deg, ${style.from}, ${style.to})` }}
      aria-hidden="true"
    >
      <Icon className="h-4 w-4" strokeWidth={2.25} />
    </span>
  );
}

function BalanceHero({ total }: { total: number }) {
  const { t } = useI18n();
  const { isBlurred, toggleBlur } = useDemoBlur();
  const { data: projection } = useProjection();
  return (
    <BrandCard className="sm:p-7">
      <RectaMark className="pointer-events-none absolute bottom-6 right-6 h-24 w-auto text-white" topColor="#FFFFFF" opacity={0.1} />
      <div className="relative flex items-center justify-between">
        <p className="text-[15px] font-medium text-white/80">{t.availableBalance}</p>
        <button
          type="button"
          onClick={toggleBlur}
          className="-me-2 -mt-1 flex h-10 w-10 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/15 hover:text-white"
          aria-label={isBlurred ? t.showValues : t.hideValues}
        >
          {isBlurred ? <EyeOff className="h-5 w-5" aria-hidden="true" /> : <Eye className="h-5 w-5" aria-hidden="true" />}
        </button>
      </div>
      <MoneyText value={total} size="display" animate className="relative mt-1 block break-words text-white" />
      {projection && (
        <p className="relative mt-2 text-[13px] text-white/80">
          Previsto para o fim de {monthLong(projection.thisMonth.date)}:{' '}
          <MoneyText value={projection.thisMonth.balance} size="sm" className="text-white" />
        </p>
      )}
    </BrandCard>
  );
}

function AccountsCard({ accounts }: { accounts: Account[] }) {
  return (
    <Card padding="lg">
      <SectionHeader title="Contas" to="/app/accounts" />
      {accounts.length === 0 ? (
        <p className="mt-3 text-sm text-content-secondary">Nenhuma conta cadastrada.</p>
      ) : (
        <ul className="mt-2 divide-y divide-line-subtle">
          {accounts.map((a) => (
            <li key={a.id} className="flex items-center gap-3 py-2.5">
              <ColorMark account={a} />
              <span className="min-w-0 flex-1 line-clamp-2 text-[15px] leading-5 font-medium text-content" title={a.name}>
                {a.name}
              </span>
              <MoneyText value={getAccountBalance(a).availableBalance} className="shrink-0" />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function BillLine({ bill }: { bill: UpcomingBill }) {
  if (bill.noBillData) {
    return (
      <p className="flex items-baseline justify-between gap-3">
        <span className="text-[13px] text-content-secondary">Dívida total · banco não envia a fatura</span>
        <MoneyText value={bill.total} className="shrink-0" />
      </p>
    );
  }
  // A bill paid in part is also late once its due date passes.
  const late = bill.status === 'OVERDUE' || (bill.status === 'PARTIAL' && bill.dueDate < format(new Date(), 'yyyy-MM-dd'));
  return (
    <p className="flex items-baseline justify-between gap-3">
      <span className="text-[13px] text-content-secondary">
        {late ? <span className="font-semibold text-negative">Atrasada</span> : bill.isClosed ? <span className="font-semibold text-warning">Fechada</span> : 'Aberta'}
        {late ? ` · venceu ${dayMonth(bill.dueDate)}` : ` · vence ${dayMonth(bill.dueDate)}`}
        {bill.status === 'PARTIAL' ? ' · paga em parte' : ''}
      </span>
      <MoneyText value={bill.total} className="shrink-0" />
    </p>
  );
}

function CardsCard({ cards, bills, debt }: { cards: Account[]; bills: UpcomingBill[]; debt: number }) {
  const billsOf = (id?: string) => bills.filter((b) => b.accountId === id);
  const due = (id?: string) => billsOf(id)[0]?.dueDate || '9999';
  // Next due first; a card that shares another card's limit and has no bill adds nothing here.
  const rows = cards.filter((c) => billsOf(c.id).length > 0 || !c.sharedLimitAccountId).sort((a, b) => due(a.id).localeCompare(due(b.id)));
  const total = bills.filter((b) => !b.noBillData).reduce((sum, b) => sum + b.total, 0);
  const limitAvailable = cards.filter((c) => !c.sharedLimitAccountId).reduce((sum, c) => sum + getCreditCardUsage(c).available, 0);

  return (
    <Card padding="lg">
      <SectionHeader title="Cartões" to="/app/credit-cards" />
      {cards.length === 0 ? (
        <p className="mt-3 text-sm text-content-secondary">Nenhum cartão cadastrado.</p>
      ) : (
        <>
          <ul className="mt-2 divide-y divide-line-subtle">
            {rows.map((card) => {
              const list = billsOf(card.id);
              return (
                <li key={card.id} className="flex items-start gap-3 py-2.5">
                  <ColorMark account={card} />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="line-clamp-2 text-[15px] leading-5 font-medium text-content" title={card.name}>
                      {card.name}
                    </p>
                    {list.length > 0 ? (
                      list.map((b) => <BillLine key={b.billId} bill={b} />)
                    ) : (
                      <p className="text-[13px] text-content-tertiary">Nada a pagar agora</p>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          <dl className="mt-2 space-y-1.5 rounded-xl bg-surface-sunken px-3.5 py-3 text-[14px]">
            <div className="flex items-baseline justify-between gap-3">
              <dt className="font-medium text-content">Total das faturas</dt>
              <dd><MoneyText value={total} size="lg" /></dd>
            </div>
            <div className="flex items-baseline justify-between gap-3 text-content-secondary">
              <dt>Total com parcelas futuras</dt>
              <dd><MoneyText value={debt} size="sm" /></dd>
            </div>
            <div className="flex items-baseline justify-between gap-3 text-content-secondary">
              <dt>Limite disponível</dt>
              <dd><MoneyText value={limitAvailable} size="sm" /></dd>
            </div>
          </dl>
        </>
      )}
    </Card>
  );
}

const VISIBLE_EVENTS = 5;

function ScheduleCard({ title, hint, to, events, today, empty, children }: {
  title: string;
  hint: string;
  to: string;
  events: ProjectionEvent[];
  today: string;
  empty: ReactNode;
  children?: ReactNode;
}) {
  const [all, setAll] = useState(false);
  const total = events.reduce((sum, e) => sum + Math.abs(e.amount), 0);
  const visible = all ? events : events.slice(0, VISIBLE_EVENTS);
  return (
    <Card padding="lg">
      <SectionHeader title={title} hint={hint} to={to} total={events.length > 0 && <MoneyText value={total} size="lg" />} />
      {events.length === 0 ? (
        <p className="mt-3 text-sm text-content-secondary">{empty}</p>
      ) : (
        <ul className="mt-2 divide-y divide-line-subtle">
          {visible.map((e, i) => {
            const isToday = e.date === today;
            return (
              <li key={`${e.date}-${e.label}-${i}`} className="flex items-center gap-3 py-2.5">
                <span
                  className={cn(
                    'w-12 shrink-0 rounded-lg py-1 text-center text-[12px] font-semibold tabular-nums',
                    isToday ? 'bg-warning/10 text-warning' : 'bg-surface-sunken text-content-secondary',
                  )}
                >
                  {isToday ? 'Hoje' : dayMonth(e.date)}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 text-[15px] leading-5 text-content" title={e.label}>{e.label}</p>
                  {/* Financings only carry a note when the installment is late. */}
                  {e.note ? (
                    <p className={cn('text-[12px]', e.kind === 'FINANCING' ? 'font-medium text-negative' : 'text-content-tertiary')}>{e.note}</p>
                  ) : e.estimated ? (
                    <p className="text-[12px] text-content-tertiary">valor estimado</p>
                  ) : null}
                </div>
                <MoneyText value={Math.abs(e.amount)} className="shrink-0" />
              </li>
            );
          })}
        </ul>
      )}
      {events.length > VISIBLE_EVENTS && (
        <button type="button" onClick={() => setAll((v) => !v)} aria-expanded={all} className="mt-1 py-2 text-[13px] font-medium text-brand hover:underline">
          {all ? 'Mostrar menos' : `Ver todos (${events.length})`}
        </button>
      )}
      {children}
    </Card>
  );
}

function Schedule() {
  const { data: p, isLoading } = useProjection();
  if (isLoading) {
    return (
      <>
        <Skeleton className="h-[220px] rounded-xl" />
        <Skeleton className="h-[220px] rounded-xl" />
      </>
    );
  }
  if (!p) return <LoadError />;
  // Card bills have their own section above; day-to-day spending is an average, not something due.
  const toPay = p.events.filter((e) => e.amount < 0 && e.kind !== 'CARD_BILL' && e.kind !== 'VARIABLE');
  const toReceive = p.events.filter((e) => e.amount > 0);
  const until = `até ${dayMonth(p.nextMonth.date)}`;
  return (
    <>
      <ScheduleCard
        title="Dívidas a vencer"
        hint={`Fora as faturas · ${until}`}
        to="/app/series"
        events={toPay}
        today={p.today}
        empty="Nada a vencer além das faturas."
      />
      <ScheduleCard
        title="A receber"
        hint={`Previsto ${until}`}
        to="/app/recurring"
        events={toReceive}
        today={p.today}
        empty={
          <>
            Nenhum recebimento previsto.{' '}
            <Link to="/app/recurring" className="font-medium text-brand hover:underline">Cadastrar em Lançamentos previstos</Link>
          </>
        }
      >
        {p.incomeGap && (
          <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-warning/10 px-3 py-2 text-[13px] text-content">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
            <span>
              O próximo mês só tem <MoneyText value={p.incomeGap.expectedIncome} size="sm" className="!text-[13px]" /> previstos, mas sua média é{' '}
              <MoneyText value={p.incomeGap.averageIncome} size="sm" className="!text-[13px]" />. Se o salário mudou, cadastre-o em{' '}
              <Link to="/app/recurring" className="font-medium text-brand hover:underline">Lançamentos previstos</Link>.
            </span>
          </p>
        )}
      </ScheduleCard>
    </>
  );
}

const LoadError = () => (
  <Card padding="lg">
    <p className="text-sm text-content-secondary">Não foi possível carregar estes dados agora.</p>
  </Card>
);

export function HomeOverview() {
  const { accounts, loading } = useTransactions();
  const { data: position, isLoading } = usePosition(format(new Date(), 'yyyy-MM'));

  // Same accounts and numbers as the "Contas" screen, so the rows always add up to the total.
  const bankAccounts = useMemo(
    () =>
      accounts
        .filter((a) => a.type !== AccountType.CREDIT)
        .sort((a, b) => getAccountBalance(b).availableBalance - getAccountBalance(a).availableBalance),
    [accounts],
  );
  const cards = useMemo(() => accounts.filter((a) => a.type === AccountType.CREDIT), [accounts]);
  const total = bankAccounts.reduce((sum, a) => sum + getAccountBalance(a).availableBalance, 0);

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-[150px] rounded-2xl" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Skeleton className="h-[220px] rounded-xl" />
          <Skeleton className="h-[220px] rounded-xl" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <BalanceHero total={total} />
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        <AccountsCard accounts={bankAccounts} />
        {isLoading ? (
          <Skeleton className="h-[220px] rounded-xl" />
        ) : position ? (
          <CardsCard cards={cards} bills={position.upcomingBills} debt={Math.abs(position.netWorth.groups.CARD_DEBT)} />
        ) : (
          <LoadError />
        )}
        <Schedule />
      </div>
    </div>
  );
}
