/**
 * Selection module — REST routes for roster-based selection.
 *
 * The route surface serves every roster contest type through its engine (tiered, budget pick
 * and random draw), plus the random draw's one commissioner action, running the draw, and a
 * prediction contest's game picks (#716): reading, saving, clearing and submitting one event's.
 *
 * Path, method, schema refs and wiring only (`docs/LAYERS.md` §2.7). The operations are in
 * `service.ts`, actor resolution and DTO mapping in `handler.ts`, the selection rules in
 * `selection-rules.ts`, the error codes in `selection-errors.ts` (#324).
 */

import type { FastifyInstance } from 'fastify';
// Registers the named components this module's routes $ref (#192).
import '@poolmaster/shared/dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import type { ContestRepository, LeagueRepository } from '@poolmaster/shared/db';
import { leagueOfContest, leagueScope, requireWritableLeague, type LeagueScopedModuleOptions } from '../leagues/permissions';
import { createSelectionHandlers } from './handler';
import { createSquaresHandlers } from './squares-handler';
import type { PredictionService } from './prediction-service';
import type { SelectionService } from './service';
import type { EntryPickChangeService } from './entry-pick-change-service';
import type { SquaresService } from './squares-service';
import { AccessRole } from '../../plugins/route-access';

const contestIdParams = {
  type: 'object',
  required: ['contestId'],
  properties: { contestId: { type: 'string', format: 'uuid' } },
} as const;

/** The error envelope under each status a route declares; one schema object per status. */
function selectionErrorResponses(...statuses: number[]): Record<number, unknown> {
  const responses: Record<number, unknown> = {};
  for (const status of statuses) {
    responses[status] = schemaRef('ErrorEnvelope');
  }
  return responses;
}

/** What saving or submitting a survivor week (#719) answers beyond any game-pick route's refusals. */
const SURVIVOR_PICK_REFUSALS = 'In a survivor contest (#719): 422 PREDICTION_ONE_PICK_REQUIRED unless the week holds exactly one pick; 409 PREDICTION_TEAM_ALREADY_USED for a team the entry picked in another submitted week; 409 PREDICTION_ENTRY_ELIMINATED once the entry is out. On a playoff bracket (#785) each round is a week: the event is submitted once with its first round\'s one pick, each later round holds at most one pick (a new one replaces the entry\'s pick in that round), no team is picked in two rounds, and an entry out in one round picks no later round.';

/** What every game-pick route answers for a contest, event, entry or game it can't serve (#716). */
const GAME_PICK_REFUSALS = '404 CONTEST_NOT_FOUND, CONTEST_SLOT_NOT_IN_CONTEST (a slot that is not one of the contest\'s events\' `entrySlotId`, #2016) or CONTEST_ENTRY_NOT_FOUND; 422 CONTEST_FORMAT_MISMATCH for a roster contest, whose entries pick a lineup through the selection room.';

const selectionPickParams = {
  type: 'object',
  required: ['contestId', 'entryId', 'sportEventParticipantId'],
  properties: {
    contestId: { type: 'string', format: 'uuid' },
    entryId: { type: 'string', format: 'uuid' },
    sportEventParticipantId: { type: 'string', format: 'uuid' },
  },
} as const;

/** What both pick changes refuse, and how. */
/** Who reaches a pick write at all: the gate before the read-only gate and the service's entry check. */
const LEAGUE_MEMBERS_FIRST = 'Active members of the contest\'s league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise, before an inactive league\'s 409 LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE.';

const PICK_CHANGE_REFUSALS = `${LEAGUE_MEMBERS_FIRST} Picks are placed, swapped and unselected only while the contest is OPEN or ACTIVE and the pick's event has not started: 409 CONTEST_ENTRY_LOCKED otherwise, and 422 SELECTION_DEALT_BY_DRAW in a random-draw contest, whose picks the draw deals. Only a member of the entry's squad may change its picks: 403 ENTRY_ACCESS_DENIED otherwise. 404 CONTEST_ENTRY_NOT_FOUND for an entry not in the contest; 422 PARTICIPANT_NOT_IN_EVENT or PARTICIPANT_NOT_SELECTABLE for a field row outside the contest's events. In a contest covering a whole Season (#3075) a pick names its team's row in the first covered slot's field and is kept as the Season's team. A change that leaves a SUBMITTED entry's lineup short, or over a budget contest's cap, sends the entry back to DRAFT for that event; it must be submitted again to count. The answer carries only what changed on the entry (#1259): its picks in the event, its status there and, in a budget contest, its lineup summary.`;

/** An entry slot (#2016): one of the contest's events' `entrySlotId`, the slot its entries pick and submit that event on. */
const contestEntrySlotParams = {
  type: 'object',
  required: ['contestId', 'entryId', 'contestSeasonSlotId'],
  properties: {
    contestId: { type: 'string', format: 'uuid' },
    entryId: { type: 'string', format: 'uuid' },
    contestSeasonSlotId: { type: 'string', format: 'uuid' },
  },
} as const;

/**
 * Both submits' body, declared by its content type: Fastify checks it when one is sent, and lets a
 * submit with nothing to save beside its picks send none.
 */
const SUBMIT_BODY = { content: { 'application/json': { schema: schemaRef('SubmitContestEntryRequest') } } };

const squaresBoxParams = {
  type: 'object',
  required: ['contestId', 'rowIndex', 'columnIndex'],
  properties: {
    contestId: { type: 'string', format: 'uuid' },
    rowIndex: { type: 'integer', minimum: 0, maximum: 9 },
    columnIndex: { type: 'integer', minimum: 0, maximum: 9 },
  },
} as const;

/** What every squares route answers for a contest it can't serve (#711). */
const SQUARES_REFUSALS = '404 CONTEST_NOT_FOUND (a draft is shown only to its commissioners); 422 CONTEST_FORMAT_MISMATCH for a contest that is not squares.';

export interface SelectionsModuleOptions extends LeagueScopedModuleOptions {
  selectionService: SelectionService;
  /** The two pick routes' service (#3973): one pick saved, reading only what the change checks. */
  entryPickChangeService: EntryPickChangeService;
  predictionService: PredictionService;
  squaresService: SquaresService;
  /** The contest a route's path names: its league is the route's access scope. */
  contests: Pick<ContestRepository, 'findRowById'>;
  leagues: Pick<LeagueRepository, 'findById'>;
}

export function selectionsModule(fastify: FastifyInstance, opts: SelectionsModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const handlers = createSelectionHandlers(opts.selectionService, opts.entryPickChangeService, opts.predictionService);
  // #291 — the selection room shows every entry's picks, so reading it needs membership of the
  // contest's league, as every other contest read does.
  const { leagueMemberships: membershipRepo, contests: contestRepo } = opts;
  const contestLeague = leagueScope(membershipRepo, leagueOfContest(contestRepo));
  // Every write here is refused in an inactive league (#2692).
  const writableLeague = requireWritableLeague(opts.leagues, leagueOfContest(contestRepo));

  fastify.get('/:contestId', {
    schema: {
      tags: ['Selections'],
      summary: 'Get current selection state for a contest',
      description:
        'Returns the current selection-room state for one event of the contest (#713): `sportEventId`, else its next event that has not started, else its last; 404 CONTEST_EVENT_NOT_IN_CONTEST for an event the contest does not cover. It includes the event\'s field, its picks, and each listed entry\'s status in it. A budget contest lists the whole field as one group, dearest first, and carries `lineupSummary`: the viewed entry\'s spend against the salary cap. Active members of the contest\'s league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise. A DRAFT contest answers 404 CONTEST_NOT_FOUND to anyone but its league\'s commissioners and root admins. Until the event\'s picks are revealed (the contest is live and the event has started, or a random draw has dealt) `entries` lists another team\'s entry only as listContestEntries does, once it has entered, so never its draft; the pick history carries only the caller\'s own entries, and entryId selects another squad\'s entry only once they are; otherwise it falls back to the caller\'s own. 409 CONTEST_EVENT_REQUIRED for a contest that covers no event. Don\'t use for: a prediction contest\'s games and picks (getGamePicks) or a squares board (getSquaresBoard).',
      operationId: 'getSelectionState',
      params: contestIdParams,
      querystring: schemaRef('SelectionStateQuery'),
      response: {
        200: schemaRef('SelectionStateResponse'),
        ...selectionErrorResponses(401, 403, 404, 409),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    handler: handlers.getSelectionState,
  });

  fastify.put('/:contestId/entries/:entryId/picks/:sportEventParticipantId', {
    schema: {
      tags: ['Selections'],
      summary: 'Select a pick',
      description:
        `Selects one field row for the entry, in the event the row belongs to (#713, #1259). Selecting a row the entry already holds changes nothing. In a tiered contest a pick in a full tier replaces the tier's newest pick. In a budget contest a golfer with no price is refused with 409 PRICE_MISSING, a full roster with 409 ENTRY_COMPLETE, and the salary cap never refuses a pick: an entry may go over it while it rearranges. A withdrawn or otherwise unavailable row is refused with 409 PARTICIPANT_UNAVAILABLE. ${PICK_CHANGE_REFUSALS} Don't use for: a prediction contest's game picks (saveGamePicks) or a squares box (claimSquaresBox).`,
      operationId: 'selectContestPick',
      params: selectionPickParams,
      response: {
        200: schemaRef('SelectionPickResponse'),
        ...selectionErrorResponses(400, 401, 403, 404, 409, 422),
      },
    },
    // League members only, then the read-only gate (#2692), so a caller from another league is told
    // they are not a member before anything about this one; the service then authorizes on the entry's team.
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    preHandler: writableLeague,
    handler: handlers.selectContestPick,
  });

  fastify.delete('/:contestId/entries/:entryId/picks/:sportEventParticipantId', {
    schema: {
      tags: ['Selections'],
      summary: 'Unselect a pick',
      description:
        `Removes one field row from the entry's picks (#1259). Unselecting a row the entry does not hold changes nothing. A golfer who withdrew after being picked can still be removed. ${PICK_CHANGE_REFUSALS} Don't use for: a prediction contest's game picks (saveGamePicks) or a squares box (clearSquaresBox).`,
      operationId: 'unselectContestPick',
      params: selectionPickParams,
      response: {
        200: schemaRef('SelectionPickResponse'),
        ...selectionErrorResponses(400, 401, 403, 404, 409, 422),
      },
    },
    // League members only, then the read-only gate (#2692), so a caller from another league is told
    // they are not a member before anything about this one; the service then authorizes on the entry's team.
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    preHandler: writableLeague,
    handler: handlers.unselectContestPick,
  });

  fastify.post('/:contestId/entries/:entryId/slots/:contestSeasonSlotId/submit', {
    queryCeiling: {
      statements: 34,
      why: 'A submit judges the lineup under the entry\'s lock, answers with the whole refreshed room, and queues the receipt with what it names (the entry\'s team, its event and its owners, less any who opted out); it reads the slot set from three owners (the event slots, their Season slots, and the setups that list them, #3993), the caller\'s membership when it was not read lately (#1438), and four for the name and tiebreaker it carries (whether entries are still open, the contest\'s tiebreaker, and a write of each, #4313): '
        + 'a fixed number of statements however many entries the contest holds, held by the scaling case; this number is a first submit, with a name and a tiebreaker, on an event of several slots with the membership read.',
    },
    schema: {
      tags: ['Selections'],
      summary: 'Submit a contest entry\'s picks for one event',
      description:
        'Submits the caller\'s entry on one entry slot of its contest, its event\'s lineup (#713, by slot since #2016: "submit week 6", "submit your Masters picks") once that event\'s lineup is complete, and returns the refreshed selection state for that event. Each event of an entry starts as DRAFT and counts nowhere (leaderboard, standings, settlement, entry counts) until it is SUBMITTED. The lineup must hold the full roster with exactly each tier\'s picks: 409 ENTRY_LINEUP_INCOMPLETE otherwise. In a budget contest its picks must also cost no more than the salary cap: 409 ENTRY_OVER_BUDGET otherwise, reported only once the lineup is complete. Where the contest has a `tiebreaker`, the entry must have a guess for it, saved before or sent with the submit: 409 CONTEST_TIEBREAKER_MISSING otherwise, reported last (#4323). The entry\'s `entryName` and `tiebreakerValue` may be sent with the submit: omitted means leave as it is, and the call is all or none, so a refusal of either, or of the submit, saves nothing (#4313). Submitting an already submitted event leaves it submitted, and saves a name or tiebreaker sent. 409 CONTEST_ENTRY_NAME_DUPLICATE for a name another of the team\'s entries has; 409 CONTEST_TIEBREAKER_NOT_TAKEN and 422 CONTEST_TIEBREAKER_OUT_OF_RANGE as on updateContestEntry; 409 CONTEST_ENTRY_LOCKED for either once the contest\'s entries have closed. The refusals of the name and the tiebreaker say which property they are about in their `details`: EntryNameRefusalDetails (`entryName`) and EntryTiebreakerRefusalDetails (`tiebreakerValue`). A later pick change that leaves the lineup short or over the cap sends that event back to DRAFT. An event is submitted only while the contest is OPEN or ACTIVE and that event\'s start time has not passed: 409 CONTEST_ENTRY_LOCKED otherwise. 404 CONTEST_SLOT_NOT_IN_CONTEST for a slot that is not one of the contest\'s events\' `entrySlotId` (#2016). Only a member of the entry\'s squad may submit it: 403 ENTRY_ACCESS_DENIED otherwise. ' + LEAGUE_MEMBERS_FIRST,
      operationId: 'submitContestEntry',
      params: contestEntrySlotParams,
      body: SUBMIT_BODY,
      response: {
        200: schemaRef('SelectionStateResponse'),
        ...selectionErrorResponses(400, 401, 403, 404, 409, 422),
      },
    },
    // League members only, then the read-only gate (#2692), so a caller from another league is told
    // they are not a member before anything about this one; the service then authorizes on the entry's team.
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    preHandler: writableLeague,
    handler: handlers.submitContestEntry,
  });

  fastify.get('/:contestId/entries/:entryId/slots/:contestSeasonSlotId/game-picks', {
    schema: {
      tags: ['Selections'],
      summary: 'Get a prediction contest entry\'s game picks for one event',
      description:
        `Returns one event's games, in game-number order and without cancelled games, with the entry's pick on each (#716), for the pick screen of an entry whose picks can still change. Don't use for: showing an entry that is not being picked, such as a finished bracket or another member's. Use \`getContestEntryStanding\`. Active members of the contest's league only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE otherwise. The entry's own squad sees every pick; anyone else sees a pick only once its game is revealed, at that game's kickoff once the contest is live (in a bracket, every pick at the event's start). Another team's entry that has submitted no week, which \`listContestEntries\` leaves out, answers 404 CONTEST_ENTRY_NOT_FOUND. Each game carries its sides (#2016), each with where it plays, the team really playing on it and the team the entry's own picks put there (\`predictedTeam\`): in a bracket (#721) a later game offers the teams the entry picked to win the games before it, paired by seed in a reseeded round. A bracket's picks also carry their outcome (CORRECT, BUSTED or PENDING) and points, and the entry its points, the most it can still reach, and its tiebreaker. Read it again at \`checkAgainAt\`. ${GAME_PICK_REFUSALS}`,
      operationId: 'getGamePicks',
      params: contestEntrySlotParams,
      response: {
        200: schemaRef('GamePicksResponse'),
        ...selectionErrorResponses(400, 401, 403, 404, 409, 422),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    handler: handlers.getGamePicks,
  });

  fastify.put('/:contestId/entries/:entryId/slots/:contestSeasonSlotId/game-picks', {
    schema: {
      tags: ['Selections'],
      summary: 'Save game picks',
      description:
        `Saves the caller's picks on one event's games, all or none, and returns the event's games with the entry's picks (#716). A press on a pick (picks, never a name) and the Save of a submitted entry's name and tiebreaker (no picks) are both this one save (#4313): \`entryName\` and \`tiebreakerValue\` omitted mean leave as it is, and a refusal of any part saves nothing. 409 CONTEST_ENTRY_NAME_DUPLICATE for a name another of the team's entries has; 409 CONTEST_ENTRY_LOCKED for a name once the contest's entries have closed. The refusals of the name and the tiebreaker say which property they are about in their \`details\`: EntryNameRefusalDetails (\`entryName\`) and EntryTiebreakerRefusalDetails (\`tiebreakerValue\`). Each pick names a game and the team picked to win (there are no tie picks, #2016), and replaces the entry's pick on that game. In a bracket (#721) a pick must name a team the entry's picks put in the game (picks earlier in the same request count), and a later pick that no longer follows from them is cleared; the request may also set the event's \`tiebreakerValue\`, the total points of its tiebreaker game, a bracket's final or a week's last game (#717; 409 CONTEST_ENTRY_LOCKED once that game's pick has locked; 409 CONTEST_TIEBREAKER_NOT_TAKEN on a contest with no tiebreaker; 422 CONTEST_TIEBREAKER_OUT_OF_RANGE outside the contest's \`tiebreaker\` range). A bracket's every pick locks at the event's start. Only a member of the entry's squad may save: 403 ENTRY_ACCESS_DENIED otherwise. ${LEAGUE_MEMBERS_FIRST} Refused with 409 CONTEST_ENTRY_LOCKED unless the contest is OPEN or ACTIVE, and once the event's first game has started for a week still in draft (it doesn't count); 404 PREDICTION_GAME_NOT_FOUND for a game not in the event; 409 PREDICTION_GAME_STARTED once a game has kicked off; 422 PREDICTION_TEAM_NOT_IN_GAME for a team the game does not offer the entry; in a bracket a side a play-in feeds is picked as its seat, \`fedSeasonSeatId\` (10h.2f.2): 422 PICK_FED_SIDE_BY_SEAT for the team that came through it, 422 PICK_SEAT_NOT_FED for a seat no play-in of the bracket feeds (and for any seat outside a bracket); 422 PREDICTION_CONFIDENCE_INVALID for a confidence value in a straight-up pool, outside 1 to the week's game count, or, after the first kickoff, leaving a submitted week's values repeated. A pick sent with no \`confidence\` keeps its value; the first pick on a game takes the highest value no other pick of the week holds. A pick sent with a value another unlocked pick holds exchanges the two in the same save, so the answer's games show both. Before the first kickoff, a change that leaves a submitted week's confidence values invalid sends it back to DRAFT, and the answer's \`returnedToDraft\` says so. ${SURVIVOR_PICK_REFUSALS} ${GAME_PICK_REFUSALS}`,
      operationId: 'saveGamePicks',
      params: contestEntrySlotParams,
      body: schemaRef('SaveGamePicksRequest'),
      response: {
        200: schemaRef('SaveGamePicksResponse'),
        ...selectionErrorResponses(400, 401, 403, 404, 409, 422),
      },
    },
    // League members only, then the read-only gate (#2692), so a caller from another league is told
    // they are not a member before anything about this one; the service then authorizes on the entry's team.
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    preHandler: writableLeague,
    handler: handlers.saveGamePicks,
  });

  fastify.post('/:contestId/entries/:entryId/slots/:contestSeasonSlotId/game-picks/submit', {
    schema: {
      tags: ['Selections'],
      summary: 'Submit an entry\'s game picks for one event',
      description:
        `Submits the caller's entry for one event ("submit week 6") and returns the event's games with the entry's picks (#716). Only a submitted event counts. Every game must be picked: 409 PREDICTION_WEEK_INCOMPLETE otherwise. In a confidence pool the values must be 1 to the game count, each used once: 422 PREDICTION_CONFIDENCE_INVALID otherwise. Every event needs its tiebreaker, a bracket's (#721) and a pick'em week's (#717): 409 CONTEST_TIEBREAKER_MISSING otherwise, unless this call sends it. The entry's \`entryName\` and the event's \`tiebreakerValue\` may be sent with the submit: omitted means leave as it is, and the call is all or none, so a refusal of either, or of the submit, saves nothing (#4313). Submitting a submitted event leaves it submitted, and saves a name or tiebreaker sent, as saveGamePicks does. 409 CONTEST_ENTRY_NAME_DUPLICATE for a name another of the team's entries has; 409 CONTEST_ENTRY_LOCKED for a name once the contest's entries have closed, or a tiebreaker once its game's pick has locked; 409 CONTEST_TIEBREAKER_NOT_TAKEN on a contest with no tiebreaker; 422 CONTEST_TIEBREAKER_OUT_OF_RANGE outside its range. The refusals of the name and the tiebreaker say which property they are about in their \`details\`: EntryNameRefusalDetails (\`entryName\`) and EntryTiebreakerRefusalDetails (\`tiebreakerValue\`). Refused with 409 CONTEST_ENTRY_LOCKED unless the contest is OPEN or ACTIVE and the event's first game has not started. Only a member of the entry's team may submit: 403 ENTRY_ACCESS_DENIED otherwise. ${LEAGUE_MEMBERS_FIRST} ${SURVIVOR_PICK_REFUSALS} ${GAME_PICK_REFUSALS}`,
      operationId: 'submitGamePicks',
      params: contestEntrySlotParams,
      body: SUBMIT_BODY,
      response: {
        200: schemaRef('GamePicksResponse'),
        ...selectionErrorResponses(400, 401, 403, 404, 409, 422),
      },
    },
    // League members only, then the read-only gate (#2692), so a caller from another league is told
    // they are not a member before anything about this one; the service then authorizes on the entry's team.
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    preHandler: writableLeague,
    handler: handlers.submitGamePicks,
  });

  fastify.post('/:contestId/draw', {
    schema: {
      tags: ['Selections'],
      summary: 'Run a random draw',
      description:
        'Runs a random-draw contest\'s draw and returns the refreshed selection state. Commissioner of the contest\'s league only (root admins bypass): 403 otherwise. The draw shuffles the event\'s available field (on a seated event, only the teams its seats hold; for a contest covering a whole Season, the Season\'s teams, #2971) and deals it round-robin, so every entry gets the contest\'s picksPerEntry; field members left over are not dealt. Every entry is submitted, entries close (no entering, leaving or renaming), and every entry\'s picks are visible to the league from then on. Final: there is no undo or redraw. The seed and dealt order are kept so the draw can be replayed. 422 CONTEST_NOT_RANDOM_DRAW for another contest type, CONTEST_DRAW_ALREADY_RUN once drawn, CONTEST_DRAW_NOT_OPEN unless the contest is OPEN, CONTEST_EVENT_ALREADY_STARTED once the contest\'s lock has passed (#3078), CONTEST_DRAW_NO_ENTRIES with no entries, CONTEST_DRAW_FIELD_TOO_SMALL when the available field (on a seated event, its seated teams; for a whole-Season contest, the Season\'s teams) cannot deal every entry its picks, CONTEST_DRAW_ENTRIES_CHANGED when an entry came or went while the draw ran (nothing is dealt; run it again).',
      operationId: 'runContestDraw',
      params: contestIdParams,
      response: {
        200: schemaRef('SelectionStateResponse'),
        ...selectionErrorResponses(400, 401, 403, 404, 409, 422),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueOfContest(contestRepo)) },
    preHandler: writableLeague,
    handler: handlers.runContestDraw,
  });

  // --- Squares (#711) ---------------------------------------------------------------

  const squares = createSquaresHandlers(opts.squaresService);

  fastify.get('/:contestId/squares', {
    schema: {
      tags: ['Selections'],
      summary: 'Read a squares contest\'s grid',
      description:
        `The grid of a squares contest (#711): each claimed box and its entry, the digits once drawn, the game with its score at the end of each period and its final result, each scoring moment's winning box (frozen once the contest is Final), and each entry's boxes and wins. Read it again at \`checkAgainAt\`. Any member of the contest's league may read it. ${SQUARES_REFUSALS}`,
      operationId: 'getSquaresBoard',
      params: contestIdParams,
      response: {
        200: schemaRef('SquaresBoardResponse'),
        ...selectionErrorResponses(400, 401, 403, 404, 409, 422),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    handler: squares.getSquaresBoard,
  });

  fastify.put('/:contestId/squares/:rowIndex/:columnIndex', {
    schema: {
      tags: ['Selections'],
      summary: 'Claim a box of a squares grid',
      description:
        `Claims an empty box for an entry and returns the grid. A member claims for their own squad's entry; the commissioner (or a root admin) for any entry: 403 ENTRY_ACCESS_DENIED otherwise. 404 CONTEST_ENTRY_NOT_FOUND for an entry not in the contest. 409 SQUARES_CLAIMING_CLOSED unless the contest is OPEN, its numbers are not drawn and its game has not kicked off; SQUARES_BOX_TAKEN when someone holds the box; SQUARES_BOX_LIMIT_REACHED when the entry holds the contest's box limit. ${SQUARES_REFUSALS}`,
      operationId: 'claimSquaresBox',
      params: squaresBoxParams,
      body: schemaRef('ClaimSquaresBoxRequest'),
      response: {
        200: schemaRef('SquaresBoardResponse'),
        ...selectionErrorResponses(400, 401, 403, 404, 409, 422),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    preHandler: writableLeague,
    handler: squares.claimSquaresBox,
  });

  fastify.delete('/:contestId/squares/:rowIndex/:columnIndex', {
    schema: {
      tags: ['Selections'],
      summary: 'Clear a box of a squares grid',
      description:
        `Clears a claimed box and returns the grid. Its holder's squad may clear it, and the commissioner (or a root admin) any box: 403 ENTRY_ACCESS_DENIED otherwise. 404 SQUARES_BOX_NOT_CLAIMED when nobody holds it. 409 SQUARES_CLAIMING_CLOSED under the same window as claiming. ${SQUARES_REFUSALS}`,
      operationId: 'clearSquaresBox',
      params: squaresBoxParams,
      response: {
        200: schemaRef('SquaresBoardResponse'),
        ...selectionErrorResponses(400, 401, 403, 404, 409, 422),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: contestLeague },
    preHandler: writableLeague,
    handler: squares.clearSquaresBox,
  });

  fastify.post('/:contestId/squares/draw', {
    schema: {
      tags: ['Selections'],
      summary: 'Draw a squares contest\'s numbers',
      description:
        `Draws the digits 0 to 9 along each side of the grid, at random, and returns the grid. Commissioner of the contest's league only (root admins bypass): 403 otherwise. Claiming closes for good; every entry holding a box is submitted, and boxes nobody claimed stay empty. The seed is kept so the draw can be replayed. 409 SQUARES_ALREADY_DRAWN once drawn; SQUARES_DRAW_CLOSED unless the contest is OPEN or live and the game's first period score is not entered. ${SQUARES_REFUSALS}`,
      operationId: 'drawSquaresNumbers',
      params: contestIdParams,
      response: {
        200: schemaRef('SquaresBoardResponse'),
        ...selectionErrorResponses(400, 401, 403, 404, 409, 422),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueOfContest(contestRepo)) },
    preHandler: writableLeague,
    handler: squares.drawSquaresNumbers,
  });
}
