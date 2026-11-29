import { describe, expect, it } from 'vitest';
import { billWindowFor, billWindowForMonth } from '../../src/ledger/bills.js';
import { toYmd } from '../../src/ledger/dates.js';
import { splitInstallments, dec } from '../../src/ledger/money.js';
import { d } from '../helpers/db.js';

const w = (card: { closingDay: number | null; dueDay: number | null }, date: string) => {
  const x = billWindowFor(card, d(date));
  return { start: toYmd(x.periodStart), closing: toYmd(x.closingDate), due: toYmd(x.dueDate), month: x.month };
};

describe('janela da fatura', () => {
  const card = { closingDay: 10, dueDay: 17 };

  it('compra antes do fechamento fica na fatura que fecha no dia 10 do mesmo mês', () => {
    expect(w(card, '2026-04-09')).toEqual({ start: '2026-03-10', closing: '2026-04-10', due: '2026-04-17', month: '2026-04' });
  });

  it('compra NO dia do fechamento vai só para a fatura seguinte', () => {
    expect(w(card, '2026-04-10')).toEqual({ start: '2026-04-10', closing: '2026-05-10', due: '2026-05-17', month: '2026-05' });
  });

  it('vencimento antes do fechamento cai no mês seguinte', () => {
    expect(w({ closingDay: 25, dueDay: 5 }, '2026-04-20')).toEqual({ start: '2026-03-25', closing: '2026-04-25', due: '2026-05-05', month: '2026-04' });
  });

  it('fechamento no dia 31 usa o último dia de meses curtos', () => {
    expect(w({ closingDay: 31, dueDay: 10 }, '2026-02-15')).toMatchObject({ start: '2026-01-31', closing: '2026-02-28', due: '2026-03-10' });
    expect(w({ closingDay: 31, dueDay: 10 }, '2026-02-28')).toMatchObject({ start: '2026-02-28', closing: '2026-03-31' });
  });

  it('virada de ano', () => {
    expect(w(card, '2026-12-20')).toMatchObject({ start: '2026-12-10', closing: '2027-01-10', month: '2027-01' });
  });

  it('cartão sem dia de fechamento usa o mês calendário', () => {
    expect(w({ closingDay: null, dueDay: 5 }, '2026-04-30')).toEqual({ start: '2026-04-01', closing: '2026-05-01', due: '2026-05-05', month: '2026-04' });
  });

  it('a janela de um mês de referência é a mesma da compra dentro dele', () => {
    const byMonth = billWindowForMonth(card, '2026-04');
    expect(toYmd(byMonth.periodStart)).toBe('2026-03-10');
    expect(toYmd(byMonth.closingDate)).toBe('2026-04-10');
  });
});

describe('parcelas', () => {
  it('divide em centavos e o resto vai para a primeira', () => {
    expect(splitInstallments(dec(100), 3).map((p) => p.toNumber())).toEqual([33.34, 33.33, 33.33]);
    expect(splitInstallments(dec(10), 4).map((p) => p.toNumber())).toEqual([2.5, 2.5, 2.5, 2.5]);
  });
});
