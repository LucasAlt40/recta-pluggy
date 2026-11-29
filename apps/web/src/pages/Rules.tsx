import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale/pt-BR';
import { Pencil, Plus, Sparkles, Trash2, Wand2, Users } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { Badge, Button, Card, EmptyState, Field, IconButton, Input, Modal, MoneyText, SegmentedControl, Select, Switch } from '../components/ui';
import CategoryCombobox, { useCategoryOptions } from '../components/CategoryCombobox';
import { useToastContext } from '../context/ToastContext';
import { useAccounts } from '../hooks/api/useAccounts';
import { useDefaultHousehold } from '../hooks/useDefaultHousehold';
import { parseDateFromAPI } from '../utils/format';
import {
  previewRule,
  ruleToInput,
  useDeleteRule,
  useRules,
  useSaveRule,
  type Rule,
  type RuleDirection,
  type RuleInput,
  type RuleNature,
  type RulePreview,
} from '../hooks/api/useRules';
import { plural } from '../utils/format';

const DIRECTIONS: Array<{ value: RuleDirection; label: string }> = [
  { value: 'ANY', label: 'Qualquer' },
  { value: 'OUT', label: 'Saídas' },
  { value: 'IN', label: 'Entradas' },
];

const NATURES: Array<{ value: RuleNature | ''; label: string }> = [
  { value: '', label: 'Manter a do banco' },
  { value: 'EXPENSE', label: 'Despesa' },
  { value: 'INCOME', label: 'Receita' },
  { value: 'INTERNAL_TRANSFER', label: 'Transferência entre minhas contas' },
  { value: 'REFUND', label: 'Reembolso / estorno (abate a despesa)' },
  { value: 'IGNORED', label: 'Ignorar (não conta nos relatórios)' },
];

const natureLabel = (n: RuleNature | null) => NATURES.find((x) => x.value === n)?.label ?? '';

type FamilyChoice = 'KEEP' | 'YES' | 'NO';

interface FormState {
  id?: string;
  pattern: string;
  direction: RuleDirection;
  accountId: string;
  minAmount: string;
  maxAmount: string;
  categoryName: string;
  setNature: RuleNature | '';
  family: FamilyChoice;
  priority: number;
  enabled: boolean;
}

const emptyForm = (): FormState => ({ pattern: '', direction: 'OUT', accountId: '', minAmount: '', maxAmount: '', categoryName: '', setNature: '', family: 'KEEP', priority: 100, enabled: true });

const fromRule = (r: Rule): FormState => ({
  id: r.id,
  pattern: r.pattern,
  direction: r.direction,
  accountId: r.accountId ?? '',
  minAmount: r.minAmount != null ? String(r.minAmount).replace('.', ',') : '',
  maxAmount: r.maxAmount != null ? String(r.maxAmount).replace('.', ',') : '',
  categoryName: r.categoryName ?? '',
  setNature: r.setNature ?? '',
  family: r.setIsFamily === null ? 'KEEP' : r.setIsFamily ? 'YES' : 'NO',
  priority: r.priority,
  enabled: r.enabled,
});

const money = (v: string) => (v.trim() ? Number(v.replace(/\./g, '').replace(',', '.')) : null);

const toInput = (f: FormState): RuleInput => ({
  pattern: f.pattern,
  direction: f.direction,
  accountId: f.accountId || null,
  minAmount: money(f.minAmount),
  maxAmount: money(f.maxAmount),
  categoryName: f.categoryName || null,
  setNature: f.setNature || null,
  setIsFamily: f.family === 'KEEP' ? null : f.family === 'YES',
  priority: f.priority,
  enabled: f.enabled,
});

function RuleModal({ initial, onClose }: { initial: FormState; onClose: () => void }) {
  const [form, setForm] = useState<FormState>(initial);
  const [preview, setPreview] = useState<RulePreview | null>(null);
  const save = useSaveRule();
  const { success, error } = useToastContext();
  const { householdId } = useDefaultHousehold();
  const { data: accountsData } = useAccounts({ householdId: householdId ?? '' });
  const accountOptions = useMemo(
    () => [{ value: '', label: 'Todas as contas' }, ...(accountsData?.accounts ?? []).map((a) => ({ value: a.id, label: a.name }))],
    [accountsData],
  );
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }));

  // Live preview of what the text matches.
  useEffect(() => {
    if (form.pattern.trim().length < 2) {
      setPreview(null);
      return;
    }
    let alive = true;
    const timer = setTimeout(async () => {
      try {
        const p = await previewRule({
          pattern: form.pattern,
          direction: form.direction,
          accountId: form.accountId || null,
          minAmount: money(form.minAmount),
          maxAmount: money(form.maxAmount),
        });
        if (alive) setPreview(p);
      } catch {
        if (alive) setPreview(null);
      }
    }, 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [form.pattern, form.direction, form.accountId, form.minAmount, form.maxAmount]);

  const hasEffect = !!form.categoryName || !!form.setNature || form.family !== 'KEEP';
  const valid = form.pattern.trim().length >= 2 && hasEffect;

  const submit = async () => {
    try {
      const res = await save.mutateAsync({ ...toInput(form), id: form.id });
      success(`Regra salva · ${plural(res.changed, 'transação atualizada', 'transações atualizadas')}`);
      onClose();
    } catch (e) {
      error(e instanceof Error ? e.message : 'Não foi possível salvar a regra');
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={form.id ? 'Editar regra' : 'Nova regra'}
      description="Vale para as transações já importadas e para as próximas. Suas edições manuais continuam valendo."
      icon={Wand2}
      size="lg"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancelar</Button>
          <Button onClick={submit} disabled={!valid} isLoading={save.isPending}>Salvar</Button>
        </div>
      }
    >
      <div className="space-y-4">
        <Field label="Quando a descrição contém" hint="Sem diferença de maiúsculas, acentos ou símbolos. Ex.: IFD SABOR, UBER, NETFLIX" required>
          <Input value={form.pattern} onChange={(e) => set('pattern', e.target.value)} placeholder="Texto da descrição" autoFocus />
        </Field>
        <div className="grid gap-4 sm:grid-cols-[1.2fr_1fr]">
          <Field label="Direção">
            <SegmentedControl label="Direção" options={DIRECTIONS} value={form.direction} onChange={(v) => set('direction', v)} fullWidth size="sm" />
          </Field>
          <Field label="Conta">
            <Select value={form.accountId} onChange={(v) => set('accountId', v)} options={accountOptions} />
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Valor a partir de" hint="Opcional">
            <Input inputMode="decimal" value={form.minAmount} onChange={(e) => set('minAmount', e.target.value)} placeholder="0,00" suffix="R$" />
          </Field>
          <Field label="Valor até" hint="Opcional">
            <Input inputMode="decimal" value={form.maxAmount} onChange={(e) => set('maxAmount', e.target.value)} placeholder="0,00" suffix="R$" />
          </Field>
        </div>

        <div className="rounded-lg bg-surface-sunken px-3 py-2 text-[13px] text-content-secondary">
          {!preview ? (
            'Digite um texto para ver quais transações a regra pega.'
          ) : preview.count === 0 ? (
            'Nenhuma transação importada tem esse texto.'
          ) : (
            <>
              <p className="font-medium text-content">{plural(preview.count, "transação", "transações")} com esse texto</p>
              <ul className="mt-1 space-y-0.5">
                {preview.sample.map((s) => (
                  <li key={s.id} className="flex justify-between gap-3">
                    <span className="truncate">
                      {format(parseDateFromAPI(s.date), 'dd/MM/yy', { locale: ptBR })} · {s.description}
                    </span>
                    <MoneyText value={s.amount} className="shrink-0 tabular-nums" />
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>

        <p className="text-sm font-medium text-content">Então</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Categoria">
            <CategoryCombobox value={form.categoryName} onValueChange={(v) => set('categoryName', v)} householdId={householdId ?? undefined} showAllOption allOptionLabel="Manter a do banco" />
          </Field>
          <Field label="Natureza">
            <Select value={form.setNature} onChange={(v) => set('setNature', v as RuleNature | '')} options={NATURES} />
          </Field>
        </div>
        <Field label="Família">
          <SegmentedControl
            label="Família"
            options={[
              { value: 'KEEP', label: 'Não mexer' },
              { value: 'YES', label: 'Marcar como família' },
              { value: 'NO', label: 'Minha' },
            ]}
            value={form.family}
            onChange={(v) => set('family', v as FamilyChoice)}
            fullWidth
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Prioridade" hint="Menor vence quando duas regras pegam a mesma transação">
            <Input type="number" min={0} max={1000} value={form.priority} onChange={(e) => set('priority', Number(e.target.value) || 0)} />
          </Field>
          <label className="flex items-center gap-3 self-start pt-7 text-sm text-content">
            <Switch checked={form.enabled} onChange={(v) => set('enabled', v)} label="Regra ativa" />
            Regra ativa
          </label>
        </div>
        {!hasEffect && form.pattern.trim().length >= 2 && (
          <p className="text-[13px] text-warning">Escolha pelo menos uma categoria, natureza ou família.</p>
        )}
      </div>
    </Modal>
  );
}

function RuleRow({ rule, accountName, onEdit }: { rule: Rule; accountName: (id: string | null) => string; onEdit: () => void }) {
  const { labelOf } = useCategoryOptions({ keep: rule.categoryName ? [rule.categoryName] : [] });
  const save = useSaveRule();
  const remove = useDeleteRule();
  const { success } = useToastContext();
  const effects = [
    rule.categoryName ? labelOf(rule.categoryName) : null,
    rule.setNature ? natureLabel(rule.setNature) : null,
    rule.setIsFamily === true ? 'Família' : rule.setIsFamily === false ? 'Minha' : null,
  ].filter(Boolean);

  const toggle = (enabled: boolean) => save.mutate({ ...ruleToInput(rule), enabled, id: rule.id });
  const del = async () => {
    if (!window.confirm(`Excluir a regra "${rule.pattern}"? As transações voltam para a categoria do banco.`)) return;
    const res = await remove.mutateAsync(rule.id);
    success(`Regra excluída · ${plural(res.changed, 'transação atualizada', 'transações atualizadas')}`);
  };

  return (
    <li className={`flex items-center justify-between gap-3 py-3 ${rule.enabled ? '' : 'opacity-60'}`}>
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 text-[15px] font-medium text-content">
          <span className="font-mono text-[14px]">{rule.pattern}</span>
          {rule.origin === 'LEARNED' && <Badge tone="info" icon={Sparkles}>Aprendida</Badge>}
          {rule.setIsFamily && <Badge tone="brand" icon={Users}>Família</Badge>}
        </p>
        <p className="mt-0.5 text-[13px] text-content-secondary">
          {DIRECTIONS.find((d) => d.value === rule.direction)?.label}
          {rule.accountId ? ` · ${accountName(rule.accountId)}` : ''}
          {rule.minAmount != null || rule.maxAmount != null
            ? ` · ${rule.minAmount != null ? `de R$ ${rule.minAmount.toLocaleString('pt-BR')}` : ''}${rule.maxAmount != null ? ` até R$ ${rule.maxAmount.toLocaleString('pt-BR')}` : ''}`
            : ''}{' '}
          → {effects.join(' · ')}
        </p>
        <p className="text-[12px] text-content-tertiary">
          {plural(rule.hits, "transação", "transações")} · prioridade {rule.priority}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Switch checked={rule.enabled} onChange={toggle} label={rule.enabled ? 'Ativa' : 'Desativada'} disabled={save.isPending} />
        <IconButton icon={Pencil} label="Editar" variant="ghost" onClick={onEdit} />
        <IconButton icon={Trash2} label="Excluir" variant="ghost" onClick={del} />
      </div>
    </li>
  );
}

const Rules = () => {
  const { data: rules = [], isLoading } = useRules();
  const { householdId } = useDefaultHousehold();
  const { data: accountsData } = useAccounts({ householdId: householdId ?? '' });
  const accountName = (id: string | null) => accountsData?.accounts.find((a) => a.id === id)?.name ?? '';
  const [editing, setEditing] = useState<FormState | null>(null);
  // Opened from a transaction ("Criar regra a partir desta"): form starts filled.
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    if (params.get('new') !== '1') return;
    const direction = params.get('direction');
    setEditing({
      ...emptyForm(),
      pattern: params.get('pattern') ?? '',
      direction: direction === 'IN' || direction === 'ANY' ? direction : 'OUT',
      accountId: '',
    });
    setParams({}, { replace: true });
  }, [params, setParams]);
  const learned = rules.filter((r) => r.origin === 'LEARNED').length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Regras"
        description={
          isLoading
            ? 'Carregando…'
            : `${plural(rules.length, 'regra', 'regras')}${learned ? ` · ${plural(learned, 'aprendida', 'aprendidas')} com suas correções` : ''}`
        }
      >
        <Button icon={Plus} onClick={() => setEditing(emptyForm())}>Nova regra</Button>
      </PageHeader>

      <Card padding="lg">
        <h2 className="font-rounded text-lg font-semibold text-content">Como a categoria é decidida</h2>
        <p className="mt-1 text-sm text-content-secondary">
          1. A categoria do banco vira a do Recta. 2. Suas regras, por prioridade. 3. O que você editou à mão sempre vence.
          Quando você corrige o mesmo comerciante para a mesma categoria duas vezes, o Recta cria uma regra aprendida.
        </p>
        {rules.length === 0 && !isLoading ? (
          <EmptyState
            icon={Wand2}
            title="Nenhuma regra ainda"
            description="Crie uma regra ou corrija a categoria de uma transação duas vezes para o Recta aprender."
            action={{ label: 'Nova regra', onClick: () => setEditing(emptyForm()), icon: Plus }}
          />
        ) : (
          <ul className="mt-2 divide-y divide-line-subtle">
            {rules.map((r) => (
              <RuleRow key={r.id} rule={r} accountName={accountName} onEdit={() => setEditing(fromRule(r))} />
            ))}
          </ul>
        )}
      </Card>

      {editing && <RuleModal initial={editing} onClose={() => setEditing(null)} />}
    </div>
  );
};

export default Rules;
