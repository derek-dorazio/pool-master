import { LeaguePlan, PlanFeature, PlanFeatureGroup } from '@poolmaster/contract';
import type { LeaguePlanListResponse, PlanEntitlementsDto, PlanFeatureGroupDto } from '@/lib/api';

/** A plan as the API returns it; by default Platinum with no limit set, every feature, and not offered to commissioners. */
export function buildPlanEntitlements(overrides: Partial<PlanEntitlementsDto> = {}): PlanEntitlementsDto {
  return {
    plan: LeaguePlan.PLATINUM,
    caps: { ENTRIES_PER_CONTEST: null, SPORTS_LEAGUES_PER_YEAR: null },
    features: Object.values(PlanFeature),
    switchedOff: [],
    commissionerSelectable: false,
    favoriteSportEmailFeatures: [PlanFeature.EMAIL_EVENT_COMING_UP, PlanFeature.EMAIL_EVENT_READY_FOR_CONTESTS],
    ...overrides,
  };
}

/** The feature groups as the plans API sends them for `plans`: each group with its features, in declaration order, and how many of them each plan has. */
export function buildPlanFeatureGroups(plans: readonly PlanEntitlementsDto[] = []): PlanFeatureGroupDto[] {
  return FEATURE_GROUPS.map(({ group, features }) => buildPlanFeatureGroup(group, features, plans));
}

/** One feature group as the plans API sends it. */
export function buildPlanFeatureGroup(group: PlanFeatureGroup, features: PlanFeature[], plans: readonly PlanEntitlementsDto[] = []): PlanFeatureGroupDto {
  return {
    group,
    features,
    featureCount: features.length,
    planCounts: plans.map((plan) => ({ plan: plan.plan, includedCount: features.filter((feature) => plan.features.includes(feature)).length })),
  };
}

const FEATURE_GROUPS: readonly Pick<PlanFeatureGroupDto, 'group' | 'features'>[] = [
  {
    group: PlanFeatureGroup.EMAILS,
    features: [
      PlanFeature.EMAIL_CONTEST_OPENED, PlanFeature.EMAIL_CONTEST_ENTRY_COMPLETED, PlanFeature.EMAIL_CONTEST_RESULTS,
      PlanFeature.EMAIL_CONTEST_EVENT_CHANGED, PlanFeature.EMAIL_CONTEST_STARTED_SUMMARY, PlanFeature.EMAIL_CONTEST_ENTRY_REMINDER,
      PlanFeature.EMAIL_CONTEST_STANDINGS, PlanFeature.EMAIL_EVENT_COMING_UP, PlanFeature.EMAIL_EVENT_READY_FOR_CONTESTS,
      PlanFeature.EMAIL_CONTEST_NOT_OPEN, PlanFeature.EMAIL_YEAR_IN_REVIEW, PlanFeature.EMAIL_LEAGUE_MEMBER_JOINED,
    ],
  },
  { group: PlanFeatureGroup.CHAMPIONSHIPS, features: [PlanFeature.CUP_STANDINGS, PlanFeature.CHAMPIONSHIP, PlanFeature.TROPHY_SHELF, PlanFeature.CUP_SETTINGS] },
  { group: PlanFeatureGroup.HISTORY, features: [PlanFeature.PAST_YEARS, PlanFeature.ALL_TIME_SUMMARY, PlanFeature.RECORD_BOOK] },
];

/** The plan list as the API returns it: the plans given, a six-month Premium preview, and the default expansion prices with payments off. */
export function buildPlanListResponse(
  plans: PlanEntitlementsDto[],
  overrides: Partial<Omit<LeaguePlanListResponse, 'plans'>> = {},
): LeaguePlanListResponse {
  const band = (entriesPerContest: number, dollars: number) => ({ entriesPerContest, priceCents: dollars * 100 });
  return {
    plans,
    featureGroups: buildPlanFeatureGroups(plans),
    previewPeriodMonths: 6,
    previewPlan: LeaguePlan.PREMIUM,
    paymentsEnabled: false,
    expansionPrices: {
      FREE: [band(50, 10), band(100, 20), band(200, 30), band(500, 40)],
      PRO: [band(100, 15), band(200, 20), band(500, 30)],
      PREMIUM: [band(200, 15), band(500, 20), band(1000, 30)],
      PLATINUM: [band(1000, 30), band(2000, 40)],
    },
    ...overrides,
  };
}
