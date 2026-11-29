/** Investment positions imported from the banks (M12). */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../shared/db/prisma.js';
import { NotFoundError } from '../../shared/errors/index.js';
import { toYmd } from '../../ledger/dates.js';
import { num } from '../../ledger/money.js';

export async function investmentRoutes(app: FastifyInstance) {
  app.get('/', async () => {
    const rows = await prisma.investment.findMany({
      where: { connection: { isActive: true } },
      include: { connection: { select: { institutionName: true } } },
      orderBy: [{ isActive: 'desc' }, { balance: 'desc' }],
    });
    const data = rows.map((r) => ({
      id: r.id,
      name: r.name,
      type: r.type,
      subtype: r.subtype,
      issuer: r.issuer,
      institution: r.connection.institutionName,
      balance: num(r.balance),
      amountOriginal: r.amountOriginal !== null ? num(r.amountOriginal) : null,
      amountProfit: r.amountProfit !== null ? num(r.amountProfit) : null,
      rate: r.rate !== null ? Number(r.rate) : null,
      rateType: r.rateType,
      dueDate: r.dueDate ? toYmd(r.dueDate) : null,
      positionDate: r.positionDate ? toYmd(r.positionDate) : null,
      isActive: r.isActive,
      includeInNetWorth: r.includeInNetWorth,
    }));
    const active = data.filter((d) => d.isActive && d.includeInNetWorth);
    const byType: Record<string, number> = {};
    for (const d of active) byType[d.type] = Math.round(((byType[d.type] ?? 0) + d.balance) * 100) / 100;
    // Money the banks invest automatically from the checking account (already in the account balance).
    const accounts = await prisma.account.findMany({ where: { isActive: true, source: 'PLUGGY', type: { not: 'CREDIT' } }, select: { name: true, providerDetails: true } });
    const automatic = accounts
      .map((a) => ({ name: a.name, amount: Number((a.providerDetails as { bankData?: { automaticallyInvestedBalance?: number | null } } | null)?.bankData?.automaticallyInvestedBalance ?? 0) }))
      .filter((a) => a.amount > 0);
    return {
      success: true,
      data: { positions: data, total: Math.round(active.reduce((s, d) => s + d.balance, 0) * 100) / 100, byType, automaticallyInvested: automatic },
    };
  });

  app.patch('/:investmentId', async (request) => {
    const { investmentId } = z.object({ investmentId: z.string().uuid() }).parse(request.params);
    const { includeInNetWorth } = z.object({ includeInNetWorth: z.boolean() }).parse(request.body);
    const current = await prisma.investment.findUnique({ where: { id: investmentId } });
    if (!current) throw new NotFoundError('Investment');
    await prisma.investment.update({ where: { id: investmentId }, data: { includeInNetWorth } });
    return { success: true, data: { id: investmentId, includeInNetWorth } };
  });
}
