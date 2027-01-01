import type { LeagueRepository } from '@poolmaster/shared/db';
import type { PlanConfig } from '@poolmaster/shared/dto';
import { LeaguePlan, PlanFeature } from '@poolmaster/shared/domain';
import { resolvePlanEntitlements, type PlanEntitlements, type PlanEntitlementsService } from '../../packages/core-api/src/modules/plans/plan-entitlements-service';
import { createPlanEntitlements } from '../../packages/core-api/src/modules/plans/wiring';
import { PLAN_SETTINGS } from '../../packages/core-api/src/modules/plans/plan-settings';
import { buildLeague } from '../factories';
import { leaguePlanDefinitions, planFeatureDefinitions } from '../../packages/core-api/src/composition/definitions';

export { leaguePlanDefinitions, planFeatureDefinitions };

/** The plan definitions as the composition root hands them to the entitlements (#4421). */
export const PLAN_DEFINITION_PORTS = { leaguePlanDefinitions, planFeatureDefinitions };

/**
 * The real plan entitlements service over a test's leagues and a PLAN_CONFIG it can change: the
 * shipped defaults unless the test sets its own (#947).
 */
export function planEntitlementsOver(leagues: Pick<LeagueRepository, 'findById'>, config?: () => PlanConfig): PlanEntitlementsService {
  const defaults = PLAN_SETTINGS.defaults('test');
  return createPlanEntitlements({ leagues, ...PLAN_DEFINITION_PORTS }, config ?? (() => defaults));
}

/** For a test whose leagues exist only by id: every league is on Platinum, the test factories' plan. */
export function platinumEntitlements(): PlanEntitlementsService {
  return planEntitlementsOver({ findById: async (id) => buildLeague({ id }) });
}

/**
 * A league's entitlements that hold exactly `features`: the shipped defaults' Platinum plan, its
 * caps and selectability, with the feature set the test is about, nothing switched off and the rest locked until Platinum.
 */
export function entitlementsWith(features: readonly PlanFeature[]): PlanEntitlements {
  return { ...resolvePlanEntitlements(LeaguePlan.PLATINUM, PLAN_SETTINGS.defaults('test'), {
    plan: leaguePlanDefinitions.definitionOf(LeaguePlan.PLATINUM),
    features: planFeatureDefinitions.allDefinitions(),
  }), features: new Set(features), switchedOff: new Set(), lockedFeatures: Object.values(PlanFeature).filter((feature) => !features.includes(feature)).map((feature) => ({ feature, unlockedBy: LeaguePlan.PLATINUM })) };
}
