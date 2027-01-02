/**
 * Contests module — registers contest CRUD routes under /api/v1/leagues/:id/contests
 * and standalone contest routes under /api/v1/contests.
 */

import type { FastifyInstance } from 'fastify';
import { LEADING_CONTESTS_MAX, TOP_STANDINGS_MAX } from '@poolmaster/shared/domain';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { listResponseRef } from '@poolmaster/shared/dto/summary-detail';
import { ContestEntryListResponseSchema, ContestListResponseSchema, MyContestEntryListResponseSchema } from '@poolmaster/shared/dto/contests.dto';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
// Registers ErrorEnvelope and SuccessResponse, which this module's routes $ref (#192).
import '@poolmaster/shared/dto';
import type { ContestRepository, LeagueRepository } from '@poolmaster/shared/db';
import {
  leagueFromPath,
  leagueOfContest,
  leagueScope,
  requireWritableLeague,
  type LeagueScopedModuleOptions,
} from '../leagues/permissions';
import type { ContestEntryStandingService } from './entry-standing';
import type { ContestService } from './service';
import type { EntryReminderSends } from '../notifications/entry-reminder-sends';
import {
  createContestHandlers,
  createCreateContestHandler,
  createGetContestEntryStandingHandler,
  createGetLeaguePlanUsageHandler,
} from './handler';
import type { ContestManagementService } from '../contest-management/service';
import type { PlanModuleOptions } from '../plans/routes';
import { AccessRole } from '../../plugins/route-access';
import { typedRoutes } from '../../core/typed-routes';

export interface ContestsModuleOptions extends PlanModuleOptions, LeagueScopedModuleOptions {
  contestService: ContestService;
  /** Whether a commissioner may send the contest's entry reminder now (#4109). */
  entryReminderSends: Pick<EntryReminderSends, 'offerOf'>;
  contestManagementService: ContestManagementService;
  /** The league a route's path names, for the inactive-league refusal. */
  leagues: Pick<LeagueRepository, 'findById'>;
}

export function contestsModule(fastify: FastifyInstance, opts: ContestsModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);
  const routes = typedRoutes(fastify);

  const { leagueMemberships: membershipRepo, contestService, contestManagementService } = opts;
  // Every write here is refused in an inactive league (#2692).
  const writableLeague = requireWritableLeague(opts.leagues, leagueFromPath);
  const handlers = createContestHandlers(contestService, opts.entryReminderSends);
  const createContest = createCreateContestHandler(contestService, contestManagementService, opts.entryReminderSends);
  const getLeaguePlanUsage = createGetLeaguePlanUsageHandler(contestService, contestManagementService, opts.planEntitlements);

  // --- League-scoped contest routes (under /api/v1/leagues/:id/contests) ---
  // Note: These are registered under the leagues prefix, so :id = leagueId

  routes.get('/', {
    schema: {
      tags: ['Contests'],
      summary: "List a league's current contests",
      description:
        "DRAFT, OPEN and ACTIVE contests, less any DRAFT that can never open: one with an event COMPLETED or CANCELLED, and one closing at its event's start once an event has started. A DRAFT with no events yet is listed, and so is a bracket starting after round 1 or a squares DRAFT with its game until its event finishes, since those close at their round or game. DRAFT contests are listed for the league's commissioners only. Active members of the league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.",
      operationId: 'listCurrentContests',
      response: {
        200: listResponseRef(ContestListResponseSchema),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: handlers.listCurrentContests,
  });

  routes.get('/home', {
    schema: {
      tags: ['Contests'],
      summary: 'Get the contests League Home shows',
      description:
        `Purpose: a league's current contests as League Home shows them, its only screen: the few it leads with, and every other. Returns: \`ContestSummaryDto\` rows in two lists, \`leading\` (live contests, then those taking entries, soonest closing first, at most ${String(LEADING_CONTESTS_MAX)}) and \`others\` (the rest, in the order of \`listCurrentContests\`), each contest in exactly one. Which contests are current, and who is shown one in Set up, is as \`listCurrentContests\` says. No place or total of a live contest is on it. Read it again at \`checkAgainAt\`. Detail: \`getContest\`. Don't use for: a list of every current contest (use \`listCurrentContests\`), a live contest's standings (use \`getContestTopStandings\`), or the viewer's own entries (use \`listMyContestEntries\`). Loads: what \`listCurrentContests\` loads, and nothing more. Active members of the league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.`,
      operationId: 'getLeagueHomeContests',
      response: {
        200: schemaRef('LeagueHomeContestsResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: handlers.getLeagueHomeContests,
  });

  routes.get('/my-entries', {
    schema: {
      tags: ['Contests'],
      summary: "List the requester's entries in a league's current contests",
      description:
        "One read for what League Home, the Contests page and My team show of the requester's entries, however many contests are current. Active members of the league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.",
      operationId: 'listMyContestEntries',
      response: {
        200: listResponseRef(MyContestEntryListResponseSchema),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: handlers.listMyEntries,
  });

  routes.post('/', {
    queryCeiling: {
      statements: 28,
      why: 'A create reads the slot set from three owners (the event slots, their Season slots, and the setups that list them, #3993), once to judge the setup before the write and once for the contest it answers with, and the caller\'s membership when it was not read lately (#1438): '
        + 'a fixed number of statements however many events the contest covers, held by the scaling case; this number is a whole-Season roster contest on an event of several slots with the membership read. '
        + 'The contest\'s own rules row and scoring row are each written by their own writer before the contest (#4044), so its write is three calls.',
    },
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
        403: {
          ...schemaRef('ErrorEnvelope'),
          description: 'No access to the league, or PLAN_SPORTS_LEAGUE_LIMIT_REACHED — the league\'s contests of the new contest\'s season already use its plan\'s sports leagues a year, and this event is in another sports league (#947); its `details`, a `PlanLimitRefusalDetails`, offer SEE_PLANS.',
        },
        404: {
          ...schemaRef('ErrorEnvelope'),
          description: 'The league or the template does not exist, or SPORT_EVENT_NOT_FOUND for an event that does not.',
        },
        409: {
          ...schemaRef('ErrorEnvelope'),
          description: 'The event cannot take this contest now. SPORT_EVENT_NOT_RELEASED, SPORT_EVENT_FIELD_NOT_LOADED. The cutoff, one code per kind: CONTEST_FIRST_GAME_STARTED (the event has started) or CONTEST_SQUARES_GAME_STARTED (the squares game has kicked off). The games of the event a pick\'em or survivor contest starts on: CONTEST_EVENT_HAS_NO_GAMES (a later round\'s games and teams come from the feed and the results, so only the event it starts on is asked), or CONTEST_EVENT_SPREAD_MISSING (a pick\'em pool against the spread on a week with a game lacking its spread). CONTEST_ALREADY_RUNNING — the league already runs a contest of the same contest type and preset (template) on exactly the slots this one would cover (a squares contest, on the same Game), checked under the league\'s row lock (#3460, #3468): a league runs one contest per format and preset on them, and a second is run in another league. Set up links to it beside its contest type (CreateContestSetUpTypeDto.existingContestId). CONTEST_SAME_FORMAT_RUNNING — the league runs a contest of the same contest type from another preset on those slots that confirmedSameFormatContestIds does not name (#3468): the start\'s sameFormatRunning on the set-up answer (CreateContestSetUpStartDto) lists them for the warning. Budget rules the event cannot run. CONTEST_EVENT_NOT_PRICED — the event\'s golfers have no prices, so there is no salary cap. CONTEST_BUDGET_UNFILLABLE — the cheapest golfers for every roster place cost more than the cap. CONTEST_SEASON_TEAMS_NOT_VALUED — a whole-Season tiered or budget contest whose first covered slot\'s set does not give every Season team a tier or a price, or gives one to a team that is not one of the Season\'s (#3075); the league\'s offerings leave such a contest out.',
        },
        422: {
          ...schemaRef('ErrorEnvelope'),
          description: 'The format or template cannot make this contest. The format, which follows from the contest type: CONTEST_FORMAT_NOT_ALLOWED (the event does not allow it). CONTEST_SPREAD_NOT_OFFERED: a pick\'em pool against the spread from a template whose setup offers no spread (#792, #2016). The coverage: CONTEST_COVERAGE_NO_LISTED_SLOT (the events hold none of the slots the template lists), CONTEST_COVERAGE_SLOT_NOT_CHOSEN (a one-slot template lists several of them and no `startingSlotId` chooses one), CONTEST_COVERAGE_SLOT_NOT_COVERABLE (`startingSlotId` is not a listed slot of the events). The configuration: CONTEST_RULES_CONTEST_TYPE_MISMATCH (rules of another contest type than the contest\'s), CONTEST_TIER_FIELD_OUT_OF_RANGE, CONTEST_BUDGET_FIELD_OUT_OF_RANGE (counted scores above the roster size), CONTEST_CONFIGURATION_INVALID (template missing, inactive, or for another contest type), or CONTEST_CONFIG_TEMPLATE_LEAGUE_MISMATCH (the template is one sport league\'s own preset and the event belongs to another league; a template with no sport league is offered for every league of its sport).',
        },
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    preHandler: writableLeague,
    handler: createContest,
  });

  routes.get('/plan-usage', {
    schema: {
      tags: ['Contests'],
      summary: 'Show what a league uses of its plan\'s caps',
      description:
        'What the league uses of its plan\'s caps now (#972), for the commissioner Plan page: the different sports leagues of each championship year not yet closed, drafts included, and every contest still taking entries with its entries, drafts included, as the entry cap counts them; the fullest open contest and the most it uses of each cap; and, for each other plan, what moving there would stop and hide and whether this viewer may pick it (#3134): a root admin any plan, a commissioner one offered now. The page shows these answers and works none of them out. Loads: each open contest\'s name, its covered slots and events for whether it still takes entries, and its entries as a count; no entry, pick, game or round. Don\'t use for listing contests (`listCurrentContests`) or one contest\'s cap and expansions (`getContestExpansion`). Commissioners of the league only (root admins bypass).',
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
  /** Whether a commissioner may send the contest's entry reminder now (#4109). */
  entryReminderSends: Pick<EntryReminderSends, 'offerOf'>;
  /** One entry's row opened on a leaderboard. */
  entryStandings: ContestEntryStandingService;
  /** The contest a route's path names: its league is the route's access scope. */
  contests: Pick<ContestRepository, 'findRowById'>;
  leagues: Pick<LeagueRepository, 'findById'>;
}

export function contestsByIdModule(fastify: FastifyInstance, opts: ContestsByIdModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);
  // The typed form (#4085): a `list...` route here answers only a `listResponse` envelope.
  const routes = typedRoutes(fastify);

  const { leagueMemberships: membershipRepo, contestService, contests: contestRepo } = opts;
  const handlers = createContestHandlers(contestService, opts.entryReminderSends);
  // The league that owns the contest in the path (Sage Pass 3, #193): its members read, its
  // commissioner changes contest state; every route declares which (#3161). It comes from the
  // contest's own row, all a leaderboard poll answered from its kept board reads of it (#2089).
  const contestLeague = leagueScope(membershipRepo, leagueOfContest(contestRepo));
  // Every write here is refused in an inactive league (#2692).
  const writableContestLeague = requireWritableLeague(opts.leagues, leagueOfContest(contestRepo));

  // --- Contest CRUD ---
  routes.get('/:contestId', {
    schema: {
      tags: ['Contests'],
      summary: 'Get a contest by ID',
      description:
        'Returns detailed contest information by contest ID for league, entry, and history surfaces that already know the contest identifier, with the ids of the requester\'s own entries in it (#1197), and for a commissioner whether they may send its entry reminder now (`entryReminder`, #4109). Don\'t use for: checking on a timer whether it changed (`getContestStatus`). Active members of the contest\'s league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.',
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

  routes.get('/:contestId/status', {
    schema: {
      tags: ['Contests'],
      summary: 'Check whether a contest has changed',
      description:
        'Purpose: whether the contest an open contest page shows has changed, and when to check again, for its members and commissioners. Returns: the contest\'s status, lock, first start, draw time and last change, and `checkAgainAt`, when the server wants to be asked next (null: no more). No event, no covered slot, no entry, and nothing about the viewer. Don\'t use for: loading the page. Use `getContest`. Its status and last change are current; its lock, first start and draw can be up to 30 seconds old. A contest still in Set up is a 404 to anyone but its league\'s commissioners, as on `getContest`. Active members of the contest\'s league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.',
      operationId: 'getContestStatus',
      response: {
        200: schemaRef('ContestStatusResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    handler: handlers.getContestStatus,
  });

  routes.get('/:contestId/entries', {
    schema: {
      tags: ['Contests'],
      summary: 'List who has entered a contest',
      // What follows the lines `listResponse` writes: order, which entries, access.
      description:
        'The requester\'s own team\'s entries first, then entry-number order. Another team\'s entry is listed once it has been submitted for one of the contest\'s slots; drafts are listed only to their own team. In a contest whose members make no picks (a random draw), joining is entering, so every entry is listed. The only pick it reads is the viewer\'s own entries\' one pick on the slot the contest\'s pages open on, in a contest with one pick a slot (`currentPick`). The viewer\'s own entries also say whether their picks are in on that slot (`currentSlotStatus`). Active members of the contest\'s league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.',
      operationId: 'listContestEntries',
      response: {
        200: listResponseRef(ContestEntryListResponseSchema),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    handler: handlers.listEntries,
  });

  routes.get('/:contestId/entries/:entryId', {
    schema: {
      tags: ['Contests'],
      summary: 'Get contest entry detail',
      description:
        'Purpose: one entry whole, for the entry\'s own page and for each of the viewer\'s own entries on the contest page. Returns: `ContestEntryDetailDto`: the entry\'s list row, and its status on each covered slot, tiebreaker, pick count, picks and spend. Its own team sees every pick and its tiebreaker; anyone else sees the picks of events whose picks are revealed, and the tiebreaker once the event it is guessed for is one, so neither before then. Another team\'s entry that has not entered, which `listContestEntries` leaves out, answers 404 CONTEST_ENTRY_NOT_FOUND, except a lineup once one of its contest\'s events has its picks revealed, which the selection room then lists whatever its status. Don\'t use for: a list page (use `listContestEntries`), or scores (use `getContestLeaderboard`). Active members of the contest\'s league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.',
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

  routes.get('/:contestId/leaderboard', {
    schema: {
      tags: ['Contests'],
      summary: 'Get contest leaderboard',
      description:
        'Purpose: the leaderboard of a contest that picks a lineup (tiered, budget, random draw, Clutch Card), on the contest page once its picks are revealed. Returns: `ContestLeaderboardResponse`: one `ContestEntryStandingSummaryDto` an entry, best total first, with every event the contest covers, how many picks count, and the round one event is on (`sportEventId`, else the latest revealed). Don\'t use for: an entry\'s picks and scores (use `getContestEntryStanding`), who has entered before the picks are revealed (use `listContestEntries`), or a bracket, pick\'em or survivor contest (use `getBracketLeaderboard`, `getPickEmLeaderboard`, `getSurvivorLeaderboard`). While the contest is live its totals follow its events\' scores; a finished event counts as its settlement saved it, and a COMPLETED contest\'s totals are the ones saved at its own, so a later score correction does not change them. Read it again at `checkAgainAt`. Active members of the contest\'s league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.',
      operationId: 'getContestLeaderboard',
      querystring: schemaRef('ContestLeaderboardQuery'),
      response: {
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        200: schemaRef('ContestLeaderboardResponse'),
        400: schemaRef('ErrorEnvelope'),
        404: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_NOT_FOUND, or CONTEST_EVENT_NOT_IN_CONTEST (the asked-for event is not one the contest covers).',
        },
        409: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_LEADERBOARD_PICKS_HIDDEN (no event\'s picks are revealed yet, or not the asked-for one\'s).',
        },
        422: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_FORMAT_MISMATCH (a prediction contest: a bracket, a pick\'em pool and a survivor pool have their own leaderboards, getBracketLeaderboard, getPickEmLeaderboard and getSurvivorLeaderboard) or CONTEST_LEADERBOARD_SCORING_MISMATCH (its scoring definition scores no participant).',
        },
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    handler: handlers.getLeaderboard,
  });

  routes.get('/:contestId/top-standings', {
    schema: {
      tags: ['Contests'],
      summary: "Get the top of a contest's leaderboard, with the viewer's own entries",
      description:
        `Purpose: what League Home shows of a live contest it leads with, whatever the contest type. Returns: the first ${String(TOP_STANDINGS_MAX)} rows of the contest's leaderboard and each of the viewer's own entries below them, in the leaderboard's order, each with its place and total as the leaderboard shows them. Nothing is worked out for it: the rows are cut from the leaderboard the server already keeps. A contest whose board ranks no entries (squares) answers \`ranksEntries\` false and no rows. Read it again at \`checkAgainAt\`. Don't use for: a leaderboard (use \`getContestLeaderboard\`, \`getBracketLeaderboard\`, \`getPickEmLeaderboard\` or \`getSurvivorLeaderboard\`), or one entry opened (use \`getContestEntryStanding\`). Loads: beside the kept leaderboard, the viewer's own membership row, to mark their entries. Active members of the contest's league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.`,
      operationId: 'getContestTopStandings',
      response: {
        200: schemaRef('ContestTopStandingsResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_LEADERBOARD_PICKS_HIDDEN (no picks are revealed yet).',
        },
        422: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_LEADERBOARD_SCORING_MISMATCH (its scoring definition scores no participant).',
        },
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    handler: handlers.getTopStandings,
  });

  routes.get('/:contestId/leaderboard/entries/:entryId', {
    schema: {
      tags: ['Contests'],
      summary: 'Open one entry\'s row on a contest\'s leaderboard',
      description:
        'Purpose: one entry\'s row opened on a leaderboard, whatever the contest type, in the covered slot on screen. Returns: `ContestEntryStandingDetailDto`: the entry\'s place and total in the contest, its place and total in the slot, and its scored picks there. Don\'t use for: a leaderboard\'s rows (use `getContestLeaderboard`, `getBracketLeaderboard`, `getPickEmLeaderboard` or `getSurvivorLeaderboard`), or picks on a pick screen (use `getContestEntry`, `getGamePicks`). Loads: while the slot is in play, nothing beyond the leaderboard the server already keeps; once it has settled, this entry\'s saved results and no other entry\'s, with the result lines of its own picks\' participants as a child join, because the expanded row shows how each pick scored, and in a tiered or budget contest those picks\' tiers or prices. A settled lineup of a knockout event also reads who played and won each of the event\'s matches, and its teams\' names and seeds, with no score: a bye, a team that is out, an upset\'s bonus and an opponent\'s name follow from them. The row\'s place and total are always the contest\'s: saved once the contest has completed, off the kept leaderboard until then. Who sees what: a lineup or a bracket is opened by anyone once the picks are revealed; a pick\'em or survivor pick is its own team\'s until its game has kicked off, and left out of the answer for anyone else. A squares contest has no rows to open: its grid is its leaderboard. Active members of the contest\'s league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.',
      operationId: 'getContestEntryStanding',
      querystring: schemaRef('ContestEntryStandingQuery'),
      response: {
        200: schemaRef('ContestEntryStandingDetailDto'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_NOT_FOUND, CONTEST_ENTRY_NOT_FOUND (no such entry in the contest, or it has no row because it never submitted) or CONTEST_SLOT_NOT_IN_CONTEST (the slot is not one the contest covers).',
        },
        409: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_LEADERBOARD_PICKS_HIDDEN (the slot\'s picks are not revealed yet, or no event plays it).',
        },
        422: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_FORMAT_MISMATCH (a squares contest: its grid is its leaderboard) or CONTEST_LEADERBOARD_SCORING_MISMATCH (the contest\'s scoring definition scores no participant).',
        },
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    handler: createGetContestEntryStandingHandler(opts.entryStandings),
  });

  routes.get('/:contestId/bracket-leaderboard', {
    schema: {
      tags: ['Contests'],
      summary: 'Get a bracket contest leaderboard',
      description:
        'Returns a bracket contest\'s leaderboard (#721): each entry that submitted its bracket, with its points so far (a correct pick earns its round\'s value plus any upset bonus, under the contest\'s knockout round points), the most it can still reach (its points plus the round value of every pick whose team is still in), its pick to win the final, and its place. A row is a `ContestEntryStandingSummaryDto`, with no other pick: `getContestEntryStanding` opens one entry\'s bracket. `checkAgainAt` says when to read the board again, 30 seconds on while the contest is live. Entries level on points are ordered, once the final is played, by how close their tiebreaker was to the final\'s total points; entries still level share a place. Available once the event has started and picks are revealed. Once the contest is COMPLETED, points and places come from the standings frozen at settlement, so a later result correction does not change a settled place. Active members of the contest\'s league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.',
      operationId: 'getBracketLeaderboard',
      querystring: schemaRef('PredictionLeaderboardQuery'),
      response: {
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        200: schemaRef('BracketLeaderboardResponse'),
        400: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_LEADERBOARD_PICKS_HIDDEN (the event has not started).',
        },
        422: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_FORMAT_MISMATCH (not a bracket contest) or CONTEST_LEADERBOARD_SCORING_MISMATCH (its scoring is not knockout round points).',
        },
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    handler: handlers.getBracketLeaderboard,
  });

  routes.get('/:contestId/pick-em-leaderboard', {
    schema: {
      tags: ['Contests'],
      summary: 'Get a pick\'em contest leaderboard',
      description:
        'Returns a pick\'em contest\'s season leaderboard (#717): each entry that submitted at least one week, with its season total and place, how many of its picks have come true, and how many are winning in games being played. A row is a `ContestEntryStandingSummaryDto`, with no pick and no week of its own: `getContestEntryStanding` opens one entry in one of the `weeks` the board lists. `checkAgainAt` says when to read the board again, 30 seconds on while the contest is live. A correct pick earns 1 point straight up, or its confidence value in a confidence pool; a pick on a lost game, a tie or a cancelled game earns nothing, and a week still in draft at its first kickoff scores nothing. Entries level on a week\'s points are ordered, once the week\'s last game is played, by how close their tiebreaker was to that game\'s total points; entries still level share the place. A week under way is scored live from its played games. Once a week settles, its points and places are frozen; a later result correction changes nothing. Once the contest is COMPLETED, the season totals and places come from the standings frozen at settlement. Active members of the contest\'s league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.',
      operationId: 'getPickEmLeaderboard',
      querystring: schemaRef('WeeklyLeaderboardQuery'),
      response: {
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        200: schemaRef('PickEmLeaderboardResponse'),
        400: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
        422: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_FORMAT_MISMATCH (not a pick\'em contest).',
        },
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    handler: handlers.getPickEmLeaderboard,
  });

  routes.get('/:contestId/survivor-leaderboard', {
    schema: {
      tags: ['Contests'],
      summary: 'Get a survivor contest leaderboard',
      description:
        'Returns a survivor contest\'s leaderboard (#719): each entry that submitted at least one week, whether it is still in or the week that put it out, and its weeks survived. An entry picks one team a week, each team once a season; it survives the week when that team wins or its game is cancelled, and goes out after a loss, a tie, or a week not submitted by its first kickoff. A cancelled week counts for nothing. Entries still in come first, then by weeks survived; entries out in the same week share a place. A row is a `ContestEntryStandingSummaryDto`: whether the entry is in, the lives it has left, and its pick in the week being played from that game\'s kickoff. `getContestEntryStanding` opens one entry in one of the `weeks` the board lists. `checkAgainAt` says when to read the board again, 30 seconds on while the contest is live. Read live from the results; once the contest is COMPLETED, the places come from the standings frozen at settlement. Active members of the contest\'s league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.',
      operationId: 'getSurvivorLeaderboard',
      querystring: schemaRef('WeeklyLeaderboardQuery'),
      response: {
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        200: schemaRef('SurvivorLeaderboardResponse'),
        400: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
        422: {
          ...schemaRef('ErrorEnvelope'),
          description: 'CONTEST_FORMAT_MISMATCH (not a survivor contest).',
        },
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    handler: handlers.getSurvivorLeaderboard,
  });

  routes.post('/:contestId/entries/me', {
    schema: {
      tags: ['Contests'],
      summary: 'Create the current user contest entry',
      description:
        'Creates a new contest entry for the authenticated user. This route never returns an existing entry; clients should use the GET entry endpoints to inspect current entry state before or after creation. Entries change only while the contest is OPEN and before its event\'s scheduled start: 409 CONTEST_ENTRY_LOCKED otherwise. Acting for the caller\'s squad needs an ACTIVE league membership, which always comes with an ACTIVE squad membership: 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise. 409 CONTEST_ENTRY_LIMIT_REACHED when the squad holds the contest\'s most entries per squad, and 409 CONTEST_FULL when the contest holds its league plan\'s entries per contest (#947), drafts included; entries already in stay and stay editable. 404 SQUAD_NOT_FOUND when a root admin deleted the caller\'s team while the entry was on its way in (#3532). 409 CONTEST_ENTRY_DEFAULT_NAME_TAKEN when another of the team\'s entries was renamed to the name the new one would take.',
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

  routes.delete('/:contestId/entries/:entryId', {
    schema: {
      tags: ['Contests'],
      summary: 'Withdraw one of the current user\'s team\'s contest entries',
      description:
        'Withdraws the named entry of the authenticated user\'s team, with its picks, boxes and predictions, until the contest\'s entry cutoff, for every contest type (#2673): the contest is OPEN, undrawn, and its first covered game has not started; 409 CONTEST_ENTRY_LOCKED after that. A team holding several entries withdraws only the one named. 404 CONTEST_ENTRY_NOT_FOUND for an entry that is not one of the team\'s. `canWithdraw` on the contest read gives the same answer. Acting for the caller\'s squad needs an ACTIVE league membership, which always comes with an ACTIVE squad membership: 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise.',
      operationId: 'withdrawContestEntry',
      response: {
        200: schemaRef('ContestEntryDeletionResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    preHandler: writableContestLeague,
    handler: handlers.withdrawEntry,
  });

  routes.patch('/:contestId/entries/:entryId', {
    schema: {
      tags: ['Contests'],
      summary: 'Update a contest entry',
      description:
        'Updates mutable contest-entry fields such as name and tiebreaker prediction while the contest is OPEN and its event has not reached its scheduled start (409 CONTEST_ENTRY_LOCKED otherwise). Acting for the caller\'s squad needs an ACTIVE league membership, which always comes with an ACTIVE squad membership: 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise. A tiebreaker guess is refused with 409 CONTEST_TIEBREAKER_NOT_TAKEN on a contest with no tiebreaker, 409 CONTEST_TIEBREAKER_MISSING for a null, since a guess is changed and never cleared (#4323), and 422 CONTEST_TIEBREAKER_OUT_OF_RANGE outside the contest\'s tiebreaker range (`tiebreaker` on the contest read). 409 CONTEST_ENTRY_NAME_DUPLICATE for a name another of the team\'s entries has. Those refusals name the refused property in their `details`: EntryNameRefusalDetails (`name`) and EntryTiebreakerRefusalDetails (`tiebreakerValue`). Active members of the contest\'s league only (root admins bypass): 401 AUTH_SESSION_REQUIRED with no session, 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise, before an inactive league\'s 409 LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE.',
      operationId: 'updateContestEntry',
      body: schemaRef('UpdateContestEntryRequest'),
      response: {
        200: schemaRef('ContestEntryResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
        422: schemaRef('ErrorEnvelope'),
      },
    },
    // League members only, then the read-only gate (#2692), so a caller from another league is told
    // they are not a member before anything about this one; the service then authorizes on the entry's team.
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    preHandler: writableContestLeague,
    handler: handlers.updateEntry,
  });

  routes.delete('/:contestId', {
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
