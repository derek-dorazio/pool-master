import { z } from 'zod';
import { requestNumberRange } from '@/features/shared/ui';

const CENTS_IN_A_DOLLAR = 100;

export const toDollars = (cents: number) => cents / CENTS_IN_A_DOLLAR;
export const toCents = (dollars: number) => Math.round(dollars * CENTS_IN_A_DOLLAR);

/**
 * A price typed in dollars, held to the bounds the API's schema gives its field in cents, in whole
 * cents.
 */
export function dollarsOf(cents: z.ZodNumber) {
  const { min, max } = requestNumberRange(cents);
  return z.number().min(toDollars(min)).max(toDollars(max)).multipleOf(toDollars(1));
}
