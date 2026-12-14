import type { PrismaClient } from '@prisma/client';
import type { PlanEntitlementsService } from '../../packages/core-api/src/modules/plans/plan-entitlements-service';
import { planEntitlementsOver } from '../support/plan-entitlements';
import { getPrisma } from './helpers';
import { adaptersOver } from '../support/adapters-over';

/** The plan entitlements service over the test database's leagues, on the shipped PLAN_CONFIG. */
export function integrationPlanEntitlements(prisma: PrismaClient = getPrisma()): PlanEntitlementsService {
  return planEntitlementsOver(adaptersOver(prisma).leagues);
}
