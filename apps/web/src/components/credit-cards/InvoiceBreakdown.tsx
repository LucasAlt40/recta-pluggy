/**
 * Totals of one card bill: one-off vs installments, who spent (owner vs family) and how those
 * parts add up to the bill. Each person's amount is purchases minus credits; when there are
 * credits both are shown, because a credit may have paid the previous bill instead of this one.
 */
import { User, Users, type LucideIcon } from 'lucide-react';
import { MoneyText, cn } from '../ui';
import { plural } from '../../utils/format';

export interface PersonTotal {
  purchases: number;
  credits: number; // positive
  count: number; // purchases only
}

interface Props {
  single: number;
  installments: number;
  future: number;
  mine: PersonTotal;
  family: PersonTotal;
  previousBalance: number;
  payments: number;
  /** What the bill asks for beyond its own items and the carried balance. */
  creditToPrevious: number;
  total: number;
}

const isZero = (v: number) => Math.abs(v) < 0.005;
const net = (p: PersonTotal) => p.purchases - p.credits;

function Tile({ label, value, title, warn }: { label: string; value: number; title?: string; warn?: boolean }) {
  return (
    <div className="min-w-0 rounded-xl bg-surface-sunken px-1 py-2.5 text-center sm:px-3 sm:py-3" title={title}>
      <div className="text-[12px] font-medium text-content-secondary sm:text-[13px]">{label}</div>
      <MoneyText value={value} size="sm" className={cn('sm:!text-lg', warn ? 'text-warning' : 'text-content')} />
    </div>
  );
}

function Person({ icon: Icon, label, person, percent, tone }: { icon: LucideIcon; label: string; person: PersonTotal; percent: number; tone: string }) {
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-2">
        <span className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-white', tone)} aria-hidden="true">
          <Icon className="h-4 w-4" />
        </span>
        <span className="text-[14px] font-semibold text-content">{label}</span>
      </div>
      <MoneyText value={net(person)} size="xl" className="mt-1.5 block !text-lg text-content sm:!text-2xl" />
      <p className="text-[12px] text-content-secondary">
        {plural(person.count, 'compra', 'compras')} · {percent}%
      </p>
      {!isZero(person.credits) && (
        <p className="mt-0.5 text-[12px] leading-5 text-content-secondary">
          <span className="block">
            Compras: <MoneyText value={person.purchases} size="sm" className="!text-[12px] text-content" />
          </span>
          <span className="block">
            Créditos: <MoneyText value={-person.credits} size="sm" className="!text-[12px] text-positive" />
          </span>
        </p>
      )}
    </div>
  );
}

export function InvoiceBreakdown({ single, installments, future, mine, family, previousBalance, payments, creditToPrevious, total }: Props) {
  const purchases = mine.purchases + family.purchases;
  const minePercent = purchases > 0 ? Math.round((mine.purchases / purchases) * 100) : 0;
  const hasFamily = family.count > 0 || !isZero(family.credits);

  // Only drawn when something besides the items changes the total, and only if it adds up.
  const items = single + installments;
  const rows = [
    { label: hasFamily ? 'Meus + Família' : 'À vista + Parcelas', value: items },
    { label: 'Saldo anterior', value: previousBalance },
    { label: 'Crédito usado na fatura anterior', hint: 'Está descontado acima, mas não reduz esta fatura.', value: creditToPrevious > 0.005 ? creditToPrevious : 0 },
    { label: 'Pagamentos', value: -payments },
  ].filter((r, i) => i === 0 || !isZero(r.value));
  const addsUp = isZero(rows.reduce((sum, r) => sum + r.value, 0) - total);

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2">
        <Tile label="À vista" value={single} />
        <Tile label="Parcelas" value={installments} />
        <Tile label="A vencer" value={future} warn title="Soma das parcelas que ainda vão cair nas próximas faturas" />
      </div>

      {hasFamily && (
        <section aria-label="Quem gastou nesta fatura" className="rounded-xl border border-line p-3.5 sm:p-4">
          <div className="grid grid-cols-2 gap-4">
            <Person icon={User} label="Meus" person={mine} percent={minePercent} tone="bg-brand-fill" />
            <Person icon={Users} label="Família" person={family} percent={purchases > 0 ? 100 - minePercent : 0} tone="bg-info" />
          </div>
          {purchases > 0 && (
            <>
              <div className="mt-3 flex h-2 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
                <div className="bg-brand-fill" style={{ width: `${(mine.purchases / purchases) * 100}%` }} />
                <div className="flex-1 bg-info" />
              </div>
              <p className="mt-1.5 text-[12px] text-content-secondary">Porcentagem das compras, sem contar créditos</p>
            </>
          )}
        </section>
      )}

      {rows.length > 1 && (
        <dl className="space-y-2 rounded-xl bg-surface-sunken px-3.5 py-3 text-[14px] sm:px-4">
          {rows.map((r, i) => (
            <div key={r.label} className="flex items-start justify-between gap-3">
              <dt className="min-w-0 text-content-secondary">
                {r.label}
                {r.hint && <span className="block text-[12px]">{r.hint}</span>}
              </dt>
              <dd className="shrink-0">
                <MoneyText value={r.value} size="sm" sign={i === 0 ? 'auto' : 'always'} className="text-content" />
              </dd>
            </div>
          ))}
          {addsUp && (
            <div className="flex items-baseline justify-between gap-3 border-t border-line pt-2">
              <dt className="font-semibold text-content">Total da fatura</dt>
              <dd className="shrink-0">
                <MoneyText value={total} size="lg" className="text-content" />
              </dd>
            </div>
          )}
        </dl>
      )}
    </div>
  );
}
