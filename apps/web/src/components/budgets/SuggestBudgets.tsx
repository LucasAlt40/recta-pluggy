/** "Sugerir pela média": budgets from the last 3 months of real spending, chosen in one go. */
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { Button, Modal, MoneyText } from '../ui';
import { apiClient } from '../../utils/api';
import { useToastContext } from '../../context/ToastContext';
import { plural } from '../../utils/format';

interface Suggestion {
  categoryName: string;
  name: string;
  average: number;
  suggested: number;
}

export function SuggestBudgets({ month }: { month: string }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Suggestion[] | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const queryClient = useQueryClient();
  const { success, error } = useToastContext();

  useEffect(() => {
    if (!open) return;
    setItems(null);
    apiClient
      .post<{ suggestions: Suggestion[] }>('/budgets/suggest', { month })
      .then((r) => {
        const list = r.data?.suggestions ?? [];
        setItems(list);
        setChosen(new Set(list.map((s) => s.categoryName)));
      })
      .catch(() => setItems([]));
  }, [open, month]);

  const apply = async () => {
    setSaving(true);
    try {
      const r = await apiClient.post<{ created: number }>('/budgets/suggest', { month, apply: [...chosen] });
      success(r.data?.created === 1 ? '1 orçamento criado' : `${r.data?.created ?? 0} orçamentos criados`);
      queryClient.invalidateQueries({ queryKey: ['budgets'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      setOpen(false);
    } catch (e) {
      error(e instanceof Error ? e.message : 'Não foi possível criar');
    } finally {
      setSaving(false);
    }
  };

  const total = (items ?? []).filter((s) => chosen.has(s.categoryName)).reduce((t, s) => t + s.suggested, 0);

  return (
    <>
      <Button variant="secondary" icon={Sparkles} onClick={() => setOpen(true)} className="h-10">
        Sugerir pela média
      </Button>
      <Modal
        isOpen={open}
        onClose={() => setOpen(false)}
        title="Orçamentos sugeridos"
        description="Média dos seus gastos nos 3 meses anteriores, arredondada para cima. Ajuste depois o que quiser."
        icon={Sparkles}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancelar
            </Button>
            <Button onClick={apply} disabled={!chosen.size} isLoading={saving}>
              Criar {plural(chosen.size, 'orçamento', 'orçamentos')}
            </Button>
          </div>
        }
      >
        {items === null ? (
          <p className="text-sm text-content-secondary">Calculando…</p>
        ) : items.length === 0 ? (
          <p className="text-sm text-content-secondary">Nada a sugerir: as categorias com gasto já têm orçamento neste mês ou o histórico é curto.</p>
        ) : (
          <>
            <ul className="divide-y divide-line-subtle">
              {items.map((s) => (
                <li key={s.categoryName}>
                  <label className="flex cursor-pointer items-center gap-3 py-2.5">
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-[#5B3DF5]"
                      checked={chosen.has(s.categoryName)}
                      onChange={(e) =>
                        setChosen((c) => {
                          const n = new Set(c);
                          if (e.target.checked) n.add(s.categoryName);
                          else n.delete(s.categoryName);
                          return n;
                        })
                      }
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-medium text-content">{s.name}</span>
                      <span className="text-[12px] text-content-tertiary">
                        média {s.average.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}/mês
                      </span>
                    </span>
                    <MoneyText value={s.suggested} size="sm" />
                  </label>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-right text-[13px] text-content-secondary">
              Total: <MoneyText value={total} size="sm" />
            </p>
          </>
        )}
      </Modal>
    </>
  );
}
