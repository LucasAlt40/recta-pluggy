import { Prisma } from '../generated/prisma/client.js';

export type Money = Prisma.Decimal;
export const Decimal = Prisma.Decimal;

export const ZERO = new Prisma.Decimal(0);

export const dec = (value: string | number | Prisma.Decimal | null | undefined) => new Prisma.Decimal(value ?? 0);

/** Converts for JSON responses. Rounding to cents happens in Decimal, not in floats. */
export const num = (value: Prisma.Decimal | null | undefined): number => (value ? value.toDecimalPlaces(2).toNumber() : 0);

export const sum = (values: Iterable<Prisma.Decimal>): Prisma.Decimal => {
  let total = ZERO;
  for (const v of values) total = total.add(v);
  return total;
};

/** Splits `total` into `n` parts in cents; leftover cents go to the first part. */
export function splitInstallments(total: Prisma.Decimal, n: number): Prisma.Decimal[] {
  const cents = total.mul(100).toDecimalPlaces(0).toNumber();
  const base = Math.floor(cents / n);
  const remainder = cents - base * n;
  return Array.from({ length: n }, (_, i) => new Prisma.Decimal(i === 0 ? base + remainder : base).div(100));
}
