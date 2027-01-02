/**
 * Survivor (#719): one team a week, each team once, out after a loss, a tie or a week not
 * submitted. The season rules (`survivorRun`), the engine, picking a week, the leaderboard and
 * settlement, against the stateful in-memory world, so the tests assert stored picks, frozen
 * standings and leaderboard rows rather than calls.
 *
 * Three weeks of two games, four teams. Week 1: the Bills beat the Jets, the Chiefs beat the
 * Raiders. Week 2: the Bills beat the Jets again, the Chiefs beat the Raiders. Week 3: Bills v
 * Raiders is cancelled, the Chiefs beat the Jets.
 * - Alice picks the Bills, then the Chiefs, then the Raiders: still in at the end.
 * - Bob picks the Chiefs, then the Jets: out in week 2.
 * - Cara picks the Jets: out in week 1.
 * - Dan picks the Bills, then leaves week 2 in draft: out in week 2.
 */
import { settleCorrected } from '../../support/settle-corrected';
import { gameReadersOver } from '../../support/in-memory-match-reads';
import { calledVia, viaJobHandler, viaMemberRequest } from '../../support/in-memory-background-jobs';
import { NO_FINAL_BOX_SCORE_WAIT } from '../../support/final-box-score-wait';
import { NO_BRACKET_SEATS } from '../../support/no-bracket-seats';
import { NO_POLLS } from '../../support/week-polls';
import { AWAY_SIDE, HOME_SIDE, homeAwayOf, legacyMatch, MatchSide, type HomeAwayFields, withHomeAway } from '../../support/match-sides';
import { fakeLogger } from '../../support/fake-logger';
import { expect, jest } from '@jest/globals';
import {
  CodedError,
  PicksSubmitRefusal,
  BackgroundJobType,
  ContestEntryStatus,
  GameSidePickRefusal,
  PredictionVoidReason,
  ContestStatus,
  HomeAway,
  LeaderboardKind,
  MatchSideOutcome,
  MatchStatus,
  ContestType,
  SeasonSlotStatus,
  SportEventStatus,
  SurvivorWeekOutcome,
  type ContestEntry,
  type SportEventRoundMatchResults,
  matchParticipantIds,
  firstCoveredSlotOfEvent,
  storedContestRules,
  PickOutcome,
  SurvivorWeekCause,
  SlotPicksRefusal,
  PredictionIssueKind,
} from '@poolmaster/shared/domain';
import { DEFAULT_BOARD } from '../../../packages/core-api/src/modules/contests/leaderboard-kinds';
import { ContestSettlementService } from '../../../packages/core-api/src/modules/contests/contest-settlement-service';
import { ContestService } from '../../../packages/core-api/src/modules/contests/service';
import { entrySlotRefusals } from '../../../packages/core-api/src/modules/contests/entry-slot-edits';
import {
  survivorPickResult,
  survivorRun,
  survivorSeasonEnd,
  type SurvivorSeasonSlot,
  survivorTeamsUsedInCycle,
  type SurvivorSavedWeek,
  type SurvivorWeek,
} from '../../../packages/core-api/src/modules/scoring-families/head-to-head/survivor';
import { survivorPredictionEngine } from '../../../packages/core-api/src/modules/selections/prediction-engines/survivor';
import { PredictionService } from '../../../packages/core-api/src/modules/selections/prediction-service';
import { expectDefined } from '../../support/expect-defined';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { InMemoryGamePicks } from '../../support/in-memory-game-picks';
import { fakeSquaresRepo } from '../../support/repo-fakes';
import { testDomainEvents } from '../../support/domain-events';
import { weekRoundSlot } from '../../support/round-slots';
import { entrySlotOfEventInFixture } from '../../support/contest-rows';
import { testEventResults } from '../../support/event-results';
import { UNCONTENDED_EVENT_ROWS } from '../../support/in-memory-sport-events';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import { contestTypeDefinitions, withTypeDefinition } from '../../support/contest-type-definitions';

const HOUR = 60 * 60 * 1000;
const T0 = new Date('2026-09-01T00:00:00.000Z');
const WEEK_1 = new Date('2026-09-10T20:00:00.000Z');
const WEEK_2 = new Date('2026-09-17T20:00:00.000Z');
const WEEK_3 = new Date('2026-09-24T20:00:00.000Z');
const later = (when: Date, hours: number) => new Date(when.getTime() + hours * HOUR);

type TeamName = 'Bills' | 'Jets' | 'Chiefs' | 'Raiders';

function setup(rules: { reuseTeamsOnceAllUsed?: boolean; lives?: number } = {}) {
  const world = new InMemoryContestWorld();
  const games = new InMemoryGamePicks(world);
  const league = world.addLeague();
  const week1 = world.addSportEvent({ name: 'Week 1', startDate: WEEK_1 });
  const week2 = world.addSportEvent({ name: 'Week 2', startDate: WEEK_2 });
  const week3 = world.addSportEvent({ name: 'Week 3', startDate: WEEK_3 });

  // Week 1 brings the four teams; the later weeks put the same teams in their fields.
  const g1 = games.addGame(week1.id, 1, WEEK_1);
  const g2 = games.addGame(week1.id, 2, later(WEEK_1, 24));
  const participantOf = (game: SportEventRoundMatchResults, side: 'home' | 'away') =>
    expectDefined(games.field.get(expectDefined(side === 'home' ? homeAwayOf(game).homeSportEventParticipantId : homeAwayOf(game).awaySportEventParticipantId))).participantId;
  const team: Record<TeamName, string> = {
    Bills: participantOf(g1, 'home'),
    Jets: participantOf(g1, 'away'),
    Chiefs: participantOf(g2, 'home'),
    Raiders: participantOf(g2, 'away'),
  };
  const shortNames: Partial<Record<TeamName, string>> = { Bills: 'BUF', Chiefs: 'KC', Raiders: 'LV' };
  for (const [name, participantId] of Object.entries(team)) {
    const shortName = shortNames[name as TeamName];
    games.participants.set(participantId, { ...expectDefined(games.participants.get(participantId)), name, ...(shortName === undefined ? {} : { shortName }) });
  }
  const g3 = games.addGame(week2.id, 3, WEEK_2, MatchStatus.SCHEDULED, { home: team.Bills, away: team.Jets });
  const g4 = games.addGame(week2.id, 4, later(WEEK_2, 24), MatchStatus.SCHEDULED, { home: team.Chiefs, away: team.Raiders });
  const g5 = games.addGame(week3.id, 5, WEEK_3, MatchStatus.SCHEDULED, { home: team.Bills, away: team.Raiders });
  const g6 = games.addGame(week3.id, 6, later(WEEK_3, 24), MatchStatus.SCHEDULED, { home: team.Chiefs, away: team.Jets });

  const contest = world.addContest(league.id, {
    name: 'Office survivor',
    status: ContestStatus.ACTIVE,
    contestType: ContestType.SURVIVOR,
    sportEventIds: [week1.id, week2.id, week3.id],
  });
  world.addConfiguration(contest.id, {
    rules: storedContestRules({ contestType: ContestType.SURVIVOR, ...rules }),
  });

  /** The field row the team plays the game from. */
  const sideOf = (game: SportEventRoundMatchResults, name: TeamName) => {
    const row = matchParticipantIds(game)
      .find((id) => games.field.get(id)?.participantId === team[name]);
    return expectDefined(row ?? undefined);
  };
  /** The week's entry slot (#2016): where an entry's status for the week is kept. */
  const slotOf = (sportEventId: string) => expectDefined(entrySlotOfEventInFixture(contest, sportEventId) ?? undefined);
  const users = new Map<string, string>();
  const enter = (name: string, weeks: Array<{ sportEventId: string; pick: [SportEventRoundMatchResults, TeamName] | null; submitted: boolean }>) => {
    const user = world.addUser({ email: `${name.toLowerCase()}@example.com` });
    world.addMember(league.id, user.id);
    const squad = world.addSquad(league.id, `${name}'s Survivors`);
    world.addSquadMember(squad.id, user.id);
    users.set(name, user.id);
    const entry: ContestEntry = {
      id: `entry-${name.toLowerCase()}`, contestId: contest.id, squadId: squad.id, entryNumber: 1, name,
      slots: [week1, week2, week3].map((week): ContestEntry['slots'][number] => ({
        contestSeasonSlotId: slotOf(week.id),
        status: weeks.find((each) => each.sportEventId === week.id)?.submitted === true ? ContestEntryStatus.SUBMITTED : ContestEntryStatus.DRAFT,
      })),
      createdAt: T0, updatedAt: T0,
    };
    world.entries.set(entry.id, entry);
    for (const week of weeks) {
      if (!week.pick) continue;
      const [game, picked] = week.pick;
      games.predictions.set(`${entry.id}:${game.id}`, {
        id: `prediction-${entry.id}-${game.id}`, contestEntryId: entry.id, sportEventRoundMatchId: game.id,
        sportEventParticipantId: sideOf(game, picked), fedSeasonSeatId: null, confidence: null, pickedAt: T0, void: null, settled: null, createdAt: T0, updatedAt: T0,
      });
    }
    return entry;
  };
  enter('Alice', [
    { sportEventId: week1.id, pick: [g1, 'Bills'], submitted: true },
    { sportEventId: week2.id, pick: [g4, 'Chiefs'], submitted: true },
  ]);
  enter('Bob', [
    { sportEventId: week1.id, pick: [g2, 'Chiefs'], submitted: true },
    { sportEventId: week2.id, pick: [g3, 'Jets'], submitted: true },
  ]);
  enter('Cara', [{ sportEventId: week1.id, pick: [g1, 'Jets'], submitted: true }]);
  enter('Dan', [
    { sportEventId: week1.id, pick: [g1, 'Bills'], submitted: true },
    { sportEventId: week2.id, pick: [g4, 'Raiders'], submitted: false },
  ]);

  /** A second team that comes through week 2 with Alice, so the contest plays on to week 3 (#4625). */
  const enterErin = () => enter('Erin', [
    { sportEventId: week1.id, pick: [g2, 'Chiefs'], submitted: true },
    { sportEventId: week2.id, pick: [g3, 'Bills'], submitted: true },
  ]);

  let now = later(WEEK_1, -2);
  const deps = world.contestServiceDeps({
    predictions: games.predictionRepo(), gamePicks: games.gamePicks(),
    ...games.gameReaders(),
    participants: games.participantRepo(),
    fieldRows: games.fieldRepo(),
    eventField: games.fieldService(),
    now: () => now,
  });
  const contestService = calledVia(new ContestService(deps), viaMemberRequest);
  const settlement = calledVia(new ContestSettlementService({ years: OPEN_CHAMPIONSHIP_YEARS, finalBoxScores: NO_FINAL_BOX_SCORE_WAIT, domainEvents: testDomainEvents(), ...deps, predictions: games.predictionRepo(), gamePicks: games.gamePicks(), ...games.gameReaders(), contests: world.contestRepo(), sportEvents: world.sportEventRepo(), squares: fakeSquaresRepo(), championship: { recordContestFinishes: async () => 0 } }), viaJobHandler);
  // The season reads a test counts (#1201).
  const seasonReads = { sportEvents: world.sportEventRepo(), matches: games.matchRepo() };
  const seasonReaders = gameReadersOver(seasonReads.matches);
  const predictions = calledVia(new PredictionService({ entryDetails: new ContestService(deps), eventResults: testEventResults(), ...UNCONTENDED_EVENT_ROWS,
    contestTypeDefinitions,
    seats: NO_BRACKET_SEATS,
    polls: NO_POLLS,
    domainEvents: testDomainEvents(),
    contests: world.contestRepo(),
    configurations: world.configurationRepo(),
    entries: world.entryRepo(),
    squads: world.squadRepo(),
    squadMemberships: world.squadMembershipRepo(),
    sportEvents: seasonReads.sportEvents,
    ...seasonReaders,
    slotStandings: world.slotStandingRepo(),
    field: games.fieldRepo(),
    participants: games.participantRepo(),
    predictions: games.predictionRepo(), gamePicks: games.gamePicks(),
    now: () => now,
  }), viaMemberRequest);

  const play = (game: SportEventRoundMatchResults, winner: MatchSide | null) => {
    games.putMatches([withHomeAway(expectDefined(games.matches.get(game.id)), { status: MatchStatus.COMPLETED, winnerSide: winner, homeScore: 20, awayScore: winner === null ? 20 : 10 })]);
  };
  const cancel = (game: SportEventRoundMatchResults) => {
    games.putMatches([{ ...expectDefined(games.matches.get(game.id)), status: MatchStatus.CANCELLED }]);
  };
  // The feed postpones a game with no new date (#2013): it keeps its old kickoff, now passed. The
  // status change queues the void job (#2016), run here as the job runner would.
  const postpone = async (game: SportEventRoundMatchResults) => {
    games.putMatches([{ ...expectDefined(games.matches.get(game.id)), status: MatchStatus.POSTPONED }]);
    await predictions.voidUnplayedGamePicks(game.sportEventId);
    // The void queues the pool's reopen job (#2916), run here as the runner would.
    await predictions.reopenVoidedEntryWeeks(game.sportEventId, contest.id);
  };
  /** Moves a week's event, and its slot with it, as the slot refresh does (18.A). */
  const setEventStatus = (sportEventId: string, status: SportEventStatus) => world.setEventStatus(sportEventId, status);
  const viewerId = expectDefined(users.get('Alice'));
  return {
    world, games, contest, week1, week2, week3, team, deps, contestService, settlement, predictions, seasonReads,
    gamesByNumber: { g1, g2, g3, g4, g5, g6 },
    enter, enterErin, sideOf, slotOf, play, cancel, postpone, setEventStatus,
    userOf: (name: string) => expectDefined(users.get(name)),
    setNow: (when: Date) => { now = when; },
    /** Each week's results as the file comment tells them. */
    playWeek1: () => { play(g1, MatchSide.HOME); play(g2, MatchSide.HOME); },
    playWeek2: () => { play(g3, MatchSide.HOME); play(g4, MatchSide.HOME); },
    playWeek3: () => { cancel(g5); play(g6, MatchSide.HOME); },
    leaderboard: () => contestService.getSurvivorLeaderboard(contest.id, viewerId).then((read) => read.board),
    /** The standings the board's rows are shaped from, with the picks of the settled weeks named. */
    standings: (toldWeekIds: readonly string[] = []) => contestService.survivorLeaderboardOf(expectDefined(world.contests.get(contest.id)), new Set(toldWeekIds)),
    /** An entry's week still open, as its opened row reads it. */
    liveWeekOf: async (entryId: string, sportEventId: string) =>
      expectDefined(expectDefined((await contestService.keptBoardOf(contest.id, LeaderboardKind.SURVIVOR, DEFAULT_BOARD)).detail.get(slotOf(sportEventId))).get(entryId)),
    storedPicks: (entryId: string) => [...games.predictions.values()]
      .filter((row) => row.contestEntryId === entryId)
      .map((row) => row.sportEventRoundMatchId)
      .sort(),
  };
}

type Context = ReturnType<typeof setup>;

async function expectRefused(promise: Promise<unknown>, code: string): Promise<void> {
  const error = await promise.then(() => undefined, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(CodedError);
  expect(error).toMatchObject({ code });
}

/** Each frozen week's slot with the time its standings were frozen as of, in week order. */
async function frozenAsOf(context: Context): Promise<Array<[string, number | undefined]>> {
  const frozen = await context.world.slotStandingRepo().findByContest(context.contest.id);
  const slots = [context.week1.id, context.week2.id, context.week3.id].map((id) => context.slotOf(id));
  return slots.flatMap((slot): Array<[string, number | undefined]> => {
    const times = [...new Set(frozen.filter((standing) => standing.contestSeasonSlotId === slot).map((standing) => standing.asOf?.getTime()))];
    return times.map((time) => [slot, time]);
  });
}

async function settle(context: Context, sportEventId: string, completedAt: Date) {
  context.setEventStatus(sportEventId, SportEventStatus.COMPLETED);
  return context.settlement.settleContest(context.contest.id, { settleAt: completedAt });
}

function survivorWeek(overrides: Partial<SurvivorWeek> & Pick<SurvivorWeek, 'sportEventId'>): SurvivorWeek {
  return { contestSeasonSlotId: `slot-${overrides.sportEventId}`, started: true, cancelled: false, submitted: true, settled: false, saved: null, games: [], pick: null, pickedParticipantId: null, ...overrides };
}

function game(id: string, overrides: HomeAwayFields & Partial<SportEventRoundMatchResults> = {}): SportEventRoundMatchResults {
  return legacyMatch({
    id, sportEventId: 'week', roundNumber: 1, slot: weekRoundSlot(), matchNumber: 1,
    homeSportEventParticipantId: `${id}-home`, awaySportEventParticipantId: `${id}-away`,
    createdAt: T0, updatedAt: T0, ...overrides,
  });
}


/** Every week of the season as a survivor week read lists them (18.A0), in play order. */
function seasonWeeksOf(context: { week1: { id: string }; week2: { id: string }; week3: { id: string }; slotOf: (sportEventId: string) => string }) {
  return [context.week1, context.week2, context.week3].map((week, index) => ({
    contestSeasonSlotId: context.slotOf(week.id), weekNumber: index + 1, name: `Week ${String(index + 1)}`, roundOfEvent: false,
  }));
}

describe('survivorPickResult', () => {
  const pick = { sportEventRoundMatchId: 'g', sportEventParticipantId: 'g-home', void: null, settled: null };

  it('is CORRECT when the picked team wins, and BUSTED when it loses or ties', () => {
    expect(survivorPickResult([game('g', { status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME })], pick)).toBe(PickOutcome.CORRECT);
    expect(survivorPickResult([game('g', { status: MatchStatus.COMPLETED, winnerSide: MatchSide.AWAY })], pick)).toBe(PickOutcome.BUSTED);
    expect(survivorPickResult([game('g', { status: MatchStatus.COMPLETED, winnerSide: null })], pick)).toBe(PickOutcome.BUSTED);
  });

  it('is PUSH for a cancelled game or one no longer in the week, PENDING while the game is unplayed, and none for a voided pick', () => {
    expect(survivorPickResult([game('g', { status: MatchStatus.CANCELLED })], pick)).toBe(PickOutcome.PUSH);
    expect(survivorPickResult([], pick)).toBe(PickOutcome.PUSH);
    expect(survivorPickResult([game('g', { status: MatchStatus.IN_PROGRESS })], pick)).toBe(PickOutcome.PENDING);
    expect(survivorPickResult([game('g', { status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME })], { ...pick, void: { at: new Date(0), reason: PredictionVoidReason.GAME_POSTPONED } })).toBeNull();
  });
});

describe('survivorRun', () => {
  const won = game('w', { status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME });
  const lost = game('l', { status: MatchStatus.COMPLETED, winnerSide: MatchSide.AWAY });
  const winning = { games: [won], pick: { sportEventRoundMatchId: 'w', sportEventParticipantId: 'w-home', void: null, settled: null } };
  const losing = { games: [lost], pick: { sportEventRoundMatchId: 'l', sportEventParticipantId: 'l-home', void: null, settled: null } };

  it('counts the weeks survived, puts the entry out at its first loss, naming the slot it went out in, and plays no week after it', () => {
    const run = survivorRun([
      survivorWeek({ sportEventId: 'w1', ...winning, pickedParticipantId: 'bills' }),
      survivorWeek({ sportEventId: 'w2', ...losing, pickedParticipantId: 'jets' }),
      survivorWeek({ sportEventId: 'w3', ...winning, pickedParticipantId: 'chiefs' }),
    ], 1);
    expect(run.weeks.map((week) => week.outcome)).toEqual([SurvivorWeekOutcome.SURVIVED, SurvivorWeekOutcome.ELIMINATED, null]);
    expect(run).toMatchObject({ eliminatedAt: 1, eliminatedInSlotId: 'slot-w2', weeksSurvived: 1 });
    expect([...run.usedParticipantIds]).toEqual(['bills', 'jets']);
  });

  it('puts the entry out in a started week it did not submit, but not in one not yet started', () => {
    expect(survivorRun([survivorWeek({ sportEventId: 'w1', ...winning, submitted: false })], 1).eliminatedAt).toBe(0);
    const ahead = survivorRun([survivorWeek({ sportEventId: 'w1', started: false, submitted: false, pick: null })], 1);
    expect(ahead).toMatchObject({ eliminatedAt: null, eliminatedInSlotId: null, weeksSurvived: 0 });
    expect(ahead.weeks[0]?.outcome).toBeNull();
  });

  it('lets a cancelled week count for nothing: no one goes out for it and it uses up no team', () => {
    const run = survivorRun([
      survivorWeek({ sportEventId: 'w1', cancelled: true, submitted: false, pickedParticipantId: 'bills' }),
      survivorWeek({ sportEventId: 'w2', ...winning, pickedParticipantId: 'chiefs' }),
    ], 1);
    expect(run.weeks.map((week) => week.outcome)).toEqual([null, SurvivorWeekOutcome.SURVIVED]);
    expect(run).toMatchObject({ eliminatedAt: null, weeksSurvived: 1 });
    expect([...run.usedParticipantIds]).toEqual(['chiefs']);
  });
  it('keeps an entry with two lives in after its first loss, a life lost, and puts it out at its second', () => {
    const run = survivorRun([
      survivorWeek({ sportEventId: 'w1', ...losing, pickedParticipantId: 'jets' }),
      survivorWeek({ sportEventId: 'w2', ...winning, pickedParticipantId: 'bills' }),
      survivorWeek({ sportEventId: 'w3', ...losing, pickedParticipantId: 'raiders' }),
      survivorWeek({ sportEventId: 'w4', ...winning, pickedParticipantId: 'chiefs' }),
    ], 2);
    expect(run.weeks.map((week) => week.outcome)).toEqual([SurvivorWeekOutcome.LIFE_LOST, SurvivorWeekOutcome.SURVIVED, SurvivorWeekOutcome.ELIMINATED, null]);
    expect(run).toMatchObject({ eliminatedAt: 2, weeksSurvived: 1, livesLost: 2, livesLeft: 0 });
    // The team picked in the week the life was lost is used, as any other pick is.
    expect([...run.usedParticipantIds]).toEqual(['jets', 'bills', 'raiders']);
  });

  it('costs a life, not the entry, for a tie or a week not submitted when the entry has two lives', () => {
    const tied = game('t', { status: MatchStatus.COMPLETED, winnerSide: null });
    const run = survivorRun([
      survivorWeek({ sportEventId: 'w1', games: [tied], pick: { sportEventRoundMatchId: 't', sportEventParticipantId: 't-home', void: null, settled: null }, pickedParticipantId: 'bills' }),
    ], 2);
    expect(run.weeks[0]?.outcome).toBe(SurvivorWeekOutcome.LIFE_LOST);
    expect(run).toMatchObject({ eliminatedAt: null, livesLost: 1, livesLeft: 1 });

    const missed = survivorRun([
      survivorWeek({ sportEventId: 'w1', ...winning, submitted: false }),
      survivorWeek({ sportEventId: 'w2', ...winning, pickedParticipantId: 'chiefs' }),
      survivorWeek({ sportEventId: 'w3', ...winning, submitted: false }),
    ], 2);
    expect(missed.weeks.map((week) => week.outcome)).toEqual([SurvivorWeekOutcome.LIFE_LOST, SurvivorWeekOutcome.SURVIVED, SurvivorWeekOutcome.ELIMINATED]);
    expect(missed).toMatchObject({ eliminatedAt: 2, weeksSurvived: 1, livesLeft: 0 });
  });

  it('uses up no team picked in a week the entry left unsubmitted, nor any for a submitted week with no team named', () => {
    const run = survivorRun([
      survivorWeek({ sportEventId: 'w1', ...winning, submitted: false, pickedParticipantId: 'bills' }),
      survivorWeek({ sportEventId: 'w2', ...winning, pickedParticipantId: null }),
    ], 3);

    expect([...run.usedParticipantIds]).toEqual([]);
  });

  it('puts out an entry that submitted a started week with no pick', () => {
    const run = survivorRun([survivorWeek({ sportEventId: 'w1', games: winning.games, pick: null, pickedParticipantId: null })], 1);

    expect(run).toMatchObject({ eliminatedAt: 0, weeks: [{ outcome: SurvivorWeekOutcome.ELIMINATED }] });
  });

  describe('a settled week with nothing saved for the entry', () => {
    const missedAndSettled = (id: string) => survivorWeek({ sportEventId: id, submitted: false, settled: true });
    const survivedAndSaved = (id: string) => survivorWeek({ sportEventId: id, settled: true, saved: { outcome: SurvivorWeekOutcome.SURVIVED, cause: SurvivorWeekCause.PICK } });
    const lostAndSaved = (id: string) => survivorWeek({ sportEventId: id, settled: true, saved: { outcome: SurvivorWeekOutcome.ELIMINATED, cause: SurvivorWeekCause.PICK } });

    it('costs a life as a week with no pick when the entry was still in: out at the first with one life, at the second with two', () => {
      const weeks = [missedAndSettled('w1'), missedAndSettled('w2'), survivorWeek({ sportEventId: 'w3', ...winning, pickedParticipantId: 'bills' })];

      expect(survivorRun(weeks, 1)).toMatchObject({ eliminatedAt: 0, livesLost: 1, livesLeft: 0, weeksSurvived: 0, weeks: [{ outcome: SurvivorWeekOutcome.ELIMINATED, cause: SurvivorWeekCause.NO_PICK }, { outcome: null }, { outcome: null }] });
      expect(survivorRun(weeks, 2)).toMatchObject({ eliminatedAt: 1, livesLost: 2, livesLeft: 0, weeksSurvived: 0, weeks: [{ outcome: SurvivorWeekOutcome.LIFE_LOST, cause: SurvivorWeekCause.NO_PICK }, { outcome: SurvivorWeekOutcome.ELIMINATED, cause: SurvivorWeekCause.NO_PICK }, { outcome: null }] });
    });

    it('costs nothing once the entry is out', () => {
      expect(survivorRun([lostAndSaved('w1'), missedAndSettled('w2')], 1)).toMatchObject({ eliminatedAt: 0, livesLost: 1, weeks: [{}, { outcome: null, cause: null, livesLost: 1 }] });
    });

    it('stays undecided when the entry submitted the week and was still in: its pick\'s game had no result when the week settled', () => {
      const run = survivorRun([survivedAndSaved('w1'), survivorWeek({ sportEventId: 'w2', settled: true })], 1);

      expect(run).toMatchObject({ eliminatedAt: null, weeksSurvived: 1, settleAgainFromSlotId: null, weeks: [{}, { outcome: SurvivorWeekOutcome.PENDING, cause: null }] });
    });

    it('stays undecided while an earlier week is open, which settles this one again, for an entry that submitted it', () => {
      const run = survivorRun([survivorWeek({ sportEventId: 'w1', ...winning, pickedParticipantId: 'bills' }), survivorWeek({ sportEventId: 'w2', settled: true })], 1);

      expect(run).toMatchObject({ eliminatedAt: null, weeksSurvived: 1, livesLost: 0, weeks: [{ outcome: SurvivorWeekOutcome.SURVIVED }, { outcome: SurvivorWeekOutcome.PENDING, cause: null }] });
    });
  });

  describe('a settled week behind a week cancelled since', () => {
    const cancelled = survivorWeek({ sportEventId: 'w1', cancelled: true });
    const saved = (id: string, outcome: SurvivorSavedWeek['outcome']) => survivorWeek({ sportEventId: id, settled: true, saved: { outcome, cause: SurvivorWeekCause.PICK } });

    it('stays undecided where it saved nothing for an entry that submitted it, and names itself as the week to settle again from', () => {
      const run = survivorRun([cancelled, survivorWeek({ sportEventId: 'w2', settled: true }), survivorWeek({ sportEventId: 'w3', settled: true })], 1);

      expect(run).toMatchObject({ eliminatedAt: null, settleAgainFromSlotId: 'slot-w2', weeks: [{ outcome: null }, { outcome: SurvivorWeekOutcome.PENDING }, { outcome: SurvivorWeekOutcome.PENDING }] });
    });

    it('is the week to settle again from where it saved the entry out and now costs only a life', () => {
      const run = survivorRun([cancelled, saved('w2', SurvivorWeekOutcome.ELIMINATED), survivorWeek({ sportEventId: 'w3', settled: true })], 2);

      expect(run).toMatchObject({ eliminatedAt: null, livesLost: 1, settleAgainFromSlotId: 'slot-w2', weeks: [{}, { outcome: SurvivorWeekOutcome.LIFE_LOST }, { outcome: SurvivorWeekOutcome.PENDING }] });
    });

    it('is not settled again where what it saved still holds', () => {
      expect(survivorRun([cancelled, saved('w2', SurvivorWeekOutcome.SURVIVED), saved('w3', SurvivorWeekOutcome.ELIMINATED)], 1)).toMatchObject({ settleAgainFromSlotId: null, eliminatedAt: 2 });
    });
  });

  it('leaves every life to an entry that has lost no week, and one life to a one-life entry still in', () => {
    expect(survivorRun([survivorWeek({ sportEventId: 'w1', ...winning, pickedParticipantId: 'bills' })], 2)).toMatchObject({ livesLost: 0, livesLeft: 2 });
    expect(survivorRun([survivorWeek({ sportEventId: 'w1', ...winning, pickedParticipantId: 'bills' })], 1)).toMatchObject({ livesLost: 0, livesLeft: 1 });
    expect(survivorRun([survivorWeek({ sportEventId: 'w1', ...losing, pickedParticipantId: 'jets' })], 1)).toMatchObject({ livesLost: 1, livesLeft: 0, eliminatedAt: 0 });
  });
});

describe('survivorTeamsUsedInCycle', () => {
  it('counts every other week\'s pick when each team is used once all season', () => {
    expect([...survivorTeamsUsedInCycle(['a', 'b', 'c', null, 'd'], 3, null).keys()]).toEqual(['a', 'b', 'c', 'd']);
  });

  it('leaves the week\'s own pick out of the teams used all season, and names each used team\'s week', () => {
    expect(survivorTeamsUsedInCycle(['a', null, 'b', 'c'], 2, null)).toEqual(new Map([['a', 0], ['c', 3]]));
  });

  it('starts a new cycle once the entry has used every team, so the first cycle\'s teams can be picked again', () => {
    // Three teams: weeks 1-3 use all of them, so week 4 starts the second cycle.
    expect([...survivorTeamsUsedInCycle(['a', 'b', 'c', null], 3, 3).keys()]).toEqual([]);
    expect([...survivorTeamsUsedInCycle(['a', 'b', 'c', 'a', null], 4, 3).keys()]).toEqual(['a']);
  });

  it('keeps the week in its own cycle, counting a pick made ahead in a later week of that cycle', () => {
    expect([...survivorTeamsUsedInCycle(['a', null, 'b'], 1, 3).keys()]).toEqual(['a', 'b']);
    // Week 2 closes the first cycle, so week 4's pick ahead belongs to the second one.
    expect([...survivorTeamsUsedInCycle(['a', 'b', null, 'c'], 1, 2).keys()]).toEqual(['a']);
  });

  it('skips weeks with no counted pick, so a cycle closes only on teams actually used', () => {
    expect([...survivorTeamsUsedInCycle(['a', null, 'b', null], 3, 3).keys()]).toEqual(['a', 'b']);
  });
});

describe('survivorPredictionEngine', () => {
  const games = [game('a'), game('b')];

  it('keeps the latest pick of the week and clears the other, as a new pick replaces the entry\'s one', () => {
    const first = { sportEventRoundMatchId: 'a', sportEventParticipantId: 'a-home', fedSeasonSeatId: null, confidence: null };
    const second = { sportEventRoundMatchId: 'b', sportEventParticipantId: 'b-away', fedSeasonSeatId: null, confidence: null };
    const resolved = survivorPredictionEngine.resolvePicks({ games, predictions: [first, second], seedOf: new Map(), withdrawn: new Set(), fedSeats: [], reseedByes: [] });
    expect(resolved.kept).toEqual([second]);
    expect(resolved.stranded).toEqual([first]);
  });

  it('refuses a week with no pick or two, a team used in another week, and any week of an entry that is out', () => {
    // The week under test is week 3 of the contest, one covered slot of games a and b.
    const season = {
      usedTeamSlots: new Map([['bills', 'week-1']]),
      isOut: false,
      eliminatedInSlotId: null,
      participantIdOf: new Map([['a-home', 'bills'], ['b-home', 'chiefs']]),
      slotWeeks: [{ contestSeasonSlotId: 'week-3', weekNumber: 3, name: 'Week 3', roundOfEvent: false }],
      outcome: null,
    };
    const issues = (predictions: Array<{ sportEventRoundMatchId: string; sportEventParticipantId: string }>, isOut = false) =>
      survivorPredictionEngine.findWeekIssues({
        configuration: storedContestRules({ contestType: ContestType.SURVIVOR }),
        gameMatchIds: ['a', 'b'], confidenceCount: 0, heldConfidences: [],
        predictions: predictions.map((prediction) => ({ ...prediction, fedSeasonSeatId: null, confidence: null })),
        season: { ...season, isOut },
      }).map((issue) => issue.kind);

    expect(issues([{ sportEventRoundMatchId: 'b', sportEventParticipantId: 'b-home' }])).toEqual([]);
    expect(issues([])).toEqual([PredictionIssueKind.ONE_PICK_REQUIRED]);
    expect(issues([{ sportEventRoundMatchId: 'a', sportEventParticipantId: 'a-home' }, { sportEventRoundMatchId: 'b', sportEventParticipantId: 'b-home' }]))
      .toEqual([PredictionIssueKind.ONE_PICK_REQUIRED, PredictionIssueKind.TEAM_ALREADY_USED]);
    expect(issues([{ sportEventRoundMatchId: 'a', sportEventParticipantId: 'a-home' }])).toEqual([PredictionIssueKind.TEAM_ALREADY_USED]);
    expect(issues([{ sportEventRoundMatchId: 'b', sportEventParticipantId: 'b-home' }], true)).toEqual([PredictionIssueKind.ENTRY_ELIMINATED]);
  });

  it('takes no confidence value and has no tiebreaker game', () => {
    expect(survivorPredictionEngine.acceptsConfidence({ configuration: undefined, confidence: 1, confidenceCount: 2 })).toBe(false);
    expect(survivorPredictionEngine.tiebreakerGame({ games })).toBeNull();
  });
});

/** The teams the week's sides say the entry has used, each with the week it was picked in. */
function teamsUsed(view: Awaited<ReturnType<PredictionService['getGamePicks']>>): [participantId: string | undefined, contestSeasonSlotId: string][] {
  return view.games.flatMap((game) => game.sides.flatMap((side): [string | undefined, string][] => (
    side.usedInSlot === null ? [] : [[side.predictedTeam?.participantId, side.usedInSlot.contestSeasonSlotId]]
  )));
}

describe('PredictionService — a survivor week', () => {
  /** Weeks 1 and 2 played; week 3 two hours from its first kickoff. */
  function beforeWeek3(rules: { reuseTeamsOnceAllUsed?: boolean; lives?: number } = {}) {
    const context = setup(rules);
    context.playWeek1();
    context.playWeek2();
    context.setEventStatus(context.week1.id, SportEventStatus.COMPLETED);
    context.setEventStatus(context.week2.id, SportEventStatus.COMPLETED);
    context.setNow(later(WEEK_3, -2));
    const input = (name: string) => ({
      contestId: context.contest.id,
      entryId: `entry-${name.toLowerCase()}`,
      contestSeasonSlotId: context.slotOf(context.week3.id),
      actorUserId: context.userOf(name),
    });
    const pickOf = (game: SportEventRoundMatchResults, name: TeamName) => ({ sportEventRoundMatchId: game.id, sportEventParticipantId: context.sideOf(game, name), fedSeasonSeatId: null, confidence: null });
    return { ...context, input, pickOf };
  }

  it('reads the week once and only the season\'s other weeks for the teams used, never the week again', async () => {
    const context = beforeWeek3();
    const eventReads = jest.spyOn(context.seasonReads.sportEvents, 'findContestEvents');
    const weekMatchReads = jest.spyOn(context.seasonReads.matches, 'findSchedulesInSeasonSlots');
    const openWeekReads = jest.spyOn(context.seasonReads.matches, 'findShapesInSeasonSlots');
    const scoreReads = jest.spyOn(context.seasonReads.matches, 'findResultsInSeasonSlot');
    const view = await context.predictions.getGamePicks(context.input('Alice'));

    expect(teamsUsed(view)).toHaveLength(2);
    expect(eventReads.mock.calls).toEqual([[[context.week3.id]], [[context.week1.id, context.week2.id]]]);
    expect(weekMatchReads.mock.calls.map(([sportEventIds]) => sportEventIds)).toEqual([[context.week3.id]]);
    // Who won the two weeks not settled yet, in one read; no score.
    expect(openWeekReads.mock.calls.map(([sportEventIds]) => sportEventIds)).toEqual([[context.week1.id, context.week2.id]]);
    expect(scoreReads).not.toHaveBeenCalled();
  });

  it('knows the teams used and the lives left from the settled weeks\' saved results, reading none of their games', async () => {
    const context = beforeWeek3();
    context.enterErin();
    await context.settlement.settleContest(context.contest.id, { settleAt: later(WEEK_3, -3) });
    const openWeekReads = jest.spyOn(context.seasonReads.matches, 'findShapesInSeasonSlots');

    const view = await context.predictions.getGamePicks(context.input('Alice'));

    expect(teamsUsed(view)).toHaveLength(2);
    expect(openWeekReads).not.toHaveBeenCalled();
  });

  it('refuses a save of exactly the sides whose answer says why they cannot be picked, and takes every other', async () => {
    const first = beforeWeek3();
    const sides = (await first.predictions.getGamePicks(first.input('Alice'))).games.flatMap((game) => game.sides);
    expect(sides).toHaveLength(4);
    const outcomes = await Promise.all(sides.map(async (side) => {
      // Each side on a week of its own: a pick saved would change the next one's.
      const context = beforeWeek3();
      const game = expectDefined((await context.predictions.getGamePicks(context.input('Alice'))).games.find((each) => each.sides.some((own) => own.predictedTeam?.participantId === side.predictedTeam?.participantId)));
      const own = expectDefined(game.sides.find((each) => each.predictedTeam?.participantId === side.predictedTeam?.participantId));
      const save = context.predictions.saveGamePicks({
        ...context.input('Alice'),
        picks: [{ sportEventRoundMatchId: game.match.id, sportEventParticipantId: own.predictedTeam?.sportEventParticipantId ?? null, fedSeasonSeatId: null, confidence: null }],
      });
      return { isRefused: await save.then(() => false, () => true), saysWhy: own.pickRefusal !== null };
    }));
    expect(outcomes.map((each) => each.isRefused)).toEqual(outcomes.map((each) => each.saysWhy));
    expect(outcomes.filter((each) => each.isRefused)).toHaveLength(2);
  });

  it('shows the entry the teams it has used, and refuses a pick of one of them', async () => {
    const context = beforeWeek3();
    const { g5 } = context.gamesByNumber;
    const view = await context.predictions.getGamePicks(context.input('Alice'));
    expect(view.survivor).toEqual({ eliminatedInSlotId: null, slotWeeks: seasonWeeksOf(context) });
    // Each side says so itself, naming the week, so the pick screen looks nothing up.
    const refusals = new Map(view.games.flatMap((game) => game.sides.map((side) => [side.predictedTeam?.participantId, [side.pickRefusal, side.usedInSlot]])));
    expect(refusals).toEqual(new Map([
      [context.team.Bills, [GameSidePickRefusal.TEAM_USED, { contestSeasonSlotId: context.slotOf(context.week1.id), name: 'Week 1' }]],
      [context.team.Raiders, [null, null]],
      [context.team.Chiefs, [GameSidePickRefusal.TEAM_USED, { contestSeasonSlotId: context.slotOf(context.week2.id), name: 'Week 2' }]],
      [context.team.Jets, [null, null]],
    ]));

    await expectRefused(context.predictions.saveGamePicks({ ...context.input('Alice'), picks: [context.pickOf(g5, 'Bills')] }), 'PREDICTION_TEAM_ALREADY_USED');
    expect(context.storedPicks('entry-alice')).not.toContain(g5.id);
  });

  /** Week 3 down to its Bills-Raiders game: a smaller field than the four teams the season has. */
  function twoTeamWeek3(context: ReturnType<typeof beforeWeek3>) {
    const { g6 } = context.gamesByNumber;
    context.games.matches.delete(g6.id);
    for (const row of [...context.games.field.values()]) {
      if (row.sportEventId === context.week3.id && (row.participantId === context.team.Chiefs || row.participantId === context.team.Jets)) {
        context.games.field.delete(row.id);
      }
    }
  }

  /**
   * A league of two teams, Bills and Raiders: every week's field loses Chiefs and Jets, and Alice
   * survives week 2 on the Raiders, so her two picks are a whole cycle.
   */
  function twoTeamLeague(context: ReturnType<typeof beforeWeek3>) {
    const { g4 } = context.gamesByNumber;
    context.play(g4, MatchSide.AWAY);
    const prediction = expectDefined(context.games.predictions.get(`entry-alice:${g4.id}`));
    context.games.predictions.set(`entry-alice:${g4.id}`, { ...prediction, sportEventParticipantId: context.sideOf(g4, 'Raiders') });
    twoTeamWeek3(context);
    for (const row of [...context.games.field.values()]) {
      if (row.participantId === context.team.Chiefs || row.participantId === context.team.Jets) context.games.field.delete(row.id);
    }
  }

  it('lets an entry that has used every team in the league pick them again, each entry in its own cycle', async () => {
    const context = beforeWeek3();
    twoTeamLeague(context);
    const { g5 } = context.gamesByNumber;
    const view = await context.predictions.getGamePicks(context.input('Alice'));
    expect(view.survivor).toEqual({ eliminatedInSlotId: null, slotWeeks: seasonWeeksOf(context) });
    expect(teamsUsed(view)).toEqual([]);

    await context.predictions.saveGamePicks({ ...context.input('Alice'), picks: [context.pickOf(g5, 'Bills')] });
    expect(context.storedPicks('entry-alice')).toContain(g5.id);
  });

  it('counts every team in the contest\'s weeks, so a week with a smaller field (a postponed game) does not end the cycle early', async () => {
    const context = beforeWeek3();
    twoTeamWeek3(context);
    const { g5 } = context.gamesByNumber;
    const view = await context.predictions.getGamePicks(context.input('Alice'));
    // The week has only the Bills and Raiders left to show.
    expect(teamsUsed(view)).toEqual([[context.team.Bills, context.slotOf(context.week1.id)]]);

    await expectRefused(context.predictions.saveGamePicks({ ...context.input('Alice'), picks: [context.pickOf(g5, 'Bills')] }), 'PREDICTION_TEAM_ALREADY_USED');
  });

  it('refuses a team already used, even once every team is used, when teams can never be picked again', async () => {
    const context = beforeWeek3({ reuseTeamsOnceAllUsed: false });
    twoTeamLeague(context);
    const { g5 } = context.gamesByNumber;
    await expectRefused(context.predictions.saveGamePicks({ ...context.input('Alice'), picks: [context.pickOf(g5, 'Bills')] }), 'PREDICTION_TEAM_ALREADY_USED');
  });

  it('replaces the week\'s pick when another team is picked, and submits the week with that one pick', async () => {
    const context = beforeWeek3();
    const { g5, g6 } = context.gamesByNumber;
    await context.predictions.saveGamePicks({ ...context.input('Alice'), picks: [context.pickOf(g5, 'Raiders')] });
    const view = await context.predictions.saveGamePicks({ ...context.input('Alice'), picks: [context.pickOf(g6, 'Jets')] });

    expect(view.pickedCount).toBe(1);
    expect(view.submitRefusal).toBeNull();
    expect(context.storedPicks('entry-alice').filter((id) => id === g5.id || id === g6.id)).toEqual([g6.id]);
    const submitted = await context.predictions.submitGamePicks(context.input('Alice'));
    expect(submitted.status).toBe(ContestEntryStatus.SUBMITTED);
  });

  it('refuses two picks in one save, and a submit with no pick', async () => {
    const context = beforeWeek3();
    const { g5, g6 } = context.gamesByNumber;
    await expectRefused(
      context.predictions.saveGamePicks({ ...context.input('Alice'), picks: [context.pickOf(g5, 'Raiders'), context.pickOf(g6, 'Jets')] }),
      'PREDICTION_ONE_PICK_REQUIRED');
    expect((await context.predictions.getGamePicks(context.input('Alice'))).submitRefusal).toBe(PicksSubmitRefusal.ONE_PICK_REQUIRED);
    await expectRefused(context.predictions.submitGamePicks(context.input('Alice')), 'PREDICTION_ONE_PICK_REQUIRED');
  });

  it('refuses every pick and submit of an entry that is out, tells it the week it went out, and says its week cannot change', async () => {
    const context = beforeWeek3();
    const { g6 } = context.gamesByNumber;
    const view = await context.predictions.getGamePicks(context.input('Bob'));
    expect(view.survivor?.eliminatedInSlotId).toBe(context.slotOf(context.week2.id));
    expect(view.submitRefusal).toBe(PicksSubmitRefusal.PICKS_CLOSED);
    expect(view.canEdit).toBe(false);

    await expectRefused(context.predictions.saveGamePicks({ ...context.input('Bob'), picks: [context.pickOf(g6, 'Jets')] }), 'PREDICTION_ENTRY_ELIMINATED');
    await expectRefused(context.predictions.submitGamePicks(context.input('Bob')), 'PREDICTION_ENTRY_ELIMINATED');
  });

  it.each([{ lives: 1, outIn: 'week1' as const }, { lives: 2, outIn: 'week2' as const }])('refuses a first pick from an entry that let two settled weeks pass, as out in $outIn with $lives life or lives', async ({ lives, outIn }) => {
    const context = beforeWeek3({ lives });
    context.enterErin();
    context.enter('Eve', []);
    await context.settlement.settleContest(context.contest.id, { settleAt: later(WEEK_3, -3) });

    expect((await context.predictions.getGamePicks(context.input('Eve'))).survivor?.eliminatedInSlotId).toBe(context.slotOf(context[outIn].id));
    await expectRefused(context.predictions.saveGamePicks({ ...context.input('Eve'), picks: [context.pickOf(context.gamesByNumber.g6, 'Chiefs')] }), 'PREDICTION_ENTRY_ELIMINATED');
  });

  it('refuses to replace a pick whose game has kicked off with a pick on a later game, and says the week cannot change', async () => {
    const context = beforeWeek3();
    const { g5, g6 } = context.gamesByNumber;
    await context.predictions.saveGamePicks({ ...context.input('Alice'), picks: [context.pickOf(g5, 'Raiders')] });
    await context.predictions.submitGamePicks(context.input('Alice'));
    expect((await context.predictions.getGamePicks(context.input('Alice'))).canEdit).toBe(true);
    context.setNow(later(WEEK_3, 1));
    expect((await context.predictions.getGamePicks(context.input('Alice'))).canEdit).toBe(false);

    await expectRefused(context.predictions.saveGamePicks({ ...context.input('Alice'), picks: [context.pickOf(g6, 'Jets')] }), 'PREDICTION_GAME_STARTED');
    expect(context.storedPicks('entry-alice')).toContain(g5.id);
  });

  it('lets a pick on a game cancelled mid-week be replaced by a pick on a game still to kick off, freeing the cancelled team', async () => {
    const context = beforeWeek3();
    const { g5, g6 } = context.gamesByNumber;
    await context.predictions.saveGamePicks({ ...context.input('Alice'), picks: [context.pickOf(g5, 'Raiders')] });
    await context.predictions.submitGamePicks(context.input('Alice'));
    // Bills v Raiders is called off after the week has started; Chiefs v Jets is still to kick off.
    context.setNow(later(WEEK_3, 1));
    context.cancel(g5);

    await context.predictions.saveGamePicks({ ...context.input('Alice'), picks: [context.pickOf(g6, 'Jets')] });
    expect(context.storedPicks('entry-alice')).toEqual(['game-1', 'game-4', g6.id]);
  });

  it('lets a pick on a game postponed past its kickoff be replaced by a pick on a game still to kick off, rather than keeping it locked', async () => {
    const context = beforeWeek3();
    const { g5, g6 } = context.gamesByNumber;
    await context.predictions.saveGamePicks({ ...context.input('Alice'), picks: [context.pickOf(g5, 'Raiders')] });
    await context.predictions.submitGamePicks(context.input('Alice'));
    // Bills v Raiders is postponed with no new date once its kickoff has passed; Chiefs v Jets is still to kick off.
    context.setNow(later(WEEK_3, 1));
    await context.postpone(g5);

    await context.predictions.saveGamePicks({ ...context.input('Alice'), picks: [context.pickOf(g6, 'Jets')] });
    expect(context.storedPicks('entry-alice')).toContain(g6.id);
  });

  it('voids a submitted pick on a game postponed before the week\'s first kickoff and sends the week back to draft, so the entry picks again', async () => {
    const context = beforeWeek3();
    const { g5, g6 } = context.gamesByNumber;
    await context.predictions.saveGamePicks({ ...context.input('Alice'), picks: [context.pickOf(g5, 'Raiders')] });
    await context.predictions.submitGamePicks(context.input('Alice'));

    await context.postpone(g5);

    const view = await context.predictions.getGamePicks(context.input('Alice'));
    expect(view.status).toBe(ContestEntryStatus.DRAFT);
    expect(view.games.map((game) => game.match.id)).toEqual([g6.id]);
    expect(view.voidedPicks).toEqual([{ sportEventRoundMatchId: g5.id, team: expect.objectContaining({ participantId: context.team.Raiders }), reason: PredictionVoidReason.GAME_POSTPONED, movedToSlotName: null }]);
    await context.predictions.saveGamePicks({ ...context.input('Alice'), picks: [context.pickOf(g6, 'Jets')] });
    expect((await context.predictions.submitGamePicks(context.input('Alice'))).status).toBe(ContestEntryStatus.SUBMITTED);
  });

  it('reopens the week a void left short when the pool\'s reopen job finds the pick voided by an earlier void run, not only a new void\'s, and reopens nothing a second time', async () => {
    const context = beforeWeek3();
    const { g5 } = context.gamesByNumber;
    await context.predictions.saveGamePicks({ ...context.input('Alice'), picks: [context.pickOf(g5, 'Raiders')] });
    await context.predictions.submitGamePicks(context.input('Alice'));
    // An earlier void run voided the pick; the pool's reopen job has not run.
    context.games.putMatches([{ ...expectDefined(context.games.matches.get(g5.id)), status: MatchStatus.POSTPONED }]);
    await context.games.predictionRepo().voidOnMatches([{ sportEventRoundMatchId: g5.id, reason: PredictionVoidReason.GAME_POSTPONED }], [context.contest.id], WEEK_3, () => []);
    expect((await context.predictions.getGamePicks(context.input('Alice'))).status).toBe(ContestEntryStatus.SUBMITTED);
    expect(await context.predictions.voidUnplayedGamePicks(context.week3.id)).toEqual({ voidedCount: 0, contestCount: 0 });

    expect(await context.predictions.reopenVoidedEntryWeeks(context.week3.id, context.contest.id)).toEqual({ reopenedCount: 1 });
    expect((await context.predictions.getGamePicks(context.input('Alice'))).status).toBe(ContestEntryStatus.DRAFT);
    expect(await context.predictions.reopenVoidedEntryWeeks(context.week3.id, context.contest.id)).toEqual({ reopenedCount: 0 });
  });

  it('lets an entry whose pick is voided after the week started survive the week, with its team not used up', async () => {
    const context = beforeWeek3();
    const { g5, g6 } = context.gamesByNumber;
    await context.predictions.saveGamePicks({ ...context.input('Alice'), picks: [context.pickOf(g5, 'Raiders')] });
    await context.predictions.submitGamePicks(context.input('Alice'));
    context.setNow(later(WEEK_3, 1));
    await context.postpone(g5);
    context.play(g6, MatchSide.HOME);
    context.setNow(later(WEEK_3, 48));

    const alice = expectDefined((await context.standings()).entries.find((entry) => entry.entryName === 'Alice'));
    expect([alice.alive, alice.weeksSurvived]).toEqual([true, 3]);
    const view = await context.predictions.getGamePicks(context.input('Alice'));
    expect(view.status).toBe(ContestEntryStatus.SUBMITTED);
  });

  it('voids no pick when a status change postpones nothing', async () => {
    const context = beforeWeek3();
    const { g5 } = context.gamesByNumber;
    await context.predictions.saveGamePicks({ ...context.input('Alice'), picks: [context.pickOf(g5, 'Raiders')] });

    expect(await context.predictions.voidUnplayedGamePicks(context.week3.id)).toEqual({ voidedCount: 0, contestCount: 0 });
  });

  it('hides the teams an entry has used from another team\'s members, as they could show picks not yet revealed', async () => {
    const context = beforeWeek3();
    const view = await context.predictions.getGamePicks({ ...context.input('Alice'), actorUserId: context.userOf('Bob') });
    expect(view.survivor).toEqual({ eliminatedInSlotId: null, slotWeeks: seasonWeeksOf(context) });
    expect(view.games.flatMap((game) => game.sides.map((side) => [side.pickRefusal, side.usedInSlot]))).toEqual(view.games.flatMap((game) => game.sides.map(() => [null, null])));
  });
});

describe('ContestService.getSurvivorLeaderboard', () => {
  it('ranks entries still in first, then by weeks survived, with entries out in the same week sharing a place', async () => {
    const context = setup();
    context.playWeek1();
    context.play(context.gamesByNumber.g3, MatchSide.HOME);
    // Week 2 is under way: the Bills have beaten the Jets, the Chiefs have not played.
    context.setNow(later(WEEK_2, 2));
    const board = await context.standings();

    const week1 = context.slotOf(context.week1.id);
    const week2 = context.slotOf(context.week2.id);
    expect(board.entries.map((entry) => [entry.entryName, entry.displayPosition, entry.alive, entry.eliminatedInSlotId, entry.weeksSurvived])).toEqual([
      ['Alice', '1', true, null, 1],
      ['Bob', 'T2', false, week2, 1],
      ['Dan', 'T2', false, week2, 1],
      ['Cara', '4', false, week1, 0],
    ]);
    // Still in after each week: week 1's three survivors; in week 2 only Alice, her game still to play.
    expect(board.weeks.map((week) => [week.name, week.started, week.aliveCount])).toEqual([['Week 1', true, 3], ['Week 2', true, 1], ['Week 3', false, 0]]);
    expect(board.stillInCount).toBe(1);
  });

  it('leaves an entry that never submitted a week off the board', async () => {
    const context = setup();
    context.enter('Eve', []);
    context.playWeek1();
    context.setNow(later(WEEK_2, 2));

    expect((await context.standings()).entries.map((entry) => entry.entryName).sort()).toEqual(['Alice', 'Bob', 'Cara', 'Dan']);
  });

  it('asks an entry still in for week 3\'s picks, and names no week for one out in an earlier week or one whose losing game has just ended, before the week settles', async () => {
    const context = setup();
    context.playWeek1();
    context.play(context.gamesByNumber.g3, MatchSide.HOME);
    context.setNow(later(WEEK_2, 2));
    const asked = async (name: string) => (await context.contestService.listMyLeagueEntries(context.contest.leagueId, context.userOf(name))).entries.map((entry) => entry.openPickSlot !== null);

    expect({ alice: await asked('Alice'), bob: await asked('Bob'), cara: await asked('Cara') }).toEqual({ alice: [true], bob: [false], cara: [false] });
  });

  it('shows a picked team from its game\'s kickoff and each week\'s outcome, nothing for a week after the entry went out', async () => {
    const context = setup();
    context.playWeek1();
    context.play(context.gamesByNumber.g3, MatchSide.HOME);
    context.setNow(later(WEEK_2, 2));
    const board = await context.standings();
    const weeksOf = (name: string) => expectDefined(board.entries.find((entry) => entry.entryName === name)).weeks
      .map((week) => [week.outcome, week.team]);

    // Alice's week 2 pick is on the Chiefs' game, not yet kicked off.
    expect(weeksOf('Alice')).toEqual([[SurvivorWeekOutcome.SURVIVED, 'Bills'], [SurvivorWeekOutcome.PENDING, null], [null, null]]);
    expect(weeksOf('Bob')).toEqual([[SurvivorWeekOutcome.SURVIVED, 'Chiefs'], [SurvivorWeekOutcome.ELIMINATED, 'Jets'], [null, null]]);
    expect(weeksOf('Cara')).toEqual([[SurvivorWeekOutcome.ELIMINATED, 'Jets'], [null, null], [null, null]]);
  });

  it('gives each shown pick its game: the opponent, home or away, kickoff, status and both scores, and the team\'s short name', async () => {
    const context = setup();
    context.playWeek1();
    context.setNow(later(WEEK_2, 2));
    const board = await context.standings();
    const weekOf = (name: string, index: number) => expectDefined(expectDefined(board.entries.find((entry) => entry.entryName === name)).weeks[index]);

    // Bob's Chiefs beat the Raiders at home, 20-10.
    expect(weekOf('Bob', 0)).toMatchObject({
      team: 'Chiefs',
      teamShortName: 'KC',
      game: {
        opponent: 'Raiders', opponentShortName: 'LV', sideNumber: HOME_SIDE, homeAway: HomeAway.HOME,
        scheduledDate: later(WEEK_1, 24), status: MatchStatus.COMPLETED, outcome: MatchSideOutcome.WON, teamScore: 20, opponentScore: 10,
      },
    });
    // Cara's Jets lost away to the Bills, 10-20; the Jets have no short name.
    expect(weekOf('Cara', 0)).toMatchObject({
      team: 'Jets',
      teamShortName: null,
      game: { opponent: 'Bills', opponentShortName: 'BUF', sideNumber: AWAY_SIDE, homeAway: HomeAway.AWAY, outcome: MatchSideOutcome.LOST, teamScore: 10, opponentScore: 20 },
    });
    // A pick not yet kicked off shows neither its team nor its game.
    expect(weekOf('Alice', 1)).toMatchObject({ team: null, teamShortName: null, game: null });
  });

  it('keeps a settled week as it was saved when its game is corrected afterwards, reading none of its games and naming its picked teams only when that week is asked for', async () => {
    const context = setup();
    context.setNow(later(WEEK_1, 72));
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));
    const settled = await context.leaderboard();
    // The Jets are now said to have beaten the Bills, whom Alice and Dan picked.
    context.play(context.gamesByNumber.g1, MatchSide.AWAY);

    expect((await context.leaderboard()).entries).toEqual(settled.entries);
    const week1 = context.slotOf(context.week1.id);
    const week1Of = async (told: readonly string[]) => Object.fromEntries((await context.standings(told)).entries.map((entry) => [entry.entryName, entry.weeks[0]]));
    expect(await week1Of([])).toMatchObject({ Alice: { outcome: SurvivorWeekOutcome.SURVIVED, team: null }, Cara: { outcome: SurvivorWeekOutcome.ELIMINATED, team: null } });
    expect(await week1Of([week1])).toMatchObject({ Alice: { team: 'Bills', game: null }, Cara: { outcome: SurvivorWeekOutcome.ELIMINATED, team: 'Jets', game: null } });
  });

  it('gives each row its place, weeks survived, lives left and the week it went out in, and the pick of the week being played only once its game has kicked off, the viewer\'s own included', async () => {
    const context = setup();
    context.playWeek1();
    context.play(context.gamesByNumber.g3, MatchSide.HOME);
    context.setNow(later(WEEK_2, 2));
    const [week1, week2] = [context.slotOf(context.week1.id), context.slotOf(context.week2.id)];
    const rowsOf = async () => Object.fromEntries((await context.leaderboard()).entries.map(({ name, displayPosition, totalText, standing }) => [name, { displayPosition, totalText, ...standing }]));

    const out = { kind: LeaderboardKind.SURVIVOR, alive: false, livesLeft: 0 };
    const jets = { team: 'Jets', teamShortName: null };
    const before = await rowsOf();
    expect(before).toEqual({
      // Alice is the viewer; her Chiefs have not kicked off.
      Alice: { displayPosition: '1', totalText: '1', kind: LeaderboardKind.SURVIVOR, alive: true, livesLeft: 1, eliminatedInSlotId: null, currentWeekPick: null },
      Bob: { displayPosition: 'T2', totalText: '1', ...out, eliminatedInSlotId: week2, currentWeekPick: jets },
      Dan: { displayPosition: 'T2', totalText: '1', ...out, eliminatedInSlotId: week2, currentWeekPick: null },
      Cara: { displayPosition: '4', totalText: '0', ...out, eliminatedInSlotId: week1, currentWeekPick: null },
    });
    context.setNow(new Date(later(WEEK_2, 24).getTime() + 1));
    expect((await rowsOf())['Alice']).toMatchObject({ currentWeekPick: { team: 'Chiefs', teamShortName: 'KC' } });
    // The week's games are over: no week is being played, so no row carries a pick.
    context.playWeek2();
    context.setNow(later(WEEK_2, 26));
    expect(Object.values(await rowsOf()).map((row) => row.kind === LeaderboardKind.SURVIVOR && row.currentWeekPick)).toEqual([null, null, null, null]);
  });

  it('lists a week called off on its own as cancelled, while the event that plays it goes on', async () => {
    const context = setup();
    context.setNow(later(WEEK_1, 2));
    const contest = expectDefined(context.world.contests.get(context.contest.id));
    context.world.contests.set(contest.id, { ...contest, coveredSlots: contest.coveredSlots.map((slot) => (slot.sportEventId === context.week2.id ? { ...slot, status: SeasonSlotStatus.CANCELLED } : slot)) });

    expect((await context.leaderboard()).weeks.map((week) => week.status === SportEventStatus.CANCELLED)).toEqual([false, true, false]);
  });

  it('counts lives left while the season is played and none on its final board, whose winner needs no more', async () => {
    const context = setup();
    const livesLeft = async () => (await context.leaderboard()).entries.map(({ standing }) => (standing.kind === LeaderboardKind.SURVIVOR ? standing.livesLeft : undefined));
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));
    context.setNow(later(WEEK_1, 72));
    expect(await livesLeft()).toEqual([1, 1, 1, 0]);

    context.playWeek2();
    await settle(context, context.week2.id, later(WEEK_2, 48));
    context.playWeek3();
    await settle(context, context.week3.id, later(WEEK_3, 48));
    context.setNow(later(WEEK_3, 72));
    expect(await livesLeft()).toEqual([null, null, null, null]);
  });

  it('stands level until an entry has survived or lost a week, and keeps an open week\'s outcome and shown pick beside the board, a settled week\'s not', async () => {
    const context = setup();
    context.setNow(later(WEEK_1, 2));
    expect((await context.leaderboard()).standsLevel).toBe(true);

    context.playWeek1();
    context.setNow(later(WEEK_1, 25));
    expect((await context.leaderboard()).standsLevel).toBe(false);
    expect(await context.liveWeekOf('entry-bob', context.week1.id)).toEqual({
      outcome: SurvivorWeekOutcome.SURVIVED,
      pick: { team: 'Chiefs', teamShortName: 'KC', game: expect.objectContaining({ opponent: 'Raiders', scheduledDate: later(WEEK_1, 24).toISOString(), teamScore: 20, opponentScore: 10 }) },
    });
    await settle(context, context.week1.id, later(WEEK_1, 48));
    const { detail } = await context.contestService.keptBoardOf(context.contest.id, LeaderboardKind.SURVIVOR, DEFAULT_BOARD);
    expect([...detail.keys()]).toEqual([context.slotOf(context.week2.id), context.slotOf(context.week3.id)]);
  });

  it('shows a pick\'s team without its game, and warns, when the opponent\'s team is missing from the participants', async () => {
    const context = setup();
    context.playWeek1();
    context.setNow(later(WEEK_2, 2));
    context.games.participants.delete(context.team.Raiders);
    const logger = fakeLogger();
    const standings = await calledVia(new ContestService({ ...context.deps, logger }), viaMemberRequest).survivorLeaderboardOf(expectDefined(context.world.contests.get(context.contest.id)), new Set());

    expect(expectDefined(standings.entries.find((entry) => entry.entryName === 'Bob')).weeks[0]).toMatchObject({ team: 'Chiefs', game: null });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ contestId: context.contest.id, participantId: context.team.Raiders }),
      'survivor leaderboard pick game opponent missing',
    );
  });

  it('hides a pick until its game kicks off, then shows the team picked for it (#1435, #3114)', async () => {
    const context = setup();
    context.playWeek1();
    context.play(context.gamesByNumber.g3, MatchSide.HOME);
    context.setNow(later(WEEK_2, 2));
    const before = await context.standings();

    // The Chiefs v Raiders kickoff reveals Alice's week 2 pick: the board's reveal moment is then.
    expect(expectDefined(before.entries.find((entry) => entry.entryName === 'Alice')).weeks[1]?.team ?? null).not.toBe('Chiefs');
    context.setNow(new Date(later(WEEK_2, 24).getTime() + 1));
    const board = await context.standings();
    expect(expectDefined(board.entries.find((entry) => entry.entryName === 'Alice')).weeks[1]?.team).toBe('Chiefs');
  });

  it('names no team for a week the entry left in draft, even once that pick\'s game has kicked off', async () => {
    const context = setup();
    context.playWeek1();
    context.playWeek2();
    // After the Chiefs v Raiders kickoff, where Dan's unsubmitted week 2 pick is.
    context.setNow(later(WEEK_2, 26));
    const board = await context.standings();
    const dan = expectDefined(board.entries.find((entry) => entry.entryName === 'Dan'));

    expect(dan.weeks.map((week) => [week.outcome, week.team])).toEqual([
      [SurvivorWeekOutcome.SURVIVED, 'Bills'],
      [SurvivorWeekOutcome.ELIMINATED, null],
      [null, null],
    ]);
  });

  it('refuses a contest that is not a survivor contest', async () => {
    const context = setup();
    context.world.contests.set(context.contest.id, withTypeDefinition({ ...context.contest, contestType: ContestType.PICK_EM }));
    await expect(context.standings()).rejects.toMatchObject({ code: 'CONTEST_FORMAT_MISMATCH' });
  });

  it('refuses the board of a survivor contest with no stored rules, rather than assume one life for it', async () => {
    const context = setup();
    const service = calledVia(new ContestService({ ...context.deps, configurations: { ...context.deps.configurations, findRulesByContest: async () => null } }), viaMemberRequest);
    await expect(service.getSurvivorLeaderboard(context.contest.id, context.userOf('Alice'))).rejects.toThrow('has no survivor rules');
  });
});

describe('ContestSettlementService — a survivor contest', () => {
  it('freezes 1 for each entry that survived a week and 0 for one that went out in it, and nothing for an entry already out', async () => {
    const context = setup();
    context.enterErin();
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));
    context.playWeek2();
    await settle(context, context.week2.id, later(WEEK_2, 48));

    const frozen = await context.world.slotStandingRepo().findByContest(context.contest.id);
    const week = (sportEventId: string) => frozen
      .filter((standing) => standing.contestSeasonSlotId === firstCoveredSlotOfEvent(context.contest, sportEventId))
      .map((standing) => [standing.contestEntryId, standing.totalScore, standing.displayPosition])
      .sort((left, right) => String(left[0]).localeCompare(String(right[0])));
    expect(week(context.week1.id)).toEqual([['entry-alice', 1, 'T1'], ['entry-bob', 1, 'T1'], ['entry-cara', 0, '5'], ['entry-dan', 1, 'T1'], ['entry-erin', 1, 'T1']]);
    expect(week(context.week2.id)).toEqual([['entry-alice', 1, 'T1'], ['entry-bob', 0, 'T3'], ['entry-dan', 0, 'T3'], ['entry-erin', 1, 'T1']]);
    expect(expectDefined(context.world.contests.get(context.contest.id)).status).toBe(ContestStatus.ACTIVE);
  });

  it('counts a pick on a cancelled game as surviving, and completes the contest with weeks survived as the total once the last week settles', async () => {
    const context = setup();
    context.enterErin();
    // Alice picks the Raiders in week 3, on the game that is cancelled.
    context.games.predictions.set('entry-alice:game-5', {
      id: 'prediction-alice-5', contestEntryId: 'entry-alice', sportEventRoundMatchId: 'game-5',
      sportEventParticipantId: context.sideOf(context.gamesByNumber.g5, 'Raiders'), fedSeasonSeatId: null, confidence: null, pickedAt: T0, void: null, settled: null, createdAt: T0, updatedAt: T0,
    });
    const alice = expectDefined(context.world.entries.get('entry-alice'));
    context.world.entries.set(alice.id, {
      ...alice,
      slots: alice.slots.map((slot) => (slot.contestSeasonSlotId === context.slotOf(context.week3.id) ? { ...slot, status: ContestEntryStatus.SUBMITTED } : slot)),
    });
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));
    context.playWeek2();
    await settle(context, context.week2.id, later(WEEK_2, 48));
    context.playWeek3();
    const summary = await settle(context, context.week3.id, later(WEEK_3, 48));

    expect(summary).toMatchObject({ completed: true });
    const totals = (await context.world.standingRepo().findByContest(context.contest.id))
      .map((standing) => [standing.contestEntryId, standing.totalScore, standing.displayPosition])
      .sort((left, right) => String(left[0]).localeCompare(String(right[0])));
    expect(totals).toEqual([['entry-alice', 3, '1'], ['entry-bob', 1, 'T3'], ['entry-cara', 0, '5'], ['entry-dan', 1, 'T3'], ['entry-erin', 2, '2']]);
    expect(expectDefined(context.world.contests.get(context.contest.id)).status).toBe(ContestStatus.COMPLETED);
  });

  it('has the board of a COMPLETED contest refused when its settle saved no season or place for an entry, or nothing for a week, rather than ranked again', async () => {
    const context = setup();
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));
    context.playWeek2();
    await settle(context, context.week2.id, later(WEEK_2, 48));
    context.playWeek3();
    await settle(context, context.week3.id, later(WEEK_3, 48));
    context.setNow(later(WEEK_3, 49));
    expect((await context.standings()).entries).toHaveLength(4);

    const alice = expectDefined(context.world.standings.get('entry-alice'));
    context.world.standings.set('entry-alice', { ...alice, position: null });
    await expect(context.standings()).rejects.toThrow(`Completed contest ${context.contest.id} saved no place for entry entry-alice.`);

    context.world.standings.clear();
    await expect(context.standings()).rejects.toThrow(`Completed contest ${context.contest.id} saved no survivor season for entry entry-alice.`);

    context.world.settledSlots.clear();
    await expect(context.standings()).rejects.toThrow(`Completed contest ${context.contest.id} saved nothing for its week ${context.slotOf(context.week1.id)}.`);
  });

  it('freezes no standings for a cancelled week and leaves the contest live', async () => {
    const context = setup();
    context.setEventStatus(context.week1.id, SportEventStatus.CANCELLED);

    const summary = await context.settlement.settleContest(context.contest.id, { settleAt: later(WEEK_1, 48) });

    expect(summary).toMatchObject({ slotsSettled: 0, completed: false, standingsUpserted: 0 });
    expect(await context.world.slotStandingRepo().findByContest(context.contest.id)).toEqual([]);
    expect(expectDefined(context.world.contests.get(context.contest.id)).status).toBe(ContestStatus.ACTIVE);
  });

  it('keeps a week\'s frozen standings when the week is settled again', async () => {
    const context = setup();
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));

    await settle(context, context.week1.id, later(WEEK_1, 96));

    const frozen = await context.world.slotStandingRepo().findByContest(context.contest.id);
    expect(new Set(frozen.map((standing) => standing.asOf?.getTime()))).toEqual(new Set([later(WEEK_1, 48).getTime()]));
  });

  it('re-freezes every later settled week when an earlier week is re-settled, dropping the row of an entry the corrected result puts out before that week', async () => {
    const context = setup();
    const { g2 } = context.gamesByNumber;
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));
    context.playWeek2();
    await settle(context, context.week2.id, later(WEEK_2, 48));

    // The feed corrects week 1: the Raiders beat the Chiefs, so Bob, who picked the Chiefs, went out in week 1.
    context.play(g2, MatchSide.AWAY);
    const week1SeasonSlotId = expectDefined(context.contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === context.slotOf(context.week1.id))).seasonSlotId;
    await settleCorrected(context.world, context.settlement, context.contest.id, { seasonSlotId: week1SeasonSlotId, settleAt: later(WEEK_2, 96) });

    const frozen = await context.world.slotStandingRepo().findByContest(context.contest.id);
    const week = (sportEventId: string) => frozen
      .filter((standing) => standing.contestSeasonSlotId === context.slotOf(sportEventId))
      .map((standing) => [standing.contestEntryId, standing.totalScore])
      .sort((left, right) => String(left[0]).localeCompare(String(right[0])));
    expect(week(context.week1.id)).toEqual([['entry-alice', 1], ['entry-bob', 0], ['entry-cara', 0], ['entry-dan', 1]]);
    expect(week(context.week2.id)).toEqual([['entry-alice', 1], ['entry-dan', 0]]);
  });

  it('settles a later week alone, leaving an earlier week as it was frozen', async () => {
    const context = setup();
    context.enterErin();
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));
    context.playWeek2();

    const summary = await settle(context, context.week2.id, later(WEEK_2, 48));

    expect(summary).toMatchObject({ slotsSettled: 1, completed: false });
    expect(await frozenAsOf(context)).toEqual([
      [context.slotOf(context.week1.id), later(WEEK_1, 48).getTime()],
      [context.slotOf(context.week2.id), later(WEEK_2, 48).getTime()],
    ]);
  });

  it('re-freezes a Re-settled week and the frozen weeks after it, but no week before it, and writes no week that has not finished', async () => {
    const context = setup();
    context.enterErin();
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));
    context.playWeek2();
    await settle(context, context.week2.id, later(WEEK_2, 48));
    const seasonSlotOf = (sportEventId: string) => expectDefined(context.contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === context.slotOf(sportEventId))).seasonSlotId;

    const summary = await settleCorrected(context.world, context.settlement, context.contest.id, { seasonSlotId: seasonSlotOf(context.week2.id), settleAt: later(WEEK_2, 96) });

    expect(summary).toMatchObject({ slotsSettled: 1, completed: false });
    expect(await frozenAsOf(context)).toEqual([
      [context.slotOf(context.week1.id), later(WEEK_1, 48).getTime()],
      [context.slotOf(context.week2.id), later(WEEK_2, 96).getTime()],
    ]);
  });

  it('re-freezes no week after the last on a Re-settle of the last week, leaving every earlier week as it was frozen', async () => {
    const context = setup();
    context.enterErin();
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));
    context.playWeek2();
    await settle(context, context.week2.id, later(WEEK_2, 48));
    context.playWeek3();
    await settle(context, context.week3.id, later(WEEK_3, 48));
    const week3SeasonSlotId = expectDefined(context.contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === context.slotOf(context.week3.id))).seasonSlotId;

    await settleCorrected(context.world, context.settlement, context.contest.id, { seasonSlotId: week3SeasonSlotId, settleAt: later(WEEK_3, 96) });

    expect(await frozenAsOf(context)).toEqual([
      [context.slotOf(context.week1.id), later(WEEK_1, 48).getTime()],
      [context.slotOf(context.week2.id), later(WEEK_2, 48).getTime()],
      [context.slotOf(context.week3.id), later(WEEK_3, 96).getTime()],
    ]);
  });

  it('freezes the week that finished and each later week frozen before it again on a plain settle, so a later week\'s snapshot follows the run', async () => {
    const context = setup();
    context.enterErin();
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));
    // Week 3 finishes while week 2 is still being played.
    context.playWeek3();
    await settle(context, context.week3.id, later(WEEK_3, 48));
    context.playWeek2();

    await settle(context, context.week2.id, later(WEEK_3, 96));

    expect(await frozenAsOf(context)).toEqual([
      [context.slotOf(context.week1.id), later(WEEK_1, 48).getTime()],
      [context.slotOf(context.week2.id), later(WEEK_3, 96).getTime()],
      [context.slotOf(context.week3.id), later(WEEK_3, 96).getTime()],
    ]);
  });

  it('writes each week a Re-settle freezes again with its own event\'s live standings job', async () => {
    const context = setup();
    const slotStandings = context.world.slotStandingRepo();
    const writes = jest.spyOn(slotStandings, 'upsertMany');
    const settlement = calledVia(new ContestSettlementService({ years: OPEN_CHAMPIONSHIP_YEARS, finalBoxScores: NO_FINAL_BOX_SCORE_WAIT, domainEvents: testDomainEvents(), ...context.deps, slotStandings, predictions: context.games.predictionRepo(), gamePicks: context.games.gamePicks(), ...context.games.gameReaders(), contests: context.world.contestRepo(), sportEvents: context.world.sportEventRepo(), squares: fakeSquaresRepo(), championship: { recordContestFinishes: async () => 0 } }), viaJobHandler);
    context.playWeek1();
    context.setEventStatus(context.week1.id, SportEventStatus.COMPLETED);
    await settlement.settleContest(context.contest.id, { settleAt: later(WEEK_1, 48) });
    context.playWeek2();
    context.setEventStatus(context.week2.id, SportEventStatus.COMPLETED);
    await settlement.settleContest(context.contest.id, { settleAt: later(WEEK_2, 48) });
    writes.mockClear();
    const week1SeasonSlotId = expectDefined(context.contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === context.slotOf(context.week1.id))).seasonSlotId;

    await settleCorrected(context.world, settlement, context.contest.id, { seasonSlotId: week1SeasonSlotId, settleAt: later(WEEK_2, 96) });

    expect(writes.mock.calls.map(([, , , jobs]) => jobs.map((job) => [job.type, job.payload]))).toEqual([
      [[BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS, { sportEventId: context.week1.id }]],
      [[BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS, { sportEventId: context.week2.id }]],
    ]);
  });

  it('counts each entry\'s decided weeks as its season standing\'s scored picks: the weeks it survived and the week it went out in', async () => {
    const context = setup();
    context.enterErin();
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));
    context.playWeek2();
    await settle(context, context.week2.id, later(WEEK_2, 48));
    context.playWeek3();
    await settle(context, context.week3.id, later(WEEK_3, 48));

    const totals = (await context.world.standingRepo().findByContest(context.contest.id))
      .map((standing) => [standing.contestEntryId, standing.totalScore, standing.scoredPickCount])
      .sort((left, right) => String(left[0]).localeCompare(String(right[0])));
    // Alice and Erin survive two weeks and go out in week 3, left unsubmitted; Bob and Dan go out in week 2, Cara in week 1.
    expect(totals).toEqual([['entry-alice', 2, 3], ['entry-bob', 1, 2], ['entry-cara', 0, 1], ['entry-dan', 1, 2], ['entry-erin', 2, 3]]);
  });

  it('freezes the same weeks survived and places the live survivor leaderboard showed with the last week\'s games final (#1435)', async () => {
    const context = setup();
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));
    context.playWeek2();
    await settle(context, context.week2.id, later(WEEK_2, 48));
    context.playWeek3();
    context.setNow(later(WEEK_3, 24));
    const live = await context.standings();

    await settle(context, context.week3.id, later(WEEK_3, 48));

    const totals = (await context.world.standingRepo().findByContest(context.contest.id))
      .sort((left, right) => (left.position ?? Infinity) - (right.position ?? Infinity) || left.contestEntryId.localeCompare(right.contestEntryId))
      .map((standing) => [standing.contestEntryId, standing.totalScore, standing.displayPosition]);
    expect(totals).toEqual(live.entries.map((entry) => [entry.entryId, entry.weeksSurvived, entry.displayPosition]));
  });

  it('reads who won the games of only the weeks each survivor contest has not settled, once, on the last week, and completes each of them', async () => {
    const context = setup();
    context.enterErin();
    const second = context.world.addContest(context.world.addLeague().id, {
      name: 'Second survivor',
      status: ContestStatus.ACTIVE,
      contestType: ContestType.SURVIVOR,
      sportEventIds: [context.week1.id, context.week2.id, context.week3.id],
    });
    context.world.addConfiguration(second.id, {
      rules: storedContestRules({ contestType: ContestType.SURVIVOR }),
    });
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));
    context.playWeek2();
    await settle(context, context.week2.id, later(WEEK_2, 48));
    context.playWeek3();
    context.setEventStatus(context.week3.id, SportEventStatus.COMPLETED);
    const reads: string[] = [];
    const matches = context.games.matchRepo();
    const sportEvents = context.world.sportEventRepo();
    const settlement = calledVia(new ContestSettlementService({ years: OPEN_CHAMPIONSHIP_YEARS, finalBoxScores: NO_FINAL_BOX_SCORE_WAIT,
      domainEvents: testDomainEvents(),
      ...context.deps, predictions: context.games.predictionRepo(), gamePicks: context.games.gamePicks(),
      ...gameReadersOver({
        ...matches,
        findShapesInSeasonSlots: async (sportEventIds, seasonSlotIds) => {
          reads.push(`shapes:${sportEventIds.join(',')}`);
          return matches.findShapesInSeasonSlots(sportEventIds, seasonSlotIds);
        },
        findResultsInSeasonSlot: async (sportEventId, seasonSlotId) => {
          reads.push(`results:${sportEventId}`);
          return matches.findResultsInSeasonSlot(sportEventId, seasonSlotId);
        },
      }),
      sportEvents: {
        ...sportEvents,
        findContestEvents: async (ids) => {
          reads.push(...ids.map((id) => `event:${id}`));
          return sportEvents.findContestEvents(ids);
        },
      },
      contests: context.world.contestRepo(),
      squares: fakeSquaresRepo(),
      championship: { recordContestFinishes: async () => 0 },
    }), viaJobHandler);

    const summaries = [await settlement.settleContest(context.contest.id, { settleAt: later(WEEK_3, 48) }), await settlement.settleContest(second.id, { settleAt: later(WEEK_3, 48) })];

    expect(summaries.map((summary) => summary.completed)).toEqual([true, true]);
    const weeks = [context.week1.id, context.week2.id, context.week3.id];
    // Each contest's settlement reads its weeks' events in one read. The first has two settled weeks, read
    // as they were saved, so it reads who won the last week's games alone; the second settles all three, and with
    // nobody entered is over in week 1 (#4625), whose games alone it reads again. No score is read.
    expect(reads.sort()).toEqual([...[...weeks, ...weeks].map((id) => `event:${id}`), `shapes:${context.week1.id}`, `shapes:${context.week3.id}`, `shapes:${weeks.join(',')}`].sort());
  });

  it('ranks the settled season by the run, not the weekly snapshots, when a postponed week 1 game is played after week 2 settled', async () => {
    const context = setup();
    const { g1, g2, g3, g4 } = context.gamesByNumber;
    // Bills v Jets is postponed: week 2 is played and settles while week 1 is still open.
    context.play(g2, MatchSide.HOME);
    context.play(g3, MatchSide.HOME);
    context.play(g4, MatchSide.HOME);
    await settle(context, context.week2.id, later(WEEK_2, 48));
    // Then the Jets win it, putting out Alice and Dan in week 1, and week 1 settles.
    context.play(g1, MatchSide.AWAY);
    await settle(context, context.week1.id, later(WEEK_2, 72));
    context.playWeek3();
    await settle(context, context.week3.id, later(WEEK_3, 48));

    // Week 2's snapshot froze a 1 for Alice, who the run puts out in week 1 with no week survived.
    const totals = (await context.world.standingRepo().findByContest(context.contest.id))
      .map((standing) => [standing.contestEntryId, standing.totalScore, standing.displayPosition])
      .sort((left, right) => String(left[0]).localeCompare(String(right[0])));
    expect(totals).toEqual([['entry-alice', 0, 'T3'], ['entry-bob', 1, 'T1'], ['entry-cara', 1, 'T1'], ['entry-dan', 0, 'T3']]);
    const board = await context.standings();
    expect(board.entries.map((entry) => [entry.entryName, entry.weeksSurvived, entry.displayPosition]))
      .toEqual([['Bob', 1, 'T1'], ['Cara', 1, 'T1'], ['Alice', 0, 'T3'], ['Dan', 0, 'T3']]);
  });
});

describe('ContestSettlementService — what a survivor week saves (#3969)', () => {
  /** A pick's saved result and points; its saved team is checked on its own below. */
  const savedPick = (context: Context, entryId: string, game: SportEventRoundMatchResults) => {
    const settled = expectDefined(context.games.predictions.get(`${entryId}:${game.id}`)).settled;
    return settled === null ? null : { result: settled.result, points: settled.points };
  };
  /** Each entry's saved week row, by entry: its outcome, cause and lives lost, and its correct pick count. */
  const savedWeek = async (context: Context, sportEventId: string) => Object.fromEntries((await context.world.slotStandingRepo().findByContest(context.contest.id))
    .filter((row) => row.contestSeasonSlotId === context.slotOf(sportEventId))
    .map((row) => [row.contestEntryId, { ...context.world.survivorWeeks.get(`${row.contestEntryId}:${row.contestSeasonSlotId}`), correctPickCount: row.correctPickCount }]));
  const settleWeeks1And2 = async (context: Context) => {
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));
    context.playWeek2();
    await settle(context, context.week2.id, later(WEEK_2, 48));
  };

  it('saves each later week again when an earlier week settles after it, so an entry a postponed week 1 game puts out keeps no saved week 2 or 3 row and no saved pick result there, as the board shows', async () => {
    const context = setup();
    const { g1, g2, g3, g4 } = context.gamesByNumber;
    // Bills v Jets is postponed: week 2 is played and settles while week 1 is still open.
    context.play(g2, MatchSide.HOME);
    context.play(g3, MatchSide.HOME);
    context.play(g4, MatchSide.HOME);
    await settle(context, context.week2.id, later(WEEK_2, 48));
    // Then the Jets win it, putting out Alice and Dan in week 1, and week 1 settles.
    context.play(g1, MatchSide.AWAY);
    await settle(context, context.week1.id, later(WEEK_2, 72));
    context.playWeek3();
    await settle(context, context.week3.id, later(WEEK_3, 48));

    const savedWeeks = async (): Promise<Record<string, string[]>> => Object.fromEntries(await Promise.all([context.week1, context.week2, context.week3]
      .map(async (week, index): Promise<[string, string[]]> => [`week ${String(index + 1)}`, Object.keys(await savedWeek(context, week.id)).sort()])));
    expect(await savedWeeks()).toEqual({
      'week 1': ['entry-alice', 'entry-bob', 'entry-cara', 'entry-dan'],
      'week 2': ['entry-bob', 'entry-cara'],
      // Bob and Cara went out in week 2, so no one plays week 3.
      'week 3': [],
    });
    const laterWeekResults = [...context.games.predictions.values()]
      .filter((pick) => ['entry-alice', 'entry-dan'].includes(pick.contestEntryId)
        && [...context.games.matches.values()].some((game) => game.id === pick.sportEventRoundMatchId && game.sportEventId !== context.week1.id))
      .map((pick) => pick.settled);
    expect(laterWeekResults.every((settled) => settled === null)).toBe(true);
    expect(context.world.survivorSeasons.get('entry-alice')).toEqual({ weeksSurvived: 0, outContestSeasonSlotId: context.slotOf(context.week1.id) });
    const board = await context.standings();
    expect(board.entries.map((entry) => [entry.entryName, entry.weeksSurvived])).toEqual([['Bob', 1], ['Cara', 1], ['Alice', 0], ['Dan', 0]]);
  });

  it('shows the week undecided for a pick whose game had no result when a root admin completed the week by hand, and still settles the weeks after it', async () => {
    const context = setup();
    const { g1, g3, g4 } = context.gamesByNumber;
    context.setNow(later(WEEK_2, 48));
    // Bills v Jets is never played; Bob's Chiefs win. The root admin completes week 1 as it stands.
    context.play(context.gamesByNumber.g2, MatchSide.HOME);
    await settle(context, context.week1.id, later(WEEK_1, 48));
    const board = await context.standings();
    expect(expectDefined(board.entries.find((entry) => entry.entryName === 'Alice'))).toMatchObject({ alive: true, weeksSurvived: 0 });

    context.play(g3, MatchSide.HOME);
    context.play(g4, MatchSide.HOME);
    await expect(settle(context, context.week2.id, later(WEEK_2, 48))).resolves.toMatchObject({ slotsSettled: 1 });

    expect((await savedWeek(context, context.week2.id))['entry-alice']).toMatchObject({ outcome: SurvivorWeekOutcome.SURVIVED, livesLost: 0 });
    // The game is played after all: the Re-settle of week 1 saves what it decided.
    context.play(g1, MatchSide.AWAY);
    const week1SeasonSlotId = expectDefined(context.contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === context.slotOf(context.week1.id))).seasonSlotId;
    await settleCorrected(context.world, context.settlement, context.contest.id, { seasonSlotId: week1SeasonSlotId, settleAt: later(WEEK_2, 72) });
    expect((await savedWeek(context, context.week1.id))['entry-alice']).toMatchObject({ outcome: SurvivorWeekOutcome.ELIMINATED });
    expect(await savedWeek(context, context.week2.id)).not.toHaveProperty('entry-alice');
  });

  describe('a week cancelled after a later week settled (#4052)', () => {
    /** Fay lets week 1 go by and picks the Bills, who win week 2, which settles while week 1 is open; then week 1 is cancelled. */
    const cancelWeek1AfterWeek2Settled = async (rules: Parameters<typeof setup>[0] = {}) => {
      const context = setup(rules);
      const { g3, g6 } = context.gamesByNumber;
      const fay = context.enter('Fay', [
        { sportEventId: context.week2.id, pick: [g3, 'Bills'], submitted: true },
        { sportEventId: context.week3.id, pick: [g6, 'Chiefs'], submitted: true },
      ]);
      context.setNow(later(WEEK_2, 48));
      context.playWeek2();
      await settle(context, context.week2.id, later(WEEK_2, 48));
      const beforeCancel = await savedWeek(context, context.week2.id);
      context.setEventStatus(context.week1.id, SportEventStatus.CANCELLED);
      return { context, fay, beforeCancel };
    };
    const onBoard = async (context: Context, name: string) => expectDefined((await context.standings()).entries.find((entry) => entry.entryName === name));

    it('shows the board with the later week undecided for an entry the cancel brings back in, until the next settle', async () => {
      const { context, beforeCancel } = await cancelWeek1AfterWeek2Settled();
      expect(beforeCancel).not.toHaveProperty('entry-fay');

      expect(await onBoard(context, 'Fay')).toMatchObject({ weeksSurvived: 0, alive: true });
    });

    it('settles the later week again on the settle after the cancel, saving the week of the entry it brings back in, and once only', async () => {
      const { context } = await cancelWeek1AfterWeek2Settled();

      await expect(context.settlement.settleContest(context.contest.id, { settleAt: later(WEEK_2, 72) })).resolves.toMatchObject({ slotsSettled: 1, completed: false });

      expect((await savedWeek(context, context.week2.id))['entry-fay']).toEqual({ outcome: SurvivorWeekOutcome.SURVIVED, cause: SurvivorWeekCause.PICK, livesLost: 0, correctPickCount: 1 });
      expect(await onBoard(context, 'Fay')).toMatchObject({ weeksSurvived: 1, alive: true });
      await expect(context.settlement.settleContest(context.contest.id, { settleAt: later(WEEK_2, 96) })).resolves.toMatchObject({ slotsSettled: 0 });
      expect(await frozenAsOf(context)).toEqual([[context.slotOf(context.week2.id), later(WEEK_2, 72).getTime()]]);
    });

    it('completes the contest on its last week with the week it brought back counted, though no settle ran in between', async () => {
      const { context, fay } = await cancelWeek1AfterWeek2Settled();
      context.playWeek3();
      context.setNow(later(WEEK_3, 48));

      await expect(settle(context, context.week3.id, later(WEEK_3, 48))).resolves.toMatchObject({ slotsSettled: 2, completed: true });

      expect(context.world.survivorSeasons.get(fay.id)).toEqual({ weeksSurvived: 2, outContestSeasonSlotId: null });
      expect(await onBoard(context, 'Fay')).toMatchObject({ weeksSurvived: 2, displayPosition: '1' });
    });

    it('saves a week that put the entry out as a life lost once the cancel gives back the life lost before it', async () => {
      const context = setup({ lives: 2 });
      // Bob's Chiefs lose week 1, still open, and the Jets lose week 2: out, until week 1 is cancelled.
      context.setNow(later(WEEK_2, 48));
      context.play(context.gamesByNumber.g2, MatchSide.AWAY);
      context.playWeek2();
      await settle(context, context.week2.id, later(WEEK_2, 48));
      expect((await savedWeek(context, context.week2.id))['entry-bob']).toMatchObject({ outcome: SurvivorWeekOutcome.ELIMINATED, livesLost: 2 });
      context.setEventStatus(context.week1.id, SportEventStatus.CANCELLED);

      await context.settlement.settleContest(context.contest.id, { settleAt: later(WEEK_2, 72) });

      expect((await savedWeek(context, context.week2.id))['entry-bob']).toMatchObject({ outcome: SurvivorWeekOutcome.LIFE_LOST, livesLost: 1 });
    });

    it('leaves the later week as it was saved where the cancel changes no entry\'s week', async () => {
      const context = setup();
      context.setNow(later(WEEK_2, 48));
      context.playWeek1();
      context.playWeek2();
      context.world.entries.delete('entry-cara');
      await settle(context, context.week2.id, later(WEEK_2, 48));
      context.setEventStatus(context.week1.id, SportEventStatus.CANCELLED);

      await expect(context.settlement.settleContest(context.contest.id, { settleAt: later(WEEK_2, 72) })).resolves.toMatchObject({ slotsSettled: 0 });

      expect(await frozenAsOf(context)).toEqual([[context.slotOf(context.week2.id), later(WEEK_2, 48).getTime()]]);
    });
  });

  it('saves each week\'s outcome, what decided it and the lives lost by then, and each deciding pick\'s result with no points', async () => {
    const context = setup();
    const { g1, g2, g3, g4 } = context.gamesByNumber;
    await settleWeeks1And2(context);

    expect(await savedWeek(context, context.week1.id)).toEqual({
      'entry-alice': { outcome: SurvivorWeekOutcome.SURVIVED, cause: SurvivorWeekCause.PICK, livesLost: 0, correctPickCount: 1 },
      'entry-bob': { outcome: SurvivorWeekOutcome.SURVIVED, cause: SurvivorWeekCause.PICK, livesLost: 0, correctPickCount: 1 },
      'entry-cara': { outcome: SurvivorWeekOutcome.ELIMINATED, cause: SurvivorWeekCause.PICK, livesLost: 1, correctPickCount: 0 },
      'entry-dan': { outcome: SurvivorWeekOutcome.SURVIVED, cause: SurvivorWeekCause.PICK, livesLost: 0, correctPickCount: 1 },
    });
    // Dan left week 2 in draft: the week, not his pick, put him out.
    expect(await savedWeek(context, context.week2.id)).toEqual({
      'entry-alice': { outcome: SurvivorWeekOutcome.SURVIVED, cause: SurvivorWeekCause.PICK, livesLost: 0, correctPickCount: 1 },
      'entry-bob': { outcome: SurvivorWeekOutcome.ELIMINATED, cause: SurvivorWeekCause.PICK, livesLost: 1, correctPickCount: 0 },
      'entry-dan': { outcome: SurvivorWeekOutcome.ELIMINATED, cause: SurvivorWeekCause.NO_PICK, livesLost: 1, correctPickCount: 0 },
    });
    expect(savedPick(context, 'entry-alice', g1)).toEqual({ result: PickOutcome.CORRECT, points: null });
    expect(savedPick(context, 'entry-cara', g1)).toEqual({ result: PickOutcome.BUSTED, points: null });
    expect(savedPick(context, 'entry-bob', g2)).toEqual({ result: PickOutcome.CORRECT, points: null });
    expect(savedPick(context, 'entry-bob', g3)).toEqual({ result: PickOutcome.BUSTED, points: null });
    expect(savedPick(context, 'entry-dan', g4)).toBeNull();
    // Each saved pick stood for the team it named, and each week counted its two games.
    const saved = [...context.games.predictions.values()].filter((pick) => pick.settled !== null);
    expect(saved.length).toBeGreaterThan(0);
    expect(saved.every((pick) => pick.settled?.sportEventParticipantId === pick.sportEventParticipantId)).toBe(true);
    expect([context.week1, context.week2].map((week) => context.world.settledSlots.get(context.slotOf(week.id)))).toEqual([
      { tiebreakerActual: null, countedGameCount: 2 },
      { tiebreakerActual: null, countedGameCount: 2 },
    ]);
  });

  it('saves each entry\'s weeks survived and the week it went out on its season standing once the last week settles', async () => {
    const context = setup();
    context.enterErin();
    await settleWeeks1And2(context);
    context.playWeek3();
    await settle(context, context.week3.id, later(WEEK_3, 48));

    const season = Object.fromEntries((await context.world.standingRepo().findByContest(context.contest.id))
      .map((row) => [row.contestEntryId, { ...context.world.survivorSeasons.get(row.contestEntryId), correctPickCount: row.correctPickCount }]));
    // Alice and Erin pick nothing in week 3, so they go out there.
    expect(season).toEqual({
      'entry-alice': { weeksSurvived: 2, outContestSeasonSlotId: context.slotOf(context.week3.id), correctPickCount: 2 },
      'entry-bob': { weeksSurvived: 1, outContestSeasonSlotId: context.slotOf(context.week2.id), correctPickCount: 1 },
      'entry-cara': { weeksSurvived: 0, outContestSeasonSlotId: context.slotOf(context.week1.id), correctPickCount: 0 },
      'entry-dan': { weeksSurvived: 1, outContestSeasonSlotId: context.slotOf(context.week2.id), correctPickCount: 1 },
      'entry-erin': { weeksSurvived: 2, outContestSeasonSlotId: context.slotOf(context.week3.id), correctPickCount: 2 },
    });
  });

  it('keeps the saved weeks and picks when a result is corrected with no Re-settle, and rewrites them together on the Re-settle, clearing a later pick the correction made count for nothing', async () => {
    const context = setup();
    const { g2, g3 } = context.gamesByNumber;
    await settleWeeks1And2(context);

    // The feed corrects week 1: the Raiders beat the Chiefs, so Bob went out in week 1.
    context.play(g2, MatchSide.AWAY);
    await settle(context, context.week1.id, later(WEEK_2, 72));
    expect(savedPick(context, 'entry-bob', g2)).toEqual({ result: PickOutcome.CORRECT, points: null });
    expect((await savedWeek(context, context.week1.id))['entry-bob']).toMatchObject({ outcome: SurvivorWeekOutcome.SURVIVED });

    const week1SeasonSlotId = expectDefined(context.contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === context.slotOf(context.week1.id))).seasonSlotId;
    await settleCorrected(context.world, context.settlement, context.contest.id, { seasonSlotId: week1SeasonSlotId, settleAt: later(WEEK_2, 96) });

    expect(savedPick(context, 'entry-bob', g2)).toEqual({ result: PickOutcome.BUSTED, points: null });
    expect((await savedWeek(context, context.week1.id))['entry-bob']).toEqual({ outcome: SurvivorWeekOutcome.ELIMINATED, cause: SurvivorWeekCause.PICK, livesLost: 1, correctPickCount: 0 });
    expect((await savedWeek(context, context.week2.id))['entry-bob']).toBeUndefined();
    expect(savedPick(context, 'entry-bob', g3)).toBeNull();
  });

  it('saves a lost life as LIFE_LOST with the lives lost so far, in a contest of two lives', async () => {
    const context = setup({ lives: 2 });
    await settleWeeks1And2(context);

    expect((await savedWeek(context, context.week2.id))['entry-bob']).toEqual({ outcome: SurvivorWeekOutcome.LIFE_LOST, cause: SurvivorWeekCause.PICK, livesLost: 1, correctPickCount: 0 });
    // Cara lost her first life in week 1 and missed week 2: out with both lives lost.
    expect((await savedWeek(context, context.week2.id))['entry-cara']).toEqual({ outcome: SurvivorWeekOutcome.ELIMINATED, cause: SurvivorWeekCause.NO_PICK, livesLost: 2, correctPickCount: 0 });
  });
});

describe('ContestSettlementService — a survivor contest that is decided before its last week (#4625)', () => {
  const endedOn = (context: Context) => {
    const contest = expectDefined(context.world.contests.get(context.contest.id));
    const slots = contest.coveredSlots;
    const firstNotPlayed = slots.findIndex((slot) => slot.isAfterEnd);
    return { status: contest.status, endedOn: firstNotPlayed < 0 ? null : expectDefined(slots[firstNotPlayed - 1]).contestSeasonSlotId };
  };
  const placesOf = async (context: Context) => (await context.world.standingRepo().findByContest(context.contest.id))
    .map((standing) => [standing.contestEntryId, standing.totalScore, standing.displayPosition])
    .sort((left, right) => String(left[0]).localeCompare(String(right[0])));
  const seasonSlotOf = (context: Context, sportEventId: string) => expectDefined(
    context.contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === context.slotOf(sportEventId))).seasonSlotId;
  /** Weeks 1 and 2 settled: only Alice comes through week 2, where Bob and Dan go out. */
  const settledToAlice = async () => {
    const context = setup();
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));
    context.playWeek2();
    await settle(context, context.week2.id, later(WEEK_2, 48));
    return context;
  };

  it('ends on the week that leaves one entry in: it wins, the rest place by when they went out, and the end week is saved with the move to COMPLETED', async () => {
    const context = await settledToAlice();

    expect(endedOn(context)).toEqual({ status: ContestStatus.COMPLETED, endedOn: context.slotOf(context.week2.id) });
    expect(await placesOf(context)).toEqual([['entry-alice', 2, '1'], ['entry-bob', 1, 'T2'], ['entry-cara', 0, '4'], ['entry-dan', 1, 'T2']]);
  });

  it('ends on the week that leaves nobody in, with the entries it put out sharing first', async () => {
    const context = setup();
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));
    const { g3, g4 } = context.gamesByNumber;
    // The Bills and the Raiders win week 2: Alice's Chiefs, Bob's Jets and Dan's missed week all go out.
    context.play(g3, MatchSide.HOME);
    context.play(g4, MatchSide.AWAY);
    await settle(context, context.week2.id, later(WEEK_2, 48));

    expect(endedOn(context)).toEqual({ status: ContestStatus.COMPLETED, endedOn: context.slotOf(context.week2.id) });
    expect(await placesOf(context)).toEqual([['entry-alice', 1, 'T1'], ['entry-bob', 1, 'T1'], ['entry-cara', 0, '4'], ['entry-dan', 1, 'T1']]);
  });

  it('plays on while two are left, and saves no end week for a season that runs to its last', async () => {
    const context = setup();
    context.enterErin();
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));
    context.playWeek2();
    await settle(context, context.week2.id, later(WEEK_2, 48));
    expect(endedOn(context)).toEqual({ status: ContestStatus.ACTIVE, endedOn: null });

    context.playWeek3();
    await settle(context, context.week3.id, later(WEEK_3, 48));
    expect(endedOn(context)).toEqual({ status: ContestStatus.COMPLETED, endedOn: null });
  });

  it('counts an entry that never submitted a week as still in while it has a life, so it holds the end back for that week alone', async () => {
    const context = setup({ lives: 2 });
    // Weeks 1 and 2 put Cara out and take a life from Bob and Dan; these three would be in with Alice.
    for (const gone of ['entry-bob', 'entry-dan', 'entry-cara']) context.world.entries.delete(gone);
    context.enter('Eve', []);
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));
    expect(endedOn(context)).toEqual({ status: ContestStatus.ACTIVE, endedOn: null });

    context.playWeek2();
    await settle(context, context.week2.id, later(WEEK_2, 48));
    expect(endedOn(context)).toEqual({ status: ContestStatus.COMPLETED, endedOn: context.slotOf(context.week2.id) });
  });

  it('shows the finished board with the weeks played and no week after them, and opens the entry on no later week', async () => {
    const context = await settledToAlice();
    context.setNow(later(WEEK_3, 1));
    const board = await context.standings();

    expect(board.weeks.map((week) => week.name)).toEqual(['Week 1', 'Week 2']);
    expect(board.entries.map((entry) => [entry.entryName, entry.displayPosition, entry.weeks.length])).toEqual([['Alice', '1', 2], ['Bob', 'T2', 2], ['Dan', 'T2', 2], ['Cara', '4', 2]]);
    const rows = (await context.leaderboard()).entries;
    expect(rows).toHaveLength(4);
    await expectRefused(context.predictions.getGamePicks({ contestId: context.contest.id, entryId: 'entry-alice', contestSeasonSlotId: context.slotOf(context.week3.id), actorUserId: context.userOf('Alice') }), 'CONTEST_SLOT_NOT_IN_CONTEST');
  });

  it('leaves a pick submitted for a week after the end as it is when its game is postponed', async () => {
    const context = setup();
    const { g5 } = context.gamesByNumber;
    // Alice submitted week 3 before week 2 ended the contest.
    context.games.predictions.set('entry-alice:game-5', {
      id: 'prediction-alice-5', contestEntryId: 'entry-alice', sportEventRoundMatchId: g5.id, sportEventParticipantId: context.sideOf(g5, 'Raiders'),
      fedSeasonSeatId: null, confidence: null, pickedAt: T0, void: null, settled: null, createdAt: T0, updatedAt: T0,
    });
    const week3Slot = context.slotOf(context.week3.id);
    const alice = expectDefined(context.world.entries.get('entry-alice'));
    context.world.entries.set(alice.id, { ...alice, slots: alice.slots.map((slot) => (slot.contestSeasonSlotId === week3Slot ? { ...slot, status: ContestEntryStatus.SUBMITTED } : slot)) });
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));
    context.playWeek2();
    await settle(context, context.week2.id, later(WEEK_2, 48));

    await context.postpone(g5);

    expect(expectDefined(context.world.entries.get('entry-alice')).slots.find((slot) => slot.contestSeasonSlotId === week3Slot)?.status).toBe(ContestEntryStatus.SUBMITTED);
  });

  it('does not start again when a corrected result would have left another entry in: a Re-settle writes the places again over the weeks played and keeps the end week', async () => {
    const context = await settledToAlice();
    // The feed corrects week 2: the Jets beat the Bills, so Bob came through it too.
    context.play(context.gamesByNumber.g3, MatchSide.AWAY);

    await settleCorrected(context.world, context.settlement, context.contest.id, { seasonSlotId: seasonSlotOf(context, context.week2.id), settleAt: later(WEEK_2, 96) });

    expect(endedOn(context)).toEqual({ status: ContestStatus.COMPLETED, endedOn: context.slotOf(context.week2.id) });
    expect(await placesOf(context)).toEqual([['entry-alice', 2, 'T1'], ['entry-bob', 2, 'T1'], ['entry-cara', 0, '4'], ['entry-dan', 1, '3']]);
  });

  it('keeps the week it ended on when a corrected result would have ended it a week sooner', async () => {
    const context = await settledToAlice();
    // The feed corrects week 1: the Jets beat the Bills and the Raiders the Chiefs, so only Cara came through it.
    context.play(context.gamesByNumber.g1, MatchSide.AWAY);
    context.play(context.gamesByNumber.g2, MatchSide.AWAY);

    await settleCorrected(context.world, context.settlement, context.contest.id, { seasonSlotId: seasonSlotOf(context, context.week1.id), settleAt: later(WEEK_2, 96) });

    expect(endedOn(context)).toEqual({ status: ContestStatus.COMPLETED, endedOn: context.slotOf(context.week2.id) });
    // Cara submitted no week 2, so she goes out there, first alone.
    expect(await placesOf(context)).toEqual([['entry-alice', 0, 'T2'], ['entry-bob', 0, 'T2'], ['entry-cara', 1, '1'], ['entry-dan', 0, 'T2']]);
  });

  it('settles nothing in a week after the end, on a settle and on a Re-settle of it', async () => {
    const context = await settledToAlice();
    const places = await placesOf(context);
    context.playWeek3();

    await settle(context, context.week3.id, later(WEEK_3, 48));
    const summary = await settleCorrected(context.world, context.settlement, context.contest.id, { seasonSlotId: seasonSlotOf(context, context.week3.id), settleAt: later(WEEK_3, 96) });

    expect(summary).toMatchObject({ slotsSettled: 0, standingsUpserted: 0, completed: false });
    expect(await frozenAsOf(context)).toEqual([
      [context.slotOf(context.week1.id), later(WEEK_1, 48).getTime()],
      [context.slotOf(context.week2.id), later(WEEK_2, 48).getTime()],
    ]);
    expect(await placesOf(context)).toEqual(places);
    expect(endedOn(context)).toEqual({ status: ContestStatus.COMPLETED, endedOn: context.slotOf(context.week2.id) });
  });

  it('puts nobody out for a later week already under way when it ends', async () => {
    const context = setup();
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));
    context.playWeek2();
    // Week 2 settles late, once week 3 has started and Alice has submitted nothing in it.
    await settle(context, context.week2.id, later(WEEK_3, 30));

    expect(endedOn(context)).toEqual({ status: ContestStatus.COMPLETED, endedOn: context.slotOf(context.week2.id) });
    expect(context.world.survivorSeasons.get('entry-alice')).toEqual({ weeksSurvived: 2, outContestSeasonSlotId: null });
  });

  it('saves no end week where the only weeks left are cancelled', async () => {
    const context = setup();
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));
    context.setEventStatus(context.week3.id, SportEventStatus.CANCELLED);
    context.playWeek2();
    await settle(context, context.week2.id, later(WEEK_2, 48));

    expect(endedOn(context)).toEqual({ status: ContestStatus.COMPLETED, endedOn: null });
  });
});

describe('survivorSeasonEnd', () => {
  const slot = (contestSeasonSlotId: string, state: SurvivorSeasonSlot['state'] = 'DECIDED'): SurvivorSeasonSlot => ({ contestSeasonSlotId, state });
  const outIn = (eliminatedInSlotId: string | null) => ({ eliminatedInSlotId, weeks: [] });
  const rules = { lives: 1, neverSubmitted: 0, settledThroughSlotId: null };

  it('answers the first week with at most one entry left, and null while two are', () => {
    const slots = [slot('w1'), slot('w2'), slot('w3', 'OPEN')];
    expect(survivorSeasonEnd(slots, [outIn('w1'), outIn('w2'), outIn(null)], rules)).toBe('w2');
    expect(survivorSeasonEnd(slots, [outIn('w1'), outIn('w1')], rules)).toBe('w1');
    expect(survivorSeasonEnd(slots, [outIn('w1'), outIn(null), outIn(null)], rules)).toBeNull();
  });

  it('passes over a cancelled week, and goes no further than the first open one', () => {
    const runs = [outIn('w3'), outIn(null)];
    expect(survivorSeasonEnd([slot('w1'), slot('w2', 'SKIPPED'), slot('w3'), slot('w4', 'OPEN')], runs, rules)).toBe('w3');
    expect(survivorSeasonEnd([slot('w1'), slot('w2', 'OPEN'), slot('w3'), slot('w4', 'OPEN')], runs, rules)).toBeNull();
  });

  it('answers no week while a pick in it is undecided, and never one before the last week already settled', () => {
    const slots = [slot('w1'), slot('w2'), slot('w3', 'OPEN')];
    const undecided = { eliminatedInSlotId: null, weeks: [{ contestSeasonSlotId: 'w1', outcome: SurvivorWeekOutcome.PENDING, cause: null, pickResult: null, livesLost: 0 }] };
    expect(survivorSeasonEnd(slots, [outIn('w1'), undecided], rules)).toBeNull();
    expect(survivorSeasonEnd(slots, [outIn('w1'), outIn(null)], { ...rules, settledThroughSlotId: 'w2' })).toBe('w2');
  });

  it('answers null for a season on its last week, and where only cancelled weeks are left', () => {
    expect(survivorSeasonEnd([slot('w1'), slot('w2')], [outIn('w2'), outIn(null)], rules)).toBeNull();
    expect(survivorSeasonEnd([slot('w1'), slot('w2', 'SKIPPED')], [outIn('w1'), outIn(null)], rules)).toBeNull();
  });
});

describe('A survivor contest with two lives', () => {
  // With two lives: Bob loses week 2 (the Jets) and stays in; Dan leaves week 2 in draft and
  // stays in; Cara loses week 1, then misses week 2, and is out in week 2.
  const twoLives = { lives: 2 };

  it('ranks entries still in by lives left before weeks survived, so an entry yet to lose ranks above one that lost a life', async () => {
    const context = setup(twoLives);
    context.playWeek1();
    context.play(context.gamesByNumber.g3, MatchSide.HOME);
    // Week 2 is under way: Alice's Chiefs have not played, so she, Bob and Dan have each survived one week.
    context.setNow(later(WEEK_2, 2));
    const board = await context.standings();

    expect(board.entries.map((entry) => [entry.entryName, entry.displayPosition, entry.alive, entry.eliminatedInSlotId, entry.weeksSurvived, entry.livesLeft])).toEqual([
      ['Alice', '1', true, null, 1, 2],
      ['Bob', 'T2', true, null, 1, 1],
      ['Dan', 'T2', true, null, 1, 1],
      ['Cara', '4', false, context.slotOf(context.week2.id), 0, 0],
    ]);
    // Week 1's lost life keeps Cara counted in after it; week 2 keeps everyone but Cara.
    expect(board.weeks.map((week) => [week.name, week.aliveCount])).toEqual([['Week 1', 4], ['Week 2', 3], ['Week 3', 0]]);
  });

  it('answers the contest\'s own rules with its board: its lives, and the team reuse written in when the contest named none', async () => {
    expect((await setup(twoLives).leaderboard()).rules).toEqual({ contestType: ContestType.SURVIVOR, lives: 2, reuseTeamsOnceAllUsed: true });
    expect((await setup({ reuseTeamsOnceAllUsed: false }).leaderboard()).rules).toEqual({ contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: false });
  });

  it('marks a lost life\'s week as a life lost, distinct from the week that puts the entry out', async () => {
    const context = setup(twoLives);
    context.playWeek1();
    context.playWeek2();
    context.setNow(later(WEEK_2, 26));
    const board = await context.standings();
    const weeksOf = (name: string) => expectDefined(board.entries.find((entry) => entry.entryName === name)).weeks.map((week) => week.outcome);

    expect(weeksOf('Bob')).toEqual([SurvivorWeekOutcome.SURVIVED, SurvivorWeekOutcome.LIFE_LOST, null]);
    expect(weeksOf('Cara')).toEqual([SurvivorWeekOutcome.LIFE_LOST, SurvivorWeekOutcome.ELIMINATED, null]);
  });

  it('counts a life lost in a week still open once, though a later week settled first with that life already counted', async () => {
    const context = setup(twoLives);
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));
    // Dan left week 2 in draft, which is still being played when week 3, which he survives, settles.
    const { g3, g6 } = context.gamesByNumber;
    context.play(g3, MatchSide.HOME);
    context.games.predictions.set('entry-dan:game-6', {
      id: 'prediction-dan-6', contestEntryId: 'entry-dan', sportEventRoundMatchId: g6.id, sportEventParticipantId: context.sideOf(g6, 'Chiefs'),
      fedSeasonSeatId: null, confidence: null, pickedAt: T0, void: null, settled: null, createdAt: T0, updatedAt: T0,
    });
    const dan = expectDefined(context.world.entries.get('entry-dan'));
    context.world.entries.set(dan.id, { ...dan, slots: dan.slots.map((slot) => (slot.contestSeasonSlotId === context.slotOf(context.week3.id) ? { ...slot, status: ContestEntryStatus.SUBMITTED } : slot)) });
    context.setNow(later(WEEK_3, 48));
    context.playWeek3();
    await settle(context, context.week3.id, later(WEEK_3, 48));

    const board = await context.standings();

    expect(expectDefined(board.entries.find((entry) => entry.entryName === 'Dan'))).toMatchObject({ alive: true, livesLeft: 1, weeksSurvived: 2 });
  });

  it('ranks a one-life contest exactly as before: every entry has one life, lost when it goes out', async () => {
    const context = setup();
    context.playWeek1();
    context.playWeek2();
    context.setNow(later(WEEK_2, 26));
    const board = await context.standings();

    expect(board.entries.map((entry) => [entry.entryName, entry.displayPosition, entry.livesLeft])).toEqual([
      ['Alice', '1', 1],
      ['Bob', 'T2', 0],
      ['Dan', 'T2', 0],
      ['Cara', '4', 0],
    ]);
  });

  it('marks each pick on the pick screen with its week\'s outcome: survived, a life lost, out, or pending', async () => {
    const markOn = async (context: ReturnType<typeof setup>, name: string, week: { id: string }) => {
      const view = await context.predictions.getGamePicks({ contestId: context.contest.id, entryId: `entry-${name.toLowerCase()}`, contestSeasonSlotId: context.slotOf(week.id), actorUserId: context.userOf(name) });
      return view.games.flatMap((game) => (game.pick === null ? [] : [game.survivorOutcome]));
    };
    const twoLivesContest = setup(twoLives);
    twoLivesContest.playWeek1();
    twoLivesContest.play(twoLivesContest.gamesByNumber.g3, MatchSide.HOME);
    twoLivesContest.setNow(later(WEEK_2, 2));
    // Week 2 is under way, but Alice's Chiefs play a day later: her pick can still change, so it has no outcome yet.
    expect(await markOn(twoLivesContest, 'Alice', twoLivesContest.week2)).toEqual([null]);
    twoLivesContest.setNow(later(WEEK_2, 25));
    expect(await markOn(twoLivesContest, 'Alice', twoLivesContest.week2)).toEqual([SurvivorWeekOutcome.PENDING]);
    expect(await markOn(twoLivesContest, 'Alice', twoLivesContest.week1)).toEqual([SurvivorWeekOutcome.SURVIVED]);
    // Cara lost week 1 with a life to spare: a life lost, not out.
    expect(await markOn(twoLivesContest, 'Cara', twoLivesContest.week1)).toEqual([SurvivorWeekOutcome.LIFE_LOST]);

    const oneLife = setup();
    oneLife.playWeek1();
    oneLife.playWeek2();
    oneLife.setNow(later(WEEK_2, 26));
    // With one life, Bob's week 2 loss puts him out.
    expect(await markOn(oneLife, 'Bob', oneLife.week2)).toEqual([SurvivorWeekOutcome.ELIMINATED]);
  });

  it('tells the pick screen the week each used team was picked in, the lost week\'s team included', async () => {
    const context = setup(twoLives);
    context.playWeek1();
    context.playWeek2();
    context.setEventStatus(context.week1.id, SportEventStatus.COMPLETED);
    context.setEventStatus(context.week2.id, SportEventStatus.COMPLETED);
    context.setNow(later(WEEK_3, -2));
    const view = await context.predictions.getGamePicks({ contestId: context.contest.id, entryId: 'entry-bob', contestSeasonSlotId: context.slotOf(context.week3.id), actorUserId: context.userOf('Bob') });

    expect(new Map(teamsUsed(view))).toEqual(new Map([
      [context.team.Chiefs, context.slotOf(context.week1.id)],
      [context.team.Jets, context.slotOf(context.week2.id)],
    ]));
  });

  it('lets an entry that lost a life keep picking, never the team it lost with', async () => {
    const context = setup(twoLives);
    context.playWeek1();
    context.playWeek2();
    context.setEventStatus(context.week1.id, SportEventStatus.COMPLETED);
    context.setEventStatus(context.week2.id, SportEventStatus.COMPLETED);
    context.setNow(later(WEEK_3, -2));
    const { g5, g6 } = context.gamesByNumber;
    const input = { contestId: context.contest.id, entryId: 'entry-bob', contestSeasonSlotId: context.slotOf(context.week3.id), actorUserId: context.userOf('Bob') };
    const pickOf = (game: SportEventRoundMatchResults, name: TeamName) => ({ sportEventRoundMatchId: game.id, sportEventParticipantId: context.sideOf(game, name), fedSeasonSeatId: null, confidence: null });

    const view = await context.predictions.getGamePicks(input);
    expect(view.survivor?.eliminatedInSlotId).toBeNull();
    await expectRefused(context.predictions.saveGamePicks({ ...input, picks: [pickOf(g6, 'Jets')] }), 'PREDICTION_TEAM_ALREADY_USED');
    await context.predictions.saveGamePicks({ ...input, picks: [pickOf(g5, 'Bills')] });
    await context.predictions.submitGamePicks(input);
    expect(context.storedPicks('entry-bob')).toContain(g5.id);
  });

  it('settles a lost life\'s week as decided with no week survived, and ranks the season by lives, then weeks survived', async () => {
    const context = setup(twoLives);
    context.playWeek1();
    await settle(context, context.week1.id, later(WEEK_1, 48));
    context.playWeek2();
    await settle(context, context.week2.id, later(WEEK_2, 48));
    const frozen = await context.world.slotStandingRepo().findByContest(context.contest.id);
    const week2 = frozen
      .filter((standing) => standing.contestSeasonSlotId === firstCoveredSlotOfEvent(context.contest, context.week2.id))
      .map((standing) => [standing.contestEntryId, standing.totalScore, standing.displayPosition])
      .sort((left, right) => String(left[0]).localeCompare(String(right[0])));
    // Cara, out in week 2, and Bob and Dan, who lost a life in it, each settle week 2 at 0.
    expect(week2).toEqual([['entry-alice', 1, '1'], ['entry-bob', 0, 'T2'], ['entry-cara', 0, 'T2'], ['entry-dan', 0, 'T2']]);

    // Nobody picks week 3: Alice loses her first life and stays in; Bob and Dan go out in it.
    context.playWeek3();
    const summary = await settle(context, context.week3.id, later(WEEK_3, 48));
    expect(summary).toMatchObject({ completed: true });
    const totals = (await context.world.standingRepo().findByContest(context.contest.id))
      .map((standing) => [standing.contestEntryId, standing.totalScore, standing.displayPosition])
      .sort((left, right) => String(left[0]).localeCompare(String(right[0])));
    expect(totals).toEqual([['entry-alice', 2, '1'], ['entry-bob', 1, 'T2'], ['entry-cara', 0, '4'], ['entry-dan', 1, 'T2']]);
  });
});

describe('entrySlotRefusals — the weeks a team may still change its survivor pick for (#4110)', () => {
  const refusals = async (context: Context, name: string, now: Date, { own = true, undated = [] }: { own?: boolean; undated?: string[] } = {}) => {
    const read = expectDefined(await context.world.contestRepo().findWithDrawById(context.contest.id));
    const contest = { ...read, coveredSlots: read.coveredSlots.map((slot) => (undated.includes(slot.sportEventId ?? '') ? { ...slot, startsAt: null, locksAt: null } : slot)) };
    const events = await context.world.sportEventRepo().findContestEvents(contest.sportEventIds);
    const slots = await entrySlotRefusals(context.deps, contest, events, expectDefined(context.world.entries.get(`entry-${name}`)), own, now);
    return [context.week1, context.week2, context.week3].map((week) => slots.get(context.slotOf(week.id)));
  };
  const editable = async (context: Context, name: string, now: Date, own = true) => (
    (await refusals(context, name, now, { own })).flatMap((refusal, index) => (refusal === null ? [index + 1] : [])));

  it('is every week before the first lock, for the team alone', async () => {
    const context = setup();

    expect(await editable(context, 'alice', later(WEEK_1, -2))).toEqual([1, 2, 3]);
    expect(await editable(context, 'alice', later(WEEK_1, -2), false)).toEqual([]);
  });

  it('drops a week under way once its pick\'s game locks, and keeps it for a team whose game is still to come', async () => {
    const context = setup();

    expect(await editable(context, 'alice', later(WEEK_1, 1))).toEqual([2, 3]);
    expect(await editable(context, 'bob', later(WEEK_1, 1))).toEqual([1, 2, 3]);
    expect(await editable(context, 'bob', later(WEEK_1, 25))).toEqual([2, 3]);
  });

  it('is none once the team\'s loss puts it out, before that week is settled, and the later weeks for a team that won', async () => {
    const context = setup();
    context.playWeek1();

    expect(await editable(context, 'cara', later(WEEK_1, 30))).toEqual([]);
    expect(await editable(context, 'alice', later(WEEK_1, 30))).toEqual([2, 3]);
  });

  it('keeps the later weeks for a team that lost with a life left', async () => {
    const context = setup({ lives: 2 });
    context.playWeek1();

    expect(await editable(context, 'cara', later(WEEK_1, 30))).toEqual([2, 3]);
  });

  it('is none once the season\'s last game has locked', async () => {
    const context = setup();

    expect(await editable(context, 'alice', later(WEEK_3, 25))).toEqual([]);
  });

  it('says a pick whose game has locked is locked, and a later week open', async () => {
    const context = setup();

    expect(await refusals(context, 'alice', later(WEEK_1, 1))).toEqual([SlotPicksRefusal.PICK_LOCKED, null, null]);
  });

  it('says a team that went out is out in every later week, one with no time yet and one that has locked among them, and that the week it lost has locked', async () => {
    const context = setup();
    context.playWeek1();

    const { LOCKED, ENTRY_OUT } = SlotPicksRefusal;
    expect(await refusals(context, 'cara', later(WEEK_1, 30), { undated: [context.week3.id] })).toEqual([LOCKED, ENTRY_OUT, ENTRY_OUT]);
    expect(await refusals(context, 'cara', later(WEEK_3, 25))).toEqual([LOCKED, ENTRY_OUT, ENTRY_OUT]);
  });

  it('refuses to answer for a survivor contest with no survivor rules', async () => {
    const context = setup();
    jest.spyOn(context.deps.configurations, 'findRulesByContest').mockResolvedValue(null);

    await expect(refusals(context, 'alice', later(WEEK_1, 1))).rejects.toThrow('has no survivor rules');
  });
});
