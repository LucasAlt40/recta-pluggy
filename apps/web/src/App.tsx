import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { lazy, Suspense, ReactNode, Component, ErrorInfo, ReactElement } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { ReactQueryDevtools } from '@tanstack/react-query-devtools';
import { AuthProvider, useAuth } from './context/AuthContext';
import { TransactionsProvider } from './context/TransactionsContext';
import { ToastProvider } from './context/ToastContext';
import { CommandMenuProvider } from './context/CommandMenuContext';
import { ConfettiProvider } from './context/ConfettiContext';
import { CurrencyProvider } from './context/CurrencyContext';
import { I18nProvider } from './context/I18nContext';
import { ThemeProvider } from './context/ThemeContext';
import { DemoBlurProvider } from './context/DemoBlurContext';
import { queryClient } from './lib/queryClient';
import Layout from './components/Layout';
import { LoadingSpinner } from './components/LoadingSpinner';
import { SessionLock } from './components/session/SessionLock';

// Lazy load pages for better code splitting and initial bundle size
const Login = lazy(() => import('./pages/Login'));
const Dashboard = lazy(() => import('./pages/Dashboard'));
// Dev-only component gallery (tree-shaken from production builds)
const UiGallery = import.meta.env.DEV ? lazy(() => import('./pages/dev/UiGallery')) : null;
const Transactions = lazy(() => import('./pages/Transactions'));
const Reports = lazy(() => import('./pages/Reports'));
const Budgets = lazy(() => import('./pages/Budgets'));
const RecurringTransactions = lazy(() => import('./pages/RecurringTransactions'));
const Accounts = lazy(() => import('./pages/Accounts'));
const SavingsGoals = lazy(() => import('./pages/SavingsGoals'));
const CreditCards = lazy(() => import('./pages/CreditCards'));
const Settings = lazy(() => import('./pages/Settings'));
const Connections = lazy(() => import('./pages/Connections'));
const Review = lazy(() => import('./pages/Review'));
const Rules = lazy(() => import('./pages/Rules'));
const Assets = lazy(() => import('./pages/Assets'));
const ApplePay = lazy(() => import('./pages/ApplePay'));
const Series = lazy(() => import('./pages/Series'));
const Investments = lazy(() => import('./pages/Investments'));

interface PrivateRouteProps {
  children: ReactNode;
}

/** Authenticated or locked: the app renders (behind the lock when locked). */
const PrivateRoute = ({ children }: PrivateRouteProps) => {
  const { currentUser } = useAuth();
  return currentUser ? <>{children}</> : <Navigate to="/login" replace />;
};

const PublicRoute = ({ children }: PrivateRouteProps) => {
  const { currentUser } = useAuth();
  return !currentUser ? <>{children}</> : <Navigate to="/app" replace />;
};

// Loading fallback component
const PageLoader = () => (
  <div className="flex items-center justify-center min-h-screen">
    <LoadingSpinner />
  </div>
);

// Error fallback for lazy loaded modules
const LazyLoadErrorFallback = ({ error, retry }: { error: Error; retry: () => void }) => {
  const isChunkError = 
    error.message?.includes('Failed to fetch dynamically imported module') ||
    error.message?.includes('error loading dynamically imported module') || // Firefox
    error.message?.includes('Importing a module script failed') || // Safari (iPhone)
    error.message?.includes('Loading chunk') ||
    error.message?.includes('Load chunk') ||
    error.message?.includes('text/html');

  if (isChunkError) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen p-4">
        <div className="max-w-md w-full bg-surface-elevated rounded-lg shadow-lg p-6 text-center">
          <h2 className="text-xl font-bold text-content mb-4">
            Nova versão disponível
          </h2>
          <p className="text-content-secondary mb-6">
            Uma nova versão do aplicativo está disponível. Por favor, recarregue a página para continuar.
          </p>
          <button
            onClick={() => window.location.reload()}
            className="w-full px-4 py-2 bg-primary-600 text-white rounded-lg hover:bg-primary-700 transition-colors font-medium"
          >
            Recarregar página
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center justify-center min-h-screen p-4">
      <div className="max-w-md w-full bg-surface-elevated rounded-lg shadow-lg p-6 text-center">
        <h2 className="text-xl font-bold text-content mb-4">
          Erro ao carregar página
        </h2>
        <p className="text-content-secondary mb-6">
          Ocorreu um erro ao carregar esta página. Tente novamente.
        </p>
        <button
          onClick={retry}
          className="w-full px-4 py-2 bg-primary-600 text-white rounded-lg hover:bg-primary-700 transition-colors font-medium"
        >
          Tentar novamente
        </button>
      </div>
    </div>
  );
};

// Error Boundary for lazy loaded modules
class LazyLoadErrorBoundary extends Component<
  { children: ReactNode; fallback?: (error: Error, retry: () => void) => ReactElement },
  { hasError: boolean; error: Error | null }
> {
  constructor(props: { children: ReactNode; fallback?: (error: Error, retry: () => void) => ReactElement }) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  componentDidCatch(_error: Error, _errorInfo: ErrorInfo) {
    // Lazy load error
  }

  handleRetry = () => {
    this.setState({ hasError: false, error: null });
  };

  render() {
    if (this.state.hasError && this.state.error) {
      if (this.props.fallback) {
        return this.props.fallback(this.state.error, this.handleRetry);
      }
      return <LazyLoadErrorFallback error={this.state.error} retry={this.handleRetry} />;
    }

    return this.props.children;
  }
}

// Wrapper component for private routes that need TransactionsProvider
const PrivateRoutesWrapper = ({ children }: { children: ReactNode }) => {
  return (
    <TransactionsProvider>
      {children}
    </TransactionsProvider>
  );
};

function AppRoutes() {
  return (
    <>
      <SessionLock />
      <LazyLoadErrorBoundary>
        <Suspense fallback={<PageLoader />}>
          <Routes>
            <Route path="/login" element={<PublicRoute><Login /></PublicRoute>} />
            <Route
              path="/app"
              element={
                <PrivateRoute>
                  <PrivateRoutesWrapper>
                    <Layout />
                  </PrivateRoutesWrapper>
                </PrivateRoute>
              }
            >
              <Route index element={<Dashboard />} />
              <Route path="transactions" element={<Transactions />} />
              <Route path="budgets" element={<Budgets />} />
              <Route path="recurring" element={<RecurringTransactions />} />
              <Route path="accounts" element={<Accounts />} />
              <Route path="credit-cards" element={<CreditCards />} />
              <Route path="goals" element={<SavingsGoals />} />
              <Route path="reports" element={<Reports />} />
              <Route path="connections" element={<Connections />} />
              <Route path="review" element={<Review />} />
              <Route path="rules" element={<Rules />} />
              <Route path="assets" element={<Assets />} />
              <Route path="series" element={<Series />} />
              <Route path="investments" element={<Investments />} />
              <Route path="apple-pay" element={<ApplePay />} />
              <Route path="settings" element={<Settings />} />
              {UiGallery && <Route path="dev/ui" element={<UiGallery />} />}
            </Route>
            <Route path="*" element={<Navigate to="/app" replace />} />
          </Routes>
        </Suspense>
      </LazyLoadErrorBoundary>
    </>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <Router>
        <AuthProvider>
            <ThemeProvider>
              <ToastProvider>
                <I18nProvider>
                  <CurrencyProvider>
                    <DemoBlurProvider>
                      <CommandMenuProvider>
                        <ConfettiProvider>
                          <AppRoutes />
                        </ConfettiProvider>
                      </CommandMenuProvider>
                    </DemoBlurProvider>
                  </CurrencyProvider>
                </I18nProvider>
              </ToastProvider>
            </ThemeProvider>
        </AuthProvider>
      </Router>
      {/* React Query DevTools - só aparece em desenvolvimento */}
      {import.meta.env.DEV && <ReactQueryDevtools initialIsOpen={false} />}
    </QueryClientProvider>
  );
}

export default App;

