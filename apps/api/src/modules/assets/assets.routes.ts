/** Assets and debts outside the banks (e.g. the car). */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ManualAsset, ManualAssetValuation } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { NotFoundError } from '../../shared/errors/index.js';
import { calendarDate } from '../../shared/http.js';
import { audit } from '../../ledger/audit.js';
import { addMonths, today, toCalendarDate, toYmd } from '../../ledger/dates.js';
import { currentValue } from '../../ledger/financing.js';
import { dec, num } from '../../ledger/money.js';
import { runInTransaction } from '../../ledger/transactions.js';

const kind = z.enum(['VEHICLE', 'REAL_ESTATE', 'INVESTMENT', 'OTHER', 'DEBT']);
const value = z.coerce.number().refine((v) => Number.isFinite(v) && v >= 0, 'Value must be zero or more');

const money = z.coerce.number().refine((v) => Number.isFinite(v) && v >= 0, 'Must be zero or more');
const financingBody = z
  .object({
    installmentAmount: money.refine((v) => v > 0, 'Installment must be positive'),
    totalInstallments: z.coerce.number().int().min(1).max(600),
    paidInstallments: z.coerce.number().int().min(0),
    /** Due date of the next installment to pay (paidInstallments + 1). */
    nextDueDate: calendarDate,
    paymentPattern: z.string().trim().max(120).nullish(),
    lateFee: money.nullish(),
    dailyInterest: money.nullish(),
  })
  .refine((f) => f.paidInstallments <= f.totalInstallments, 'Paid installments exceed the total');

const createBody = z
  .object({
    name: z.string().trim().min(1).max(100),
    kind: kind.default('OTHER'),
    value: value.optional(),
    valuedAt: calendarDate.optional(),
    notes: z.string().max(1000).nullish(),
    includeInNetWorth: z.boolean().default(true),
    financing: financingBody.nullish(),
    securedByAssetId: z.string().uuid().nullish(),
  })
  .refine((b) => b.value !== undefined || b.financing, 'Value is required');
const updateBody = z
  .object({
    name: z.string().trim().min(1).max(100),
    kind,
    notes: z.string().max(1000).nullish(),
    includeInNetWorth: z.boolean(),
    financing: financingBody.nullable(),
    securedByAssetId: z.string().uuid().nullable(),
  })
  .partial();

/** Stored financing fields. The owner's count is taken as of today: payments from today on are read from the bank. */
function financingData(f: z.infer<typeof financingBody> | null | undefined) {
  if (f === undefined) return {};
  if (f === null) {
    return { installmentAmount: null, totalInstallments: null, paidInstallments: null, paidCountedAt: null, firstDueDate: null, paymentPattern: null, lateFee: null, dailyInterest: null };
  }
  return {
    installmentAmount: dec(f.installmentAmount),
    totalInstallments: f.totalInstallments,
    paidInstallments: f.paidInstallments,
    paidCountedAt: today(),
    firstDueDate: addMonths(toCalendarDate(f.nextDueDate), -f.paidInstallments),
    paymentPattern: f.paymentPattern || null,
    lateFee: f.lateFee != null ? dec(f.lateFee) : null,
    dailyInterest: f.dailyInterest != null ? dec(f.dailyInterest) : null,
  };
}
const valuationBody = z.object({ value, valuedAt: calendarDate.optional() });

async function toApi(a: ManualAsset & { valuations?: ManualAssetValuation[] }) {
  const { value: current, financing } = await currentValue(prisma, a);
  return {
    id: a.id,
    name: a.name,
    kind: a.kind,
    value: current,
    valuedAt: financing ? toYmd(today()) : toYmd(a.valuedAt),
    notes: a.notes,
    includeInNetWorth: a.includeInNetWorth,
    securedByAssetId: a.securedByAssetId,
    financing: financing
      ? { ...financing, paymentPattern: a.paymentPattern, nextDueDate: financing.next?.dueDate ?? null, countedPaid: a.paidInstallments ?? 0 }
      : null,
    valuations: (a.valuations ?? []).map((v) => ({ id: v.id, value: num(v.value), valuedAt: toYmd(v.valuedAt) })),
  };
}

const withValuations = { valuations: { orderBy: { valuedAt: 'desc' as const } } };

/** Current value = the most recent valuation. */
async function refreshCurrent(db: Parameters<Parameters<typeof runInTransaction>[0]>[0], assetId: string) {
  const latest = await db.manualAssetValuation.findFirst({ where: { assetId }, orderBy: { valuedAt: 'desc' } });
  if (latest) await db.manualAsset.update({ where: { id: assetId }, data: { value: latest.value, valuedAt: latest.valuedAt } });
}

export async function assetRoutes(app: FastifyInstance) {
  app.get('/', async () => {
    const assets = await prisma.manualAsset.findMany({ include: withValuations, orderBy: { name: 'asc' } });
    return { success: true, data: await Promise.all(assets.map(toApi)) };
  });

  app.post('/', async (request, reply) => {
    const input = createBody.parse(request.body);
    const valuedAt = input.valuedAt ? toCalendarDate(input.valuedAt) : today();
    const fin = input.financing;
    const initial = input.value ?? (fin ? fin.installmentAmount * (fin.totalInstallments - fin.paidInstallments) : 0);
    const asset = await runInTransaction(async (db) => {
      const created = await db.manualAsset.create({
        data: {
          name: input.name,
          kind: input.kind,
          value: dec(initial),
          valuedAt,
          notes: input.notes ?? null,
          includeInNetWorth: input.includeInNetWorth,
          securedByAssetId: input.securedByAssetId ?? null,
          ...financingData(fin),
        },
      });
      await db.manualAssetValuation.create({ data: { assetId: created.id, value: dec(initial), valuedAt } });
      await audit(db, { entity: 'asset', entityId: created.id, action: 'create', diff: created });
      return db.manualAsset.findUniqueOrThrow({ where: { id: created.id }, include: withValuations });
    });
    return reply.status(201).send({ success: true, data: await toApi(asset) });
  });

  app.patch('/:assetId', async (request) => {
    const { assetId } = z.object({ assetId: z.string().uuid() }).parse(request.params);
    const input = updateBody.parse(request.body);
    const asset = await runInTransaction(async (db) => {
      const current = await db.manualAsset.findUnique({ where: { id: assetId } });
      if (!current) throw new NotFoundError('Asset');
      const { financing, ...rest } = input;
      const updated = await db.manualAsset.update({ where: { id: assetId }, data: { ...rest, ...financingData(financing) }, include: withValuations });
      await audit(db, { entity: 'asset', entityId: assetId, action: 'update', diff: { before: current, after: input } });
      return updated;
    });
    return { success: true, data: await toApi(asset) };
  });

  /** New valuation (e.g. the car's FIPE price this month). Same day replaces the value. */
  app.post('/:assetId/valuations', async (request, reply) => {
    const { assetId } = z.object({ assetId: z.string().uuid() }).parse(request.params);
    const input = valuationBody.parse(request.body);
    const valuedAt = input.valuedAt ? toCalendarDate(input.valuedAt) : today();
    const asset = await runInTransaction(async (db) => {
      if (!(await db.manualAsset.findUnique({ where: { id: assetId } }))) throw new NotFoundError('Asset');
      await db.manualAssetValuation.upsert({
        where: { assetId_valuedAt: { assetId, valuedAt } },
        create: { assetId, valuedAt, value: dec(input.value) },
        update: { value: dec(input.value) },
      });
      await refreshCurrent(db, assetId);
      await audit(db, { entity: 'asset', entityId: assetId, action: 'update', diff: { valuation: { value: input.value, valuedAt: toYmd(valuedAt) } } });
      return db.manualAsset.findUniqueOrThrow({ where: { id: assetId }, include: withValuations });
    });
    return reply.status(201).send({ success: true, data: await toApi(asset) });
  });

  app.delete('/:assetId/valuations/:valuationId', async (request) => {
    const { assetId, valuationId } = z.object({ assetId: z.string().uuid(), valuationId: z.string().uuid() }).parse(request.params);
    const asset = await runInTransaction(async (db) => {
      const count = await db.manualAssetValuation.count({ where: { assetId } });
      const v = await db.manualAssetValuation.findFirst({ where: { id: valuationId, assetId } });
      if (!v) throw new NotFoundError('Valuation');
      if (count > 1) {
        await db.manualAssetValuation.delete({ where: { id: valuationId } });
        await refreshCurrent(db, assetId);
        await audit(db, { entity: 'asset', entityId: assetId, action: 'update', diff: { valuationDeleted: { value: num(v.value), valuedAt: toYmd(v.valuedAt) } } });
      }
      return db.manualAsset.findUniqueOrThrow({ where: { id: assetId }, include: withValuations });
    });
    return { success: true, data: await toApi(asset) };
  });

  app.delete('/:assetId', async (request) => {
    const { assetId } = z.object({ assetId: z.string().uuid() }).parse(request.params);
    await runInTransaction(async (db) => {
      const current = await db.manualAsset.findUnique({ where: { id: assetId }, include: withValuations });
      if (!current) throw new NotFoundError('Asset');
      await db.manualAsset.delete({ where: { id: assetId } });
      await audit(db, { entity: 'asset', entityId: assetId, action: 'delete', diff: current });
    });
    return { success: true, data: { id: assetId } };
  });
}
