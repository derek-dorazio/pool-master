import { PlanEntitlementsService, type PlanEntitlementsServiceDeps } from './plan-entitlements-service';

/** The ports the plan entitlements read, named as the composition root names them (#3004). */
interface PlanPorts {
  readonly leagues: PlanEntitlementsServiceDeps['leagues'];
  readonly leaguePlanDefinitions: PlanEntitlementsServiceDeps['planDefinitions'];
  readonly planFeatureDefinitions: PlanEntitlementsServiceDeps['featureDefinitions'];
}

/**
 * The one reader of PLAN_CONFIG (#944) over the league port: the composition root builds the
 * app's, and a test builds its own the same way over a test's leagues (#3307).
 */
export function createPlanEntitlements(ports: PlanPorts, readConfig: PlanEntitlementsServiceDeps['readConfig']): PlanEntitlementsService {
  return new PlanEntitlementsService({
    leagues: ports.leagues,
    readConfig,
    planDefinitions: ports.leaguePlanDefinitions,
    featureDefinitions: ports.planFeatureDefinitions,
  });
}
