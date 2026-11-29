/** Insights computed on the server (M11). Replaces the old browser-side "Insights" widget. */
import { Link } from 'react-router-dom';
import { AlertOctagon, AlertTriangle, Copy, Lightbulb, Repeat, TrendingDown, TrendingUp, Wallet, X, type LucideIcon } from 'lucide-react';
import { useDismissInsight, useInsights, type Insight } from '../../hooks/api/useInsights';

const ICON: Record<Insight['type'], LucideIcon> = {
  COMMITMENTS: Wallet,
  DUPLICATE: Copy,
  UNUSUAL_CATEGORY: TrendingUp,
  PRICE_INCREASE: TrendingUp,
  SUBSCRIPTIONS_REVIEW: Repeat,
  INCOME_STOPPED: TrendingDown,
  OVERDRAFT: AlertTriangle,
  FINANCING_DUE: AlertTriangle,
};

const TONE: Record<Insight['severity'], string> = {
  alert: 'border-negative/30 bg-negative-soft',
  warning: 'border-warning/30 bg-warning/10',
  info: 'border-line-subtle bg-surface-sunken',
};

export function InsightsPanel() {
  const { data: insights = [], isLoading } = useInsights();
  const dismiss = useDismissInsight();
  return (
    <div className="surface-card p-4 sm:p-6">
      <div className="mb-3 flex items-center gap-2">
        <Lightbulb className="h-5 w-5 text-brand" aria-hidden="true" />
        <h2 className="card-title">Insights</h2>
      </div>
      {isLoading ? null : insights.length === 0 ? (
        <p className="text-sm text-content-secondary">Nada fora do normal por aqui.</p>
      ) : (
        <ul className="space-y-2">
          {insights.map((i) => {
            const Icon = i.severity === 'alert' ? AlertOctagon : i.severity === 'warning' ? AlertTriangle : ICON[i.type];
            const color = i.severity === 'alert' ? 'text-negative' : i.severity === 'warning' ? 'text-warning' : 'text-brand';
            return (
              <li key={i.key} className={`relative flex gap-3 rounded-xl border p-3 pr-10 ${TONE[i.severity]}`}>
                <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${color}`} aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-[14px] font-semibold text-content">{i.title}</p>
                  <p className="mt-0.5 text-[13px] text-content-secondary">{i.message}</p>
                  {i.link && i.link !== '/app' && (
                    <Link to={i.link} className="mt-1 inline-block text-[13px] font-medium text-brand hover:underline">
                      Ver detalhes
                    </Link>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => dismiss.mutate({ key: i.key, title: i.title })}
                  className="absolute right-2 top-2 rounded-md p-1 text-content-tertiary hover:bg-surface-sunken hover:text-content"
                  aria-label="Dispensar"
                  title="Dispensar (não mostra de novo)"
                >
                  <X className="h-4 w-4" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
