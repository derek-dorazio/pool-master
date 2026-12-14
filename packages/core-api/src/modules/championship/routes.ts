/**
 * Championship module (#863) — a league's championship across every sport, under
 * /api/v1/leagues/:id/championship. Members of the league read it (root admins bypass).
 */
import { leagueMembershipCache } from '../../core/wiring';
import type { FastifyInstance } from 'fastify';
import { PlanFeature } from '@poolmaster/shared/domain';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
// Registers the named components these routes $ref (#192).
import '@poolmaster/shared/dto';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import { getAppPrisma } from '../../core/prisma-context';
import { PrismaLeagueMembershipRepository } from '../../adapters';
import { leagueFromPath, leagueScope } from '../leagues/permissions';
import { describePlanFeatureGate, requirePlanFeatures } from '../plans/plan-feature-gate';
import type { YearGatedModuleOptions } from '../plans/routes';
import { createChampionshipHandlers } from './handler';
import { createChampionshipCalendarService, createChampionshipService } from './wiring';
import { AccessRole } from '../../plugins/route-access';

const MEMBERS_ONLY = 'Active members of the league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.';

const YEAR_PARAMS = {
  type: 'object',
  required: ['id', 'year'],
  properties: {
    id: { type: 'string', format: 'uuid' },
    year: { type: 'integer', minimum: 2000, maximum: 9999, description: 'The championship year, such as 2026.' },
  },
} as const;

export function championshipModule(fastify: FastifyInstance, opts: YearGatedModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const prisma = getAppPrisma(fastify);
  const membersLeague = leagueScope(new PrismaLeagueMembershipRepository(prisma, leagueMembershipCache), leagueFromPath);
  const handlers = createChampionshipHandlers(createChampionshipService(prisma, fastify.log), createChampionshipCalendarService(prisma, opts.planEntitlements, fastify.log));

  fastify.get('/', {
    schema: {
      tags: ['Championship'],
      summary: 'List championship years',
      description: `Every year the league has a counted contest in, newest first, with the squads in 1st: the champions of a year that is over, the leaders of the current one. Years with no counted contest are left out. ${MEMBERS_ONLY} ${describePlanFeatureGate([PlanFeature.CHAMPIONSHIP, PlanFeature.PAST_YEARS])}`,
      operationId: 'listChampionshipYears',
      response: {
        200: schemaRef('ChampionshipYearListResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: membersLeague },
    preHandler: requirePlanFeatures(opts.planEntitlements, [PlanFeature.CHAMPIONSHIP, PlanFeature.PAST_YEARS]),
    handler: handlers.listChampionshipYears,
  });

  fastify.get('/calendar', {
    schema: {
      tags: ['Championship'],
      summary: 'Get the championship calendar',
      description: `The league's championship years, open and closed, the year it is in now and what still holds each open year open: each sport league's last Season slot of the year still to finish ("closes after the Super Bowl") and its contests not yet final. Every screen that names a championship year reads it from here, never from the calendar (#2021). Also \`offeredYears\`, the years the year pickers offer, which follow the league's plan (PAST_YEARS, CUP_STANDINGS) so no page merges or filters year lists (#3135). Names only years, slots and contest names, so it is not gated by plan. ${MEMBERS_ONLY}`,
      operationId: 'getChampionshipCalendar',
      params: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string', format: 'uuid' } },
      },
      response: {
        200: schemaRef('ChampionshipCalendarResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: membersLeague },
    handler: handlers.getChampionshipCalendar,
  });

  fastify.get('/profiles', {
    schema: {
      tags: ['Championship'],
      summary: 'List championship profiles',
      description: `What the league's championship settings pick from (#2035): every points profile the league can pick (the platform's, then its own custom points when it is on them), each with its places and a preview, and every championship profile with how many of the year's final contests it would count. Also the bounds of custom points. Profiles never change; a save picks one or makes the league's own. ${MEMBERS_ONLY}`,
      operationId: 'listChampionshipProfiles',
      params: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string', format: 'uuid' } },
      },
      querystring: {
        type: 'object',
        required: ['year'],
        properties: {
          year: { type: 'integer', minimum: 2000, maximum: 9999, description: 'The championship year the counts are for: the league\'s current year, as the championship calendar names it.' },
        },
      },
      response: {
        200: schemaRef('ChampionshipProfilesResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: membersLeague },
    handler: handlers.listChampionshipProfiles,
  });

  fastify.get('/:year', {
    schema: {
      tags: ['Championship'],
      summary: 'Get a championship year',
      description: `One year of the league championship: every counted contest of every sport in the championship year (its Season's year, however late it went final), each squad scoring from its best entry with the points it earned at settlement. Standings with the finish matrix, and the medal tiles. A year with no counted contest answers every active squad at 0. ${MEMBERS_ONLY} ${describePlanFeatureGate([PlanFeature.CHAMPIONSHIP], true)}`,
      operationId: 'getChampionship',
      params: YEAR_PARAMS,
      response: {
        200: schemaRef('ChampionshipResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: membersLeague },
    preHandler: requirePlanFeatures(opts.planEntitlements, [PlanFeature.CHAMPIONSHIP], {
      year: { yearOf: (request) => (request.params as { year: number }).year, closedYears: opts.closedYears },
    }),
    handler: handlers.getChampionship,
  });
}
