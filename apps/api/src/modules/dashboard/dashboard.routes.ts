import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../shared/db/prisma.js';
import { monthParam } from '../../shared/http.js';
import { dashboardOverview, WHO_VALUES } from '../../ledger/reports.js';

/** Whose spending: the owner's (default on the home), the family's or everything. */
const who = z.enum(WHO_VALUES).default('all');
import { monthKey, today } from '../../ledger/dates.js';
import { historicalAverage, position } from '../../ledger/position.js';
import { projection } from '../../ledger/projection.js';

export async function dashboardRoutes(app: FastifyInstance) {
  app.get('/overview', async (request) => {
    const q = z.object({ month: monthParam, who }).parse(request.query);
    return { success: true, data: await dashboardOverview(prisma, q.month, q.who) };
  });

  /** Net worth, month (accrual and cash), next bills, installments ahead, connection freshness. */
  app.get('/position', async (request) => {
    const q = z.object({ month: monthParam.optional(), who }).parse(request.query);
    return { success: true, data: await position(prisma, q.month ?? monthKey(today()), q.who) };
  });

  /** Average of the 6 months before `month` (Reports compares the month with it). */
  app.get('/historical-average', async (request) => {
    const { month } = z.object({ month: monthParam }).parse(request.query);
    return { success: true, data: await historicalAverage(prisma, month) };
  });

  /** Bank balance day by day until the end of next month (bills, financing, series, forecasts). */
  app.get('/projection', async (request) => {
    const q = z.object({ who }).parse(request.query);
    return { success: true, data: await projection(prisma, today(), q.who) };
  });
}
