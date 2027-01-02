/**
 * PredictionService on a bracket contest (#721): one entry fills in an eight-team knockout before
 * it starts — later games offer the teams its own picks sent there, a changed pick clears the
 * picks that followed from it, the tiebreaker rides with the picks and is needed to submit — and
 * once the event is under way its picks are scored and revealed. Against an in-memory world, so
 * each test asserts the stored picks, the entry's status and the view rather than the calls.
 */
import { calledVia, viaMemberRequest } from '../../support/in-memory-background-jobs';
import { NO_BRACKET_SEATS } from '../../support/no-bracket-seats';
import { NO_POLLS } from '../../support/week-polls';
import { AWAY_SIDE, HOME_SIDE, MatchSide, pickSideOf, predictedHomeAndAway, withHomeAway } from '../../support/match-sides';
import { expect } from '@jest/globals';
import {
  CodedError, PicksSubmitRefusal,
  ContestEntryStatus,
  ContestStatus,
  GameSidePickRefusal,
  SportEventParticipantStatus,
  PickOutcome,
  ContestEntryMethod,
  ContestType,
  CompetitionFieldSource,
  PlayInLinkTargetKind,
  PlayInOutcome,
  contestEntrySlotStatus,
  contestEntrySlotTiebreaker,
  type ContestEntry,
  type SportEventRoundMatchResults,
  TiebreakerGuessRefusal,
  TiebreakerKind,
  PickHolderKind,
} from '@poolmaster/shared/domain';
import { ContestService } from '../../../packages/core-api/src/modules/contests/service';
import { PredictionService, type GamePickGame, type GamePicksView } from '../../../packages/core-api/src/modules/selections/prediction-service';
import type { EventBracketSeats } from '../../../packages/core-api/src/modules/events/event-bracket-seats-reader';
import {
  EIGHT_SEEDS,
  NFL_SEEDS,
  bracketPick,
  eightTeamBracket,
  nflPlayoff,
  withResults,
  type GameResult,
} from '../../support/bracket-fixtures';
import { expectDefined } from '../../support/expect-defined';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { InMemoryGamePicks } from '../../support/in-memory-game-picks';
import { knockoutScoring } from '../../support/scoring-fixtures';
import { testDomainEvents } from '../../support/domain-events';
import { entrySlotOfEventInFixture } from '../../support/contest-rows';
import { testEventResults } from '../../support/event-results';
import { UNCONTENDED_EVENT_ROWS } from '../../support/in-memory-sport-events';
import { contestTypeDefinitions } from '../../support/contest-type-definitions';

const HOUR = 60 * 60 * 1000;
/** The test's clock starts two hours before the bracket's first tip-off. */
const NOW = new Date('2027-03-18T14:00:00.000Z');
const at = (offsetHours: number) => new Date(NOW.getTime() + offsetHours * HOUR);
const T0 = new Date('2027-03-01T00:00:00.000Z');

/** Every game picked to the better seed: T1 wins it all. */
const CHALK = [
  bracketPick(1, 'T1'), bracketPick(2, 'T4'), bracketPick(3, 'T2'), bracketPick(4, 'T3'),
  bracketPick(5, 'T1'), bracketPick(6, 'T2'), bracketPick(7, 'T1'),
].map((each) => ({ ...each, confidence: null }));

function setup(options: {
  bracket?: SportEventRoundMatchResults[];
  seeds?: ReadonlyMap<string, number | null>;
  seats?: (bracket: readonly SportEventRoundMatchResults[]) => EventBracketSeats;
  /** Another event's seats, answered for any event but this one: the other tournament of the same league. */
  otherEventSeats?: EventBracketSeats;
  /** The contest covers this round on, as a second-chance bracket starting after the first round does. */
  coversFromRound?: number;
} = {}) {
  const world = new InMemoryContestWorld();
  const games = new InMemoryGamePicks(world);
  const league = world.addLeague();
  const alice = world.addUser({ email: 'alice@example.com' });
  const bob = world.addUser({ email: 'bob@example.com' });
  const aliceSquad = world.addSquad(league.id, 'Alice FC');
  const bobSquad = world.addSquad(league.id, 'Bob United');
  world.addSquadMember(aliceSquad.id, alice.id);
  world.addSquadMember(bobSquad.id, bob.id);

  const sportEvent = world.addSportEvent({ name: 'Regional', startDate: at(2) });
  const bracket = (options.bracket ?? eightTeamBracket()).map((match) => ({ ...match, sportEventId: sportEvent.id }));
  games.addBracket(bracket, options.seeds ?? EIGHT_SEEDS);
  const eventSeats = options.seats?.(bracket) ?? null;
  const contest = world.addContest(league.id, {
    name: 'Bracket pool',
    status: ContestStatus.OPEN,
    contestType: ContestType.BRACKET,
    sportEventIds: [sportEvent.id],
    ...(options.coversFromRound === undefined ? {} : { coveredSeasonSlotIds: seasonSlotsFromRound(world, sportEvent.id, bracket, options.coversFromRound) }),
  });
  world.addConfiguration(contest.id, {
    rules: { contestType: ContestType.BRACKET },
    tiebreaker: { kind: TiebreakerKind.GAME_TOTAL_POINTS, min: 0, max: 999 },
    // 1, 2, 4 and 8 for a correct pick in rounds 1 to 4, and a point per seed of an upset.
    scoring: knockoutScoring({ pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 1 }),
  });
  // The bracket's entry slot (#2016): the one row its status and tiebreaker are kept on.
  const entrySlotId = expectDefined(entrySlotOfEventInFixture(contest, sportEvent.id) ?? undefined);
  const aliceEntry: ContestEntry = {
    id: 'entry-alice', contestId: contest.id, squadId: aliceSquad.id, entryNumber: 1, name: 'Alice FC',
    slots: [{ contestSeasonSlotId: entrySlotId, status: ContestEntryStatus.DRAFT }], createdAt: T0, updatedAt: T0,
  };
  world.entries.set(aliceEntry.id, aliceEntry);

  let now = NOW;
  const service = calledVia(new PredictionService({ entryDetails: new ContestService(world.contestServiceDeps()), eventResults: testEventResults(), ...UNCONTENDED_EVENT_ROWS,
    contestTypeDefinitions,
    polls: NO_POLLS,
    seats: eventSeats === null ? NO_BRACKET_SEATS : { findForEvent: async (id: string) => (id === sportEvent.id ? eventSeats : options.otherEventSeats ?? null) },
    domainEvents: testDomainEvents(),
    contests: world.contestRepo(),
    configurations: world.configurationRepo(),
    entries: world.entryRepo(),
    squads: world.squadRepo(),
    squadMemberships: world.squadMembershipRepo(),
    sportEvents: world.sportEventRepo(),
    ...games.gameReaders(),
    slotStandings: world.slotStandingRepo(),
    field: games.fieldRepo(),
    participants: games.participantRepo(),
    predictions: games.predictionRepo(), gamePicks: games.gamePicks(),
    now: () => now,
  }), viaMemberRequest);

  const input = { contestId: contest.id, entryId: aliceEntry.id, contestSeasonSlotId: entrySlotId, actorUserId: alice.id };
  const entry = () => expectDefined(world.entries.get(aliceEntry.id));
  return {
    world, games, service, input, alice, bob, contest, sportEventId: sportEvent.id,
    status: () => contestEntrySlotStatus(entry(), entrySlotId),
    tiebreaker: () => contestEntrySlotTiebreaker(entry(), entrySlotId),
    storedPicks: () => [...games.predictions.values()]
      .map((row) => [row.sportEventRoundMatchId, row.sportEventParticipantId] as const)
      .sort((left, right) => left[0].localeCompare(right[0], undefined, { numeric: true })),
    /** Each stored pick's game and the number of the side it was written with. */
    storedSides: () => [...games.predictions.values()]
      .map((row) => [row.sportEventRoundMatchId, games.pickedSideNumbers.get(row.id)] as const)
      .sort((left, right) => left[0].localeCompare(right[0], undefined, { numeric: true })),
    setNow: (when: Date) => { now = when; },
    goLive: () => {
      now = at(3);
      world.contests.set(contest.id, { ...expectDefined(world.contests.get(contest.id)), status: ContestStatus.ACTIVE });
    },
    playGames: (results: ReadonlyMap<number, GameResult>) => {
      games.putMatches(withResults([...games.matches.values()], results));
    },
  };
}

/** The event's Season slots whose rounds are `fromRound` or later. */
function seasonSlotsFromRound(world: InMemoryContestWorld, sportEventId: string, bracket: readonly SportEventRoundMatchResults[], fromRound: number): string[] {
  const laterDefinitions = new Set(bracket.filter((match) => match.roundNumber >= fromRound).map((match) => match.slot.slotDefinitionId));
  return world.coverageOfEvents([sportEventId]).coveredSeasonSlotIds
    .filter((seasonSlotId) => laterDefinitions.has(expectDefined(world.seasonSlots.get(seasonSlotId)).slotDefinitionId));
}

async function expectRefused(promise: Promise<unknown>, code: string): Promise<CodedError> {
  const error = await promise.then(() => undefined, (caught: unknown) => caught);
  if (!(error instanceof CodedError)) throw new Error(`expected a CodedError ${code}, got ${String(error)}`);
  expect(error).toMatchObject({ code });
  return error;
}

const game = (view: GamePicksView, matchNumber: number) => expectDefined(view.games.find((each) => each.match.matchNumber === matchNumber));
const predicted = (view: GamePicksView, matchNumber: number) => {
  const each = game(view, matchNumber);
  return predictedHomeAndAway(each);
};

describe('PredictionService on a bracket — filling it in', () => {
  it('reads a fresh bracket as BRACKET with no mode, the first round\'s real teams and the later games still to be decided', async () => {
    const context = setup();
    const view = await context.service.getGamePicks(context.input);

    expect(view).toMatchObject({ contestType: ContestType.BRACKET, mode: null, gameCount: 7, pickedCount: 0, tiebreakerValue: null, submitRefusal: PicksSubmitRefusal.PICKS_INCOMPLETE });
    expect(predicted(view, 1)).toEqual(['T1', 'T8']);
    expect(predicted(view, 5)).toEqual([null, null]);
    expect(game(view, 5).sides.map((side) => side.team)).toEqual([null, null]);
  });

  it('names each team with its seed in the event, so the bracket can show it beside the name, and no seed for a team the field leaves unseeded', async () => {
    const context = setup({ seeds: new Map([...EIGHT_SEEDS, ['T8', null]]) });
    const view = await context.service.getGamePicks(context.input);

    expect(pickSideOf(game(view, 1), HOME_SIDE).predictedTeam).toMatchObject({ sportEventParticipantId: 'T1', name: 'Team T1', seedNumber: 1 });
    expect(pickSideOf(game(view, 1), HOME_SIDE).team).toMatchObject({ sportEventParticipantId: 'T1', seedNumber: 1 });
    expect(pickSideOf(game(view, 1), AWAY_SIDE).predictedTeam).toMatchObject({ sportEventParticipantId: 'T8', seedNumber: null });
  });

  it('saves picks through to the final in one request, each later game offering the teams picked to win the games before it', async () => {
    const context = setup();
    const view = await context.service.saveGamePicks({ ...context.input, picks: CHALK });

    expect(context.storedPicks()).toEqual(CHALK.map((each) => [each.sportEventRoundMatchId, each.sportEventParticipantId]));
    expect(predicted(view, 5)).toEqual(['T1', 'T4']);
    expect(predicted(view, 7)).toEqual(['T1', 'T2']);
    expect(view.pickedCount).toBe(7);
  });

  it('writes each pick with the side its team is on, a later game\'s the side the entry\'s earlier pick sends its team to (#2046)', async () => {
    const context = setup();
    // Every first-round pick is its game's home team (side 2). T4 comes through game 2, which sends
    // its winner to game 5's away side (1); T3 through game 4 to game 6's away side, and on through
    // game 6 to the final's away side.
    const picks = [
      bracketPick(1, 'T1'), bracketPick(2, 'T4'), bracketPick(3, 'T2'), bracketPick(4, 'T3'),
      bracketPick(5, 'T4'), bracketPick(6, 'T3'), bracketPick(7, 'T3'),
    ].map((each) => ({ ...each, confidence: null }));

    await context.service.saveGamePicks({ ...context.input, picks });

    expect(context.storedSides().map(([, sideNumber]) => sideNumber)).toEqual([2, 2, 2, 2, 1, 1, 1]);
  });

  it('writes a reseeded round\'s pick with the side the entry\'s own Wild Card picks seat its team on (#2046)', async () => {
    const context = setup({ bracket: nflPlayoff(), seeds: NFL_SEEDS });
    const wildCard = [bracketPick(1, 'AFC-7'), bracketPick(2, 'AFC-3'), bracketPick(3, 'AFC-5'), bracketPick(4, 'NFC-2'), bracketPick(5, 'NFC-3'), bracketPick(6, 'NFC-4')];
    await context.service.saveGamePicks({ ...context.input, picks: wildCard.map((each) => ({ ...each, confidence: null })) });

    // Game 7 pairs AFC-1 at home (side 2) with AFC-7 away (side 1).
    await context.service.saveGamePicks({ ...context.input, picks: [{ ...bracketPick(7, 'AFC-7'), confidence: null }] });

    expect(context.storedSides().find(([matchId]) => matchId === bracketPick(7, 'AFC-7').sportEventRoundMatchId)?.[1]).toBe(1);
  });

  it('refuses a later pick naming a team the entry did not pick to get there with 422 PREDICTION_TEAM_NOT_IN_GAME, saving none of the request', async () => {
    const context = setup();
    await expectRefused(
      context.service.saveGamePicks({ ...context.input, picks: [{ ...bracketPick(1, 'T1'), confidence: null }, { ...bracketPick(5, 'T8'), confidence: null }] }),
      'PREDICTION_TEAM_NOT_IN_GAME');
    expect(context.storedPicks()).toEqual([]);
  });

  it('refuses a confidence value on a bracket pick with 422 PREDICTION_CONFIDENCE_INVALID', async () => {
    const context = setup();
    await expectRefused(
      context.service.saveGamePicks({ ...context.input, picks: [{ ...bracketPick(1, 'T1'), confidence: 1 }] }),
      'PREDICTION_CONFIDENCE_INVALID');
  });

  it('clears the picks of the two later rounds that followed from a changed first-round pick, in the same save', async () => {
    const context = setup();
    await context.service.saveGamePicks({ ...context.input, picks: CHALK });

    const view = await context.service.saveGamePicks({ ...context.input, picks: [{ ...bracketPick(1, 'T8'), confidence: null }] });

    expect(context.storedPicks()).toEqual([['m1', 'T8'], ['m2', 'T4'], ['m3', 'T2'], ['m4', 'T3'], ['m6', 'T2']]);
    expect(predicted(view, 5)).toEqual(['T8', 'T4']);
    expect(predicted(view, 7)).toEqual([null, 'T2']);
  });

  it('keeps the later picks a changed pick does not touch', async () => {
    const context = setup();
    await context.service.saveGamePicks({ ...context.input, picks: CHALK });

    // T4 to T5 in game 2 changes who T1 meets in game 5, not that T1 is picked to win it.
    await context.service.saveGamePicks({ ...context.input, picks: [{ ...bracketPick(2, 'T5'), confidence: null }] });

    expect(context.storedPicks()).toEqual([['m1', 'T1'], ['m2', 'T5'], ['m3', 'T2'], ['m4', 'T3'], ['m5', 'T1'], ['m6', 'T2'], ['m7', 'T1']]);
  });

  it('pairs a reseeded round from the entry\'s own Wild Card picks, as the NFL\'s Divisional round is', async () => {
    const context = setup({ bracket: nflPlayoff(), seeds: NFL_SEEDS });
    const wildCard = [bracketPick(1, 'AFC-7'), bracketPick(2, 'AFC-3'), bracketPick(3, 'AFC-5'), bracketPick(4, 'NFC-2'), bracketPick(5, 'NFC-3'), bracketPick(6, 'NFC-4')];

    const view = await context.service.saveGamePicks({ ...context.input, picks: wildCard.map((each) => ({ ...each, confidence: null })) });

    expect(predicted(view, 7)).toEqual(['AFC-1', 'AFC-7']);
    expect(predicted(view, 8)).toEqual(['AFC-3', 'AFC-5']);
    expect(predicted(view, 10)).toEqual(['NFC-2', 'NFC-3']);
  });
});

describe('PredictionService on a bracket — when its picks lock', () => {
  it('gives every game of a bracket the one lock the whole bracket is picked by, never each game\'s own', async () => {
    const context = setup();
    const view = await context.service.getGamePicks(context.input);
    const locks = new Set(view.games.map((game) => game.locksAt?.toISOString() ?? null));
    expect(locks.size).toBe(1);
    expect([...locks][0]).not.toBeNull();
  });

  it('gives a second-chance bracket\'s games the one lock of the round it starts in', async () => {
    const context = setup({ coversFromRound: 2 });
    const view = await context.service.getGamePicks(context.input);
    expect([...new Set(view.games.map((game) => game.match.roundNumber))]).toEqual([2, 3]);
    expect(new Set(view.games.map((game) => game.locksAt?.toISOString() ?? null)).size).toBe(1);
  });
});

describe('PredictionService on a bracket — the tiebreaker and submitting', () => {
  it('saves the tiebreaker with the picks onto the entry\'s row for the event and shows it to the owner', async () => {
    const context = setup();
    const view = await context.service.saveGamePicks({ ...context.input, picks: [], tiebreakerValue: 141 });

    expect(context.tiebreaker()).toBe(141);
    expect(view.tiebreakerValue).toBe(141);
  });

  it('leaves the tiebreaker as it is when a save does not mention it, and clears it when the save sends null', async () => {
    const context = setup();
    await context.service.saveGamePicks({ ...context.input, picks: [], tiebreakerValue: 141 });

    await context.service.saveGamePicks({ ...context.input, picks: [{ ...bracketPick(1, 'T1'), confidence: null }] });
    expect(context.tiebreaker()).toBe(141);

    await context.service.saveGamePicks({ ...context.input, picks: [], tiebreakerValue: null });
    expect(context.tiebreaker()).toBeNull();
  });

  it('refuses to submit a fully picked bracket without a tiebreaker with 409 CONTEST_TIEBREAKER_MISSING, leaving it in draft', async () => {
    const context = setup();
    await context.service.saveGamePicks({ ...context.input, picks: CHALK });

    await expectRefused(context.service.submitGamePicks(context.input), 'CONTEST_TIEBREAKER_MISSING');
    expect(context.status()).toBe(ContestEntryStatus.DRAFT);
  });

  it('refuses to submit a bracket with a game unpicked with 409 PREDICTION_WEEK_INCOMPLETE, before the missing tiebreaker', async () => {
    const context = setup();
    await context.service.saveGamePicks({ ...context.input, picks: CHALK.slice(0, 6) });

    await expectRefused(context.service.submitGamePicks(context.input), 'PREDICTION_WEEK_INCOMPLETE');
  });

  it('submits a bracket with every game picked and a tiebreaker, which it reports it can until then', async () => {
    const context = setup();
    const ready = await context.service.saveGamePicks({ ...context.input, picks: CHALK, tiebreakerValue: 140 });
    expect(ready.submitRefusal).toBeNull();

    const view = await context.service.submitGamePicks(context.input);
    expect(view.status).toBe(ContestEntryStatus.SUBMITTED);
    expect(view.submitRefusal).toBe(PicksSubmitRefusal.ALREADY_SUBMITTED);
  });

  it('sends a submitted bracket back to DRAFT when a changed pick clears the picks after it', async () => {
    const context = setup();
    await context.service.saveGamePicks({ ...context.input, picks: CHALK, tiebreakerValue: 140 });
    await context.service.submitGamePicks(context.input);

    // T7 over T2 in game 3 strands the pick of T2 in game 6.
    await context.service.saveGamePicks({ ...context.input, picks: [{ ...bracketPick(3, 'T7'), confidence: null }] });

    expect(context.status()).toBe(ContestEntryStatus.DRAFT);
    expect(context.storedPicks().map(([matchId]) => matchId)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm7']);
  });

  it('sends a submitted bracket back to DRAFT when its tiebreaker is taken away', async () => {
    const context = setup();
    await context.service.saveGamePicks({ ...context.input, picks: CHALK, tiebreakerValue: 140 });
    await context.service.submitGamePicks(context.input);

    await context.service.saveGamePicks({ ...context.input, picks: [], tiebreakerValue: null });

    expect(context.status()).toBe(ContestEntryStatus.DRAFT);
  });

  it('refuses a tiebreaker change once the event has started with 409 CONTEST_ENTRY_LOCKED, keeping the one given', async () => {
    const context = setup();
    await context.service.saveGamePicks({ ...context.input, picks: CHALK, tiebreakerValue: 140 });
    await context.service.submitGamePicks(context.input);
    context.goLive();

    expect((await context.service.getGamePicks(context.input)).tiebreakerRefusal).toBe(TiebreakerGuessRefusal.LOCKED);
    const error = await expectRefused(context.service.saveGamePicks({ ...context.input, picks: [], tiebreakerValue: 150 }), 'CONTEST_ENTRY_LOCKED');
    expect(error.message).toMatch(/tiebreaker/);
    expect(context.tiebreaker()).toBe(140);
  });

  it('refuses a pick on a later game once the event has started with 409 PREDICTION_GAME_STARTED: every bracket pick locks at the start', async () => {
    const context = setup();
    await context.service.saveGamePicks({ ...context.input, picks: CHALK, tiebreakerValue: 140 });
    await context.service.submitGamePicks(context.input);
    context.goLive();

    await expectRefused(
      context.service.saveGamePicks({ ...context.input, picks: [{ ...bracketPick(7, 'T2'), confidence: null }] }),
      'PREDICTION_GAME_STARTED');
  });
});

describe('PredictionService on a bracket — what each viewer sees, and the score', () => {
  it('shows another team only the games\' real teams, no picks, points or tiebreaker before the event starts', async () => {
    const context = setup();
    await context.service.saveGamePicks({ ...context.input, picks: CHALK, tiebreakerValue: 140 });
    await context.service.submitGamePicks(context.input);

    const view = await context.service.getGamePicks({ ...context.input, actorUserId: context.bob.id });

    expect(view.ownEntry).toBe(false);
    expect(view.games.every((each) => each.pick === null)).toBe(true);
    expect(predicted(view, 5)).toEqual([null, null]);
    expect(view).toMatchObject({ tiebreakerValue: null, points: null, maxPossiblePoints: null, pickedCount: 0 });
  });

  it('reveals the entry\'s picks, predicted games and tiebreaker to another team once the event has started', async () => {
    const context = setup();
    await context.service.saveGamePicks({ ...context.input, picks: CHALK, tiebreakerValue: 140 });
    await context.service.submitGamePicks(context.input);
    context.goLive();

    const view = await context.service.getGamePicks({ ...context.input, actorUserId: context.bob.id });

    expect(view.pickedCount).toBe(7);
    expect(predicted(view, 7)).toEqual(['T1', 'T2']);
    expect(view.tiebreakerValue).toBe(140);
    expect(view).toMatchObject({ points: 0, maxPossiblePoints: 1 * 4 + 2 * 2 + 4 });
  });

  it('scores each pick against the results: correct with its points and upset bonus, busted, or still pending', async () => {
    const context = setup();
    // Alice has T5 upsetting T4, and T2 through game 6; T2 loses in round 1.
    const picks = CHALK.map((each) => (each.sportEventRoundMatchId === 'm2' ? { ...each, sportEventParticipantId: 'T5' } : each));
    await context.service.saveGamePicks({ ...context.input, picks, tiebreakerValue: 140 });
    await context.service.submitGamePicks(context.input);
    context.goLive();
    context.playGames(new Map([
      [1, { winner: MatchSide.HOME }], [2, { winner: MatchSide.AWAY }], [3, { winner: MatchSide.AWAY }], [4, { winner: MatchSide.HOME }],
    ]));

    const view = await context.service.getGamePicks(context.input);

    expect(game(view, 2).pickScore).toEqual({ outcome: PickOutcome.CORRECT, points: 1 + (5 - 4) });
    expect(game(view, 3).pickScore).toEqual({ outcome: PickOutcome.BUSTED, points: 0 });
    expect(game(view, 5).pickScore).toEqual({ outcome: PickOutcome.PENDING, points: null });
    expect(game(view, 6).pickScore).toEqual({ outcome: PickOutcome.BUSTED, points: 0 });
    expect(game(view, 7).pickScore).toEqual({ outcome: PickOutcome.PENDING, points: null });
    // 1 + 2 + 1 so far, and T1 can still win game 5 (2) and the final (4).
    expect(view).toMatchObject({ points: 4, maxPossiblePoints: 10 });
  });
});

describe('PredictionService on a bracket — what a pick of each side names, and how the pick before it stands (#3847)', () => {
  const sidesOf = (view: Awaited<ReturnType<ReturnType<typeof setup>['service']['getGamePicks']>>, matchNumber: number) => game(view, matchNumber).sides;

  it('names each side\'s holder from the entry\'s own picks, a later side\'s once a pick puts a team there, and tells no outcome while the picks can still change', async () => {
    const context = setup();
    await context.service.saveGamePicks({ ...context.input, picks: CHALK, tiebreakerValue: 140 });

    const view = await context.service.getGamePicks(context.input);

    expect(Object.fromEntries(sidesOf(view, 7).map((side) => [side.predictedTeam?.sportEventParticipantId ?? '', side.pickHolder]))).toEqual({ T1: { kind: PickHolderKind.TEAM, participantId: 'T1' }, T2: { kind: PickHolderKind.TEAM, participantId: 'T2' } });
    expect(view.games.flatMap((each) => each.sides.map((side) => side.reachedByPickOutcome)).every((outcome) => outcome === null)).toBe(true);
  });

  it('tells each later side how the entry\'s pick of its team in the round before stands, once the bracket has locked', async () => {
    const context = setup();
    // Alice has T5 upsetting T4, and T2 through game 6; T2 loses in round 1.
    const picks = CHALK.map((each) => (each.sportEventRoundMatchId === 'm2' ? { ...each, sportEventParticipantId: 'T5' } : each));
    await context.service.saveGamePicks({ ...context.input, picks, tiebreakerValue: 140 });
    await context.service.submitGamePicks(context.input);
    context.goLive();
    context.playGames(new Map([
      [1, { winner: MatchSide.HOME }], [2, { winner: MatchSide.AWAY }], [3, { winner: MatchSide.AWAY }], [4, { winner: MatchSide.HOME }],
    ]));

    const view = await context.service.getGamePicks(context.input);
    const reached = (matchNumber: number) => Object.fromEntries(sidesOf(view, matchNumber).map((side) => [side.predictedTeam?.sportEventParticipantId ?? '', side.reachedByPickOutcome]));

    // A first round is reached by no pick.
    expect(sidesOf(view, 1).map((side) => side.reachedByPickOutcome)).toEqual([null, null]);
    expect(reached(5)).toEqual({ T1: PickOutcome.CORRECT, T5: PickOutcome.CORRECT });
    expect(reached(6)).toMatchObject({ T2: PickOutcome.BUSTED });
    // The final's sides are reached by the second round's picks: T1's still pending, T2's busted with its first-round loss.
    expect(reached(7)).toEqual({ T1: PickOutcome.PENDING, T2: PickOutcome.BUSTED });
  });

  it('shows another team each side\'s real team as its holder and no outcome before the bracket is revealed', async () => {
    const context = setup();
    await context.service.saveGamePicks({ ...context.input, picks: CHALK, tiebreakerValue: 140 });
    await context.service.submitGamePicks(context.input);

    const view = await context.service.getGamePicks({ ...context.input, actorUserId: context.bob.id });

    expect(sidesOf(view, 5).map((side) => [side.pickHolder, side.reachedByPickOutcome])).toEqual([[null, null], [null, null]]);
    expect(sidesOf(view, 1).every((side) => side.pickHolder?.kind === PickHolderKind.TEAM && side.reachedByPickOutcome === null)).toBe(true);
  });
});

describe('PredictionService on a bracket — the round it is on and the champion picked (#4389)', () => {
  const FIRST_ROUND: ReadonlyMap<number, GameResult> = new Map([1, 2, 3, 4].map((matchNumber) => [matchNumber, { winner: MatchSide.HOME }]));

  /** Alice's chalk bracket, T1 to win it all, submitted, the games then played as given. */
  async function played(results: ReadonlyMap<number, GameResult>) {
    const context = setup();
    await context.service.saveGamePicks({ ...context.input, picks: CHALK, tiebreakerValue: 140 });
    await context.service.submitGamePicks(context.input);
    context.goLive();
    context.playGames(results);
    return { context, bracket: (await context.service.getGamePicks(context.input)).bracket };
  }

  it('names no champion until the final is picked, on the first round before any game', async () => {
    const context = setup();
    await context.service.saveGamePicks({ ...context.input, picks: CHALK.slice(0, 6) });

    expect((await context.service.getGamePicks(context.input)).bracket).toEqual({ currentRoundNumber: 1, champion: null });
  });

  it('names the team picked to win the final, still in while it can, with the round moving on once every game of the one before is over', async () => {
    const { bracket } = await played(FIRST_ROUND);

    expect(bracket).toMatchObject({ currentRoundNumber: 2, champion: { team: { sportEventParticipantId: 'T1', seedNumber: 1 }, fedSeat: null, isOut: false } });
  });

  it('says the champion is out as soon as the team loses, before the final is played', async () => {
    const { bracket } = await played(new Map([[1, { winner: MatchSide.AWAY }]]));

    expect(bracket).toMatchObject({ currentRoundNumber: 1, champion: { team: { sportEventParticipantId: 'T1' }, isOut: true } });
  });

  it('is on no round once the final is played, and the champion that won it is not out', async () => {
    const { bracket } = await played(new Map([...FIRST_ROUND, [5, { winner: MatchSide.HOME }], [6, { winner: MatchSide.HOME }], [7, { winner: MatchSide.HOME }]]));

    expect(bracket).toMatchObject({ currentRoundNumber: null, champion: { team: { sportEventParticipantId: 'T1' }, isOut: false } });
  });

  it('tells another team the round and no champion until the bracket is revealed', async () => {
    const context = setup();
    await context.service.saveGamePicks({ ...context.input, picks: CHALK, tiebreakerValue: 140 });
    await context.service.submitGamePicks(context.input);
    const asBob = { ...context.input, actorUserId: context.bob.id };

    expect((await context.service.getGamePicks(asBob)).bracket).toEqual({ currentRoundNumber: 1, champion: null });
    context.goLive();
    expect((await context.service.getGamePicks(asBob)).bracket?.champion?.team?.sportEventParticipantId).toBe('T1');
  });
});

describe('PredictionService on a bracket — a team withdrawn after the draw (#704)', () => {
  /** T1 withdraws before game 1, and a lucky loser takes its place against T8. */
  function withdrawT1(context: ReturnType<typeof setup>) {
    const sportEventId = expectDefined(context.games.matches.get('m1')).sportEventId;
    Object.assign(expectDefined(context.games.field.get('T1')), { status: SportEventParticipantStatus.WITHDRAWN });
    context.games.addTeam(sportEventId, 'Lucky Loser', { id: 'LL' });
    context.games.putMatches([...context.games.matches.values()].map((match) => (match.matchNumber === 1 ? withHomeAway(match, { homeSportEventParticipantId: 'LL' }) : match)));
  }

  it('keeps the entry\'s picks of the withdrawn team, each busted as a first-round loss, rather than dropping them', async () => {
    const context = setup();
    await context.service.saveGamePicks({ ...context.input, picks: CHALK, tiebreakerValue: 140 });
    await context.service.submitGamePicks(context.input);
    withdrawT1(context);
    context.goLive();

    const view = await context.service.getGamePicks(context.input);

    expect(view.pickedCount).toBe(7);
    expect(game(view, 1).pickScore).toEqual({ outcome: PickOutcome.BUSTED, points: 0 });
    expect(game(view, 5).pickScore).toEqual({ outcome: PickOutcome.BUSTED, points: 0 });
    expect(game(view, 7).pickScore).toEqual({ outcome: PickOutcome.BUSTED, points: 0 });
    expect(predicted(view, 5)).toEqual(['T1', 'T4']);
    // Games 2, 3, 4 (1 each) and game 6 (2) are all that can still score.
    expect(view).toMatchObject({ points: 0, maxPossiblePoints: 3 + 2 });
  });

  it('keeps the entry\'s picks of the withdrawn team when it saves another pick while open, rather than clearing them as stranded', async () => {
    const context = setup();
    await context.service.saveGamePicks({ ...context.input, picks: CHALK, tiebreakerValue: 140 });
    withdrawT1(context);

    await context.service.saveGamePicks({ ...context.input, picks: [{ ...bracketPick(2, 'T5'), confidence: null }] });

    expect(context.storedPicks()).toEqual(expect.arrayContaining([['m1', 'T1'], ['m2', 'T5']]));
    expect(context.storedPicks().filter(([, team]) => team === 'T1')).toHaveLength(3);
  });

  it('says on a later game\'s side that the withdrawn team the entry picked to reach it cannot be picked there, and nothing on its opponent\'s', async () => {
    const context = setup();
    await context.service.saveGamePicks({ ...context.input, picks: CHALK, tiebreakerValue: 140 });
    withdrawT1(context);

    const semifinal = game(await context.service.getGamePicks(context.input), 5);

    expect(semifinal.canPick).toBe(true);
    expect(semifinal.sides.find((side) => side.predictedTeam?.sportEventParticipantId === 'T1')).toMatchObject({ pickRefusal: GameSidePickRefusal.TEAM_WITHDRAWN, usedInSlot: null });
    expect(semifinal.sides.filter((side) => side.pickRefusal !== null)).toHaveLength(1);
  });

  it('refuses a new pick of the withdrawn team with 422 PREDICTION_TEAM_NOT_IN_GAME, and takes its replacement while the entry is open', async () => {
    const context = setup();
    withdrawT1(context);

    await expectRefused(
      context.service.saveGamePicks({ ...context.input, picks: [{ ...bracketPick(1, 'T1'), confidence: null }] }),
      'PREDICTION_TEAM_NOT_IN_GAME');
    await context.service.saveGamePicks({ ...context.input, picks: [{ ...bracketPick(1, 'LL'), confidence: null }] });

    expect(context.storedPicks()).toEqual([['m1', 'LL']]);
  });
});

describe('PredictionService.previewGames on a bracket setup, before it is saved', () => {
  const BRACKET_RULES = { contestType: ContestType.BRACKET } as const;
  const eventId = (context: ReturnType<typeof setup>) => context.sportEventId;
  const previewed = (games: readonly Pick<GamePickGame, 'match' | 'sides'>[], matchNumber: number) => {
    const each = expectDefined(games.find((row) => row.match.matchNumber === matchNumber));
    return predictedHomeAndAway(each);
  };

  it('fills each later game with the teams the trial picks send there, as an entry\'s picks would', async () => {
    const context = setup();

    const preview = await context.service.previewGames({ viewer: { isRootAdmin: false }, sportEventId: eventId(context), rules: BRACKET_RULES, picks: CHALK.slice(0, 2) });

    expect([preview.contestType, preview.entryMethod, preview.onePickPerRound]).toEqual([ContestType.BRACKET, ContestEntryMethod.BRACKET, false]);
    expect(preview.gameCount).toBe(7);
    expect(preview.pickedCount).toBe(2);
    expect(previewed(preview.games, 5)).toEqual(['T1', 'T4']);
    expect(previewed(preview.games, 7)).toEqual([null, null]);
    expect(preview.tiebreakerMatchId).toBe('m7');
  });

  it('drops a later trial pick whose team an earlier trial pick knocked out', async () => {
    const context = setup();
    const upset = { ...bracketPick(1, 'T8'), confidence: null };

    const preview = await context.service.previewGames({ viewer: { isRootAdmin: false }, sportEventId: eventId(context), rules: BRACKET_RULES, picks: [upset, ...CHALK.slice(1, 2), CHALK[4]] });

    expect(expectDefined(preview.games.find((row) => row.match.matchNumber === 5)).pick).toBeNull();
    expect(previewed(preview.games, 5)).toEqual(['T8', 'T4']);
    expect(preview.pickedCount).toBe(2);
  });

  it('locks no game of a bracket that has not started, as members will pick it once the contest opens, and saves no pick', async () => {
    const context = setup();

    const preview = await context.service.previewGames({ viewer: { isRootAdmin: false }, sportEventId: eventId(context), rules: BRACKET_RULES, picks: CHALK });

    expect(preview.games.every((row) => !row.locked)).toBe(true);
    expect(context.storedPicks()).toEqual([]);
  });

  it('locks every game once the bracket has tipped off', async () => {
    const context = setup();
    context.setNow(at(3));

    const preview = await context.service.previewGames({ viewer: { isRootAdmin: false }, sportEventId: eventId(context), rules: BRACKET_RULES, picks: [] });

    expect(preview.games.every((row) => row.locked)).toBe(true);
  });

  it('answers 404 PREDICTION_GAME_NOT_FOUND for a trial pick on a game the setup does not pick', async () => {
    const context = setup();

    await expectRefused(
      context.service.previewGames({ viewer: { isRootAdmin: false }, sportEventId: eventId(context), rules: BRACKET_RULES, picks: [{ ...bracketPick(99, 'T1'), confidence: null }] }),
      'PREDICTION_GAME_NOT_FOUND');
  });

  it('answers 404 SPORT_EVENT_NOT_FOUND for an unknown event', async () => {
    const context = setup();

    await expectRefused(context.service.previewGames({ viewer: { isRootAdmin: false }, sportEventId: 'no-such-event', rules: BRACKET_RULES, picks: [] }), 'SPORT_EVENT_NOT_FOUND');
  });
});

describe('PredictionService on a bracket with a side a play-in feeds (10h.2f.2)', () => {
  /**
   * Game 1's away side is the 8 seat, fed by a play-in between two Season teams; T8 came through
   * it, so it is on that side now.
   */
  const fedEightSeat = (bracket: readonly SportEventRoundMatchResults[]): EventBracketSeats => {
    const first = expectDefined(bracket.find((match) => match.roundNumber === 1 && match.matchNumber === 1));
    const seat = (seatId: string, slotId: string, matchNumber: number, startingSideNumber: number, seed: number | null, participantId: string | null) => ({
      seatId, slotId, seedGroupId: null, seed, matchNumber, startingSideNumber, participantId, teamSetAt: null,
    });
    return {
      rounds: [],
      seats: [seat('seat-8', first.slot.seasonSlotId, 1, AWAY_SIDE, 8, null), seat('play-in-1', 'play-in-slot', 1, 1, null, 'p-a'), seat('play-in-2', 'play-in-slot', 1, 2, null, 'p-b')],
      seedGroups: [],
      fieldSource: CompetitionFieldSource.FEED,
      playInLinks: [{ slotId: 'play-in-slot', matchNumber: 1, outcome: PlayInOutcome.WINNER, target: { kind: PlayInLinkTargetKind.SEAT, seatId: 'seat-8' } }],
    };
  };
  const seatPick = (matchNumber: number) => ({ sportEventRoundMatchId: `m${String(matchNumber)}`, sportEventParticipantId: null, fedSeasonSeatId: 'seat-8', confidence: null });

  it('offers the fed side as its seat, saves a pick of it as the seat, and carries the seat to the next round', async () => {
    const context = setup({ seats: fedEightSeat });
    const view = await context.service.saveGamePicks({ ...context.input, picks: [seatPick(1), seatPick(5)] });

    expect(pickSideOf(game(view, 1), AWAY_SIDE).predictedFedSeat).toMatchObject({ seasonSeatId: 'seat-8', seedNumber: 8 });
    // The team that came through the seat is shown on it.
    expect(pickSideOf(game(view, 1), AWAY_SIDE).predictedTeam).toMatchObject({ sportEventParticipantId: 'T8' });
    expect(game(view, 1).pick).toMatchObject({ sportEventParticipantId: null, fedSeasonSeatId: 'seat-8' });
    expect(pickSideOf(game(view, 5), HOME_SIDE).predictedFedSeat).toMatchObject({ seasonSeatId: 'seat-8' });
    expect(game(view, 5).pick).toMatchObject({ fedSeasonSeatId: 'seat-8' });
  });

  it('names a play-in-fed seat picked to win it all as the champion, by its seat (#4389)', async () => {
    const context = setup({ seats: fedEightSeat });
    const view = await context.service.saveGamePicks({ ...context.input, picks: [seatPick(1), ...CHALK.slice(1, 4), seatPick(5), expectDefined(CHALK[5]), seatPick(7)] });

    expect(view.bracket?.champion).toMatchObject({ fedSeat: { seasonSeatId: 'seat-8', seedNumber: 8 }, isOut: false });
  });

  it('refuses the team that came through a fed seat, picked as a team, with 422 PICK_FED_SIDE_BY_SEAT', async () => {
    const context = setup({ seats: fedEightSeat });
    await expectRefused(context.service.saveGamePicks({ ...context.input, picks: [{ ...bracketPick(1, 'T8'), confidence: null }] }), 'PICK_FED_SIDE_BY_SEAT');
    expect(context.storedPicks()).toEqual([]);
  });

  it('refuses a seat no play-in of the bracket feeds with 422 PICK_SEAT_NOT_FED, and any seat on a bracket with no play-in', async () => {
    const fed = setup({ seats: fedEightSeat });
    await expectRefused(fed.service.saveGamePicks({ ...fed.input, picks: [{ ...seatPick(1), fedSeasonSeatId: 'seat-1' }] }), 'PICK_SEAT_NOT_FED');

    const unfed = setup();
    await expectRefused(unfed.service.saveGamePicks({ ...unfed.input, picks: [seatPick(1)] }), 'PICK_SEAT_NOT_FED');
  });

  it('refuses with 422 PICK_SEAT_NOT_FED a seat another event\'s play-in feeds, as a pick is held to its own event\'s fed seats', async () => {
    // The other tournament of the same league: its own 8 seat, fed by its own play-in.
    const other = fedEightSeat(eightTeamBracket());
    const otherEventSeats: EventBracketSeats = {
      ...other,
      seats: other.seats.map((each) => (each.seatId === 'seat-8' ? { ...each, seatId: 'other-seat-8' } : each)),
      playInLinks: other.playInLinks.map((link) => ({ ...link, target: { kind: PlayInLinkTargetKind.SEAT, seatId: 'other-seat-8' } })),
    };
    const context = setup({ seats: fedEightSeat, otherEventSeats });

    await expectRefused(context.service.saveGamePicks({ ...context.input, picks: [{ ...seatPick(1), fedSeasonSeatId: 'other-seat-8' }] }), 'PICK_SEAT_NOT_FED');
    expect(context.storedPicks()).toEqual([]);
  });
});
