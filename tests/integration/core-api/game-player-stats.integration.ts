import { refusedFieldOf } from '@poolmaster/contract/error-details';
import type { ErrorEnvelope } from '@poolmaster/shared/dto';
import { expectDefined } from '../../support/expect-defined';
import { PrismaUnitOfWork } from '../../../packages/core-api/src/adapters/prisma-unit-of-work';
/**
 * A Game's box score (#2026) against real Postgres: the stat rows the box score sync writes through
 * the Prisma repository, the database's own check that a row's side is one of its Game's Match's,
 * and the sync's statement count. Only the provider is stood in for. No mocks of the database.
 */
import { readingThenWriting } from '../../support/fetch-then-write';
import { holdSportEventLock, waitsBehind } from '../contest-lock';
import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import {
  CodedError,
  AdminOverrideCloseReason,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideStatus,
  BackgroundJobType,
  ContestStatus,
  ContestType,
  JobTrigger,
  ParticipantType,
  ProviderCode,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  ProviderSyncFindingStatus,
  ProviderSyncKind,
  ScoringDefinition,
  Sport,
  SportStat,
  SeasonSlotStatus,
  BackgroundJobSubjectKind,
  SyncRowFailureReason,
  SyncWriteDisposition,
  SyncWriteSubject,
} from '@poolmaster/shared/domain';
import type { ProviderPlayerGameStats } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import type { FailedSyncRow } from '../../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';
import { GameBoxScoreSync } from '../../../packages/core-api/src/modules/ingestion/stats/game-box-score-sync';
import { GamePlayerScoreService } from '../../../packages/core-api/src/modules/player-scores/game-player-score-service';
import { createContestRow, fixtureTemplateId } from '../../support/contest-rows';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { newScoringConfigurationId } from '../../support/scoring-configuration';
import { playerPickTemplate } from '../../support/player-pick-template';
import { testDomainEvents } from '../../support/domain-events';
import { expectSameStatementCount } from '../query-scaling';
import { freshEventEdition } from '../../support/event-edition';
import { selectSyncProvider, syncLeagueTo } from '../../support/league-sync';
import { createMatchRow } from '../../support/match-rows';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { seasonTeamIdOf } from '../../support/season-team';
import {
  asWriteRoute,
  asJobUnit,
  viaJobUnit,
  cleanupTestData,
  getAppPrisma,
  getPrisma,
  integrationBackgroundJobs,
  integrationSettlementWiring,
  integrationSyncFindings,
  setupIntegrationTests,
  teardownIntegrationTests,
  createTestUser,
  endJobItemAnswer,
  integrationSlotSettleLifecycle,
  integrationAdapters,
  integrationBoxScoreScoring,
  integrationEventResults,
  getApp,
  integrationOwners,
  integrationIdentityMappings,
} from '../helpers';
import { whileTableRefuses } from '../refused-writes';
import { EventBoxScoreSync } from '../../../packages/core-api/src/modules/ingestion/stats/event-box-score-sync';
import { FetchingJobRunMarks, ProviderSyncRunLedger } from '../../../packages/core-api/src/modules/ingestion/persistence/provider-sync-run-ledger';
import { expectSecondRunWritesNothing, SYNC_RUN_PER_TRY } from '../run-twice';
import { createContestSettlementService } from '../../../packages/core-api/src/modules/contests/wiring';
import { createSlottedEvent, createEventRounds } from '../../support/slotted-events';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { JobItemWait } from '../../../packages/core-api/src/modules/background-jobs/job-with-items';
import { recordStatements } from '../statement-log';
import { eventsReadBy } from '../../support/event-read-id';
import { playerStatOnAnotherMatchSide } from '../../support/unreachable-states';

/** The event the box score reads are asked for, and the id it is read by: the box scores are the subject, not the event. */
const EVENT_ID = '3d0b6a52-7c1e-4f48-9a2b-5e6f7a8b9c0d';
const EVENT_READ_ID = '2026';

/** BALLDONTLIE's `hasPlayerStats` as its migration left it: the box score sync reads the plan with the league. */
let providerHadPlayerStats = false;
import { resultsVersionsSince } from '../results-version';
import { JOB_UNIT_OF_WORK } from '../../support/system-config';
import { syncWriteDispositionDefinitions } from '../../../packages/core-api/src/composition/definitions';
import { allRead } from '../../support/feed-rows';
beforeAll(async () => {
  await setupIntegrationTests();
  const prisma = getPrisma();
  providerHadPlayerStats = (await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { hasPlayerStats: true } })).hasPlayerStats;
  await prisma.provider.update({ where: { code: ProviderCode.BALLDONTLIE }, data: { hasPlayerStats: true } });
});
afterAll(async () => {
  await getPrisma().provider.update({ where: { code: ProviderCode.BALLDONTLIE }, data: { hasPlayerStats: providerHadPlayerStats } });
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const YEAR = 2026;
/** The feed ids of the Chiefs, Bills, Ravens and Steelers, in that order. */
const TEAM_FEED_IDS = ['12', '4', '3', '5'] as const;
const CHIEFS_FEED_ID = TEAM_FEED_IDS[0];
const RAVENS_FEED_ID = TEAM_FEED_IDS[2];

/**
 * A synced football league of the test's own with one week: the Chiefs at the Bills in Game 7001
 * and the Ravens at the Steelers in Game 7002, each Game mapped to its feed id, and `players`
 * Chiefs players rostered in the week's Season, each mapped from feed id 100, 101, …; each team is
 * mapped from its feed id in `TEAM_FEED_IDS`. A second
 * week in one test names other feed ids for its Games, since a feed id names one Game. More feed
 * ids make more Games, the Chiefs at the Bills and the Ravens at the Steelers in turn.
 */
async function footballWeek(players: number, gameIds: readonly string[] = ['7001', '7002']) {
  const prisma = getPrisma();
  const league = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Box Scores ${randomUUID().slice(0, 8)}`, championshipYear: YEAR });
  await syncLeagueTo(prisma, league.id, 'nfl');
  const provider = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true } });
  const edition = await freshEventEdition(prisma, { sport: Sport.FOOTBALL, sportLeagueId: league.id, championshipYear: YEAR });
  const event = await createSlottedEvent(prisma, { ...edition, name: `Week 12 ${randomUUID().slice(0, 8)}`, status: 'SCHEDULED', slots: [{ startsAt: new Date('2026-11-22T18:00:00Z') }] });
  const [round] = await createEventRounds(prisma, event.id, 1);
  const teams = await prisma.sportLeagueParticipant.createManyAndReturn({
    data: ['Chiefs', 'Bills', 'Ravens', 'Steelers'].map((name) => ({ sportLeagueId: league.id, name, participantType: ParticipantType.TEAM })),
  });
  const [chiefs, bills, ravens, steelers] = teams;
  // Each team's feed id, which a box score line names the player's team by (#2340).
  await prisma.sportLeagueParticipantProviderMapping.createMany({
    data: teams.map((team, index) => ({ participantId: team.id, sportLeagueId: league.id, participantType: ParticipantType.TEAM, providerId: provider.id, externalId: TEAM_FEED_IDS[index] })),
  });
  const field = await prisma.sportEventParticipant.createManyAndReturn({ data: teams.map((team) => ({ sportEventId: event.id, participantId: team.id })) });
  const fieldRow = (teamId: string) => field.find((row) => row.participantId === teamId)?.id ?? null;
  const games = [];
  for (const [index, externalId] of gameIds.entries()) {
    const [away, home] = index % 2 === 0 ? [chiefs, bills] : [ravens, steelers];
    const matchNumber = index + 1;
    const match = await createMatchRow(prisma, {
      sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber,
      teams: [fieldRow(away.id), fieldRow(home.id)], isNeutralSite: false, providerMapping: { providerCode: ProviderCode.BALLDONTLIE, externalId },
    });
    games.push(await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: match.id }, select: { id: true, sportEventRoundMatchId: true } }));
  }
  const position = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: league.id, code: 'QB', displayOrder: 1, isFieldEligible: true } });
  const roster = await prisma.sportLeagueParticipant.createManyAndReturn({
    data: Array.from({ length: players }, (_, index) => ({ sportLeagueId: league.id, name: `Chief ${String(index)}`, participantType: ParticipantType.INDIVIDUAL })),
  });
  await prisma.sportLeagueParticipantProviderMapping.createMany({
    data: roster.map((player, index) => ({ participantId: player.id, sportLeagueId: league.id, participantType: ParticipantType.INDIVIDUAL, providerId: provider.id, externalId: String(100 + index) })),
  });
  const chiefsSeasonTeamId = await seasonTeamIdOf(prisma, { sportLeagueId: league.id, sportLeagueSeasonId: edition.sportLeagueSeasonId, participantId: chiefs.id });
  await prisma.sportLeagueSeasonTeamRosterPlayer.createMany({
    data: roster.map((player) => ({ sportLeagueId: league.id, sportLeagueSeasonId: edition.sportLeagueSeasonId, participantId: player.id, seasonTeamId: chiefsSeasonTeamId, sportLeaguePositionId: position.id, lastSeenAt: new Date() })),
  });
  return { league, event, games, chiefs, bills, roster };
}

function boxScoreSync(lines: () => ProviderPlayerGameStats[]) {
  const findings = {
    raise: jest.fn(async (..._input: unknown[]) => undefined),
    raiseOfProvider: jest.fn(async (..._input: unknown[]) => undefined),
    raiseUnmappedParticipants: jest.fn(async (..._input: unknown[]) => undefined),
    resolveOfLeagueOfProvider: jest.fn(async (..._input: unknown[]) => 0),
    resolveMovedSubjectsOfProvider: jest.fn(async (..._input: unknown[]) => 0),
    resolveOfEventValuesOfProvider: jest.fn(async (..._input: unknown[]) => 0),
    raiseOverrideFlags: jest.fn(async (..._input: unknown[]) => undefined),
    resolveOfClosedOverrides: jest.fn(async (..._input: unknown[]) => 0),
  };
  const sync = calledVia(readingThenWriting(new GameBoxScoreSync({
    mappings: integrationAdapters().participantProviderMappings, playerPickContests: integrationAdapters().playerPickContests,
    years: integrationAdapters().championshipYears,
    overrides: integrationAdapters(getAppPrisma()).adminOverrides,
    now: () => new Date(),
    sportLeagues: integrationAdapters(getAppPrisma()).sportLeagueSyncs,
    sportEvents: eventsReadBy(EVENT_READ_ID),
    boxScoreSource: { listBoxScores: async () => allRead(lines()) },
    stats: integrationOwners().events.gamePlayerStats,
    findings,
    ...integrationBoxScoreScoring(getAppPrisma()),
  }), new PrismaUnitOfWork(getAppPrisma(), JOB_UNIT_OF_WORK)), viaJobHandler);
  return { sync, findings };
}

const statRows = (sportLeagueId: string) => getPrisma().sportEventRoundMatchGamePlayerStat.findMany({
  where: { sportLeagueId },
  select: { player: { select: { name: true } }, side: { select: { sideNumber: true } }, stat: true, value: true },
  orderBy: [{ player: { name: 'asc' } }, { stat: 'asc' }],
});

/** The change rows of a box score read whose provider plan has stats. */
function changeRowsOf(result: Awaited<ReturnType<ReturnType<typeof boxScoreSync>['sync']['syncGames']>>) {
  if (!result.planHasStats) throw new Error('expected a read whose plan has stats');
  return result.writeDiagnostics.rows;
}

describe('a Game\'s box score', () => {
  it('writes each player\'s stats on the side of the team their line names, and refuses a first line whose team is not in the Game with a finding naming that team', async () => {
    const { league, games, chiefs } = await footballWeek(2);
    const { sync, findings } = boxScoreSync(() => [
      { providerGameId: '7001', playerExternalId: '100', playerName: 'Chief 0', teamExternalId: CHIEFS_FEED_ID, stats: [{ stat: SportStat.PASSING_YARDS, value: 291 }, { stat: SportStat.PASSING_TOUCHDOWNS, value: 3 }] },
      { providerGameId: '7002', playerExternalId: '101', playerName: 'Chief 1', teamExternalId: CHIEFS_FEED_ID, stats: [{ stat: SportStat.RECEPTIONS, value: 4 }] },
    ]);

    const result = await sync.syncGames(league.id, EVENT_ID, games.map((game) => game.id));

    expect(result).toMatchObject({ planHasStats: true, gamesRead: 2, playersNotInGame: 1 });
    expect(changeRowsOf(result)).toEqual([
      expect.objectContaining({ entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME_PLAYER_STAT, disposition: SyncWriteDisposition.CREATED, externalId: '7001', after: { statRows: 2 } }),
      expect.objectContaining({ entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME_PLAYER_STAT, disposition: SyncWriteDisposition.UNCHANGED, externalId: '7002' }),
    ]);
    expect(await statRows(league.id)).toEqual([
      { player: { name: 'Chief 0' }, side: { sideNumber: 1 }, stat: SportStat.PASSING_TOUCHDOWNS, value: 3 },
      { player: { name: 'Chief 0' }, side: { sideNumber: 1 }, stat: SportStat.PASSING_YARDS, value: 291 },
    ]);
    expect(findings.raiseOfProvider).toHaveBeenCalledWith({ id: expect.any(String), code: ProviderCode.BALLDONTLIE }, [expect.objectContaining({ kind: ProviderSyncFindingKind.BOX_SCORE_PLAYER_NOT_IN_GAME, providerValue: '101', participantId: chiefs.id })]);
  });

  it('rewrites a corrected stat and keeps one row per Game, player and stat, recording the Game as updated and then unchanged when read again', async () => {
    const { league, games } = await footballWeek(1);
    let yards = 291;
    const { sync } = boxScoreSync(() => [{ providerGameId: '7001', playerExternalId: '100', playerName: 'Chief 0', teamExternalId: CHIEFS_FEED_ID, stats: [{ stat: SportStat.PASSING_YARDS, value: yards }] }]);
    await sync.syncGames(league.id, EVENT_ID, games.map((game) => game.id));

    yards = 301;
    const corrected = await sync.syncGames(league.id, EVENT_ID, games.map((game) => game.id));
    const again = await sync.syncGames(league.id, EVENT_ID, games.map((game) => game.id));

    expect(await statRows(league.id)).toEqual([{ player: { name: 'Chief 0' }, side: { sideNumber: 1 }, stat: SportStat.PASSING_YARDS, value: 301 }]);
    expect(changeRowsOf(corrected)).toEqual([expect.objectContaining({ disposition: SyncWriteDisposition.UPDATED, before: { statRows: 1 }, after: { statRows: 1 } })]);
    expect(changeRowsOf(again)).toEqual([expect.objectContaining({ disposition: SyncWriteDisposition.UNCHANGED })]);
  });

  it('reads the Games a box score writes in the order it is asked for, each with its sides in side number order (#3841)', async () => {
    const { league, games } = await footballWeek(1);
    const asked = [...games].reverse().map((game) => game.id);

    const read = await integrationOwners().events.gamePlayerStats.findStatGames({ sportLeagueId: league.id, providerCode: ProviderCode.BALLDONTLIE, sportEventRoundMatchGameIds: asked });

    expect(read.map((game) => game.providerGameId)).toEqual(['7002', '7001']);
    const sides = await getPrisma().sportEventRoundMatchSide.findMany({
      where: { sportEventRoundMatchId: { in: games.map((game) => game.sportEventRoundMatchId) } },
      select: { id: true, sportEventRoundMatchId: true }, orderBy: { sideNumber: 'asc' },
    });
    expect(read.map((game) => game.sides.map((side) => side.sportEventRoundMatchSideId)))
      .toEqual(read.map((game) => sides.filter((side) => side.sportEventRoundMatchId === game.sportEventRoundMatchId).map((side) => side.id)));
  });

  it('PrismaGamePlayerStatRepository.findProviderGameIds reads the league\'s Games\' ids at the provider in the order asked, reading no match side and no field row, and none for another league or another provider', async () => {
    const { league, games } = await footballWeek(1);
    const stats = integrationOwners().events.gamePlayerStats;
    const ask = { sportLeagueId: league.id, providerCode: ProviderCode.BALLDONTLIE, sportEventRoundMatchGameIds: [...games].reverse().map((game) => game.id) };

    const { result, statements } = await recordStatements(() => stats.findProviderGameIds(ask));

    expect(result).toEqual(['7002', '7001']);
    expect(statements.filter(({ sql }) => /"sport_event_round_match_sides"|"sport_event_participants"/.test(sql))).toEqual([]);
    await expect(stats.findProviderGameIds({ ...ask, sportLeagueId: randomUUID() })).resolves.toEqual([]);
    await expect(stats.findProviderGameIds({ ...ask, providerCode: ProviderCode.POOLMASTER })).resolves.toEqual([]);
  });

  it('[leaves-others] PrismaGamePlayerStatRepository.replaceGameStats rewrites its own Games\' stats, leaving another league\'s Games\' stats', async () => {
    const mine = await footballWeek(1);
    const other = await footballWeek(1, ['8001', '8002']);
    const lineOf = (providerGameId: string, value: number) => [{ providerGameId, playerExternalId: '100', playerName: 'Chief 0', teamExternalId: CHIEFS_FEED_ID, stats: [{ stat: SportStat.PASSING_YARDS, value }] }];
    await boxScoreSync(() => lineOf('8001', 200)).sync.syncGames(other.league.id, EVENT_ID, other.games.map((game) => game.id));
    const before = await getPrisma().sportEventRoundMatchGamePlayerStat.findMany({ where: { sportLeagueId: other.league.id }, orderBy: { id: 'asc' } });

    await boxScoreSync(() => lineOf('7001', 291)).sync.syncGames(mine.league.id, EVENT_ID, mine.games.map((game) => game.id));
    await boxScoreSync(() => lineOf('7001', 301)).sync.syncGames(mine.league.id, EVENT_ID, mine.games.map((game) => game.id));

    expect((await statRows(mine.league.id)).map((row) => row.value)).toEqual([301]);
    expect(await getPrisma().sportEventRoundMatchGamePlayerStat.findMany({ where: { sportLeagueId: other.league.id }, orderBy: { id: 'asc' } })).toEqual(before);
  });

  it('[leaves-others] PrismaGamePlayerScoreRepository.replaceGameScores rewrites its own Game\'s scores under the profile named and marks it read (PrismaGamePlayerStatRepository.markFinalBoxScores), leaving the other Game\'s scores and mark', async () => {
    const prisma = getPrisma();
    const { league, games, roster } = await footballWeek(1);
    const [mine, other] = games;
    const profile = await prisma.platformScoringProfile.findFirstOrThrow({ select: { id: true }, orderBy: { code: 'asc' } });
    const scores = integrationOwners().playerScores.gamePlayerScores;
    const row = (game: typeof mine, value: number) => ({ sportEventRoundMatchId: game.sportEventRoundMatchId, sportEventRoundMatchGameId: game.id, participantId: roster[0].id, platformScoringProfileId: profile.id, value });
    const at = new Date('2026-11-23T00:00:00Z');
    await asWriteRoute(() => scores.replaceGameScores({ sportLeagueId: league.id, games: [{ sportEventRoundMatchGameId: other.id, platformScoringProfileIds: [profile.id] }], rows: [row(other, 4)] }));
    const scoreRowsOf = (gameId: string) => prisma.sportEventRoundMatchGamePlayerScore.findMany({ where: { sportEventRoundMatchGameId: gameId }, orderBy: { id: 'asc' } });
    const before = { scores: await scoreRowsOf(other.id), game: await prisma.sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: other.id } }) };

    await asWriteRoute(() => scores.replaceGameScores({ sportLeagueId: league.id, games: [{ sportEventRoundMatchGameId: mine.id, platformScoringProfileIds: [profile.id] }], rows: [row(mine, 9)] }));
    await asWriteRoute(() => integrationOwners().events.gamePlayerStats.markFinalBoxScores([mine.id], at));

    expect((await scoreRowsOf(mine.id)).map((each) => each.value)).toEqual([9]);
    expect((await prisma.sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: mine.id } })).finalBoxScoreAt).toEqual(at);
    expect({ scores: await scoreRowsOf(other.id), game: await prisma.sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: other.id } }) }).toEqual(before);
  });

  it('is refused by the database when the row\'s side belongs to another Game\'s Match', async () => {
    const { league, games, roster } = await footballWeek(1);
    const prisma = getPrisma();
    const otherSide = await prisma.sportEventRoundMatchSide.findFirstOrThrow({ where: { sportEventRoundMatchId: games[1].sportEventRoundMatchId }, select: { id: true } });

    await expect(playerStatOnAnotherMatchSide(prisma, { sportLeagueId: league.id, sportEventRoundMatchId: games[0].sportEventRoundMatchId, sportEventRoundMatchGameId: games[0].id, sportEventRoundMatchSideId: otherSide.id, participantId: roster[0].id, stat: SportStat.PASSING_YARDS, value: 1 })).rejects.toThrow(/sport_event_round_match_game_player_stats_side_fkey/);
  });

  it('replaces the same Game\'s stat rows from two overlapping writes, one after the other, leaving one write\'s whole set', async () => {
    const { league, games, roster } = await footballWeek(2);
    const prisma = getPrisma();
    const side = await prisma.sportEventRoundMatchSide.findFirstOrThrow({ where: { sportEventRoundMatchId: games[0].sportEventRoundMatchId }, select: { id: true } });
    const repo = integrationOwners().events.gamePlayerStats;
    const write = (value: number) => repo.replaceGameStats({
      sportLeagueId: league.id,
      sportEventRoundMatchGameIds: [games[0].id],
      rows: roster.map((player) => ({ sportEventRoundMatchId: games[0].sportEventRoundMatchId, sportEventRoundMatchGameId: games[0].id, sportEventRoundMatchSideId: side.id, participantId: player.id, stat: SportStat.PASSING_YARDS, value })),
    });

    // Two box score reads of one event can run at once: each write deletes the Game's rows and
    // creates its own, so without a lock both deletes miss the other's rows and one create fails.
    for (let round = 0; round < 5; round += 1) {
      const results = await Promise.allSettled([write(100 + round), write(200 + round)]);
      expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
      const values = new Set((await statRows(league.id)).map((row) => row.value));
      expect([new Set([100 + round]), new Set([200 + round])]).toContainEqual(values);
    }
  });

  /** Rushing yards and receptions of every player of the week in both Games, worth telling apart; answers the repository. */
  async function statedInBothGames({ league, games, roster }: Awaited<ReturnType<typeof footballWeek>>) {
    const prisma = getPrisma();
    const stats = integrationOwners().events.gamePlayerStats;
    const sides = await prisma.sportEventRoundMatchSide.findMany({ where: { sportEventRoundMatchId: { in: games.map((game) => game.sportEventRoundMatchId) } }, select: { id: true, sportEventRoundMatchId: true } });
    await stats.replaceGameStats({
      sportLeagueId: league.id,
      sportEventRoundMatchGameIds: games.map((game) => game.id),
      rows: games.flatMap((game, gameIndex) => roster.flatMap((player, playerIndex) => [SportStat.RUSHING_YARDS, SportStat.RECEPTIONS].map((stat, statIndex) => ({
        sportEventRoundMatchId: game.sportEventRoundMatchId, sportEventRoundMatchGameId: game.id,
        sportEventRoundMatchSideId: expectDefined(sides.find((side) => side.sportEventRoundMatchId === game.sportEventRoundMatchId), 'side').id,
        participantId: player.id, stat, value: gameIndex * 100 + playerIndex * 10 + statIndex,
      })))),
    });
    return stats;
  }

  it('PrismaGamePlayerStatRepository.findPlayerLine answers one player\'s stats in one Game, leaving out another player\'s and the same player\'s in another Game, and none for a player with none', async () => {
    const week = await footballWeek(2);
    const stats = await statedInBothGames(week);

    const line = await stats.findPlayerLine(week.games[1].id, week.roster[1].id);

    expect(line).toHaveLength(2);
    expect(line).toEqual(expect.arrayContaining([
      expect.objectContaining({ sportEventRoundMatchGameId: week.games[1].id, participantId: week.roster[1].id, stat: SportStat.RUSHING_YARDS, value: 110 }),
      expect.objectContaining({ sportEventRoundMatchGameId: week.games[1].id, participantId: week.roster[1].id, stat: SportStat.RECEPTIONS, value: 111 }),
    ]));
    await expect(stats.findPlayerLine(week.games[1].id, week.chiefs.id)).resolves.toEqual([]);
  });

  it('PrismaGamePlayerStatRepository.findStats answers the stats named, each of its player in its Game, leaving out the player\'s other stats and one not stated, and none for none named', async () => {
    const week = await footballWeek(2);
    const stats = await statedInBothGames(week);
    const [first, second] = week.games.map((game) => game.id);
    const [one, two] = week.roster.map((player) => player.id);

    const found = await stats.findStats([
      { sportEventRoundMatchGameId: first, participantId: one, stat: SportStat.RECEPTIONS },
      { sportEventRoundMatchGameId: second, participantId: two, stat: SportStat.RUSHING_YARDS },
      { sportEventRoundMatchGameId: first, participantId: one, stat: SportStat.PASSING_YARDS },
    ]);

    expect(found.map((row) => [row.sportEventRoundMatchGameId, row.participantId, row.stat, row.value]).sort((left, right) => Number(left[3]) - Number(right[3])))
      .toEqual([[first, one, SportStat.RECEPTIONS, 1], [second, two, SportStat.RUSHING_YARDS, 110]]);
    await expect(stats.findStats([])).resolves.toEqual([]);
  });

  it('PrismaGamePlayerStatRepository.findStats sends the same statements for 2 stats as for 20', async () => {
    await expectSameStatementCount({
      seed: async (players) => {
        const week = await footballWeek(players, [randomUUID().slice(0, 8), randomUUID().slice(0, 8)]);
        const stats = await statedInBothGames(week);
        return { stats, named: week.roster.map((player) => ({ sportEventRoundMatchGameId: week.games[0].id, participantId: player.id, stat: SportStat.RECEPTIONS })) };
      },
      call: ({ stats, named }) => stats.findStats(named),
      rowsShown: (found) => found.length,
    });
  });

  it('writes two Games\' stat rows while a score sync updates the same Games in the other order, both finishing without a deadlock', async () => {
    const { league, games, roster } = await footballWeek(2);
    const prisma = getPrisma();
    const [low, high] = [...games].sort((a, b) => (a.id < b.id ? -1 : 1));
    const sides = await prisma.sportEventRoundMatchSide.findMany({ where: { sportEventRoundMatchId: { in: [low.sportEventRoundMatchId, high.sportEventRoundMatchId] } }, select: { id: true, sportEventRoundMatchId: true } });
    const sideOf = (game: typeof low) => sides.find((side) => side.sportEventRoundMatchId === game.sportEventRoundMatchId)?.id ?? '';
    let firstUpdated: () => void = () => undefined;
    const holdingHigh = new Promise<void>((resolve) => { firstUpdated = resolve; });

    // A score sync updates an event's Games one at a time, in the feed's order: here the higher id
    // first, then, while it still holds that Game's row, the lower one.
    const scoreSync = prisma.$transaction(async (tx) => {
      await tx.sportEventRoundMatchGame.update({ where: { id: high.id }, data: { lastProviderNotificationAt: new Date() } });
      firstUpdated();
      await new Promise((resolve) => setTimeout(resolve, 500));
      await tx.sportEventRoundMatchGame.update({ where: { id: low.id }, data: { lastProviderNotificationAt: new Date() } });
    }, { timeout: 15_000 });
    await holdingHigh;
    const boxScores = integrationOwners().events.gamePlayerStats.replaceGameStats({
      sportLeagueId: league.id,
      sportEventRoundMatchGameIds: [low.id, high.id],
      rows: [low, high].flatMap((game) => roster.map((player) => ({ sportEventRoundMatchId: game.sportEventRoundMatchId, sportEventRoundMatchGameId: game.id, sportEventRoundMatchSideId: sideOf(game), participantId: player.id, stat: SportStat.PASSING_YARDS, value: 300 }))),
    });

    const results = await Promise.allSettled([scoreSync, boxScores]);

    expect(results.map((result) => (result.status === 'rejected' ? String(result.reason) : result.status))).toEqual(['fulfilled', 'fulfilled']);
    expect((await statRows(league.id)).length).toBe(roster.length * 2);
  });

  it('reads nothing and writes nothing for no Games, and refuses a stat row of a Game it was not asked to rewrite', async () => {
    const { league, games, roster } = await footballWeek(1);
    const repo = integrationOwners().events.gamePlayerStats;
    const ask = { sportLeagueId: league.id, providerCode: ProviderCode.BALLDONTLIE };

    expect(await repo.findStatGames({ ...ask, sportEventRoundMatchGameIds: [] })).toEqual([]);
    expect(await repo.findGameStats([])).toEqual([]);
    await repo.replaceGameStats({ sportLeagueId: league.id, sportEventRoundMatchGameIds: [], rows: [] });
    await expect(repo.replaceGameStats({
      sportLeagueId: league.id,
      sportEventRoundMatchGameIds: [games[0].id],
      rows: [{ sportEventRoundMatchId: games[1].sportEventRoundMatchId, sportEventRoundMatchGameId: games[1].id, sportEventRoundMatchSideId: randomUUID(), participantId: roster[0].id, stat: SportStat.PASSING_YARDS, value: 1 }],
    })).rejects.toThrow(/not one of the Games named/);
    expect(await statRows(league.id)).toEqual([]);
  });

  it('reads a feed id no player or team is mapped from as none, a player\'s and a team\'s feed id as theirs whatever the roster says, and a Game the provider has no id for as unmapped', async () => {
    const { league, games, roster, chiefs } = await footballWeek(1);
    const prisma = getPrisma();
    const repo = integrationOwners().events.gamePlayerStats;
    const ask = { sportLeagueId: league.id, providerCode: ProviderCode.BALLDONTLIE };
    await prisma.sportLeagueSeasonTeamRosterPlayer.deleteMany({ where: { participantId: roster[0].id } });
    await prisma.sportEventRoundMatchGameProviderMapping.deleteMany({ where: { sportEventRoundMatchGameId: games[1].id } });

    const { participantProviderMappings } = integrationAdapters();
    const named = (participantType: ParticipantType, externalIds: string[]) => participantProviderMappings.findOfKindInLeague({ ...ask, participantType, externalIds });
    expect(await named(ParticipantType.INDIVIDUAL, [])).toEqual(new Map());
    expect(await named(ParticipantType.INDIVIDUAL, ['999'])).toEqual(new Map());
    // A player's feed id names no team, and a team's names no player.
    expect(await named(ParticipantType.INDIVIDUAL, ['100', CHIEFS_FEED_ID])).toEqual(new Map([['100', roster[0].id]]));
    expect(await named(ParticipantType.TEAM, [CHIEFS_FEED_ID, '100', '999'])).toEqual(new Map([[CHIEFS_FEED_ID, chiefs.id]]));
    const read = await repo.findStatGames({ ...ask, sportEventRoundMatchGameIds: [games[1].id] });
    expect(read.map((game) => [game.sportEventRoundMatchGameId, game.providerGameId])).toEqual([[games[1].id, null]]);
  });

  it('keeps a traded player\'s side when a correction to an earlier Game arrives, replacing only the values', async () => {
    const { league, games, roster, chiefs, bills } = await footballWeek(1);
    let line: ProviderPlayerGameStats = { providerGameId: '7001', playerExternalId: '100', playerName: 'Chief 0', teamExternalId: CHIEFS_FEED_ID, stats: [{ stat: SportStat.PASSING_YARDS, value: 291 }] };
    const { sync, findings } = boxScoreSync(() => [line]);
    await sync.syncGames(league.id, EVENT_ID, games.map((game) => game.id));
    // Traded to the Bills after the Game: the roster and the feed's line now name the Bills, the other side.
    const rosterRow = await getPrisma().sportLeagueSeasonTeamRosterPlayer.findFirstOrThrow({ where: { participantId: roster[0].id }, select: { sportLeagueSeasonId: true } });
    const billsSeasonTeamId = await seasonTeamIdOf(getPrisma(), { sportLeagueId: league.id, sportLeagueSeasonId: rosterRow.sportLeagueSeasonId, participantId: bills.id });
    await getPrisma().sportLeagueSeasonTeamRosterPlayer.updateMany({ where: { participantId: roster[0].id }, data: { seasonTeamId: billsSeasonTeamId } });
    findings.raiseOfProvider.mockClear();
    line = { ...line, teamExternalId: TEAM_FEED_IDS[1], stats: [{ stat: SportStat.PASSING_YARDS, value: 301 }, { stat: SportStat.PASSING_TOUCHDOWNS, value: 1 }] };

    const result = await sync.syncGames(league.id, EVENT_ID, games.map((game) => game.id));

    expect(result).toMatchObject({ playersNotInGame: 0, writeDiagnostics: { summary: { created: 0, updated: 1, deleted: 0 } } });
    expect(await statRows(league.id)).toEqual([
      { player: { name: 'Chief 0' }, side: { sideNumber: 1 }, stat: SportStat.PASSING_TOUCHDOWNS, value: 1 },
      { player: { name: 'Chief 0' }, side: { sideNumber: 1 }, stat: SportStat.PASSING_YARDS, value: 301 },
    ]);
    expect(chiefs.id).not.toBe(bills.id);
    expect(findings.raiseOfProvider).toHaveBeenCalledWith({ id: expect.any(String), code: ProviderCode.BALLDONTLIE }, []);
  });

  it('writes a week\'s box scores in the same statements for 2 players as for 20', async () => {
    await expectSameStatementCount({
      seed: async (players) => {
        const gameIds = [String(8000 + players), String(9000 + players)] as const;
        const week = await footballWeek(players, gameIds);
        const lines = week.roster.map((_, index): ProviderPlayerGameStats => (
          { providerGameId: gameIds[0], playerExternalId: String(100 + index), playerName: null, teamExternalId: CHIEFS_FEED_ID, stats: [{ stat: SportStat.RUSHING_YARDS, value: index }, { stat: SportStat.RECEPTIONS, value: 1 }] }
        ));
        return { ...week, sync: boxScoreSync(() => lines).sync };
      },
      call: async ({ league, games, sync }) => {
        await sync.syncGames(league.id, EVENT_ID, games.map((game) => game.id));
        return statRows(league.id);
      },
      rowsShown: (rows) => rows.length / 2,
    });
  });

  it('writes a week\'s box scores in the same statements for 2 Games as for 20', async () => {
    await expectSameStatementCount({
      seed: async (gameCount) => {
        const prefix = randomUUID().slice(0, 8);
        const gameIds = Array.from({ length: gameCount }, (_, index) => `${prefix}-${String(index)}`);
        const week = await footballWeek(2, gameIds);
        // The Chiefs play every other Game; both their players have a line in each of theirs.
        const lines = gameIds.filter((_, index) => index % 2 === 0).flatMap((providerGameId) => week.roster.map((_, index): ProviderPlayerGameStats => (
          { providerGameId, playerExternalId: String(100 + index), playerName: null, teamExternalId: CHIEFS_FEED_ID, stats: [{ stat: SportStat.RUSHING_YARDS, value: index }] }
        )));
        return { ...week, sync: boxScoreSync(() => lines).sync };
      },
      call: async ({ league, games, sync }) => {
        await sync.syncGames(league.id, EVENT_ID, games.map((game) => game.id));
        return statRows(league.id);
      },
      rowsShown: (rows) => rows.length,
    });
  });
});

/** A contest picking players (`ContestTypeDefinition.picksPlayers`) on the week's event, in its own league. */
async function playerPickContestOnWeek(sportEventId: string, status: ContestStatus) {
  const prisma = getPrisma();
  const { sportLeagueId } = await prisma.sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { sportLeagueId: true } });
  if (await prisma.contestConfigTemplate.count({ where: { sportLeagueId, contestType: ContestType.CLUTCH_CARD } }) === 0) await playerPickTemplate(prisma, sportLeagueId);
  const suffix = randomUUID().slice(0, 8);
  const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `CLUTCH${suffix.toUpperCase()}`, name: `Clutch ${suffix}` } });
  return createContestRow(prisma, integrationAdapters().contests, {
    leagueId: league.id, sportEventIds: [sportEventId], name: `Clutch ${suffix}`, status, contestType: ContestType.CLUTCH_CARD,
  });
}

describe('a provider plan with no player stats (#2686)', () => {
  it('raises one PROVIDER_PLAN_HAS_NO_STATS error for the league when the provider refuses its box scores, however often, and resolves it on the first read that succeeds', async () => {
    const { league, games } = await footballWeek(1);
    let refused = true;
    const sync = calledVia(readingThenWriting(new GameBoxScoreSync({
      mappings: integrationAdapters().participantProviderMappings, playerPickContests: integrationAdapters().playerPickContests,
      years: integrationAdapters().championshipYears,
      overrides: integrationAdapters(getAppPrisma()).adminOverrides,
      now: () => new Date(),
      sportLeagues: integrationAdapters(getAppPrisma()).sportLeagueSyncs,
      sportEvents: eventsReadBy(EVENT_READ_ID),
      // The provider answers 401 for a plan without the league's stats, which the reader reports as a refusal.
      boxScoreSource: {
        listBoxScores: async () => {
          if (refused) throw new CodedError('PROVIDER_LEAGUE_REFUSED', 'The provider refused the league\'s box scores.');
          return allRead([]);
        },
      },
      stats: integrationOwners().events.gamePlayerStats,
      findings: integrationSyncFindings(),
      ...integrationBoxScoreScoring(getAppPrisma()),
    }), new PrismaUnitOfWork(getAppPrisma(), JOB_UNIT_OF_WORK)), viaJobHandler);
    const findings = () => getPrisma().providerSyncFinding.findMany({
      where: { kind: ProviderSyncFindingKind.PROVIDER_PLAN_HAS_NO_STATS, sportLeagueId: league.id },
      select: { status: true, severity: true, sportEventId: true },
    });

    await expect(sync.syncGames(league.id, EVENT_ID, games.map((game) => game.id))).resolves.toEqual({ planHasStats: false });
    await expect(sync.syncGames(league.id, EVENT_ID, games.map((game) => game.id))).resolves.toEqual({ planHasStats: false });
    expect(await findings()).toEqual([{ status: ProviderSyncFindingStatus.OPEN, severity: ProviderSyncFindingSeverity.ERROR, sportEventId: null }]);

    refused = false;
    await expect(sync.syncGames(league.id, EVENT_ID, games.map((game) => game.id))).resolves.toMatchObject({ planHasStats: true });
    expect(await findings()).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.RESOLVED })]);
  });
});

describe('a box score corrected after a player-pick contest settled', () => {
  const corrected = (yards: () => number) => () => [{ providerGameId: '7001', playerExternalId: '100', playerName: 'Chief 0', teamExternalId: CHIEFS_FEED_ID, stats: [{ stat: SportStat.PASSING_YARDS, value: yards() }] }];

  it('writes the correction and raises one STATS_CHANGED_AFTER_SETTLEMENT warning naming the Game, when a settled player-pick contest covers it', async () => {
    const { league, games } = await footballWeek(1);
    const { sportEventId } = await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: games[0].id }, select: { sportEventId: true } });
    let yards = 291;
    const { sync, findings } = boxScoreSync(corrected(() => yards));
    await sync.syncGames(league.id, EVENT_ID, games.map((game) => game.id));
    await playerPickContestOnWeek(sportEventId, ContestStatus.COMPLETED);
    findings.raiseOfProvider.mockClear();

    yards = 301;
    const result = await sync.syncGames(league.id, EVENT_ID, games.map((game) => game.id));

    expect(result).toMatchObject({ gamesChangedAfterSettlement: 1, writeDiagnostics: { summary: { updated: 1 } } });
    expect(await statRows(league.id)).toEqual([{ player: { name: 'Chief 0' }, side: { sideNumber: 1 }, stat: SportStat.PASSING_YARDS, value: 301 }]);
    const { eventSlot } = await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: games[0].id }, select: { eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } } } });
    expect(findings.raiseOfProvider).toHaveBeenCalledWith({ id: expect.any(String), code: ProviderCode.BALLDONTLIE }, [expect.objectContaining({
      kind: ProviderSyncFindingKind.STATS_CHANGED_AFTER_SETTLEMENT, sportLeagueId: league.id, sportEventId, seasonSlotId: eventSlot.sportLeagueSeasonCompetitionSlotId, providerValue: '7001',
    })]);
  });

  it('raises nothing for a correction while the player-pick contest covering the Game is still open, nor for a settled contest of another type', async () => {
    const { league, games } = await footballWeek(1);
    const { sportEventId } = await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: games[0].id }, select: { sportEventId: true } });
    let yards = 291;
    const { sync, findings } = boxScoreSync(corrected(() => yards));
    await sync.syncGames(league.id, EVENT_ID, games.map((game) => game.id));
    await playerPickContestOnWeek(sportEventId, ContestStatus.OPEN);
    await contestOnWeek([sportEventId], ContestStatus.COMPLETED, 'HAT_TRICK');
    findings.raiseOfProvider.mockClear();

    yards = 301;
    const result = await sync.syncGames(league.id, EVENT_ID, games.map((game) => game.id));

    expect(result).toMatchObject({ gamesChangedAfterSettlement: 0, writeDiagnostics: { summary: { updated: 1 } } });
    expect(findings.raiseOfProvider).toHaveBeenCalledWith({ id: expect.any(String), code: ProviderCode.BALLDONTLIE }, []);
  });
});

describe('what a final box score is waited for with (#3975)', () => {
  it('PrismaSportLeagueRepository.findMappingsSyncing names the mapping each league\'s sync of the kind reads and PrismaProviderSettingsRepository.findBoxScoreWaits that provider league\'s wait, in one call each, leaving out a league not synced and an id with no row, and reading nothing for none', async () => {
    const [synced, second, unsynced] = [await footballWeek(1), await footballWeek(1), await footballWeek(1)].map((week) => week.league.id);
    await selectSyncProvider(getPrisma(), unsynced, null);
    const { sportLeagues, providerSettings } = integrationAdapters();
    const { sportLeagueProviderMappingId, sportLeagueProviderMapping: { providerLeague } } = await getPrisma().sportLeagueSyncProvider.findFirstOrThrow({
      where: { sportLeagueId: synced, syncKind: ProviderSyncKind.BOX_SCORES },
      select: { sportLeagueProviderMappingId: true, sportLeagueProviderMapping: { select: { providerLeague: { select: { id: true, finalBoxScoreWaitMinutes: true, provider: { select: { id: true, code: true, syncStart: true } } } } } } },
    });

    const one = await recordStatements(() => sportLeagues.findMappingsSyncing([synced], ProviderSyncKind.BOX_SCORES));
    const three = await recordStatements(() => sportLeagues.findMappingsSyncing([synced, second, unsynced], ProviderSyncKind.BOX_SCORES));
    const waits = await recordStatements(() => providerSettings.findBoxScoreWaits([providerLeague.id, providerLeague.id, randomUUID()]));
    const none = await recordStatements(async () => [await sportLeagues.findMappingsSyncing([], ProviderSyncKind.BOX_SCORES), await providerSettings.findBoxScoreWaits([])]);

    expect(one.result).toEqual(new Map([[synced, { id: sportLeagueProviderMappingId, providerLeagueId: providerLeague.id }]]));
    expect([...three.result.keys()].sort()).toEqual([synced, second].sort());
    expect(three.statements).toHaveLength(one.statements.length);
    expect(waits.result).toEqual(new Map([[providerLeague.id, {
      providerId: providerLeague.provider.id, providerCode: providerLeague.provider.code, waitMinutes: providerLeague.finalBoxScoreWaitMinutes, syncStart: providerLeague.provider.syncStart,
    }]]));
    expect(none).toMatchObject({ result: [new Map(), new Map()], statements: [] });
  });

  it('PrismaPlayerPickContestReader.findCompositesOnSlots answers each slot\'s profiles its unfinished contests score with, leaving out a finished contest\'s and one with no profile, and findCompositeScope one contest\'s profile and slots, or null', async () => {
    const slotOf = async (gameId: string) => {
      const { sportEventId, eventSlot } = await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: gameId }, select: { sportEventId: true, eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } } } });
      return { sportEventId, seasonSlotId: eventSlot.sportLeagueSeasonCompetitionSlotId };
    };
    const [open, finished] = [await slotOf((await footballWeek(1)).games[0].id), await slotOf((await footballWeek(1)).games[0].id)];
    const scored = await contestOnWeek([open.sportEventId], ContestStatus.OPEN, 'HAT_TRICK');
    await contestOnWeek([finished.sportEventId], ContestStatus.COMPLETED, 'HAT_TRICK');
    const unscored = await contestOnWeek([open.sportEventId], ContestStatus.OPEN, 'HAT_TRICK');
    await getPrisma().contest.update({ where: { id: unscored.id }, data: { platformScoringProfileId: null } });
    const { playerPickContests } = integrationAdapters();
    const hatTrick = await profileId('HAT_TRICK');

    const found = await recordStatements(() => playerPickContests.findCompositesOnSlots([open.seasonSlotId, finished.seasonSlotId]));
    const none = await recordStatements(() => playerPickContests.findCompositesOnSlots([]));

    expect(found.result).toEqual(new Map([[open.seasonSlotId, new Set([hatTrick])]]));
    // The slots' contests, then their profiles, however many slots.
    expect(found.statements).toHaveLength(2);
    expect(none).toMatchObject({ result: new Map(), statements: [] });
    await expect(playerPickContests.findCompositeScope(scored.id)).resolves.toEqual({ platformScoringProfileId: hatTrick, seasonSlotIds: [open.seasonSlotId] });
    await expect(playerPickContests.findCompositeScope(unscored.id)).resolves.toBeNull();
    await expect(playerPickContests.findCompositeScope(randomUUID())).resolves.toBeNull();
  });

  it('PrismaPlayerPickContestReader.findSettledSlotIds answers the slots a settled contest picking players covers, in one read, leaving out one only an open one or a settled contest of another type covers', async () => {
    const slotOf = async (gameId: string) => {
      const { sportEventId, eventSlot } = await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: gameId }, select: { sportEventId: true, eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } } } });
      return { sportEventId, seasonSlotId: eventSlot.sportLeagueSeasonCompetitionSlotId };
    };
    const [settled, open] = [await slotOf((await footballWeek(1)).games[0].id), await slotOf((await footballWeek(1)).games[0].id)];
    await playerPickContestOnWeek(settled.sportEventId, ContestStatus.COMPLETED);
    await playerPickContestOnWeek(open.sportEventId, ContestStatus.OPEN);
    await contestOnWeek([open.sportEventId], ContestStatus.COMPLETED, 'HAT_TRICK');
    const { playerPickContests } = integrationAdapters();

    const found = await recordStatements(() => playerPickContests.findSettledSlotIds([settled.seasonSlotId, open.seasonSlotId, settled.seasonSlotId]));
    const none = await recordStatements(() => playerPickContests.findSettledSlotIds([]));

    expect(found.result).toEqual(new Set([settled.seasonSlotId]));
    expect(found.statements).toHaveLength(1);
    expect(none).toMatchObject({ result: new Set(), statements: [] });
  });
});

describe('a Clutch Card settles only after its Games\' box scores are read after their final', () => {
  const FINAL_AT = new Date('2026-11-22T21:30:00Z');
  const line = () => [{ providerGameId: '7001', playerExternalId: '100', playerName: 'Chief 0', teamExternalId: CHIEFS_FEED_ID, stats: [{ stat: SportStat.PASSING_YARDS, value: 291 }] }];

  /** The week played: its Games final at FINAL_AT and its Season slot COMPLETED, with a live Clutch Card on it. */
  async function weekPlayed() {
    const prisma = getPrisma();
    const week = await footballWeek(1);
    const gameIds = week.games.map((game) => game.id);
    await prisma.sportEventRoundMatchGame.updateMany({ where: { id: { in: gameIds } }, data: { status: 'COMPLETED', completedAt: FINAL_AT } });
    const { sportEventId, eventSlot } = await prisma.sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: gameIds[0] }, select: { sportEventId: true, eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } } } });
    const seasonSlotId = eventSlot.sportLeagueSeasonCompetitionSlotId;
    await setSlotStatusByHand(prisma, [seasonSlotId], SeasonSlotStatus.COMPLETED, (await createTestUser({ isRootAdmin: true })).user.id);
    const contest = await playerPickContestOnWeek(sportEventId, ContestStatus.ACTIVE);
    // The Clutch Card's own configuration, as creation copies it, so its settlement can rank it.
    const templateId = await fixtureTemplateId(prisma, { sportLeagueId: week.league.id, contestType: ContestType.CLUTCH_CARD });
    await prisma.contestConfiguration.create({
      data: {
        contestId: contest.id,
        templateId,
        scoringConfigurationId: await newScoringConfigurationId(prisma, { scoringDefinition: ScoringDefinition.COMPOSITE_TOTAL, settings: {} }),
        rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 1 }),
      },
    });
    return { ...week, gameIds, sportEventId, seasonSlotId, contest };
  }

  const settlement = () => calledVia(createContestSettlementService(integrationAdapters(getAppPrisma()), undefined, { domainEvents: testDomainEvents(), ...integrationSettlementWiring() }), viaJobHandler);
  it('leaves a Clutch Card live and asks for a box score read at once while its final Game has no box score read since its final, then settles it once one is read and scored', async () => {
    const { league, gameIds, sportEventId, seasonSlotId, contest } = await weekPlayed();

    // The contest's item of its slot's settle job, as the runner ends it: it waits, and the read it asks for is queued.
    const waiting = await endJobItemAnswer(() => integrationSlotSettleLifecycle(settlement()).settleSlotContest(
      { seasonSlotId, sportEventId, settleAt: FINAL_AT.toISOString() },
      { subject: { kind: BackgroundJobSubjectKind.CONTEST, id: contest.id }, name: contest.name },
      { listedAt: new Date() },
    ));

    expect(waiting).toBeInstanceOf(JobItemWait);
    expect((await getPrisma().contest.findUniqueOrThrow({ where: { id: contest.id }, select: { status: true } })).status).toBe(ContestStatus.ACTIVE);
    const reads = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.SYNC_EVENT_BOX_SCORES, sportEventId }, select: { payload: true } });
    expect(reads.map((job) => job.payload)).toEqual([{ sportLeagueId: league.id, sportEventId, sportEventRoundMatchGameIds: [...gameIds].sort() }]);

    const { sync } = boxScoreSync(line);
    await sync.syncGames(league.id, EVENT_ID, gameIds);

    const marked = await getPrisma().sportEventRoundMatchGame.findMany({ where: { id: { in: gameIds } }, select: { id: true, finalBoxScoreAt: true }, orderBy: { id: 'asc' } });
    expect(marked.find((game) => game.id === gameIds[0])?.finalBoxScoreAt).toEqual(expect.any(Date));
    // The feed sent no line for the second Game, so it is still waited on.
    expect(marked.find((game) => game.id === gameIds[1])?.finalBoxScoreAt).toBeNull();
    await expect(asJobUnit(() => settlement().settleContest(contest.id, { settleAt: FINAL_AT }))).resolves.toMatchObject({ completed: false, waiting: { recheckAt: expect.any(Date) } });

    const { sync: both } = boxScoreSync(() => [...line(), { providerGameId: '7002', playerExternalId: '100', playerName: 'Chief 0', teamExternalId: CHIEFS_FEED_ID, stats: [{ stat: SportStat.PASSING_YARDS, value: 0 }] }]);
    await both.syncGames(league.id, EVENT_ID, gameIds);

    await expect(asJobUnit(() => settlement().settleContest(contest.id, { settleAt: FINAL_AT }))).resolves.toMatchObject({ completed: true, waiting: null });
  });

  it('on a test slot of a league whose box scores come from a provider naming our keys, gives a hand-made event\'s Games no id there by the identity action, so its Clutch Card settles at once with plain hand entries, and has a loaded one, whose Games hold the ids its load wrote, wait for its box scores with hand entries as overrides (#3290)', async () => {
    const prisma = getPrisma();
    const stats = integrationOwners().events.gamePlayerStats;
    const events = integrationOwners().events.sportEvents;
    // The PoolMaster provider names our keys, as the test data provider does; it is always seeded.
    const testData = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER }, select: { id: true } });
    const code = `td-${randomUUID().slice(0, 12)}`;
    const providerLeague = await prisma.providerLeague.create({
      data: {
        provider: { connect: { id: testData.id } }, code, name: `Test data ${code}`, sport: { connect: { sport: Sport.FOOTBALL } },
        webhookEventSet: 'NONE', playoffSeeds: 'NOT_SENT', quietAfterMinutes: 240, typicalGameMinutes: 200, statCorrectionHours: 120,
      },
      select: { id: true },
    });
    /** A played week on a test slot of its league, every sync of which reads that provider, as the loader leaves a league with no feed at the test data provider. */
    const testWeek = async () => {
      const week = await weekPlayed();
      await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: week.seasonSlotId }, data: { isTestData: true, label: `Test ${randomUUID().slice(0, 8)}` } });
      const mapping = await prisma.sportLeagueProviderMapping.create({ data: { sportLeagueId: week.league.id, providerLeagueId: providerLeague.id }, select: { id: true } });
      await selectSyncProvider(prisma, week.league.id, mapping.id);
      return { ...week, mappingId: mapping.id };
    };
    try {
      // Made by hand: the identity action gives neither it nor its Games an id there, so nothing can send its box scores.
      const handMade = await testWeek();
      await asWriteRoute(() => integrationIdentityMappings()
        .applyAt(handMade.league.id, { sportLeagueProviderMappingId: handMade.mappingId, providerRowId: testData.id, providerCode: ProviderCode.POOLMASTER }));
      expect(await prisma.sportEventRoundMatchGameProviderMapping.count({ where: { sportEventRoundMatchGameId: { in: handMade.gameIds }, sportLeagueProviderMappingId: handMade.mappingId } })).toBe(0);
      expect(await stats.findFinalBoxScoreAwaitedGames([handMade.seasonSlotId])).toEqual([]);
      expect(await events.findHandEntryState(handMade.sportEventId)).toEqual({ testEvent: true, fedKinds: [] });
      await expect(asJobUnit(() => settlement().settleContest(handMade.contest.id, { settleAt: FINAL_AT }))).resolves.toMatchObject({ completed: true });

      // Its Games holding our own ids there, as the load of the document that made it writes: every kind feeds it.
      const loaded = await testWeek();
      await prisma.sportEventRoundMatchGameProviderMapping.createMany({ data: loaded.gameIds.map((gameId) => ({ sportEventRoundMatchGameId: gameId, sportLeagueId: loaded.league.id, sportLeagueProviderMappingId: loaded.mappingId, externalId: gameId })) });
      expect(new Set((await stats.findFinalBoxScoreAwaitedGames([loaded.seasonSlotId])).map((game) => game.sportEventRoundMatchGameId))).toEqual(new Set(loaded.gameIds));
      expect(new Set((await events.findHandEntryState(loaded.sportEventId))?.fedKinds)).toEqual(new Set(Object.values(ProviderSyncKind)));
      await expect(asJobUnit(() => settlement().settleContest(loaded.contest.id, { settleAt: FINAL_AT }))).resolves.toMatchObject({ completed: false });

      // Its box scores read after the final (what a BOX_SCORES document's sync stamps), it settles.
      await prisma.sportEventRoundMatchGame.updateMany({ where: { id: { in: loaded.gameIds } }, data: { finalBoxScoreAt: new Date(FINAL_AT.getTime() + 60 * 1000) } });
      await expect(asJobUnit(() => settlement().settleContest(loaded.contest.id, { settleAt: FINAL_AT }))).resolves.toMatchObject({ completed: true });
    } finally {
      await prisma.sportLeagueSyncProvider.deleteMany({ where: { sportLeagueProviderMapping: { providerLeagueId: providerLeague.id } } });
      await prisma.sportEventRoundMatchGameProviderMapping.deleteMany({ where: { sportLeagueProviderMapping: { providerLeagueId: providerLeague.id } } });
      await prisma.sportEventProviderMapping.deleteMany({ where: { sportLeagueProviderMapping: { providerLeagueId: providerLeague.id } } });
      await prisma.sportLeagueProviderMapping.deleteMany({ where: { providerLeagueId: providerLeague.id } });
      await prisma.providerLeague.delete({ where: { id: providerLeague.id } });
    }
  });

  it('keeps a Game\'s first final read\'s time when it is read again, and never marks a Game read before its final', async () => {
    const { league, gameIds } = await weekPlayed();
    await getPrisma().sportEventRoundMatchGame.update({ where: { id: gameIds[1] }, data: { completedAt: new Date(Date.now() + 60 * 60 * 1000) } });
    const { sync } = boxScoreSync(() => [...line(), { providerGameId: '7002', playerExternalId: '100', playerName: 'Chief 0', teamExternalId: CHIEFS_FEED_ID, stats: [] }]);
    await sync.syncGames(league.id, EVENT_ID, gameIds);
    const first = await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: gameIds[0] }, select: { finalBoxScoreAt: true } });

    await sync.syncGames(league.id, EVENT_ID, gameIds);

    expect(await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: gameIds[0] }, select: { finalBoxScoreAt: true } })).toEqual(first);
    expect(await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: gameIds[1] }, select: { finalBoxScoreAt: true } })).toEqual({ finalBoxScoreAt: null });
  });

  it('raises one FINAL_BOX_SCORE_MISSING error per Game past its provider league\'s wait and keeps waiting, and resolves them once the Games are read', async () => {
    const { league, gameIds, seasonSlotId, contest } = await weekPlayed();
    const openFindings = () => getPrisma().providerSyncFinding.findMany({ where: { kind: ProviderSyncFindingKind.FINAL_BOX_SCORE_MISSING, sportLeagueId: league.id, status: 'OPEN' }, select: { seasonSlotId: true, providerValue: true, severity: true }, orderBy: { providerValue: 'asc' } });

    await expect(asJobUnit(() => settlement().settleContest(contest.id, { settleAt: FINAL_AT }))).resolves.toMatchObject({ completed: false });

    expect(await openFindings()).toEqual([
      { seasonSlotId, providerValue: '7001', severity: 'ERROR' },
      { seasonSlotId, providerValue: '7002', severity: 'ERROR' },
    ]);

    const { sync } = boxScoreSync(() => [...line(), { providerGameId: '7002', playerExternalId: '100', playerName: 'Chief 0', teamExternalId: CHIEFS_FEED_ID, stats: [] }]);
    await sync.syncGames(league.id, EVENT_ID, gameIds);
    await expect(asJobUnit(() => settlement().settleContest(contest.id, { settleAt: FINAL_AT }))).resolves.toMatchObject({ completed: true });
    expect(await openFindings()).toEqual([]);
  });

  it('answers nothing for no Season slot or one unknown, the latest final read among a slot\'s Games, and a waited Game of a league with no feed with each provider\'s id for it', async () => {
    const stats = integrationOwners().events.gamePlayerStats;
    expect([await stats.findFinalBoxScoreAwaitedGames([]), await stats.findLatestFinalBoxScoreAt([]), await stats.findLatestFinalBoxScoreAt([randomUUID()])]).toEqual([[], null, null]);

    const { league, gameIds, seasonSlotId } = await weekPlayed();
    expect(await stats.findLatestFinalBoxScoreAt([seasonSlotId])).toBeNull();
    const later = new Date(FINAL_AT.getTime() + 20 * 60 * 1000);
    await getPrisma().sportEventRoundMatchGame.update({ where: { id: gameIds[0] }, data: { finalBoxScoreAt: new Date(FINAL_AT.getTime() + 5 * 60 * 1000) } });
    await getPrisma().sportEventRoundMatchGame.update({ where: { id: gameIds[1] }, data: { finalBoxScoreAt: later } });
    expect(await stats.findLatestFinalBoxScoreAt([seasonSlotId])).toEqual(later);

    await getPrisma().sportEventRoundMatchGame.update({ where: { id: gameIds[1] }, data: { finalBoxScoreAt: null } });
    await selectSyncProvider(getPrisma(), league.id, null);
    expect(await stats.findFinalBoxScoreAwaitedGames([seasonSlotId])).toEqual([{
      sportEventRoundMatchGameId: gameIds[1], sportEventId: expect.any(String), sportLeagueId: league.id, seasonSlotId, completedAt: FINAL_AT,
      providerIds: [{ sportLeagueProviderMappingId: expect.any(String), externalId: expect.any(String) }],
    }]);
  });

  it('reads the Games a contest waits on in the same statements for 2 Games as for 20', async () => {
    const stats = integrationOwners().events.gamePlayerStats;
    await expectSameStatementCount({
      seed: async (gameCount) => {
        const prefix = randomUUID().slice(0, 8);
        const week = await footballWeek(1, Array.from({ length: gameCount }, (_, index) => `${prefix}-${String(index)}`));
        const ids = week.games.map((game) => game.id);
        await getPrisma().sportEventRoundMatchGame.updateMany({ where: { id: { in: ids } }, data: { status: 'COMPLETED', completedAt: FINAL_AT } });
        const { eventSlot } = await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: ids[0] }, select: { eventSlot: { select: { sportLeagueSeasonCompetitionSlotId: true } } } });
        return eventSlot.sportLeagueSeasonCompetitionSlotId;
      },
      call: (seasonSlotId) => stats.findFinalBoxScoreAwaitedGames([seasonSlotId]),
      rowsShown: (rows) => rows.length,
    });
  });
});

const profileId = async (code: string) => (await getPrisma().platformScoringProfile.findUniqueOrThrow({ where: { code }, select: { id: true } })).id;

const scoreRows = (sportLeagueId: string) => getPrisma().sportEventRoundMatchGamePlayerScore.findMany({
  where: { sportLeagueId },
  select: { sportEventRoundMatchGameId: true, player: { select: { name: true } }, profile: { select: { code: true } }, value: true, updatedAt: true },
  orderBy: [{ sportEventRoundMatchGameId: 'asc' }, { player: { name: 'asc' } }, { profile: { code: 'asc' } }],
});

/** A Ravens player rostered in the league's Season, mapped from `externalId`. */
async function rosterRaven(sportLeagueId: string, externalId: string) {
  const prisma = getPrisma();
  const ravens = await prisma.sportLeagueParticipant.findFirstOrThrow({ where: { sportLeagueId, name: 'Ravens' }, select: { id: true } });
  const season = await prisma.sportLeagueSeason.findFirstOrThrow({ where: { sportLeagueId }, select: { id: true } });
  const position = await prisma.sportLeaguePosition.findFirstOrThrow({ where: { sportLeagueId }, select: { id: true } });
  const provider = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true } });
  const player = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId, name: 'Raven 0', participantType: ParticipantType.INDIVIDUAL } });
  await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId: player.id, sportLeagueId, participantType: ParticipantType.INDIVIDUAL, providerId: provider.id, externalId } });
  await prisma.sportLeagueSeasonTeamRosterPlayer.create({ data: { sportLeagueId, sportLeagueSeasonId: season.id, participantId: player.id, seasonTeamId: await seasonTeamIdOf(prisma, { sportLeagueId, sportLeagueSeasonId: season.id, participantId: ravens.id }), sportLeaguePositionId: position.id, lastSeenAt: new Date() } });
}

/** A league for the week's contest, with a squad's commissioner, as the contest's home. */
async function contestOnWeek(sportEventIds: readonly string[], status: ContestStatus, scoringProfileCode: string) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `SCORE${suffix.toUpperCase()}`, name: `Scores ${suffix}` } });
  const contest = await createContestRow(prisma, integrationAdapters().contests, {
    leagueId: league.id, sportEventIds, name: `Card ${suffix}`, status, contestType: ContestType.TIERED,
  });
  // The contest type that names a composite is #2030's; the fixture records one as it will.
  await prisma.contest.update({ where: { id: contest.id }, data: { platformScoringProfileId: await profileId(scoringProfileCode) } });
  return contest;
}

describe('a Game\'s player scores', () => {
  const service = () => calledVia(new GamePlayerScoreService({ now: () => new Date(), scores: integrationOwners().playerScores.gamePlayerScores, contests: integrationOwners().contests.playerPickContests, profiles: integrationOwners().profiles.platformScoringProfiles, stats: integrationOwners().events.gamePlayerStats, eventRows: integrationAdapters().sportEvents, eventResults: integrationEventResults() }), viaJobUnit);

  it('has a changed Game\'s player points written once its box score write commits, and queues no scoring job for them (#3118)', async () => {
    const { league, games } = await footballWeek(1);
    await getPrisma().sportLeague.update({ where: { id: league.id }, data: { platformScoringProfileId: await profileId('REDZONE') } });
    let receptions = 4;
    const { sync } = boxScoreSync(() => [{ providerGameId: '7001', playerExternalId: '100', playerName: null, teamExternalId: CHIEFS_FEED_ID, stats: [{ stat: SportStat.RECEPTIONS, value: receptions }] }]);
    const scoringJobs = () => getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.SCORE_GAME_PLAYERS }, select: { payload: true } })
      .then((jobs) => jobs.filter((job) => (job.payload as { sportLeagueId?: string }).sportLeagueId === league.id));

    await sync.syncGames(league.id, EVENT_ID, games.map((game) => game.id));
    expect((await scoreRows(league.id)).map((row) => [row.sportEventRoundMatchGameId, row.player.name, row.profile.code, row.value])).toEqual([[games[0].id, 'Chief 0', 'REDZONE', 4]]);

    receptions = 6;
    await sync.syncGames(league.id, EVENT_ID, games.map((game) => game.id));
    expect((await scoreRows(league.id)).map((row) => row.value)).toEqual([6]);
    expect(await scoringJobs()).toEqual([]);
  });

  it('writes neither the stat rows nor their points when the scoring in the box score write\'s unit of work fails', async () => {
    const { league, games } = await footballWeek(1);
    await getPrisma().sportLeague.update({ where: { id: league.id }, data: { platformScoringProfileId: await profileId('REDZONE') } });
    const { sync } = boxScoreSync(() => [{ providerGameId: '7001', playerExternalId: '100', playerName: null, teamExternalId: CHIEFS_FEED_ID, stats: [{ stat: SportStat.RECEPTIONS, value: 4 }] }]);

    await expect(whileTableRefuses(getPrisma(), 'sport_event_round_match_game_player_scores', 'INSERT', () => sync.syncGames(league.id, EVENT_ID, games.map((game) => game.id)))).rejects.toThrow();

    expect(await statRows(league.id)).toEqual([]);
    expect(await scoreRows(league.id)).toEqual([]);
  });

  it('scores each player under the league\'s composite and each composite a running contest on the Game names, and under no other', async () => {
    const { league, games } = await footballWeek(2);
    await getPrisma().sportLeague.update({ where: { id: league.id }, data: { platformScoringProfileId: await profileId('REDZONE') } });
    const event = await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: games[0].id }, select: { sportEventId: true } });
    await contestOnWeek([event.sportEventId], ContestStatus.OPEN, 'HAT_TRICK');
    await contestOnWeek([event.sportEventId], ContestStatus.COMPLETED, 'POWER_PLAY');
    const { sync } = boxScoreSync(() => [
      { providerGameId: '7001', playerExternalId: '100', playerName: null, teamExternalId: CHIEFS_FEED_ID, stats: [{ stat: SportStat.PASSING_YARDS, value: 290 }, { stat: SportStat.PASSING_TOUCHDOWNS, value: 2 }] },
      { providerGameId: '7001', playerExternalId: '101', playerName: null, teamExternalId: CHIEFS_FEED_ID, stats: [{ stat: SportStat.RECEPTIONS, value: 5 }] },
    ]);
    await sync.syncGames(league.id, EVENT_ID, games.map((game) => game.id));

    expect((await scoreRows(league.id)).map((row) => [row.player.name, row.profile.code, row.value])).toEqual([
      ['Chief 0', 'HAT_TRICK', 0],
      ['Chief 0', 'REDZONE', 41],
      ['Chief 1', 'HAT_TRICK', 0],
      ['Chief 1', 'REDZONE', 5],
    ]);
  });

  describe('SCORE_GAME_PLAYERS job', () => {
    it('[run-twice] a scoring of a Game moves its event\'s results version once, and a second scoring of the same Games writes no score row, marks no Game final again, queues nothing more and moves no version', async () => {
      const { league, games } = await footballWeek(1);
      await getPrisma().sportLeague.update({ where: { id: league.id }, data: { platformScoringProfileId: await profileId('REDZONE') } });
      const { sync } = boxScoreSync(() => [
        { providerGameId: '7001', playerExternalId: '100', playerName: null, teamExternalId: CHIEFS_FEED_ID, stats: [{ stat: SportStat.PASSING_YARDS, value: 290 }, { stat: SportStat.PASSING_TOUCHDOWNS, value: 2 }] },
      ]);
      await sync.syncGames(league.id, EVENT_ID, [games[0].id]);
      const scoring = calledVia(new GamePlayerScoreService({ now: () => new Date(),
        scores: integrationOwners().playerScores.gamePlayerScores, contests: integrationOwners().contests.playerPickContests, profiles: integrationOwners().profiles.platformScoringProfiles,
        stats: integrationOwners().events.gamePlayerStats,
        eventRows: integrationAdapters().sportEvents,
        eventResults: integrationEventResults(),
      }), viaJobUnit);
      const payload = { sportLeagueId: league.id, sportEventRoundMatchGameIds: [games[0].id], finalBoxScoreGameIds: [games[0].id] };

      const { sportEventId } = await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: games[0].id }, select: { sportEventId: true } });
      const moved = await resultsVersionsSince([sportEventId]);

      await expect(scoring.scoreGames(payload)).resolves.toEqual({ gamesScored: 1, rowsWritten: 1 });
      expect((await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: games[0].id }, select: { finalBoxScoreAt: true } })).finalBoxScoreAt).toEqual(expect.any(Date));
      // The scores written are a new version of the event's results (#3113); the second run's none.
      await expect(moved()).resolves.toEqual([1]);

      await expect(expectSecondRunWritesNothing(() => scoring.scoreGames(payload))).resolves.toMatchObject({ rowsWritten: 0 });
      await expect(moved()).resolves.toEqual([1]);
    });
  });

  it('rewrites only the scored Game\'s rows when its box score changes, keeping every other Game\'s', async () => {
    const { league, games } = await footballWeek(1);
    await getPrisma().sportLeague.update({ where: { id: league.id }, data: { platformScoringProfileId: await profileId('REDZONE') } });
    await rosterRaven(league.id, '200');
    let receptions = 3;
    const { sync } = boxScoreSync(() => [
      { providerGameId: '7001', playerExternalId: '100', playerName: null, teamExternalId: CHIEFS_FEED_ID, stats: [{ stat: SportStat.RECEPTIONS, value: receptions }] },
      { providerGameId: '7002', playerExternalId: '200', playerName: null, teamExternalId: RAVENS_FEED_ID, stats: [{ stat: SportStat.RECEPTIONS, value: 7 }] },
    ]);
    await sync.syncGames(league.id, EVENT_ID, games.map((game) => game.id));
    const before = await scoreRows(league.id);

    receptions = 9;
    await sync.syncGames(league.id, EVENT_ID, games.map((game) => game.id));
    const after = await scoreRows(league.id);

    expect(after).toHaveLength(2);
    expect(after.map((row) => [row.sportEventRoundMatchGameId, row.value])).toEqual(
      before.map((row) => [row.sportEventRoundMatchGameId, row.sportEventRoundMatchGameId === games[0].id ? 9 : row.value]),
    );
    const untouched = (rows: typeof before) => rows.filter((row) => row.sportEventRoundMatchGameId !== games[0].id).map((row) => row.updatedAt.getTime());
    expect(untouched(after)).toEqual(untouched(before));
  });

  it('scores nothing for a league with no composite and no running contest naming one', async () => {
    const { league, games } = await footballWeek(1);
    const { sync } = boxScoreSync(() => [{ providerGameId: '7001', playerExternalId: '100', playerName: null, teamExternalId: CHIEFS_FEED_ID, stats: [{ stat: SportStat.RECEPTIONS, value: 4 }] }]);
    await sync.syncGames(league.id, EVENT_ID, games.map((game) => game.id));

    expect(await service().scoreGames({ sportLeagueId: league.id, sportEventRoundMatchGameIds: games.map((game) => game.id) })).toEqual({ gamesScored: 0, rowsWritten: 0 });
    expect(await scoreRows(league.id)).toEqual([]);
  });

  it('writes a week\'s box scores and scores them under two composites in the same statements for 2 Games as for 20', async () => {
    await expectSameStatementCount({
      seed: async (gameCount) => {
        const prefix = randomUUID().slice(0, 8);
        const gameIds = Array.from({ length: gameCount }, (_, index) => `${prefix}-${String(index)}`);
        const week = await footballWeek(3, gameIds);
        await getPrisma().sportLeague.update({ where: { id: week.league.id }, data: { platformScoringProfileId: await profileId('REDZONE') } });
        const event = await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: week.games[0].id }, select: { sportEventId: true } });
        await contestOnWeek([event.sportEventId], ContestStatus.OPEN, 'HAT_TRICK');
        const lines = gameIds.filter((_, index) => index % 2 === 0).flatMap((providerGameId) => week.roster.map((_, index): ProviderPlayerGameStats => (
          { providerGameId, playerExternalId: String(100 + index), playerName: null, teamExternalId: CHIEFS_FEED_ID, stats: [{ stat: SportStat.RECEPTIONS, value: index + 1 }, { stat: SportStat.RUSHING_YARDS, value: 40 }] }
        )));
        return { ...week, lines };
      },
      call: async ({ league, games, lines }) => {
        await boxScoreSync(() => lines).sync.syncGames(league.id, EVENT_ID, games.map((game) => game.id));
        return scoreRows(league.id);
      },
      rowsShown: (rows) => rows.length,
    });
  });
});


// A Clutch Card ranks each picked player by their stored Game scores summed under its own
// composite (#2030): one read for the whole field, however many players it names.
describe('a contest\'s composite totals', () => {
  const service = () => calledVia(new GamePlayerScoreService({ now: () => new Date(), scores: integrationOwners().playerScores.gamePlayerScores, contests: integrationOwners().contests.playerPickContests, profiles: integrationOwners().profiles.platformScoringProfiles, stats: integrationOwners().events.gamePlayerStats, eventRows: integrationAdapters().sportEvents, eventResults: integrationEventResults() }), viaJobUnit);

  /** Chief 0 catches 5 passes in Game 7001 and 3 in Game 7003, both Chiefs at the Bills; Chief 1 plays in neither. */
  async function scoredWeek() {
    const week = await footballWeek(2, ['7001', '7002', '7003']);
    const { sportEventId } = await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: week.games[0].id }, select: { sportEventId: true } });
    const redzone = await contestOnWeek([sportEventId], ContestStatus.OPEN, 'REDZONE');
    const hatTrick = await contestOnWeek([sportEventId], ContestStatus.OPEN, 'HAT_TRICK');
    const { sync } = boxScoreSync(() => [
      { providerGameId: '7001', playerExternalId: '100', playerName: null, teamExternalId: CHIEFS_FEED_ID, stats: [{ stat: SportStat.RECEIVING_YARDS, value: 45 }, { stat: SportStat.RECEPTIONS, value: 5 }] },
      { providerGameId: '7003', playerExternalId: '100', playerName: null, teamExternalId: CHIEFS_FEED_ID, stats: [{ stat: SportStat.RECEPTIONS, value: 3 }] },
    ]);
    await sync.syncGames(week.league.id, EVENT_ID, week.games.map((game) => game.id));
    return { ...week, sportEventId, redzone, hatTrick };
  }

  it('sums each player\'s Game scores under the contest\'s own composite with the Games counted and the stats it weights over the same Games in its order, and leaves out a player no Game scored and a stat it does not weight', async () => {
    const { roster, sportEventId, redzone, hatTrick } = await scoredWeek();
    const repository = integrationAdapters().compositeTotals;
    const participantIds = roster.map((player) => player.id);

    const totals = await repository.findCompositeTotals({ contestId: redzone.id, sportEventId, participantIds });
    // Redzone: 1 a reception and 1 per 10 receiving yards, listed receptions first. 5 + 4 and 3.
    expect(totals).toEqual([{
      participantId: roster[0].id,
      total: 12,
      gameCount: 2,
      asOf: expect.any(Date),
      stats: [
        { weight: { stat: SportStat.RECEPTIONS, points: 1, perUnits: 1 }, value: 8 },
        { weight: { stat: SportStat.RECEIVING_YARDS, points: 1, perUnits: 10 }, value: 45 },
      ],
    }]);
    // Hat Trick weights no football stat, so the same box scores give it no line.
    expect((await repository.findCompositeTotals({ contestId: hatTrick.id, sportEventId, participantIds })).map((total) => [total.total, total.gameCount, total.stats])).toEqual([[0, 2, []]]);
  });

  it('reads no total for no players, an unknown contest, or another event', async () => {
    const { roster, sportEventId, redzone } = await scoredWeek();
    const repository = integrationAdapters().compositeTotals;

    await expect(repository.findCompositeTotals({ contestId: redzone.id, sportEventId, participantIds: [] })).resolves.toEqual([]);
    await expect(repository.findCompositeTotals({ contestId: randomUUID(), sportEventId, participantIds: [roster[0].id] })).resolves.toEqual([]);
    await expect(repository.findCompositeTotals({ contestId: redzone.id, sportEventId: randomUUID(), participantIds: [roster[0].id] })).resolves.toEqual([]);
  });

  it('reads a contest\'s totals in the same statements for 2 players as for 20', async () => {
    await expectSameStatementCount({
      seed: async (players) => {
        const week = await footballWeek(players, [`${randomUUID().slice(0, 8)}-0`]);
        const providerGameId = await getPrisma().sportEventRoundMatchGameProviderMapping.findFirstOrThrow({ where: { sportEventRoundMatchGameId: week.games[0].id }, select: { externalId: true } })
          .then((mapping) => mapping.externalId);
        const { sportEventId } = await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: week.games[0].id }, select: { sportEventId: true } });
        const contest = await contestOnWeek([sportEventId], ContestStatus.OPEN, 'REDZONE');
        const lines = week.roster.map((_, index): ProviderPlayerGameStats => (
          { providerGameId, playerExternalId: String(100 + index), playerName: null, teamExternalId: CHIEFS_FEED_ID, stats: [{ stat: SportStat.RECEPTIONS, value: index + 1 }] }
        ));
        await boxScoreSync(() => lines).sync.syncGames(week.league.id, EVENT_ID, week.games.map((game) => game.id));
        await service().scoreGames({ sportLeagueId: week.league.id, sportEventRoundMatchGameIds: week.games.map((game) => game.id) });
        return { contestId: contest.id, sportEventId, participantIds: week.roster.map((player) => player.id) };
      },
      call: (input) => integrationAdapters().compositeTotals.findCompositeTotals(input),
      rowsShown: (totals) => totals.length,
    });
  });
});

describe('the player score reads and writes with nothing to do', () => {
  it('reads no Game and no weights for no ids or an unknown Game, and writes nothing for a Game no composite scores', async () => {
    const repository = integrationOwners().playerScores.gamePlayerScores;
    const unknownGameId = randomUUID();

    const stats = integrationOwners().events.gamePlayerStats;
    await expect(stats.findGamesToScore([])).resolves.toEqual([]);
    await expect(stats.findGamesToScore([unknownGameId])).resolves.toEqual([]);
    await expect(integrationOwners().profiles.platformScoringProfiles.findWeights([])).resolves.toEqual(new Map());
    await repository.replaceGameScores({ sportLeagueId: randomUUID(), games: [{ sportEventRoundMatchGameId: unknownGameId, platformScoringProfileIds: [] }], rows: [] });

    await expect(getPrisma().sportEventRoundMatchGamePlayerScore.count({ where: { sportEventRoundMatchGameId: unknownGameId } })).resolves.toBe(0);
  });

  it('answers false and writes nothing when a scoring alongside already wrote a row it would write', async () => {
    const { league, games, roster } = await footballWeek(1);
    const repository = integrationOwners().playerScores.gamePlayerScores;
    const [redzone, hatTrick] = [await profileId('REDZONE'), await profileId('HAT_TRICK')];
    const row = (platformScoringProfileId: string, value: number) => ({
      sportEventRoundMatchId: games[0].sportEventRoundMatchId, sportEventRoundMatchGameId: games[0].id, participantId: roster[0].id, platformScoringProfileId, value,
    });
    // The other scoring's REDZONE row, which this write's delete (of HAT_TRICK only) does not see.
    await asWriteRoute(() => expect(repository.replaceGameScores({ sportLeagueId: league.id, games: [{ sportEventRoundMatchGameId: games[0].id, platformScoringProfileIds: [redzone] }], rows: [row(redzone, 5)] })).resolves.toBe(true));

    await expect(asWriteRoute(() => repository.replaceGameScores({
      sportLeagueId: league.id, games: [{ sportEventRoundMatchGameId: games[0].id, platformScoringProfileIds: [hatTrick] }], rows: [row(hatTrick, 1), row(redzone, 9)]
    }))).resolves.toBe(false);

    expect((await scoreRows(league.id)).map((score) => [score.profile.code, score.value])).toEqual([['REDZONE', 5]]);
  });

  it('reads back the rows each Game holds under the profiles named for it, and leaves out another profile\'s rows on the same Game and another Game\'s rows', async () => {
    const { league, games, roster } = await footballWeek(1);
    const [first, second] = [games[0], games[1]];
    const repository = integrationOwners().playerScores.gamePlayerScores;
    const [redzone, hatTrick] = [await profileId('REDZONE'), await profileId('HAT_TRICK')];
    const row = (game: typeof first, platformScoringProfileId: string, value: number) => ({
      sportEventRoundMatchId: game.sportEventRoundMatchId, sportEventRoundMatchGameId: game.id, participantId: roster[0].id, platformScoringProfileId, value,
    });
    await asWriteRoute(() => repository.replaceGameScores({
      sportLeagueId: league.id,
      games: [{ sportEventRoundMatchGameId: first.id, platformScoringProfileIds: [redzone, hatTrick] }, { sportEventRoundMatchGameId: second.id, platformScoringProfileIds: [redzone] }],
      rows: [row(first, redzone, 5), row(first, hatTrick, 1), row(second, redzone, 7)],
    }));

    await expect(repository.findGameScores([{ sportEventRoundMatchGameId: first.id, platformScoringProfileIds: [redzone] }])).resolves.toEqual([row(first, redzone, 5)]);
    await expect(repository.findGameScores([{ sportEventRoundMatchGameId: first.id, platformScoringProfileIds: [] }])).resolves.toEqual([]);
  });
});

describe('SYNC_EVENT_BOX_SCORES job', () => {
  const FINAL_AT = new Date(Date.now() - 3 * 60 * 60_000);
  const passing = (yards: number): ProviderPlayerGameStats => ({
    providerGameId: '7001', playerExternalId: '100', playerName: 'Chief 0', teamExternalId: CHIEFS_FEED_ID, stats: [{ stat: SportStat.PASSING_YARDS, value: yards }],
  });
  const receiving: ProviderPlayerGameStats = {
    providerGameId: '7003', playerExternalId: '101', playerName: 'Chief 1', teamExternalId: CHIEFS_FEED_ID, stats: [{ stat: SportStat.RECEPTIONS, value: 4 }],
  };

  /**
   * A football week whose three Games are final (the Chiefs play in 7001 and 7003), and the box
   * score job over them, reading whatever `lines` answers.
   */
  async function finalWeek(lines: () => ProviderPlayerGameStats[], failedRows: () => FailedSyncRow[] = () => []) {
    const week = await footballWeek(2, ['7001', '7002', '7003']);
    const gameIds = week.games.map((game) => game.id);
    await getPrisma().sportEventRoundMatchGame.updateMany({ where: { id: { in: gameIds } }, data: { status: 'COMPLETED', completedAt: FINAL_AT } });
    const { sportEventId } = await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: gameIds[0] }, select: { sportEventId: true } });
    const appPrisma = getAppPrisma();
    const findings = integrationSyncFindings(appPrisma);
    const domainEvents = testDomainEvents({ queue: integrationBackgroundJobs(appPrisma).queue });
    const runLedger = new ProviderSyncRunLedger(integrationOwners(appPrisma).ingestion.providerSyncRuns, syncWriteDispositionDefinitions, () => new Date(), undefined, findings);
    const sync = calledVia(new EventBoxScoreSync({
      sportLeagues: integrationAdapters(appPrisma).sportLeagueSyncs,
      boxScores: calledVia(new GameBoxScoreSync({
        mappings: integrationAdapters().participantProviderMappings, playerPickContests: integrationAdapters().playerPickContests,
        years: integrationAdapters().championshipYears,
        overrides: integrationAdapters(getAppPrisma()).adminOverrides,
        now: () => new Date(),
        sportLeagues: integrationAdapters(appPrisma).sportLeagueSyncs,
        sportEvents: eventsReadBy(EVENT_READ_ID),
        boxScoreSource: { listBoxScores: async () => ({ ...allRead(lines()), failedRows: failedRows() }) },
        stats: integrationOwners(appPrisma).events.gamePlayerStats,
        findings,
        ...integrationBoxScoreScoring(appPrisma, domainEvents),
      }), viaJobHandler),
      runLedger,
      runMarks: new FetchingJobRunMarks(runLedger, new PrismaUnitOfWork(appPrisma, JOB_UNIT_OF_WORK)),
    }), viaJobHandler);
    const payload = { sportLeagueId: week.league.id, sportEventId, sportEventRoundMatchGameIds: gameIds };
    // As the runner runs it: the fetch with no unit of work open, then its write in the job's unit of work.
    const jobUnit = new PrismaUnitOfWork(appPrisma, JOB_UNIT_OF_WORK);
    const run = async (betweenFetchAndWrite: () => Promise<unknown> = async () => undefined) => {
      const write = await sync.fetch(payload, { jobId: randomUUID(), attempt: 1, trigger: JobTrigger.SCHEDULE });
      await betweenFetchAndWrite();
      return jobUnit.run(() => viaJobHandler(write));
    };
    return { ...week, gameIds, sportEventId, run };
  }

  const statCount = (sportLeagueId: string) => getPrisma().sportEventRoundMatchGamePlayerStat.count({ where: { sportLeagueId } });
  /** The Games marked as having had their final box score read, which the read's scoring marks in its unit of work (#2670, #3118). */
  const markedFinal = async (gameIds: readonly string[]) => (await getPrisma().sportEventRoundMatchGame.findMany({ where: { id: { in: [...gameIds] }, finalBoxScoreAt: { not: null } }, select: { id: true } }))
    .map((game) => game.id).sort();

  it('writes the box scores it can read beside one that could not be, whose Game stays unread: a FAILED row on a run completed with item errors, and one SYNC_ROWS_FAILED the next clean read resolves (#4494)', async () => {
    const unread: FailedSyncRow = { disposition: SyncWriteDisposition.FAILED, failureReason: SyncRowFailureReason.UNREADABLE, entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME, externalId: '7003', error: 'stats: expected array', providerCode: ProviderCode.BALLDONTLIE };
    let lines = [passing(291)];
    let failedRows = [unread];
    const { league, gameIds, sportEventId, run } = await finalWeek(() => lines, () => failedRows);
    const findings = async () => (await getPrisma().providerSyncFinding.findMany({ where: { sportEventId, kind: ProviderSyncFindingKind.SYNC_ROWS_FAILED }, select: { status: true, reasonCount: true } })).map(({ status, reasonCount }) => [status, reasonCount]);

    await run();

    await expect(statCount(league.id)).resolves.toBe(1);
    expect(await markedFinal(gameIds)).toEqual([gameIds[0]]);
    const syncRun = await getPrisma().providerSyncRun.findFirstOrThrow({ where: { sportEventId, kind: 'BOX_SCORES' }, select: { status: true, errorCount: true, detailsJson: true } });
    expect(syncRun).toMatchObject({ status: 'COMPLETED_WITH_ITEM_ERRORS', errorCount: 1, detailsJson: { writeDiagnostics: { rows: expect.arrayContaining([expect.objectContaining(unread)]) } } });
    expect(await findings()).toEqual([[ProviderSyncFindingStatus.OPEN, 1]]);

    lines = [passing(291), receiving];
    failedRows = [];
    await run();

    expect(await markedFinal(gameIds)).toEqual([gameIds[0], gameIds[2]].sort());
    expect(await findings()).toEqual([[ProviderSyncFindingStatus.RESOLVED, 1]]);
  });

  it('marks a Game that went final between the job\'s fetch and its write as read after its final, since the write reads the Games again', async () => {
    const { gameIds, run } = await finalWeek(() => [passing(291), receiving]);
    const read = [gameIds[0], gameIds[2]].sort();
    await getPrisma().sportEventRoundMatchGame.updateMany({ where: { id: { in: gameIds } }, data: { status: 'IN_PROGRESS', completedAt: null } });

    await run(() => getPrisma().sportEventRoundMatchGame.updateMany({ where: { id: { in: gameIds } }, data: { status: 'COMPLETED', completedAt: FINAL_AT } }));

    expect(await markedFinal(gameIds)).toEqual(read);
  });

  it('waits for the event\'s lock before the write reads its Games, so a Game fact another writer is changing is read as that writer leaves it', async () => {
    const { gameIds, sportEventId, run } = await finalWeek(() => [passing(291), receiving]);

    await expect(waitsBehind(getPrisma(), holdSportEventLock(getPrisma(), sportEventId), () => run())).resolves.toMatchObject({ changedCount: 2 });

    expect(await markedFinal(gameIds)).toEqual([gameIds[0], gameIds[2]].sort());
  });

  it('[run-twice] a second read of the same box scores rewrites no stat row and scores and marks nothing again', async () => {
    const { league, gameIds, run } = await finalWeek(() => [passing(291), receiving]);
    const read = [gameIds[0], gameIds[2]].sort();

    await expect(run()).resolves.toMatchObject({ changedCount: 2 });
    await expect(statCount(league.id)).resolves.toBe(2);
    expect(await markedFinal(gameIds)).toEqual(read);

    const second = await expectSecondRunWritesNothing(run, { addsOnly: SYNC_RUN_PER_TRY });
    expect(second).toMatchObject({ changedCount: 0, result: { written: { created: 0, updated: 0, deleted: 0 } } });
  });

  it('keeps no stat row and marks no Game read when the run cannot be marked COMPLETED, the job\'s last write, and leaves the run FAILED', async () => {
    const { league, gameIds, sportEventId, run } = await finalWeek(() => [passing(291), receiving]);

    await expect(whileTableRefuses(getPrisma(), 'provider_sync_runs', 'UPDATE', run, 'NEW.status = \'COMPLETED\'')).rejects.toThrow('test refuses UPDATE on provider_sync_runs');

    await expect(statCount(league.id)).resolves.toBe(0);
    expect(await markedFinal(gameIds)).toEqual([]);
    const runs = await getPrisma().providerSyncRun.findMany({ where: { sportEventId, kind: 'BOX_SCORES' }, select: { status: true } });
    expect(runs).toEqual([{ status: 'FAILED' }]);
  });

  it('writes nothing and leaves the run FAILED when the provider fails the read, before the job\'s unit of work opens', async () => {
    const { league, sportEventId, run } = await finalWeek(() => { throw new Error('the provider is down'); });

    await expect(run()).rejects.toThrow('the provider is down');

    await expect(statCount(league.id)).resolves.toBe(0);
    const runs = await getPrisma().providerSyncRun.findMany({ where: { sportEventId, kind: 'BOX_SCORES' }, select: { status: true } });
    expect(runs).toEqual([{ status: 'FAILED' }]);
  });

  it('[late-data] a box score that lands after its Games are final: the read before it writes and marks nothing, the read after writes each Game once and marks them read in its unit of work, and a third read writes nothing', async () => {
    let lines: ProviderPlayerGameStats[] = [];
    const { league, gameIds, run } = await finalWeek(() => lines);
    const read = [gameIds[0], gameIds[2]].sort();

    await expect(run()).resolves.toMatchObject({ changedCount: 0 });
    await expect(statCount(league.id)).resolves.toBe(0);
    expect(await markedFinal(gameIds)).toEqual([]);

    lines = [passing(291), receiving];
    await expect(run()).resolves.toMatchObject({ changedCount: 2 });
    await expect(statCount(league.id)).resolves.toBe(2);
    expect(await markedFinal(gameIds)).toEqual(read);

    await expectSecondRunWritesNothing(run, { addsOnly: SYNC_RUN_PER_TRY });
  });
});

/**
 * The most statements a stat list's entry on a real event sends (#3284), however many stats it
 * names: a ceiling (testing-rules §9B). 38 since main read every event with its includes joined
 * (was 52); 37 once its unit remembered the event's lock, taken by the entry and again by its writer (#3731);
 * 38 with whether the event's championship year still takes a change (#4017).
 */
const STAT_LIST_ENTRY_CEILING = 38;

describe('a player\'s box score stat a root admin enters on a real event (#3284)', () => {
  /** A real week with one Chiefs player whose first read sends 3 touchdowns and 291 yards, a root admin, and the entry and removal routes. */
  async function enteredWeek() {
    const week = await footballWeek(1);
    const [player] = week.roster;
    const [game] = week.games;
    let feed: Array<{ stat: SportStat; value: number }> = [{ stat: SportStat.PASSING_TOUCHDOWNS, value: 3 }, { stat: SportStat.PASSING_YARDS, value: 291 }];
    const { sync, findings } = boxScoreSync(() => [{ providerGameId: '7001', playerExternalId: '100', playerName: 'Chief 0', teamExternalId: CHIEFS_FEED_ID, stats: feed }]);
    const read = async (stats: typeof feed) => { feed = stats; await sync.syncGames(week.league.id, week.event.id, week.games.map((each) => each.id)); };
    await read(feed);
    const admin = await createTestUser({ isRootAdmin: true });
    const enter = (stats: ReadonlyArray<{ stat: SportStat; value: number }>, note: string | null = 'The league\'s official stat correction.') => getApp().inject({
      method: 'PUT', url: `/api/v1/events/${week.event.id}/games/${game.id}/players/${player.id}/stats`, headers: admin.headers, payload: { stats, note },
    });
    const remove = (overrideId: string) => getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${overrideId}/removal`, headers: { authorization: `Bearer ${admin.accessToken}` } });
    const overrides = () => getPrisma().adminOverride.findMany({
      where: { playerStat: { sportLeagueId: week.league.id } },
      select: { id: true, kind: true, status: true, closeReason: true, playerStat: { select: { stat: true } } },
      orderBy: { enteredAt: 'asc' },
    });
    const values = async () => (await statRows(week.league.id)).map((row) => `${row.stat}=${String(row.value)}`).sort();
    return { ...week, game, player, read, enter, remove, overrides, values, findings };
  }

  it('keeps the corrected touchdowns across a read that still sends the wrong count while the player\'s yards follow the feed, then closes the correction as agreed once the feed sends it', async () => {
    const { read, enter, overrides, values, findings } = await enteredWeek();

    const entered = await enter([{ stat: SportStat.PASSING_TOUCHDOWNS, value: 4 }]);
    expect(entered.statusCode).toBe(200);
    expect(entered.json()).toMatchObject({ stats: [{ stat: SportStat.PASSING_TOUCHDOWNS, value: 4 }, { stat: SportStat.PASSING_YARDS, value: 291 }], entry: { automaticResettle: null } });
    await read([{ stat: SportStat.PASSING_TOUCHDOWNS, value: 3 }, { stat: SportStat.PASSING_YARDS, value: 305 }]);

    expect(await values()).toEqual(['PASSING_TOUCHDOWNS=4', 'PASSING_YARDS=305']);
    const [held] = await overrides();
    expect(held).toMatchObject({ kind: AdminOverrideKind.CORRECTION, status: AdminOverrideStatus.OPEN, playerStat: { stat: SportStat.PASSING_TOUCHDOWNS } });
    expect(findings.raiseOverrideFlags).toHaveBeenLastCalledWith(expect.objectContaining({ flags: [{ overrideId: held.id, flag: 'FEED_DISAGREES_WITH_OVERRIDE' }] }));

    await read([{ stat: SportStat.PASSING_TOUCHDOWNS, value: 4 }, { stat: SportStat.PASSING_YARDS, value: 305 }]);

    expect(await overrides()).toEqual([expect.objectContaining({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_AGREED })]);
    expect(await values()).toEqual(['PASSING_TOUCHDOWNS=4', 'PASSING_YARDS=305']);
  });

  it('gives the event its new results version with a root admin\'s stat, and none for a read that sends the feed\'s stats again as stored (#3113)', async () => {
    const { league, event, read, enter } = await enteredWeek();
    // The league's contests score players by a profile, so the stats are results its Games' scores are worked from.
    await getPrisma().sportLeague.update({ where: { id: league.id }, data: { platformScoringProfileId: await profileId('REDZONE') } });
    await read([{ stat: SportStat.PASSING_TOUCHDOWNS, value: 3 }, { stat: SportStat.PASSING_YARDS, value: 291 }]);
    const moved = await resultsVersionsSince([event.id]);

    expect((await enter([{ stat: SportStat.PASSING_TOUCHDOWNS, value: 4 }])).statusCode).toBe(200);
    const [afterEntry] = await moved();
    expect(afterEntry).toBeGreaterThan(0);
    // The feed's count again: the correction holds it out, and the yards are as stored.
    await read([{ stat: SportStat.PASSING_TOUCHDOWNS, value: 3 }, { stat: SportStat.PASSING_YARDS, value: 291 }]);

    await expect(moved()).resolves.toEqual([afterEntry]);
  });

  it('fills a stat the feed never sent, on the side the player\'s rows are on, and writes the feed\'s value over it once the feed sends one', async () => {
    const { read, enter, overrides, values } = await enteredWeek();

    expect((await enter([{ stat: SportStat.RECEPTIONS, value: 2 }])).statusCode).toBe(200);
    expect(await overrides()).toEqual([expect.objectContaining({ kind: AdminOverrideKind.FILL, status: AdminOverrideStatus.OPEN })]);
    await read([{ stat: SportStat.PASSING_TOUCHDOWNS, value: 3 }, { stat: SportStat.PASSING_YARDS, value: 291 }, { stat: SportStat.RECEPTIONS, value: 1 }]);

    expect(await values()).toEqual(['PASSING_TOUCHDOWNS=3', 'PASSING_YARDS=291', 'RECEPTIONS=1']);
    expect(await overrides()).toEqual([expect.objectContaining({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_STATED })]);
  });

  it('writes the feed\'s value a removed correction held out, as the feed\'s, and closes the correction as released', async () => {
    const { read, enter, remove, overrides, values } = await enteredWeek();
    expect((await enter([{ stat: SportStat.PASSING_TOUCHDOWNS, value: 4 }])).statusCode).toBe(200);
    await read([{ stat: SportStat.PASSING_TOUCHDOWNS, value: 3 }, { stat: SportStat.PASSING_YARDS, value: 291 }]);
    const [{ id }] = await overrides();

    const removed = await remove(id);

    expect(removed.statusCode).toBe(200);
    expect(await values()).toEqual(['PASSING_TOUCHDOWNS=3', 'PASSING_YARDS=291']);
    expect(await overrides()).toEqual([expect.objectContaining({ id, status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.RELEASED_BY_ADMIN })]);
  });

  it('[late-data] empties a removed fill\'s stat and keeps its row, closing the fill as released and still read in its history, scoring the player as before the fill, and writes the feed\'s later value into the same row', async () => {
    const { league, read, enter, remove, overrides, values } = await enteredWeek();
    // The league's profile weights receptions, so the fill moves the player's score.
    await getPrisma().sportLeague.update({ where: { id: league.id }, data: { platformScoringProfileId: await profileId('REDZONE') } });
    await read([{ stat: SportStat.PASSING_TOUCHDOWNS, value: 3 }, { stat: SportStat.PASSING_YARDS, value: 291 }]);
    const scores = async () => (await scoreRows(league.id)).map((row) => `${row.profile.code}=${String(row.value)}`).sort();
    expect((await enter([{ stat: SportStat.RECEPTIONS, value: 2 }])).statusCode).toBe(200);
    // 3 touchdowns at 6 and 291 yards at 1 per 10 are 47; the 2 receptions filled at 1 each make 49.
    expect(await scores()).toEqual(['REDZONE=49']);
    const filled = await getPrisma().sportEventRoundMatchGamePlayerStat.findFirstOrThrow({ where: { sportLeagueId: league.id, stat: SportStat.RECEPTIONS }, select: { id: true } });
    const [{ id }] = await overrides();

    const removed = await remove(id);

    expect(removed.statusCode).toBe(200);
    expect(await values()).toEqual(['PASSING_TOUCHDOWNS=3', 'PASSING_YARDS=291', 'RECEPTIONS=null']);
    expect(await overrides()).toEqual([expect.objectContaining({ id, kind: AdminOverrideKind.FILL, status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, playerStat: { stat: SportStat.RECEPTIONS } })]);
    expect(await scores()).toEqual(['REDZONE=47']);

    await read([{ stat: SportStat.PASSING_TOUCHDOWNS, value: 3 }, { stat: SportStat.PASSING_YARDS, value: 291 }, { stat: SportStat.RECEPTIONS, value: 1 }]);

    await expect(getPrisma().sportEventRoundMatchGamePlayerStat.findMany({ where: { sportLeagueId: league.id, stat: SportStat.RECEPTIONS }, select: { id: true, value: true } })).resolves.toEqual([{ id: filled.id, value: 1 }]);
    expect(await overrides()).toEqual([expect.objectContaining({ id, status: AdminOverrideStatus.CLOSED })]);
  });

  it('[leaves-others] PrismaAdminOverrideRepository.deleteOfParticipant removes a player\'s overrides, of their own facts and of their box score stats, closed or open, and leaves another player\'s', async () => {
    const { league, player, enter, overrides } = await enteredWeek();
    expect((await enter([{ stat: SportStat.PASSING_TOUCHDOWNS, value: 4 }])).statusCode).toBe(200);
    expect(await overrides()).toHaveLength(1);
    const other = await getPrisma().sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: 'Other Chief', participantType: ParticipantType.INDIVIDUAL } });
    const { enteredByUserId } = await getPrisma().adminOverride.findFirstOrThrow({ where: { playerStat: { sportLeagueId: league.id } }, select: { enteredByUserId: true } });
    const named = (participantId: string) => ({ fact: AdminOverrideFact.PARTICIPANT_NAME, kind: AdminOverrideKind.CORRECTION, participantId, enteredByUserId, enteredAt: new Date(), note: 'The league spells it so.' });
    await getPrisma().adminOverride.createMany({ data: [named(player.id), named(other.id)] });

    await asWriteRoute(() => integrationAdapters().adminOverrides.deleteOfParticipant(player.id));

    expect(await overrides()).toEqual([]);
    const left = await getPrisma().adminOverride.findMany({ where: { participantId: { in: [player.id, other.id] } }, select: { participantId: true } });
    expect(left).toEqual([{ participantId: other.id }]);
    await getPrisma().adminOverride.deleteMany({ where: { participantId: other.id } });
  });

  it('fills an emptied stat again in the same row, and empties a corrected stat the feed stops sending once the correction is removed, as no row is', async () => {
    const { league, read, enter, remove, overrides, values } = await enteredWeek();
    expect((await enter([{ stat: SportStat.RECEPTIONS, value: 2 }])).statusCode).toBe(200);
    const filled = await getPrisma().sportEventRoundMatchGamePlayerStat.findFirstOrThrow({ where: { sportLeagueId: league.id, stat: SportStat.RECEPTIONS }, select: { id: true } });
    const [fill] = await overrides();
    expect((await remove(fill.id)).statusCode).toBe(200);

    const again = await enter([{ stat: SportStat.RECEPTIONS, value: 3 }]);

    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ stats: [{ stat: SportStat.PASSING_TOUCHDOWNS, value: 3 }, { stat: SportStat.RECEPTIONS, value: 3 }, { stat: SportStat.PASSING_YARDS, value: 291 }] });
    await expect(getPrisma().sportEventRoundMatchGamePlayerStat.findMany({ where: { sportLeagueId: league.id, stat: SportStat.RECEPTIONS }, select: { id: true, value: true } })).resolves.toEqual([{ id: filled.id, value: 3 }]);
    expect((await overrides()).map((each) => each.status)).toEqual([AdminOverrideStatus.CLOSED, AdminOverrideStatus.OPEN]);

    expect((await enter([{ stat: SportStat.PASSING_YARDS, value: 300 }])).statusCode).toBe(200);
    const correction = (await overrides()).find((each) => each.playerStat?.stat === SportStat.PASSING_YARDS);
    expect((await remove(expectDefined(correction).id)).statusCode).toBe(200);
    await read([{ stat: SportStat.PASSING_TOUCHDOWNS, value: 3 }]);

    expect(await values()).toEqual(['PASSING_TOUCHDOWNS=3', 'PASSING_YARDS=null', 'RECEPTIONS=3']);
  });

  it('refuses stats without a note, the value the player already holds, and a player with no rows in the Game who is not a side of it, writing nothing', async () => {
    const { enter, overrides, values, event, game, roster, league } = await enteredWeek();
    const admin = await createTestUser({ isRootAdmin: true });
    const stranger = await getPrisma().sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: 'Free agent', participantType: ParticipantType.INDIVIDUAL } });

    const noNote = await enter([{ stat: SportStat.PASSING_TOUCHDOWNS, value: 4 }], null);
    const same = await enter([{ stat: SportStat.PASSING_TOUCHDOWNS, value: 3 }]);
    const notPlaced = await getApp().inject({ method: 'PUT', url: `/api/v1/events/${event.id}/games/${game.id}/players/${stranger.id}/stats`, headers: admin.headers, payload: { stats: [{ stat: SportStat.RECEPTIONS, value: 1 }], note: 'A catch.' } });

    expect([noNote.statusCode, noNote.json<{ error: { code: string } }>().error.code]).toEqual([422, 'ADMIN_OVERRIDE_NOTE_REQUIRED']);
    expect(refusedFieldOf(noNote.json<ErrorEnvelope>().error)).toBe('note');
    expect([same.statusCode, same.json<{ error: { code: string } }>().error.code]).toEqual([409, 'ADMIN_OVERRIDE_SAME_AS_FEED']);
    expect([notPlaced.statusCode, notPlaced.json<{ error: { code: string } }>().error.code]).toEqual([422, 'BOX_SCORE_PLAYER_NOT_IN_GAME']);
    expect(await overrides()).toEqual([]);
    expect(await values()).toEqual(['PASSING_TOUCHDOWNS=3', 'PASSING_YARDS=291']);
    expect(roster).toHaveLength(1);
  });

  it('[leaves-others] PrismaGamePlayerStatRepository.emptyStatValue empties one stat row and keeps it with its override, leaving the player\'s other stats in the Game', async () => {
    const { enter, overrides, values, game } = await enteredWeek();
    expect((await enter([{ stat: SportStat.RECEPTIONS, value: 2 }])).statusCode).toBe(200);
    const row = await getPrisma().sportEventRoundMatchGamePlayerStat.findFirstOrThrow({ where: { sportEventRoundMatchGameId: game.id, stat: SportStat.RECEPTIONS }, select: { id: true } });
    const before = await overrides();

    await getAppPrisma().$transaction(() => integrationOwners().events.gamePlayerStats.emptyStatValue({ sportEventRoundMatchGameId: game.id, statRowId: row.id }));

    expect(await values()).toEqual(['PASSING_TOUCHDOWNS=3', 'PASSING_YARDS=291', 'RECEPTIONS=null']);
    expect(await overrides()).toEqual(before);
  });

  it('deletes an event whose Game holds an emptied stat with its closed override, the overrides first', async () => {
    const { enter, remove, overrides, event } = await enteredWeek();
    expect((await enter([{ stat: SportStat.RECEPTIONS, value: 2 }])).statusCode).toBe(200);
    const [fill] = await overrides();
    expect((await remove(fill.id)).statusCode).toBe(200);

    await asWriteRoute(() => integrationAdapters(getAppPrisma()).sportEvents.delete(event.id, []));

    expect(await overrides()).toEqual([]);
    await expect(getPrisma().sportEvent.findUnique({ where: { id: event.id } })).resolves.toBeNull();
  });

  it('deletes an event whose Game holds a stat override, its overrides first', async () => {
    const { enter, overrides, event } = await enteredWeek();
    expect((await enter([{ stat: SportStat.PASSING_TOUCHDOWNS, value: 4 }])).statusCode).toBe(200);

    await asWriteRoute(() => integrationAdapters(getAppPrisma()).sportEvents.delete(event.id, []));

    expect(await overrides()).toEqual([]);
    await expect(getPrisma().sportEvent.findUnique({ where: { id: event.id } })).resolves.toBeNull();
  });

  it('enters a list of stats in at most a ceiling of statements, the same for 2 stats as for every stat the feed never sent: every stat\'s override is recorded in one call', async () => {
    const statementsOf = async (stats: readonly SportStat[]) => {
      const { enter } = await enteredWeek();
      const { result, statements } = await recordStatements(() => enter(stats.map((stat) => ({ stat, value: 1 }))));
      expect(result.statusCode).toBe(200);
      return statements.map((statement) => statement.sql);
    };
    const unsent = Object.values(SportStat).filter((stat) => stat !== SportStat.PASSING_TOUCHDOWNS && stat !== SportStat.PASSING_YARDS);

    const two = await statementsOf(unsent.slice(0, 2));
    const all = await statementsOf(unsent);

    expect(unsent.length).toBeGreaterThan(10);
    expect(two.length).toBeLessThanOrEqual(STAT_LIST_ENTRY_CEILING);
    expect(all.length).toBe(two.length);
  });
});

describe('a root admin\'s stats for one player in one Game, refused before any write', () => {
  it('refuses a stat named twice with 400 BAD_REQUEST, a Game of another event with 404 BOX_SCORE_GAME_NOT_FOUND, and a player of another league with 422 BOX_SCORE_PLAYER_NOT_IN_LEAGUE, writing no stat', async () => {
    const week = await footballWeek(1);
    const other = await footballWeek(1, ['7101', '7102']);
    const admin = await createTestUser({ isRootAdmin: true });
    const [game] = week.games;
    const [player] = week.roster;
    const enter = (gameId: string, participantId: string, stats: ReadonlyArray<{ stat: SportStat; value: number }>) => getApp().inject({
      method: 'PUT', url: `/api/v1/events/${week.event.id}/games/${gameId}/players/${participantId}/stats`, headers: admin.headers,
      payload: { stats, note: 'The official stat sheet differs from the feed.' },
    });
    const refusalOf = (response: Awaited<ReturnType<typeof enter>>) => [response.statusCode, response.json<{ error: { code: string } }>().error.code];

    expect(refusalOf(await enter(game.id, player.id, [{ stat: SportStat.RECEPTIONS, value: 4 }, { stat: SportStat.RECEPTIONS, value: 5 }]))).toEqual([400, 'BAD_REQUEST']);
    expect(refusalOf(await enter(expectDefined(other.games[0]).id, player.id, [{ stat: SportStat.RECEPTIONS, value: 4 }]))).toEqual([404, 'BOX_SCORE_GAME_NOT_FOUND']);
    expect(refusalOf(await enter(game.id, expectDefined(other.roster[0]).id, [{ stat: SportStat.RECEPTIONS, value: 4 }]))).toEqual([422, 'BOX_SCORE_PLAYER_NOT_IN_LEAGUE']);
    expect([...await statRows(week.league.id), ...await statRows(other.league.id)]).toEqual([]);
  });
});

describe('a golf round or a race result entered on a head-to-head event', () => {
  it('refuses a golfer\'s round and a runner\'s result on a football event with 422 EVENT_SCORING_FAMILY_MISMATCH, writing no result', async () => {
    const week = await footballWeek(0);
    const admin = await createTestUser({ isRootAdmin: true });
    const row = await getPrisma().sportEventParticipant.findFirstOrThrow({ where: { sportEventId: week.event.id }, select: { id: true } });
    const note = 'The official result differs from the feed.';
    const round = await getApp().inject({ method: 'PATCH', url: `/api/v1/events/${week.event.id}/rounds/1/golf-scores/${row.id}`, headers: admin.headers, payload: { strokes: 70, scoreToPar: -2, note } });
    const race = await getApp().inject({ method: 'PUT', url: `/api/v1/events/${week.event.id}/rounds/1/race-results/${row.id}`, headers: admin.headers, payload: { status: 'FINISHED', position: 1, note } });

    expect([round.statusCode, round.json<{ error: { code: string } }>().error.code]).toEqual([422, 'EVENT_SCORING_FAMILY_MISMATCH']);
    expect([race.statusCode, race.json<{ error: { code: string } }>().error.code]).toEqual([422, 'EVENT_SCORING_FAMILY_MISMATCH']);
    expect(await getPrisma().sportEventRoundMatchGameSideResult.count({ where: { sportEventRoundMatchId: { in: week.games.map((game) => game.sportEventRoundMatchId) }, OR: [{ score: { not: null } }, { position: { not: null } }, { scoreToPar: { not: null } }] } })).toBe(0);
  });
});
