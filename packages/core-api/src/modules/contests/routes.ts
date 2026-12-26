/**
 * Contests module — registers contest CRUD routes under /api/v1/leagues/:id/contests
 * and standalone contest routes under /api/v1/contests.
 */

import type { FastifyInstance } from 'fastify';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
// Registers the named components these routes $ref (#192).
import '@poolmaster/shared/dto/contests.dto';
// Registers ErrorEnvelope and SuccessResponse, which this module's routes $ref (#192).
import '@poolmaster/shared/dto';
import type { ContestRepository, LeagueRepository } from '@poolmaster/shared/db';
import {
  leagueFromPath,
  leagueOfContest,
  leagueOfContestRow,
  leagueScope,
  requireWritableLeague,
  type LeagueScopedModuleOptions,
} from '../leagues/permissions';
import type { ContestService } from './service';
import {
  createContestHandlers,
  createCreateContestHandler,
  createGetLeaguePlanUsageHandler,
  createListSportLeaguesUsedHandler,
} from './handler';
import type { ContestManagementService } from '../contest-management/service';
import type { PlanModuleOptions } from '../plans/routes';
import { AccessRole } from '../../plugins/route-access';

export interface ContestsModuleOptions extends PlanModuleOptions, LeagueScopedModuleOptions {
  contestService: ContestService;
  contestManagementService: ContestManagementService;
  /** The league a route's path names, for the inactive-league refusal. */
  leagues: Pick<LeagueRepository, 'findById'>;
}

export function contestsModule(fastify: FastifyInstance, opts: ContestsModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const { leagueMemberships: membershipRepo, contestService, contestManagementService } = opts;
  // Every write here is refused in an inactive league (#2692).
  const writableLeague = requireWritableLeague(opts.leagues, leagueFromPath);
  const handlers = createContestHandlers(contestService);
  const createContest = createCreateContestHandler(contestService, contestManagementService);
  const listSportLeaguesUsed = createListSportLeaguesUsedHandler(contestManagementService);
  const getLeaguePlanUsage = createGetLeaguePlanUsageHandler(contestService, contestManagementService, opts.planEntitlements);

  // --- League-scoped contest routes (under /api/v1/leagues/:id/contests) ---
  // Note: These are registered under the leagues prefix, so :id = leagueId

  fastify.get('/', {
    schema: {
      tags: ['Contests'],
      summary: 'List contests for a league',
      description:
        "Returns the league's current contests: DRAFT, OPEN and ACTIVE, less any DRAFT that can never open: one with an event COMPLETED or CANCELLED, and one closing at its event's start once an event has started. A DRAFT with no events yet is listed, and so is a bracket starting after round 1 or a squares DRAFT with its game until its event finishes, since those close at their round or game. DRAFT contests are listed for the league's commissioners only. With `finishedYear`, returns instead the COMPLETED contests of that championship year (its Season's year, however late it went final), newest first; `listContestFinishedYears` names the years. A single contest is `getContest`. Each contest carries its count of entries that submitted at least one event and its sport events' names and starts, so a list needs no per-event reads. Active members of the league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.",
      operationId: 'listContests',
      querystring: schemaRef('ListContestsQuery'),
      response: {
        200: schemaRef('ContestListResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: handlers.listContests,
  });

  fastify.get('/finished-years', {
    schema: {
      tags: ['Contests'],
      summary: 'List the years a league has finished contests in',
      description:
        'Each championship year the league has a COMPLETED contest in (its Season\'s year), newest first: the years `listContests` takes as `finishedYear`. Active members of the league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.',
      operationId: 'listContestFinishedYears',
      response: {
        200: schemaRef('ContestFinishedYearsResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: handlers.listFinishedYears,
  });

  fastify.get('/my-entries', {
    schema: {
      tags: ['Contests'],
      summary: "List the requester's entries in a league's current contests",
      description:
        "The requester's own squad's entries, drafts included, in each of the league's OPEN and ACTIVE contests, each with its status in every event of its contest and without its picks (#1197), and the place of each entry an ACTIVE contest's leaderboard ranks, read from the stored board the leaderboard answers from (#1565): one read for what league home, the Contests page and My team show, however many contests are current. Empty without an active squad in the league. Active members of the league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.",
      operationId: 'listMyContestEntries',
      response: {
        200: schemaRef('MyContestEntriesResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: handlers.listMyEntries,
  });

  fastify.post('/', {
    schema: {
      tags: ['Contests'],
      summary: 'Create a new contest in a league',
      description:
        'The one way a contest is created, always from a template (#2014): the template seeds the configuration, and `configuration` replaces its rules. A request naming no template is refused with 400 CONTEST_CONFIGURATION_REQUIRED — there is no platform default. The contest covers the template\'s listed slots among its events\' Season slots, as the template\'s coverage mode allows, fixed at creation: `startingSlotId` chooses the slot a one-slot or from-slot template starts at. A template that names a sport league (that league\'s own preset) makes contests only for that league\'s events: 422 CONTEST_CONFIG_TEMPLATE_LEAGUE_MISMATCH otherwise. Commissioners of the league only.',
      operationId: 'createContest',
      body: schemaRef('CreateContestRequest'),
      response: {
        201: schemaRef('ContestResponse'),
        400: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_CONFIGURATION_REQUIRED when no `templateId` is supplied; otherwise a request that does not match the schema.',
        },
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        409: {
          ...schemaRef('ErrorEnvelope'),
          description: 'PLAN_SPORTS_LEAGUE_LIMIT_REACHED — the league\'s contests of the new contest\'s season already use its plan\'s sports leagues a year, and this event is in another sports league (#947). CONTEST_ALREADY_RUNNING — the league already runs a contest of the same contest type and preset (template) on exactly the slots this one would cover (a squares contest, on the same Game), checked under the league\'s row lock (#3460, #3468): a league runs one contest per format and preset on them, and a second is run in another league. The league\'s offering names it (ContestOfferingDto.existingContestId). CONTEST_SAME_FORMAT_RUNNING — the league runs a contest of the same contest type from another preset on those slots that confirmedSameFormatContestIds does not name (#3468): the offering\'s sameFormatRunning lists them for the warning. Budget rules the event cannot run. CONTEST_EVENT_NOT_PRICED — the event\'s golfers have no prices, so there is no salary cap. CONTEST_BUDGET_UNFILLABLE — the cheapest golfers for every roster place cost more than the cap. CONTEST_SEASON_TEAMS_NOT_VALUED — a whole-Season tiered or budget contest whose first covered slot\'s set does not give every Season team a tier or a price, or gives one to a team that is not one of the Season\'s (#3075); the league\'s offerings leave such a contest out.',
        },
        422: {
          ...schemaRef('ErrorEnvelope'),
          description: 'The event, format or template cannot make this contest. The event: SPORT_EVENT_NOT_FOUND, SPORT_EVENT_NOT_RELEASED, SPORT_EVENT_FIELD_NOT_LOADED. The cutoff, one code per kind: CONTEST_FIRST_GAME_STARTED (the event has started) or CONTEST_SQUARES_GAME_STARTED (the squares game has kicked off). The format, which follows from the contest type: CONTEST_FORMAT_NOT_ALLOWED (the event does not allow it). The games of the event a pick\'em or survivor contest starts on: CONTEST_EVENT_HAS_NO_GAMES (a later round\'s games and teams come from the feed and the results, so only the event it starts on is asked), or CONTEST_EVENT_SPREAD_MISSING (a pick\'em pool against the spread on a week with a game lacking its spread). CONTEST_SPREAD_NOT_OFFERED: a pick\'em pool against the spread from a template whose setup offers no spread (#792, #2016). The coverage: CONTEST_COVERAGE_NO_LISTED_SLOT (the events hold none of the slots the template lists), CONTEST_COVERAGE_SLOT_NOT_CHOSEN (a one-slot template lists several of them and no `startingSlotId` chooses one), CONTEST_COVERAGE_SLOT_NOT_COVERABLE (`startingSlotId` is not a listed slot of the events). The configuration: CONTEST_RULES_CONTEST_TYPE_MISMATCH (rules of another contest type than the contest\'s), CONTEST_TIER_FIELD_OUT_OF_RANGE, CONTEST_BUDGET_FIELD_OUT_OF_RANGE (counted scores above the roster size), CONTEST_CONFIGURATION_INVALID (template missing, inactive, or for another contest type), or CONTEST_CONFIG_TEMPLATE_LEAGUE_MISMATCH (the template is one sport league\'s own preset and the event belongs to another league; a template with no sport league is offered for every league of its sport).',
        },
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    preHandler: writableLeague,
    handler: createContest,
  });

  fastify.get('/sports-leagues-used', {
    schema: {
      tags: ['Contests'],
      summary: 'List the sports leagues a league\'s contests use in a championship year',
      description:
        'The different sports leagues of the league\'s contests of one championship year, drafts included (#947): what the plan\'s sports leagues a year counts. Given the sports leagues a page offers, it also says which a new contest that year would put over the cap, so Create contest and Start lock those offerings on this answer. Commissioners of the league only.',
      operationId: 'listSportLeaguesUsed',
      querystring: schemaRef('ListSportLeaguesUsedQuery'),
      response: {
        200: schemaRef('SportLeaguesUsedResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: listSportLeaguesUsed,
  });

  fastify.get('/plan-usage', {
    schema: {
      tags: ['Contests'],
      summary: 'Show what a league uses of its plan\'s caps',
      description:
        'What the league uses of its plan\'s caps now (#972), for the commissioner Plan page: the different sports leagues of each championship year not yet closed, drafts included, and every contest still taking entries with its entries, drafts included, as the entry cap counts them; the fullest open contest and the most it uses of each cap; and, for each other plan, what moving there would stop and hide and whether this viewer may pick it (#3134): a root admin any plan, a commissioner one offered now. The page shows these answers and works none of them out. Commissioners of the league only (root admins bypass).',
      operationId: 'getLeaguePlanUsage',
      response: {
        200: schemaRef('LeaguePlanUsageResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: getLeaguePlanUsage,
  });
}

/**
 * Standalone contest routes — registered at /api/v1/contests for
 * operations that use contestId rather than leagueId.
 */
export interface ContestsByIdModuleOptions extends LeagueScopedModuleOptions {
  contestService: ContestService;
  /** The contest a route's path names: its league is the route's access scope. */
  contests: ContestRepository;
  leagues: Pick<LeagueRepository, 'findById'>;
}

export function contestsByIdModule(fastify: FastifyInstance, opts: ContestsByIdModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const { leagueMemberships: membershipRepo, contestService, contests: contestRepo } = opts;
  const handlers = createContestHandlers(contestService);
  // The league that owns the contest in the path (Sage Pass 3, #193): its members read, its
  // commissioner changes contest state; every route declares which (#3161).
  const contestLeague = leagueScope(membershipRepo, leagueOfContest(contestRepo));
  // Every write here is refused in an inactive league (#2692).
  const writableContestLeague = requireWritableLeague(opts.leagues, leagueOfContest(contestRepo));
  // #2089 — the same league for a leaderboard, which is answered from its kept board: the
  // league comes from the contest's own row, the one read the service needs while the board is
  // current, so a poll reads nothing more of the contest.
  const leaderboardLeague = leagueScope(membershipRepo, leagueOfContestRow(contestRepo));

  // --- Contest CRUD ---
  fastify.get('/:contestId', {
    schema: {
      tags: ['Contests'],
      summary: 'Get a contest by ID',
      description:
        'Returns detailed contest information by contest ID for league, entry, and history surfaces that already know the contest identifier, with its entries counted and the ids of the requester\'s own entries in it (#1197). Active members of the contest\'s league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.',
      operationId: 'getContest',
      response: {
        200: schemaRef('ContestResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    handler: handlers.getContest,
  });

  fastify.get('/:contestId/entries', {
    schema: {
      tags: ['Contests'],
      summary: 'List contest entries',
      description:
        'Lists the contest\'s entries, the requester\'s own team\'s first. Another team\'s entry is listed once it has been submitted for one of the contest\'s events; drafts are listed only to their own team. Active members of the contest\'s league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise. Don\'t use for: one entry with its picks (getContestEntry).',
      operationId: 'listContestEntries',
      response: {
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        200: schemaRef('ContestEntryListResponse'),
        400: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    handler: handlers.listEntries,
  });

  fastify.get('/:contestId/entries/:entryId', {
    schema: {
      tags: ['Contests'],
      summary: 'Get contest entry detail',
      description:
        'Returns a contest entry plus its picked participants. Scores are exposed by the contest leaderboard endpoint rather than copied onto picks. Active members of the contest\'s league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise. Don\'t use for: the contest\'s entries (listContestEntries), or scores (the contest\'s leaderboard).',
      operationId: 'getContestEntry',
      response: {
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        200: schemaRef('ContestEntryDetailResponse'),
        400: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    handler: handlers.getEntry,
  });

  fastify.get('/:contestId/leaderboard', {
    schema: {
      tags: ['Contests'],
      summary: 'Get contest leaderboard',
      description:
        'Returns the member-facing leaderboard for a contest, as the cross-sport ContestLeaderboardResponse. Each entry carries its contest total and rank, its score and place in each of the contest\'s events whose picks are revealed (#713), and its picks in one shown event: `sportEventId`, else the latest revealed event. While an event is live, its entry standings are computed from the event\'s standings and joined to entry picks in memory, so picks remain pointers into `participants` (the shown event\'s own field rows). Once an event completes, its entries\' scores, ranks and pick counts come from the standings frozen when it settled, and once the contest is COMPLETED its totals come from the standings frozen at settlement, so a later score correction does not change a settled result; the event field still shows current scores. `scoringDefinitionId` names the scoring definition the leaderboard was ranked by; render scores and rounds through it. Active members of the contest\'s league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.',
      operationId: 'getContestLeaderboard',
      querystring: schemaRef('ContestLeaderboardQuery'),
      response: {
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        200: schemaRef('ContestLeaderboardResponse'),
        400: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_FORMAT_MISMATCH (a prediction contest: a bracket, a pick\'em pool and a survivor pool have their own leaderboards, getBracketLeaderboard, getPickEmLeaderboard and getSurvivorLeaderboard), CONTEST_EVENT_NOT_IN_CONTEST (the asked-for event is not one the contest covers), CONTEST_LEADERBOARD_PICKS_HIDDEN (no event\'s picks are revealed yet, or not the asked-for one\'s) or CONTEST_LEADERBOARD_SCORING_MISMATCH (its scoring definition scores no participant).',
        },
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: leaderboardLeague },
    handler: handlers.getLeaderboard,
  });

  fastify.get('/:contestId/bracket-leaderboard', {
    schema: {
      tags: ['Contests'],
      summary: 'Get a bracket contest leaderboard',
      description:
        'Returns a bracket contest\'s leaderboard (#721): each entry that submitted its bracket, with its points so far (a correct pick earns its round\'s value plus any upset bonus, under the contest\'s knockout round points), the most it can still reach (its points plus the round value of every pick whose team is still in), and its place. Entries level on points are ordered, once the final is played, by how close their tiebreaker was to the final\'s total points; entries still level share a place. Available once the event has started and picks are revealed. Once the contest is COMPLETED, points and places come from the standings frozen at settlement, so a later result correction does not change a settled place. Active members of the contest\'s league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.',
      operationId: 'getBracketLeaderboard',
      querystring: schemaRef('PredictionLeaderboardQuery'),
      response: {
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        200: schemaRef('BracketLeaderboardResponse'),
        400: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_FORMAT_MISMATCH (not a bracket contest), CONTEST_LEADERBOARD_PICKS_HIDDEN (the event has not started) or CONTEST_LEADERBOARD_SCORING_MISMATCH (its scoring is not knockout round points).',
        },
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: leaderboardLeague },
    handler: handlers.getBracketLeaderboard,
  });

  fastify.get('/:contestId/pick-em-leaderboard', {
    schema: {
      tags: ['Contests'],
      summary: 'Get a pick\'em contest leaderboard',
      description:
        'Returns a pick\'em contest\'s season leaderboard (#717): each entry that submitted at least one week, with its season total and, for each week, its points and place. A correct pick earns 1 point straight up, or its confidence value in a confidence pool; a pick on a lost game, a tie or a cancelled game earns nothing, and a week still in draft at its first kickoff scores nothing. Entries level on a week\'s points are ordered, once the week\'s last game is played, by how close their tiebreaker was to that game\'s total points; entries still level share the place. A week under way is scored live from its played games. Once a week settles, its points and places are frozen and its first-place entries are its winners; a later result correction changes nothing. Once the contest is COMPLETED, the season totals and places come from the standings frozen at settlement. Active members of the contest\'s league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.',
      operationId: 'getPickEmLeaderboard',
      querystring: schemaRef('PredictionLeaderboardQuery'),
      response: {
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        200: schemaRef('PickEmLeaderboardResponse'),
        400: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_FORMAT_MISMATCH (not a pick\'em contest).',
        },
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: leaderboardLeague },
    handler: handlers.getPickEmLeaderboard,
  });

  fastify.get('/:contestId/survivor-leaderboard', {
    schema: {
      tags: ['Contests'],
      summary: 'Get a survivor contest leaderboard',
      description:
        'Returns a survivor contest\'s leaderboard (#719): each entry that submitted at least one week, whether it is still in or the week that put it out, and its weeks survived. An entry picks one team a week, each team once a season; it survives the week when that team wins or its game is cancelled, and goes out after a loss, a tie, or a week not submitted by its first kickoff. A cancelled week counts for nothing. Entries still in come first, then by weeks survived; entries out in the same week share a place. Each week shows the entry\'s outcome and, once its game has kicked off, the team it picked. Read live from the results; once the contest is COMPLETED, the places come from the standings frozen at settlement. Active members of the contest\'s league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.',
      operationId: 'getSurvivorLeaderboard',
      querystring: schemaRef('PredictionLeaderboardQuery'),
      response: {
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        200: schemaRef('SurvivorLeaderboardResponse'),
        400: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_FORMAT_MISMATCH (not a survivor contest).',
        },
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: leaderboardLeague },
    handler: handlers.getSurvivorLeaderboard,
  });

  fastify.post('/:contestId/entries/me', {
    schema: {
      tags: ['Contests'],
      summary: 'Create the current user contest entry',
      description:
        'Creates a new contest entry for the authenticated user. This route never returns an existing entry; clients should use the GET entry endpoints to inspect current entry state before or after creation. Entries change only while the contest is OPEN and before its event\'s scheduled start: 400 CONTEST_ENTRY_LOCKED otherwise. Acting for the caller\'s squad needs an ACTIVE league membership, which always comes with an ACTIVE squad membership: 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise. 409 CONTEST_ENTRY_LIMIT_REACHED when the squad holds the contest\'s most entries per squad, and 409 CONTEST_FULL when the contest holds its league plan\'s entries per contest (#947), drafts included; entries already in stay and stay editable. 404 SQUAD_NOT_FOUND when a root admin deleted the caller\'s team while the entry was on its way in (#3532).',
      operationId: 'enterContest',
      response: {
        201: schemaRef('ContestEntryResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    preHandler: writableContestLeague,
    handler: handlers.createMyEntry,
  });

  fastify.delete('/:contestId/entries/:entryId', {
    schema: {
      tags: ['Contests'],
      summary: 'Withdraw one of the current user\'s team\'s contest entries',
      description:
        'Withdraws the named entry of the authenticated user\'s team, with its picks, boxes and predictions, until the contest\'s entry cutoff, for every contest type (#2673): the contest is OPEN, undrawn, and its first covered game has not started; 400 CONTEST_ENTRY_LOCKED after that. A team holding several entries withdraws only the one named. 404 CONTEST_ENTRY_NOT_FOUND for an entry that is not one of the team\'s. `canWithdraw` on the contest read gives the same answer. Acting for the caller\'s squad needs an ACTIVE league membership, which always comes with an ACTIVE squad membership: 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.',
      operationId: 'withdrawContestEntry',
      response: {
        200: schemaRef('ContestEntryDeletionResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    preHandler: writableContestLeague,
    handler: handlers.withdrawEntry,
  });

  fastify.patch('/:contestId/entries/:entryId', {
    schema: {
      tags: ['Contests'],
      summary: 'Update a contest entry',
      description:
        'Updates mutable contest-entry fields such as name and tiebreaker prediction while the contest is OPEN and its event has not reached its scheduled start (400 CONTEST_ENTRY_LOCKED otherwise). Acting for the caller\'s squad needs an ACTIVE league membership, which always comes with an ACTIVE squad membership: 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise. A tiebreaker guess is refused with 400 CONTEST_TIEBREAKER_NOT_TAKEN on a contest with no tiebreaker, and 422 CONTEST_TIEBREAKER_OUT_OF_RANGE outside the contest\'s tiebreaker range (`tiebreaker` on the contest read). Active members of the contest\'s league only (root admins bypass): 401 AUTH_SESSION_REQUIRED with no session, 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise, before an inactive league\'s 400 LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE.',
      operationId: 'updateContestEntry',
      body: schemaRef('UpdateContestEntryRequest'),
      response: {
        200: schemaRef('ContestEntryResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        422: schemaRef('ErrorEnvelope'),
      },
    },
    // League members only, then the read-only gate (#2692), so a caller from another league is told
    // they are not a member before anything about this one; the service then authorizes on the entry's team.
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    preHandler: writableContestLeague,
    handler: handlers.updateEntry,
  });

  fastify.delete('/:contestId', {
    schema: {
      tags: ['Contests'],
      summary: 'Delete a contest',
      description:
        'Deletes the target contest when the contest is still DRAFT. Commissioners of the contest\'s league only (root admins bypass): 403 LEAGUE_PERMISSION_DENIED for a member who is not a commissioner, LEAGUE_MEMBERSHIP_REQUIRED for a non-member.',
      operationId: 'deleteContest',
      response: {
        200: schemaRef('SuccessResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: contestLeague },
    preHandler: writableContestLeague,
    handler: handlers.deleteContest,
  });
}
