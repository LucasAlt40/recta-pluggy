import { Select } from '../components/ui';
import { useCurrency } from "../context/CurrencyContext";
import { useI18n, Locale } from "../context/I18nContext";
import { useTheme } from "../context/ThemeContext";
import { useToastContext } from "../context/ToastContext";
import { useAuth } from "../context/AuthContext";
import {
  CurrencyCode,
  CURRENCY_LIST,
  CURRENCIES,
} from "../context/CurrencyContext";
import {
  Settings,
  DollarSign,
  Languages,
  Info,
  User,
  Moon,
  Sun,
  RefreshCcw,
  Trash2,
  Tag,
  Pencil,
  Plus,
} from "lucide-react";
import { useState, useEffect, useMemo, useCallback } from "react";
import packageJson from "../../package.json";
import { PageHeader } from "../components/PageHeader";
import SelectCombobox from "../components/SelectCombobox";
import {
  LANGUAGES,
} from "../utils/onboardingData";
import {
  useUser,
  useUpdateUserPreferences,
} from "../hooks/api/useUsers";
import ConfirmModal from "../components/ConfirmModal";
import {
  useDefaultHousehold,
} from "../hooks/useDefaultHousehold";
import {
  useCategories,
  useCreateCategory,
  useUpdateCategory,
  useDeleteCategory,
} from "../hooks/api/useCategories";
import { CategoryType } from "../lib/enums";
import { ApplePaySettings } from "../components/wallet/ApplePaySettings";

const SettingsPage = () => {
  const { baseCurrency, setBaseCurrency, getCurrencyInfo } = useCurrency();
  const { locale, setLocale, t } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const { success, error: showError } = useToastContext();
  const { currentUser } = useAuth();
  const { data: user } = useUser();
  const updatePreferences = useUpdateUserPreferences();
  const [displayName, setDisplayName] = useState<string>("");
  const [isSavingName, setIsSavingName] = useState(false);
  const [categoryDeleteConfirm, setCategoryDeleteConfirm] = useState<{ id: string; name: string } | null>(null);
  const [categoryForm, setCategoryForm] = useState<{ id: string | null; name: string; type: CategoryType } | null>(null);
  const currencyInfo = getCurrencyInfo();
  const { householdId } = useDefaultHousehold();
  const { data: categoriesList = [] } = useCategories({ householdId: householdId ?? undefined, type: undefined });
  const customCategories = categoriesList.filter((c) => !c.isSystem);
  const createCategory = useCreateCategory();
  const updateCategory = useUpdateCategory();
  const deleteCategory = useDeleteCategory();

  const languageOptions = useMemo(
    () =>
      LANGUAGES.map((lang) => ({
        value: lang.code,
        label: `${lang.name} (${lang.nativeName})`,
      })),
    []
  );

  const currencyOptions = useMemo(
    () =>
      CURRENCY_LIST.map((currency) => ({
        value: currency.code,
        label: `${currency.symbol} - ${currency.name} (${currency.code})`,
      })),
    []
  );

  // Carregar nome do usuário
  useEffect(() => {
    if (user) {
      if (user.displayName) {
        setDisplayName(user.displayName);
      } else if (currentUser?.displayName) {
        setDisplayName(currentUser.displayName);
      }
    }
  }, [user, currentUser]);

  const handleUpdateName = useCallback(async () => {
    if (!currentUser || !displayName.trim()) return;

    setIsSavingName(true);
    try {
      await updatePreferences.mutateAsync({ displayName: displayName.trim() });
      success(t.accountUpdated || "Perfil atualizado com sucesso");
      const { analyticsHelpers } = await import('../utils/analytics');
      analyticsHelpers.logDisplayNameUpdated();
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : "Erro ao atualizar perfil";
      showError(message);
    } finally {
      setIsSavingName(false);
    }
  }, [
    currentUser,
    displayName,
    updatePreferences,
    success,
    showError,
    t.accountUpdated,
  ]);

  const handleBaseCurrencyChange = useCallback(
    async (currency: string) => {
      const code = currency as CurrencyCode;
      setBaseCurrency(code);
      const newCurrencyInfo = CURRENCIES[code] || CURRENCIES["BRL"];
      success(`${t.currencyChanged}: ${newCurrencyInfo.name}`);
      const { analyticsHelpers } = await import('../utils/analytics');
      analyticsHelpers.logCurrencyChanged(code);
    },
    [setBaseCurrency, success, t.currencyChanged]
  );

  const handleLocaleChange = useCallback(
    async (newLocale: string) => {
      const code = newLocale as Locale;
      setLocale(code);
      success(t.languageChanged);
      const { analyticsHelpers } = await import('../utils/analytics');
      analyticsHelpers.logLanguageChanged(code);
    },
    [setLocale, success, t.languageChanged]
  );

  return (
    <div>
      <PageHeader
        title={
          <span className="flex items-center">
            <Settings className="h-6 w-6 sm:h-8 sm:w-8 mr-2 sm:mr-3" />
            {t.settings}
          </span>
        }
        description={t.preferences}
      />

      {/* Perfil - Bloqueado */}
      <div className="surface-card p-4 sm:p-6 mb-4 sm:mb-6">
        <h2 className="card-title mb-4 flex items-center">
          <User className="h-5 w-5 mr-2" />
          {t.profile}
        </h2>

        <div className="space-y-4">
          {/* Nome */}
          <div>
            <label className="block text-sm font-light text-content-tertiary mb-2">
              {t.name}
            </label>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  onBlur={handleUpdateName}
                  onKeyDown={(e) => e.key === "Enter" && handleUpdateName()}
                  className="field-control pr-10 font-light tracking-tight"
                  placeholder={t.name}
                />
                {isSavingName && (
                  <div className="absolute inset-y-0 right-0 flex items-center pr-3">
                    <RefreshCcw className="h-4 w-4 text-primary-500 animate-spin" />
                  </div>
                )}
              </div>
              <button
                onClick={handleUpdateName}
                disabled={isSavingName || !displayName.trim()}
                className="px-4 py-2.5 text-sm font-light tracking-tight text-white bg-brand-fill border border-brand rounded-md hover:opacity-80 transition-opacity disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {t.save}
              </button>
            </div>
          </div>

          {/* Aviso de Privacidade */}
          <div className="mt-4 pt-4 border-t border-line-subtle">
            <div className="border border-info/25 p-4 rounded-lg">
              <div className="flex items-start">
                <div className="flex-shrink-0">
                  <Info className="h-5 w-5 text-info mt-0.5" />
                </div>
                <div className="ml-3">
                  <h3 className="text-sm font-medium text-info mb-1">
                    {t.privacyNotice}
                  </h3>
                  <ul className="list-disc space-y-1 pl-4 text-sm font-light text-info">
                    <li>Seus dados ficam só no banco de dados deste servidor; os bancos chegam pelo Meu Pluggy, só para leitura.</li>
                    <li>A sessão tem duração fixa (30 minutos, ajustável em SESSION_TTL_MINUTES) e não é renovada pelo uso. Depois, o Recta pede a senha de novo.</li>
                    <li>
                      Trocar a senha: <code className="font-mono">npm run set-password -w apps/api</code> no servidor (encerra todas as sessões).
                    </li>
                    <li>
                      Backup: <code className="font-mono">npm run db:backup</code>; restaurar: <code className="font-mono">npm run db:restore</code>.
                    </li>
                  </ul>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <ApplePaySettings />

      {/* Aparência / Tema */}
      <div className="surface-card p-4 sm:p-6 mb-4 sm:mb-6">
        <h2 className="card-title mb-4 flex items-center">
          {theme === "dark" ? (
            <Moon className="h-5 w-5 mr-2" />
          ) : (
            <Sun className="h-5 w-5 mr-2" />
          )}
          {t.appearance}
        </h2>
        <p className="text-sm font-light text-content-tertiary mb-4">
          {t.themeDescription}
        </p>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span className="text-sm font-medium text-content-secondary">
              {t.theme}:
            </span>
            <span className="text-sm font-light text-content-tertiary">
              {theme === "dark" ? t.darkMode : t.lightMode}
            </span>
          </div>
          <button
            onClick={toggleTheme}
            className={`
              relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-primary-500 focus:ring-offset-2
              ${theme === "dark" ? "bg-primary-600" : "bg-gray-300"}
            `}
            aria-label={t.theme}
          >
            <span
              className={`
                inline-block h-4 w-4 transform rounded-full bg-white transition-transform
                ${theme === "dark" ? "translate-x-6" : "translate-x-1"}
              `}
            />
          </button>
        </div>
      </div>

      {/* Categorias personalizadas */}
      <div className="surface-card p-4 sm:p-6 mb-4 sm:mb-6">
        <h2 className="card-title mb-4 flex items-center">
          <Tag className="h-5 w-5 mr-2" />
          {t.manageCategories}
        </h2>
        <p className="text-sm font-light text-content-tertiary mb-4">
          {t.noCustomCategories}
        </p>

        {categoryForm ? (
          <div className="flex flex-wrap items-end gap-2 mb-4 p-3 rounded-xl bg-surface-sunken/70">
            <div className="flex-1 min-w-[140px]">
              <label className="block text-xs font-medium text-content-secondary mb-1">{t.name}</label>
              <input
                value={categoryForm.name}
                onChange={(e) => setCategoryForm((f) => (f ? { ...f, name: e.target.value } : null))}
                className="w-full px-3 py-2.5 border border-line-subtle rounded-md bg-surface-elevated text-content text-sm font-light tracking-tight"
                placeholder={t.name}
              />
            </div>
            {!categoryForm.id && (
              <div className="min-w-[120px]">
                <label className="block text-xs font-medium text-content-secondary mb-1">{t.type}</label>
                <Select
                  size="sm"
                  aria-label={t.type}
                  value={categoryForm.type}
                  onChange={(type) => setCategoryForm((f) => (f ? { ...f, type } : null))}
                  options={[
                    { value: CategoryType.INCOME, label: t.income },
                    { value: CategoryType.EXPENSE, label: t.expense },
                  ]}
                />
              </div>
            )}
            <div className="flex gap-2">
              <button
                onClick={async () => {
                  if (!categoryForm?.name.trim() || !householdId) return;
                  try {
                    if (categoryForm.id) {
                      await updateCategory.mutateAsync({ id: categoryForm.id, name: categoryForm.name.trim() });
                      success(t.update);
                    } else {
                      await createCategory.mutateAsync({
                        householdId,
                        name: categoryForm.name.trim(),
                        type: categoryForm.type,
                      });
                      success(t.create);
                    }
                    setCategoryForm(null);
                  } catch (err: unknown) {
                    showError(err instanceof Error ? err.message : "Erro");
                  }
                }}
                disabled={!categoryForm.name.trim() || createCategory.isPending || updateCategory.isPending}
                className="px-3 py-2.5 text-sm font-light tracking-tight text-white bg-brand-fill border border-brand rounded-md hover:opacity-80 transition-opacity disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {categoryForm.id ? t.save : t.create}
              </button>
              <button
                onClick={() => setCategoryForm(null)}
                className="px-3 py-2.5 border border-line-subtle text-content text-sm font-light tracking-tight rounded-md hover:opacity-70 transition-opacity bg-surface-elevated"
              >
                {t.cancel}
              </button>
            </div>
          </div>
        ) : (
          <button
            onClick={() => setCategoryForm({ id: null, name: "", type: CategoryType.EXPENSE })}
            className="mb-4 inline-flex items-center gap-2 px-3 py-2.5 text-sm font-light tracking-tight text-white bg-brand-fill border border-brand rounded-md hover:opacity-80 transition-opacity"
          >
            <Plus className="h-4 w-4" />
            {t.addCategory}
          </button>
        )}

        <ul className="space-y-2">
          {customCategories.map((c) => (
            <li
              key={c.id}
              className="flex items-center justify-between py-2 px-3 rounded-md border border-line-subtle"
            >
              <span className="font-light text-content">{c.name}</span>
              <div className="flex items-center gap-2">
                <span
                  className={`text-xs px-2 py-0.5 rounded-full border font-light ${c.type === CategoryType.INCOME ? "border-green-300 dark:border-green-700 text-positive" : "border-negative/60 text-negative"
                    }`}
                >
                  {c.type === CategoryType.INCOME ? t.income : t.expense}
                </span>
                <button
                  type="button"
                  onClick={() => setCategoryForm({ id: c.id, name: c.name, type: c.type })}
                  className="p-1.5 text-gray-500 hover:text-brand"
                  aria-label={t.edit}
                >
                  <Pencil className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setCategoryDeleteConfirm({ id: c.id, name: c.name })}
                  className="p-1.5 text-gray-500 hover:text-red-600 dark:hover:text-red-400"
                  aria-label={t.delete}
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </li>
          ))}
        </ul>

        <ConfirmModal
          isOpen={!!categoryDeleteConfirm}
          onClose={() => setCategoryDeleteConfirm(null)}
          onConfirm={async () => {
            if (!categoryDeleteConfirm) return;
            try {
              await deleteCategory.mutateAsync(categoryDeleteConfirm.id);
              success(t.delete);
              setCategoryDeleteConfirm(null);
            } catch (err: unknown) {
              const code = (err as Error & { code?: string }).code;
              if (code === "CATEGORY_IN_USE") {
                showError(t.categoryDeleteInUse);
              } else {
                showError(err instanceof Error ? err.message : t.error);
              }
            }
          }}
          title={t.delete}
          message={t.delete + ": " + (categoryDeleteConfirm?.name ?? "") + "?"}
          variant="danger"
          isLoading={deleteCategory.isPending}
        />
      </div>

      {/* Moeda Base */}
      <div className="surface-card p-4 sm:p-6 mb-4 sm:mb-6">
        <h2 className="card-title mb-4 flex items-center">
          <DollarSign className="h-5 w-5 mr-2" />
          {t.baseCurrency}
        </h2>
        <p className="text-sm font-light text-content-tertiary mb-4">
          {t.baseCurrencyDescription}
        </p>
        <SelectCombobox
          value={baseCurrency}
          onValueChange={handleBaseCurrencyChange}
          options={currencyOptions}
          placeholder={t.selectCurrency}
          searchable={true}
        />
        <p className="mt-2 text-xs font-light text-content-tertiary">
          {t.baseCurrency}:{" "}
          <span className="font-light text-content">
            {currencyInfo.symbol} {currencyInfo.name}
          </span>
        </p>
      </div>

      {/* Idioma */}
      <div className="surface-card p-4 sm:p-6 mb-4 sm:mb-6">
        <h2 className="card-title mb-4 flex items-center">
          <Languages className="h-5 w-5 mr-2" />
          {t.language}
        </h2>
        <p className="text-sm font-light text-content-tertiary mb-4">
          {t.languageDescription}
        </p>
        <SelectCombobox
          value={locale}
          onValueChange={handleLocaleChange}
          options={languageOptions}
          placeholder={t.selectLanguage}
          searchable={true}
        />
        <p className="mt-2 text-xs font-light text-content-tertiary">
          {t.language}:{" "}
          <span className="font-light text-content">
            {LANGUAGES.find((l) => l.code === locale)?.name || "Português"}
          </span>
        </p>
      </div>

      {/* Informações do App */}
      <div className="surface-card p-4 sm:p-6">
        <h2 className="card-title mb-4 flex items-center">
          <Info className="h-5 w-5 mr-2" />
          {t.appInfo}
        </h2>
        <div className="space-y-2">
          <div className="flex justify-between items-center">
            <span className="text-sm font-light text-content-tertiary">
              {t.appVersion}:
            </span>
            <span className="text-sm font-light text-content">
              v{packageJson.version}
            </span>
          </div>
        </div>
      </div>



    </div>
  );
};

export default SettingsPage;
