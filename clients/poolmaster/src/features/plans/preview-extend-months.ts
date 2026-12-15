import { zExtendPlanRenewalRequest } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { requestWholeNumbers } from '@/features/shared/ui/request-bounds';

/**
 * How far a root admin can move a Premium preview's end, in months from today (#986): every month
 * the API takes (#2629), read from its request schema rather than a list of the form's own.
 */
export const PREVIEW_EXTEND_MONTHS: readonly number[] = requestWholeNumbers(zExtendPlanRenewalRequest.shape.months);

/** One choice as a picker shows it: "1 month from today", "6 months from today". */
export function previewExtendMonthsLabel(months: number): string {
  return displayString('page.plans.previewExtendMonthsFromToday', { count: months });
}
