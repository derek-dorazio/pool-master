/**
 * PlanEntitlementsService (#944): the one place a league's plan becomes what the league may do,
 * its two caps and its features, read from PLAN_CONFIG. Every check asks it about a cap or a
 * feature; nothing else compares plans (`poolmaster/no-plan-branching`, which exempts this
 * folder).
 *
 * Caps are checked live against the plan the league is on now, and a lower plan only stops new
 * things: what a league already has is never taken away (the #581 plan,
 * *Moving to a lower plan*).
 */

import type { LeaguePlanDefinitionReader, LeagueRepository, PlanFeatureDefinitionReader } from '@poolmaster/shared/db';
import {
  compareByEnumOrder,
  explicitOrderValues,
  giftEndsAt,
  LEAGUE_PLANS,
  LeagueFeatureSwitch,
  onlyOne,
  PlanCap,
  PlanFeature,
  PlanFeatureGroupOrder,
  PlanFeatureOrder,
  whatPlanAdds,
  type League,
  type LeaguePlan,
  type LeaguePlanDefinition,
  type LeaguePlanPricing,
  type PlanAdditions,
  type PlanFeatureDefinition,
  type PlanFeatureGroup,
} from '@poolmaster/shared/domain';
import type { PlanConfig } from '@poolmaster/shared/dto';
import { LeagueNotFoundError } from '../leagues/service';

/** What a league on one plan may do. */
export interface PlanEntitlements {
  plan: LeaguePlan;
  /** Each cap's limit: a whole number, or null for unlimited. */
  caps: Readonly<Record<PlanCap, number | null>>;
  /**
   * The features the league may use: each because it starts at this plan or a lower one, less
   * any a commissioner switched off (#2667).
   */
  features: ReadonlySet<PlanFeature>;
  /** The plan's features a commissioner switched off (#2667), so a screen says why one is missing; empty for a plan alone. */
  switchedOff: ReadonlySet<PlanFeature>;
  /** Whether a commissioner may move their league to it; a root admin may set any plan. */
  commissionerSelectable: boolean;
  /** Every feature the plan leaves out, each with the lowest plan that has it (#4510), in `PlanFeature` order. */
  lockedFeatures: readonly LockedPlanFeature[];
  /**
   * The lowest plan with an email about the events of the league's favorite sports (#851), or null
   * when this plan already has one.
   */
  favoriteSportEmailsUnlockedBy: LeaguePlan | null;
}

/** A feature a plan leaves out, and the lowest plan that has it. */
export interface LockedPlanFeature {
  feature: PlanFeature;
  unlockedBy: LeaguePlan;
}

/** One plan as the plan list compares it (#4510): what it allows, what kind of price it has and what it adds. */
export interface ComparedPlan extends PlanEntitlements {
  pricing: LeaguePlanPricing;
  adds: PlanAdditions;
}

/** One group the Plans page lists features under, with how many of its features each plan has. */
export interface PlanFeatureGroupCounts {
  group: PlanFeatureGroup;
  features: PlanFeature[];
  planCounts: { plan: LeaguePlan; includedCount: number }[];
}

export interface PlanEntitlementsServiceDeps {
  leagues: Pick<LeagueRepository, 'findById'>;
  /** PLAN_CONFIG as it stands now; read on every call, so a save applies within the settings refresh. */
  readConfig: () => PlanConfig;
  planDefinitions: LeaguePlanDefinitionReader;
  featureDefinitions: PlanFeatureDefinitionReader;
}

/** The one place a league's plan becomes what it may do; never compare plans anywhere else. */
export class PlanEntitlementsService {
  constructor(private readonly deps: PlanEntitlementsServiceDeps) {}

  /** What a league on `plan` may do under the current PLAN_CONFIG. */
  forPlan(plan: LeaguePlan): PlanEntitlements {
    return resolvePlanEntitlements(plan, this.deps.readConfig(), {
      plan: this.deps.planDefinitions.definitionOf(plan),
      features: this.deps.featureDefinitions.allDefinitions(),
    });
  }

  /** Every plan, lowest first, each with its pricing kind and what it adds to the plan below. */
  comparedPlans(): ComparedPlan[] {
    let below: PlanEntitlements | null = null;
    return LEAGUE_PLANS.map((plan) => {
      const entitlements = this.forPlan(plan);
      const adds = whatPlanAdds(entitlements, below);
      below = entitlements;
      return { ...entitlements, pricing: this.deps.planDefinitions.definitionOf(plan).pricing, adds };
    });
  }

  /** The lowest plan that has `feature` under the current PLAN_CONFIG; every plan above it has it too. */
  featureStartsAt(feature: PlanFeature): LeaguePlan {
    return this.deps.readConfig().features[feature];
  }

  /**
   * What a league may do (#2667): its plan's features less those its commissioners switched off.
   * Every check on a league's features asks this or `forLeague`, never `forPlan(league.plan)`.
   */
  forLeagueRow(league: Pick<League, 'plan' | 'championshipSwitch' | 'cupsSwitch'>): PlanEntitlements {
    return applyLeagueSwitches(this.forPlan(league.plan), league, this.deps.featureDefinitions.allDefinitions());
  }

  /** The plan every new league is gifted from signup, and for how long (the #931 plan §3). */
  signupGift(): { plan: LeaguePlan; months: number } {
    return onlyOne(
      this.deps.planDefinitions.allDefinitions().flatMap(({ code, signupGiftMonths }) => (signupGiftMonths === null ? [] : [{ plan: code, months: signupGiftMonths }])),
      'signup gift plan',
    );
  }

  /**
   * When the league's gift ends, while it still runs, else null (#2417): its renewal date is ahead
   * and it is on the gift plan. Customers and the league read both answer from here.
   */
  giftEndsAt(league: Pick<League, 'plan' | 'planRenewsAt'>, now: Date): Date | null {
    return giftEndsAt(league, this.signupGift().plan, now);
  }

  /**
   * Each feature group with its features (#2110): groups in `PlanFeatureGroupOrder`, each group's
   * features in `PlanFeatureOrder`; a group with none is left out. Each says how many of its
   * features each of `plans` has, in the order given.
   */
  featureGroups(plans: readonly PlanEntitlements[]): PlanFeatureGroupCounts[] {
    const byFeatureOrder = compareByEnumOrder(PlanFeatureOrder);
    const definitions = this.deps.featureDefinitions.allDefinitions();
    return explicitOrderValues(PlanFeatureGroupOrder)
      .map((group) => {
        const features = definitions.filter((definition) => definition.group === group).map(({ code }) => code).sort(byFeatureOrder);
        return {
          group,
          features,
          planCounts: plans.map((plan) => ({ plan: plan.plan, includedCount: features.filter((feature) => plan.features.has(feature)).length })),
        };
      })
      .filter((entry) => entry.features.length > 0);
  }

  /** What the league may do on the plan it is on now, with its switches. */
  async forLeague(leagueId: string): Promise<PlanEntitlements> {
    const league = await this.deps.leagues.findById(leagueId);
    if (!league) {
      throw new LeagueNotFoundError(leagueId);
    }
    return this.forLeagueRow(league);
  }
}

/** A plan's caps and features under `config`. A feature is in every plan from the one it starts at up. */
export function resolvePlanEntitlements(
  plan: LeaguePlan,
  config: PlanConfig,
  definitions: { plan: LeaguePlanDefinition; features: readonly PlanFeatureDefinition[] },
): PlanEntitlements {
  const rank = LEAGUE_PLANS.indexOf(plan);
  const caps = {
    ENTRIES_PER_CONTEST: config.caps.ENTRIES_PER_CONTEST[plan],
    SPORTS_LEAGUES_PER_YEAR: config.caps.SPORTS_LEAGUES_PER_YEAR[plan],
  } satisfies Record<PlanCap, number | null>;
  const startsAbove = (feature: PlanFeature) => LEAGUE_PLANS.indexOf(config.features[feature]) > rank;
  const features = new Set(Object.values(PlanFeature).filter((feature) => !startsAbove(feature)));
  return {
    plan,
    caps,
    features,
    switchedOff: new Set(),
    commissionerSelectable: definitions.plan.commissionerSelectable,
    lockedFeatures: Object.values(PlanFeature).filter(startsAbove).map((feature) => ({ feature, unlockedBy: config.features[feature] })),
    favoriteSportEmailsUnlockedBy: lowestPlanWithFavoriteSportEmail(features, config, definitions.features),
  };
}

/** The lowest plan any favorite-sport email starts at, or null when `inPlan` already has one. */
function lowestPlanWithFavoriteSportEmail(inPlan: ReadonlySet<PlanFeature>, config: PlanConfig, definitions: readonly PlanFeatureDefinition[]): LeaguePlan | null {
  const emails = definitions.filter((feature) => feature.sentForFavoriteSports).map(({ code }) => code);
  if (emails.some((feature) => inPlan.has(feature))) return null;
  return LEAGUE_PLANS.find((plan) => emails.some((feature) => config.features[feature] === plan)) ?? null;
}

/**
 * The lowest plan with `feature`, for a league whose plan leaves it out, or null when its plan has it,
 * on or switched off: the one plan a locked feature's "Included with Pro." names (#4510).
 */
export function planUnlocking(entitlements: Pick<PlanEntitlements, 'lockedFeatures'>, feature: PlanFeature): LeaguePlan | null {
  return entitlements.lockedFeatures.find((locked) => locked.feature === feature)?.unlockedBy ?? null;
}

/**
 * Every feature the league's plan has, those its commissioners switched off (#2667) included: what
 * they may set, and turn on again.
 * Don't use for: what the league may use now. Use `features`.
 */
export function featuresInPlan(entitlements: Pick<PlanEntitlements, 'features' | 'switchedOff'>): ReadonlySet<PlanFeature> {
  return new Set([...entitlements.features, ...entitlements.switchedOff]);
}

/** A plan's entitlements less the features of each of the league's switches that is OFF (#2667). */
function applyLeagueSwitches(
  entitlements: PlanEntitlements,
  league: Pick<League, 'championshipSwitch' | 'cupsSwitch'>,
  definitions: readonly PlanFeatureDefinition[],
): PlanEntitlements {
  const off = definitions
    .filter(({ leagueSwitch }) => leagueSwitch !== null && league[leagueSwitch] === LeagueFeatureSwitch.OFF)
    .map(({ code }) => code);
  const switchedOff = new Set(off.filter((feature) => entitlements.features.has(feature)));
  if (switchedOff.size === 0) return entitlements;
  return {
    ...entitlements,
    features: new Set([...entitlements.features].filter((feature) => !switchedOff.has(feature))),
    switchedOff,
  };
}

/**
 * The most entries a contest may hold (#980): the higher of its league plan's entries per contest
 * and the expansion the contest bought or was given, or null for no limit. An expansion only ever
 * raises the cap, and a plan with a higher cap always wins (the #931 plan §4).
 */
export function contestEntriesCap(entitlements: PlanEntitlements, expandedTo: number | null): number | null {
  const planCap = entitlements.caps[PlanCap.ENTRIES_PER_CONTEST];
  return planCap === null || expandedTo === null ? planCap : Math.max(planCap, expandedTo);
}
