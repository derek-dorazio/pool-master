/**
 * Cups module (#841, #2036) — a league's cups, under /api/v1/leagues/:id/cups. Members of the
 * league read them (root admins bypass); cups crown on their own, by job, so no route crowns one.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { PlanFeature } from '@poolmaster/shared/domain';
import type { ListCupsQuery } from '@poolmaster/shared/dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
// Registers the named components these routes $ref (#192).
import '@poolmaster/shared/dto';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import { getAppPrisma } from '../../core/prisma-context';
import { PrismaCupRepository, PrismaLeagueMembershipRepository } from '../../adapters';
import { leagueFromPath, requireMemberOfLeague } from '../leagues/permissions';
import { describePlanFeatureGate, requirePlanFeatures } from '../plans/plan-feature-gate';
import type { YearGatedModuleOptions } from '../plans/routes';
import { createCupHandlers } from './handler';
import { createCupService } from './wiring';

const MEMBERS_ONLY = 'Active members of the league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.';

export function cupsModule(fastify: FastifyInstance, opts: YearGatedModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const prisma = getAppPrisma(fastify);
  const membershipRepo = new PrismaLeagueMembershipRepository(prisma);
  const membersOnly = requireMemberOfLeague(membershipRepo, leagueFromPath);
  const cups = new PrismaCupRepository(prisma);
  // A cup read by id is a read of its Season's year: a closed one needs PAST_YEARS (#961). A cup
  // that is not there reads no year, and the handler answers 404.
  const withStandings = requirePlanFeatures(opts.planEntitlements, [PlanFeature.CUP_STANDINGS], {
    year: {
      yearOf: async (request: FastifyRequest) => (await cups.findById((request.params as { cupId: string }).cupId))?.championshipYear,
      closedYears: opts.closedYears,
    },
  });
  const handlers = createCupHandlers(createCupService(prisma, fastify.log, opts.planEntitlements));

  fastify.get('/', {
    schema: {
      tags: ['Cups'],
      summary: 'List a season\'s cups',
      description:
        `The league's cups of one season, by sports league and then cup (a Season Cup first): one per sport league Season and cup definition with a contest it counts (drafts left out), each with its standings and its contests. Standings are worked out from the contests' frozen places: a squad scores from its best entry on the league's points profile. A cup shows once \`isShown\`. ${MEMBERS_ONLY} ${describePlanFeatureGate([PlanFeature.CUP_STANDINGS], true)}`,
      operationId: 'listCups',
      querystring: schemaRef('ListCupsQuery'),
      response: {
        200: schemaRef('CupListResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    preHandler: [membersOnly, requirePlanFeatures(opts.planEntitlements, [PlanFeature.CUP_STANDINGS], {
      year: { yearOf: (request) => (request.query as ListCupsQuery).championshipYear, closedYears: opts.closedYears },
    })],
    handler: handlers.listCups,
  });

  fastify.get('/seasons', {
    schema: {
      tags: ['Cups'],
      summary: 'List the seasons with cups',
      description: `The seasons in which the league has a contest a cup lists (drafts left out), newest first: with the championship's years, the years the Championships page offers. ${MEMBERS_ONLY} ${describePlanFeatureGate([PlanFeature.CUP_STANDINGS, PlanFeature.PAST_YEARS])}`,
      operationId: 'listCupSeasons',
      response: {
        200: schemaRef('CupSeasonListResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    preHandler: [membersOnly, requirePlanFeatures(opts.planEntitlements, [PlanFeature.CUP_STANDINGS, PlanFeature.PAST_YEARS])],
    handler: handlers.listCupSeasons,
  });

  fastify.get('/:cupId', {
    schema: {
      tags: ['Cups'],
      summary: 'Get a cup',
      description: `One cup with its standings and contests: the Points race. 404 CUP_NOT_FOUND for a cup that is not the league's. ${MEMBERS_ONLY} ${describePlanFeatureGate([PlanFeature.CUP_STANDINGS], true)}`,
      operationId: 'getCup',
      response: {
        200: schemaRef('CupResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    preHandler: [membersOnly, withStandings],
    handler: handlers.getCup,
  });

  fastify.get('/:cupId/projection', {
    schema: {
      tags: ['Cups'],
      summary: 'Project a cup from its live contests',
      description: `An open cup's standings if every live contest it counts ended now: each scores from its leaderboard's places as they stand, on top of the contests already counted. A live contest whose picks are not revealed yet, or a squares contest, ranks nobody. Nothing is stored. 409 CUP_CROWNED for a crowned cup, whose standings are final; 404 CUP_NOT_FOUND for a cup that is not the league's. ${MEMBERS_ONLY} ${describePlanFeatureGate([PlanFeature.CUP_STANDINGS], true)}`,
      operationId: 'getCupProjection',
      response: {
        200: schemaRef('CupProjectionResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
      },
    },
    preHandler: [membersOnly, withStandings],
    handler: handlers.getCupProjection,
  });

  fastify.get('/:cupId/squads/:squadId', {
    schema: {
      tags: ['Cups'],
      summary: 'Get a squad\'s cup points',
      description: `One squad's points in one of the league's cups, counted contest by counted contest, in the order they went final, with the cup's id and name. 404 CUP_NOT_FOUND for a cup that is not the league's, SQUAD_NOT_FOUND for a squad that is not the league's. ${MEMBERS_ONLY} ${describePlanFeatureGate([PlanFeature.CUP_STANDINGS], true)}`,
      operationId: 'getCupSquadPoints',
      response: {
        200: schemaRef('CupSquadPointsResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    preHandler: [membersOnly, withStandings],
    handler: handlers.getCupSquadPoints,
  });
}
