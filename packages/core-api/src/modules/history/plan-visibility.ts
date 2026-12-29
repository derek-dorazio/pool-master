/**
 * What a squad's history shows on the league's plan (#948): pure functions over its features. A lower plan hides rows; it never deletes them, so the same read on
 * a higher plan shows them again (the #581 plan, *Moving to a lower plan*).
 */

import { PlanFeature } from '@poolmaster/shared/domain';
import type { SquadYearView } from './history-views';

/** A squad's year without the rows the plan hides: its championship row without CHAMPIONSHIP, its cup rows without CUP_STANDINGS. */
export function squadYearInPlan(view: SquadYearView, features: ReadonlySet<PlanFeature>): SquadYearView {
  return {
    ...view,
    championship: features.has(PlanFeature.CHAMPIONSHIP) ? view.championship : null,
    cups: features.has(PlanFeature.CUP_STANDINGS) ? view.cups : [],
  };
}

/** The feature that keeps a section off, or null when the league has it: what a Team history answer says of each section (#4122). */
export function lockedBy(features: ReadonlySet<PlanFeature>, feature: PlanFeature): PlanFeature | null {
  return features.has(feature) ? null : feature;
}

/**
 * What keeps a squad's year lines off: past years, or with neither a championship nor cups to
 * place in, the championship.
 */
export function yearLinesLockedBy(features: ReadonlySet<PlanFeature>): PlanFeature | null {
  return lockedBy(features, PlanFeature.PAST_YEARS)
    ?? (features.has(PlanFeature.CUP_STANDINGS) ? null : lockedBy(features, PlanFeature.CHAMPIONSHIP));
}
