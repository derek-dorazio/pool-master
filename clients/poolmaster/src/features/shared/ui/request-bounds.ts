import type { z } from 'zod';

/**
 * A form's bounds are its request schema's (rules/react-ui-rules.md §5 *Form State Discipline*):
 * these read them, so a form refuses exactly what the API would (#2629, #3130). The
 * `poolmaster/no-literal-form-bounds` lint refuses a bound typed as a number instead.
 */

/**
 * The longest text a shared request schema's string field takes. A field the schema leaves
 * unbounded has no limit.
 */
export function requestMaxLength(field: z.ZodString): number {
  return field.maxLength ?? Number.POSITIVE_INFINITY;
}

/** The shortest text a shared request schema's string field takes; 0 when the schema sets none. */
export function requestMinLength(field: z.ZodString): number {
  return field.minLength ?? 0;
}

/**
 * The lowest and highest value a shared request schema's number field takes. An end the schema
 * leaves open is infinite, so a form never invents a bound.
 */
export function requestNumberRange(field: z.ZodNumber): { min: number; max: number } {
  const { minValue, maxValue } = field;
  // An integer field with no bound of its own carries the safe-integer limit, which counts as open.
  return {
    min: minValue === null || minValue <= Number.MIN_SAFE_INTEGER ? Number.NEGATIVE_INFINITY : minValue,
    max: maxValue === null || maxValue >= Number.MAX_SAFE_INTEGER ? Number.POSITIVE_INFINITY : maxValue,
  };
}

/** The most items a shared request schema's list field takes. A list the schema leaves unbounded has no limit. */
export function requestMaxItems(field: z.ZodArray): number {
  const maximums = (field._zod.def.checks ?? []).flatMap((check) => {
    const definition = check._zod.def;
    return definition.check === 'max_length' && 'maximum' in definition && typeof definition.maximum === 'number'
      ? [definition.maximum]
      : [];
  });
  return maximums.length > 0 ? Math.min(...maximums) : Number.POSITIVE_INFINITY;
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
