import { expect, jest } from '@jest/globals';
import type { ContestService } from '../../../packages/core-api/src/modules/contests/service';
import { randomUUID } from 'node:crypto';
import {
  ContestEntryStatus,
  ContestStatus,
  HomeAway,
  PickEmMode,
  TiebreakerKind,
  ContestType,
  Sport,
  SportEventStatus,
  SeasonSlotStatus,
  sideParticipantId,
  entrySlotIdsOf,
  StartPrecision,
  contestEntryStatusMoveTo,
} from '@poolmaster/shared/domain';
import type { SportEventRoundMatchResults } from '@poolmaster/shared/domain';
import {
  PrismaContestEntryRoundMatchPredictionRepository,
  PrismaContestEntryRepository,
  PrismaContestRepository,
  PrismaSportEventRoundMatchRepository,
  PrismaSportEventParticipantRepository,
  PrismaSportEventRepository,
  PrismaSportEventRoundRepository,
} from '../../../packages/core-api/src/adapters';
import { createContestService, createContestSettlementService } from '../../../packages/core-api/src/modules/contests/wiring';
import { PickEmLeaderboardResponseSchema } from '@poolmaster/shared/dto';
import { refreshEventLocks } from '../event-locks';
import { expectDefined } from '../../support/expect-defined';
import { sideLineBody } from '../../support/match-requests';
import { setEventSlotsStatusByHand } from '../../support/slot-status-by-hand';
import { writePicks } from '../../support/prediction-writes';
import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { testDomainEvents } from '../../support/domain-events';
import { asJobUnit, asWriteRoute, cleanupTestData, createTestUser, eachCallAsWriteRoute, getApp, getAppPrisma, getPrisma, integrationAdapters, integrationSettlementWiring, integrationTiers, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { recordStatements, statementCounts, statementsNamingScores, statementsOn, StatementVerb } from '../statement-log';
import { createRoundRows, createSportEventRow } from '../../support/sport-event-rows';
import { integrationPlanEntitlements } from '../plan-entitlements';
import { contestTemplateId, createContestRow, writeFixtureConfiguration, entrySlotOfEventRow } from '../../support/contest-rows';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportRowKeys } from '../../support/sport-rows';
import { fixtureSeasonId } from '../../support/event-edition';
import { applySlotTiebreakerRule } from '../slot-tiebreakers';
import { sportPlay } from '../../support/sport-play';
import { AWAY_SIDE, HOME_SIDE } from '../../support/match-sides';
import { singleGameResult } from '../../support/match-rows';
import { PICK_EM_SCORING } from '../../support/scoring-fixtures';
import { rowLocksOver } from '../../support/lock-code';
import { feedWrite } from '../../support/feed-bracket-load';

// The pick'em season leaderboard's reads against real Postgres (#762): however many weeks the
// season has, the games of every week come from one query, and only the week under way loads its
// submitted entries and picks, scored live against the games already read. A settled week answers
// from what was frozen, and a week not started shows nothing, so neither loads them. No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

/** The status a week's Season slot stands at once its games are where the week's status says. */
const SEASON_SLOT_STATUS_OF_WEEK: Record<SportEventStatus, SeasonSlotStatus> = {
  [SportEventStatus.DRAFT]: SeasonSlotStatus.SCHEDULED,
  [SportEventStatus.SCHEDULED]: SeasonSlotStatus.SCHEDULED,
  [SportEventStatus.IN_PROGRESS]: SeasonSlotStatus.IN_PROGRESS,
  [SportEventStatus.COMPLETED]: SeasonSlotStatus.COMPLETED,
  [SportEventStatus.CANCELLED]: SeasonSlotStatus.CANCELLED,
};

/** An NFL week of three games (match numbers 1 to 3, an hour apart from `startDate`), its six teams on the field. */
async function createWeek(label: string, startDate: Date, status: SportEventStatus) {
  const prisma = getPrisma();
  // The integration cleanup empties sport leagues no template names, so the football rows are set up here.
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.FOOTBALL },
    create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) },
    update: {},
  });
  const sportLeague = await prisma.sportLeague.upsert({
    where: { sportId_name: { sportId: sport.id, name: 'NFL' } },
    create: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: 'NFL' },
    update: {},
  });
  const event = await asWriteRoute(async () => createSportEventRow(new PrismaSportEventRepository(getAppPrisma()), {
    sportLeagueId: sportLeague.id,
    sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, 2026),
    name: label,
    startDate,
    status,
    autoLifecycleEnabled: false,
  }));
  await asWriteRoute(() => createRoundRows(getPrisma(), new PrismaSportEventRoundRepository(getAppPrisma()), event, [{ roundNumber: 1, scheduledDate: startDate }]));
  // The week is its Season slot (18.A0): the slot stands where its games' results would have moved it.
  // These games carry no results, so a root admin moves the slot where its results would have.
  await setEventSlotsStatusByHand(prisma, event.id, SEASON_SLOT_STATUS_OF_WEEK[status], (await createTestUser({ isRootAdmin: true })).user.id);
  const teams = await Promise.all(['Bills', 'Jets', 'Chiefs', 'Raiders', 'Eagles', 'Giants'].map((name) => prisma.sportLeagueParticipant.create({
    data: { sportLeagueId: sportLeague.id, name: `${name} ${randomUUID().slice(0, 6)}`, participantType: 'TEAM' },
  })));
  const field = eachCallAsWriteRoute(new PrismaSportEventParticipantRepository(getAppPrisma()), ['createMany']);
  await field.createMany(event.id, teams.map((team) => ({ participantId: team.id })));
  const rows = await field.findBySportEvent(event.id);
  const rowOf = (index: number) => expectDefined(rows.find((row) => row.participantId === teams[index]?.id));
  const matchRepo = eachCallAsWriteRoute(new PrismaSportEventRoundMatchRepository(getAppPrisma()), ['replaceBracket']);
  await matchRepo.replaceBracket(event.id, feedWrite([1, 2, 3].map((matchNumber) => ({
    id: randomUUID(),
    roundNumber: 1,
    matchNumber,
    // The away team on side 1 and the home team on side 2, as the sync writes them.
    sides: [
      { sideNumber: AWAY_SIDE, sportEventParticipantId: rowOf((matchNumber - 1) * 2 + 1).id, homeAway: HomeAway.AWAY },
      { sideNumber: HOME_SIDE, sportEventParticipantId: rowOf((matchNumber - 1) * 2).id, homeAway: HomeAway.HOME },
    ],
    isNeutralSite: false,
    scheduledDate: new Date(startDate.getTime() + (matchNumber - 1) * HOUR), scheduledDatePrecision: StartPrecision.DATE_TIME,
    advancesToMatchId: null,
    advancesToSideNumber: null,
    loserAdvancesToMatchId: null,
    loserAdvancesToSideNumber: null,
    seedGroupId: null, gameOneLock: null,
  }))));
  // The Games and the week lock from their kickoffs, as the lock-time job a Game write queues locks them (#3078).
  await refreshEventLocks([event.id]);
  // The week's last kickoff is its tiebreaker game, as the rule names it (#2048).
  await applySlotTiebreakerRule(event.id);
  const games = await matchRepo.findResultsBySportEvent(event.id);
  return { event, games };
}

/** Every game of the week played, home winning each 20-17, so the last game totals 37 points. */
async function playWeek(games: readonly SportEventRoundMatchResults[]) {
  const matches = eachCallAsWriteRoute(new PrismaSportEventRoundMatchRepository(getAppPrisma()), ['replaceBracket']);
  for (const game of games) {
    await matches.applyResults({ results: [singleGameResult(game, { winnerSideNumber: HOME_SIDE, scores: [17, 20] })], sideFills: [], standings: [] });
  }
}

/** A league whose commissioner is the viewer, with a squad and an ACTIVE straight-up pick'em contest over `sportEventIds`. */
async function createPickEmContest(sportEventIds: string[]) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const owner = await createTestUser({ displayName: `Pickem Board ${suffix}` });
  const league = await prisma.league.create({
    data: { cupName: 'Test Cup', leagueCode: `PBRD${suffix.toUpperCase()}`, name: `Pickem Board League ${suffix}` },
  });
  await prisma.leagueMembership.create({
    data: { leagueId: league.id, userId: owner.user.id, role: 'COMMISSIONER', status: 'ACTIVE', joinedAt: new Date() },
  });
  const squad = await prisma.squad.create({ data: { leagueId: league.id, createdBy: owner.user.id, name: `Pickers ${suffix}` } });
  const contest = await createContestRow(getPrisma(), new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), {
    leagueId: league.id,
    sportEventIds,
    name: `Season ${suffix}`,
    status: ContestStatus.ACTIVE,
    contestType: ContestType.PICK_EM,
  });
  await writeFixtureConfiguration(getPrisma(), {
    contestId: contest.id,
    templateId: await contestTemplateId(getPrisma(), contest.id),
    rules: { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null },
    scoring: PICK_EM_SCORING,
  }, { kind: TiebreakerKind.GAME_TOTAL_POINTS, min: 0, max: 999 });
  const result = await new PrismaContestEntryRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).create({ contestId: contest.id, squadId: squad.id, nameOf: () => 'Pickers', contestSeasonSlotIds: entrySlotIdsOf(contest) }, { entriesPerContest: () => null, entriesPerSquad: null });
  if (result.status !== 'created') throw new Error(`seed: entry refused (${result.status})`);
  return { contest, entry: result.entry, squad, viewerId: owner.user.id, viewerHeaders: owner.headers };
}

/** The entry's week submitted, picking the home team in every game. */
async function submitHomePicks(entryId: string, sportEventId: string, games: readonly SportEventRoundMatchResults[], at: Date) {
  const { contestId } = await getPrisma().contestEntry.findUniqueOrThrow({ where: { id: entryId }, select: { contestId: true } });
  await writePicks(new PrismaContestEntryRoundMatchPredictionRepository(getAppPrisma()), {
    contestEntryId: entryId,
    sportEventId,
    contestSeasonSlotId: await entrySlotOfEventRow(getPrisma(), contestId, sportEventId),
    saves: games.map((game) => ({
      sportEventRoundMatchId: game.id,
      sportEventParticipantId: expectDefined(sideParticipantId(game, HOME_SIDE)),
      fedSeasonSeatId: null,
      sideNumber: HOME_SIDE,
      confidence: null,
    })),
    clearedMatchIds: [],
    slotStatus: contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED),
    at,
  });
}

/**
 * A six-week season seen mid-season (or its last `settledWeeks` played ones and the rest): weeks 1 to 4 played,
 * completed and settled with no entry submitting them (nothing to freeze), week 5 under way with the entry's picks in and two of
 * its games played, and week 6 still to come.
 */
async function midSeason(settledWeeks = 4) {
  const now = Date.now();
  const playedWeeks = await Promise.all([1, 2, 3, 4].slice(-settledWeeks).map((week) =>
    createWeek(`Week ${week}`, new Date(now - (6 - week) * 7 * DAY), SportEventStatus.COMPLETED)));
  const liveWeek = await createWeek('Week 5', new Date(now - 3 * HOUR), SportEventStatus.IN_PROGRESS);
  const nextWeek = await createWeek('Week 6', new Date(now + 7 * DAY), SportEventStatus.SCHEDULED);
  for (const week of playedWeeks) await playWeek(week.games);
  await playWeek(liveWeek.games.slice(0, 2));
  const weeks = [...playedWeeks, liveWeek, nextWeek];
  const { contest, entry, squad, viewerId, viewerHeaders } = await createPickEmContest(weeks.map((week) => week.event.id));
  await submitHomePicks(entry.id, liveWeek.event.id, liveWeek.games, new Date(now - 4 * HOUR));
  const settlement = calledVia(createContestSettlementService(integrationAdapters(), undefined, { domainEvents: testDomainEvents(), ...integrationSettlementWiring() }), viaJobHandler);
  await asJobUnit(() => settlement.settleContest(contest.id, { settleAt: new Date(now) }));
  return { contest, entry, squad, viewerId, viewerHeaders, weeks, liveWeek, nextWeek };
}

describe('ContestService.getPickEmLeaderboard reads (#762)', () => {
  it('reads the scores of only the week under way and no settled week\'s, and the same statements for four settled weeks as for one', async () => {
    const season = await midSeason();
    const service = createContestService(integrationAdapters(), getApp().log, { planEntitlements: integrationPlanEntitlements(), tiers: integrationTiers() });

    const { result: leaderboard, statements } = await recordStatements(() => service.getPickEmLeaderboard(season.contest.id, season.viewerId).then((read) => read.board));

    // Scores in one statement, of the week under way's event alone (#4052).
    const scoreReads = statementsNamingScores(statements);
    expect(scoreReads).toHaveLength(1);
    expect(season.weeks.filter((week) => scoreReads.some(({ params }) => params.includes(week.event.id))).map((week) => week.event.name)).toEqual(['Week 5']);
    // The season costs the same statements with four settled weeks as with one.
    const short = await midSeason(1);
    const { statements: ofShort } = await recordStatements(() => createContestService(integrationAdapters(), getApp().log, { planEntitlements: integrationPlanEntitlements(), tiers: integrationTiers() }).getPickEmLeaderboard(short.contest.id, short.viewerId));
    expect(statementCounts(statements)).toEqual(statementCounts(ofShort));
    expect(leaderboard.weeks.map((week) => [week.started, week.settled])).toEqual([
      [true, true], [true, true], [true, true], [true, true], [true, false], [false, false],
    ]);
  });

  it('reports each settled week\'s game count as its settlement saved it, and the counts of the weeks still open from their games', async () => {
    const season = await midSeason();

    const leaderboard = (await createContestService(integrationAdapters(), getApp().log, { planEntitlements: integrationPlanEntitlements(), tiers: integrationTiers() }).getPickEmLeaderboard(season.contest.id, season.viewerId)).board;

    expect(leaderboard.weeks.map((week) => [week.settled, week.gameCount])).toEqual([[true, 3], [true, 3], [true, 3], [true, 3], [false, 3], [false, 3]]);
  });

  it('scores the week under way live and leaves the weeks the entry did not submit, and the week to come, empty', async () => {
    const season = await midSeason();

    const leaderboard = (await createContestService(integrationAdapters(), getApp().log, { planEntitlements: integrationPlanEntitlements(), tiers: integrationTiers() }).getPickEmLeaderboard(season.contest.id, season.viewerId)).board;

    const row = expectDefined(leaderboard.entries.find((entry) => entry.entryId === season.entry.id));
    expect(row.weeks.map((week) => [week.submitted, week.points])).toEqual([
      [false, null], [false, null], [false, null], [false, null],
      // Two home wins picked and played; the third game is still to finish.
      [true, 2],
      [false, null],
    ]);
    expect(row.totalPoints).toBe(2);
    expect(row.position).toBe(1);
  });

  it('counts a cancelled week for nothing: no games, and settled without a live load', async () => {
    const cancelled = await createWeek('Week 1', new Date(Date.now() - 7 * DAY), SportEventStatus.CANCELLED);
    const { contest, viewerId } = await createPickEmContest([cancelled.event.id]);
    const service = createContestService(integrationAdapters(), getApp().log, { planEntitlements: integrationPlanEntitlements(), tiers: integrationTiers() });

    const { result: leaderboard, statements } = await recordStatements(() => service.getPickEmLeaderboard(contest.id, viewerId).then((read) => read.board));

    expect(leaderboard.weeks.map((week) => [week.settled, week.gameCount])).toEqual([[true, 0]]);
    expect(statementsOn(statements, StatementVerb.SELECT, 'sport_event_round_matches')).toHaveLength(1);
    expect(statementsOn(statements, StatementVerb.SELECT, 'contest_entry_round_match_predictions')).toHaveLength(0);
  });
});

describe('Pick\'em leaderboard week cells and the current week\'s picks (#1751)', () => {
  const serviceOn = () => createContestService(integrationAdapters(), getApp().log, { planEntitlements: integrationPlanEntitlements(), tiers: integrationTiers() });

  /** A week whose first game kicked off half an hour ago and whose other two kick off later, the entry picking the home team in each. */
  async function weekUnderWay() {
    const now = Date.now();
    const week = await createWeek('Week 1', new Date(now - 30 * 60 * 1000), SportEventStatus.IN_PROGRESS);
    const { contest, entry, viewerId } = await createPickEmContest([week.event.id]);
    await submitHomePicks(entry.id, week.event.id, week.games, new Date(now - HOUR));
    return { week, contest, entry, viewerId };
  }

  it('counts the picks that came true and names the team of each pick that did not, by its name when it has no short name', async () => {
    const season = await midSeason();
    const [firstGame] = season.liveWeek.games;
    // The live week's first game goes to the away team instead, busting the entry's home pick.
    await eachCallAsWriteRoute(new PrismaSportEventRoundMatchRepository(getAppPrisma()), ['replaceBracket']).applyResults({
      results: [singleGameResult(expectDefined(firstGame), { winnerSideNumber: AWAY_SIDE, scores: [24, 10] })],
      sideFills: [],
      standings: [],
    });
    const homeTeam = await getPrisma().sportEventParticipant.findUniqueOrThrow({
      where: { id: expectDefined(sideParticipantId(expectDefined(firstGame), HOME_SIDE)) },
      include: { participant: true },
    });

    const leaderboard = (await serviceOn().getPickEmLeaderboard(season.contest.id, season.viewerId)).board;

    const row = expectDefined(leaderboard.entries.find((entry) => entry.entryId === season.entry.id));
    const liveWeek = expectDefined(row.weeks.find((week) => week.sportEventId === season.liveWeek.event.id));
    expect(liveWeek.correctPickCount).toBe(1);
    expect(liveWeek.missedPicks).toEqual([{ teamName: homeTeam.participant.name }]);
    // The weeks the entry did not submit, and the week to come, count nothing and miss nothing.
    expect(row.weeks.filter((week) => week.sportEventId !== season.liveWeek.event.id).map((week) => [week.correctPickCount, week.missedPicks]))
      .toEqual(Array.from({ length: 5 }, () => [null, []]));
  });

  it('opens on the latest week that has started, says it is live while it plays, and carries each entry\'s picks on its games with how each stands', async () => {
    const season = await midSeason();

    const leaderboard = (await serviceOn().getPickEmLeaderboard(season.contest.id, season.viewerId)).board;

    expect(leaderboard.currentWeekId).toBe(await entrySlotOfEventRow(getPrisma(), season.contest.id, season.liveWeek.event.id));
    expect(leaderboard.currentWeekLive).toBe(true);
    const row = expectDefined(leaderboard.entries.find((entry) => entry.entryId === season.entry.id));
    expect(row.currentWeekPicks).toEqual(season.liveWeek.games.map((game, index) => ({
      sportEventRoundMatchId: game.id,
      sportEventParticipantId: sideParticipantId(game, HOME_SIDE),
      // The first two games are played and picked right; the third has kicked off but is not finished.
      outcome: index < 2 ? 'CORRECT' : 'PENDING',
    })));
  });

  it('never carries a pick on a game that has not kicked off yet, so no entry can copy it', async () => {
    const { week, contest, entry, viewerId } = await weekUnderWay();

    const leaderboard = (await serviceOn().getPickEmLeaderboard(contest.id, viewerId)).board;

    const row = expectDefined(leaderboard.entries.find((candidate) => candidate.entryId === entry.id));
    expect(row.currentWeekPicks.map((pick) => pick.sportEventRoundMatchId)).toEqual([expectDefined(week.games[0]).id]);
  });

  it('opens on the first week, with no picks shown, before any week has started', async () => {
    const week = await createWeek('Week 1', new Date(Date.now() + 7 * DAY), SportEventStatus.SCHEDULED);
    const { contest, entry, viewerId } = await createPickEmContest([week.event.id]);
    await submitHomePicks(entry.id, week.event.id, week.games, new Date());

    const leaderboard = (await serviceOn().getPickEmLeaderboard(contest.id, viewerId)).board;

    expect(leaderboard.currentWeekId).toBe(await entrySlotOfEventRow(getPrisma(), contest.id, week.event.id));
    expect(leaderboard.entries.map((row) => [row.currentWeekPicks, row.weeks.map((cell) => cell.correctPickCount)])).toEqual([[[], [null]]]);
  });
});

describe('A pick\'em leaderboard read narrowed to My entries (#3173)', () => {
  /** Mid-season with a rival team's entry beside the viewer's team's Pickers, both submitted in the live week. */
  async function withRival(viewerHoldsPickers: boolean) {
    const season = await midSeason();
    const prisma = getPrisma();
    const rivalSquad = await prisma.squad.create({ data: { leagueId: season.contest.leagueId, createdBy: season.viewerId, name: `Rivals ${randomUUID().slice(0, 8)}` } });
    const rival = await new PrismaContestEntryRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).create({ contestId: season.contest.id, squadId: rivalSquad.id, nameOf: () => 'Rivals', contestSeasonSlotIds: entrySlotIdsOf(season.contest) }, { entriesPerContest: () => null, entriesPerSquad: null });
    if (rival.status !== 'created') throw new Error(`seed: entry refused (${rival.status})`);
    await submitHomePicks(rival.entry.id, season.liveWeek.event.id, season.liveWeek.games, new Date(Date.now() - 4 * HOUR));
    if (viewerHoldsPickers) {
      await prisma.squadMembership.create({ data: { leagueId: season.contest.leagueId, squadId: season.squad.id, userId: season.viewerId, status: 'ACTIVE', joinedAt: new Date() } });
    }
    return season;
  }
  const service = () => createContestService(integrationAdapters(), getApp().log, { planEntitlements: integrationPlanEntitlements(), tiers: integrationTiers() });
  const names = (entries: ReadonlyArray<{ entryName: string }>) => entries.map((entry) => entry.entryName).sort();

  it('answers only the viewer\'s team\'s entries for My entries, through the route in the pick\'em contract', async () => {
    const season = await withRival(true);

    const whole = (await service().getPickEmLeaderboard(season.contest.id, season.viewerId)).board;
    const mine = (await service().getPickEmLeaderboard(season.contest.id, season.viewerId, { mine: true })).board;
    const routed = await getApp().inject({ method: 'GET', url: `/api/v1/contests/${season.contest.id}/pick-em-leaderboard?mine=true`, headers: season.viewerHeaders });

    expect(names(whole.entries)).toEqual(['Pickers', 'Rivals']);
    expect(mine.entries).toEqual(whole.entries.filter((entry) => entry.entryName === 'Pickers'));
    expect(routed.statusCode).toBe(200);
    expect(names(PickEmLeaderboardResponseSchema.parse(routed.json()).entries)).toEqual(['Pickers']);
  });

  it('answers the whole board for My entries when the viewer holds no team on it', async () => {
    const season = await withRival(false);

    expect(names((await service().getPickEmLeaderboard(season.contest.id, season.viewerId, { mine: true })).board.entries)).toEqual(['Pickers', 'Rivals']);
  });

  it('tags a My entries answer apart from the whole board, and anew once the viewer joins a team, so neither is answered 304 with the other\'s rows (#3114)', async () => {
    const season = await withRival(false);
    const reads = service();
    const whole = await reads.getPickEmLeaderboard(season.contest.id, season.viewerId);
    const mineWithoutTeam = await reads.getPickEmLeaderboard(season.contest.id, season.viewerId, { mine: true });
    await getPrisma().squadMembership.create({ data: { leagueId: season.contest.leagueId, squadId: season.squad.id, userId: season.viewerId, status: 'ACTIVE', joinedAt: new Date() } });

    const mineWithTeam = await reads.getPickEmLeaderboard(season.contest.id, season.viewerId, { mine: true });

    expect(new Set([whole.etag, mineWithoutTeam.etag, mineWithTeam.etag]).size).toBe(3);
    expect(names(mineWithTeam.board.entries)).toEqual(['Pickers']);
  });
});

describe('Pick\'em leaderboards kept by the cache (#1435, #3114)', () => {
  const serviceOn = () => createContestService(integrationAdapters(), getApp().log, { planEntitlements: integrationPlanEntitlements(), tiers: integrationTiers() });
  const totalOf = (board: { entries: readonly { entryId: string; totalPoints: number | null }[] }, entryId: string) => expectDefined(board.entries.find((entry) => entry.entryId === entryId)).totalPoints;

  /** Reads the board on `service` until `done` holds of it: a board whose results moved is computed behind the read that found it so. */
  async function readUntil(service: ReturnType<typeof serviceOn>, contestId: string, viewerId: string, done: (read: Awaited<ReturnType<ContestService['getPickEmLeaderboard']>>) => boolean) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const read = await service.getPickEmLeaderboard(contestId, viewerId);
      if (done(read)) return read;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('The new board never landed');
  }

  it('answers a second read on the same task from the board it keeps, after the access check and the key read alone, reading no entries, picks or games', async () => {
    const season = await midSeason();
    const service = serviceOn();
    const first = await service.getPickEmLeaderboard(season.contest.id, season.viewerId);

    const { result, statements } = await recordStatements(() => service.getPickEmLeaderboard(season.contest.id, season.viewerId));

    expect(result).toEqual(first);
    for (const table of ['contest_entries', 'contest_entry_round_match_predictions', 'sport_event_round_matches', 'contest_configurations']) {
      expect(statementsOn(statements, StatementVerb.SELECT, table)).toEqual([]);
    }
    // The contest's own row (its league, for the access check) and the key read (one joined
    // statement): pinned however many weeks, games, entries and picks the season has.
    expect(statements).toHaveLength(2);
  });

  it('gives another API task the same ETag for the same board, so a poll carrying it is answered alike on every task', async () => {
    const season = await midSeason();

    const [first, other] = [await serviceOn().getPickEmLeaderboard(season.contest.id, season.viewerId), await serviceOn().getPickEmLeaderboard(season.contest.id, season.viewerId)];

    expect(other.etag).toBe(first.etag);
    expect(other.board).toEqual(first.board);
  });

  it('computes a new board once the next game kicks off, whose picks the kept board still hid, never answering the kept one past it', async () => {
    const season = await midSeason();
    const service = serviceOn();
    const first = await service.getPickEmLeaderboard(season.contest.id, season.viewerId);
    const nextKickoff = expectDefined(season.nextWeek.games[0]?.scheduledDate);

    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'hrtime', 'performance'] });
    try {
      jest.setSystemTime(nextKickoff.getTime() + 60 * 1000);
      const { result, statements } = await recordStatements(() => service.getPickEmLeaderboard(season.contest.id, season.viewerId));

      expect(result.etag).not.toBe(first.etag);
      expect(statementsOn(statements, StatementVerb.SELECT, 'contest_entries')).not.toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows a final an admin corrects through the events routes on the next boards of the same task, with no leaderboard job queued (#1463)', async () => {
    const season = await midSeason();
    const admin = await createTestUser({ isRootAdmin: true });
    const service = serviceOn();
    const before = await service.getPickEmLeaderboard(season.contest.id, season.viewerId);
    const gameOneId = expectDefined(expectDefined(season.liveWeek.games[0]).games[0]).id;

    // The first game's away final corrected past the home team's 20: the entry's home pick on it busts.
    const saved = await getApp().inject({
      method: 'PUT',
      url: `/api/v1/events/${season.liveWeek.event.id}/games/${gameOneId}/sides/${String(AWAY_SIDE)}/line`,
      headers: admin.headers,
      // The admin's line is their override, with its note, on every event (#3870).
      payload: sideLineBody({ final: { score: 24 }, note: 'The league corrected the final.' }),
    });

    expect(saved.statusCode).toBe(200);
    // The busted home pick no longer scores.
    const after = await readUntil(service, season.contest.id, season.viewerId, (read) => totalOf(read.board, season.entry.id) === 1);
    expect(after.etag).not.toBe(before.etag);
  });

  it('refuses the lineup leaderboard of a pick\'em contest whose pick\'em board is kept, as before it was kept', async () => {
    const season = await midSeason();
    const service = serviceOn();
    await service.getPickEmLeaderboard(season.contest.id, season.viewerId);

    await expect(service.getLeaderboard(season.contest.id, season.viewerId)).rejects.toMatchObject({ code: 'CONTEST_FORMAT_MISMATCH' });
  });
});
