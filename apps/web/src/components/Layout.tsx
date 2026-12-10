import { PendingProvider } from './pending/PendingProvider';
import { Outlet, Link, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useI18n } from "../context/I18nContext";
import {
  Wallet,
  List,
  House,
  ChartPie,
  Ellipsis,
  LogOut,
  Menu,
  X,
  LucideIcon,
  Target,
  Repeat,
  CreditCard,
  PiggyBank,
  User,
  Settings,
  Smartphone,
  Landmark,
  Wand2,
  LineChart,
  CalendarClock,
  Car,
  ClipboardCheck,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
} from "lucide-react";
import { useDemoBlur } from "../context/DemoBlurContext";
import { useState, useCallback } from "react";
import RectaMark from "./RectaMark";
import { useUser } from "../hooks/api/useUsers";
import { SessionTimer } from "./session/SessionTimer";
import { SyncHeader } from "./inbox/NewTransactions";

interface NavItem {
  path: string;
  label: string;
  icon: LucideIcon;
  /** Section title shown above this item in the sidebar (first item of each section). */
  section?: string;
}

const Layout = () => {
  const { logout } = useAuth();
  const { t } = useI18n();
  const location = useLocation();
  const navigate = useNavigate();
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);

  const handleLogout = useCallback(async (): Promise<void> => {
    await logout();
    navigate("/login");
  }, [logout, navigate]);

  const { data: user } = useUser();
  const displayName = user?.displayName || "";

  // Sidebar grouped by what the owner is doing (16 items read as 5 short lists).
  const navItems: NavItem[] = [
    { path: "/app", label: t.tabHome, icon: House },
    { path: "/app/transactions", label: t.transactions, icon: List },
    { path: "/app/review", label: "Pendências", icon: ClipboardCheck },
    { path: "/app/apple-pay", label: "Apple Pay", icon: Smartphone },
    { path: "/app/accounts", label: t.accounts, icon: Wallet, section: "Dinheiro" },
    { path: "/app/credit-cards", label: `${t.creditCards}`, icon: CreditCard },
    { path: "/app/investments", label: "Investimentos", icon: LineChart },
    { path: "/app/assets", label: "Bens e dívidas", icon: Car },
    { path: "/app/series", label: "Recorrências", icon: Repeat, section: "Planejamento" },
    { path: "/app/recurring", label: "Lançamentos previstos", icon: CalendarClock },
    { path: "/app/budgets", label: t.budgets, icon: Target },
    { path: "/app/goals", label: t.goals, icon: PiggyBank },
    { path: "/app/reports", label: t.reports, icon: ChartPie },
    { path: "/app/connections", label: "Conexões", icon: Landmark, section: "Ajustes" },
    { path: "/app/rules", label: "Regras", icon: Wand2 },
    { path: "/app/settings", label: t.settings, icon: Settings },
  ];

  // Phone tab bar (like the iOS tab bar): the most used destinations plus "More", which opens the full menu.
  const tabItems: NavItem[] = [
    { path: "/app", label: t.tabHome, icon: House },
    { path: "/app/transactions", label: t.transactions, icon: List },
    { path: "/app/accounts", label: t.tabAccounts, icon: Wallet },
    { path: "/app/credit-cards", label: t.tabCards, icon: CreditCard },
    { path: "/app/apple-pay", label: "Apple Pay", icon: Smartphone },
  ];

  const userName = displayName || "Você";
  const userInitial = userName.trim().charAt(0).toUpperCase() || "?";

  const navItemClass = (isActive: boolean) =>
    `group flex items-center gap-3 h-10 rounded-lg text-[15px] transition-colors duration-150 ${
      sidebarCollapsed ? "justify-center px-0" : "px-3"
    } ${
      isActive
        ? "bg-brand-soft text-brand-on-soft font-semibold"
        : "text-content-secondary hover:bg-surface-sunken hover:text-content"
    }`;

  return (
    // fixed inset-0, not h-screen: on the installed iOS app 100vh also counts the status bar, which
    // pushed the end of the sidebar and of the page below the screen.
    <PendingProvider>
    <div className="fixed inset-0 bg-surface flex overflow-hidden">
      {/* Sidebar */}
      <aside
        aria-label={t.landingNavAriaLabel || "Navegação principal"}
        className={`
          fixed inset-y-0 left-0 z-50 bg-surface-elevated border-r border-line-subtle transform transition-[transform,width] duration-300 ease-in-out
          ${sidebarCollapsed ? 'w-20' : 'w-64'}
          xl:translate-x-0
          ${sidebarOpen ? "translate-x-0 shadow-floating" : "-translate-x-full"}
        `}
      >
        <div className="flex flex-col h-full">
          {/* Logo */}
          <div className={`flex items-center justify-between h-16 flex-shrink-0 ${sidebarCollapsed ? 'px-3' : 'px-5'}`}>
            <Link
              to="/app"
              className={`mark-hover flex items-center gap-2.5 hover:opacity-80 transition-opacity ${sidebarCollapsed ? 'mx-auto' : ''}`}
            >
              <RectaMark className="h-6 w-auto text-content" />
              {!sidebarCollapsed && (
                <span className="font-rounded text-lg font-semibold text-content">{t.appNameWithBeta}</span>
              )}
            </Link>
            <button
              onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
              aria-label={sidebarCollapsed ? "Expandir menu" : "Colapsar menu"}
              title={sidebarCollapsed ? "Expandir menu" : "Colapsar menu"}
              className={`hidden xl:flex h-8 w-8 items-center justify-center rounded-lg text-content-tertiary hover:bg-surface-sunken hover:text-content transition-colors ${sidebarCollapsed ? 'absolute -right-4 top-4 bg-surface-elevated border border-line-subtle shadow-card' : ''}`}
            >
              {sidebarCollapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
            </button>
            <button
              onClick={() => setSidebarOpen(false)}
              aria-label={t.closeMenu}
              className="xl:hidden flex h-9 w-9 items-center justify-center rounded-full bg-surface-sunken text-content-secondary hover:text-content transition-colors"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>

          {/* Navigation */}
          <nav className={`flex-1 pt-2 pb-4 overflow-y-auto ${sidebarCollapsed ? 'px-3' : 'px-3'}`}>
            <div className="space-y-0.5">
              {navItems.map((item) => {
                const Icon = item.icon;
                const isActive = location.pathname === item.path;
                return (
                  <div key={item.path}>
                  {item.section && !sidebarCollapsed && (
                    <p className="px-3 pb-1 pt-4 text-[11px] font-semibold uppercase tracking-wide text-content-tertiary">{item.section}</p>
                  )}
                  {item.section && sidebarCollapsed && <div className="mx-3 my-2 border-t border-line-subtle" />}
                  <Link
                    to={item.path}
                    onClick={() => setSidebarOpen(false)}
                    className={navItemClass(isActive)}
                    title={sidebarCollapsed ? item.label : undefined}
                    aria-current={isActive ? "page" : undefined}
                  >
                    <Icon
                      aria-hidden="true"
                      strokeWidth={isActive ? 2.25 : 1.9}
                      className={`h-5 w-5 flex-shrink-0 ${isActive ? "text-brand" : "text-content-tertiary group-hover:text-content-secondary"}`}
                    />
                    {sidebarCollapsed ? <span className="sr-only">{item.label}</span> : item.label}
                  </Link>
                  </div>
                );
              })}
            </div>

          </nav>

          {/* User Section */}
          <div
            className={`border-t border-line-subtle flex-shrink-0 ${sidebarCollapsed ? 'p-3' : 'p-4'} xl:pb-4`}
            style={{
              paddingBottom: 'max(1rem, calc(0.75rem + env(safe-area-inset-bottom, 0px)))'
            }}
          >
            <div className={`flex items-center ${sidebarCollapsed ? 'flex-col gap-2' : 'gap-3'}`}>
              <div
                className="h-10 w-10 flex-shrink-0 rounded-full bg-gradient-to-br from-[#6D4CFF] to-[#4A2EE0] flex items-center justify-center font-rounded text-base font-semibold text-white"
                aria-hidden="true"
                title={sidebarCollapsed ? userName : undefined}
              >
                {userInitial || <User className="h-5 w-5" />}
              </div>
              {!sidebarCollapsed && (
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-content truncate">{userName}</p>
                </div>
              )}
              <button
                onClick={handleLogout}
                aria-label={t.logout}
                title={t.logout}
                className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg text-content-tertiary hover:bg-negative-soft hover:text-negative transition-colors"
              >
                <LogOut className="h-[18px] w-[18px]" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Overlay for mobile */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 bg-black/40 backdrop-blur-[2px] z-40 xl:hidden animate-modal-backdrop"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Main Content */}
      <div className={`flex-1 flex flex-col overflow-hidden transition-[margin] duration-300 ${sidebarCollapsed ? 'xl:ml-20' : 'xl:ml-64'}`}>
        {/* Top bar: menu on phones, notifications everywhere */}
        <header className="relative z-30 bg-surface border-b border-line-subtle xl:border-transparent flex-shrink-0">
          <div className="flex items-center justify-between h-14 px-3 xl:px-6">
            <button
              onClick={() => setSidebarOpen(true)}
              aria-label={t.openMenu}
              aria-expanded={sidebarOpen}
              className="xl:hidden flex h-10 w-10 items-center justify-center rounded-lg text-content hover:bg-surface-sunken transition-colors"
            >
              <Menu className="h-6 w-6" aria-hidden="true" />
            </button>
            <div className="hidden xl:block" />

            <div className="flex min-w-0 items-center gap-1 sm:gap-2">
              <SyncHeader />
              <HideValuesButton />
              <SessionTimer />
            </div>
          </div>
        </header>

        {/* Cmd+K Hint */}
        {(
          <div className="hidden xl:block fixed bottom-4 right-4 z-30">
            <div className="bg-surface-elevated/90 backdrop-blur border border-line-subtle rounded-lg px-2.5 py-1.5 shadow-card flex items-center gap-1.5 text-xs text-content-tertiary">
              <kbd className="min-w-[22px] px-1.5 py-0.5 bg-surface-sunken rounded text-xs font-sans font-semibold text-content-secondary text-center">
                {navigator.platform.toLowerCase().includes("mac") ? "⌘" : "Ctrl"}
              </kbd>
              <kbd className="min-w-[22px] px-1.5 py-0.5 bg-surface-sunken rounded text-xs font-sans font-semibold text-content-secondary text-center">
                K
              </kbd>
            </div>
          </div>
        )}

        {/* Page Content */}
        <main id="main-content" className="flex-1 min-h-0 overflow-y-auto overscroll-contain" role="main">
          <div className="max-w-7xl mx-auto pt-4 pb-[calc(6rem+env(safe-area-inset-bottom,0px))] xl:py-8 px-4 sm:px-6 xl:px-8">
            <HideValuesOutlet />
          </div>
        </main>

        {/* Tab bar (phones and tablets) */}
        <nav
          aria-label={t.landingNavAriaLabel || "Navegação principal"}
          className="xl:hidden fixed inset-x-0 bottom-0 z-40 border-t border-line-subtle bg-surface-elevated/85 backdrop-blur-xl"
          style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
        >
          <div className="mx-auto flex max-w-lg items-stretch justify-around px-2">
            {tabItems.map((item) => {
              const Icon = item.icon;
              const isActive = location.pathname === item.path;
              return (
                <Link
                  key={item.path}
                  to={item.path}
                  aria-current={isActive ? "page" : undefined}
                  className={`flex flex-1 flex-col items-center justify-center gap-0.5 pt-2 pb-1.5 min-h-[56px] text-[11px] font-medium transition-colors ${
                    isActive ? "text-brand" : "text-content-tertiary hover:text-content-secondary"
                  }`}
                >
                  <Icon className="h-6 w-6" strokeWidth={isActive ? 2.25 : 1.9} aria-hidden="true" />
                  <span className="max-w-full truncate px-1">{item.label}</span>
                </Link>
              );
            })}
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              aria-expanded={sidebarOpen}
              className="flex flex-1 flex-col items-center justify-center gap-0.5 pt-2 pb-1.5 min-h-[56px] text-[11px] font-medium text-content-tertiary hover:text-content-secondary transition-colors"
            >
              <Ellipsis className="h-6 w-6" strokeWidth={1.9} aria-hidden="true" />
              <span>{t.more}</span>
            </button>
          </div>
        </nav>
      </div>

    </div>
    </PendingProvider>
  );
};

export default Layout;

/** Eye button in the top bar (every page): hides amounts as "R$ ••••", like bank apps. */
function HideValuesButton() {
  const { t } = useI18n();
  const { isBlurred, toggleBlur } = useDemoBlur();
  return (
    <button
      type="button"
      onClick={toggleBlur}
      aria-label={isBlurred ? t.showValues : t.hideValues}
      aria-pressed={isBlurred}
      title={isBlurred ? t.showValues : t.hideValues}
      className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg text-content-secondary hover:bg-surface-sunken hover:text-content transition-colors"
    >
      {isBlurred ? <EyeOff className="h-5 w-5" aria-hidden="true" /> : <Eye className="h-5 w-5" aria-hidden="true" />}
    </button>
  );
}

/**
 * Plain helpers (formatCurrency) read the hide-values flag when they run, so the page is
 * re-mounted when it changes. Data comes from the query cache, so nothing is fetched again.
 */
function HideValuesOutlet() {
  const { isBlurred } = useDemoBlur();
  return <Outlet key={isBlurred ? 'hidden' : 'shown'} />;
}
