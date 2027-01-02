/**
 * Championship module (#863) — a league's championship across every sport, under
 * /api/v1/leagues/:id/championship. Members of the league read it (root admins bypass).
 */
import type { FastifyInstance } from 'fastify';
import { PlanFeature } from '@poolmaster/shared/domain';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
// Registers the named components these routes $ref (#192).
import '@poolmaster/shared/dto';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import { leagueFromPath, leagueScope, type LeagueScopedModuleOptions } from '../leagues/permissions';
import { describePlanFeatureGate, requirePlanFeatures } from '../plans/plan-feature-gate';
import type { YearGatedModuleOptions } from '../plans/routes';
import { createChampionshipHandlers } from './handler';
import type { ChampionshipCalendarService } from './calendar-service';
import type { ChampionshipService } from './service';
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

export interface ChampionshipModuleOptions extends YearGatedModuleOptions, LeagueScopedModuleOptions {
  championshipService: ChampionshipService;
  championshipCalendarService: ChampionshipCalendarService;
}

export function championshipModule(fastify: FastifyInstance, opts: ChampionshipModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const membersLeague = leagueScope(opts.leagueMemberships, leagueFromPath);
  const handlers = createChampionshipHandlers(opts.championshipService, opts.championshipCalendarService);

  fastify.get('/calendar', {
    schema: {
      tags: ['Championship'],
      summary: 'Get the championship calendar',
      description: `The league's championship years, open and closed, the year it is in now and what still holds each open year open: each sport league's last Season slot of the year still to finish ("closes after the Super Bowl") and its contests not yet final, a contest in Set up (DRAFT) among them only for the league's commissioners and root admins. A page that shows the league's years, or what holds one open, reads them from here, never from the clock (#2021). The year pickers list every year here: one the league's plan leaves out opens on the plan notice (#4114). Names only years, slots and contest names, so it is not gated by plan. Don't use for: a page that only names the current year (\`getCurrentChampionshipYear\`). ${MEMBERS_ONLY}`,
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

  fastify.get('/current-year', {
    schema: {
      tags: ['Championship'],
      summary: 'Get the current championship year',
      description: `The championship year the league is in now, and nothing else (#3979): the Championship settings page names it. The same year \`getChampionshipCalendar\` answers as its \`currentYear\`, never the clock's. A year alone, so it is not gated by plan. Don't use for: the league's other years, which are closed, or what holds one open (\`getChampionshipCalendar\`). ${MEMBERS_ONLY}`,
      operationId: 'getCurrentChampionshipYear',
      params: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string', format: 'uuid' } },
      },
      response: {
        200: schemaRef('CurrentChampionshipYearResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: membersLeague },
    handler: handlers.getCurrentChampionshipYear,
  });

  fastify.get('/profiles', {
    schema: {
      tags: ['Championship'],
      summary: 'List championship profiles',
      description: `What the league's championship settings pick from (#2035): every platform points profile, each with its places and a preview, the points the league is on now as \`currentPoints\` (one of those profiles, or its own custom points), and every championship profile with how many of the year's final contests it would count. Also the bounds of custom points. Profiles never change; a save picks one or makes the league's own. ${MEMBERS_ONLY}`,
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
      description: `One year of the league championship: every counted contest of every sport in the championship year (its Season's year, however late it went final), each squad scoring from its best entry with the points it earned at settlement. Standings with the finish matrix, and the medal tiles. The standings are never paged, so every squad on the podium is in them, however many share a place. A year with no counted contest answers every active squad at 0. ${MEMBERS_ONLY} ${describePlanFeatureGate([PlanFeature.CHAMPIONSHIP], true)}`,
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
