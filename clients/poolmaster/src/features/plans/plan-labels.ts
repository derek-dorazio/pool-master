import { displayString } from '@poolmaster/shared/display-strings';
import { PlanCap, PlanFeatureGroup } from '@poolmaster/shared/domain';
import { formatNumber } from '@/features/shared/ui';

/** The "In every plan" row the lowest plan's card also names among its highlights. */
export function everyContestTypeLabel(): string {
  return displayString('page.plans.everyContestType');
}

/** What every plan includes (#971): the comparison table's "In every plan" rows. Not plan settings. */
export function everyPlanIncludes(): readonly { key: string; label: string; description: string; value: string | true }[] {
  return [
    { key: 'members', label: displayString('page.plans.everyPlanMembersLabel'), description: displayString('page.plans.everyPlanMembersDescription'), value: displayString('page.plans.unlimited') },
    { key: 'contest-types', label: everyContestTypeLabel(), description: displayString('page.plans.everyPlanContestTypesDescription'), value: true },
    { key: 'leaderboards', label: displayString('page.plans.everyPlanLeaderboardsLabel'), description: displayString('page.plans.everyPlanLeaderboardsDescription'), value: true },
    { key: 'results', label: displayString('page.plans.everyPlanResultsLabel'), description: displayString('page.plans.everyPlanResultsDescription'), value: true },
  ];
}

/** A cap as a plan card's highlight (#971): "Up to 50 entries per contest", "3 sports leagues a year". */
export function formatPlanCapHighlight(cap: PlanCap, limit: number | null, locale: string): string {
  switch (cap) {
    case PlanCap.ENTRIES_PER_CONTEST:
      return limit === null ? displayString('page.plans.planLabelsUnlimitedEntriesPer') : displayString('page.plans.capHighlightEntries', { count: limit, n: formatNumber(limit, locale) });
    case PlanCap.SPORTS_LEAGUES_PER_YEAR:
      return limit === null
        ? displayString('page.plans.planLabelsEverySportsLeague')
        : displayString('page.plans.capHighlightSportsLeagues', { count: limit, n: formatNumber(limit, locale) });
  }
}

/** What a cap with no limit shows. */
export function unlimitedLabel(): string {
  return displayString('page.plans.unlimited');
}

/** A cap's limit on screen: the number, or "Unlimited". */
export function formatPlanLimit(limit: number | null, locale: string): string {
  return limit === null ? unlimitedLabel() : formatNumber(limit, locale);
}

/**
 * A group's features as one counted highlight line (#971), used when a plan has three or more of
 * them to list: "4 emails" on the lowest plan, "7 more emails" on a plan that adds them.
 */
export function formatPlanFeatureGroupHighlight(group: PlanFeatureGroup, count: number, isAddition: boolean): string {
  switch (group) {
    case PlanFeatureGroup.EMAILS:
      return isAddition ? displayString('page.plans.groupHighlightEmailsMore', { count }) : displayString('page.plans.groupHighlightEmails', { count });
    case PlanFeatureGroup.CHAMPIONSHIPS:
      return isAddition ? displayString('page.plans.groupHighlightChampionshipsMore', { count }) : displayString('page.plans.groupHighlightChampionships', { count });
    case PlanFeatureGroup.HISTORY:
      return isAddition ? displayString('page.plans.groupHighlightHistoryMore', { count }) : displayString('page.plans.groupHighlightHistory', { count });
  }
}
