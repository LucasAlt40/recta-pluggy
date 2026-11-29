import { useMemo } from 'react';
import { format } from 'date-fns';
import { useDashboardOverview } from '../../hooks/api/useTransactions';
import { useDefaultHousehold } from '../../hooks/useDefaultHousehold';
import { useCurrency } from '../../context/CurrencyContext';
import { useI18n } from '../../context/I18nContext';
import { formatCurrency } from '../../utils/format';
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip, Legend } from 'recharts';
import { Lock, Zap } from 'lucide-react';

interface FixedVsVariableWidgetProps {
  selectedMonth: Date;
  blurNumbers?: boolean;
}

const COLORS = ['#5B3DF5', '#12B76A'];

export const FixedVsVariableWidget = ({ selectedMonth, blurNumbers = false }: FixedVsVariableWidgetProps) => {
  const { baseCurrency } = useCurrency();
  const { t } = useI18n();
  // Server numbers (M11): fixed = recurring series, installments, loans/financing and forecasts.
  const { householdId } = useDefaultHousehold();
  const { data } = useDashboardOverview({ householdId: householdId ?? undefined, month: format(selectedMonth, 'yyyy-MM') });
  const analysis = useMemo(() => {
    const f = data?.fixedVsVariable;
    const fixed = f?.fixed ?? 0;
    const variable = f?.variable ?? 0;
    return {
      fixed,
      variable,
      total: fixed + variable,
      fixedPercentage: f?.fixedPercentage ?? 0,
      variablePercentage: f?.variablePercentage ?? 0,
      parts: f?.fixedParts ?? null,
    };
  }, [data]);

  const chartData = [
    { name: t.fixedExpenses, value: analysis.fixed },
    { name: t.variableExpenses, value: analysis.variable },
  ];

  return (
    <div className="surface-card p-4 sm:p-6 flex flex-col">
      <div className="flex items-center gap-2 mb-3 sm:mb-4">
        <Zap className="h-4 w-4 sm:h-5 sm:w-5 text-brand" />
        <h2 className="card-title">
          {t.fixedVsVariable}
        </h2>
      </div>

      {analysis.total === 0 ? (
        <p className="text-xs sm:text-sm font-medium text-content-tertiary text-center py-6 sm:py-8">
          {t.noExpensesThisMonth}
        </p>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4 mb-4 sm:mb-6">
            <div className="p-3 sm:p-4 rounded-lg bg-info/10 border border-info/25">
              <div className="flex items-center gap-2 mb-2">
                <Lock className="h-4 w-4 text-info" />
                <span className="text-xs font-medium text-blue-700 dark:text-blue-300">{t.fixedExpenses}</span>
              </div>
              <div className={`text-lg sm:text-xl font-rounded font-semibold tabular-nums text-blue-900 dark:text-blue-100 mb-1 break-words ${blurNumbers ? 'demo-blur' : ''}`}>
                {blurNumbers ? '••••' : formatCurrency(analysis.fixed, baseCurrency)}
              </div>
              <div className="text-xs font-medium text-info">
                {analysis.fixedPercentage.toFixed(1)}% {t.ofTotal}
              </div>
              {analysis.parts && (
                <div className={`mt-1.5 space-y-0.5 text-[11px] text-content-secondary ${blurNumbers ? 'demo-blur' : ''}`}>
                  <div>Contas e assinaturas: {formatCurrency(analysis.parts.recurring, baseCurrency)}</div>
                  <div>Parcelas: {formatCurrency(analysis.parts.installments, baseCurrency)}</div>
                  <div>Empréstimos e financiamentos: {formatCurrency(analysis.parts.loans, baseCurrency)}</div>
                </div>
              )}
            </div>

            <div className="p-3 sm:p-4 rounded-lg bg-positive-soft border border-positive/25">
              <div className="flex items-center gap-2 mb-2">
                <Zap className="h-4 w-4 text-positive" />
                <span className="text-xs font-medium text-green-700 dark:text-green-300">{t.variableExpenses}</span>
              </div>
              <div className={`text-lg sm:text-xl font-rounded font-semibold tabular-nums text-green-900 dark:text-green-100 mb-1 break-words ${blurNumbers ? 'demo-blur' : ''}`}>
                {blurNumbers ? '••••' : formatCurrency(analysis.variable, baseCurrency)}
              </div>
              <div className="text-xs font-medium text-positive">
                {analysis.variablePercentage.toFixed(1)}% {t.ofTotal}
              </div>
            </div>
          </div>

          <ResponsiveContainer width="100%" height={180} className={`sm:h-[200px] ${blurNumbers ? 'demo-blur' : ''}`}>
            <PieChart margin={{ top: 20, right: 16, bottom: 8, left: 16 }}>
              <Pie
                  stroke="rgb(var(--bg-elevated))"
                  strokeWidth={2}
                data={chartData}
                cx="50%"
                cy="50%"
                labelLine={false}
                label={({ percent }: { percent: number }) => `${(percent * 100).toFixed(0)}%`}
                outerRadius="70%"
                fill="#5B3DF5"
                dataKey="value"
              >
                {chartData.map((_, index) => (
                  <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                ))}
              </Pie>
              <Tooltip
                formatter={(value: number) => formatCurrency(value, baseCurrency)}
                contentStyle={{
                  backgroundColor: 'rgba(255, 255, 255, 0.95)',
                  border: 'none',
                  borderRadius: '12px',
                  boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06)',
                  padding: '12px',
                }}
                labelStyle={{
                  color: '#2C2C38',
                  fontWeight: 600,
                  marginBottom: '8px',
                }}
              />
              <Legend />
            </PieChart>
          </ResponsiveContainer>

          {analysis.fixedPercentage > 70 && (
            <div className="mt-4 p-3 rounded-lg bg-warning/10 border border-warning/25">
              <p className="text-xs text-yellow-700 dark:text-yellow-300">
                <strong>{t.insights}:</strong> {t.fixedExpensesInsight}
              </p>
            </div>
          )}
        </>
      )}
    </div>
  );
};
