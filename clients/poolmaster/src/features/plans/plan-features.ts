import type { LeaguePlan, PlanFeature } from '@poolmaster/contract';
import type { LeagueDto } from '@/lib/api';

/**
 * Whether the league's plan has `feature` (#948), read from the entitlements the league carries.
 * Views ask about their feature, never about a plan; the server refuses a locked one anyway. A
 * league still loading has none, so nothing locked is asked for before it arrives.
 */
export function hasPlanFeature(league: Pick<LeagueDto, 'planEntitlements'> | undefined, feature: PlanFeature): boolean {
  return league?.planEntitlements.features.includes(feature) ?? false;
}

/**
 * The plan that unlocks `feature` for a league whose plan leaves it out (#4510), as the API names it;
 * null when the league's plan has it, on or switched off by its commissioners (#2667). What a
 * settings page asks before it greys a setting. Not what shows now: ask `hasPlanFeature`.
 */
export function planUnlocking(league: Pick<LeagueDto, 'planEntitlements'>, feature: PlanFeature): LeaguePlan | null {
  return league.planEntitlements.lockedFeatures.find((locked) => locked.feature === feature)?.unlockedBy ?? null;
}
