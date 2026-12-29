/**
 * Playoff survivor (#785): a survivor contest on one playoff bracket, each round a week of its
 * own, picked and submitted on its own covered slot (18.A0); a team picked in one round is used
 * for the rest, and a round that starts with no submitted pick puts the entry out, which is what
 * running out of unused teams comes to.
 *
 * Eight teams, three rounds, every result going to the home team except the final:
 * - Round 1: T1 beats T2, T3 beats T4, T5 beats T6, T7 beats T8.
 * - Round 2: T1 beats T3, T5 beats T7.
 * - Final: T5 beats T1 (the away team).
 *
 * Alice picks T3, T1 and T5: still in at the end. Bob picks T1 and T5, then has no unused team in
 * the final: out in round 3. Dan picks T7 and leaves round 2 without a pick: out in round 2. Cara
 * picks T2: out in round 1.
 */
import { calledVia, viaJobHandler, viaMemberRequest } from '../../support/in-memory-background-jobs';
import { NO_FINAL_BOX_SCORE_WAIT } from '../../support/final-box-score-wait';
import { NO_BRACKET_SEATS } from '../../support/no-bracket-seats';
import { NO_POLLS } from '../../support/week-polls';
import { homeAwayOf, MatchSide, withHomeAway } from '../../support/match-sides';
import { expect } from '@jest/globals';
import {
  ContestEntryStatus,
  ContestStatus,
  SeasonSlotStatus,
  MatchStatus,
  ContestType,
  SportEventStatus,
  SurvivorWeekOutcome,
  entrySlotIdsOf,
  type ContestEntry,
  type SportEventRoundMatchResults,
  storedContestRules,
} from '@poolmaster/shared/domain';
import { ContestSettlementService } from '../../../packages/core-api/src/modules/contests/contest-settlement-service';
import { ContestService } from '../../../packages/core-api/src/modules/contests/service';
import { PredictionService } from '../../../packages/core-api/src/modules/selections/prediction-service';
import { SelectionError } from '../../../packages/core-api/src/modules/selections/selection-errors';
import { expectDefined } from '../../support/expect-defined';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { InMemoryGamePicks } from '../../support/in-memory-game-picks';
import { fakeSquaresRepo } from '../../support/repo-fakes';
import { testDomainEvents } from '../../support/domain-events';
import { testEventResults } from '../../support/event-results';
import { UNCONTENDED_SCOPE_LOCKS } from '../../support/in-memory-sport-events';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const T0 = new Date('2027-01-01T00:00:00.000Z');
const ROUND_1 = new Date('2027-01-09T20:00:00.000Z');
const ROUND_2 = new Date(ROUND_1.getTime() + 7 * DAY);
const FINAL = new Date(ROUND_1.getTime() + 14 * DAY);
const later = (when: Date, hours: number) => new Date(when.getTime() + hours * HOUR);

type Team = 'T1' | 'T2' | 'T3' | 'T4' | 'T5' | 'T6' | 'T7' | 'T8';
type Name = 'Alice' | 'Bob' | 'Cara' | 'Dan';

/**
 * `untimedLaterRounds`: the later rounds' games have no time yet, as before their round is set.
 * `leaveOutRound1`: the contest covers rounds 2 and 3 only, as a template that leaves a play-in out.
 */
function setup(options: { untimedLaterRounds?: boolean; leaveOutRound1?: boolean } = {}) {
  const world = new InMemoryContestWorld();
  const games = new InMemoryGamePicks(world);
  const league = world.addLeague();
  const playoffs = world.addSportEvent({ name: 'Playoffs', startDate: ROUND_1, roundCount: 3 });

  const round1 = [1, 2, 3, 4].map((matchNumber) => games.addGame(playoffs.id, matchNumber, later(ROUND_1, matchNumber - 1)));
  const teamRow = {} as Record<Team, string>;
  round1.forEach((game, index) => {
    teamRow[`T${index * 2 + 1}` as Team] = expectDefined(homeAwayOf(game).homeSportEventParticipantId ?? undefined);
    teamRow[`T${index * 2 + 2}` as Team] = expectDefined(homeAwayOf(game).awaySportEventParticipantId ?? undefined);
  });
  // Each later round is a Season slot of its own (#2016), and so a survivor week of its own.
  const roundSlotIds = new Map([
    [2, world.addSeasonSlot(playoffs.id, { startsAt: ROUND_2, status: SeasonSlotStatus.SCHEDULED })],
    [3, world.addSeasonSlot(playoffs.id, { startsAt: FINAL, status: SeasonSlotStatus.SCHEDULED })],
  ]);
  /** A later round's Season slot and the slot definition it plays. */
  const laterSlot = (roundNumber: number) => {
    const seasonSlotId = expectDefined(roundSlotIds.get(roundNumber));
    return { seasonSlotId, slotDefinitionId: expectDefined(world.seasonSlots.get(seasonSlotId)).slotDefinitionId };
  };
  /** A later-round game, its teams not yet known, in its round's Season slot. */
  const laterGame = (matchNumber: number, roundNumber: number, kickoff: Date): SportEventRoundMatchResults => withHomeAway({
    ...round1[0],
    id: `game-${matchNumber}`,
    matchNumber,
    roundNumber,
    slot: { ...round1[0].slot, ...laterSlot(roundNumber) },
    scheduledDate: options.untimedLaterRounds === true ? null : kickoff,
  }, { homeSportEventParticipantId: null, awaySportEventParticipantId: null, homeScore: null, awayScore: null });
  const g5 = laterGame(5, 2, ROUND_2);
  const g6 = laterGame(6, 2, later(ROUND_2, 1));
  const g7 = laterGame(7, 3, FINAL);
  games.putMatches([g5, g6, g7]);

  const contest = world.addContest(league.id, {
    name: 'Playoff survivor',
    status: ContestStatus.OPEN,
    contestType: ContestType.SURVIVOR,
    sportEventIds: [playoffs.id],
    ...(options.leaveOutRound1 === true
      ? { coveredSeasonSlotIds: world.coverageOfEvents([playoffs.id]).coveredSeasonSlotIds.filter((id) => id !== round1[0].slot.seasonSlotId) }
      : {}),
  });
  world.addConfiguration(contest.id, {
    rules: storedContestRules({ contestType: ContestType.SURVIVOR }),
  });

  // Each round is its own entry slot (18.A0): its covered slot, by the Season slot it plays.
  const roundSeasonSlots = new Map([[1, round1[0].slot.seasonSlotId], [2, laterSlot(2).seasonSlotId], [3, laterSlot(3).seasonSlotId]]);
  const roundSlot = (roundNumber: number) => expectDefined(contest.coveredSlots
    .find((slot) => slot.seasonSlotId === roundSeasonSlots.get(roundNumber))?.contestSeasonSlotId);
  const users = new Map<Name, string>();
  for (const name of ['Alice', 'Bob', 'Cara', 'Dan'] as const) {
    const user = world.addUser({ email: `${name.toLowerCase()}@example.com` });
    world.addMember(league.id, user.id);
    const squad = world.addSquad(league.id, `${name}'s Survivors`);
    world.addSquadMember(squad.id, user.id);
    users.set(name, user.id);
    const entry: ContestEntry = {
      id: `entry-${name.toLowerCase()}`, contestId: contest.id, squadId: squad.id, entryNumber: 1, name,
      slots: entrySlotIdsOf(contest).map((contestSeasonSlotId) => ({ contestSeasonSlotId, status: ContestEntryStatus.DRAFT })),
      createdAt: T0, updatedAt: T0,
    };
    world.entries.set(entry.id, entry);
  }

  let now = later(ROUND_1, -2);
  const deps = world.contestServiceDeps({
    predictions: games.predictionRepo(), gamePicks: games.gamePicks(),
    ...games.gameReaders(),
    participants: games.participantRepo(),
    eventField: games.fieldService(),
    now: () => now,
  });
  const contestService = calledVia(new ContestService(deps), viaMemberRequest);
  const settlement = calledVia(new ContestSettlementService({ years: OPEN_CHAMPIONSHIP_YEARS, finalBoxScores: NO_FINAL_BOX_SCORE_WAIT, domainEvents: testDomainEvents(), ...deps, predictions: games.predictionRepo(), gamePicks: games.gamePicks(), ...games.gameReaders(), contests: world.contestRepo(), sportEvents: world.sportEventRepo(), squares: fakeSquaresRepo(), championship: { recordContestFinishes: async () => 0 } }), viaJobHandler);
  const predictions = calledVia(new PredictionService({ eventResults: testEventResults(), ...UNCONTENDED_SCOPE_LOCKS,
    seats: NO_BRACKET_SEATS,
    polls: NO_POLLS,
    domainEvents: testDomainEvents(),
    contests: world.contestRepo(),
    configurations: world.configurationRepo(),
    entries: world.entryRepo(),
    entriesWithSquads: world.entriesWithSquads(),
    squadMemberships: world.squadMembershipRepo(),
    sportEvents: world.sportEventRepo(),
    ...games.gameReaders(),
    slotStandings: world.slotStandingRepo(),
    field: games.fieldRepo(),
    participants: games.participantRepo(),
    predictions: games.predictionRepo(), gamePicks: games.gamePicks(),
    now: () => now,
  }), viaMemberRequest);

  /** The entry's round, round 1 unless named. */
  const input = (name: Name, roundNumber = 1) => ({
    contestId: contest.id,
    entryId: `entry-${name.toLowerCase()}`,
    contestSeasonSlotId: roundSlot(roundNumber),
    actorUserId: expectDefined(users.get(name)),
  });
  const game = (matchNumber: number) => expectDefined(games.matches.get(`game-${matchNumber}`));
  const pick = (matchNumber: number, team: Team) => ({ sportEventRoundMatchId: `game-${matchNumber}`, sportEventParticipantId: teamRow[team], fedSeasonSeatId: null, confidence: null });
  /** A pick saved on the round its game is in. */
  const save = (name: Name, matchNumber: number, team: Team) => predictions.saveGamePicks({ ...input(name, game(matchNumber).roundNumber), picks: [pick(matchNumber, team)] });
  /** A pick saved and its round submitted. */
  const saveAndSubmit = async (name: Name, matchNumber: number, team: Team) => {
    await save(name, matchNumber, team);
    return predictions.submitGamePicks(input(name, game(matchNumber).roundNumber));
  };
  /** The game is played: `winner` wins it. */
  const play = (matchNumber: number, winner: MatchSide) => {
    games.putMatches([withHomeAway(game(matchNumber), { status: MatchStatus.COMPLETED, winnerSide: winner, homeScore: winner === MatchSide.HOME ? 24 : 10, awayScore: winner === MatchSide.HOME ? 10 : 24 })]);
  };
  /** The admin places the round's teams once the round before is played. */
  const place = (matchNumber: number, home: Team, away: Team) => {
    games.putMatches([withHomeAway(game(matchNumber), { homeSportEventParticipantId: teamRow[home], awaySportEventParticipantId: teamRow[away] })]);
  };
  const storedPicks = (name: Name) => [...games.predictions.values()]
    .filter((row) => row.contestEntryId === `entry-${name.toLowerCase()}`)
    .map((row) => row.sportEventRoundMatchId)
    .sort();

  return {
    world, contest, playoffs, contestService, settlement, predictions, input, pick, save, saveAndSubmit, play, place, storedPicks, roundSlot,
    setNow: (when: Date) => { now = when; },
    leaderboard: () => contestService.getSurvivorLeaderboard(contest.id, expectDefined(users.get('Alice'))).then((read) => read.board),
    /** Round 1 picked and submitted as the file comment tells it, and played. */
    async playRound1() {
      await save('Alice', 2, 'T3');
      await save('Bob', 1, 'T1');
      await save('Cara', 1, 'T2');
      await save('Dan', 4, 'T7');
      for (const name of ['Alice', 'Bob', 'Cara', 'Dan'] as const) await predictions.submitGamePicks(input(name));
      world.contests.set(contest.id, { ...contest, status: ContestStatus.ACTIVE });
      world.sportEvents.set(playoffs.id, { ...playoffs, status: SportEventStatus.IN_PROGRESS });
      now = later(ROUND_1, 6);
      for (const matchNumber of [1, 2, 3, 4]) play(matchNumber, MatchSide.HOME);
      place(5, 'T1', 'T3');
      place(6, 'T5', 'T7');
      now = later(ROUND_2, -2);
    },
  };
}

type Context = ReturnType<typeof setup>;

async function expectRefused(promise: Promise<unknown>, code: string, statusCode: number): Promise<void> {
  const error = await promise.then(() => undefined, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(SelectionError);
  expect(error).toMatchObject({ code, statusCode });
}

/** Rounds 2 and 3 picked and played as the file comment tells them; the playoffs complete. */
async function playOut(context: Context) {
  await context.saveAndSubmit('Alice', 5, 'T1');
  await context.saveAndSubmit('Bob', 6, 'T5');
  context.setNow(later(ROUND_2, 6));
  context.play(5, MatchSide.HOME);
  context.play(6, MatchSide.HOME);
  context.place(7, 'T1', 'T5');
  context.setNow(later(FINAL, -2));
  await context.saveAndSubmit('Alice', 7, 'T5');
  context.setNow(later(FINAL, 6));
  context.play(7, MatchSide.AWAY);
}

describe('PredictionService — a playoff survivor pool, each round a week', () => {
  it('submits the playoffs with one first-round pick, and refuses a submit with none', async () => {
    const context = setup();
    await expectRefused(context.predictions.submitGamePicks(context.input('Alice')), 'PREDICTION_ONE_PICK_REQUIRED', 409);
    await context.save('Alice', 2, 'T3');
    const submitted = await context.predictions.submitGamePicks(context.input('Alice'));
    expect(submitted.status).toBe(ContestEntryStatus.SUBMITTED);
  });

  it('refuses a pick on a game of a round the contest leaves out, such as a play-in, so it counts toward no week and uses up no team', async () => {
    const context = setup({ leaveOutRound1: true });
    await expectRefused(context.predictions.saveGamePicks({ ...context.input('Alice', 2), picks: [context.pick(2, 'T3')] }), 'PREDICTION_GAME_NOT_FOUND', 404);
    expect(context.storedPicks('Alice')).toEqual([]);
  });

  it('refuses a later round\'s pick before that round\'s teams are placed', async () => {
    const context = setup();
    await expectRefused(context.save('Alice', 5, 'T1'), 'PREDICTION_TEAM_NOT_IN_GAME', 400);
  });

  it('keeps the first round\'s pick when a later round is picked, replaces only the pick in the same round, and leaves that round in draft until it is submitted on its own slot', async () => {
    const context = setup();
    await context.playRound1();
    await context.save('Alice', 5, 'T1');
    const view = await context.save('Alice', 6, 'T7');
    expect(context.storedPicks('Alice')).toEqual(['game-2', 'game-6']);
    expect(view.status).toBe(ContestEntryStatus.DRAFT);
    expect((await context.predictions.submitGamePicks(context.input('Alice', 2))).status).toBe(ContestEntryStatus.SUBMITTED);
  });

  it('shows a round only its own games, and none of another round\'s', async () => {
    const context = setup();
    await context.playRound1();
    const view = await context.predictions.getGamePicks(context.input('Alice', 2));
    expect(view.games.map((game) => game.match.id)).toEqual(['game-5', 'game-6']);
    expect(view.contestSeasonSlotId).toBe(context.roundSlot(2));
  });

  it('refuses two picks in one round in a single save', async () => {
    const context = setup();
    await context.playRound1();
    await expectRefused(
      context.predictions.saveGamePicks({ ...context.input('Alice', 2), picks: [context.pick(5, 'T1'), context.pick(6, 'T5')] }),
      'PREDICTION_ONE_PICK_REQUIRED',
      409,
    );
  });

  it('refuses a team the entry picked in an earlier round', async () => {
    const context = setup();
    await context.playRound1();
    await expectRefused(context.save('Alice', 5, 'T3'), 'PREDICTION_TEAM_ALREADY_USED', 409);
    expect(context.storedPicks('Alice')).toEqual(['game-2']);
  });

  it('refuses every later pick of an entry its first-round team put out, and shows it the round it went out in', async () => {
    const context = setup();
    await context.playRound1();
    await expectRefused(context.save('Cara', 5, 'T1'), 'PREDICTION_ENTRY_ELIMINATED', 409);
    const view = await context.predictions.getGamePicks(context.input('Cara', 2));
    expect(view.survivor?.eliminatedInSlotId).toBe(context.roundSlot(1));
  });
});

describe('Playoff survivor rounds whose games have no time yet', () => {
  it('takes no pick on a later round while its games have no lock, and puts no entry out for it at the playoffs\' start (#3078)', async () => {
    const context = setup({ untimedLaterRounds: true });
    await context.playRound1();

    await expect(context.save('Alice', 5, 'T1')).rejects.toMatchObject({ code: 'PREDICTION_GAME_STARTED' });
    expect(context.storedPicks('Alice')).toEqual(['game-2']);
    const rows = Object.fromEntries((await context.leaderboard()).entries.map((entry) => [entry.entryName, [entry.alive, entry.eliminatedInSlotId]]));
    expect(rows).toEqual({ Alice: [true, null], Bob: [true, null], Dan: [true, null], Cara: [false, context.roundSlot(1)] });
  });
});

describe('Playoff survivor leaderboard and settlement', () => {
  it('shows a week per covered round, each flagged a round of the playoffs and named by its slot, and ranks entries by rounds survived: a round started with no pick, even for want of an unused team, puts the entry out', async () => {
    const context = setup();
    await context.playRound1();
    await playOut(context);
    const board = await context.leaderboard();

    expect(board.weeks.map((week) => week.weekNumber)).toEqual([1, 2, 3]);
    expect(new Set(board.weeks.map((week) => week.contestSeasonSlotId)).size).toBe(3);
    // Each is a round of the playoffs, so each is flagged so and named by its slot, never the event.
    expect(board.weeks.map((week) => week.roundOfEvent)).toEqual([true, true, true]);
    expect(board.weeks.filter((week) => week.name === 'Playoffs')).toEqual([]);
    expect(board.weeks.map((week) => week.aliveCount)).toEqual([3, 2, 1]);
    const rows = Object.fromEntries(board.entries.map((entry) => [entry.entryName, entry]));
    expect(Object.fromEntries(Object.entries(rows).map(([name, entry]) => [name, [entry.alive, entry.eliminatedInSlotId, entry.weeksSurvived, entry.displayPosition]])))
      .toEqual({
        Alice: [true, null, 3, '1'],
        Bob: [false, context.roundSlot(3), 2, '2'],
        Dan: [false, context.roundSlot(2), 1, '3'],
        Cara: [false, context.roundSlot(1), 0, '4'],
      });
    const [round1, round2, final] = board.weeks.map((week) => week.contestSeasonSlotId);
    expect(expectDefined(rows['Bob']).weeks.map((week) => [week.contestSeasonSlotId, week.outcome])).toEqual([
      [round1, SurvivorWeekOutcome.SURVIVED],
      [round2, SurvivorWeekOutcome.SURVIVED],
      [final, SurvivorWeekOutcome.ELIMINATED],
    ]);
  });

  it('opens the board on the latest round started (the first before any has), live only while that round\'s own games are being played, never because the playoffs event is still under way', async () => {
    const context = setup();
    // No round has kicked off yet: the board opens on the first, not live, and nothing is decided.
    const before = await context.leaderboard();
    expect([before.currentWeekId, before.currentWeekLive]).toEqual([context.roundSlot(1), false]);
    expect(before.weeks.map((week) => week.decided)).toEqual([false, false, false]);

    await context.playRound1();
    // Round 1 is played and round 2 has not kicked off; the playoffs event is still in progress.
    const between = await context.leaderboard();
    expect([between.currentWeekId, between.currentWeekLive]).toEqual([context.roundSlot(1), false]);
    expect(between.weeks.map((week) => week.decided)).toEqual([true, false, false]);

    await context.saveAndSubmit('Alice', 5, 'T1');
    await context.saveAndSubmit('Bob', 6, 'T5');
    context.setNow(later(ROUND_2, 1));
    const during = await context.leaderboard();
    expect([during.currentWeekId, during.currentWeekLive]).toEqual([context.roundSlot(2), true]);
  });

  it('opens on no week, not live, when the contest covers no round', async () => {
    const context = setup();
    context.world.contests.set(context.contest.id, { ...context.contest, coveredSlots: [] });

    const board = await context.leaderboard();

    expect([board.weeks, board.currentWeekId, board.currentWeekLive]).toEqual([[], null, false]);
  });

  it('settles each round on its own slot, with 1 for an entry that survived it and 0 for one it put out, and completes the contest', async () => {
    const context = setup();
    await context.playRound1();
    await playOut(context);
    // Every round's slot completes with the playoffs, as the slot refresh moves them (18.A).
    context.world.setEventStatus(context.playoffs.id, SportEventStatus.COMPLETED);
    await context.settlement.settleContest(context.contest.id, { settleAt: later(FINAL, 8) });

    const slotStandings = [...context.world.slotStandings.values()];
    const round = (roundNumber: number) => Object.fromEntries(slotStandings
      .filter((row) => row.contestSeasonSlotId === context.roundSlot(roundNumber))
      .map((row) => [row.contestEntryId, [row.totalScore, row.displayPosition]]));
    expect(round(1)).toEqual({ 'entry-alice': [1, 'T1'], 'entry-bob': [1, 'T1'], 'entry-dan': [1, 'T1'], 'entry-cara': [0, '4'] });
    expect(round(2)).toEqual({ 'entry-alice': [1, 'T1'], 'entry-bob': [1, 'T1'], 'entry-dan': [0, '3'] });
    expect(round(3)).toEqual({ 'entry-alice': [1, '1'], 'entry-bob': [0, '2'] });
    expect(expectDefined(context.world.contests.get(context.contest.id)).status).toBe(ContestStatus.COMPLETED);
  });

  it('settles a later round on its own slot after an earlier round of the same event was frozen', async () => {
    const context = setup();
    await context.playRound1();
    // Round 1's slot completes while the playoffs play on.
    const contest = expectDefined(context.world.contests.get(context.contest.id));
    context.world.contests.set(contest.id, { ...contest, coveredSlots: contest.coveredSlots.map((slot) => (slot.contestSeasonSlotId === context.roundSlot(1) ? { ...slot, status: SeasonSlotStatus.COMPLETED } : slot)) });
    await context.settlement.settleContest(context.contest.id, { settleAt: later(ROUND_2, -1) });
    await playOut(context);
    context.world.setEventStatus(context.playoffs.id, SportEventStatus.COMPLETED);

    await context.settlement.settleContest(context.contest.id, { settleAt: later(FINAL, 8) });

    const frozenRounds = new Set([...context.world.slotStandings.values()].map((row) => row.contestSeasonSlotId));
    expect(frozenRounds).toEqual(new Set([1, 2, 3].map((roundNumber) => context.roundSlot(roundNumber))));
    expect(expectDefined(context.world.contests.get(context.contest.id)).status).toBe(ContestStatus.COMPLETED);
  });
});
