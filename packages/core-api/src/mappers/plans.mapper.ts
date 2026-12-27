/**
 * Plan mappers (#945): a plan's entitlements → the DTO the app reads them from.
 */
import type { LeaguePlanUsageResponse, PlanChangeDto, PlanEntitlementsDto, PlanFeatureGroupDto } from '@poolmaster/shared/dto';
import { compareByEnumOrder, explicitOrderValues, PLAN_FEATURE_GROUP, PlanFeature, PlanFeatureGroupOrder, PlanFeatureOrder } from '@poolmaster/shared/domain';
import type { PlanEntitlements } from '../modules/plans/plan-entitlements-service';
import { capUsage, fullestOpenContest, upgradeTo, type LeaguePlanUsage, type PlanChangePreview } from '../modules/plans/plan-change-preview';

export function toPlanEntitlementsDto(entitlements: PlanEntitlements): PlanEntitlementsDto {
  return {
    plan: entitlements.plan,
    caps: { ...entitlements.caps },
    features: Object.values(PlanFeature).filter((feature) => entitlements.features.has(feature)),
    switchedOff: Object.values(PlanFeature).filter((feature) => entitlements.switchedOff.has(feature)),
    commissionerSelectable: entitlements.commissionerSelectable,
  };
}

/**
 * Each feature group with its features (#2110), from `PLAN_FEATURE_GROUP`: groups in
 * `PlanFeatureGroupOrder`, each group's features in `PlanFeatureOrder`; a group with none is left out.
 */
export function toPlanFeatureGroupDtos(): PlanFeatureGroupDto[] {
  const byFeatureOrder = compareByEnumOrder(PlanFeatureOrder);
  return explicitOrderValues(PlanFeatureGroupOrder)
    .map((group) => ({
      group,
      features: Object.values(PlanFeature).filter((feature) => PLAN_FEATURE_GROUP[feature] === group).sort(byFeatureOrder),
    }))
    .filter((entry) => entry.features.length > 0);
}

/** What a league uses of its caps now, and what moving to each other plan would do (#972, #3134). */
export function toLeaguePlanUsageResponse(usage: LeaguePlanUsage, planChanges: readonly PlanChangePreview[]): LeaguePlanUsageResponse {
  const fullest = fullestOpenContest(usage);
  return {
    years: usage.years.map((year) => ({ championshipYear: year.championshipYear, sportLeagueIds: [...year.sportLeagueIds] })),
    openContests: usage.openContests.map(toOpenContestUsageDto),
    fullestOpenContest: fullest ? toOpenContestUsageDto(fullest) : null,
    capUsage: capUsage(usage),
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
