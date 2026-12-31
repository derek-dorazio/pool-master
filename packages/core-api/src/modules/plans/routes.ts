/**
 * Plans module (#945) — what each league plan allows, under /api/v1/plans, for the public Plans
 * page (#971) and the plan comparison commissioners choose from. A league's own plan is changed
 * on its league route (`updateLeaguePlan`); PLAN_CONFIG itself is a root admin settings group.
 */
import type { LeagueChampionshipYearRepository, LeagueRepository } from '@poolmaster/shared/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { LEAGUE_PLANS } from '@poolmaster/shared/domain';
import type { BillingConfig, LeaguePlanListResponse } from '@poolmaster/shared/dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
// Registers the named components these routes $ref (#192).
import '@poolmaster/shared/dto';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import { toPlanEntitlementsDto, toPlanFeatureGroupDtos } from '../../mappers/plans.mapper';
import { PREMIUM_PREVIEW_PERIOD_MONTHS, PREVIEW_PLAN } from './league-plan-service';
import type { PlanEntitlementsService } from './plan-entitlements-service';
import { AccessRole, PublicReason } from '../../plugins/route-access';

/** What a route module that reports or checks a league's plan is registered with. */
export interface PlanModuleOptions {
  planEntitlements: PlanEntitlementsService;
}

/** A module whose routes read a championship year: a closed one needs PAST_YEARS (#2021). */
export interface YearGatedModuleOptions extends PlanModuleOptions {
  closedYears: Pick<LeagueChampionshipYearRepository, 'isClosed'>;
  /** Whether the league takes changes, for what a refusal offers its commissioner (#4312). */
  leagues: Pick<LeagueRepository, 'findById'>;
}

export interface PlansModuleOptions extends PlanModuleOptions {
  /** BILLING_CONFIG: the expansion price lists and whether payments are on (#980). */
  readBillingConfig: () => BillingConfig;
}

export function plansModule(fastify: FastifyInstance, opts: PlansModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  fastify.get('/', {
    // #971 — what each plan allows, read by the public Plans page; identical for every viewer.
    access: { roles: [AccessRole.PUBLIC], reason: PublicReason.REFERENCE_DATA },
    schema: {
      tags: ['Plans'],
      summary: 'List what each league plan allows',
      description:
        'Every league plan, lowest first (FREE, PRO, PREMIUM, PLATINUM), with its caps and features under the current plan settings, for the public Plans page and the comparison a commissioner picks a plan from; also which plan every new league is gifted and for how long, and each plan\'s contest expansion prices from the payments settings. Public: no session is needed, and it holds nothing about any league or user.',
      operationId: 'listLeaguePlans',
      response: {
        200: schemaRef('LeaguePlanListResponse'),
      },
    },
    handler: async (request: FastifyRequest, _reply: FastifyReply): Promise<LeaguePlanListResponse> => {
      const logger = request.contextLogger;
      logger.debug({ action: 'plansRoute.list.enter' }, 'Listing league plans');
      const billing = opts.readBillingConfig();
      return {
        plans: LEAGUE_PLANS.map((plan) => toPlanEntitlementsDto(opts.planEntitlements.forPlan(plan))),
        featureGroups: toPlanFeatureGroupDtos(),
        previewPeriodMonths: PREMIUM_PREVIEW_PERIOD_MONTHS,
        previewPlan: PREVIEW_PLAN,
        paymentsEnabled: billing.paymentsEnabled,
        expansionPrices: billing.expansionPrices,
      };
    },
  });
}
