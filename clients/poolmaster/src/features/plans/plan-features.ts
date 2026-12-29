import type { LeaguePlan, PlanFeature } from '@poolmaster/contract';
import type { LeagueDto, LeaguePlanListResponse } from '@/lib/api';

/**
 * Whether the league's plan has `feature` (#948), read from the entitlements the league carries.
 * Views ask about their feature, never about a plan; the server refuses a locked one anyway. A
 * league still loading has none, so nothing locked is asked for before it arrives.
 */
export function hasPlanFeature(league: Pick<LeagueDto, 'planEntitlements'> | undefined, feature: PlanFeature): boolean {
  return league?.planEntitlements.features.includes(feature) ?? false;
}

/**
 * Whether the league's plan has `feature` at all, on or switched off by its commissioners (#2667):
 * what a settings page asks before it greys a setting. Not what shows now: ask `hasPlanFeature`.
 */
export function isFeatureInPlan(league: Pick<LeagueDto, 'planEntitlements'>, feature: PlanFeature): boolean {
  return hasPlanFeature(league, feature) || league.planEntitlements.switchedOff.includes(feature);
}

/**
 * The lowest plan that includes any of `features`, for a locked section's "Included with …" line.
 * `plans` comes lowest first, as the plan list answers; null when no plan includes them.
 */
export function lowestPlanIncluding(
  plans: readonly Pick<LeaguePlanListResponse['plans'][number], 'features' | 'plan'>[],
  features: readonly PlanFeature[],
): LeaguePlan | null {
  return plans.find((plan) => features.some((feature) => plan.features.includes(feature)))?.plan ?? null;
}
