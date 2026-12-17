import { LEAGUE_PLANS, LeaguePlanOrder, PlanFeature, PlanFeatureGroup, type LeaguePlan } from '@poolmaster/contract';

/**
 * League plans (#943): what a plan allows is PLAN_CONFIG, and what one league may do is core-api's
 * plan entitlements service. This holds the one rule both the settings save and the Plans page
 * check, so the page can show the problem before saving.
 */

/** One cap's limit on each plan: a whole number, or null for unlimited. */
export type PlanCapLimits = Readonly<Record<LeaguePlan, number | null>>;

/**
 * The first plan whose limit is below the plan beneath it, or null when none is. A limit must
 * never fall as the plan rises, so moving up a plan never loses anything. Unlimited is above
 * every number.
 */
export function findFallingPlanLimit(limits: PlanCapLimits): LeaguePlan | null {
  let lowerPlan: LeaguePlan | undefined;
  for (const plan of LEAGUE_PLANS) {
    if (lowerPlan !== undefined) {
      const lower = limits[lowerPlan];
      const higher = limits[plan];
      if (lower === null ? higher !== null : higher !== null && higher < lower) return plan;
    }
    lowerPlan = plan;
  }
  return null;
}

/**
 * Whether a new contest in `sportLeagueId` would put a championship year over the plan's sports
 * leagues a year (#947): never without a cap, never in a sports league the year already uses,
 * and otherwise once the year uses the cap. The one rule the contest write and the offerings'
 * answer read.
 */
export function isOverSportLeagueCap(used: readonly string[], cap: number | null, sportLeagueId: string): boolean {
  return cap !== null && !used.includes(sportLeagueId) && used.length >= cap;
}

/**
 * When a league's gift ends, while it runs (#2417): its renewal date is still ahead **and** it is
 * on the gift plan. A league on any other plan has no gift running, whatever its date says. Null
 * when none runs. The one rule Customers, the league read and the Plan page answer from.
 */
export function giftEndsAt(league: { plan: LeaguePlan; planRenewsAt: Date }, giftPlan: LeaguePlan, now: Date): Date | null {
  return league.plan === giftPlan && league.planRenewsAt > now ? league.planRenewsAt : null;
}

/**
 * The plan a league moves to when a root admin extends its gift (#2417): the gift plan, unless
 * the league is already on it or above, when it keeps its own. Null when the plan stays.
 */
export function planOnGiftExtended(plan: LeaguePlan, giftPlan: LeaguePlan): LeaguePlan | null {
  return LeaguePlanOrder.orderIndex[plan] < LeaguePlanOrder.orderIndex[giftPlan] ? giftPlan : null;
}

export const PLAN_FEATURE_GROUP: Readonly<Record<PlanFeature, PlanFeatureGroup>> = {
  EMAIL_CONTEST_OPENED: PlanFeatureGroup.EMAILS,
  EMAIL_CONTEST_ENTRY_COMPLETED: PlanFeatureGroup.EMAILS,
  EMAIL_CONTEST_RESULTS: PlanFeatureGroup.EMAILS,
  EMAIL_CONTEST_EVENT_CHANGED: PlanFeatureGroup.EMAILS,
  EMAIL_CONTEST_STARTED_SUMMARY: PlanFeatureGroup.EMAILS,
  EMAIL_CONTEST_ENTRY_REMINDER: PlanFeatureGroup.EMAILS,
  EMAIL_CONTEST_STANDINGS: PlanFeatureGroup.EMAILS,
  EMAIL_EVENT_COMING_UP: PlanFeatureGroup.EMAILS,
  EMAIL_EVENT_READY_FOR_CONTESTS: PlanFeatureGroup.EMAILS,
  EMAIL_CONTEST_NOT_OPEN: PlanFeatureGroup.EMAILS,
  EMAIL_YEAR_IN_REVIEW: PlanFeatureGroup.EMAILS,
  EMAIL_LEAGUE_MEMBER_JOINED: PlanFeatureGroup.EMAILS,
  CUP_STANDINGS: PlanFeatureGroup.CHAMPIONSHIPS,
  CHAMPIONSHIP: PlanFeatureGroup.CHAMPIONSHIPS,
  TROPHY_SHELF: PlanFeatureGroup.CHAMPIONSHIPS,
  CUP_SETTINGS: PlanFeatureGroup.CHAMPIONSHIPS,
  PAST_YEARS: PlanFeatureGroup.HISTORY,
  ALL_TIME_SUMMARY: PlanFeatureGroup.HISTORY,
  RECORD_BOOK: PlanFeatureGroup.HISTORY,
};

/**
 * The plan features each switch takes away while OFF (#2667): the championship switch its
 * standings, the cups switch the cup standings (Clutch Cups included) and the trophy shelf. The
 * year in review email is in neither: it holds both parts, and leaves out the section of a part
 * that is off by reading the league's features, as the squad page does.
 */
export const CHAMPIONSHIP_SWITCH_FEATURES: readonly PlanFeature[] = [PlanFeature.CHAMPIONSHIP];

export const CUPS_SWITCH_FEATURES: readonly PlanFeature[] = [PlanFeature.CUP_STANDINGS, PlanFeature.TROPHY_SHELF];
