import { usePendingUi } from '../components/pending/PendingProvider';
import { useState, useMemo, useEffect, useCallback } from 'react';
import { useTransactions } from '../context/TransactionsContext';
import { useI18n } from '../context/I18nContext';
import { useNavigate } from 'react-router-dom';

import { DashboardWidgetConfig } from '../components/DashboardWidgetConfig';
import { useDashboardPreferences } from '../hooks/useDashboardPreferences';
import { WidgetId } from '../types';
import { QuickActionButton } from '../components/QuickActionButton';
import {
  startOfMonth,
  addMonths,
  subMonths,
  format,
} from 'date-fns';
import { Plus, Minus, RotateCcw, Settings } from 'lucide-react';
import { useDemoBlur } from '../context/DemoBlurContext';
import {
  SummaryCards,
  BudgetAlerts,
  SpendingHeatmapWidget,
} from '../components/widgets';
import { HomeOverview } from '../components/dashboard/HomeOverview';
import { MonthPosition, PositionPanel } from '../components/dashboard/PositionPanel';
import { DashboardWidgetsRenderer } from '../components/dashboard';
import { MonthNavigator } from '../components/shared';
import {
  useDashboardData,
  useDashboardForecast,
  useDashboardTrend,
  useAccountBalances,
  useMonthlyComparison,
  useBalanceEvolution,
} from '../hooks/useDashboardData';
import { useBudgetAlerts } from '../hooks/useBudgetAlerts';
import { MonthlyRecapModal, useMonthlyRecapCheck } from '../components/MonthlyRecap';
import { useDefaultHousehold } from '../hooks/useDefaultHousehold';
import { useCommandMenu } from '../context/CommandMenuContext';
import { WhoProvider, useWho, type Who } from '../context/WhoContext';
import { SegmentedControl } from '../components/ui';

/** Top of the home: whose spending every card below shows. */
function WhoSwitch() {
  const { who, setWho } = useWho();
  const hint: Record<Who, string> = {
    mine: 'Só os seus gastos: a parte da família nas faturas fica de fora.',
    family: 'Só os gastos marcados como Família.',
    all: 'Seus gastos e os da família juntos.',
  };
  return (
    <div className="mb-4">
      <SegmentedControl
        label="De quem são os gastos"
        fullWidth
        value={who}
        onChange={setWho}
        options={[
          { value: 'mine', label: 'Meus' },
          { value: 'family', label: 'Família' },
          { value: 'all', label: 'Tudo' },
        ]}
      />
      <p className="mt-1.5 px-1 text-[12px] text-content-tertiary">{hint[who]}</p>
    </div>
  );
}

const DashboardContent = () => {
  const { loading } = useTransactions();
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const { register } = usePendingUi();
  const { isBlurred } = useDemoBlur();
  const {
    preferences,
    loading: preferencesLoading,
  } = useDashboardPreferences();
  const { householdId } = useDefaultHousehold();
  const { shouldShow: shouldShowRecap, markAsSeen: markRecapAsSeen } = useMonthlyRecapCheck();
  const [showRecapModal, setShowRecapModal] = useState(false);

  // Verificar se deve mostrar o Monthly Recap
  useEffect(() => {
    if (shouldShowRecap && householdId) {
      // Pequeno delay para não aparecer imediatamente
      setTimeout(() => {
        setShowRecapModal(true);
      }, 2000);
    }
  }, [shouldShowRecap, householdId]);

  const handleCloseRecap = () => {
    setShowRecapModal(false);
    markRecapAsSeen();
  };

  // Registrar handler para o CommandMenu
  const { registerHandler, unregisterHandler } = useCommandMenu();

  // Função para abrir o modal manualmente (para desenvolvimento/teste)
  const handleOpenRecap = useCallback(() => {
    if (householdId) {
      setShowRecapModal(true);
      // Track analytics
      import('../utils/analytics').then(({ analyticsHelpers }) => {
        analyticsHelpers.logMonthlyRecapViewed();
      });
    }
  }, [householdId]);
  
  useEffect(() => {
    registerHandler('showMonthlyRecap', handleOpenRecap);
    return () => {
      unregisterHandler('showMonthlyRecap');
    };
  }, [registerHandler, unregisterHandler, handleOpenRecap]);

  // Expor função globalmente para poder chamar do console do navegador
  useEffect(() => {
    (window as any).openMonthlyRecap = handleOpenRecap;
    // Também adicionar função para limpar o localStorage
    (window as any).resetMonthlyRecap = () => {
      localStorage.removeItem('monthlyRecapLastShown');
      handleOpenRecap();
    };
    return () => {
      delete (window as any).openMonthlyRecap;
      delete (window as any).resetMonthlyRecap;
    };
  }, [handleOpenRecap]);

  // Persistência do mês selecionado
  const currentMonth = startOfMonth(new Date());
  const getInitialMonth = () => {
    const saved = localStorage.getItem('dashboard-selected-month');
    if (saved) {
      try {
        const parsed = new Date(saved);
        if (!isNaN(parsed.getTime())) {
          return startOfMonth(parsed);
        }
      } catch (e) {
        // Ignora erro e usa mês atual
      }
    }
    return currentMonth;
  };

  const [selectedMonth, setSelectedMonth] = useState<Date>(getInitialMonth);
  const [isConfigOpen, setIsConfigOpen] = useState(false);

  // Salvar mês selecionado no localStorage
  useEffect(() => {
    localStorage.setItem('dashboard-selected-month', selectedMonth.toISOString());
  }, [selectedMonth]);

  const orderedWidgets = useMemo(() => {
    return [...preferences.widgets].sort((a, b) => a.order - b.order);
  }, [preferences.widgets]);

  const {
    totalIncome,
    totalExpense,
    categoryData,
    incomeChange,
    expenseChange,
    balanceChange,
    dashboardData: _dashboardData,
  } = useDashboardData(selectedMonth);

  const {
    accountBalances,
    totalAvailableBalance,
    totalProjectedBalance,
  } = useAccountBalances();

  const forecast = useDashboardForecast(selectedMonth);
  const trend = useDashboardTrend(selectedMonth, totalIncome, totalExpense);
  const budgetAlerts = useBudgetAlerts(selectedMonth, categoryData, totalExpense, totalIncome);

  // Use data from the optimized backend endpoint
  const monthlyComparisonFromBackend = useMonthlyComparison(selectedMonth);
  const balanceEvolutionFromBackend = useBalanceEvolution(selectedMonth);

  // Convert backend format to expected widget format
  const monthlyComparison = useMemo(() => {
    return monthlyComparisonFromBackend.map(item => ({
      month: item.month,
      receita: item.income,
      despesa: item.expense,
    }));
  }, [monthlyComparisonFromBackend]);

  const balanceEvolution = useMemo(() => {
    return balanceEvolutionFromBackend.map(item => ({
      month: item.month,
      saldoAcumulado: item.balance,
    }));
  }, [balanceEvolutionFromBackend]);

  // Monthly comparison navigation is now based on selectedMonth
  // The backend provides 6 months of data ending at the selected month
  const canGoBack = false; // Navigation via main month selector
  const canGoForward = false; // Navigation via main month selector

  const handlePreviousMonths = () => {
    // Navigate via main month selector instead
    setSelectedMonth(subMonths(selectedMonth, 1));
  };

  const handleNextMonths = () => {
    // Navigate via main month selector instead
    setSelectedMonth(addMonths(selectedMonth, 1));
  };

  const handleResetToCurrent = () => {
    setSelectedMonth(currentMonth);
  };

  // Handlers para atalhos rápidos
  const handleQuickAddIncome = () => register({ kind: 'INCOME' });
  const handleQuickAddExpense = () => register({ kind: 'EXPENSE' });

  const renderWidget = (widgetId: WidgetId) => {
    return (
      <DashboardWidgetsRenderer
        widgetId={widgetId}
        loading={loading}
        preferencesLoading={preferencesLoading}
        isBlurred={isBlurred}
        selectedMonth={selectedMonth}
        accountBalances={accountBalances}
        trend={trend}
        forecast={forecast}
        totalProjectedBalance={totalProjectedBalance}
        totalAvailableBalance={totalAvailableBalance}
        balanceEvolution={balanceEvolution}
        monthlyComparison={monthlyComparison}
        canGoBack={canGoBack}
        canGoForward={canGoForward}
        onPreviousMonths={handlePreviousMonths}
        onNextMonths={handleNextMonths}
        onResetToCurrent={handleResetToCurrent}
        incomeChange={incomeChange}
        expenseChange={expenseChange}
        balanceChange={balanceChange}
        totalIncome={totalIncome}
        totalExpense={totalExpense}
        categoryData={categoryData}
        t={t}
      />
    );
  };


  const isCurrentMonth = selectedMonth.getTime() === currentMonth.getTime();
  const { who } = useWho();

  return (
    <div className="max-w-7xl mx-auto" role="main" aria-label={t.dashboard}>
      <h1 className="sr-only">{t.tabHome}</h1>

      <WhoSwitch />

      {/* 1. Today: balance, accounts, cards, what is due and what comes in */}
      <section aria-label="Hoje">
        <HomeOverview />
      </section>

      {/* 2. The month: when the money was spent and how the month adds up */}
      <section className="mt-8" aria-label={t.financialSummary}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl text-content">{who === 'family' ? 'Mês da família' : who === 'all' ? 'O mês (você e família)' : 'Seu mês'}</h2>
          <div className="flex items-center gap-2">
            {!isCurrentMonth && (
              <button
                type="button"
                onClick={() => setSelectedMonth(currentMonth)}
                className="inline-flex h-10 w-10 items-center justify-center rounded-full text-content-secondary transition-colors hover:bg-surface-sunken hover:text-content"
                aria-label={t.backToCurrentMonth}
                title={t.backToCurrentMonth}
              >
                <RotateCcw className="h-[18px] w-[18px]" aria-hidden="true" />
              </button>
            )}
            <MonthNavigator selectedMonth={selectedMonth} onMonthChange={(m) => setSelectedMonth(startOfMonth(m))} locale={locale} />
          </div>
        </div>
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
          <SpendingHeatmapWidget selectedMonth={selectedMonth} showNavigation={false} />
          <div className="space-y-4">
            <SummaryCards
              totalIncome={totalIncome}
              totalExpense={totalExpense}
              loading={loading || preferencesLoading}
              blurNumbers={isBlurred}
              incomeChange={incomeChange}
              expenseChange={expenseChange}
              onIncomeClick={() => navigate('/app/transactions?type=INCOME')}
              onExpenseClick={() => navigate('/app/transactions?type=EXPENSE')}
            />
            <MonthPosition month={format(selectedMonth, 'yyyy-MM')} />
            <div className="grid grid-cols-2 gap-2">
              <QuickActionButton icon={Plus} label={t.income} onClick={handleQuickAddIncome} variant="success" />
              <QuickActionButton icon={Minus} label={t.expense} onClick={handleQuickAddExpense} variant="danger" />
            </div>
          </div>
        </div>
        <div className="mt-4">
          <BudgetAlerts budgetAlerts={budgetAlerts} blurNumbers={isBlurred} />
        </div>
      </section>

      {/* 3. Longer view and the optional cards */}
      <section className="mt-8" aria-label="Visão geral">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-xl text-content">Visão geral</h2>
          <button
            type="button"
            onClick={() => setIsConfigOpen(true)}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-line bg-surface-elevated text-content-secondary transition-colors hover:bg-surface-sunken hover:text-content"
            aria-label={t.configureWidgets}
            title={t.configureWidgets}
          >
            <Settings className="h-[18px] w-[18px]" aria-hidden="true" />
          </button>
        </div>
        <PositionPanel />
      </section>

      <section key={`widgets-${selectedMonth.toString()}`} className="widget-transition dashboard-fade-in mt-4 space-y-4" aria-label={t.dashboardWidgets}>
        {orderedWidgets
          .filter(widget => widget.enabled)
          .map((widget) => (
            <div key={widget.id}>
              {renderWidget(widget.id)}
            </div>
          ))}
      </section>

      <DashboardWidgetConfig
        isOpen={isConfigOpen}
        onClose={() => setIsConfigOpen(false)}
      />


      {householdId && (
        <MonthlyRecapModal
          isOpen={showRecapModal}
          onClose={handleCloseRecap}
          householdId={householdId}
        />
      )}
    </div>
  );
};

/** The home starts on the owner's own spending; the switch at the top changes every card. */
const Dashboard = () => (
  <WhoProvider>
    <DashboardContent />
  </WhoProvider>
);

export default Dashboard;
