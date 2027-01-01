import { enumLabel } from '@poolmaster/contract/display-strings';
import type { PlanFeature } from '@poolmaster/contract';
import type { PlanFeatureGroupDto } from '@/lib/api';
import { formatPlanFeatureGroupHighlight } from '../plan-labels';

/** A group with this many features to list shows as one counted line instead. A layout rule: it hides which, never how many. */
const GROUP_COUNT_THRESHOLD = 3;

/**
 * Features as lines to read, group by group as the API groups them (#2110): each by name, or one
 * counted line ("7 emails", or "7 more emails" when `isAddition`) for a group with three or more of
 * them. The plan cards and the league Plan page's list of what a move hides both fold this way.
 */
export function planFeatureLines(features: readonly PlanFeature[], featureGroups: readonly PlanFeatureGroupDto[], isAddition: boolean): string[] {
  return featureGroups.flatMap(({ group, features: grouped }) => {
    const inGroup = grouped.filter((feature) => features.includes(feature));
    return inGroup.length >= GROUP_COUNT_THRESHOLD
      ? [formatPlanFeatureGroupHighlight(group, inGroup.length, isAddition)]
      : inGroup.map((feature) => enumLabel('PlanFeature', feature));
  });
}
