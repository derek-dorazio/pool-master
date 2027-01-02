/**
 * The boards and pick sheets of settled contests on the real settle path (#4052, #4064): each answers
 * from what its settle saved, so its reads name no score and a result corrected afterwards moves nothing on it until the
 * slot's Re-settle saves the facts again (`domain-model-concepts.md` *settle*). The roster boards'
 * cases are in `roster-pick-results.integration.ts`, beside the picks they settle.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import {
  ContestEntryStatus, ContestStatus, ContestType, LeaderboardKind, PickEmMode, SeasonSlotStatus, SportEventStatus, SurvivorWeekOutcome, matchPlaceOf, storedContestRules, type ContestRules,
} from '@poolmaster/shared/domain';
import { GamePicksResponseSchema } from '@poolmaster/shared/dto';
import { createContestService, createContestSettlementService } from '../../../packages/core-api/src/modules/contests/wiring';
import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { passSlotKickoffs } from '../../support/clock-passes';
import { contestOnEvents, contestTemplateId } from '../../support/contest-rows';
import { testSystemConfig } from '../../support/system-config';
import { testDomainEvents } from '../../support/domain-events';
import { expectDefined } from '../../support/expect-defined';
import { expectEntryStanding } from '../../support/registered-schema';
import { rowSideId, rowSideTeam } from '../../support/match-rows';
import { AWAY_SIDE, HOME_SIDE } from '../../support/match-sides';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';
import { raiseSlotResultsRevision, setSlotStatusByHand } from '../../support/slot-status-by-hand';
import {
  asJobUnit, authHeaders, cleanupTestData, createTestUser, drainBackgroundJobs, getApp, getAppPrisma, getPrisma, integrationAdapters, integrationSettlementWiring, integrationTiers, setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { DAY, seedFootballWeek, seedLeagueWithTeams } from '../list-route-seeds';
import { readsBeyondEntry } from '../one-entry-reads';
import { integrationPlanEntitlements } from '../plan-entitlements';
import { correctResult, playGames, seedSeasonOfTwoWeeks } from '../season-of-two-weeks';
import { recordStatements, statementCounts, statementsNamingScores, type RecordedStatement } from '../statement-log';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

type GameRow = Awaited<ReturnType<typeof seedFootballWeek>>['games'][number];

/**
 * The contests service of a task that keeps no board yet, so its first read is worked out from the
 * database, and that sends no late board, so each later read is the board its inputs give now.
 */
const freshService = (adapters = integrationAdapters()) =>
  createContestService(adapters, getApp().log, { planEntitlements: integrationPlanEntitlements(), tiers: integrationTiers(), cache: testSystemConfig({ SYSTEM_CONFIG_CACHE_BOARD_STALE_MS: '0' }).tuning.cache });

/** An OPEN contest of the rules' type on the event, with one submitted entry per list of picks: a side of each game. */
async function contestWithPicks(sportEventId: string, rules: ContestRules, entryPicks: readonly (readonly [GameRow, number])[][]) {
  const prisma = getPrisma();
  const { league, squads, commissioner } = await seedLeagueWithTeams(entryPicks.length);
  const created = await prisma.contest.create({
    data: { leagueId: league.id, ...(await contestOnEvents(prisma, [sportEventId])), name: `Settled board ${randomUUID().slice(0, 8)}`, status: ContestStatus.OPEN, contestType: rules.contestType },
  });
  const templateId = await contestTemplateId(prisma, created.id);
  await prisma.contestConfiguration.create({
    data: { contestId: created.id, templateId, scoringConfigurationId: await templateScoringConfigurationId(prisma, templateId), rulesConfigurationId: await newRulesConfigurationId(prisma, rules) },
  });
  const contest = expectDefined(await integrationAdapters(getAppPrisma()).contests.findWithDrawById(created.id));
  const entries: { id: string; ownerId: string }[] = [];
  for (const [index, picks] of entryPicks.entries()) {
    const squad = expectDefined(squads[index]);
    const entry = await prisma.contestEntry.create({
      data: {
        contestId: contest.id, squadId: squad.id, entryNumber: 1, name: `Entry ${String(index + 1)}`,
        slots: { create: contest.coveredSlots.map((slot) => ({ contestSeasonSlotId: slot.contestSeasonSlotId, status: ContestEntryStatus.SUBMITTED, submittedAt: new Date(), tiebreakerValue: 37 })) },
      },
    });
    entries.push({ id: entry.id, ownerId: squad.createdBy });
    await prisma.contestEntryRoundMatchPrediction.createMany({
      data: picks.map(([game, side]) => ({ contestEntryId: entry.id, sportEventRoundMatchId: game.id, sportEventRoundMatchSideId: rowSideId(game, side), sportEventParticipantId: rowSideTeam(game, side), pickedAt: new Date() })),
    });
  }
  const admin = (await createTestUser({ isRootAdmin: true })).user.id;
  const settlement = calledVia(createContestSettlementService(integrationAdapters(), undefined, { domainEvents: testDomainEvents(), ...integrationSettlementWiring() }), viaJobHandler);
  /** The named slots completed, and the contest settled as its slots stand. */
  const settle = async (seasonSlotIds: readonly string[]) => {
    await setSlotStatusByHand(prisma, [...seasonSlotIds], SeasonSlotStatus.COMPLETED, admin);
    await asJobUnit(() => settlement.settleContest(contest.id, { settleAt: new Date() }));
  };
  /** The named settled slot settled again as its games stand now: the Re-settle. */
  const resettle = async (seasonSlotId: string) => {
    await raiseSlotResultsRevision(prisma, [seasonSlotId]);
    await asJobUnit(() => settlement.settleContest(contest.id, { settleAt: new Date() }));
  };
  /** An entry's own pick sheet for one of the contest's slots, first to last, as its team is sent it: what the picks came to. */
  const pickSheet = async (entryNumber: number, slotNumber: number) => {
    const entry = expectDefined(entries[entryNumber - 1]);
    const { contestSeasonSlotId } = expectDefined(contest.coveredSlots[slotNumber - 1]);
    const response = await getApp().inject({
      method: 'GET', url: `/api/v1/selections/${contest.id}/entries/${entry.id}/slots/${contestSeasonSlotId}/game-picks`, headers: authHeaders(entry.ownerId, `test-${entry.ownerId}@integration.test`),
    });
    expect(response.statusCode).toBe(200);
    const { points, maxPossiblePoints, games } = GamePicksResponseSchema.parse(response.json());
    return { points, maxPossiblePoints, picks: games.map(({ pick }) => (pick === null ? null : [pick.outcome, pick.points, pick.survivorOutcome])) };
  };
  /** An entry's row opened on the contest's leaderboard, on one of its slots, first to last, by the league's commissioner, who holds no team. */
  const openedRow = async (entryNumber: number, slotNumber: number) => {
    const { contestSeasonSlotId } = expectDefined(contest.coveredSlots[slotNumber - 1]);
    const response = await getApp().inject({
      method: 'GET', url: `/api/v1/contests/${contest.id}/leaderboard/entries/${expectDefined(entries[entryNumber - 1]).id}?contestSeasonSlotId=${contestSeasonSlotId}`, headers: commissioner.headers,
    });
    expect(response.statusCode).toBe(200);
    return expectEntryStanding(response.json());
  };
  /** Expects the statements to read this entry's rows and no other's. */
  const expectOneEntryRead = async (statements: readonly RecordedStatement[], entryNumber: number) => {
    const { reads, beyond } = await readsBeyondEntry(statements, expectDefined(entries[entryNumber - 1]).id);
    expect(reads).toBeGreaterThan(0);
    expect(beyond).toEqual([]);
  };
  return { contest, viewerId: commissioner.user.id, settle, resettle, pickSheet, openedRow, expectOneEntryRead };
}

/** A two-round bracket whose semifinals' home teams reach the final: the first's on side 2, the second's on side 1. */
async function seedBracketOfTwoRounds() {
  const prisma = getPrisma();
  const { event, games, final: loadedFinal } = await seedFootballWeek({ games: 2, rounds: 2, final: true, startDate: new Date(Date.now() + 30 * DAY), status: SportEventStatus.SCHEDULED });
  const loaded = expectDefined(loadedFinal);
  const finalists = [rowSideTeam(expectDefined(games[1]), HOME_SIDE), rowSideTeam(expectDefined(games[0]), HOME_SIDE)];
  for (const [index, sportEventParticipantId] of finalists.entries()) {
    await prisma.sportEventRoundMatchSide.updateMany({ where: { sportEventRoundMatchId: loaded.id, sideNumber: index + 1 }, data: { sportEventParticipantId } });
  }
  const final = { ...loaded, sides: loaded.sides.map((side) => ({ ...side, sportEventParticipantId: expectDefined(finalists[side.sideNumber - 1]) })) };
  const slots = await prisma.sportEventSlot.findMany({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
  return { event, games, final, seasonSlotIds: slots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId) };
}

/** The game's result corrected by a root admin, the away team now winning 24-20, with no Re-settle run. */
async function awayWonAfterAll(sportEventId: string, game: GameRow) {
  const stored = expectDefined((await integrationAdapters(getAppPrisma()).sportEventRoundMatches.findResultsBySportEvent(sportEventId)).find((match) => match.id === game.id));
  await correctResult(sportEventId, matchPlaceOf(stored), { winnerSideNumber: AWAY_SIDE, sides: [{ sideNumber: AWAY_SIDE, score: 24 }, { sideNumber: HOME_SIDE, score: 20 }] });
}

/** The weeks less their event's own status: a hand-made correction moves it on, and it is nothing settlement saved. */
const withoutStatus = <Week extends { status: string }>(weeks: readonly Week[]) => weeks.map(({ status: _status, ...week }) => week);

/** An opened row less when it was answered (#4105), which is the read's own time and nothing settlement saved. */
const withoutAnsweredAt = <Row extends { answeredAt: string }>({ answeredAt: _answeredAt, ...row }: Row) => row;

/** Reads what settlement decided of the board, corrects `game` against what was settled, and reads it again on a task that kept nothing: the same answer, neither read naming a score. */
async function expectCorrectionMovesNothing<Board>(read: () => Promise<Board>, sportEventId: string, game: GameRow): Promise<Board> {
  const settled = await recordStatements(read);
  await awayWonAfterAll(sportEventId, game);
  const corrected = await recordStatements(read);
  expect(corrected.result).toEqual(settled.result);
  expect(statementsNamingScores([...settled.statements, ...corrected.statements])).toEqual([]);
  return settled.result;
}

describe('a settled board answers from what its settle saved (#4052)', () => {
  it('shows a settled pick\'em season\'s points, places and picks with no score read, and the same after a game is corrected with no Re-settle', async () => {
    const { event, week1, week2 } = await seedSeasonOfTwoWeeks();
    const games = [...week1.games, ...week2.games];
    const { contest, viewerId, settle } = await contestWithPicks(event.id, { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null }, [
      games.map((game) => [game, HOME_SIDE] as const),
      games.map((game, index) => [game, index === games.length - 1 ? AWAY_SIDE : HOME_SIDE] as const),
    ]);
    const seasonSlotIds = contest.coveredSlots.map((slot) => slot.seasonSlotId);
    for (const slotId of seasonSlotIds) await passSlotKickoffs(getPrisma(), event.id, slotId);
    await playGames(event.id, games.map((game) => game.id));
    await settle(seasonSlotIds);

    const board = await expectCorrectionMovesNothing(async () => {
      const { entries, weeks } = (await freshService().getPickEmLeaderboard(contest.id, viewerId)).board;
      return { entries, weeks: withoutStatus(weeks) };
    }, event.id, expectDefined(week2.games.at(-1)));

    // A final board's rows say who is on the podium (#4386), by the saved places.
    expect(board.entries.map((entry) => entry.podiumPlace)).toEqual(['FIRST', 'SECOND']);
    expect(board.weeks.map((week) => week.started)).toEqual([true, true]);
    const right = (correctPickCount: number) => ({ kind: LeaderboardKind.PICK_EM, correctPickCount, winningInPlayPickCount: null });
    expect(board.entries.map((entry) => [entry.name, entry.position, entry.totalText, entry.standing])).toEqual([
      ['Entry 1', 1, '4', right(4)],
      ['Entry 2', 2, '3', right(3)],
    ]);
  });

  it('totals a pick\'em season\'s settled week from its saved standings in one grouped statement, reading no row of that week, while the next week is open (#4098)', async () => {
    const { event, week1, week2 } = await seedSeasonOfTwoWeeks();
    const games = [...week1.games, ...week2.games];
    const { contest, viewerId, settle } = await contestWithPicks(event.id, { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null }, [
      games.map((game) => [game, HOME_SIDE] as const),
      games.map((game, index) => [game, index === 0 ? AWAY_SIDE : HOME_SIDE] as const),
    ]);
    const week1Slot = expectDefined(contest.coveredSlots[0]);
    await passSlotKickoffs(getPrisma(), event.id, week1Slot.seasonSlotId);
    await playGames(event.id, week1.games.map((game) => game.id));
    await settle([week1Slot.seasonSlotId]);

    const { result, statements } = await recordStatements(async () => (await freshService().getPickEmLeaderboard(contest.id, viewerId)).board);

    const onSlotStandings = statements.filter((statement) => statementCounts([statement]).some(([target]) => target === 'SELECT contest_entry_slot_standings')).map(({ sql }) => sql);
    expect(onSlotStandings).toEqual([expect.stringMatching(/SUM\(/)]);
    // Only the grouped total names the settled week by its slot: no statement asks for its standings rows, its picks or its games.
    expect(statements.filter(({ params }) => params.includes(week1Slot.contestSeasonSlotId) || params.includes(week1Slot.seasonSlotId)).map(({ sql }) => sql)).toEqual(onSlotStandings);
    const right = (correctPickCount: number) => expect.objectContaining({ kind: LeaderboardKind.PICK_EM, correctPickCount });
    expect(result.entries.map((entry) => [entry.name, entry.position, entry.totalText, entry.standing])).toEqual([
      ['Entry 1', 1, '2', right(2)],
      ['Entry 2', 2, '1', right(1)],
    ]);
  });

  it('shows a settled survivor week as it was saved with no score read, and the same after its game is corrected with no Re-settle', async () => {
    const { event, week1, week2 } = await seedSeasonOfTwoWeeks();
    const [first, second] = [expectDefined(week1.games[0]), expectDefined(week2.games[0])];
    const { contest, viewerId, settle } = await contestWithPicks(event.id, storedContestRules({ contestType: ContestType.SURVIVOR }), [
      [[first, HOME_SIDE], [second, HOME_SIDE]],
      [[first, AWAY_SIDE], [second, HOME_SIDE]],
    ]);
    const week1SlotId = expectDefined(contest.coveredSlots[0]).seasonSlotId;
    await passSlotKickoffs(getPrisma(), event.id, week1SlotId);
    await playGames(event.id, week1.games.map((game) => game.id));
    await settle([week1SlotId]);

    const read = async () => {
      const { entries, weeks } = (await freshService().getSurvivorLeaderboard(contest.id, viewerId)).board;
      return { entries, weeks: withoutStatus(weeks) };
    };
    const settled = await read();
    await awayWonAfterAll(event.id, first);

    // Week 2 is still open, so its own results are read, and none of week 1's.
    const { result: corrected, statements } = await recordStatements(read);
    expect(corrected).toEqual(settled);
    const week1SlotNamed = statementsNamingScores(statements).filter((statement) => statement.params.includes(week1SlotId));
    expect(week1SlotNamed).toEqual([]);
    expect(corrected.entries.map((entry) => [entry.name, entry.totalText, entry.standing])).toEqual([
      ['Entry 1', '1', expect.objectContaining({ alive: true, eliminatedInSlotId: null })],
      ['Entry 2', '0', expect.objectContaining({ alive: false, eliminatedInSlotId: expectDefined(contest.coveredSlots[0]).contestSeasonSlotId })],
    ]);
  });

  it('shows a COMPLETED survivor board\'s weeks survived and week out as its settle saved them, read in one statement, and refuses one with a season not saved (#4194)', async () => {
    const prisma = getPrisma();
    const { event, week1, week2 } = await seedSeasonOfTwoWeeks();
    const [first, second] = [expectDefined(week1.games[0]), expectDefined(week2.games[0])];
    const { contest, viewerId, settle } = await contestWithPicks(event.id, storedContestRules({ contestType: ContestType.SURVIVOR }), [
      [[first, HOME_SIDE], [second, HOME_SIDE]],
      [[first, AWAY_SIDE], [second, HOME_SIDE]],
    ]);
    const seasonSlotIds = contest.coveredSlots.map((slot) => slot.seasonSlotId);
    for (const slotId of seasonSlotIds) await passSlotKickoffs(prisma, event.id, slotId);
    await playGames(event.id, [...week1.games, ...week2.games].map((game) => game.id));
    await settle(seasonSlotIds);
    expect((await prisma.contest.findUniqueOrThrow({ where: { id: contest.id } })).status).toBe(ContestStatus.COMPLETED);
    // A saved season that the saved week rows would not give: what the board answers is the saved one.
    const [week1Slot] = contest.coveredSlots;
    const winner = await prisma.contestEntrySurvivorStanding.findFirstOrThrow({ where: { contestId: contest.id, standing: { contestEntry: { name: 'Entry 1' } } } });
    await prisma.contestEntrySurvivorStanding.update({
      where: { contestEntryStandingId: winner.contestEntryStandingId },
      data: { weeksSurvived: 1, outContestSeasonSlotId: expectDefined(week1Slot).contestSeasonSlotId },
    });
    const read = () => freshService().getSurvivorLeaderboard(contest.id, viewerId);

    const { result, statements } = await recordStatements(read);

    expect(result.board.entries.map((entry) => entry.podiumPlace)).toEqual(['FIRST', 'SECOND']);
    expect(result.board.entries.map((entry) => [entry.name, entry.totalText, entry.standing])).toEqual([
      ['Entry 1', '1', expect.objectContaining({ alive: false, eliminatedInSlotId: expectDefined(week1Slot).contestSeasonSlotId, livesLeft: null })],
      ['Entry 2', '0', expect.objectContaining({ alive: false, eliminatedInSlotId: expectDefined(week1Slot).contestSeasonSlotId, livesLeft: null })],
    ]);
    expect(statementCounts(statements).filter(([target]) => target === 'SELECT contest_entry_survivor_standings')).toEqual([['SELECT contest_entry_survivor_standings', 1]]);

    await prisma.contestEntrySurvivorStanding.delete({ where: { contestEntryStandingId: winner.contestEntryStandingId } });
    await expect(read()).rejects.toThrow('saved no survivor season');
  });

  it('shows a COMPLETED bracket\'s points, places, champions and final total with no game read, and the same after its final is corrected with no Re-settle', async () => {
    const prisma = getPrisma();
    const { event, games, final: played, seasonSlotIds } = await seedBracketOfTwoRounds();
    const [first, second] = [expectDefined(games[0]), expectDefined(games[1])];
    const { contest, viewerId, settle } = await contestWithPicks(event.id, { contestType: ContestType.BRACKET }, [
      [[first, HOME_SIDE], [second, HOME_SIDE], [played, HOME_SIDE]],
      [[first, HOME_SIDE], [second, HOME_SIDE], [played, AWAY_SIDE]],
    ]);
    for (const slotId of seasonSlotIds) await passSlotKickoffs(prisma, event.id, slotId);
    await playGames(event.id, [first.id, second.id, played.id]);
    await settle(seasonSlotIds);
    expect((await prisma.contest.findUniqueOrThrow({ where: { id: contest.id } })).status).toBe(ContestStatus.COMPLETED);

    // The board also names its event with its status as it stands, which the correction moves.
    const board = await expectCorrectionMovesNothing(async () => {
      const { entries, eventCancelled, finalTotalPoints, standsLevel } = (await freshService().getBracketLeaderboard(contest.id, viewerId)).board;
      return { entries, eventCancelled, finalTotalPoints, standsLevel };
    }, event.id, played);

    expect(board.entries.map((entry) => entry.podiumPlace)).toEqual(['FIRST', 'SECOND']);
    expect(board.entries.map((entry) => [entry.name, entry.position, entry.standing.kind === 'BRACKET' && entry.standing.champion?.outcome])).toEqual([
      ['Entry 1', 1, 'CORRECT'],
      ['Entry 2', 2, 'BUSTED'],
    ]);
  });
});

describe('a board of several weeks keeps what its settled weeks saved apart from the week being played (#4098)', () => {
  /** The statements a read sent that select from `table`. */
  const selectsFrom = (statements: readonly RecordedStatement[], table: string) =>
    statements.filter((statement) => statementCounts([statement]).some(([target]) => target === `SELECT ${table}`)).map(({ sql }) => sql);

  it.each([
    {
      board: 'pick\'em', table: 'contest_entry_slot_standings', rules: storedContestRules({ contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null }),
      read: async (service: ReturnType<typeof freshService>, contestId: string, viewerId: string) => (await service.getPickEmLeaderboard(contestId, viewerId)).board.entries.map((entry) => entry.totalText),
      before: ['1', '1', '0'], after: ['2', '2', '1'],
    },
    {
      board: 'survivor', table: 'contest_entry_slot_survivor_standings', rules: storedContestRules({ contestType: ContestType.SURVIVOR }),
      read: async (service: ReturnType<typeof freshService>, contestId: string, viewerId: string) => (await service.getSurvivorLeaderboard(contestId, viewerId)).board.entries.map((entry) => entry.totalText),
      before: ['1', '1', '0'], after: ['2', '2', '0'],
    },
  ])('reads a $board board\'s settled week once, in one statement of saved rows alone: not again when a game of the open week is scored, and again after the settled week\'s Re-settle', async ({ table, rules, read, before, after }) => {
    const { event, week1, week2 } = await seedSeasonOfTwoWeeks();
    const [first, second] = [expectDefined(week1.games[0]), expectDefined(week2.games[0])];
    const { contest, viewerId, settle, resettle } = await contestWithPicks(event.id, rules, [
      [[first, HOME_SIDE], [second, HOME_SIDE]],
      // A second entry left after week 1, so a survivor plays on (#4625).
      [[first, HOME_SIDE], [second, HOME_SIDE]],
      [[first, AWAY_SIDE], [second, HOME_SIDE]],
    ]);
    const [week1Slot, week2Slot] = contest.coveredSlots.map((slot) => slot.seasonSlotId);
    await passSlotKickoffs(getPrisma(), event.id, expectDefined(week1Slot));
    // The go-live its first lock queued runs, so the contest is being played.
    await drainBackgroundJobs();
    await playGames(event.id, week1.games.map((game) => game.id));
    await settle([expectDefined(week1Slot)]);
    await passSlotKickoffs(getPrisma(), event.id, expectDefined(week2Slot));
    // One task's service, so what it keeps is there for its next read.
    const service = freshService();

    const settled = await recordStatements(() => read(service, contest.id, viewerId));
    // The open week's game is scored as the results writer leaves it: the result, and the event's results version raised.
    await playGames(event.id, [second.id]);
    await asJobUnit(() => integrationAdapters(getAppPrisma()).sportEvents.markResultsChanged([event.id], []));
    const scored = await recordStatements(() => read(service, contest.id, viewerId));
    await resettle(expectDefined(week1Slot));
    const resettled = await recordStatements(() => read(service, contest.id, viewerId));

    const savedRead = selectsFrom(settled.statements, table);
    expect(savedRead).toHaveLength(1);
    expect(savedRead.join()).not.toMatch(/"sport_event_round_match|"contest_entry_round_match_predictions"|"contest_entry_pick_results"/);
    // The open week's score moved the board, and the settled week was not read for it.
    expect([settled.result, scored.result]).toEqual([before, after]);
    expect(selectsFrom(scored.statements, table)).toEqual([]);
    expect(selectsFrom(resettled.statements, table)).toHaveLength(1);
    expect(resettled.result).toEqual(after);
  });
});

describe('a week that settles while a board is being computed is counted once (#4098)', () => {
  const boards = [
    {
      board: 'pick\'em', afterTwoWeeks: ['2', '2', '1'], rules: storedContestRules({ contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null }),
      read: async (service: ReturnType<typeof freshService>, contestId: string, viewerId: string) => (await service.getPickEmLeaderboard(contestId, viewerId)).board.entries.map((entry) => entry.totalText),
    },
    {
      // The entry that lost week 1 is out, so week 2 adds nothing to it.
      board: 'survivor', afterTwoWeeks: ['2', '2', '0'], rules: storedContestRules({ contestType: ContestType.SURVIVOR }),
      read: async (service: ReturnType<typeof freshService>, contestId: string, viewerId: string) => (await service.getSurvivorLeaderboard(contestId, viewerId)).board.entries.map((entry) => entry.totalText),
    },
  ];

  /** Week 1 played and not yet settled, the contest live, with a service whose next read of the contest runs `whileReading` just before or just after it. */
  async function playedWeekWithRacingService(rules: ContestRules, when: 'before' | 'after') {
    const { event, week1, week2 } = await seedSeasonOfTwoWeeks();
    const [first, second] = [expectDefined(week1.games[0]), expectDefined(week2.games[0])];
    const seeded = await contestWithPicks(event.id, rules, [
      [[first, HOME_SIDE], [second, HOME_SIDE]],
      // A second entry left after week 1, so a survivor plays on (#4625).
      [[first, HOME_SIDE], [second, HOME_SIDE]],
      [[first, AWAY_SIDE], [second, HOME_SIDE]],
    ]);
    const week1Slot = expectDefined(seeded.contest.coveredSlots[0]).seasonSlotId;
    await passSlotKickoffs(getPrisma(), event.id, week1Slot);
    await drainBackgroundJobs();
    await playGames(event.id, week1.games.map((game) => game.id));
    const adapters = integrationAdapters();
    const racing: { whileReading: (() => Promise<void>) | null } = { whileReading: null };
    const findWithDrawById: typeof adapters.contests.findWithDrawById = async (id) => {
      const land = racing.whileReading;
      racing.whileReading = null;
      if (when === 'before') await land?.();
      const contest = await adapters.contests.findWithDrawById(id);
      if (when === 'after') await land?.();
      return contest;
    };
    const contests = new Proxy(adapters.contests, {
      get: (target, property, receiver): unknown => (property === 'findWithDrawById' ? findWithDrawById : Reflect.get(target, property, receiver)),
    });
    return { ...seeded, event, week1Slot, week2, service: freshService({ ...adapters, contests }), racing };
  }

  it.each(boards)('shows a $board board\'s week once when its settle commits after the contest was read and before the saved rows are', async ({ rules, read }) => {
    const { contest, viewerId, settle, week1Slot, service, racing } = await playedWeekWithRacingService(rules, 'after');
    racing.whileReading = () => settle([week1Slot]);

    const racingRead = await read(service, contest.id, viewerId);

    expect(racingRead).toEqual(await read(freshService(), contest.id, viewerId));
    expect(racingRead).toEqual(['1', '1', '0']);
  });

  it.each(boards)('shows a $board board\'s week once when its settle commits after the key was read and before the contest is, with a settled part already kept', async ({ rules, read }) => {
    const { contest, viewerId, settle, event, week1Slot, service, racing } = await playedWeekWithRacingService(rules, 'before');
    const before = await read(service, contest.id, viewerId);
    // A score moves the key's results alone, so the board is computed again under the settled version it was kept under.
    await asJobUnit(() => integrationAdapters(getAppPrisma()).sportEvents.markResultsChanged([event.id], []));
    racing.whileReading = () => settle([week1Slot]);

    const racingRead = await read(service, contest.id, viewerId);

    expect([before, racingRead]).toEqual([['1', '1', '0'], ['1', '1', '0']]);
    expect(racingRead).toEqual(await read(freshService(), contest.id, viewerId));
  });
  it.each(boards)('shows a $board board\'s second week once when its settle commits before the contest is read, with the first week\'s part already kept', async ({ rules, read, afterTwoWeeks }) => {
    const { contest, viewerId, settle, event, week1Slot, week2, service, racing } = await playedWeekWithRacingService(rules, 'before');
    const week2Slot = expectDefined(contest.coveredSlots[1]).seasonSlotId;
    await settle([week1Slot]);
    await passSlotKickoffs(getPrisma(), event.id, week2Slot);
    await drainBackgroundJobs();
    await playGames(event.id, week2.games.map((game) => game.id));
    await asJobUnit(() => integrationAdapters(getAppPrisma()).sportEvents.markResultsChanged([event.id], []));
    // Week 1's part is kept by this read, under the settled version the next read's key still carries.
    const before = await read(service, contest.id, viewerId);
    await asJobUnit(() => integrationAdapters(getAppPrisma()).sportEvents.markResultsChanged([event.id], []));
    racing.whileReading = () => settle([week2Slot]);

    const racingRead = await read(service, contest.id, viewerId);

    expect([before, racingRead]).toEqual([afterTwoWeeks, afterTwoWeeks]);
    expect(racingRead).toEqual(await read(freshService(), contest.id, viewerId));
  });
});

describe('a settled week\'s pick sheet shows what its settle saved (#4064)', () => {
  it('shows a settled pick\'em week\'s picks and points with no score read, and the same after a game is corrected with no Re-settle', async () => {
    const { event, week1, week2 } = await seedSeasonOfTwoWeeks();
    const games = [...week1.games, ...week2.games];
    const { contest, settle, pickSheet } = await contestWithPicks(event.id, { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null }, [
      games.map((game, index) => [game, index === games.length - 1 ? AWAY_SIDE : HOME_SIDE] as const),
    ]);
    const seasonSlotIds = contest.coveredSlots.map((slot) => slot.seasonSlotId);
    for (const slotId of seasonSlotIds) await passSlotKickoffs(getPrisma(), event.id, slotId);
    await playGames(event.id, games.map((game) => game.id));
    await settle(seasonSlotIds);

    expect(await expectCorrectionMovesNothing(() => pickSheet(1, 2), event.id, expectDefined(week2.games.at(-1)))).toEqual({
      points: 1, maxPossiblePoints: 1, picks: [['CORRECT', 1, null], ['BUSTED', 0, null]],
    });
  });

  it('shows a settled survivor week\'s pick as it was saved with no score read, and the same after its game is corrected with no Re-settle', async () => {
    const { event, week1, week2 } = await seedSeasonOfTwoWeeks();
    const [first, second] = [expectDefined(week1.games[0]), expectDefined(week2.games[0])];
    const { contest, settle, pickSheet } = await contestWithPicks(event.id, storedContestRules({ contestType: ContestType.SURVIVOR }), [
      [[first, HOME_SIDE], [second, HOME_SIDE]],
    ]);
    const week1SlotId = expectDefined(contest.coveredSlots[0]).seasonSlotId;
    await passSlotKickoffs(getPrisma(), event.id, week1SlotId);
    await playGames(event.id, week1.games.map((game) => game.id));
    await settle([week1SlotId]);

    expect(await expectCorrectionMovesNothing(() => pickSheet(1, 1), event.id, first)).toEqual({
      points: null, maxPossiblePoints: null, picks: [['CORRECT', null, SurvivorWeekOutcome.SURVIVED], null],
    });
  });

  it('gives a survivor week completed by hand before its picked game was played no points, not zero, with the pick still undecided', async () => {
    const { event, week1 } = await seedSeasonOfTwoWeeks();
    const { contest, settle, pickSheet } = await contestWithPicks(event.id, storedContestRules({ contestType: ContestType.SURVIVOR }), [[[expectDefined(week1.games[0]), HOME_SIDE]]]);
    const week1SlotId = expectDefined(contest.coveredSlots[0]).seasonSlotId;
    await passSlotKickoffs(getPrisma(), event.id, week1SlotId);
    await settle([week1SlotId]);

    const sheet = await pickSheet(1, 1);

    expect([sheet.points, sheet.maxPossiblePoints]).toEqual([null, null]);
    expect(expectDefined(sheet.picks[0]).slice(0, 2)).toEqual(['PENDING', null]);
  });

  it('shows a COMPLETED bracket\'s picks and points with no score read, and the same after its final is corrected with no Re-settle', async () => {
    const { event, games, final, seasonSlotIds } = await seedBracketOfTwoRounds();
    const { settle, pickSheet } = await contestWithPicks(event.id, { contestType: ContestType.BRACKET }, [[...games.map((game) => [game, HOME_SIDE] as const), [final, HOME_SIDE]]]);
    for (const slotId of seasonSlotIds) await passSlotKickoffs(getPrisma(), event.id, slotId);
    await playGames(event.id, [...games, final].map((game) => game.id));
    await settle(seasonSlotIds);

    const sheet = await expectCorrectionMovesNothing(() => pickSheet(1, 1), event.id, final);

    expect(sheet.picks.map((pick) => pick?.[0])).toEqual(['CORRECT', 'CORRECT', 'CORRECT']);
    expect(sheet.points).toBeGreaterThan(0);
    expect(sheet.maxPossiblePoints).toBe(sheet.points);
  });
});

describe('a settled entry\'s opened leaderboard row reads no other entry\'s rows and builds no board (#4096)', () => {
  it('shows a pick\'em season\'s saved place and total with one week\'s saved picks and place, and the same after a game is corrected with no Re-settle', async () => {
    const { event, week1, week2 } = await seedSeasonOfTwoWeeks();
    const games = [...week1.games, ...week2.games];
    const { contest, settle, openedRow, expectOneEntryRead } = await contestWithPicks(event.id, { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null }, [
      games.map((game) => [game, HOME_SIDE] as const),
      games.map((game, index) => [game, index === games.length - 1 ? AWAY_SIDE : HOME_SIDE] as const),
    ]);
    const seasonSlotIds = contest.coveredSlots.map((slot) => slot.seasonSlotId);
    for (const slotId of seasonSlotIds) await passSlotKickoffs(getPrisma(), event.id, slotId);
    await playGames(event.id, games.map((game) => game.id));
    await settle(seasonSlotIds);

    // Which team won is the game's own fact, not one the settle saved: what the entry got for it is.
    const row = await expectCorrectionMovesNothing(async () => {
      const { picks, ...opened } = withoutAnsweredAt(await openedRow(2, 2));
      if (picks.kind !== 'PICK_EM') throw new Error("expected a pick'em week");
      return { ...opened, tiebreakerValue: picks.tiebreakerValue, picks: picks.picks.map((pick) => [pick.game.sportEventRoundMatchId, pick.outcome, pick.points]) };
    }, event.id, expectDefined(week2.games.at(-1)));

    expect([row.position, row.tied, row.displayPosition, row.totalText, row.standing]).toEqual([2, false, '2', '3', { kind: 'PICK_EM', correctPickCount: 3, winningInPlayPickCount: null }]);
    expect(row.slotResult).toEqual({ displayPosition: '2', totalText: '1' });
    expect(row.picks).toEqual(week2.games.map((game, index) => [game.id, index === 0 ? 'CORRECT' : 'BUSTED', index === 0 ? 1 : 0]));
    expect(row.tiebreakerValue).toBe(37);
    await expectOneEntryRead((await recordStatements(() => openedRow(2, 1))).statements, 2);
  });

  it('shows a settled survivor week\'s saved pick and outcome, with the contest\'s place while its next week is open, and the same after its game is corrected with no Re-settle', async () => {
    const { event, week1, week2 } = await seedSeasonOfTwoWeeks();
    const [first, second] = [expectDefined(week1.games[0]), expectDefined(week2.games[0])];
    const { contest, settle, openedRow } = await contestWithPicks(event.id, storedContestRules({ contestType: ContestType.SURVIVOR }), [
      [[first, HOME_SIDE], [second, HOME_SIDE]],
      [[first, AWAY_SIDE], [second, HOME_SIDE]],
      // A second entry left after week 1, so the contest plays on (#4625).
      [[first, HOME_SIDE], [second, HOME_SIDE]],
    ]);
    const week1SlotId = expectDefined(contest.coveredSlots[0]).seasonSlotId;
    await passSlotKickoffs(getPrisma(), event.id, week1SlotId);
    await playGames(event.id, week1.games.map((game) => game.id));
    await settle([week1SlotId]);

    const out = await openedRow(2, 1);
    expect([out.totalText, out.standing, out.slotResult]).toEqual(['0', { kind: 'SURVIVOR', alive: false, eliminatedInSlotId: expectDefined(contest.coveredSlots[0]).contestSeasonSlotId, livesLeft: 0, currentWeekPick: null }, null]);
    if (out.picks.kind !== 'SURVIVOR') throw new Error('expected a survivor week');
    expect([out.picks.outcome, out.picks.pick?.game?.status, out.picks.pick?.game?.teamScore]).toEqual([SurvivorWeekOutcome.ELIMINATED, 'COMPLETED', null]);
    // The next week's pick is another team's until its game has kicked off.
    const next = await openedRow(1, 2);
    expect(next.picks).toMatchObject({ kind: 'SURVIVOR', pick: null });

    await awayWonAfterAll(event.id, first);
    expect((await openedRow(2, 1)).picks).toEqual(out.picks);
  });

  it('shows a COMPLETED bracket\'s saved place, points, champion and picks, and the same after its final is corrected with no Re-settle', async () => {
    const { event, games, final, seasonSlotIds } = await seedBracketOfTwoRounds();
    const [first, second] = [expectDefined(games[0]), expectDefined(games[1])];
    const { settle, openedRow, expectOneEntryRead } = await contestWithPicks(event.id, { contestType: ContestType.BRACKET }, [
      [[first, HOME_SIDE], [second, HOME_SIDE], [final, HOME_SIDE]],
      [[first, HOME_SIDE], [second, HOME_SIDE], [final, AWAY_SIDE]],
    ]);
    for (const slotId of seasonSlotIds) await passSlotKickoffs(getPrisma(), event.id, slotId);
    await playGames(event.id, [first.id, second.id, final.id]);
    await settle(seasonSlotIds);

    // Which side won each game is the game's own result (#4389), as the event's status is: a correction moves it, and never what settlement saved.
    const winners: (string | undefined)[] = [];
    const row = await expectCorrectionMovesNothing(async () => {
      const opened = withoutAnsweredAt(await openedRow(2, 1));
      if (opened.picks.kind !== 'BRACKET') throw new Error('expected a bracket');
      winners.push(opened.picks.games.at(-1)?.sides.find((side) => side.outcome === 'WON')?.team?.sportEventParticipantId);
      return { ...opened, picks: { ...opened.picks, games: opened.picks.games.map((game) => ({ ...game, sides: game.sides.map(({ outcome: _outcome, ...side }) => side) })) } };
    }, event.id, final);

    expect(new Set(winners).size).toBe(2);
    expect(winners).not.toContain(undefined);
    expect([row.displayPosition, row.podiumPlace, row.standing]).toMatchObject(['2', 'SECOND', { kind: 'BRACKET', maxPossiblePoints: Number(row.totalText), champion: { outcome: 'BUSTED' } }]);
    expect(row.picks.games.map((game) => game.pick?.outcome)).toEqual(['CORRECT', 'CORRECT', 'BUSTED']);
    await expectOneEntryRead((await recordStatements(() => openedRow(1, 1))).statements, 1);
  });
});
