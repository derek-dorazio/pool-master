import { displayString } from '@poolmaster/shared/display-strings';
import { ExtendPlanRenewalRequestSchema } from '@poolmaster/shared/dto';

const MONTHS = ExtendPlanRenewalRequestSchema.shape.months;

/**
 * How far a root admin can move a Premium preview's end, in months from today (#986): every month
 * the API takes (#2629), read from its request schema rather than a list of the form's own.
 */
export const PREVIEW_EXTEND_MONTHS: readonly number[] = Array.from(
  { length: (MONTHS.maxValue ?? 0) - (MONTHS.minValue ?? 0) + 1 },
  (_, index) => (MONTHS.minValue ?? 0) + index,
);

/** One choice as a picker shows it: "1 month from today", "6 months from today". */
export function previewExtendMonthsLabel(months: number): string {
  return displayString('page.plans.previewExtendMonthsFromToday', { count: months });
}
