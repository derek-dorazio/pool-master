/**
 * History module (#837) — what happened in a league's past, under /api/v1/leagues/:id/history.
 * Members of the league read it (root admins bypass).
 */
import type { FastifyInstance } from 'fastify';
import { PlanFeature } from '@poolmaster/shared/domain';
import type { GetSquadYearQuery } from '@poolmaster/shared/dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
// Registers the named components these routes $ref (#192).
import '@poolmaster/shared/dto';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import { leagueFromPath, leagueScope, type LeagueScopedModuleOptions } from '../leagues/permissions';
import { createHistoryHandlers } from './handler';
import type { HistoryService } from './service';
import { describePlanFeatureGate, requirePlanFeatures } from '../plans/plan-feature-gate';
import type { YearGatedModuleOptions } from '../plans/routes';
import { AccessRole } from '../../plugins/route-access';

const MEMBERS_ONLY = 'Active members of the league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.';

export interface HistoryModuleOptions extends YearGatedModuleOptions, LeagueScopedModuleOptions {
  historyService: HistoryService;
}

export function historyModule(fastify: FastifyInstance, opts: HistoryModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const membersLeague = leagueScope(opts.leagueMemberships, leagueFromPath);
  const handlers = createHistoryHandlers(opts.historyService, opts.planEntitlements);
  const inPlan = (...features: PlanFeature[]) => requirePlanFeatures(opts.planEntitlements, features);

  fastify.get('/summary', {
    schema: {
      tags: ['History'],
      summary: 'Get the All years summary',
      description: `Every year the league has a counted championship contest or a cup in, newest first: the championship's champions (its leaders for the current year) and each cup of that season with its champions (its leaders while open). Tiles for the most championships won (years over only) and the most cups won (crowned cups only), ties naming every squad. ${MEMBERS_ONLY} ${describePlanFeatureGate([PlanFeature.ALL_TIME_SUMMARY])}`,
      operationId: 'getHistorySummary',
      response: {
        200: schemaRef('HistorySummaryResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: membersLeague },
    preHandler: inPlan(PlanFeature.ALL_TIME_SUMMARY),
    handler: handlers.getHistorySummary,
  });

  fastify.get('/trophies', {
    schema: {
      tags: ['History'],
      summary: 'List the perpetual trophies',
      description: `The league's perpetual trophies, worked out on read and never stored: one per contest setup (template) it has run, and for a ONE_SLOT setup per set of slots its contests cover, from its first Season, with a plate per Season naming its winners (1st place squads; for squares, the squad holding the final-score box; none for a contest that went final with nobody placed). A ONE_SLOT contest on a slot that awards no trophy (a week, an early round) earns none; a bracket and a season-long pool always do. ${MEMBERS_ONLY} ${describePlanFeatureGate([PlanFeature.TROPHY_SHELF])}`,
      operationId: 'listPerpetualTrophies',
      response: {
        200: schemaRef('PerpetualTrophyListResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: membersLeague },
    preHandler: inPlan(PlanFeature.TROPHY_SHELF),
    handler: handlers.listPerpetualTrophies,
  });

  fastify.get('/records', {
    schema: {
      tags: ['History'],
      summary: 'List the record book',
      description: `The league's record book, worked out on read from its final contests' finishes, a closed year's as its close saved them, and its championships of years over: most championships, the longest run of championships in consecutive years, most contest wins in a year and of all time, the longest run of contests on the podium, and the biggest field won; then the Hall of Lame (most 2nds, 4ths and last places, the longest drought), unless the league hides it. Each names every holder on a tie and the next best. A contest counts whether or not it counted in the championship; a cancelled one is left out. ${MEMBERS_ONLY} ${describePlanFeatureGate([PlanFeature.RECORD_BOOK])}`,
      operationId: 'listRecords',
      response: {
        200: schemaRef('RecordListResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: membersLeague },
    preHandler: inPlan(PlanFeature.RECORD_BOOK),
    handler: handlers.listRecords,
  });

  fastify.get('/squads/:squadId/years', {
    schema: {
      tags: ['History'],
      summary: 'Get a squad\'s history',
      description: `A squad's whole history for its squad page: its contest medals all time (its championship rows' 1sts, 2nds and 3rds summed over every year), its trophy shelf (league championships finished 1st to 3rd in years that are over, and crowned cups' trophies), every perpetual trophy plate its name is on (newest Season first, as \`listPerpetualTrophies\` names the plates), and its year, as \`getSquadYear\` reads it, for every year the league has a championship or a cup season in, newest first. A league whose plan lacks PAST_YEARS gets only the current year; each year's championship row is null without CHAMPIONSHIP, and its cup rows empty without CUP_STANDINGS. A squad of another league is 404 SQUAD_NOT_FOUND. ${MEMBERS_ONLY} ${describePlanFeatureGate([PlanFeature.TROPHY_SHELF])}`,
      operationId: 'getSquadHistory',
      response: {
        200: schemaRef('SquadHistoryResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: membersLeague },
    preHandler: inPlan(PlanFeature.TROPHY_SHELF),
    handler: handlers.getSquadHistory,
  });

  fastify.get('/squads/:squadId/recurring-contests', {
    schema: {
      tags: ['History'],
      summary: 'Get a squad\'s history in each recurring contest',
      description: `A squad's place, Season by Season, in each contest the league runs again every Season (#1996), for its team page: grouped by sport league, then by recurring contest, the same identity as a perpetual trophy (its template and, for a ONE_SLOT contest, the slots it covers; squares have none). Each lists every Season the league ran it, newest first, with the squad's finish in each of its contests there, or none when the squad did not play; a Season the league did not run it is left out. Only recurring contests with finishes are listed. Worked out on read from the settled finishes. A squad of another league is 404 SQUAD_NOT_FOUND. ${MEMBERS_ONLY} ${describePlanFeatureGate([PlanFeature.TROPHY_SHELF])}`,
      operationId: 'getSquadRecurringContests',
      response: {
        200: schemaRef('SquadRecurringContestsResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: membersLeague },
    preHandler: inPlan(PlanFeature.TROPHY_SHELF),
    handler: handlers.getSquadRecurringContests,
  });

  fastify.get('/squads/:squadId', {
    schema: {
      tags: ['History'],
      summary: 'Get a squad\'s year',
      description: `One squad's year for its squad page: its row of the league championship (place, points, gap to 1st, movement, finish matrix row) and its row of each cup of the season with that year, read through the same services as the Championship and Points race tabs. Its contests are \`listSquadCountedContests\`. The championship row is null while the league's plan lacks CHAMPIONSHIP, and the cup rows empty while it lacks CUP_STANDINGS. A squad of another league is 404 SQUAD_NOT_FOUND. ${MEMBERS_ONLY} ${describePlanFeatureGate([], true)}`,
      operationId: 'getSquadYear',
      querystring: schemaRef('GetSquadYearQuery'),
      response: {
        200: schemaRef('SquadYearResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: membersLeague },
    preHandler: requirePlanFeatures(opts.planEntitlements, [], {
      year: { yearOf: (request) => (request.query as GetSquadYearQuery).year, closedYears: opts.closedYears },
    }),
    handler: handlers.getSquadYear,
  });

  fastify.get('/contest-years', {
    schema: {
      tags: ['History'],
      summary: 'List the years a league has finished contests in',
      description: `Each championship year the league has a completed contest in (its Season's year), newest first: the years a picker of finished contests offers, each listed with \`listYearFinishedContests\` or \`listSquadEnteredContests\`. A closed year answers what its close saved. Don't use for the years a championship is shown for (\`getChampionshipCalendar\`). ${MEMBERS_ONLY}`,
      operationId: 'listContestFinishedYears',
      response: {
        200: schemaRef('ContestFinishedYearsResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: membersLeague },
    handler: handlers.listContestFinishedYears,
  });

  fastify.get('/contests', {
    schema: {
      tags: ['History'],
      summary: 'List a year\'s final contests',
      description: `Every completed contest of the league in the championship year (its Season's year, however late it went final), newest first, with its winners and whether it counted: the Championship page's list. A closed year answers what its close saved. Don't use for a list that shows no winners (\`listYearFinishedContests\`), one squad's contests (\`listSquadCountedContests\`, \`listSquadEnteredContests\`) or League Home's last few days of finals (\`listRecentlyFinalContests\`). No paging: a league finishes a few hundred contests a year at most. ${MEMBERS_ONLY}`,
      operationId: 'listYearContests',
      querystring: schemaRef('ListYearContestsQuery'),
      response: {
        200: schemaRef('ContestResultListResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: membersLeague },
    handler: handlers.listYearContests,
  });

  fastify.get('/finished-contests', {
    schema: {
      tags: ['History'],
      summary: 'List a year\'s finished contests without their winners',
      description: `Every completed contest of the league in the championship year (its Season's year, however late it went final), newest first, named with its sports league, when it went final and its entries: Manage contests' History (#4066). A closed year answers what its close saved, so \`contestId\` is null for a contest that is gone. Don't use for a list that shows who won or whether it counted (\`listYearContests\`), or one squad's contests (\`listSquadEnteredContests\`). No paging: a league finishes a few hundred contests a year at most. ${MEMBERS_ONLY}`,
      operationId: 'listYearFinishedContests',
      querystring: schemaRef('ListYearContestsQuery'),
      response: {
        200: schemaRef('FinishedContestListResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: membersLeague },
    handler: handlers.listYearFinishedContests,
  });

  fastify.get('/squads/:squadId/counted-contests', {
    schema: {
      tags: ['History'],
      summary: 'List a squad\'s counted contests of a year',
      description: `The contests of the championship year that counted in the championship and the squad placed in, newest first, each with its finish; with place, only those it finished in that place, so each list matches the finish matrix. A closed year answers what its close saved. Don't use for a team's Past contests, which list the ones it entered without placing too (\`listSquadEnteredContests\`). A squad of another league is 404 SQUAD_NOT_FOUND. ${MEMBERS_ONLY}`,
      operationId: 'listSquadCountedContests',
      querystring: schemaRef('ListSquadCountedContestsQuery'),
      response: {
        200: schemaRef('ContestResultListResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: membersLeague },
    handler: handlers.listSquadCountedContests,
  });

  fastify.get('/squads/:squadId/entered-contests', {
    schema: {
      tags: ['History'],
      summary: 'List the contests a squad entered in a year',
      description: `The completed contests of the championship year the squad entered, placed or not, counted or not, newest first, each with its finish: My team's Past contests, a year at a time (#1763, #3135). A closed year answers what its close saved. Don't use for the finish matrix (\`listSquadCountedContests\`) or the newest few (\`getSquadLatestContests\`). A squad of another league is 404 SQUAD_NOT_FOUND. ${MEMBERS_ONLY}`,
      operationId: 'listSquadEnteredContests',
      querystring: schemaRef('ListSquadEnteredContestsQuery'),
      response: {
        200: schemaRef('ContestResultListResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: membersLeague },
    handler: handlers.listSquadEnteredContests,
  });

  fastify.get('/squads/:squadId/latest-contests', {
    schema: {
      tags: ['History'],
      summary: 'Get a squad\'s latest past contests',
      description: `A team's newest three past contests, the ones it entered, newest first, each with its finish, and whether All would show more (#1763, #3135): My team's Past contests before All. Early in a year they run back into the year before. All lists a year at a time with \`listSquadEnteredContests\`. A squad of another league is 404 SQUAD_NOT_FOUND. ${MEMBERS_ONLY}`,
      operationId: 'getSquadLatestContests',
      response: {
        200: schemaRef('SquadLatestContestsResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: membersLeague },
    handler: handlers.getSquadLatestContests,
  });

  fastify.get('/recently-final', {
    schema: {
      tags: ['History'],
      summary: 'List the recently final contests',
      description: `The league's contests that went final in the last three days, whatever championship year each counts in, newest first (#1763, #3135): League Home's More contests. With finishOf, each carries that squad's finish. The window is the API's, so a page neither keeps it nor re-filters or re-sorts the answer. ${MEMBERS_ONLY}`,
      operationId: 'listRecentlyFinalContests',
      querystring: schemaRef('ListRecentlyFinalContestsQuery'),
      response: {
        200: schemaRef('ContestResultListResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: membersLeague },
    handler: handlers.listRecentlyFinalContests,
  });
}
