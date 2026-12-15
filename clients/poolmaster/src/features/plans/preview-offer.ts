import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import type { LeaguePlanListResponse } from '@/lib/api';
import { formatNumber } from '@/features/shared/ui';

/**
 * The plan every new league is gifted, as the plan list names it (#1614): "Premium free for 6
 * months", or null while no preview is offered, so the offer disappears with it.
 */
export function previewOffer(list: Pick<LeaguePlanListResponse, 'previewPlan' | 'previewPeriodMonths'>, locale: string): string | null {
  return list.previewPlan === null
    ? null
    : displayString('page.plans.previewOfferFreeFor', { plan: enumLabel('LeaguePlan', list.previewPlan), count: list.previewPeriodMonths, n: formatNumber(list.previewPeriodMonths, locale) });
}
