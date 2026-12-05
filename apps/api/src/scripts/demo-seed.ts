#!/usr/bin/env tsx
/**
 * Fills an EMPTY database with fictional data, to show Recta to other people without real
 * finances: two bank accounts, savings, two cards with bills and installments, about four months
 * of income and spending, budgets, goals and a financed car. Every name and amount is invented.
 *
 *   DATABASE_URL=postgresql://recta:recta@localhost:5432/recta_demo npx prisma migrate deploy
 *   DATABASE_URL=postgresql://recta:recta@localhost:5432/recta_demo npm run demo:seed -w apps/api
 *
 * Refuses to run unless the database name contains "demo" and has no accounts yet. Everything
 * goes through the API (in process), so balances and bills come out as the app computes them.
 * Access password: DEMO_PASSWORD, or the default below (demo only, never a real one).
 */
import 'dotenv/config';
import { buildApp } from '../app.js';
import { SESSION_COOKIE, setPassword } from '../modules/auth/auth.service.js';
import { prisma } from '../shared/db/prisma.js';

const DEFAULT_DEMO_PASSWORD = 'demonstracao';
const HEADERS = { 'x-requested-with': 'recta', host: 'localhost' };

// --- deterministic "random", so every run gives the same demo -----------------------------
let seed = 20261203;
const rand = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const between = (min: number, max: number) => Math.round((min + rand() * (max - min)) * 100) / 100;
const pick = <T>(list: T[]): T => list[Math.floor(rand() * list.length)];

// --- dates (calendar days, YYYY-MM-DD) ----------------------------------------------------
const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayDate = new Date();
todayDate.setHours(12, 0, 0, 0);
const TODAY = ymd(todayDate);
const dayOf = (year: number, month0: number, day: number) => {
  const last = new Date(year, month0 + 1, 0).getDate();
  return ymd(new Date(year, month0, Math.min(day, last), 12));
};
const monthKey = (year: number, month0: number) => `${year}-${pad(month0 + 1)}`;
/** The four months up to the current one, oldest first. */
const MONTHS = [3, 2, 1, 0].map((back) => {
  const d = new Date(todayDate.getFullYear(), todayDate.getMonth() - back, 1, 12);
  return { year: d.getFullYear(), month0: d.getMonth() };
});

async function main() {
  const url = process.env.DATABASE_URL ?? '';
  const dbName = url.split('/').pop()?.split('?')[0] ?? '';
  if (!/demo/i.test(dbName)) {
    throw new Error(`Recusado: o banco "${dbName}" não parece de demonstração (o nome precisa conter "demo").`);
  }
  if ((await prisma.account.count()) > 0) {
    throw new Error(`Recusado: o banco "${dbName}" já tem contas. Use um banco vazio (recém-migrado).`);
  }

  const password = process.env.DEMO_PASSWORD || DEFAULT_DEMO_PASSWORD;
  await setPassword(password);
  await prisma.preferences.upsert({ where: { id: 1 }, update: { displayName: 'Visitante' }, create: { id: 1, displayName: 'Visitante' } });

  const app = await buildApp();
  await app.ready();
  const loginRes = await app.inject({ method: 'POST', url: '/api/auth/login', headers: HEADERS, payload: { password } });
  const cookie = loginRes.cookies.find((c) => c.name === SESSION_COOKIE);
  if (!cookie) throw new Error(`Login falhou (${loginRes.statusCode})`);
  const headers = { ...HEADERS, cookie: `${SESSION_COOKIE}=${cookie.value}` };

  const call = async (method: 'POST' | 'PATCH', url: string, payload: unknown) => {
    const res = await app.inject({ method, url: `/api${url}`, headers, payload: payload as object });
    if (res.statusCode >= 300) throw new Error(`${method} ${url} → ${res.statusCode}: ${res.body}`);
    return res.json().data;
  };

  // --- accounts ---------------------------------------------------------------------------
  const startMonth = MONTHS[0];
  const azul = await call('POST', '/accounts', { name: 'Banco Azul · Conta corrente', type: 'CHECKING', balance: 2350, color: '#2563EB' });
  const laranja = await call('POST', '/accounts', { name: 'Banco Laranja · Conta corrente', type: 'CHECKING', balance: 3200, color: '#F97316' });
  const poupanca = await call('POST', '/accounts', { name: 'Banco Azul · Poupança', type: 'SAVINGS', balance: 9800, color: '#0EA5E9' });
  const roxo = await call('POST', '/accounts', {
    name: 'Cartão Roxo',
    type: 'CREDIT',
    creditLimit: 9000,
    closingDay: 3,
    dueDay: 10,
    color: '#7C3AED',
    linkedAccountId: laranja.id,
  });
  const gold = await call('POST', '/accounts', {
    name: 'Banco Azul · Gold',
    type: 'CREDIT',
    creditLimit: 6000,
    closingDay: 25,
    dueDay: 5,
    color: '#1E3A8A',
    linkedAccountId: azul.id,
  });

  // --- movements ----------------------------------------------------------------------------
  type Entry = { type: 'INCOME' | 'EXPENSE'; accountId: string; amount: number; date: string; description: string; categoryName: string };
  const entries: Entry[] = [];
  const add = (e: Entry) => {
    if (e.date <= TODAY) entries.push(e);
  };
  const out = (accountId: string, date: string, amount: number, description: string, categoryName: string) =>
    add({ type: 'EXPENSE', accountId, amount, date, description, categoryName });
  const inc = (accountId: string, date: string, amount: number, description: string, categoryName: string) =>
    add({ type: 'INCOME', accountId, amount, date, description, categoryName });

  const transfers: { from: string; to: string; amount: number; date: string; description: string }[] = [];

  for (const { year, month0 } of MONTHS) {
    const d = (day: number) => dayOf(year, month0, day);
    inc(azul.id, d(5), 8200, 'Salário · Empresa Exemplo Ltda', 'SALARY');
    inc(laranja.id, d(18), between(1400, 2200), 'Projeto freelance · Cliente Fictício', 'FREELANCE');
    inc(poupanca.id, d(28), between(48, 62), 'Rendimento da poupança', 'INVESTMENTS');

    out(azul.id, d(6), 2100, 'Aluguel do apartamento', 'HOUSING');
    out(azul.id, d(8), 480, 'Condomínio Residencial Jardim', 'HOUSING');
    out(azul.id, d(12), between(150, 230), 'Conta de luz · Energia Exemplo', 'UTILITIES');
    out(azul.id, d(14), between(70, 110), 'Conta de água · Saneamento Exemplo', 'UTILITIES');
    out(laranja.id, d(15), 119.9, 'Internet fibra · NetVelox', 'UTILITIES');
    out(laranja.id, d(20), 89.9, 'Academia Corpo em Forma', 'HEALTHCARE');
    transfers.push({ from: azul.id, to: poupanca.id, amount: 600, date: d(7), description: 'Guardar para a reserva' });

    // Card spending: the everyday stuff on Cartão Roxo, bigger or travel things on Gold.
    for (const day of [2, 9, 16, 23, 29]) out(roxo.id, d(day), between(180, 420), pick(['Supermercado Bom Preço', 'Mercado da Vila', 'Atacadão Central']), 'GROCERIES');
    for (const day of [4, 11, 19, 26]) out(roxo.id, d(day), between(38, 95), pick(['Delivery Sabor', 'Pizzaria Forno a Lenha', 'Sushi da Esquina']), 'FOOD_DELIVERY');
    for (const day of [6, 21]) out(gold.id, d(day), between(90, 260), pick(['Restaurante Panela de Barro', 'Bistrô do Centro', 'Churrascaria Gaúcha']), 'RESTAURANT');
    for (const day of [3, 17]) out(gold.id, d(day), between(180, 260), 'Posto Estrela', 'FUEL');
    for (const day of [1, 8, 13, 22, 27]) out(roxo.id, d(day), between(14, 38), 'Corrida App', 'TRANSPORTATION');
    out(roxo.id, d(10), 39.9, 'Streamflix', 'SUBSCRIPTIONS');
    out(roxo.id, d(10), 21.9, 'Música+', 'SUBSCRIPTIONS');
    out(gold.id, d(14), 9.9, 'Nuvem Fotos 100 GB', 'DIGITAL_SERVICES');
    out(roxo.id, d(18), between(35, 120), 'Farmácia Saúde Já', 'PHARMACY');
    if (rand() > 0.4) out(gold.id, d(24), between(120, 380), pick(['Loja Moda Urbana', 'Calçados Passo Certo']), 'CLOTHING');
    if (rand() > 0.5) out(roxo.id, d(12), between(60, 180), 'Cinema Estação', 'ENTERTAINMENT');
    if (rand() > 0.5) out(gold.id, d(20), between(80, 140), 'Pet Shop Amigo Fiel', 'PETS');
  }

  // A 10x purchase from the first month (some installments are still ahead).
  const notebookDay = dayOf(startMonth.year, startMonth.month0, 11);
  const installments = Array.from({ length: 10 }, (_, i) => {
    const d = new Date(startMonth.year, startMonth.month0 + i, 11, 12);
    return {
      type: 'EXPENSE' as const,
      accountId: gold.id,
      amount: 389.9,
      date: i === 0 ? notebookDay : ymd(d),
      description: 'Notebook · Loja Tech',
      categoryName: 'ONLINE_SHOPPING',
      installmentId: 'demo-notebook',
      installmentNumber: i + 1,
      totalInstallments: 10,
    };
  });
  await call('POST', '/transactions/batch', { transactions: installments });

  entries.sort((a, b) => a.date.localeCompare(b.date));
  for (let i = 0; i < entries.length; i += 100) await call('POST', '/transactions/batch', { transactions: entries.slice(i, i + 100) });
  for (const t of transfers) {
    if (t.date > TODAY) continue;
    await call('POST', '/transactions', { type: 'TRANSFER', fromAccountId: t.from, toAccountId: t.to, amount: t.amount, date: t.date, description: t.description });
  }

  // Bills already due are paid from the linked account, the day before.
  const cards = [
    { card: roxo, from: laranja.id, closingDay: 3, dueDay: 10 },
    { card: gold, from: azul.id, closingDay: 25, dueDay: 5 },
  ];
  for (const { card, from, closingDay, dueDay } of cards) {
    for (const { year, month0 } of MONTHS) {
      const dueMonth0 = dueDay > closingDay ? month0 : month0 + 1;
      const due = dayOf(year, dueMonth0, dueDay);
      const payDay = ymd(new Date(new Date(`${due}T12:00:00`).getTime() - 86_400_000));
      if (payDay > TODAY) continue;
      try {
        await call('POST', `/transactions/credit-cards/${card.id}/pay-invoice`, {
          sourceAccountId: from,
          month: monthKey(year, month0),
          date: payDay,
          description: `Pagamento da fatura ${card.name}`,
        });
      } catch (e) {
        // An empty first bill has nothing to pay.
        if (!String(e).includes('greater than zero')) throw e;
      }
    }
  }

  // --- planning -------------------------------------------------------------------------------
  const thisMonth = dayOf(todayDate.getFullYear(), todayDate.getMonth(), 1);
  // Expected movements that feed "A receber" and the projection: from the next occurrence on.
  const nextOn = (day: number) => {
    const d = dayOf(todayDate.getFullYear(), todayDate.getMonth(), day);
    return d > TODAY ? d : dayOf(todayDate.getFullYear(), todayDate.getMonth() + 1, day);
  };
  for (const r of [
    { accountId: azul.id, categoryName: 'SALARY', amount: 8200, description: 'Salário · Empresa Exemplo Ltda', day: 5 },
    { accountId: azul.id, categoryName: 'HOUSING', amount: 2100, description: 'Aluguel do apartamento', day: 6 },
    { accountId: azul.id, categoryName: 'HOUSING', amount: 480, description: 'Condomínio Residencial Jardim', day: 8 },
    { accountId: laranja.id, categoryName: 'UTILITIES', amount: 119.9, description: 'Internet fibra · NetVelox', day: 15 },
  ]) {
    const next = nextOn(r.day);
    await call('POST', '/recurring-transactions', { ...r, day: undefined, frequency: 'MONTHLY', startDate: next, nextRunAt: next });
  }
  for (const [categoryName, monthlyLimit] of [
    ['GROCERIES', 1500],
    ['FOOD_DELIVERY', 300],
    ['RESTAURANT', 400],
    ['FUEL', 450],
    ['TRANSPORTATION', 150],
  ] as const) {
    await call('POST', '/budgets', { categoryName, monthlyLimit, month: thisMonth, type: 'EXPENSE' });
  }
  await call('POST', '/savings-goals', { name: 'Viagem de férias', targetAmount: 12000, currentAmount: 4300, targetDate: dayOf(todayDate.getFullYear() + 1, 6, 1) });
  await call('POST', '/savings-goals', { name: 'Reserva de emergência', targetAmount: 30000, currentAmount: 11200, accountId: poupanca.id });

  // A car and its financing.
  const car = await call('POST', '/assets', { name: 'Carro (hatch 2022)', kind: 'VEHICLE', value: 68000 });
  await call('POST', '/assets', {
    name: 'Financiamento do carro',
    kind: 'DEBT',
    securedByAssetId: car.id,
    financing: {
      installmentAmount: 1290,
      totalInstallments: 48,
      paidInstallments: 19,
      nextDueDate: dayOf(todayDate.getFullYear(), todayDate.getMonth() + (todayDate.getDate() > 15 ? 1 : 0), 15),
      paymentPattern: 'FINANCIAMENTO VEICULO',
    },
  });

  await app.close();
  console.log(`Demonstração criada em "${dbName}": ${entries.length + installments.length} lançamentos, ${transfers.length} transferências.`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
