/**
 * Plan mappers (#945): a plan's entitlements → the DTO the app reads them from.
 */
import type { LeaguePlanUsageResponse, PlanChangeDto, PlanEntitlementsDto, PlanFeatureGroupDto } from '@poolmaster/shared/dto';
import { PlanFeature } from '@poolmaster/shared/domain';
import type { PlanEntitlements, PlanFeatureGroupCounts } from '../modules/plans/plan-entitlements-service';
import { capUsage, fullestOpenContest, plansBelowUse, upgradeTo, type LeaguePlanUsage, type PlanChangePreview } from '../modules/plans/plan-change-preview';

export function toPlanEntitlementsDto(entitlements: PlanEntitlements): PlanEntitlementsDto {
  return {
    plan: entitlements.plan,
    caps: { ...entitlements.caps },
    features: Object.values(PlanFeature).filter((feature) => entitlements.features.has(feature)),
    switchedOff: Object.values(PlanFeature).filter((feature) => entitlements.switchedOff.has(feature)),
    commissionerSelectable: entitlements.commissionerSelectable,
    favoriteSportEmailFeatures: [...entitlements.favoriteSportEmailFeatures],
  };
}

/** The feature groups the Plans page lists (#2110), each with its total: "4 of 11". */
export function toPlanFeatureGroupDtos(groups: readonly PlanFeatureGroupCounts[]): PlanFeatureGroupDto[] {
  return groups.map((entry) => ({ ...entry, featureCount: entry.features.length }));
}

/** What a league uses of its caps now, which of `plans` (every plan, lowest first) that is over, and what moving to each other plan would do (#972, #3134). */
export function toLeaguePlanUsageResponse(usage: LeaguePlanUsage, planChanges: readonly PlanChangePreview[], plans: readonly PlanEntitlements[]): LeaguePlanUsageResponse {
  const fullest = fullestOpenContest(usage);
  return {
    years: usage.years.map((year) => ({ championshipYear: year.championshipYear, sportLeagueIds: [...year.sportLeagueIds] })),
    openContests: usage.openContests.map(toOpenContestUsageDto),
    fullestOpenContest: fullest ? toOpenContestUsageDto(fullest) : null,
    capUsage: capUsage(usage),
    plansBelowUse: plansBelowUse(plans, usage),
    planChanges: planChanges.map(toPlanChangeDto),
    upgradeTo: upgradeTo(planChanges),
  };
}

function toPlanChangeDto(change: PlanChangePreview): PlanChangeDto {
  return {
    plan: change.plan,
    selectable: change.selectable,
    isUpgrade: change.isUpgrade,
    entriesLimit: change.entriesLimit,
    contestsOverEntries: change.contestsOverEntries.map(toOpenContestUsageDto),
    sportLeaguesOver: change.sportLeaguesOver
      ? { championshipYear: change.sportLeaguesOver.championshipYear, sportLeagueIds: [...change.sportLeaguesOver.sportLeagueIds], limit: change.sportLeaguesOver.limit }
      : null,
    hiddenFeatures: [...change.hiddenFeatures],
  };
}

function toOpenContestUsageDto(contest: { contestId: string; name: string; entryCount: number }) {
  return { contestId: contest.contestId, name: contest.name, entryCount: contest.entryCount };
}
