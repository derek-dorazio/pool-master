import { displayString } from '@poolmaster/shared/display-strings';
import { LeaguePlan, PlanCap, PlanFeature, PlanFeatureGroup } from '@poolmaster/shared/domain';
import { formatNumber } from '@/features/shared/ui';

/** One line under each cap in the comparison table (#971). */
export const PLAN_CAP_DESCRIPTION: Readonly<Record<PlanCap, string>> = {
  get [PlanCap.ENTRIES_PER_CONTEST]() {
    return displayString('page.plans.capDescriptionEntriesPerContest');
  },
  get [PlanCap.SPORTS_LEAGUES_PER_YEAR]() {
    return displayString('page.plans.capDescriptionSportsLeaguesPerYear');
  },
};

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

/** One line under each plan's name on the plan cards (#971): who the plan is for. */
export const LEAGUE_PLAN_TAGLINE: Readonly<Record<LeaguePlan, string>> = {
  get [LeaguePlan.FREE]() {
    return displayString('page.plans.taglineFree');
  },
  get [LeaguePlan.PRO]() {
    return displayString('page.plans.taglinePro');
  },
  get [LeaguePlan.PREMIUM]() {
    return displayString('page.plans.taglinePremium');
  },
  get [LeaguePlan.PLATINUM]() {
    return displayString('page.plans.taglinePlatinum');
  },
};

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

/** One line under each feature in the comparison table (#971): what it does, for a visitor. */
export const PLAN_FEATURE_DESCRIPTION: Readonly<Record<PlanFeature, string>> = {
  get [PlanFeature.EMAIL_CONTEST_OPENED]() {
    return displayString('page.plans.featureDescriptionEmailContestOpened');
  },
  get [PlanFeature.EMAIL_CONTEST_ENTRY_COMPLETED]() {
    return displayString('page.plans.featureDescriptionEmailContestEntryCompleted');
  },
  get [PlanFeature.EMAIL_CONTEST_RESULTS]() {
    return displayString('page.plans.featureDescriptionEmailContestResults');
  },
  get [PlanFeature.EMAIL_CONTEST_EVENT_CHANGED]() {
    return displayString('page.plans.featureDescriptionEmailContestEventChanged');
  },
  get [PlanFeature.EMAIL_CONTEST_STARTED_SUMMARY]() {
    return displayString('page.plans.featureDescriptionEmailContestStartedSummary');
  },
  get [PlanFeature.EMAIL_CONTEST_ENTRY_REMINDER]() {
    return displayString('page.plans.featureDescriptionEmailContestEntryReminder');
  },
  get [PlanFeature.EMAIL_CONTEST_STANDINGS]() {
    return displayString('page.plans.featureDescriptionEmailContestStandings');
  },
  get [PlanFeature.EMAIL_EVENT_COMING_UP]() {
    return displayString('page.plans.featureDescriptionEmailEventComingUp');
  },
  get [PlanFeature.EMAIL_EVENT_READY_FOR_CONTESTS]() {
    return displayString('page.plans.featureDescriptionEmailEventReadyForContests');
  },
  get [PlanFeature.EMAIL_CONTEST_NOT_OPEN]() {
    return displayString('page.plans.featureDescriptionEmailContestNotOpen');
  },
  get [PlanFeature.EMAIL_YEAR_IN_REVIEW]() {
    return displayString('page.plans.featureDescriptionEmailYearInReview');
  },
  get [PlanFeature.EMAIL_LEAGUE_MEMBER_JOINED]() {
    return displayString('page.plans.featureDescriptionEmailLeagueMemberJoined');
  },
  get [PlanFeature.CUP_STANDINGS]() {
    return displayString('page.plans.featureDescriptionCupStandings');
  },
  get [PlanFeature.CHAMPIONSHIP]() {
    return displayString('page.plans.featureDescriptionChampionship');
  },
  get [PlanFeature.TROPHY_SHELF]() {
    return displayString('page.plans.featureDescriptionTrophyShelf');
  },
  get [PlanFeature.CUP_SETTINGS]() {
    return displayString('page.plans.featureDescriptionCupSettings');
  },
  get [PlanFeature.PAST_YEARS]() {
    return displayString('page.plans.featureDescriptionPastYears');
  },
  get [PlanFeature.ALL_TIME_SUMMARY]() {
    return displayString('page.plans.featureDescriptionAllTimeSummary');
  },
  get [PlanFeature.RECORD_BOOK]() {
    return displayString('page.plans.featureDescriptionRecordBook');
  },
};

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
