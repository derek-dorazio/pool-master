/**
 * PredictionService (#716): one pick'em entry's week of game picks — saving, clearing,
 * submitting, and what another team sees — against an in-memory world, so each test asserts the
 * stored picks and the week's status rather than the calls that wrote them.
 */
import { NO_BRACKET_SEATS } from '../../support/no-bracket-seats';
import { weekPollsOf } from '../../support/week-polls';
import { AWAY_SIDE, HOME_SIDE, pickSideOf, withHomeAway, homeAwayOf } from '../../support/match-sides';
import { expect } from '@jest/globals';
import type { ContestEntryRoundMatchPredictionWrite } from '@poolmaster/shared/db';
import {
  JobStartedAs,
  CodedError, PicksSubmitRefusal,
  TiebreakerGuessRefusal,
  BackgroundJobType,
  ContestEntryStatus,
  ContestStatus,
  HomeAway,
  MatchStatus,
  SportEventStatus,
  PickEmMode,
  PickOutcome,
  PredictionVoidReason,
  SlotKind,
  ContestEntryMethod,
  ContestType,
  contestEntrySlotStatus,
  type ContestEntry,
  type ContestScoring,
  type SportEventRoundMatchResults,
  TiebreakerKind,
  type ContestTiebreaker,
  type SeasonSlotPoll,
} from '@poolmaster/shared/domain';
import { GameResultsReader } from '../../../packages/core-api/src/modules/events/game-results-reader';
import { ContestService } from '../../../packages/core-api/src/modules/contests/service';
import { PredictionService, type GamePicksView } from '../../../packages/core-api/src/modules/selections/prediction-service';
import type { SubmittedWeek } from '../../../packages/core-api/src/modules/notifications';
import { expectDefined } from '../../support/expect-defined';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { InMemoryGamePicks } from '../../support/in-memory-game-picks';
import { callsLogging, fakeLogger } from '../../support/fake-logger';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import { testDomainEvents } from '../../support/domain-events';
import { inMemoryBackgroundJobs, SYSTEM_START, testCurrentJobStart, calledVia, viaJobHandler, viaMemberRequest } from '../../support/in-memory-background-jobs';
import { entrySlotOfEventInFixture } from '../../support/contest-rows';
import { CORRECT_PICK_SCORING, PICK_EM_ATS_SCORING, PICK_EM_SCORING } from '../../support/scoring-fixtures';
import { PickEmRulesMissingError } from '../../../packages/core-api/src/modules/contests/pick-em-standings';
import { testEventResults } from '../../support/event-results';
import { UNCONTENDED_EVENT_ROWS } from '../../support/in-memory-sport-events';
import { ofKind } from '../../support/slot-kind-definitions';
import { contestTypeDefinitions } from '../../support/contest-type-definitions';

const HOUR = 60 * 60 * 1000;
/** The test's clock starts two hours before the week's first kickoff. */
const NOW = new Date('2026-09-10T20:00:00.000Z');
const at = (offsetHours: number) => new Date(NOW.getTime() + offsetHours * HOUR);
const T0 = new Date('2026-09-01T00:00:00.000Z');

/** The pick'em tiebreaker as the templates seed it: the tiebreaker game's total points, 0 to 999. */
const GAME_TOTAL_TIEBREAKER: ContestTiebreaker = { kind: TiebreakerKind.GAME_TOTAL_POINTS, min: 0, max: 999 };

function setup(options: { mode?: PickEmMode; contestStatus?: ContestStatus; contestType?: ContestType; tiebreaker?: ContestTiebreaker | null; rankedTopN?: number; scoring?: ContestScoring } = {}) {
  const logger = fakeLogger();
  /** When set, the next write decides its change and then fails, as a write the database refuses after the check does. */
  let failNextWrite = false;
  const world = new InMemoryContestWorld();
  const week = new InMemoryGamePicks(world);
  const league = world.addLeague();
  const alice = world.addUser({ email: 'alice@example.com' });
  const bob = world.addUser({ email: 'bob@example.com' });
  const aliceSquad = world.addSquad(league.id, 'Alice FC');
  const bobSquad = world.addSquad(league.id, 'Bob United');
  world.addSquadMember(aliceSquad.id, alice.id);
  world.addSquadMember(bobSquad.id, bob.id);

  // The week's event starts at its first kickoff, two hours from now.
  const sportEvent = world.addSportEvent({ name: 'Week 1', startDate: at(2) });
  const otherEvent = world.addSportEvent({ name: 'Week 2', startDate: at(170) });
  const thursday = week.addGame(sportEvent.id, 1, at(2));
  const sunday = week.addGame(sportEvent.id, 2, at(50));
  const monday = week.addGame(sportEvent.id, 3, null);
  const cancelled = week.addGame(sportEvent.id, 4, at(50), MatchStatus.CANCELLED);
  const otherWeekGame = week.addGame(otherEvent.id, 5, at(170));

  const contestType = options.contestType ?? ContestType.PICK_EM;
  const mode = options.mode ?? PickEmMode.CONFIDENCE;
  const contest = world.addContest(league.id, {
    name: 'Confidence pool',
    status: options.contestStatus ?? ContestStatus.OPEN,
    contestType,
    sportEventIds: [sportEvent.id],
  });
  world.addConfiguration(contest.id, contestType === ContestType.PICK_EM
    ? { rules: { contestType: ContestType.PICK_EM, mode, rankedTopN: options.rankedTopN ?? null }, tiebreaker: options.tiebreaker === undefined ? GAME_TOTAL_TIEBREAKER : options.tiebreaker, ...(options.scoring && { scoring: options.scoring }) }
    : {});
  // The week's entry slot (#2016): the covered slot its status and tiebreaker are kept on.
  const entrySlotId = expectDefined(entrySlotOfEventInFixture(contest, sportEvent.id) ?? undefined);
  const aliceEntry: ContestEntry = {
    id: 'entry-alice', contestId: contest.id, squadId: aliceSquad.id, entryNumber: 1, name: 'Alice FC',
    slots: [{ contestSeasonSlotId: entrySlotId, status: ContestEntryStatus.DRAFT }], createdAt: T0, updatedAt: T0,
  };
  world.entries.set(aliceEntry.id, aliceEntry);

  let now = NOW;
  // The week's stored polls (#2165): none until a test sets one, as before a week's poll arrives.
  const polls: SeasonSlotPoll[] = [];
  // The receipts the service asked for, one per submitted week (#867).
  const receipts: GamePicksView[] = [];
  // The week each receipt was handed with, so it reads nothing the service already loaded (#1201).
  const receiptWeeks: SubmittedWeek[] = [];
  // The real handler map over a job queue whose wake is watched: a wake is a follow-up written
  // with a committed week (#1946).
  const jobQueue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: inMemoryBackgroundJobs(), currentStart: testCurrentJobStart });
  const wakes = jest.spyOn(jobQueue, 'queued');
  // A void's results step (#3113): the event's new results version, with its board rebuild.
  const eventResults = testEventResults(testDomainEvents({ queue: jobQueue }));
  const service = calledVia(new PredictionService({ entryDetails: new ContestService(world.contestServiceDeps()), eventResults, ...UNCONTENDED_EVENT_ROWS,
    contestTypeDefinitions,
    seats: NO_BRACKET_SEATS,
    polls: weekPollsOf(polls),
    contests: world.contestRepo(),
    configurations: world.configurationRepo(),
    entries: world.entryRepo(),
    squads: world.squadRepo(),
    squadMemberships: world.squadMembershipRepo(),
    sportEvents: world.sportEventRepo(),
    ...week.gameReaders(),
    slotStandings: world.slotStandingRepo(),
    field: week.fieldRepo(),
    participants: week.participantRepo(),
    predictions: week.predictionRepo(),
    gamePicks: week.gamePicks({
      writeChange: async (change) => {
        if (!failNextWrite) return week.predictionRepo().writeChange(change);
        failNextWrite = false;
        throw new Error('the write failed');
      },
    }),
    logger,
    receipts: { gamePicksSubmitted: async (view, submitted) => { receipts.push(view); receiptWeeks.push(submitted); } },
    domainEvents: testDomainEvents({ queue: jobQueue }),
    now: () => now,
  }), viaMemberRequest, { voidUnplayedGamePicks: viaJobHandler, reopenVoidedEntryWeeks: viaJobHandler });

  const input = { contestId: contest.id, entryId: aliceEntry.id, contestSeasonSlotId: entrySlotId, actorUserId: alice.id };
  const pick = (game: SportEventRoundMatchResults, confidence: number | null, side: 'home' | 'away' = 'home'): ContestEntryRoundMatchPredictionWrite => ({
    sportEventRoundMatchId: game.id,
    sportEventParticipantId: expectDefined(side === 'home' ? homeAwayOf(game).homeSportEventParticipantId : homeAwayOf(game).awaySportEventParticipantId),
    fedSeasonSeatId: null,
    confidence,
  });
  /** The pick a tap on a side sends: the team alone, no confidence named. */
  const tap = (game: SportEventRoundMatchResults, side: 'home' | 'away' = 'home') => {
    const { sportEventRoundMatchId, sportEventParticipantId, fedSeasonSeatId } = pick(game, null, side);
    return { sportEventRoundMatchId, sportEventParticipantId, fedSeasonSeatId };
  };

  return {
    eventResults,
    world, week, service, contest, sportEvent, entrySlotId, otherEvent, alice, bob, input, pick, tap, receipts, receiptWeeks, logger, wakes,
    failNextWrite: () => { failNextWrite = true; },
    games: { thursday, sunday, monday, cancelled, otherWeekGame },
    weekStatus: () => contestEntrySlotStatus(expectDefined(world.entries.get(aliceEntry.id)), entrySlotId),
    submittedAt: () => expectDefined(world.entries.get(aliceEntry.id)).slots
      .find((row) => row.contestSeasonSlotId === entrySlotId)?.submittedAt,
    storedPicks: () => [...week.predictions.values()]
      .map((row) => [row.sportEventRoundMatchId, row.sportEventParticipantId, row.confidence] as const)
      .sort((left, right) => left[0].localeCompare(right[0])),
    setNow: (when: Date) => { now = when; },
    /** Stores the week's poll, ranking each game's side given, as the sync does when it arrives. */
    setPoll: (ranks: readonly [SportEventRoundMatchResults, 'home' | 'away', number][]) => {
      polls.push({
        seasonSlotId: expectDefined(thursday.slot.seasonSlotId),
        setAt: at(-48),
        ranks: new Map(ranks.map(([game, side, rank]) => [expectDefined((side === 'home' ? homeAwayOf(game).homeSportEventParticipantId : homeAwayOf(game).awaySportEventParticipantId) ?? undefined), rank])),
      });
    },
    setContestStatus: (status: ContestStatus) => {
      world.contests.set(contest.id, { ...expectDefined(world.contests.get(contest.id)), status });
    },
  };
}

async function expectRefused(promise: Promise<unknown>, code: string): Promise<void> {
  const error = await promise.then(() => undefined, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(CodedError);
  expect(error).toMatchObject({ code });
}

/** Saves a full, valid confidence week for Alice, with its tiebreaker, and submits it. */
async function submitFullWeek(context: ReturnType<typeof setup>) {
  const { service, input, pick, games } = context;
  await service.saveGamePicks({ ...input, picks: [pick(games.thursday, 3), pick(games.sunday, 2), pick(games.monday, 1)], tiebreakerValue: 41 });
  return service.submitGamePicks(input);
}

/** Submits another week of the entry, so other teams may open it while this week is a draft (#4263). */
function enterByAnotherWeek({ world, input }: ReturnType<typeof setup>) {
  const entry = expectDefined(world.entries.get(input.entryId));
  world.entries.set(entry.id, { ...entry, slots: [...entry.slots, { contestSeasonSlotId: 'another-week', status: ContestEntryStatus.SUBMITTED }] });
}

describe('PredictionService.saveGamePicks — what a save is refused for', () => {
  it('saves picks on the week\'s games and reports how many of its games are picked', async () => {
    const context = setup();
    const view = await context.service.saveGamePicks({
      ...context.input,
      picks: [context.pick(context.games.thursday, 3), context.pick(context.games.sunday, 1, 'away')],
    });

    expect(view.pickedCount).toBe(2);
    expect(view.gameCount).toBe(3);
    // The values a confidence week's picks take, largest first (#2629): the web offers these and holds none of its own.
    expect(view.confidenceValues).toEqual([3, 2, 1]);
    expect(view.status).toBe(ContestEntryStatus.DRAFT);
    expect(context.storedPicks()).toEqual([
      ['game-1', homeAwayOf(context.games.thursday).homeSportEventParticipantId, 3],
      ['game-2', homeAwayOf(context.games.sunday).awaySportEventParticipantId, 1],
    ]);
  });

  it('refuses a save with no signed-in user with 401 AUTH_SESSION_REQUIRED', async () => {
    const context = setup();
    await expectRefused(
      context.service.saveGamePicks({ ...context.input, actorUserId: undefined, picks: [context.pick(context.games.sunday, 1)] }),
      'AUTH_SESSION_REQUIRED');
  });

  it('refuses another team\'s member saving the entry\'s picks with 403 ENTRY_ACCESS_DENIED', async () => {
    const context = setup();
    await expectRefused(
      context.service.saveGamePicks({ ...context.input, actorUserId: context.bob.id, picks: [context.pick(context.games.sunday, 1)] }),
      'ENTRY_ACCESS_DENIED');
    expect(context.storedPicks()).toEqual([]);
  });

  it('refuses game picks on a roster contest with 422 CONTEST_FORMAT_MISMATCH', async () => {
    const context = setup({ contestType: ContestType.TIERED });
    await expectRefused(
      context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.sunday, 1)] }),
      'CONTEST_FORMAT_MISMATCH');
  });

  it('refuses a slot the contest\'s entries do not pick on with 404 CONTEST_SLOT_NOT_IN_CONTEST', async () => {
    const context = setup();
    await expectRefused(
      context.service.saveGamePicks({ ...context.input, contestSeasonSlotId: 'contest-slot-not-covered', picks: [context.pick(context.games.otherWeekGame, 1)] }),
      'CONTEST_SLOT_NOT_IN_CONTEST');
  });

  it('refuses an entry of another contest with 404 CONTEST_ENTRY_NOT_FOUND', async () => {
    const context = setup();
    await expectRefused(
      context.service.saveGamePicks({ ...context.input, entryId: 'entry-elsewhere', picks: [context.pick(context.games.sunday, 1)] }),
      'CONTEST_ENTRY_NOT_FOUND');
  });

  it.each([ContestStatus.DRAFT, ContestStatus.COMPLETED])(
    'refuses a save on a %s contest with 409 CONTEST_ENTRY_LOCKED',
    async (status) => {
      const context = setup({ contestStatus: status });
      await expectRefused(
        context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.sunday, 1)] }),
        'CONTEST_ENTRY_LOCKED');
    },
  );

  it('refuses a game of another week, and a cancelled game, with 404 PREDICTION_GAME_NOT_FOUND', async () => {
    const context = setup();
    await expectRefused(
      context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.otherWeekGame, 1)] }),
      'PREDICTION_GAME_NOT_FOUND');
    await expectRefused(
      context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.cancelled, 1)] }),
      'PREDICTION_GAME_NOT_FOUND');
  });

  it('refuses a game that has kicked off with 409 PREDICTION_GAME_STARTED, before checking the team picked', async () => {
    const context = setup();
    await submitFullWeek(context);
    context.setNow(at(3));
    context.setContestStatus(ContestStatus.ACTIVE);

    await expectRefused(
      context.service.saveGamePicks({
        ...context.input,
        picks: [{ sportEventRoundMatchId: context.games.thursday.id, sportEventParticipantId: 'field-not-playing', fedSeasonSeatId: null, confidence: 3 }],
      }),
      'PREDICTION_GAME_STARTED');
  });

  it('refuses a team not playing in the game with 422 PREDICTION_TEAM_NOT_IN_GAME, before checking its confidence', async () => {
    const context = setup();
    await expectRefused(
      context.service.saveGamePicks({
        ...context.input,
        picks: [{ sportEventRoundMatchId: context.games.sunday.id, sportEventParticipantId: homeAwayOf(context.games.thursday).homeSportEventParticipantId ?? '', fedSeasonSeatId: null, confidence: 99 }],
      }),
      'PREDICTION_TEAM_NOT_IN_GAME');
  });

  it.each([0, 4])('refuses confidence %p in a three-game confidence week, a cancelled game not counted, with 422 PREDICTION_CONFIDENCE_INVALID', async (confidence) => {
    const context = setup();
    await expectRefused(
      context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.sunday, confidence)] }),
      'PREDICTION_CONFIDENCE_INVALID');
  });

  it('saves a pick\'em week\'s tiebreaker on the entry\'s row for the week, naming the week\'s last game by kickoff as its game', async () => {
    const context = setup();
    const view = await context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.sunday, 1)], tiebreakerValue: 45 });

    // Sunday's game kicks off last: the Monday game has no time of its own, so it kicks off at the event's start.
    expect(view).toMatchObject({ tiebreakerValue: 45, tiebreakerMatchId: context.games.sunday.id });
    expect(expectDefined(context.world.entries.get('entry-alice')).slots).toEqual([expect.objectContaining({ contestSeasonSlotId: context.entrySlotId, tiebreakerValue: 45 })]);
  });

  it('offers no confidence values in a straight-up pool, whose picks carry none (#2629)', async () => {
    const context = setup({ mode: PickEmMode.STRAIGHT_UP });
    const view = await context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.sunday, null)] });

    expect(view.confidenceValues).toEqual([]);
  });

  it('refuses any confidence value in a straight-up pool with 422 PREDICTION_CONFIDENCE_INVALID', async () => {
    const context = setup({ mode: PickEmMode.STRAIGHT_UP });
    await expectRefused(
      context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.sunday, 1)] }),
      'PREDICTION_CONFIDENCE_INVALID');
  });

  it('saves none of a batch when one of its picks is refused', async () => {
    const context = setup();
    await expectRefused(
      context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.thursday, 1), context.pick(context.games.sunday, 7)] }),
      'PREDICTION_CONFIDENCE_INVALID');
    expect(context.storedPicks()).toEqual([]);
  });

  it('keeps a pick\'s confidence value when a save of its game names none, and clears it when the save says null', async () => {
    const context = setup();
    const { sunday } = context.games;
    const otherTeam = { sportEventRoundMatchId: sunday.id, sportEventParticipantId: context.pick(sunday, null, 'away').sportEventParticipantId, fedSeasonSeatId: null };
    await context.service.saveGamePicks({ ...context.input, picks: [context.pick(sunday, 2)] });

    await context.service.saveGamePicks({ ...context.input, picks: [otherTeam] });
    expect(context.storedPicks()).toEqual([[sunday.id, otherTeam.sportEventParticipantId, 2]]);

    await context.service.saveGamePicks({ ...context.input, picks: [context.pick(sunday, null)] });
    expect(context.storedPicks()).toEqual([[sunday.id, context.pick(sunday, null).sportEventParticipantId, null]]);
  });

  it('gives the first pick on a game the highest confidence value no other pick holds, and leaves a value cleared by the member cleared', async () => {
    const context = setup();
    const { thursday, sunday, monday } = context.games;
    const values = () => Object.fromEntries(context.storedPicks().map(([game, , confidence]) => [game, confidence]));

    await context.service.saveGamePicks({ ...context.input, picks: [context.tap(sunday)] });
    expect(values()).toEqual({ [sunday.id]: 3 });
    // A value the same save asks for is taken before the first picks are given theirs.
    await context.service.saveGamePicks({ ...context.input, picks: [context.tap(thursday), context.pick(monday, 2)] });
    expect(values()).toEqual({ [sunday.id]: 3, [monday.id]: 2, [thursday.id]: 1 });
    // Cleared by the member, it stays cleared through a change of team: only a first pick is given one.
    await context.service.saveGamePicks({ ...context.input, picks: [context.pick(sunday, null)] });
    await context.service.saveGamePicks({ ...context.input, picks: [context.tap(sunday, 'away')] });
    expect(values()).toEqual({ [sunday.id]: null, [monday.id]: 2, [thursday.id]: 1 });
  });

  it('gives every first pick of one save its own confidence value, so a week tapped once per game can be submitted', async () => {
    const context = setup();
    const { thursday, sunday, monday } = context.games;
    const view = await context.service.saveGamePicks({
      ...context.input,
      picks: [thursday, sunday, monday].map((game) => context.tap(game)),
    });
    expect(context.storedPicks().map(([game, , confidence]) => [game, confidence])).toEqual([[thursday.id, 3], [sunday.id, 2], [monday.id, 1]]);
    expect(view.submitRefusal).toBeNull();
  });

  it('gives a first pick in a straight-up pool no confidence value', async () => {
    const context = setup({ mode: PickEmMode.STRAIGHT_UP });
    await context.service.saveGamePicks({ ...context.input, picks: [context.tap(context.games.sunday)] });
    expect(context.storedPicks().map(([, , confidence]) => confidence)).toEqual([null]);
  });

  it('exchanges two picks\' confidence values when a save gives one the value the other holds, in the one save', async () => {
    const context = setup();
    const { thursday, sunday, monday } = context.games;
    await context.service.saveGamePicks({ ...context.input, picks: [context.pick(thursday, 3), context.pick(sunday, 2), context.pick(monday, null)] });
    const valuesAfter = async (...picks: ReturnType<typeof context.pick>[]) => {
      const { games } = await context.service.saveGamePicks({ ...context.input, picks });
      return [thursday, sunday, monday].map((game) => games.find((row) => row.match.id === game.id)?.pick?.confidence);
    };

    expect(await valuesAfter(context.pick(sunday, 3))).toEqual([2, 3, null]);
    // A pick that held none leaves the other with none.
    expect(await valuesAfter(context.pick(monday, 3))).toEqual([2, null, 3]);
    // Two changes in one save each exchange in turn, so no value is lost or used twice.
    expect(await valuesAfter(context.pick(sunday, 2), context.pick(monday, 1))).toEqual([null, 2, 1]);
    expect(context.storedPicks()).toHaveLength(3);
  });

  it('leaves another pick\'s confidence value alone when the save gives that pick its own, or when its game has locked', async () => {
    const context = setup();
    const { thursday, sunday } = context.games;
    const values = () => context.storedPicks().map(([game, , confidence]) => [game, confidence]);
    await context.service.saveGamePicks({ ...context.input, picks: [context.pick(thursday, 2), context.pick(sunday, 2)] });
    expect(values()).toEqual([[thursday.id, 2], [sunday.id, 2]]);

    const locked = setup();
    await submitFullWeek(locked);
    locked.setNow(at(3));
    // Thursday holds 3 and has kicked off, so Sunday cannot take it from that pick.
    await expectRefused(locked.service.saveGamePicks({ ...locked.input, picks: [locked.pick(locked.games.sunday, 3)] }), 'PREDICTION_CONFIDENCE_INVALID');
  });

  it('takes a save that gives two picks the same confidence value in a draft week, which cannot be submitted until they differ', async () => {
    const context = setup();
    const view = await context.service.saveGamePicks({
      ...context.input, picks: [context.pick(context.games.thursday, 2), context.pick(context.games.sunday, 2)],
    });
    expect(view.pickedCount).toBe(2);
    expect(view.submitRefusal).toBe(PicksSubmitRefusal.PICKS_INCOMPLETE);
  });
});

describe('PredictionService.submitGamePicks — submitting the week', () => {
  it('submits a week with every game picked and confidence 1 to 3 each once, stamping submittedAt', async () => {
    const context = setup();
    const view = await submitFullWeek(context);

    expect(view.status).toBe(ContestEntryStatus.SUBMITTED);
    expect(view.submittedAt).toEqual(NOW);
    expect(view.submitRefusal).toBe(PicksSubmitRefusal.ALREADY_SUBMITTED);
    expect(context.weekStatus()).toBe(ContestEntryStatus.SUBMITTED);
  });

  it('asks for the entry\'s receipt once the week is submitted, with the submitted picks', async () => {
    const context = setup();
    const view = await submitFullWeek(context);

    expect(context.receipts).toEqual([view]);
    expect(context.receipts[0].submittedAt).toEqual(NOW);
  });

  it('hands the receipt the contest, the submitted entry and the event it already loaded, so the receipt reads none of them again', async () => {
    const context = setup();
    await submitFullWeek(context);

    const [submitted] = context.receiptWeeks;
    expect(submitted.contest.id).toBe(context.contest.id);
    expect(submitted.sportEvent.id).toBe(context.sportEvent.id);
    expect(submitted.entry.id).toBe('entry-alice');
    expect(submitted.entry.squadName).toBeDefined();
    expect(contestEntrySlotStatus(submitted.entry, context.entrySlotId)).toBe(ContestEntryStatus.SUBMITTED);
  });

  it('asks for no receipt when a submit is refused, or when an already submitted week is submitted again', async () => {
    const context = setup();
    await context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.thursday, 3)] });
    await expectRefused(context.service.submitGamePicks(context.input), 'PREDICTION_WEEK_INCOMPLETE');
    expect(context.receipts).toHaveLength(0);

    await submitFullWeek(context);
    await context.service.submitGamePicks(context.input);
    expect(context.receipts).toHaveLength(1);
  });

  it('leaves a cancelled game out of the week: three picks complete a week of four games one of which is cancelled', async () => {
    const context = setup();
    const view = await submitFullWeek(context);
    expect(view.gameCount).toBe(3);
    // By kickoff (#3140): game 3 has no time, so it kicks off at the event's start, with game 1.
    expect(view.games.map((game) => game.match.id)).toEqual(['game-1', 'game-3', 'game-2']);
  });

  it('refuses a week with a game still to pick with 409 PREDICTION_WEEK_INCOMPLETE, leaving it in draft', async () => {
    const context = setup();
    await context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.thursday, 3), context.pick(context.games.sunday, 2)] });

    await expectRefused(context.service.submitGamePicks(context.input), 'PREDICTION_WEEK_INCOMPLETE');
    expect(context.weekStatus()).toBe(ContestEntryStatus.DRAFT);
  });

  it('refuses a week whose confidence values repeat with 422 PREDICTION_CONFIDENCE_INVALID', async () => {
    const context = setup();
    const view = await context.service.saveGamePicks({
      ...context.input,
      picks: [context.pick(context.games.thursday, 3), context.pick(context.games.sunday, 3), context.pick(context.games.monday, 1)],
    });
    expect(view.submitRefusal).toBe(PicksSubmitRefusal.CONFIDENCE_INVALID);

    await expectRefused(context.service.submitGamePicks(context.input), 'PREDICTION_CONFIDENCE_INVALID');
    expect(context.weekStatus()).toBe(ContestEntryStatus.DRAFT);
  });

  it('refuses a confidence week with a pick still carrying no value with 422 PREDICTION_CONFIDENCE_INVALID', async () => {
    const context = setup();
    const view = await context.service.saveGamePicks({
      ...context.input,
      picks: [context.pick(context.games.thursday, 3), context.pick(context.games.sunday, null), context.pick(context.games.monday, 1)],
    });
    expect(view.submitRefusal).toBe(PicksSubmitRefusal.CONFIDENCE_MISSING);

    await expectRefused(context.service.submitGamePicks(context.input), 'PREDICTION_CONFIDENCE_INVALID');
  });

  it('submits a straight-up week whose picks carry no values', async () => {
    const context = setup({ mode: PickEmMode.STRAIGHT_UP });
    await context.service.saveGamePicks({
      ...context.input,
      picks: [context.pick(context.games.thursday, null), context.pick(context.games.sunday, null), context.pick(context.games.monday, null)],
      tiebreakerValue: 38,
    });
    const view = await context.service.submitGamePicks(context.input);
    expect(view.mode).toBe(PickEmMode.STRAIGHT_UP);
    expect(view.status).toBe(ContestEntryStatus.SUBMITTED);
  });

  it('refuses a week with every game picked but no tiebreaker with 409 CONTEST_TIEBREAKER_MISSING, leaving it in draft', async () => {
    const context = setup();
    await context.service.saveGamePicks({
      ...context.input,
      picks: [context.pick(context.games.thursday, 3), context.pick(context.games.sunday, 2), context.pick(context.games.monday, 1)],
    });

    // The picks are complete and the guess can still be given, so `submitRefusal` leaves it to the submit, which can carry it (#4313).
    expect((await context.service.getGamePicks(context.input)).submitRefusal).toBeNull();
    await expectRefused(context.service.submitGamePicks(context.input), 'CONTEST_TIEBREAKER_MISSING');
    expect(context.weekStatus()).toBe(ContestEntryStatus.DRAFT);
  });

  describe('a week with every game picked and a closed tiebreaker guess (#4753)', () => {
    const pickAll = ({ service, input, pick, games }: ReturnType<typeof setup>, tiebreakerValue?: number) => service.saveGamePicks({
      ...input, picks: [pick(games.thursday, 3), pick(games.sunday, 2), pick(games.monday, 1)], tiebreakerValue,
    });

    it('cannot be submitted with no guess while the tiebreaker\'s game has no lock yet, and says so until it has one, when it takes the guess and submits', async () => {
      const context = setup();
      await pickAll(context);
      const timed = [...context.week.matches.values()];
      takeLocksAway(context);

      expect(await context.service.getGamePicks(context.input)).toMatchObject({
        submitRefusal: PicksSubmitRefusal.TIEBREAKER_NOT_SET, tiebreakerRefusal: TiebreakerGuessRefusal.GAME_NOT_SET,
      });
      await expectRefused(context.service.submitGamePicks(context.input), 'CONTEST_TIEBREAKER_MISSING');

      context.week.putMatches(timed);
      expect((await context.service.getGamePicks(context.input)).submitRefusal).toBeNull();
      await expect(context.service.submitGamePicks({ ...context.input, tiebreakerValue: 41 })).resolves.toMatchObject({ status: ContestEntryStatus.SUBMITTED });
    });

    it('cannot be submitted with no guess once the tiebreaker\'s game has locked ahead of the week, and says the guess is locked', async () => {
      const context = setup();
      await pickAll(context);
      const sunday = expectDefined(context.week.matches.get(context.games.sunday.id));
      context.week.matches.set(sunday.id, { ...sunday, games: sunday.games.map((game) => ({ ...game, locksAt: at(-1) })) });

      expect(await context.service.getGamePicks(context.input)).toMatchObject({
        submitRefusal: PicksSubmitRefusal.TIEBREAKER_LOCKED, tiebreakerRefusal: TiebreakerGuessRefusal.LOCKED,
      });
      await expectRefused(context.service.submitGamePicks(context.input), 'CONTEST_TIEBREAKER_MISSING');
    });

    it('is submitted with the guess it saved before the guess closed', async () => {
      const context = setup();
      await pickAll(context, 41);
      takeLocksAway(context);

      expect((await context.service.getGamePicks(context.input)).submitRefusal).toBeNull();
      await expect(context.service.submitGamePicks(context.input)).resolves.toMatchObject({ status: ContestEntryStatus.SUBMITTED, tiebreakerValue: 41 });
    });

    it('says what its picks lack ahead of the closed guess', async () => {
      const context = setup();
      await context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.thursday, 3)] });
      takeLocksAway(context);

      expect((await context.service.getGamePicks(context.input)).submitRefusal).toBe(PicksSubmitRefusal.PICKS_INCOMPLETE);
    });

    it('is submitted with no guess in a contest that has no tiebreaker', async () => {
      const context = setup({ tiebreaker: null });
      await pickAll(context);
      takeLocksAway(context);

      expect((await context.service.getGamePicks(context.input)).submitRefusal).toBeNull();
      await expect(context.service.submitGamePicks(context.input)).resolves.toMatchObject({ status: ContestEntryStatus.SUBMITTED });
    });
  });

  it('submits a full week with no tiebreaker guess in a contest that has no tiebreaker', async () => {
    const context = setup({ tiebreaker: null });
    await context.service.saveGamePicks({
      ...context.input,
      picks: [context.pick(context.games.thursday, 3), context.pick(context.games.sunday, 2), context.pick(context.games.monday, 1)],
    });

    expect((await context.service.getGamePicks(context.input)).tiebreaker).toBeNull();
    await expect(context.service.submitGamePicks(context.input)).resolves.toMatchObject({ status: ContestEntryStatus.SUBMITTED });
  });

  it.each([-1, 1000])('refuses a tiebreaker guess of %i, outside the contest tiebreaker\'s 0 to 999, with 422 CONTEST_TIEBREAKER_OUT_OF_RANGE, saving nothing', async (tiebreakerValue) => {
    const context = setup();
    await expectRefused(
      context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.sunday, 1)], tiebreakerValue }),
      'CONTEST_TIEBREAKER_OUT_OF_RANGE');
    expect((await context.service.getGamePicks(context.input)).tiebreakerValue).toBeNull();
  });

  it('refuses a tiebreaker guess in a contest with no tiebreaker with 409 CONTEST_TIEBREAKER_NOT_TAKEN', async () => {
    const context = setup({ tiebreaker: null });
    await expectRefused(
      context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.sunday, 1)], tiebreakerValue: 40 }),
      'CONTEST_TIEBREAKER_NOT_TAKEN');
  });

  it('changes nothing when a submitted week is submitted again, keeping its first submittedAt', async () => {
    const context = setup();
    await submitFullWeek(context);
    context.setNow(at(1));

    const view = await context.service.submitGamePicks(context.input);
    expect(view.status).toBe(ContestEntryStatus.SUBMITTED);
    expect(context.submittedAt()).toEqual(NOW);
  });

  it('refuses submitting a draft week once the first game has kicked off with 409 CONTEST_ENTRY_LOCKED', async () => {
    const context = setup();
    await context.service.saveGamePicks({
      ...context.input,
      picks: [context.pick(context.games.thursday, 3), context.pick(context.games.sunday, 2), context.pick(context.games.monday, 1)],
    });
    context.setNow(at(2));
    context.setContestStatus(ContestStatus.ACTIVE);

    await expectRefused(context.service.submitGamePicks(context.input), 'CONTEST_ENTRY_LOCKED');
    expect(context.weekStatus()).toBe(ContestEntryStatus.DRAFT);
  });

  it('refuses another team\'s member submitting the entry with 403 ENTRY_ACCESS_DENIED', async () => {
    const context = setup();
    await expectRefused(context.service.submitGamePicks({ ...context.input, actorUserId: context.bob.id }), 'ENTRY_ACCESS_DENIED');
  });
});

describe('PredictionService.getGamePicks — when each pick locks', () => {
  it('gives each pick\'em game its own Game 1 lock as when its pick locks, apart from its kickoff', async () => {
    const context = setup();
    const view = await context.service.getGamePicks(context.input);
    expect(view.games.some((game) => game.locksAt !== null)).toBe(true);
    for (const game of view.games) {
      expect(game.locksAt).toEqual(game.match.games.find((each) => each.gameNumber === 1)?.locksAt ?? null);
    }
  });
});

describe('PredictionService — when a week\'s answer is read again (#4400)', () => {
  /** The answer's `checkAgainAt`, checked against its rule: never after a time the answer shows as still to come. */
  const againAt = (view: GamePicksView): Date | null => {
    const { answeredAt, checkAgainAt } = view.times;
    const ahead = [view.picksCloseAt, ...view.games.flatMap((game) => [game.locksAt, game.kickoff])].filter((time) => time !== null && time > answeredAt);
    for (const time of ahead) expect(expectDefined(checkAgainAt ?? undefined).getTime()).toBeLessThanOrEqual(expectDefined(time ?? undefined).getTime());
    return checkAgainAt;
  };
  const halfAMinuteAfter = (when: Date) => new Date(when.getTime() + 30_000);

  it('is the week\'s first lock while the contest is open and its games are ahead, on the read, a save and a submit alike', async () => {
    const context = setup();
    const { service, input, pick, games } = context;

    const answers = [
      await service.getGamePicks(input),
      await service.saveGamePicks({ ...input, picks: [pick(games.thursday, 3), pick(games.sunday, 2), pick(games.monday, 1)], tiebreakerValue: 41 }),
      await service.submitGamePicks(input),
    ];

    expect(answers.map((view) => view.times.answeredAt)).toEqual([NOW, NOW, NOW]);
    expect(answers.map(againAt)).toEqual([at(2), at(2), at(2)]);
  });

  it('is 30 seconds on from the lock until the contest goes live, through its games and between them, and the next lock when that comes sooner', async () => {
    const context = setup();
    await submitFullWeek(context);
    const readAt = async (when: Date) => {
      context.setNow(when);
      return againAt(await context.service.getGamePicks(context.input));
    };

    expect(await readAt(at(2))).toEqual(halfAMinuteAfter(at(2)));
    context.setContestStatus(ContestStatus.ACTIVE);
    expect(await readAt(at(3))).toEqual(halfAMinuteAfter(at(3)));
    context.week.putMatches([withHomeAway(context.games.thursday, { status: MatchStatus.COMPLETED, winnerSide: 'HOME', homeScore: 24, awayScore: 17 })]);
    expect(await readAt(at(20))).toEqual(halfAMinuteAfter(at(20)));
    const justBeforeSunday = new Date(at(50).getTime() - 10_000);
    expect(await readAt(justBeforeSunday)).toEqual(at(50));
  });

  it('is still 30 seconds on once the last game is over, and null once the week has settled, though its contest is still live', async () => {
    const context = setup();
    await submitFullWeek(context);
    context.setContestStatus(ContestStatus.ACTIVE);
    context.setNow(at(60));
    context.week.putMatches([context.games.thursday, context.games.sunday, context.games.monday]
      .map((game) => withHomeAway(game, { status: MatchStatus.COMPLETED, winnerSide: 'HOME', homeScore: 24, awayScore: 17 })));
    expect(againAt(await context.service.getGamePicks(context.input))).toEqual(halfAMinuteAfter(at(60)));

    await context.world.slotStandingRepo().saveSettledSlots(context.contest.id, [{ contestSeasonSlotId: context.entrySlotId, tiebreakerActual: null, countedGameCount: 3 }]);

    expect(againAt(await context.service.getGamePicks(context.input))).toBeNull();
  });
});

describe('PredictionService — a submitted week before the first kickoff', () => {
  it('logs a return to draft once the write that makes it has committed, and not for a write that fails', async () => {
    const context = setup();
    await submitFullWeek(context);
    const returnedToDraft = () => callsLogging(context.logger.info, 'prediction.returnedToDraft');

    // A pick left with no confidence value sends the week back to draft.
    context.failNextWrite();
    await expect(context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.sunday, null)] })).rejects.toThrow('the write failed');
    expect(returnedToDraft()).toHaveLength(0);
    expect(context.weekStatus()).toBe(ContestEntryStatus.SUBMITTED);

    await context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.sunday, null)] });
    expect(returnedToDraft()).toHaveLength(1);
  });

  it('sends a submitted week back to DRAFT when a pick\'s confidence value is cleared, and clears submittedAt', async () => {
    const context = setup();
    await submitFullWeek(context);

    const view = await context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.sunday, null)] });
    expect(view.status).toBe(ContestEntryStatus.DRAFT);
    expect(view.submittedAt).toBeNull();
    expect(view.submitRefusal).toBe(PicksSubmitRefusal.CONFIDENCE_MISSING);
  });

  it('answers that the save returned the week to draft only for the save that did, not for a draft week\'s save or a submitted week\'s valid change', async () => {
    const context = setup();
    // A draft week's save moves no status.
    expect((await context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.sunday, 1)] })).returnedToDraft).toBe(false);
    await submitFullWeek(context);

    // A pick with no confidence value does not pass, so the submitted week goes back to draft.
    expect((await context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.sunday, null)] })).returnedToDraft).toBe(true);
    // The week is a draft now: the next save sends nothing back.
    expect((await context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.sunday, 2)] })).returnedToDraft).toBe(false);
  });

  it('keeps a submitted week submitted when two confidence values are swapped in one save', async () => {
    const context = setup();
    await submitFullWeek(context);

    const view = await context.service.saveGamePicks({
      ...context.input, picks: [context.pick(context.games.thursday, 2), context.pick(context.games.sunday, 3)],
    });
    expect(view.status).toBe(ContestEntryStatus.SUBMITTED);
  });
});

/** The contest's board rebuild, as the real handler map collects it for a week that moved status. */

describe('PredictionService.voidUnplayedGamePicks — a game postponed or moved to another week (#2016)', () => {
  /** The feed moves the game to another week, a WEEK slot named by its number: its every Game is played there now. */
  function moveAway(context: ReturnType<typeof setup>, game: SportEventRoundMatchResults) {
    const stored = expectDefined(context.week.matches.get(game.id));
    const target: SportEventRoundMatchResults = {
      ...stored,
      id: 'match-in-week-2',
      sportEventId: 'event-week-2',
      slot: { ...stored.slot, seasonSlotId: 'season-slot-week-2', name: null, ...ofKind(SlotKind.WEEK), weekNumber: 15 },
      games: stored.games.map((each) => ({ ...each, id: 'game-in-week-2', sportEventId: 'event-week-2', sportEventRoundMatchId: 'match-in-week-2', movedToGameId: null })),
    };
    context.week.putMatches([{ ...stored, games: stored.games.map((each) => ({ ...each, movedToGameId: 'game-in-week-2' })) }, target]);
  }

  it('never gives a first pick the confidence value a voided pick keeps, so the rest of the week can still be submitted', async () => {
    const context = setup();
    const { service, input, games, sportEvent, tap } = context;
    // Sunday's pick takes 3 and keeps it once its game has moved away.
    await service.saveGamePicks({ ...input, picks: [tap(games.sunday)], tiebreakerValue: 41 });
    moveAway(context, games.sunday);
    await service.voidUnplayedGamePicks(sportEvent.id);

    const view = await service.saveGamePicks({ ...input, picks: [tap(games.thursday), tap(games.monday)] });
    expect(view.games.map((game) => game.pick?.confidence)).toEqual([2, 1]);
    expect(view.submitRefusal).toBeNull();
  });

  it('voids the picks on a game moved to another week and leaves it out of the week, keeping the week submitted: the voided pick keeps its confidence value', async () => {
    const context = setup();
    const { service, input, games, sportEvent } = context;
    await submitFullWeek(context);

    moveAway(context, games.sunday);
    expect(await service.voidUnplayedGamePicks(sportEvent.id)).toEqual({ voidedCount: 1, contestCount: 1 });

    const view = await service.getGamePicks(input);
    expect(view.games.map((game) => game.match.id)).toEqual([games.thursday.id, games.monday.id]);
    expect(view.voidedPicks).toEqual([expect.objectContaining({ sportEventRoundMatchId: games.sunday.id, reason: PredictionVoidReason.GAME_MOVED, movedToSlotName: 'Week 15' })]);
    // Values 3 and 1 still fit 1 to 3 (the moved game counts, the cancelled one never did) with the moved game's 2 kept.
    expect([view.status, view.confidenceCount]).toEqual([ContestEntryStatus.SUBMITTED, 3]);
    expect(view.confidenceValues).toEqual([3, 1]);
  });

  it('voids a pick\'em pick on a postponed game and leaves a bracket\'s pick on the same game standing, as its game is still to be played', async () => {
    const { service, input, games, sportEvent, tap, week, world, contest } = setup();
    await service.saveGamePicks({ ...input, picks: [tap(games.monday)] });
    const bracket = world.addContest(contest.leagueId, { name: 'Bracket pool', status: ContestStatus.OPEN, contestType: ContestType.BRACKET, sportEventIds: [sportEvent.id] });
    world.entries.set('entry-bracket', { ...expectDefined(world.entries.get(input.entryId)), id: 'entry-bracket', contestId: bracket.id });
    const [pickEmPick] = week.predictions.values();
    week.predictions.set('bracket-pick', { ...pickEmPick, id: 'bracket-pick', contestEntryId: 'entry-bracket' });
    week.putMatches([{ ...expectDefined(week.matches.get(games.monday.id)), status: MatchStatus.POSTPONED }]);

    expect(await service.voidUnplayedGamePicks(sportEvent.id)).toEqual({ voidedCount: 1, contestCount: 1 });

    expect([...week.predictions.values()].map((row) => [row.contestEntryId, row.void?.reason ?? null])).toEqual([
      [input.entryId, PredictionVoidReason.GAME_POSTPONED],
      ['entry-bracket', null],
    ]);
  });

  it('takes a change after the first kickoff on a week whose game was postponed: its values stay in range, and the postponed game\'s value stays its own', async () => {
    const context = setup();
    const { service, input, games, sportEvent, pick } = context;
    await submitFullWeek(context);
    context.setContestStatus(ContestStatus.ACTIVE);
    context.week.putMatches([{ ...expectDefined(context.week.matches.get(games.monday.id)), status: MatchStatus.POSTPONED }]);
    await service.voidUnplayedGamePicks(sportEvent.id);
    context.setNow(at(3));

    // Sunday's pick switches team, keeping its 2: Thursday's 3 and Sunday's 2 are valid beside Monday's kept 1.
    const view = await service.saveGamePicks({ ...input, picks: [pick(games.sunday, 2, 'away')] });
    expect(view.status).toBe(ContestEntryStatus.SUBMITTED);
    // No pick may take the 1 the postponed game's pick keeps, nor the 3 of Thursday's, which has locked.
    expect(view.confidenceValues).toEqual([2]);
  });

  it('keeps a submitted week submitted when a game it picked is cancelled: the cancelled pick\'s value stays held in the range', async () => {
    const context = setup();
    const { service, input, games } = context;
    await submitFullWeek(context);
    context.week.putMatches([{ ...expectDefined(context.week.matches.get(games.monday.id)), status: MatchStatus.CANCELLED }]);

    const view = await service.getGamePicks(input);
    expect([view.status, view.gameCount, view.confidenceCount]).toEqual([ContestEntryStatus.SUBMITTED, 2, 3]);
    // Monday's 1 stays its own: Thursday and Sunday keep their 3 and 2, and no pick may take the 1.
    expect(view.confidenceValues).toEqual([3, 2]);
  });

  it('has a new entry after a void rank its games within the whole week\'s range, the voided game\'s place included', async () => {
    const context = setup();
    const { service, input, games, sportEvent, pick } = context;
    context.week.putMatches([{ ...expectDefined(context.week.matches.get(games.monday.id)), status: MatchStatus.POSTPONED }]);
    await service.voidUnplayedGamePicks(sportEvent.id);

    await service.saveGamePicks({ ...input, picks: [pick(games.thursday, 3), pick(games.sunday, 1)], tiebreakerValue: 41 });
    const view = await service.submitGamePicks(input);

    expect([view.status, view.gameCount, view.confidenceCount]).toEqual([ContestEntryStatus.SUBMITTED, 2, 3]);
    expect(view.confidenceValues).toEqual([3, 2, 1]);
  });

  it('keeps a submitted week submitted when its picks that stand still pass, and voids a pick only once', async () => {
    const context = setup({ mode: PickEmMode.STRAIGHT_UP });
    const { service, input, games, sportEvent, pick } = context;
    await service.saveGamePicks({ ...input, picks: [pick(games.thursday, null), pick(games.sunday, null), pick(games.monday, null)], tiebreakerValue: 41 });
    await service.submitGamePicks(input);

    context.week.putMatches([{ ...expectDefined(context.week.matches.get(games.sunday.id)), status: MatchStatus.POSTPONED }]);
    expect(await service.voidUnplayedGamePicks(sportEvent.id)).toEqual({ voidedCount: 1, contestCount: 1 });
    expect(await service.voidUnplayedGamePicks(sportEvent.id)).toEqual({ voidedCount: 0, contestCount: 0 });

    const view = await service.getGamePicks(input);
    expect([view.status, view.gameCount, view.pickedCount]).toEqual([ContestEntryStatus.SUBMITTED, 2, 2]);
    expect(view.voidedPicks.map((voided) => [voided.reason, voided.movedToSlotName])).toEqual([[PredictionVoidReason.GAME_POSTPONED, null]]);
  });

  it('shows another team none of the entry\'s voided picks', async () => {
    const context = setup();
    const { service, input, games, sportEvent, bob } = context;
    await submitFullWeek(context);
    moveAway(context, games.sunday);
    await service.voidUnplayedGamePicks(sportEvent.id);

    expect((await service.getGamePicks({ ...input, actorUserId: bob.id })).voidedPicks).toEqual([]);
  });

  it('writes the pool\'s reopen job with a void and gives the event a new results version with its board rebuild, and none of them with a run that voids nothing (#2916, #3113)', async () => {
    const context = setup({ mode: PickEmMode.STRAIGHT_UP });
    const { service, input, games, sportEvent, pick } = context;
    await service.saveGamePicks({ ...input, picks: [pick(games.thursday, null), pick(games.sunday, null), pick(games.monday, null)], tiebreakerValue: 41 });
    await service.submitGamePicks(input);
    const beforeVoid = context.week.writtenJobs.length;
    const wakesBeforeVoid = context.wakes.mock.calls.length;

    context.week.putMatches([{ ...expectDefined(context.week.matches.get(games.sunday.id)), status: MatchStatus.POSTPONED }]);
    await service.voidUnplayedGamePicks(sportEvent.id);
    await service.voidUnplayedGamePicks(sportEvent.id);

    expect(context.week.writtenJobs.slice(beforeVoid)).toEqual([reopenVoidedWeeksJob(sportEvent.id, input.contestId)]);
    expect(context.eventResults.marked).toEqual([[sportEvent.id]]);
    expect(context.eventResults.jobs).toEqual([[ eventLiveStandingsJob(sportEvent.id)]]);
    // One wake for the reopen job and one for the results step's, both written in the void's unit of work.
    expect(context.wakes.mock.calls.length - wakesBeforeVoid).toBe(2);
  });

  it('voids no bracket pick: a bracket\'s postponed game is still played', async () => {
    const context = setup({ contestType: ContestType.BRACKET });
    const { service, games, sportEvent } = context;
    context.week.putMatches([{ ...expectDefined(context.week.matches.get(games.sunday.id)), status: MatchStatus.POSTPONED }]);

    expect(await service.voidUnplayedGamePicks(sportEvent.id)).toEqual({ voidedCount: 0, contestCount: 0 });
  });
});

const reopenVoidedWeeksJob = (sportEventId: string, contestId: string) => ({
  type: BackgroundJobType.REOPEN_VOIDED_ENTRY_WEEKS,
  payload: { sportEventId, contestId },
  dedupeKey: `${BackgroundJobType.REOPEN_VOIDED_ENTRY_WEEKS}:${sportEventId}:${contestId}`,
  sportEventId,
  runAt: undefined,
  start: SYSTEM_START, startedAs: JobStartedAs.FOLLOW_UP,
});

const eventLiveStandingsJob = (sportEventId: string) => ({
  type: BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS,
  payload: { sportEventId },
  dedupeKey: `${BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS}:${sportEventId}`,
  sportEventId,
  runAt: undefined,
  start: SYSTEM_START, startedAs: JobStartedAs.FOLLOW_UP,
});

describe('PredictionService — what follows a week that moves status, from the domain event map (#1435, #1946, #3114)', () => {
  it('writes no job and wakes nothing when a week is submitted, sent back to draft or saved, since a read computes the contest\'s board (#3114)', async () => {
    const context = setup();
    await context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.thursday, 3)] });
    await expectRefused(context.service.submitGamePicks(context.input), 'PREDICTION_WEEK_INCOMPLETE');
    await submitFullWeek(context);
    await context.service.submitGamePicks(context.input);
    await context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.sunday, null)] });
    expect(context.weekStatus()).toBe(ContestEntryStatus.DRAFT);

    const kept = setup();
    await submitFullWeek(kept);
    await kept.service.saveGamePicks({ ...kept.input, picks: [kept.pick(kept.games.thursday, 2), kept.pick(kept.games.sunday, 3)] });
    expect(kept.weekStatus()).toBe(ContestEntryStatus.SUBMITTED);

    for (const { week, wakes } of [context, kept]) {
      expect(week.writtenJobs).toEqual([]);
      expect(wakes).not.toHaveBeenCalled();
    }
  });

  it('wakes nothing when the submit\'s write fails, so no follow-up runs for a week that was never submitted', async () => {
    const context = setup();
    const { thursday, sunday, monday } = context.games;
    await context.service.saveGamePicks({ ...context.input, picks: [context.pick(thursday, 3), context.pick(sunday, 2), context.pick(monday, 1)], tiebreakerValue: 41 });
    context.failNextWrite();
    await expect(context.service.submitGamePicks(context.input)).rejects.toThrow('the write failed');
    expect(context.weekStatus()).not.toBe(ContestEntryStatus.SUBMITTED);
    expect(context.week.writtenJobs).toEqual([]);
    expect(context.wakes).not.toHaveBeenCalled();
  });
});

describe('PredictionService — whether the week can still change (#2633)', () => {
  it('lets the own entry change a draft week before its first kickoff and never another team, and locks a draft week once its first game kicks off', async () => {
    const context = setup();
    enterByAnotherWeek(context);
    expect((await context.service.getGamePicks(context.input)).canEdit).toBe(true);
    expect((await context.service.getGamePicks({ ...context.input, actorUserId: context.bob.id })).canEdit).toBe(false);

    context.setNow(at(2));
    context.setContestStatus(ContestStatus.ACTIVE);

    expect((await context.service.getGamePicks(context.input)).canEdit).toBe(false);
  });

  it('lets a submitted week change after its first kickoff while a game is still to start', async () => {
    const context = setup();
    await submitFullWeek(context);
    context.setNow(at(2));
    context.setContestStatus(ContestStatus.ACTIVE);

    expect((await context.service.getGamePicks(context.input)).canEdit).toBe(true);
  });

  it('calls the own draft week missed once its first game kicks off, and never a submitted week or another team\'s', async () => {
    const draft = setup();
    enterByAnotherWeek(draft);
    expect((await draft.service.getGamePicks(draft.input)).missedWeek).toBe(false);
    draft.setNow(at(2));
    draft.setContestStatus(ContestStatus.ACTIVE);
    expect(await draft.service.getGamePicks(draft.input)).toMatchObject({ missedWeek: true, submitRefusal: PicksSubmitRefusal.PICKS_CLOSED });
    expect((await draft.service.getGamePicks({ ...draft.input, actorUserId: draft.bob.id })).missedWeek).toBe(false);

    const submitted = setup();
    await submitFullWeek(submitted);
    submitted.setNow(at(2));
    submitted.setContestStatus(ContestStatus.ACTIVE);
    expect((await submitted.service.getGamePicks(submitted.input)).missedWeek).toBe(false);
  });

  it('never calls a draft week missed once the week is cancelled, whatever lock it had', async () => {
    const context = setup();
    enterByAnotherWeek(context);
    context.setNow(at(2));
    context.setContestStatus(ContestStatus.ACTIVE);
    context.world.setEventStatus(context.sportEvent.id, SportEventStatus.CANCELLED);
    expect((await context.service.getGamePicks(context.input)).missedWeek).toBe(false);
  });

  it('answers canEdit exactly when the write would take a change on a game still to start, in every state of the week', async () => {
    type Context = ReturnType<typeof setup>;
    const saveWeek = (context: Context) => context.service.saveGamePicks({
      ...context.input,
      picks: [context.pick(context.games.thursday, 3), context.pick(context.games.sunday, 2), context.pick(context.games.monday, 1)],
    });
    const kickOff = (context: Context) => { context.setNow(at(2)); context.setContestStatus(ContestStatus.ACTIVE); };
    const states: [string, (context: Context) => Promise<unknown>, boolean, boolean][] = [
      ['a draft week before its first kickoff', saveWeek, false, true],
      ['another team\'s entry', submitFullWeek, true, false],
      ['a draft week after its first kickoff', async (context) => { await saveWeek(context); kickOff(context); }, false, false],
      ['a submitted week after its first kickoff', async (context) => { await submitFullWeek(context); kickOff(context); }, false, true],
      ['a final contest', async (context) => { await saveWeek(context); context.setContestStatus(ContestStatus.COMPLETED); }, false, false],
    ];
    for (const [label, arrange, asOtherTeam, expected] of states) {
      const context = setup();
      await arrange(context);
      const input = asOtherTeam ? { ...context.input, actorUserId: context.bob.id } : context.input;

      const { canEdit } = await context.service.getGamePicks(input);
      const write = context.service.saveGamePicks({ ...input, picks: [context.pick(context.games.sunday, 2, 'away')] });

      expect([label, canEdit]).toEqual([label, expected]);
      if (canEdit) await expect(write).resolves.not.toThrow();
      else await expect(write).rejects.toBeDefined();
    }
  });
});

/** Leaves every game of the week with no time and no lock, as a week still to be scheduled has them. */
function takeLocksAway({ week, sportEvent }: ReturnType<typeof setup>) {
  week.putMatches([...week.matches.values()].filter((match) => match.sportEventId === sportEvent.id)
    .map((match) => ({ ...match, scheduledDate: null, games: match.games.map((game) => ({ ...game, locksAt: null })) })));
}

describe('PredictionService — after the week\'s first kickoff', () => {
  async function kickedOff() {
    const context = setup();
    await submitFullWeek(context);
    context.setContestStatus(ContestStatus.ACTIVE);
    context.setNow(at(3));
    return context;
  }

  it('swaps a pick on a game still to start to the other team, keeping the week submitted', async () => {
    const context = await kickedOff();
    const view = await context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.sunday, 2, 'away')] });

    expect(view.status).toBe(ContestEntryStatus.SUBMITTED);
    expect(context.storedPicks()).toContainEqual(['game-2', homeAwayOf(context.games.sunday).awaySportEventParticipantId, 2]);
  });

  it('refuses a confidence change that would leave the submitted week invalid with 422 PREDICTION_CONFIDENCE_INVALID', async () => {
    const context = await kickedOff();
    await expectRefused(
      context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.sunday, 1)] }),
      'PREDICTION_CONFIDENCE_INVALID');
    expect(context.weekStatus()).toBe(ContestEntryStatus.SUBMITTED);
    expect(context.storedPicks()).toContainEqual(['game-2', homeAwayOf(context.games.sunday).homeSportEventParticipantId, 2]);
  });

  it('refuses a change that leaves a submitted week with a game unpicked with 409 PREDICTION_WEEK_INCOMPLETE, not a confidence error', async () => {
    const context = await kickedOff();
    // The cancelled game is played after all, so the submitted week now has a game without a pick.
    context.week.matches.set(context.games.cancelled.id, { ...context.games.cancelled, status: MatchStatus.SCHEDULED });

    await expectRefused(
      context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.sunday, 2, 'away')] }),
      'PREDICTION_WEEK_INCOMPLETE');
    expect(context.weekStatus()).toBe(ContestEntryStatus.SUBMITTED);
  });

  it('keeps the tiebreaker changeable after the first kickoff until its own game kicks off, then refuses it with 409 CONTEST_ENTRY_LOCKED', async () => {
    const context = await kickedOff();
    const changed = await context.service.saveGamePicks({ ...context.input, picks: [], tiebreakerValue: 47 });
    expect(changed).toMatchObject({ tiebreakerValue: 47, status: ContestEntryStatus.SUBMITTED });

    context.setNow(at(51));
    await expectRefused(context.service.saveGamePicks({ ...context.input, picks: [], tiebreakerValue: 30 }), 'CONTEST_ENTRY_LOCKED');
    expect((await context.service.getGamePicks(context.input)).tiebreakerValue).toBe(47);
  });

  it('reopens the tiebreaker once the slot\'s tiebreaker game is replaced by one still to start, keeping the guess, and locks it again at the new game\'s lock', async () => {
    const context = await kickedOff();
    context.setNow(at(51));
    await expectRefused(context.service.saveGamePicks({ ...context.input, picks: [], tiebreakerValue: 30 }), 'CONTEST_ENTRY_LOCKED');

    // Sunday's game is moved out of the week, and the rule replaces it with Monday's, locking at its kickoff.
    const { monday } = context.games;
    const dated = (match: SportEventRoundMatchResults) => ({ ...match, scheduledDate: at(80), games: match.games.map((game) => ({ ...game, locksAt: at(80) })) });
    context.week.putMatches([...context.week.matches.values()]
      .filter((match) => match.sportEventId === monday.sportEventId)
      .map((match) => ({ ...(match.id === monday.id ? dated(match) : match), slot: { ...match.slot, tiebreakerMatchId: monday.id } })));

    expect(await context.service.getGamePicks(context.input)).toMatchObject({ tiebreakerMatchId: monday.id, tiebreakerValue: 41 });
    await expect(context.service.saveGamePicks({ ...context.input, picks: [], tiebreakerValue: 30 })).resolves.toMatchObject({ tiebreakerValue: 30 });
    context.setNow(at(81));
    await expectRefused(context.service.saveGamePicks({ ...context.input, picks: [], tiebreakerValue: 35 }), 'CONTEST_ENTRY_LOCKED');
  });

  it('says why the tiebreaker takes no guess, and null while it does, exactly as a save of a guess is refused or taken, in every state of the week (#4613)', async () => {
    type Context = ReturnType<typeof setup>;
    const goLive = (context: Context, hours: number) => { context.setNow(at(hours)); context.setContestStatus(ContestStatus.ACTIVE); };
    const states: { state: string; arrange?: (context: Context) => unknown; options?: Parameters<typeof setup>[0]; asOtherTeam?: boolean; refusal: TiebreakerGuessRefusal | null; code?: string }[] = [
      { state: 'a draft week before its first kickoff', refusal: null },
      { state: 'a submitted week with its tiebreaker game still to start', arrange: async (context) => { await submitFullWeek(context); goLive(context, 3); }, refusal: null },
      { state: 'a submitted week whose tiebreaker game has locked', arrange: async (context) => { await submitFullWeek(context); goLive(context, 51); }, refusal: TiebreakerGuessRefusal.LOCKED, code: 'CONTEST_ENTRY_LOCKED' },
      { state: 'a week whose games have no lock yet', arrange: takeLocksAway, refusal: TiebreakerGuessRefusal.GAME_NOT_SET, code: 'CONTEST_ENTRY_LOCKED' },
      { state: 'a draft week after its first kickoff', arrange: (context) => { goLive(context, 3); }, refusal: TiebreakerGuessRefusal.PICKS_CLOSED, code: 'CONTEST_ENTRY_LOCKED' },
      { state: 'a final contest', arrange: (context) => { context.setContestStatus(ContestStatus.COMPLETED); }, refusal: TiebreakerGuessRefusal.PICKS_CLOSED, code: 'CONTEST_ENTRY_LOCKED' },
      { state: 'another team\'s entry', arrange: submitFullWeek, asOtherTeam: true, refusal: TiebreakerGuessRefusal.PICKS_CLOSED, code: 'ENTRY_ACCESS_DENIED' },
      { state: 'a contest with no tiebreaker', options: { tiebreaker: null }, refusal: TiebreakerGuessRefusal.NO_TIEBREAKER, code: 'CONTEST_TIEBREAKER_NOT_TAKEN' },
    ];
    for (const { state, arrange, options, asOtherTeam, refusal, code } of states) {
      const context = setup(options);
      await arrange?.(context);
      const input = asOtherTeam ? { ...context.input, actorUserId: context.bob.id } : context.input;

      expect([state, (await context.service.getGamePicks(input)).tiebreakerRefusal]).toEqual([state, refusal]);
      const save = context.service.saveGamePicks({ ...input, picks: [], tiebreakerValue: 30 });
      if (code === undefined) await expect(save).resolves.toMatchObject({ tiebreakerValue: 30, tiebreakerRefusal: null });
      else await expectRefused(save, code);
    }
  });

  it('refuses a guess on a week whose games have no lock yet by saying its game is not set, never that it has started', async () => {
    const context = setup();
    takeLocksAway(context);
    await expect(context.service.saveGamePicks({ ...context.input, picks: [], tiebreakerValue: 30 })).rejects.toThrow(/not set yet/);
  });

  it('calls the tiebreaker of a finished week locked, not still to open, though its game never got a lock', async () => {
    const context = setup();
    await submitFullWeek(context);
    takeLocksAway(context);
    context.world.sportEvents.set(context.sportEvent.id, { ...expectDefined(context.world.sportEvents.get(context.sportEvent.id)), status: SportEventStatus.COMPLETED });

    expect((await context.service.getGamePicks(context.input)).tiebreakerRefusal).toBe(TiebreakerGuessRefusal.LOCKED);
  });

  it('takes a save that sends no guess to a contest with no tiebreaker, which clears nothing', async () => {
    const context = setup({ tiebreaker: null });
    await expect(context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.sunday, 1)], tiebreakerValue: null }))
      .resolves.toMatchObject({ pickedCount: 1, tiebreakerValue: null });
  });

  it('refuses taking the tiebreaker away from a submitted week after the first kickoff with 409 CONTEST_TIEBREAKER_MISSING', async () => {
    const context = await kickedOff();
    await expectRefused(context.service.saveGamePicks({ ...context.input, picks: [], tiebreakerValue: null }), 'CONTEST_TIEBREAKER_MISSING');
    expect(context.weekStatus()).toBe(ContestEntryStatus.SUBMITTED);
  });

  it('refuses any change to a week left in draft at the first kickoff with 409 CONTEST_ENTRY_LOCKED', async () => {
    const context = setup();
    await context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.sunday, 1)] });
    context.setNow(at(3));
    context.setContestStatus(ContestStatus.ACTIVE);

    await expectRefused(
      context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.monday, 2)] }),
      'CONTEST_ENTRY_LOCKED');
  });
});

describe('PredictionService.getGamePicks — what each viewer sees', () => {
  it('shows the owner every pick of its week before any game starts, and another team none of them', async () => {
    const context = setup();
    await submitFullWeek(context);

    const own = await context.service.getGamePicks(context.input);
    const other = await context.service.getGamePicks({ ...context.input, actorUserId: context.bob.id });

    expect(own.ownEntry).toBe(true);
    expect(own.games.map((game) => game.pick?.confidence)).toEqual([3, 1, 2]);
    expect(other.ownEntry).toBe(false);
    expect(other.submitRefusal).toBe(PicksSubmitRefusal.PICKS_CLOSED);
    expect(other.games.map((game) => game.pick)).toEqual([null, null, null]);
    expect(other.pickedCount).toBe(0);
  });

  it('reads a pick\'em week as PICK_EM in its mode, each game offering its own two teams, with no points yet and every confidence value still to win', async () => {
    const context = setup();
    await submitFullWeek(context);

    const view = await context.service.getGamePicks(context.input);

    expect(view).toMatchObject({ contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE, tiebreakerValue: 41, points: 0, maxPossiblePoints: 6 });
    const thursday = expectDefined(view.games.find((game) => game.match.id === context.games.thursday.id));
    expect(thursday.sides.map((side) => side.predictedTeam)).toEqual(thursday.sides.map((side) => side.team));
    // Nothing to mark while the pick can still change.
    expect(thursday.pickScore).toBeNull();
  });

  it('scores each pick of a confidence week as its game is played: its value when correct, nothing on a loss or a tie', async () => {
    const context = setup();
    await submitFullWeek(context);
    const { thursday, sunday, monday } = context.games;
    context.week.putMatches([
      withHomeAway(thursday, { status: MatchStatus.COMPLETED, winnerSide: 'HOME', homeScore: 24, awayScore: 17 }),
      withHomeAway(monday, { status: MatchStatus.COMPLETED, winnerSide: null, homeScore: 20, awayScore: 20 }),
    ]);
    context.setContestStatus(ContestStatus.ACTIVE);
    context.setNow(at(3));

    const view = await context.service.getGamePicks(context.input);
    expect(view).toMatchObject({ points: 3, maxPossiblePoints: 5 });
    // Sunday's pick can still change, so it has no outcome yet; once its game locks it is pending.
    expect(view.games.map((game) => [game.match.id, game.pickScore])).toEqual([
      [thursday.id, { outcome: 'CORRECT', points: 3 }],
      [monday.id, { outcome: 'BUSTED', points: 0 }],
      [sunday.id, null],
    ]);
    context.setNow(at(51));
    const locked = await context.service.getGamePicks(context.input);
    expect(locked.games.find((game) => game.match.id === sunday.id)?.pickScore).toEqual({ outcome: 'PENDING', points: null });
  });

  it.each([
    ['reads the week\'s results once', PICK_EM_ATS_SCORING, 'BUSTED', 1],
    ['reads no result', PICK_EM_SCORING, 'CORRECT', 0],
  ] as const)('%s for a week under way scored as its pool says (#4064), a favourite that wins by less than its spread being lost only against it', async (_reads, scoring, outcome, reads) => {
    const context = setup({ scoring });
    const { week, service, input, games } = context;
    await submitFullWeek(context);
    week.putMatches([withHomeAway(games.thursday, { status: MatchStatus.COMPLETED, winnerSide: 'HOME', homeScore: 24, awayScore: 21, homeSpread: -7 })]);
    context.setContestStatus(ContestStatus.ACTIVE);
    context.setNow(at(3));
    const slotResults = jest.spyOn(GameResultsReader.prototype, 'slotResults');

    const view = await service.getGamePicks(input);

    expect(view.games.find((game) => game.match.id === games.thursday.id)?.pickScore?.outcome).toBe(outcome);
    expect(slotResults).toHaveBeenCalledTimes(reads);
    slotResults.mockRestore();
  });

  describe('once the week has settled (#4064)', () => {
    /** Alice's full week, played with Thursday won and Monday tied, then settled: Thursday's and Monday's picks saved, Sunday's not, its game completed by hand with no result. */
    async function settledWeek({ submitted }: { submitted: boolean }) {
      const context = setup();
      const { service, input, pick, games, week, world, contest, entrySlotId } = context;
      if (submitted) await submitFullWeek(context);
      else await service.saveGamePicks({ ...input, picks: [pick(games.thursday, 3), pick(games.monday, 1)] });
      week.putMatches([
        withHomeAway(games.thursday, { status: MatchStatus.COMPLETED, winnerSide: 'HOME', homeScore: 24, awayScore: 17 }),
        withHomeAway(games.monday, { status: MatchStatus.COMPLETED, winnerSide: null, homeScore: 20, awayScore: 20 }),
      ]);
      const picks = submitted ? [...week.predictions.values()] : [];
      const saved = new Map([[games.thursday.id, { result: PickOutcome.CORRECT, points: 3 }], [games.monday.id, { result: PickOutcome.BUSTED, points: 0 }]]);
      await week.predictionRepo().saveSettled({
        contestId: contest.id, sportEventRoundMatchIds: [games.thursday.id, games.sunday.id, games.monday.id],
        picks: picks.flatMap((row) => { const settled = saved.get(row.sportEventRoundMatchId); return settled ? [{ predictionId: row.id, settled: { ...settled, sportEventParticipantId: expectDefined(row.sportEventParticipantId) } }] : []; }),
      });
      context.setContestStatus(ContestStatus.COMPLETED);
      await world.slotStandingRepo().saveSettledSlots(contest.id, [{ contestSeasonSlotId: entrySlotId, tiebreakerActual: null, countedGameCount: 3 }]);
      return context;
    }

    it('shows each pick as its settlement saved it after a game is corrected, one with nothing saved as still undecided, and the points saved as all the week can reach', async () => {
      const { service, input, week, games } = await settledWeek({ submitted: true });
      week.putMatches([withHomeAway(games.thursday, { status: MatchStatus.COMPLETED, winnerSide: 'AWAY', homeScore: 17, awayScore: 24 })]);

      const view = await service.getGamePicks(input);

      expect([view.points, view.maxPossiblePoints]).toEqual([3, 3]);
      expect(new Map(view.games.map((game) => [game.match.id, game.pickScore]))).toEqual(new Map([
        [games.thursday.id, { outcome: 'CORRECT', points: 3 }],
        [games.monday.id, { outcome: 'BUSTED', points: 0 }],
        [games.sunday.id, { outcome: 'PENDING', points: null }],
      ]));
    });

    it('scores none of the picks of a week that was never submitted, which counted for nothing', async () => {
      const { service, input } = await settledWeek({ submitted: false });

      const view = await service.getGamePicks(input);

      expect([view.points, view.maxPossiblePoints, view.pickedCount]).toEqual([null, null, 2]);
      expect(view.games.map((game) => game.pickScore)).toEqual([null, null, null]);
    });
  });

  it('gives each side of a played game its outcome, a tie as TIED on both, and sends no score, which the screen never shows (#4064)', async () => {
    const context = setup();
    const { thursday, sunday, monday } = context.games;
    context.week.putMatches([
      withHomeAway(thursday, { status: MatchStatus.COMPLETED, winnerSide: 'HOME', homeScore: 24, awayScore: 17 }),
      withHomeAway(monday, { status: MatchStatus.COMPLETED, winnerSide: null, homeScore: 20, awayScore: 20 }),
    ]);

    const view = await context.service.getGamePicks(context.input);
    const result = (matchId: string) => expectDefined(view.games.find((game) => game.match.id === matchId)).sides.map((side) => [side.homeAway, side.outcome]);
    expect(result(thursday.id)).toEqual(expect.arrayContaining([['HOME', 'WON'], ['AWAY', 'LOST']]));
    expect(result(monday.id)).toEqual(expect.arrayContaining([['HOME', 'TIED'], ['AWAY', 'TIED']]));
    expect(result(sunday.id).map(([, outcome]) => outcome)).toEqual(['PENDING', 'PENDING']);
    expect(view.games.flatMap((game) => game.sides).some((side) => 'score' in side)).toBe(false);
  });

  it('says which games the owner can pick now: every one before the week starts, then only those not locked, and none on another team\'s entry', async () => {
    const context = setup();
    await submitFullWeek(context);
    const { thursday, sunday, monday } = context.games;
    const pickable = async (actorUserId: string) => (await context.service.getGamePicks({ ...context.input, actorUserId })).games
      .filter((game) => game.canPick).map((game) => game.match.id);

    expect(await pickable(context.alice.id)).toEqual([thursday.id, monday.id, sunday.id]);
    context.setContestStatus(ContestStatus.ACTIVE);
    context.setNow(at(3));
    expect(await pickable(context.alice.id)).toEqual([sunday.id]);
    expect(await pickable(context.bob.id)).toEqual([]);
  });

  it('leaves the confidence values locked picks hold out of those offered, and tells another team nothing by them until the picks are revealed', async () => {
    const context = setup();
    await submitFullWeek(context);
    context.setNow(at(3));

    // Thursday (3) and Monday (1) have locked; the contest is not live, so neither is revealed.
    expect((await context.service.getGamePicks(context.input)).confidenceValues).toEqual([2]);
    expect((await context.service.getGamePicks({ ...context.input, actorUserId: context.bob.id })).confidenceValues).toEqual([3, 2, 1]);
  });

  it('hides another team\'s tiebreaker until its game kicks off, then shows it', async () => {
    const context = setup();
    await submitFullWeek(context);
    context.setContestStatus(ContestStatus.ACTIVE);
    context.setNow(at(3));
    expect((await context.service.getGamePicks({ ...context.input, actorUserId: context.bob.id })).tiebreakerValue).toBeNull();

    context.setNow(at(51));
    expect((await context.service.getGamePicks({ ...context.input, actorUserId: context.bob.id })).tiebreakerValue).toBe(41);
  });

  it('reveals to another team only the pick of a game that has kicked off once the contest is live', async () => {
    const context = setup();
    await submitFullWeek(context);
    context.setContestStatus(ContestStatus.ACTIVE);
    context.setNow(at(3));

    const other = await context.service.getGamePicks({ ...context.input, actorUserId: context.bob.id });
    expect(other.games.map((game) => [game.match.id, game.revealed, game.locked, game.pick?.confidence ?? null])).toEqual([
      ['game-1', true, true, 3],
      // A game with no scheduled time kicks off at the event's start, which has passed.
      ['game-3', true, true, 1],
      ['game-2', false, false, null],
    ]);
  });

  it('names each game\'s two teams and gives a game with no time its event\'s start as kickoff, marked as not its own scheduled time', async () => {
    const context = setup();
    const view = await context.service.getGamePicks(context.input);
    const monday = expectDefined(view.games.find((game) => game.match.id === 'game-3'));
    expect(monday.kickoff).toEqual(context.sportEvent.startDate);
    expect(monday.kickoffScheduled).toBe(false);
    expect(expectDefined(view.games.find((game) => game.match.id === 'game-1')).kickoffScheduled).toBe(true);
    expect(pickSideOf(monday, HOME_SIDE).team?.name).toBe('Home 3');
    expect(pickSideOf(monday, AWAY_SIDE).team?.name).toBe('Away 3');
  });

  it('lists each game\'s sides in side order, each with where it plays game 1 and its team', async () => {
    const context = setup();
    const view = await context.service.getGamePicks(context.input);
    const monday = expectDefined(view.games.find((game) => game.match.id === 'game-3'));
    expect(monday.sides.map((side) => [side.sideNumber, side.homeAway, side.team?.name ?? null])).toEqual([
      [1, HomeAway.AWAY, 'Away 3'],
      [2, HomeAway.HOME, 'Home 3'],
    ]);
  });

  it.each([
    { pool: 'against the spread', scoring: PICK_EM_ATS_SCORING, shown: [[3.5, -3.5], [0, 0], [null, null]] },
    { pool: 'straight up', scoring: PICK_EM_SCORING, shown: [[null, null], [null, null], [null, null]] },
  ])('gives each side its own spread only in a pool against it: $pool (#4613), the favourite\'s below zero, its opponent\'s above, 0 on both of an even line, none on both before it is set', async ({ scoring, shown }) => {
    const context = setup({ scoring });
    const { thursday, sunday } = context.games;
    context.week.putMatches([withHomeAway(thursday, { homeSpread: -3.5 }), withHomeAway(sunday, { homeSpread: 0 })]);

    const { games } = await context.service.getGamePicks(context.input);

    expect(['game-1', 'game-2', 'game-3'].map((id) => expectDefined(games.find((game) => game.match.id === id)).sides.map((side) => side.spread))).toEqual(shown);
  });
});

describe('PredictionService.previewGames on a pick\'em setup, before it is saved', () => {
  const CONFIDENCE = { contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE, rankedTopN: null } as const;

  it('lists the week\'s games without the cancelled one, with the trial picks and the setup\'s mode', async () => {
    const context = setup();

    const preview = await context.service.previewGames({
      viewer: { isRootAdmin: false },
      sportEventId: context.sportEvent.id,
      rules: CONFIDENCE,
      picks: [context.pick(context.games.thursday, 3), context.pick(context.games.sunday, 1, 'away')],
    });

    expect(preview.mode).toBe(PickEmMode.CONFIDENCE);
    expect([preview.entryMethod, preview.onePickPerRound]).toEqual([ContestEntryMethod.GAME_PICKS, false]);
    expect(preview.gameCount).toBe(3);
    expect(preview.confidenceValues).toEqual([3, 2, 1]);
    expect(preview.games.map((row) => row.match.matchNumber)).toEqual([1, 3, 2]);
    expect(preview.pickedCount).toBe(2);
    expect(preview.games[0].pick).toMatchObject({ sportEventParticipantId: homeAwayOf(context.games.thursday).homeSportEventParticipantId, fedSeasonSeatId: null, confidence: 3 });
    expect(context.storedPicks()).toEqual([]);
  });

  it('says a survivor setup picks on a week\'s games, one pick a week, so the screen draws them as one choice', async () => {
    const context = setup();

    const preview = await context.service.previewGames({
      viewer: { isRootAdmin: false },
      sportEventId: context.sportEvent.id,
      rules: { contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: false },
      picks: [],
    });

    expect([preview.contestType, preview.entryMethod, preview.onePickPerRound]).toEqual([ContestType.SURVIVOR, ContestEntryMethod.GAME_PICKS, true]);
  });

  it('takes the pick just tapped on the trial picks as a save would: a change of team keeps its confidence value, a first pick takes the highest value free, and a value another pick holds is exchanged', async () => {
    const context = setup();
    const { thursday, sunday, monday } = context.games;
    const after = async (change: Omit<ReturnType<typeof context.pick>, 'confidence'> & { confidence?: number | null }) => {
      const preview = await context.service.previewGames({
        viewer: { isRootAdmin: false }, sportEventId: context.sportEvent.id, rules: CONFIDENCE, picks: [context.pick(thursday, 3), context.pick(sunday, 1)], change,
      });
      return [thursday, sunday, monday].map((game) => {
        const pick = preview.games.find((row) => row.match.id === game.id)?.pick;
        return [pick?.sportEventParticipantId, pick?.confidence];
      });
    };
    const team = (game: typeof thursday, side: 'home' | 'away' = 'home') => context.pick(game, null, side).sportEventParticipantId;
    const sundayAway = { sportEventRoundMatchId: sunday.id, sportEventParticipantId: team(sunday, 'away'), fedSeasonSeatId: null };

    const none = [undefined, undefined];
    expect(await after(sundayAway)).toEqual([[team(thursday), 3], [team(sunday, 'away'), 1], none]);
    expect(await after(context.tap(monday))).toEqual([[team(thursday), 3], [team(sunday), 1], [team(monday), 2]]);
    expect(await after(context.pick(sunday, 3))).toEqual([[team(thursday), 1], [team(sunday), 3], none]);
    expect(context.storedPicks()).toEqual([]);
  });

  it('drops a confidence value the setup does not take, keeping the pick', async () => {
    const context = setup();

    const preview = await context.service.previewGames({
      viewer: { isRootAdmin: false },
      sportEventId: context.sportEvent.id,
      rules: { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null },
      picks: [context.pick(context.games.thursday, 3)],
    });

    expect(preview.mode).toBe(PickEmMode.STRAIGHT_UP);
    expect(preview.games[0].pick).toMatchObject({ confidence: null });
  });

  it('locks the games that have kicked off (one with no time yet at its event\'s start) and leaves Sunday\'s open, as they will be once the contest opens', async () => {
    const context = setup();
    context.setNow(at(3));

    const preview = await context.service.previewGames({ viewer: { isRootAdmin: false }, sportEventId: context.sportEvent.id, rules: CONFIDENCE, picks: [] });

    expect(preview.games.map((row) => row.locked)).toEqual([true, true, false]);
  });


});

describe('PredictionService — a pick\'em with no pick\'em settings (#2018)', () => {
  it('refuses to read a week of a pick\'em whose scoring has no pick\'em settings, rather than reading it straight up', async () => {
    const context = setup();
    const configuration = expectDefined([...context.world.configurations.values()].find((row) => row.contestId === context.contest.id));
    context.world.configurations.set(configuration.id, { ...configuration, scoring: CORRECT_PICK_SCORING });

    await expect(context.service.getGamePicks(context.input)).rejects.toThrow(PickEmRulesMissingError);
  });
});

describe('PredictionService — a ranked pick\'em\'s slate (#2165)', () => {
  /** A top 25 confidence week whose poll ranks Thursday's home team 3rd and Monday's away team 25th, and Sunday's teams 26th or not at all. */
  function rankedWeek() {
    const context = setup({ rankedTopN: 25 });
    const { thursday, sunday, monday } = context.games;
    context.setPoll([[thursday, 'home', 3], [monday, 'away', 25], [sunday, 'home', 26]]);
    return context;
  }

  it('shows every week game with its sides\' poll ranks, marks only the ranked ones in the slate, and counts the slate alone', async () => {
    const context = rankedWeek();
    const { thursday, sunday, monday } = context.games;

    const view = await context.service.getGamePicks(context.input);

    expect(view.slate).toEqual({ rankedTopN: 25, setAt: at(-48) });
    expect(view.gameCount).toBe(2);
    expect(view.games.map((game) => [game.match.id, game.inSlate, game.canPick])).toEqual([[thursday.id, true, true], [monday.id, true, true], [sunday.id, false, false]]);
    const thursdayView = expectDefined(view.games.find((game) => game.match.id === thursday.id));
    expect(Object.fromEntries(thursdayView.sides.map((side) => [side.homeAway, side.pollRank]))).toEqual({ [HomeAway.HOME]: 3, [HomeAway.AWAY]: null });
  });

  it('refuses a pick on a week game outside the slate with 422 PREDICTION_GAME_NOT_IN_SLATE, storing nothing', async () => {
    const context = rankedWeek();
    await expectRefused(
      context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.sunday, 1)] }),
      'PREDICTION_GAME_NOT_IN_SLATE');
    expect(context.storedPicks()).toEqual([]);
  });

  it('gives confidence values 1 to the slate\'s size, refusing 3 in a two-game slate with 422 PREDICTION_CONFIDENCE_INVALID', async () => {
    const context = rankedWeek();
    await expectRefused(
      context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.thursday, 3)] }),
      'PREDICTION_CONFIDENCE_INVALID');
  });

  it('submits a week once every slate game is picked, with the tiebreaker on the week\'s latest game even though it is outside the slate', async () => {
    const context = rankedWeek();
    const { thursday, sunday, monday } = context.games;

    await context.service.saveGamePicks({ ...context.input, picks: [context.pick(thursday, 2), context.pick(monday, 1, 'away')], tiebreakerValue: 41 });
    const view = await context.service.submitGamePicks(context.input);

    expect(view.status).toBe(ContestEntryStatus.SUBMITTED);
    expect(view.tiebreakerMatchId).toBe(sunday.id);
  });

  it('before the week\'s poll arrives, lists the week\'s games with none in the slate, refuses a pick with 409 PREDICTION_SLATE_NOT_SET and refuses a submit the same way', async () => {
    const context = setup({ rankedTopN: 25 });

    const view = await context.service.getGamePicks(context.input);

    expect(view).toMatchObject({ slate: { rankedTopN: 25, setAt: null }, gameCount: 0, submitRefusal: PicksSubmitRefusal.SLATE_NOT_SET });
    expect(view.games.every((game) => !game.inSlate && !game.canPick)).toBe(true);
    await expectRefused(
      context.service.saveGamePicks({ ...context.input, picks: [context.pick(context.games.thursday, 1)] }),
      'PREDICTION_SLATE_NOT_SET');
    await expectRefused(context.service.submitGamePicks(context.input), 'PREDICTION_SLATE_NOT_SET');
  });

  it('answers a contest with no top N with no slate and every game in it, as before', async () => {
    const context = setup();
    const view = await context.service.getGamePicks(context.input);
    expect(view.slate).toBeNull();
    expect(view.games.every((game) => game.inSlate && game.sides.every((side) => side.pollRank === null))).toBe(true);
  });
});
