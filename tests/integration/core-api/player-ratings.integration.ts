import { PrismaUnitOfWork } from '../../../packages/core-api/src/adapters/prisma-unit-of-work';
import { whileTableRefuses } from '../refused-writes';
/**
 * Player ratings (#2028) against real Postgres: the rating job's reads of a league's completed
 * Games, box scores and roster, the ratings it stores with their as-of slot, the missing-history
 * findings it raises and resolves, the scoring it queues for Games its composite never scored, and
 * the statement counts of its reads. No mocks of the database.
 */
import { boxScoresAnswering, fetchThenWrite } from '../../support/fetch-then-write';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import {
  JobStartedAs,
  BackgroundJobStatus,
  BackgroundJobType,
  MatchStatus,
  ParticipantType,
  ProviderCode,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  ProviderSyncFindingStatus,
  SeasonSlotStatus,
  Sport,
  SportStat,
  StartPrecision,
} from '@poolmaster/shared/domain';
import { syncLeagueTo } from '../../support/league-sync';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs/background-job-queue';
import { jobDeferredUntilOf } from '../../../packages/core-api/src/modules/background-jobs/job-error-type';
import { expectSecondRunWritesNothing } from '../run-twice';
import { RatingBoxScoreBackfill, type RatingBoxScoreBackfillDeps } from '../../../packages/core-api/src/modules/player-ratings/rating-box-score-backfill';
import { BackfillRatingBoxScoresJobPayloadSchema } from '../../../packages/core-api/src/modules/player-ratings/rating-box-score-backfill-job';
import { testCurrentJobStart, calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { GamePlayerScoreService } from '../../../packages/core-api/src/modules/player-scores/game-player-score-service';
import { GameBoxScoreSync } from '../../../packages/core-api/src/modules/ingestion/stats/game-box-score-sync';
import type { ProviderPlayerGameStats } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { mapGameAtProvider } from '../../support/game-provider-mappings';
import { PlayerRatingService } from '../../../packages/core-api/src/modules/player-ratings/player-rating-service';
import { testDomainEvents } from '../../support/domain-events';
import { expectDefined } from '../../support/expect-defined';
import { freshEventEdition } from '../../support/event-edition';
import { createMatchRow } from '../../support/match-rows';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { oneEventSlotId } from '../../support/test-slots';
import { expectSameStatementCount } from '../query-scaling';
import { recordStatements } from '../statement-log';
import { asJobUnit, cleanupTestData, createTestUser, endJobAnswer, getAppPrisma, getPrisma, integrationAdapters, integrationBackgroundJobs, integrationBoxScoreScoring, integrationEventResults, integrationSyncFindings, setupIntegrationTests, teardownIntegrationTests, viaJobUnit, viaRootAdminWriteRoute, integrationOwners } from '../helpers';
import { createSlottedEvent } from '../../support/slotted-events';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { eventsReadBy } from '../../support/event-read-id';
import { emptySyncWriteDiagnostics } from '../../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';
import { JOB_UNIT_OF_WORK, TEST_TUNING } from '../../support/system-config';
import { allRead } from '../../support/feed-rows';

/** BALLDONTLIE's `hasPlayerStats` as its migration left it: the box score sync reads the plan with the league. */
let providerHadPlayerStats = false;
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
const FIRST_KICKOFF = new Date('2026-09-10T18:00:00Z');
const DAY_MS = 24 * 60 * 60_000;

const scoringProfileId = async (code: string) => (await getPrisma().platformScoringProfile.findUniqueOrThrow({ where: { code }, select: { id: true } })).id;

/**
 * A football league of the test's own, rated by the STANDARD profile (latest 4 Games, lowest 1
 * dropped, a short history filled at the full baseline) and valued by the REDZONE composite: `teams`
 * teams (an even number) of `playersPerTeam` rostered players each, at a position whose baseline is
 * 10, and `weeks` completed weeks in which team 2k played team 2k+1, each week a completed Season
 * slot the sync keeps. No box score yet: `boxScore` writes one.
 */
async function ratedLeague(input: { teams: number; playersPerTeam: number; weeks: number }) {
  const prisma = getPrisma();
  const league = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Ratings ${randomUUID().slice(0, 8)}`, championshipYear: YEAR });
  const composite = await scoringProfileId('REDZONE');
  const standard = await prisma.platformRatingProfile.findUniqueOrThrow({ where: { code: 'STANDARD' }, select: { id: true } });
  await prisma.sportLeague.update({ where: { id: league.id }, data: { platformScoringProfileId: composite, platformRatingProfileId: standard.id } });
  const edition = await freshEventEdition(prisma, { sport: Sport.FOOTBALL, sportLeagueId: league.id, championshipYear: YEAR });
  const position = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: league.id, code: 'WR', displayOrder: 1, isFieldEligible: true, baselineRating: 10 } });
  const teams = await prisma.sportLeagueParticipant.createManyAndReturn({
    data: Array.from({ length: input.teams }, (_, index) => ({ sportLeagueId: league.id, name: `Team ${String(index)}`, participantType: ParticipantType.TEAM })),
    select: { id: true, name: true },
  });
  const players = await prisma.sportLeagueParticipant.createManyAndReturn({
    data: teams.flatMap((_team, teamIndex) => Array.from({ length: input.playersPerTeam }, (_, index) => ({
      sportLeagueId: league.id, name: `Player ${String(teamIndex)}-${String(index)}`, participantType: ParticipantType.INDIVIDUAL,
    }))),
    select: { id: true, name: true },
  });
  const teamOfPlayer = new Map(players.map((player, index) => [player.id, teams[Math.floor(index / input.playersPerTeam)]?.id ?? '']));
  // Each team's row in the Season, which its players' roster rows name.
  const seasonTeams = await prisma.sportLeagueSeasonTeam.createManyAndReturn({
    data: teams.map((team) => ({ sportLeagueId: league.id, sportLeagueSeasonId: edition.sportLeagueSeasonId, participantId: team.id })),
    select: { id: true, participantId: true },
  });
  const seasonTeamOf = new Map(seasonTeams.map((row) => [row.participantId, row.id]));
  await prisma.sportLeagueSeasonTeamRosterPlayer.createMany({
    data: players.map((player) => ({
      sportLeagueId: league.id, sportLeagueSeasonId: edition.sportLeagueSeasonId, participantId: player.id,
      seasonTeamId: seasonTeamOf.get(teamOfPlayer.get(player.id) ?? '') ?? '', sportLeaguePositionId: position.id, lastSeenAt: new Date(),
    })),
  });

  const weeks: { seasonSlotId: string; games: { id: string; matchId: string; sportEventId: string; sideOfTeam: Map<string, string> }[] }[] = [];
  const rootAdminId = (await createTestUser({ isRootAdmin: true })).user.id;
  for (let week = 1; week <= input.weeks; week += 1) {
    const startDate = new Date(FIRST_KICKOFF.getTime() + (week - 1) * 7 * DAY_MS);
    const event = await createSlottedEvent(prisma, { ...edition, name: `Week ${String(week)} ${randomUUID().slice(0, 8)}`, status: 'COMPLETED', slots: [{ startsAt: startDate }], rounds: 1 });
    const eventSlotId = await oneEventSlotId(prisma, event.id);
    const round = await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: event.id, roundNumber: 1 } } });
    const field = await prisma.sportEventParticipant.createManyAndReturn({ data: teams.map((team) => ({ sportEventId: event.id, participantId: team.id })) });
    const games = [];
    for (let pair = 0; pair < teams.length / 2; pair += 1) {
      const fieldRow = (team: { id: string } | undefined) => field.find((row) => row.participantId === team?.id)?.id ?? null;
      const pairTeams = [fieldRow(teams[pair * 2]), fieldRow(teams[pair * 2 + 1])] as const;
      const match = await createMatchRow(prisma, {
        sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId: eventSlotId, matchNumber: pair + 1, teams: pairTeams, isNeutralSite: false, scheduledDate: startDate,
      });
      const game = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: match.id }, select: { id: true } });
      const sides = await prisma.sportEventRoundMatchSide.findMany({ where: { sportEventRoundMatchId: match.id }, select: { id: true, sportEventParticipant: { select: { participantId: true } } } });
      games.push({ id: game.id, matchId: match.id, sportEventId: event.id, sideOfTeam: new Map(sides.map((side) => [side.sportEventParticipant?.participantId ?? '', side.id])) });
    }
    await prisma.sportEventRoundMatchGame.updateMany({ where: { sportEventId: event.id }, data: { status: MatchStatus.COMPLETED } });
    const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await prisma.sportEventSlot.findUniqueOrThrow({ where: { id: eventSlotId }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    await setSlotStatusByHand(prisma, [seasonSlotId], SeasonSlotStatus.COMPLETED, rootAdminId);
    weeks.push({ seasonSlotId, games });
  }

  /**
   * Writes a week's box score: a stat row for each player `scoreOf` gives a value, on the side of
   * the team `playedFor` names (by default their roster team), and that value as their REDZONE
   * score unless `scored` is false (a composite changed since).
   */
  const boxScore = async (
    week: number,
    scoreOf: (player: { id: string; name: string }) => number | null,
    scored = true,
    playedFor: (player: { id: string; name: string }) => string = (player) => teamOfPlayer.get(player.id) ?? '',
  ) => {
    const rows = (weeks[week - 1]?.games ?? []).flatMap((game) => players.flatMap((player) => {
      const sideId = game.sideOfTeam.get(playedFor(player));
      const value = scoreOf(player);
      return sideId === undefined || value === null ? [] : [{ game, player, sideId, value }];
    }));
    await prisma.sportEventRoundMatchGamePlayerStat.createMany({
      data: rows.map(({ game, player, sideId, value }) => ({
        sportLeagueId: league.id, sportEventRoundMatchId: game.matchId, sportEventRoundMatchGameId: game.id, sportEventRoundMatchSideId: sideId, participantId: player.id, stat: SportStat.RECEPTIONS, value,
      })),
    });
    if (!scored) return;
    await prisma.sportEventRoundMatchGamePlayerScore.createMany({
      data: rows.map(({ game, player, value }) => ({
        sportLeagueId: league.id, sportEventRoundMatchId: game.matchId, sportEventRoundMatchGameId: game.id, participantId: player.id, platformScoringProfileId: composite, value,
      })),
    });
  };

  return { league, teams, players, weeks, boxScore, sportEventIdOf: (week: number) => weeks[week - 1]?.games[0]?.sportEventId ?? '' };
}

function service() {
  // Its rating is the RATE_LEAGUE_PLAYERS job's.
  return calledVia(new PlayerRatingService({ now: () => new Date(), facts: integrationAdapters().ratingFacts, ratings: integrationAdapters().playerRatings, domainEvents: testDomainEvents(), findings: integrationSyncFindings() }), viaJobUnit);
}

const ratingsOf = async (sportLeagueId: string) => (await getPrisma().sportLeagueSeasonTeamRosterPlayer.findMany({
  where: { sportLeagueId },
  select: { player: { select: { name: true } }, rating: true, ratingAsOfSeasonSlotId: true, ratedAt: true },
  orderBy: { player: { name: 'asc' } },
})).map((row) => ({ name: row.player.name, rating: row.rating, asOf: row.ratingAsOfSeasonSlotId, ratedAt: row.ratedAt }));

const historyFindings = (sportLeagueId: string) => getPrisma().providerSyncFinding.findMany({
  where: { sportLeagueId, kind: ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING },
  select: { id: true, status: true, severity: true, participantId: true, providerValue: true, providerValueName: true },
  orderBy: { participant: { name: 'asc' } },
});

describe('rating a league\'s players', () => {
  it('stores each player\'s rating from their team\'s latest four Games, the lowest dropped, as of the latest completed slot, and writes nothing on a run that changes nothing', async () => {
    const { league, weeks, boxScore } = await ratedLeague({ teams: 2, playersPerTeam: 2, weeks: 5 });
    // Player 0-0 scores the week number; Player 0-1 sits out week 5; team 1 scores 2 every week.
    for (let week = 1; week <= 5; week += 1) {
      await boxScore(week, (player) => (player.name === 'Player 0-0' ? week : player.name === 'Player 0-1' ? (week === 5 ? null : 6) : 2));
    }

    await expect(service().rateLeague(league.id)).resolves.toEqual({ playersRated: 4, ratingsChanged: 4, teamsMissingHistory: 0, gamesQueuedForScoring: 0 });

    const latestSlot = weeks[4]?.seasonSlotId;
    const first = await ratingsOf(league.id);
    // 0-0: weeks 5, 4, 3, 2 with the 2 dropped. 0-1: 0, 6, 6, 6 with the 0 dropped.
    expect(first.map(({ name, rating, asOf }) => [name, rating, asOf])).toEqual([
      ['Player 0-0', 4, latestSlot],
      ['Player 0-1', 6, latestSlot],
      ['Player 1-0', 2, latestSlot],
      ['Player 1-1', 2, latestSlot],
    ]);

    await expect(service().rateLeague(league.id)).resolves.toMatchObject({ ratingsChanged: 0 });
    expect(await ratingsOf(league.id)).toEqual(first);
  });

  it('[leaves-others] PrismaPlayerRatingRepository.writeRatings rates its own league\'s players, leaving another league\'s rated players as they were', async () => {
    const mine = await ratedLeague({ teams: 2, playersPerTeam: 1, weeks: 2 });
    const other = await ratedLeague({ teams: 2, playersPerTeam: 1, weeks: 2 });
    for (const week of [1, 2]) {
      await mine.boxScore(week, () => 7);
      await other.boxScore(week, () => 3);
    }
    await service().rateLeague(other.league.id);
    const before = await ratingsOf(other.league.id);

    await service().rateLeague(mine.league.id);

    expect((await ratingsOf(mine.league.id)).map((row) => row.rating)).toEqual([expect.any(Number), expect.any(Number)]);
    expect(await ratingsOf(other.league.id)).toEqual(before);
  });

  it('counts a completed Game with no box score as 0 and raises one WARNING for its team, naming the team as its participant and no feed value; a run after the box score arrives resolves it', async () => {
    const { league, teams, boxScore } = await ratedLeague({ teams: 2, playersPerTeam: 1, weeks: 2 });
    await boxScore(1, () => 12);

    await expect(service().rateLeague(league.id)).resolves.toMatchObject({ teamsMissingHistory: 2 });
    // 0, 12, 10, 10 with the 0 dropped.
    expect((await ratingsOf(league.id)).map((row) => row.rating)).toEqual([10.67, 10.67]);
    expect(await historyFindings(league.id)).toEqual(teams.map((team) => expect.objectContaining({
      status: ProviderSyncFindingStatus.OPEN, severity: ProviderSyncFindingSeverity.WARNING, participantId: team.id, providerValue: null, providerValueName: null,
    })));

    await boxScore(2, () => 12);
    await expect(service().rateLeague(league.id)).resolves.toMatchObject({ teamsMissingHistory: 0 });

    expect((await historyFindings(league.id)).map((finding) => finding.status)).toEqual([ProviderSyncFindingStatus.RESOLVED, ProviderSyncFindingStatus.RESOLVED]);
    expect((await ratingsOf(league.id)).map((row) => row.rating)).toEqual([11.33, 11.33]);
  });

  it('a root admin\'s Re-run on a missing history finding queues one rating of the league, held to one waiting', async () => {
    const { league } = await ratedLeague({ teams: 2, playersPerTeam: 1, weeks: 1 });
    await service().rateLeague(league.id);
    const finding = expectDefined((await historyFindings(league.id)).at(0), 'finding');
    const ratingJobs = () => getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.RATE_LEAGUE_PLAYERS, sportLeagueId: league.id }, select: { payload: true } });

    // As the admin route does twice: the service answers the job and the route queues it.
    const queue = integrationBackgroundJobs().queue;
    for (let press = 0; press < 2; press += 1) {
      await viaRootAdminWriteRoute(async () => queue.enqueueAll([(await integrationSyncFindings().rerunRatingsJob(finding.id, { userId: randomUUID() })).job]));
    }

    expect((await ratingJobs()).map((job) => job.payload)).toEqual([{ sportLeagueId: league.id }]);
  });

  it('counts a Game whose box score the composite never scored as 0, raises nothing, and writes one scoring of those Games with the ratings', async () => {
    const { league, boxScore, sportEventIdOf } = await ratedLeague({ teams: 2, playersPerTeam: 1, weeks: 1 });
    await boxScore(1, () => 9, false);

    await expect(service().rateLeague(league.id)).resolves.toMatchObject({ teamsMissingHistory: 0, gamesQueuedForScoring: 1 });

    expect(await historyFindings(league.id)).toEqual([]);
    const scoringJobs = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.SCORE_GAME_PLAYERS, sportEventId: sportEventIdOf(1) }, select: { payload: true } });
    expect(scoringJobs.map((job) => job.payload)).toEqual([{ sportLeagueId: league.id, sportEventId: sportEventIdOf(1), sportEventRoundMatchGameIds: [expect.any(String)] }]);
  });

  it('scoring a completed slot\'s Games under the composite writes a rating of the league with the scores, so the queued scoring closes the loop', async () => {
    const { league, weeks, boxScore } = await ratedLeague({ teams: 2, playersPerTeam: 1, weeks: 1 });
    await boxScore(1, () => 9, false);
    const scores = calledVia(new GamePlayerScoreService({ now: () => new Date(), scores: integrationOwners().playerScores.gamePlayerScores, contests: integrationOwners().contests.playerPickContests, profiles: integrationOwners().profiles.platformScoringProfiles, stats: integrationOwners().events.gamePlayerStats, eventRows: integrationAdapters().sportEvents, eventResults: integrationEventResults() }), viaJobUnit);

    await expect(scores.scoreGames({ sportLeagueId: league.id, sportEventRoundMatchGameIds: (weeks[0]?.games ?? []).map((game) => game.id) })).resolves.toMatchObject({ gamesScored: 1 });

    const ratingJobs = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.RATE_LEAGUE_PLAYERS, sportLeagueId: league.id }, select: { payload: true } });
    expect(ratingJobs.map((job) => job.payload)).toEqual([{ sportLeagueId: league.id }]);
  });

  it('rates a player traded before week 3 on their old team\'s weeks 1 and 2 and their roster team\'s weeks 3 and 4, from the sides of their stat rows', async () => {
    const { league, teams, boxScore } = await ratedLeague({ teams: 4, playersPerTeam: 1, weeks: 4 });
    const [rosterTeamId, oldTeamId] = [teams[0]?.id ?? '', teams[2]?.id ?? ''];
    for (let week = 1; week <= 4; week += 1) {
      await boxScore(week, () => week * 3, true, (player) => (player.name !== 'Player 0-0' ? '' : week <= 2 ? oldTeamId : rosterTeamId));
      await boxScore(week, (player) => (player.name === 'Player 0-0' ? null : 1));
    }

    await service().rateLeague(league.id);

    // 12, 9, 6, 3 with the 3 dropped; on the roster team's Games alone it would be 12, 9, 0, 0.
    expect((await ratingsOf(league.id)).find((row) => row.name === 'Player 0-0')?.rating).toBe(9);
  });

  it('rates a league in the same statements for 2 weeks of Games as for 20, with a traded player\'s rows on both teams\' sides', async () => {
    const { ratingFacts: facts } = integrationAdapters();
    await expectSameStatementCount({
      seed: async (weeks) => {
        const fixture = await ratedLeague({ teams: 2, playersPerTeam: 2, weeks });
        for (let week = 1; week <= weeks; week += 1) {
          await fixture.boxScore(week, () => 5, true, (player) => fixture.teams[(week + (player.name.startsWith('Player 0') ? 0 : 1)) % 2]?.id ?? '');
        }
        return fixture;
      },
      call: async ({ league }) => {
        await service().rateLeague(league.id);
        const edition = await getAppPrisma().sportLeague.findUniqueOrThrow({ where: { id: league.id }, select: { currentSeasonId: true } });
        return facts.findWindowGames(league.id, edition.currentSeasonId ?? '');
      },
      rowsShown: (history) => history.playerSides.length,
    });
  });

  it('rates a league in the same statements for 2 teams as for 20', async () => {
    await expectSameStatementCount({
      seed: async (teams) => {
        const fixture = await ratedLeague({ teams, playersPerTeam: 2, weeks: 2 });
        // Every player scores the same, so the write is one statement whatever the roster's size.
        for (const week of [1, 2]) {
          await fixture.boxScore(week, () => 5);
        }
        return fixture;
      },
      call: async ({ league }) => {
        await service().rateLeague(league.id);
        return ratingsOf(league.id);
      },
      rowsShown: (rows) => rows.filter((row) => row.rating !== null).length,
    });
  });
});

describe('the rating window\'s order (#2947)', () => {
  it("orders a slot's Games newest first by their Match's kickoff, not Game 1's own column, which a seated bracket leaves null and a moved kickoff leaves stale", async () => {
    const { ratingFacts: facts } = integrationAdapters();
    const fixture = await ratedLeague({ teams: 4, playersPerTeam: 1, weeks: 1 });
    const [earlier, later] = fixture.weeks[0]?.games ?? [];
    const prisma = getPrisma();
    const kickoff = (await prisma.sportEventRoundMatch.findUniqueOrThrow({ where: { id: earlier.matchId }, select: { scheduledDate: true } })).scheduledDate ?? new Date();
    // The second Match kicks off three hours later; Game 1's own columns say otherwise.
    await prisma.sportEventRoundMatch.update({ where: { id: later.matchId }, data: { scheduledDate: new Date(kickoff.getTime() + 3 * 60 * 60 * 1000) } });
    await prisma.sportEventRoundMatchGame.update({ where: { id: later.id }, data: { scheduledDate: null, scheduledDatePrecision: null } });
    await prisma.sportEventRoundMatchGame.update({ where: { id: earlier.id }, data: { scheduledDate: new Date(kickoff.getTime() + 5 * 60 * 60 * 1000) } });
    const edition = await getAppPrisma().sportLeague.findUniqueOrThrow({ where: { id: fixture.league.id }, select: { currentSeasonId: true } });

    const history = await facts.findWindowGames(fixture.league.id, edition.currentSeasonId ?? '');

    expect(history.games.map((game) => game.sportEventRoundMatchGameId)).toEqual([later.id, earlier.id]);
  });

  it('orders the Games of slots that start together, or that have no start, by their kickoff and not by their slots\' ids', async () => {
    const { ratingFacts: facts } = integrationAdapters();
    const fixture = await ratedLeague({ teams: 2, playersPerTeam: 1, weeks: 2 });
    const prisma = getPrisma();
    // The slot whose id sorts last holds the later Game.
    const byId = [...fixture.weeks].sort((left, right) => (left.seasonSlotId < right.seasonSlotId ? -1 : 1)).map((week) => ({ seasonSlotId: week.seasonSlotId, game: expectDefined(week.games[0]) }));
    const firstById = expectDefined(byId.at(0));
    const lastById = expectDefined(byId.at(1));
    const startsAt = new Date(Date.UTC(2026, 9, 1));
    await prisma.sportEventRoundMatch.update({ where: { id: firstById.game.matchId }, data: { scheduledDate: new Date(Date.UTC(2026, 9, 2)) } });
    await prisma.sportEventRoundMatch.update({ where: { id: lastById.game.matchId }, data: { scheduledDate: new Date(Date.UTC(2026, 9, 5)) } });
    const { currentSeasonId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: fixture.league.id }, select: { currentSeasonId: true } });

    for (const dates of [{ startsAt, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: startsAt, endsAtPrecision: StartPrecision.DATE_TIME }, { startsAt: null, startsAtPrecision: null, endsAt: null, endsAtPrecision: null }]) {
      await prisma.sportLeagueSeasonCompetitionSlot.updateMany({ where: { id: { in: [firstById.seasonSlotId, lastById.seasonSlotId] } }, data: dates });

      const { games } = await facts.findWindowGames(fixture.league.id, expectDefined(currentSeasonId));

      expect(games.map((game) => game.sportEventRoundMatchGameId)).toEqual([lastById.game.id, firstById.game.id]);
    }
  });
});

describe('a field\'s stored ratings', () => {
  it('reads the rated players of an event\'s Season in one statement for 2 players as for 20, leaving out a team and an unrated player', async () => {
    await expectSameStatementCount({
      seed: async (playersPerTeam) => {
        const fixture = await ratedLeague({ teams: 2, playersPerTeam, weeks: 1 });
        await fixture.boxScore(1, () => 7);
        await service().rateLeague(fixture.league.id);
        return fixture;
      },
      call: async ({ players, teams, sportEventIdOf }) => integrationAdapters().fieldRatings.findFieldRatings(sportEventIdOf(1), [...players, ...teams].map((row) => row.id)),
      rowsShown: (rated) => rated.size,
    });
  });
});

describe('the rating store\'s empty answers', () => {
  it('answers no league, no as-of slot and no window Games for a league or Season it does not know, and writes nothing when given nothing', async () => {
    const { playerRatings: ratings, ratingFacts: facts } = integrationAdapters();
    const fixture = await ratedLeague({ teams: 1, playersPerTeam: 1, weeks: 1 });
    const before = await ratingsOf(fixture.league.id);

    await expect(facts.findLeague(randomUUID())).resolves.toBeNull();
    await expect(facts.findAsOfSeasonSlotId(randomUUID())).resolves.toBeNull();
    await expect(facts.findWindowGames(fixture.league.id, randomUUID())).resolves.toEqual({ games: [], playerSides: [] });
    await ratings.writeRatings({ writes: [], ratingAsOfSeasonSlotId: null, ratedAt: new Date(), jobs: [] });

    await expect(ratingsOf(fixture.league.id)).resolves.toEqual(before);
    await expect(getPrisma().backgroundJob.count({ where: { payload: { path: ['sportLeagueId'], equals: fixture.league.id } } })).resolves.toBe(0);
  });

  it('[leaves-others] reads one league\'s own rows in each owner\'s part, one statement each however many slots or Games are asked for, and nothing for none (#3994)', async () => {
    const { sportLeagues, sportLeagueSeasons, playerRatings, slotPlays, gamePlayerStats, gamePlayerScores } = integrationAdapters();
    const [fixture, other] = [await ratedLeague({ teams: 2, playersPerTeam: 1, weeks: 2 }), await ratedLeague({ teams: 2, playersPerTeam: 1, weeks: 1 })];
    for (const each of [fixture, other]) await each.boxScore(1, () => 7);
    const [{ currentSeasonId, platformScoringProfileId }, position, seasonTeams] = await Promise.all([
      getPrisma().sportLeague.findUniqueOrThrow({ where: { id: fixture.league.id }, select: { currentSeasonId: true, platformScoringProfileId: true } }),
      getPrisma().sportLeaguePosition.findFirstOrThrow({ where: { sportLeagueId: fixture.league.id }, select: { id: true } }),
      getPrisma().sportLeagueSeasonTeam.findMany({ where: { sportLeagueId: fixture.league.id }, select: { id: true, participantId: true } }),
    ]);
    const seasonId = expectDefined(currentSeasonId);
    const newestFirst = [...fixture.weeks].reverse().map((week) => week.seasonSlotId);
    const scoredGame = expectDefined(fixture.weeks[0]?.games[0]);

    const reads = {
      positions: await recordStatements(() => sportLeagues.findRatedPositions(fixture.league.id)),
      latest: await recordStatements(() => sportLeagueSeasons.findLatestCompletedSlotId(fixture.league.id)),
      slots: await recordStatements(() => sportLeagueSeasons.findRatingWindowSlots(fixture.league.id, seasonId)),
      teams: await recordStatements(() => sportLeagueSeasons.findTeamsOfSeason(seasonId)),
      stored: await recordStatements(() => playerRatings.findStoredRatings(seasonId, [position.id])),
      games: await recordStatements(() => slotPlays.findCompletedGames(newestFirst)),
      sides: await recordStatements(() => gamePlayerStats.findPlayerSides(fixture.league.id, newestFirst)),
      scores: await recordStatements(() => gamePlayerScores.findScoresUnder(expectDefined(platformScoringProfileId), fixture.weeks.flatMap((week) => week.games.map((game) => game.id)))),
    };

    expect(reads.positions.result).toEqual(new Map([[position.id, 10]]));
    expect(reads.latest.result).toBe(newestFirst[0]);
    expect(reads.slots.result.map((slot) => slot.seasonSlotId).sort()).toEqual([...newestFirst].sort());
    expect(reads.teams.result).toEqual(new Map(seasonTeams.map((team) => [team.id, team.participantId])));
    expect(reads.stored.result.map((row) => row.participantId).sort()).toEqual(fixture.players.map((player) => player.id).sort());
    expect(reads.games.result.map((game) => game.seasonSlotId).sort()).toEqual([...newestFirst].sort());
    expect(reads.sides.result.map((side) => side.participantId).sort()).toEqual(fixture.players.map((player) => player.id).sort());
    expect(reads.scores.result).toEqual({ gameIdsScored: new Set([scoredGame.id]), scoreByGameAndPlayer: new Map([[scoredGame.id, new Map(fixture.players.map((player) => [player.id, 7]))]]) });
    expect(Object.fromEntries(Object.entries(reads).map(([name, { statements }]) => [name, statements.length]))).toEqual({ positions: 1, latest: 1, slots: 2, teams: 1, stored: 1, games: 1, sides: 1, scores: 1 });

    const none = await recordStatements(() => Promise.all([
      playerRatings.findStoredRatings(seasonId, []), slotPlays.findCompletedGames([]), gamePlayerStats.findPlayerSides(fixture.league.id, []), sportLeagueSeasons.findOpenWeekSlots(fixture.league.id, seasonId, []),
    ]));
    expect(none).toMatchObject({ result: [[], [], [], []], statements: [] });
  });

  it('writes ratings with no job alongside, keeping each row\'s rating, as-of slot and rating time', async () => {
    const { playerRatings: ratings } = integrationAdapters();
    const fixture = await ratedLeague({ teams: 1, playersPerTeam: 2, weeks: 1 });
    const rows = await getPrisma().sportLeagueSeasonTeamRosterPlayer.findMany({ where: { sportLeagueId: fixture.league.id }, select: { id: true }, orderBy: { id: 'asc' } });
    const ratedAt = new Date('2026-12-01T12:00:00.000Z');

    await asJobUnit(() => ratings.writeRatings({ writes: rows.map((row, index) => ({ rosterRowId: row.id, rating: index + 4.5 })), ratingAsOfSeasonSlotId: null, ratedAt, jobs: [] }));

    const written = await getPrisma().sportLeagueSeasonTeamRosterPlayer.findMany({ where: { sportLeagueId: fixture.league.id }, select: { rating: true, ratingAsOfSeasonSlotId: true, ratedAt: true }, orderBy: { id: 'asc' } });
    expect(written).toEqual([
      { rating: 4.5, ratingAsOfSeasonSlotId: null, ratedAt },
      { rating: 5.5, ratingAsOfSeasonSlotId: null, ratedAt },
    ]);
  });
});

/**
 * The league's box score backfill (#2029) over the real rating windows and job table, with the
 * league's provider mapping, its player-pick offer and its Season state given, and a box score read
 * that writes the week's box score for the Games it is asked for, as the provider would.
 */
async function backfillOf(fixture: Awaited<ReturnType<typeof ratedLeague>>) {
  const prisma = getPrisma();
  await syncLeagueTo(prisma, fixture.league.id, 'nfl');
  const provider = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true } });
  const asked: string[][] = [];
  const leaseRenewals: number[] = [];
  const jobs = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: integrationOwners().jobQueue.backgroundJobs, currentStart: testCurrentJobStart });
  const deps: RatingBoxScoreBackfillDeps = {
    now: () => new Date(),
    recheckMs: TEST_TUNING.checkEvery.fastMs,
    sportLeagues: integrationAdapters(getAppPrisma()).sportLeagueSyncs,
    ratings: service(),
    dueWork: {
      findPlayerPickLeagueIds: async () => new Set([fixture.league.id]),
      findSeasonSpans: async () => [],
    },
    schedule: { getConfig: async () => ({ BOX_SCORES: { enabled: true, intervals: { IN_SEASON: { intervalMinutes: 15 }, OFFSEASON: { intervalMinutes: 15 } } }, seasonLeadDays: 0 }) },
    jobHistory: integrationOwners().jobQueue.backgroundJobs,
    boxScores: boxScoresAnswering(async (_sportLeagueId, _sportEventId, gameIds) => {
      asked.push([...gameIds]);
      const week = fixture.weeks.findIndex((candidate) => candidate.games.some((game) => gameIds.includes(game.id))) + 1;
        await fixture.boxScore(week, () => 6);
        return { planHasStats: true, gamesRead: gameIds.length, usedRows: gameIds.length, playersNotInGame: 0, playersNotInGameTeamUnmapped: 0, playersUnmapped: 0, gamesChangedAfterSettlement: 0, writeDiagnostics: emptySyncWriteDiagnostics() };
    }),
    jobs,
  };
  const answering = new RatingBoxScoreBackfill(deps);
  /** The backfill job as the runner ends it: its own next run is written to the job table. */
  const backfill = { run: (...args: Parameters<RatingBoxScoreBackfill['fetch']>) => endJobAnswer(() => fetchThenWrite(answering.fetch(...args))) };
  /** Takes the league's waiting backfill job off the table, as the runner's claim does, and answers its payload. */
  const claimBackfill = async () => {
    const job = await prisma.backgroundJob.findFirst({ where: { type: BackgroundJobType.BACKFILL_RATING_BOX_SCORES, status: BackgroundJobStatus.QUEUED, sportLeagueId: fixture.league.id } });
    if (job === null) return null;
    await prisma.backgroundJob.delete({ where: { id: job.id } });
    return BackfillRatingBoxScoresJobPayloadSchema.parse(job.payload);
  };
  const context = { renewLease: async () => { leaseRenewals.push(1); return true; } };
  return { deps, backfill, claimBackfill, context, asked, leaseRenewals, providerId: provider.id };
}

describe('the box score backfill of rating windows', () => {
  it('reads each rating-window Game with no box score, one event a run, newest first, and no Game with one or outside every window', async () => {
    const fixture = await ratedLeague({ teams: 2, playersPerTeam: 2, weeks: 6 });
    await fixture.boxScore(4, () => 9);
    const run = await backfillOf(fixture);

    await service().rateLeague(fixture.league.id);
    for (let payload = await run.claimBackfill(); payload !== null; payload = await run.claimBackfill()) {
      await run.backfill.run(payload, run.context);
    }

    const gamesOf = (week: number) => expectDefined(fixture.weeks[week - 1], `week ${String(week)}`).games.map((game) => game.id);
    expect(run.asked).toEqual([gamesOf(6), gamesOf(5), gamesOf(3)]);
    expect(run.leaseRenewals).toHaveLength(3);
  });

  it('gives way while any provider\'s sync job is due, reading nothing and asking to run again later, and reads once that sync has run', async () => {
    const fixture = await ratedLeague({ teams: 2, playersPerTeam: 1, weeks: 1 });
    const run = await backfillOf(fixture);
    const dueSync = await getPrisma().backgroundJob.create({
      data: { type: BackgroundJobType.SYNC_EVENT_SCORES, payload: { sportEventId: fixture.sportEventIdOf(1) }, runAt: new Date(Date.now() - 60_000), trigger: 'SCHEDULE', startedAs: 'FOLLOW_UP' },
    });
    const payload = { sportLeagueId: fixture.league.id, askedGameIds: [] };

    const gaveWay = await run.backfill.run(payload, run.context).catch((error: unknown) => error);
    expect(jobDeferredUntilOf(gaveWay)).toBeInstanceOf(Date);
    expect(run.asked).toEqual([]);

    await getPrisma().backgroundJob.update({ where: { id: dueSync.id }, data: { status: BackgroundJobStatus.SUCCEEDED, completedAt: new Date() } });
    await run.backfill.run(payload, run.context);
    expect(run.asked).toHaveLength(1);
    expect(run.leaseRenewals).toHaveLength(1);
  });
});

/**
 * The league's box score backfill reading through the app's own box score sync and stat writer
 * (#2918), only the provider stood in for: it answers `receptionsOf` for each player of each Game
 * it is asked for, every team, player and Game mapped to a feed id first. The jobs the stat write
 * raises run on a runner of their own with the app's scoring and rating; the tier set build and
 * the next backfill a rating queues are not this test's subject and do nothing.
 */
async function chainedBackfillOf(fixture: Awaited<ReturnType<typeof ratedLeague>>, receptionsOf: (player: { id: string; name: string }) => number | null) {
  const prisma = getPrisma();
  const run = await backfillOf(fixture);
  const teamFeedId = (index: number) => `T${String(index)}`;
  const playerFeedId = (index: number) => `P${String(index)}`;
  await prisma.sportLeagueParticipantProviderMapping.createMany({
    data: [
      ...fixture.teams.map((team, index) => ({ participantId: team.id, sportLeagueId: fixture.league.id, participantType: ParticipantType.TEAM, providerId: run.providerId, externalId: teamFeedId(index) })),
      ...fixture.players.map((player, index) => ({ participantId: player.id, sportLeagueId: fixture.league.id, participantType: ParticipantType.INDIVIDUAL, providerId: run.providerId, externalId: playerFeedId(index) })),
    ],
  });
  const games = fixture.weeks.flatMap((week) => week.games);
  for (const [index, game] of games.entries()) {
    await mapGameAtProvider(prisma, game, `G${String(index)}`);
  }
  const playersPerTeam = fixture.players.length / fixture.teams.length;
  const lines = (providerGameIds: readonly string[]): ProviderPlayerGameStats[] => providerGameIds.flatMap((providerGameId) => {
    const game = games.at(Number(providerGameId.slice(1)));
    return fixture.players.flatMap((player, index) => {
      const team = fixture.teams.at(Math.floor(index / playersPerTeam));
      const value = receptionsOf(player);
      if (game === undefined || team === undefined || !game.sideOfTeam.has(team.id) || value === null) return [];
      return [{ providerGameId, playerExternalId: playerFeedId(index), playerName: player.name, teamExternalId: teamFeedId(fixture.teams.indexOf(team)), stats: [{ stat: SportStat.RECEPTIONS, value }] }];
    });
  });
  const boxScores = new GameBoxScoreSync({
    mappings: integrationAdapters().participantProviderMappings, playerPickContests: integrationAdapters().playerPickContests,
    years: integrationAdapters().championshipYears,
    overrides: integrationAdapters(getAppPrisma()).adminOverrides,
    now: () => new Date(),
    sportLeagues: integrationAdapters(getAppPrisma()).sportLeagueSyncs,
    sportEvents: eventsReadBy('2026'),
    boxScoreSource: { listBoxScores: async (_sportLeagueId, _eventReadId, providerGameIds) => allRead(lines(providerGameIds)) },
    stats: integrationOwners().events.gamePlayerStats,
    findings: integrationSyncFindings(),
    ...integrationBoxScoreScoring(getAppPrisma()),
  });
  const answering = new RatingBoxScoreBackfill({ ...run.deps, boxScores });
  const backfill = { run: (...args: Parameters<RatingBoxScoreBackfill['fetch']>) => endJobAnswer(() => fetchThenWrite(answering.fetch(...args), new PrismaUnitOfWork(getAppPrisma(), JOB_UNIT_OF_WORK))) };
  const scores = calledVia(new GamePlayerScoreService({ now: () => new Date(), scores: integrationOwners().playerScores.gamePlayerScores, contests: integrationOwners().contests.playerPickContests, profiles: integrationOwners().profiles.platformScoringProfiles, stats: integrationOwners().events.gamePlayerStats, eventRows: integrationAdapters().sportEvents, eventResults: integrationEventResults() }), viaJobHandler);
  const runner = integrationBackgroundJobs().runWith({
    SCORE_GAME_PLAYERS: async (payload) => ({ changedCount: (await scores.scoreGames(payload)).rowsWritten }),
    RATE_LEAGUE_PLAYERS: async (payload) => ({ changedCount: (await service().rateLeague(payload.sportLeagueId)).ratingsChanged }),
    BUILD_PLAYER_TIER_SETS: async () => ({ changedCount: 0 }),
    BACKFILL_RATING_BOX_SCORES: async () => ({ changedCount: 0 }),
  });
  // A rating is the league's job, a scoring its event's.
  const sportEventIds = [...new Set(games.map((game) => game.sportEventId))];
  const jobsOf = async (type: BackgroundJobType) => prisma.backgroundJob.findMany({
    where: { type, OR: [{ sportLeagueId: fixture.league.id }, { sportEventId: { in: sportEventIds } }] },
    select: { status: true },
  });
  return { ...run, backfill, fetch: (...args: Parameters<RatingBoxScoreBackfill['fetch']>) => viaJobHandler(() => answering.fetch(...args)), runner, jobsOf };
}

describe('the box score backfill rating its league through the handler map (#2918)', () => {
  it('a backfill run that writes stat rows queues no rating itself: the stat write scores them in its unit of work, and that scoring rates the league once the jobs run', async () => {
    const fixture = await ratedLeague({ teams: 2, playersPerTeam: 1, weeks: 2 });
    await fixture.boxScore(1, () => 9);
    const run = await chainedBackfillOf(fixture, () => 30);
    await service().rateLeague(fixture.league.id);
    await getPrisma().backgroundJob.deleteMany({ where: { sportLeagueId: fixture.league.id } });
    const before = await ratingsOf(fixture.league.id);

    await run.backfill.run({ sportLeagueId: fixture.league.id, askedGameIds: [] }, run.context);

    await expect(run.jobsOf(BackgroundJobType.SCORE_GAME_PLAYERS)).resolves.toEqual([]);
    await expect(run.jobsOf(BackgroundJobType.RATE_LEAGUE_PLAYERS)).resolves.toEqual([{ status: BackgroundJobStatus.QUEUED }]);

    await run.runner.drain();

    await expect(run.jobsOf(BackgroundJobType.RATE_LEAGUE_PLAYERS)).resolves.toEqual([{ status: BackgroundJobStatus.SUCCEEDED }]);
    const after = await ratingsOf(fixture.league.id);
    // Week 2's missing Game counted 0 and was dropped; its 30 receptions now count, so every rating rises.
    expect(after.map((row, index) => (row.rating ?? 0) > (before[index]?.rating ?? Infinity))).toEqual(before.map(() => true));
  });

  it('keeps none of a backfill run\'s stat rows when its own next run cannot be queued, so the read and the run that follows it land together', async () => {
    const fixture = await ratedLeague({ teams: 2, playersPerTeam: 1, weeks: 3 });
    await fixture.boxScore(1, () => 9);
    const run = await chainedBackfillOf(fixture, () => 30);
    await service().rateLeague(fixture.league.id);
    await getPrisma().backgroundJob.deleteMany({ where: { sportLeagueId: fixture.league.id } });
    const statRows = () => getPrisma().sportEventRoundMatchGamePlayerStat.count({ where: { sportLeagueId: fixture.league.id } });
    const before = await statRows();
    const jobUnit = new PrismaUnitOfWork(getAppPrisma(), JOB_UNIT_OF_WORK);

    // As the runner runs it: the fetch with no unit of work open, then its write and its next run in one.
    const write = await run.fetch({ sportLeagueId: fixture.league.id, askedGameIds: [] }, run.context);
    await expect(whileTableRefuses(getPrisma(), 'background_jobs', 'INSERT', () => jobUnit.run(() => endJobAnswer(write)), 'NEW.type = \'BACKFILL_RATING_BOX_SCORES\''))
      .rejects.toThrow('test refuses INSERT on background_jobs');

    await expect(statRows()).resolves.toBe(before);
    await expect(run.jobsOf(BackgroundJobType.RATE_LEAGUE_PLAYERS)).resolves.toEqual([]);
  });

  it('a backfill run whose read writes no stat row rates nothing', async () => {
    const fixture = await ratedLeague({ teams: 2, playersPerTeam: 1, weeks: 2 });
    await fixture.boxScore(1, () => 9);
    const run = await chainedBackfillOf(fixture, () => null);
    await service().rateLeague(fixture.league.id);
    await getPrisma().backgroundJob.deleteMany({ where: { sportLeagueId: fixture.league.id } });

    await run.backfill.run({ sportLeagueId: fixture.league.id, askedGameIds: [] }, run.context);
    await run.runner.drain();

    await expect(run.jobsOf(BackgroundJobType.SCORE_GAME_PLAYERS)).resolves.toEqual([]);
    await expect(run.jobsOf(BackgroundJobType.RATE_LEAGUE_PLAYERS)).resolves.toEqual([]);
  });
});

describe('RATE_LEAGUE_PLAYERS job', () => {
  it('[run-twice] a second rating of the league from the same box scores writes no rating or rating time, and queues only the tier set build its rating time names', async () => {
    const { league, boxScore } = await ratedLeague({ teams: 2, playersPerTeam: 2, weeks: 2 });
    for (const week of [1, 2]) {
      await boxScore(week, (player) => (player.name === 'Player 0-0' ? 4 + week : 3));
    }
    const rating = calledVia(new PlayerRatingService({ now: () => new Date(), facts: integrationAdapters().ratingFacts, ratings: integrationAdapters().playerRatings, domainEvents: testDomainEvents({ queue: integrationBackgroundJobs().queue }), findings: integrationSyncFindings() }), viaJobUnit);

    await expect(rating.rateLeague(league.id)).resolves.toMatchObject({ playersRated: 4, ratingsChanged: 4 });

    const jobsBefore = await getPrisma().backgroundJob.findMany({ select: { id: true } });
    await expect(expectSecondRunWritesNothing(() => rating.rateLeague(league.id), {
      addsOnly: { background_jobs: 'each rating queues a tier set build stamped with its rating time: a box score read since may leave every rating as it was, and the build waits for a rating made after that read (#2688)' },
    })).resolves.toMatchObject({ playersRated: 4, ratingsChanged: 0 });
    const added = await getPrisma().backgroundJob.findMany({ where: { id: { notIn: jobsBefore.map((job) => job.id) } }, select: { type: true } });
    expect(added).toEqual([{ type: BackgroundJobType.BUILD_PLAYER_TIER_SETS }]);
  });
});

describe('BACKFILL_RATING_BOX_SCORES job', () => {
  it('[run-twice] a retry after the backfill read the last missing week reads no Game again and writes no stat row', async () => {
    const fixture = await ratedLeague({ teams: 2, playersPerTeam: 2, weeks: 2 });
    await fixture.boxScore(1, () => 9);
    const run = await backfillOf(fixture);
    const payload = { sportLeagueId: fixture.league.id, askedGameIds: [] };

    await run.backfill.run(payload, run.context);
    expect(run.asked).toEqual([expectDefined(fixture.weeks[1], 'week 2').games.map((game) => game.id)]);

    await expectSecondRunWritesNothing(() => run.backfill.run(payload, run.context));
    expect(run.asked).toHaveLength(1);
  });
});
