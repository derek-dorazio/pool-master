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

import type { LeagueRepository } from '@poolmaster/shared/db';
import {
  CHAMPIONSHIP_SWITCH_FEATURES,
  CUPS_SWITCH_FEATURES,
  LEAGUE_PLANS,
  LeagueFeatureSwitch,
  LeaguePlan,
  PlanCap,
  PlanFeature,
  type League,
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
}

/** Plans commissioners can't pick yet (Derek 2026-10-24, the #931 plan §3): shown as coming soon. */
const COMING_SOON_PLANS: ReadonlySet<LeaguePlan> = new Set([LeaguePlan.PLATINUM]);

export interface PlanEntitlementsServiceDeps {
  leagues: Pick<LeagueRepository, 'findById'>;
  /** PLAN_CONFIG as it stands now; read on every call, so a save applies within the settings refresh. */
  readConfig: () => PlanConfig;
}

/** The one place a league's plan becomes what it may do; never compare plans anywhere else. */
export class PlanEntitlementsService {
  constructor(private readonly deps: PlanEntitlementsServiceDeps) {}

  /** What a league on `plan` may do under the current PLAN_CONFIG. */
  forPlan(plan: LeaguePlan): PlanEntitlements {
    return resolvePlanEntitlements(plan, this.deps.readConfig());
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
    return applyLeagueSwitches(this.forPlan(league.plan), league);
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
export function resolvePlanEntitlements(plan: LeaguePlan, config: PlanConfig): PlanEntitlements {
  const rank = LEAGUE_PLANS.indexOf(plan);
  const caps = {
    ENTRIES_PER_CONTEST: config.caps.ENTRIES_PER_CONTEST[plan],
    SPORTS_LEAGUES_PER_YEAR: config.caps.SPORTS_LEAGUES_PER_YEAR[plan],
  } satisfies Record<PlanCap, number | null>;
  const features = new Set(
    Object.values(PlanFeature).filter((feature) => LEAGUE_PLANS.indexOf(config.features[feature]) <= rank),
  );
  return { plan, caps, features, switchedOff: new Set(), commissionerSelectable: !COMING_SOON_PLANS.has(plan) };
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
function applyLeagueSwitches(entitlements: PlanEntitlements, league: Pick<League, 'championshipSwitch' | 'cupsSwitch'>): PlanEntitlements {
  const off = [
    ...(league.championshipSwitch === LeagueFeatureSwitch.OFF ? CHAMPIONSHIP_SWITCH_FEATURES : []),
    ...(league.cupsSwitch === LeagueFeatureSwitch.OFF ? CUPS_SWITCH_FEATURES : []),
  ];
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
