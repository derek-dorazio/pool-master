import { PlanCap, type LeaguePlan, type PlanFeature } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { describeExpansionPrices } from '@/features/billing/billing-format';
import type { LeaguePlanListResponse, PlanFeatureGroupDto } from '@/lib/api';
import type { ComparedPlan, PlanCard, PlanCardAction } from './components';
import { everyContestTypeLabel, formatPlanCapHighlight, formatPlanFeatureGroupHighlight } from './plan-labels';

/** A group with this many features to list on one card shows as one counted line instead. */
const GROUP_COUNT_THRESHOLD = 3;

export interface PlanHighlights {
  plan: LeaguePlan;
  /** The plan below, whose card this one adds to ("Everything in Pro, plus"), or null for the lowest. */
  adds: LeaguePlan | null;
  lines: string[];
}

/**
 * Features as lines to read, group by group as the API groups them (#2110): each by name, or one
 * counted line ("7 emails") for a group with three or more of them. Plan cards and the move
 * confirm (#972) both list this way.
 */
export function buildFeatureLines(features: readonly PlanFeature[], featureGroups: readonly PlanFeatureGroupDto[], isAddition: boolean): string[] {
  return featureGroups.flatMap(({ group, features: grouped }) => {
    const inGroup = grouped.filter((feature) => features.includes(feature));
    return inGroup.length >= GROUP_COUNT_THRESHOLD
      ? [formatPlanFeatureGroupHighlight(group, inGroup.length, isAddition)]
      : inGroup.map((feature) => enumLabel('PlanFeature', feature));
  });
}

/**
 * Each plan card's highlights (#971), lowest plan first, built from what the API says each plan
 * has and never from a plan's name, so a change on the root admin Plans page moves its line.
 * The lowest plan lists its caps, every contest type and its features; each plan above lists
 * the caps that differ from the plan below and the features it adds.
 */
function buildPlanHighlights(
  plans: readonly ComparedPlan[],
  featureGroups: readonly PlanFeatureGroupDto[],
  locale: string,
): PlanHighlights[] {
  return plans.map((plan, index) => {
    const below = index > 0 ? plans[index - 1] : undefined;
    const caps = Object.values(PlanCap)
      .filter((cap) => !below || below.caps[cap] !== plan.caps[cap])
      .map((cap) => formatPlanCapHighlight(cap, plan.caps[cap], locale));
    if (!below) {
      return {
        plan: plan.plan,
        adds: null,
        lines: [...caps, everyContestTypeLabel(), ...buildFeatureLines(plan.features, featureGroups, false)],
      };
    }
    const added = plan.features.filter((feature) => !below.features.includes(feature));
    return { plan: plan.plan, adds: below.plan, lines: [...caps, ...buildFeatureLines(added, featureGroups, true)] };
  });
}

/**
 * The plan cards as a page hands them to `PlanCards` (#971): each plan's highlights, its price and
 * the page's action. There are no plan prices yet: the lowest plan is $0 and every other plan is
 * free for now. Yearly prices come with payments (#931). A contest expansion's prices are on the
 * card when given (#973); a plan with none has no such line.
 */
export function buildPlanCards({ actionFor, expansion, featureGroups, locale, plans }: {
  actionFor: (plan: LeaguePlan) => PlanCardAction | null;
  expansion?: Pick<LeaguePlanListResponse, 'expansionPrices' | 'paymentsEnabled'>;
  featureGroups: readonly PlanFeatureGroupDto[];
  locale: string;
  plans: readonly ComparedPlan[];
}): PlanCard[] {
  return buildPlanHighlights(plans, featureGroups, locale).map((highlights): PlanCard => {
    const prices = expansion?.expansionPrices[highlights.plan] ?? [];
    return {
      ...highlights,
      action: actionFor(highlights.plan),
      price: highlights.adds === null ? { words: '$0' } : { words: displayString('page.plans.planCardsFree'), note: displayString('page.plans.planCardsForNow') },
      biggerContests: prices.length === 0 ? undefined : {
        words: displayString('page.plans.planCardsBiggerContests', { prices: describeExpansionPrices(prices, locale) }),
        note: expansion?.paymentsEnabled ? undefined : displayString('page.plans.planCardsExpandingIsFree'),
      },
    };
  });
}
