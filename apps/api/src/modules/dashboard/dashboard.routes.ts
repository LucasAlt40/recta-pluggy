import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../shared/db/prisma.js';
import { monthParam } from '../../shared/http.js';
import { dashboardOverview } from '../../ledger/reports.js';
import { monthKey, today } from '../../ledger/dates.js';
import { historicalAverage, position } from '../../ledger/position.js';
import { projection } from '../../ledger/projection.js';

export async function dashboardRoutes(app: FastifyInstance) {
  app.get('/overview', async (request) => {
    const { month } = z.object({ month: monthParam }).parse(request.query);
    return { success: true, data: await dashboardOverview(prisma, month) };
  });

  /** Net worth, month (accrual and cash), next bills, installments ahead, connection freshness. */
  app.get('/position', async (request) => {
    const { month } = z.object({ month: monthParam.optional() }).parse(request.query);
    return { success: true, data: await position(prisma, month ?? monthKey(today())) };
  });

  /** Average of the 6 months before `month` (Reports compares the month with it). */
  app.get('/historical-average', async (request) => {
    const { month } = z.object({ month: monthParam }).parse(request.query);
    return { success: true, data: await historicalAverage(prisma, month) };
  });

  /** Bank balance day by day until the end of next month (bills, financing, series, forecasts). */
  app.get('/projection', async () => ({ success: true, data: await projection(prisma) }));
}
