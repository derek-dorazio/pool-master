import { LEAGUE_PLANS, LeaguePlanOrder, PlanCap, PlanFeature, type LeaguePlan } from '@poolmaster/contract';

/**
 * League plans (#943): what a plan allows is PLAN_CONFIG, and what one league may do is core-api's
 * plan entitlements service. This holds the rule both the settings save and the Plans page
 * check, so the page can show the problem before saving, and what each plan adds to the one below.
 */

/** The most months from now a root admin may run a league's gifted plan to (#986). */
export const GIFT_EXTENSION_MONTHS_MAX = 24;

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

/** What one plan allows, as `whatPlanAdds` compares it with the plan below. */
export interface PlanTerms {
  readonly plan: LeaguePlan;
  readonly caps: Readonly<Record<PlanCap, number | null>>;
  readonly features: ReadonlySet<PlanFeature>;
}

/** What a plan has that the plan below it does not. */
export interface PlanAdditions {
  /** The plan below, which this one adds to, or null for the lowest plan, which lists everything it has. */
  readonly comparedWith: LeaguePlan | null;
  /** Each cap whose limit differs from the plan below's, with this plan's limit: a whole number, or null for unlimited. */
  readonly caps: readonly { readonly cap: PlanCap; readonly limit: number | null }[];
  /** The features this plan has and the plan below lacks, in `PlanFeature` order. */
  readonly features: readonly PlanFeature[];
}

/**
 * What a plan adds to the one `below` it (#4510), null for the lowest: the one answer to "what does
 * moving up a plan give me", which the plan cards show.
 * Don't use for: what a league would lose by moving down. That is the plan change preview's.
 */
export function whatPlanAdds(plan: PlanTerms, below: PlanTerms | null): PlanAdditions {
  return {
    comparedWith: below?.plan ?? null,
    caps: Object.values(PlanCap)
      .filter((cap) => below === null || below.caps[cap] !== plan.caps[cap])
      .map((cap) => ({ cap, limit: plan.caps[cap] })),
    features: Object.values(PlanFeature).filter((feature) => plan.features.has(feature) && !below?.features.has(feature)),
  };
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

/** The most a plan's limit on a cap may be set to (#944); no limit at all is null. */
export const PLAN_CAP_LIMIT_MAX = 100_000;

/** The most entries an expansion band may take a contest to (#980). */
export const EXPANSION_ENTRIES_MAX = 100_000;

/** The most an expansion band may cost, in US cents (#980). */
export const EXPANSION_PRICE_CENTS_MAX = 1_000_000;

/** The most expansion bands one plan may list (#980). */
export const EXPANSION_BANDS_MAX = 10;

/** The most a plan's year or month may cost, in US cents (#1885). */
export const SUBSCRIPTION_CENTS_MAX = 1_000_000;
