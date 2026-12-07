import type { z } from 'zod';

/**
 * The longest text a shared request schema's string field takes, so a form refuses what the API would
 * (#2629). A field the schema leaves unbounded has no limit.
 */
export function requestMaxLength(field: z.ZodString): number {
  return field.maxLength ?? Number.POSITIVE_INFINITY;
}

/**
 * Every whole number a shared request schema's number field takes, lowest first (#2629). A field the
 * schema leaves open at either end has no list to offer, so a picker never invents a bound. An integer
 * field with no bound of its own still carries the safe-integer limit, which counts as open.
 */
export function requestWholeNumbers(field: z.ZodNumber): number[] {
  const { minValue, maxValue } = field;
  if (minValue === null || maxValue === null) return [];
  if (minValue <= Number.MIN_SAFE_INTEGER || maxValue >= Number.MAX_SAFE_INTEGER) return [];
  return Array.from({ length: maxValue - minValue + 1 }, (_, index) => minValue + index);
}
