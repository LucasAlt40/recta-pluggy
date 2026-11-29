import { z } from 'zod';
import { toCalendarDate } from '../ledger/dates.js';

/** "YYYY-MM-DD" (or an ISO string / Date) → calendar date at UTC midnight. */
export const calendarDate = z
  .union([z.string().min(10), z.date()])
  .transform((value, ctx) => {
    try {
      return toCalendarDate(value);
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid date' });
      return z.NEVER;
    }
  });

export const monthParam = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Month must be YYYY-MM');

export const categoryNameInput = z.union([
  z.string().regex(/^[A-Z_]{2,50}$/),
  z.string().regex(/^CUSTOM:[0-9a-f-]{36}$/i, 'Invalid custom category id'),
]);

/** Empty strings from forms mean "not set". */
export const optionalUuid = z
  .union([z.string().uuid(), z.literal(''), z.null()])
  .optional()
  .transform((v) => (v ? v : undefined));

export const positiveMoney = z.coerce.number().refine((v) => Number.isFinite(v) && v > 0, 'Amount must be positive');
export const nonZeroMoney = z.coerce.number().refine((v) => Number.isFinite(v) && v !== 0, 'Amount cannot be zero');
