/**
 * Cups module (#841, #2036) — a league's cups, under /api/v1/leagues/:id/cups. Members of the
 * league read them (root admins bypass); cups crown on their own, by job, so no route crowns one.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { CupStatus, PlanFeature } from '@poolmaster/shared/domain';
import type { ListCupsQuery } from '@poolmaster/shared/dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
// Registers the named components these routes $ref (#192).
import '@poolmaster/shared/dto';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import type { CrownedCupReader, CupRepository } from '@poolmaster/shared/db';
import { leagueFromPath, leagueScope, type LeagueScopedModuleOptions } from '../leagues/permissions';
import { describePlanFeatureGate, requirePlanFeatures } from '../plans/plan-feature-gate';
import type { YearGatedModuleOptions } from '../plans/routes';
import { createCupHandlers } from './handler';
import type { CupService } from './service';
import { AccessRole } from '../../plugins/route-access';

const MEMBERS_ONLY = 'Active members of the league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.';

export interface CupsModuleOptions extends YearGatedModuleOptions, LeagueScopedModuleOptions {
  cupService: CupService;
  /** The cup a route's path names, read once for its plan gate and its handler. */
  cups: Pick<CupRepository, 'findById'>;
  /** The year of the crowned cup a route's path names, which its plan gate reads. */
  crownedCups: Pick<CrownedCupReader, 'findYearOf'>;
}

export function cupsModule(fastify: FastifyInstance, opts: CupsModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const membersLeague = leagueScope(opts.leagueMemberships, leagueFromPath);
  const { cups, crownedCups } = opts;
  // A cup read by id is a read of its Season's year: a closed one needs PAST_YEARS (#961). An open
  // cup's year is never closed (a year closes only once its cups are crowned), so it names none, and
  // neither does a cup that is not there, which the handler answers 404. The handler reads the
  // same row, so an open cup's gate costs it nothing; only a crowned cup is asked its year.
  const withStandings = requirePlanFeatures(opts.planEntitlements, [PlanFeature.CUP_STANDINGS], {
    year: {
      yearOf: async (request: FastifyRequest) => {
        const { cupId } = request.params as { cupId: string };
        return (await cups.findById(cupId))?.status === CupStatus.CROWNED ? crownedCups.findYearOf(cupId) : null;
      },
      closedYears: opts.closedYears,
    },
  });
  const handlers = createCupHandlers(opts.cupService);

  fastify.get('/', {
    schema: {
      tags: ['Cups'],
      summary: 'List a season\'s cups',
      description:
        `The league's cups of one season, by sports league and then cup (a Season Cup first): one per sport league Season and cup definition with a contest it counts (drafts left out), each with its standings and its contests. An open cup's standings are worked out from its contests' frozen places: a squad scores from its best entry on the league's points profile. A crowned cup answers the standings and contests its crowning saved, with \`contestId\` null for a contest that is gone. The standings are never paged, so every squad on the podium is in them, however many share a place. A cup shows once \`isShown\`. ${MEMBERS_ONLY} ${describePlanFeatureGate([PlanFeature.CUP_STANDINGS], true)}`,
      operationId: 'listCups',
      querystring: schemaRef('ListCupsQuery'),
      response: {
        200: schemaRef('CupListResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: membersLeague },
    preHandler: requirePlanFeatures(opts.planEntitlements, [PlanFeature.CUP_STANDINGS], {
      year: { yearOf: (request) => (request.query as ListCupsQuery).championshipYear, closedYears: opts.closedYears },
    }),
    handler: handlers.listCups,
  });

  fastify.get('/:cupId/projection', {
    schema: {
      tags: ['Cups'],
      summary: 'Project a cup from its live contests',
      description: `An open cup's standings if every live contest it counts ended now: each scores from its leaderboard's places as they stand, on top of the contests already counted. A live contest whose picks are not revealed yet, or a squares contest, ranks nobody. Nothing is stored. Purpose: a viewer asks for it with a click, while the cup's \`isProjectionOffered\` says so; \`asOf\` states when it was worked out. Don't use for: a cup's standings (listCups), loading a page, or anything on a timer, because each answer builds every live contest's leaderboard. 409 CUP_CROWNED for a crowned cup, whose standings are final; 404 CUP_NOT_FOUND for a cup that is not the league's. ${MEMBERS_ONLY} ${describePlanFeatureGate([PlanFeature.CUP_STANDINGS], true)}`,
      operationId: 'getCupProjection',
      response: {
        200: schemaRef('CupProjectionResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: membersLeague },
    preHandler: withStandings,
    handler: handlers.getCupProjection,
  });

  fastify.get('/:cupId/squads/:squadId', {
    schema: {
      tags: ['Cups'],
      summary: 'Get a squad\'s cup points',
      description: `One squad's points in one of the league's cups, counted contest by counted contest, in the order they went final, with the cup's id and name. An open cup's are scored now; a crowned cup's are the points its crowning saved. 404 CUP_NOT_FOUND for a cup that is not the league's, SQUAD_NOT_FOUND for a squad that is not the league's. ${MEMBERS_ONLY} ${describePlanFeatureGate([PlanFeature.CUP_STANDINGS], true)}`,
      operationId: 'getCupSquadPoints',
      response: {
        200: schemaRef('CupSquadPointsResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: membersLeague },
    preHandler: withStandings,
    handler: handlers.getCupSquadPoints,
  });
}
