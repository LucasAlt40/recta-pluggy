/** Things owned or owed outside the banks (e.g. the car). They count in net worth (M8). */
import { useState } from 'react';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale/pt-BR';
import { Car, Building2, LineChart, Package, HandCoins, Plus, Trash2, Pencil, TrendingUp, type LucideIcon } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { Badge, Button, Card, EmptyState, Field, IconButton, Input, Modal, MoneyText, Select, Switch, Textarea } from '../components/ui';
import { useToastContext } from '../context/ToastContext';
import { parseDateFromAPI } from '../utils/format';
import {
  useAddValuation,
  useAssets,
  useCreateAsset,
  useDeleteAsset,
  useDeleteValuation,
  useUpdateAsset,
  type AssetKind,
  type ManualAsset,
} from '../hooks/api/usePosition';
import { plural } from '../utils/format';

const KINDS: Array<{ value: AssetKind; label: string; icon: LucideIcon }> = [
  { value: 'VEHICLE', label: 'Veículo', icon: Car },
  { value: 'REAL_ESTATE', label: 'Imóvel', icon: Building2 },
  { value: 'INVESTMENT', label: 'Investimento', icon: LineChart },
  { value: 'OTHER', label: 'Outro bem', icon: Package },
  { value: 'DEBT', label: 'Dívida (fora dos bancos)', icon: HandCoins },
];
const kindOf = (k: AssetKind) => KINDS.find((x) => x.value === k)!;
const todayYmd = () => format(new Date(), 'yyyy-MM-dd');
const fmtDate = (ymd: string) => format(parseDateFromAPI(ymd), 'dd/MM/yyyy', { locale: ptBR });
const parseMoney = (v: string) => Number(v.replace(/\./g, '').replace(',', '.'));

interface EditState {
  id?: string;
  name: string;
  kind: AssetKind;
  value: string;
  valuedAt: string;
  notes: string;
  includeInNetWorth: boolean;
  securedByAssetId: string;
  financed: boolean;
  installmentAmount: string;
  totalInstallments: string;
  paidInstallments: string;
  nextDueDate: string;
  paymentPattern: string;
  lateFee: string;
  dailyInterest: string;
}

const noFinancing = { securedByAssetId: '', financed: false, installmentAmount: '', totalInstallments: '', paidInstallments: '', nextDueDate: todayYmd(), paymentPattern: '', lateFee: '', dailyInterest: '' };
const moneyText = (v: number | null | undefined) => (v == null ? '' : v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

const toEdit = (a: ManualAsset): EditState => ({
  id: a.id,
  name: a.name,
  kind: a.kind,
  value: String(a.value),
  valuedAt: a.valuedAt,
  notes: a.notes ?? '',
  includeInNetWorth: a.includeInNetWorth,
  securedByAssetId: a.securedByAssetId ?? '',
  financed: !!a.financing,
  installmentAmount: moneyText(a.financing?.installmentAmount),
  totalInstallments: a.financing ? String(a.financing.totalInstallments) : '',
  paidInstallments: a.financing ? String(a.financing.paid) : '',
  nextDueDate: a.financing?.nextDueDate ?? todayYmd(),
  paymentPattern: a.financing?.paymentPattern ?? '',
  lateFee: moneyText(a.financing?.lateFee),
  dailyInterest: moneyText(a.financing?.dailyInterest),
});

const optMoney = (v: string) => (v.trim() ? parseMoney(v) : null);

function AssetModal({ initial, assets, onClose }: { initial: EditState; assets: ManualAsset[]; onClose: () => void }) {
  const [form, setForm] = useState(initial);
  const create = useCreateAsset();
  const update = useUpdateAsset();
  const { success, error } = useToastContext();
  const set = <K extends keyof EditState>(k: K, v: EditState[K]) => setForm((f) => ({ ...f, [k]: v }));
  const value = parseMoney(form.value);
  const financed = form.kind === 'DEBT' && form.financed;
  const installment = parseMoney(form.installmentAmount);
  const total = Number(form.totalInstallments);
  const paid = Number(form.paidInstallments || 0);
  const financingValid = Number.isFinite(installment) && installment > 0 && Number.isInteger(total) && total > 0 && Number.isInteger(paid) && paid >= 0 && paid <= total && !!form.nextDueDate;
  const valid =
    form.name.trim().length > 0 && (financed ? financingValid : form.id ? true : Number.isFinite(value) && value >= 0);
  const financing = financed
    ? {
        installmentAmount: installment,
        totalInstallments: total,
        paidInstallments: paid,
        nextDueDate: form.nextDueDate,
        paymentPattern: form.paymentPattern.trim() || null,
        lateFee: optMoney(form.lateFee),
        dailyInterest: optMoney(form.dailyInterest),
      }
    : null;
  const collateralOptions = [{ value: '', label: 'Nenhum' }, ...assets.filter((a) => a.kind !== 'DEBT' && a.id !== form.id).map((a) => ({ value: a.id, label: a.name }))];

  const submit = async () => {
    try {
      if (form.id) {
        await update.mutateAsync({
          id: form.id,
          name: form.name,
          kind: form.kind,
          notes: form.notes || null,
          includeInNetWorth: form.includeInNetWorth,
          financing,
          securedByAssetId: form.kind === 'DEBT' ? form.securedByAssetId || null : null,
        });
      } else {
        await create.mutateAsync({
          name: form.name,
          kind: form.kind,
          ...(financed ? {} : { value, valuedAt: form.valuedAt }),
          notes: form.notes || null,
          includeInNetWorth: form.includeInNetWorth,
          financing,
          securedByAssetId: form.kind === 'DEBT' ? form.securedByAssetId || null : null,
        });
      }
      success('Salvo');
      onClose();
    } catch (e) {
      error(e instanceof Error ? e.message : 'Não foi possível salvar');
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={form.id ? 'Editar' : 'Novo bem ou dívida'}
      description="Fica fora dos bancos e entra no patrimônio. Atualize o valor quando quiser (ex.: tabela FIPE do carro)."
      icon={Package}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancelar</Button>
          <Button onClick={submit} disabled={!valid} isLoading={create.isPending || update.isPending}>Salvar</Button>
        </div>
      }
    >
      <div className="space-y-4">
        <Field label="Nome" required>
          <Input value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="Ex.: Carro" autoFocus />
        </Field>
        <Field label="Tipo">
          <Select value={form.kind} onChange={(v) => set('kind', v as AssetKind)} options={KINDS.map((k) => ({ value: k.value, label: k.label, icon: k.icon }))} />
        </Field>
        {form.kind === 'DEBT' && (
          <label className="flex items-center justify-between gap-3 text-sm text-content">
            Financiamento em parcelas fixas
            <Switch checked={form.financed} onChange={(v) => set('financed', v)} label="Financiamento em parcelas fixas" />
          </label>
        )}
        {financed && (
          <div className="space-y-4 rounded-xl bg-surface-sunken p-3">
            {/* The amount gets its own row: in three columns a value like "1.234,56" was cut off in the modal. */}
            <div className="grid grid-cols-2 gap-4">
              <div className="col-span-2">
                <Field label="Valor da parcela" required>
                  <Input inputMode="decimal" value={form.installmentAmount} onChange={(e) => set('installmentAmount', e.target.value)} placeholder="0,00" suffix="R$" />
                </Field>
              </div>
              <Field label="Total de parcelas" required>
                <Input inputMode="numeric" value={form.totalInstallments} onChange={(e) => set('totalInstallments', e.target.value)} placeholder="48" />
              </Field>
              <Field label="Já pagas" required>
                <Input inputMode="numeric" value={form.paidInstallments} onChange={(e) => set('paidInstallments', e.target.value)} placeholder="0" />
              </Field>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Próxima parcela vence em" required hint={Number.isInteger(paid) ? `Parcela ${paid + 1}` : undefined}>
                <Input type="date" value={form.nextDueDate} onChange={(e) => set('nextDueDate', e.target.value)} />
              </Field>
              <Field label="Bem financiado">
                <Select value={form.securedByAssetId} onChange={(v) => set('securedByAssetId', v)} options={collateralOptions} />
              </Field>
            </div>
            <Field label="Como o pagamento aparece no banco" hint="Cada pagamento com esse texto, de pelo menos uma parcela, conta como parcela paga. Ex.: BANCO EXEMPLO">
              <Input value={form.paymentPattern} onChange={(e) => set('paymentPattern', e.target.value)} placeholder="Texto da descrição do boleto" />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Multa por atraso">
                <Input inputMode="decimal" value={form.lateFee} onChange={(e) => set('lateFee', e.target.value)} placeholder="0,00" suffix="R$" />
              </Field>
              <Field label="Juros por dia de atraso">
                <Input inputMode="decimal" value={form.dailyInterest} onChange={(e) => set('dailyInterest', e.target.value)} placeholder="0,00" suffix="R$" />
              </Field>
            </div>
            {financingValid && (
              <p className="text-[13px] text-content-secondary">
                {total - paid === 1 ? 'Falta 1 parcela' : `Faltam ${total - paid} parcelas`}: {(installment * (total - paid)).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
              </p>
            )}
          </div>
        )}
        {!form.id && !financed && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={form.kind === 'DEBT' ? 'Quanto deve' : 'Valor atual'} required>
              <Input inputMode="decimal" value={form.value} onChange={(e) => set('value', e.target.value)} placeholder="0,00" suffix="R$" />
            </Field>
            <Field label="Avaliado em">
              <Input type="date" value={form.valuedAt} onChange={(e) => set('valuedAt', e.target.value)} />
            </Field>
          </div>
        )}
        <Field label="Observações">
          <Textarea value={form.notes} onChange={(e) => set('notes', e.target.value)} rows={2} placeholder="Ex.: placa, modelo, de onde veio o valor" />
        </Field>
        <label className="flex items-center justify-between gap-3 text-sm text-content">
          Contar no patrimônio
          <Switch checked={form.includeInNetWorth} onChange={(v) => set('includeInNetWorth', v)} label="Contar no patrimônio" />
        </label>
      </div>
    </Modal>
  );
}

function ValuationModal({ asset, onClose }: { asset: ManualAsset; onClose: () => void }) {
  const [value, setValue] = useState('');
  const [valuedAt, setValuedAt] = useState(todayYmd());
  const add = useAddValuation();
  const remove = useDeleteValuation();
  const { success, error } = useToastContext();
  const parsed = parseMoney(value);
  const submit = async () => {
    try {
      await add.mutateAsync({ id: asset.id, value: parsed, valuedAt });
      success('Valor atualizado');
      onClose();
    } catch (e) {
      error(e instanceof Error ? e.message : 'Não foi possível salvar');
    }
  };
  return (
    <Modal
      isOpen
      onClose={onClose}
      title={`Atualizar valor · ${asset.name}`}
      icon={TrendingUp}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Fechar</Button>
          <Button onClick={submit} disabled={!value || !Number.isFinite(parsed) || parsed < 0} isLoading={add.isPending}>Salvar valor</Button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Novo valor" required>
            <Input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder="0,00" suffix="R$" autoFocus />
          </Field>
          <Field label="Data">
            <Input type="date" value={valuedAt} onChange={(e) => setValuedAt(e.target.value)} />
          </Field>
        </div>
        <div>
          <p className="text-sm font-medium text-content">Histórico</p>
          <ul className="mt-1 divide-y divide-line-subtle text-[14px]">
            {asset.valuations.map((v) => (
              <li key={v.id} className="flex items-center justify-between gap-3 py-1.5">
                <span className="text-content-secondary">{fmtDate(v.valuedAt)}</span>
                <span className="flex items-center gap-1">
                  <MoneyText value={v.value} size="sm" />
                  {asset.valuations.length > 1 && (
                    <IconButton icon={Trash2} label="Excluir este valor" variant="ghost" size="sm" onClick={() => remove.mutate({ id: asset.id, valuationId: v.id })} />
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Modal>
  );
}

const Assets = () => {
  const { data: assets = [], isLoading } = useAssets();
  const remove = useDeleteAsset();
  const { success } = useToastContext();
  const [editing, setEditing] = useState<EditState | null>(null);
  const [valuing, setValuing] = useState<ManualAsset | null>(null);
  const counted = assets.filter((a) => a.includeInNetWorth);
  const total = counted.reduce((s, a) => s + (a.kind === 'DEBT' ? -a.value : a.value), 0);
  const blank = (): EditState => ({ name: '', kind: 'VEHICLE', value: '', valuedAt: todayYmd(), notes: '', includeInNetWorth: true, ...noFinancing });

  const del = async (a: ManualAsset) => {
    if (!window.confirm(`Excluir "${a.name}" e todo o histórico de valores?`)) return;
    await remove.mutateAsync(a.id);
    success('Excluído');
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Bens e dívidas" description={isLoading ? 'Carregando…' : `Fora dos bancos · somam no patrimônio`}>
        <Button icon={Plus} onClick={() => setEditing(blank())}>Adicionar</Button>
      </PageHeader>

      <Card padding="lg">
        {assets.length === 0 && !isLoading ? (
          <EmptyState
            icon={Car}
            title="Nada cadastrado"
            description="Cadastre o carro, um imóvel, investimentos que não vêm dos bancos ou uma dívida com alguém."
            action={{ label: 'Adicionar', onClick: () => setEditing(blank()), icon: Plus }}
          />
        ) : (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <p className="text-sm text-content-secondary">Total no patrimônio</p>
              <MoneyText value={total} size="lg" />
            </div>
            <ul className="mt-2 divide-y divide-line-subtle">
              {assets.map((a) => {
                const k = kindOf(a.kind);
                const Icon = k.icon;
                const previous = a.valuations[1];
                const f = a.financing;
                return (
                  <li key={a.id} className={`flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:py-3 ${a.includeInNetWorth ? '' : 'opacity-60'}`}>
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface-sunken">
                        <Icon className="h-5 w-5 text-content-secondary" aria-hidden="true" />
                      </span>
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-2 text-[15px] font-medium text-content">
                          {a.name}
                          {!a.includeInNetWorth && <Badge tone="neutral">Fora do patrimônio</Badge>}
                        </p>
                        {f ? (
                          <p className="text-[13px] text-content-secondary">
                            {f.next
                              ? `Parcela ${f.next.number}/${f.totalInstallments} · vence ${fmtDate(f.next.dueDate)} · faltam ${f.remaining}`
                              : `Quitado (${f.totalInstallments} parcelas)`}
                            {f.next?.state === 'OVERDUE' && <span className="font-medium text-negative"> · atrasada {plural(f.next.daysLate, 'dia', 'dias')}</span>}
                            {f.next?.state === 'DUE_TODAY' && <span className="font-medium text-warning"> · vence hoje</span>}
                          </p>
                        ) : (
                          <p className="text-[13px] text-content-secondary">
                            {k.label} · avaliado em {fmtDate(a.valuedAt)}
                            {previous ? ` · antes ${previous.value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}` : ''}
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1 ps-[52px] sm:ps-0">
                      <MoneyText value={a.kind === 'DEBT' ? -a.value : a.value} size="md" className="me-auto sm:me-0" />
                      {!f && <IconButton icon={TrendingUp} label="Atualizar valor" variant="ghost" onClick={() => setValuing(a)} />}
                      <IconButton
                        icon={Pencil}
                        label="Editar"
                        variant="ghost"
                        onClick={() => setEditing(toEdit(a))}
                      />
                      <IconButton icon={Trash2} label="Excluir" variant="ghost" onClick={() => del(a)} />
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </Card>

      {editing && <AssetModal initial={editing} assets={assets} onClose={() => setEditing(null)} />}
      {valuing && <ValuationModal asset={assets.find((a) => a.id === valuing.id) ?? valuing} onClose={() => setValuing(null)} />}
    </div>
  );
};

export default Assets;
