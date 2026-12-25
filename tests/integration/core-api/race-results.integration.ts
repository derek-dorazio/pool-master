import { TEST_JOB_START, calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { testDomainEvents } from '../../support/domain-events';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { GameSideStatus, MatchStatus, ProviderCode, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncFindingStatus, SeasonSlotStatus, Sport, ProviderSyncKind, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { selectSyncProvider } from '../../support/league-sync';
import type { EventDerivations } from '../../../packages/core-api/src/modules/events/event-derivations';
import type { FieldSideWrite, FieldStandingWrite } from '@poolmaster/shared/db';
import { ContestLeaderboardResponseSchema } from '@poolmaster/shared/dto';
import { PrismaFieldGameRepository, PrismaSportEventParticipantRepository, PrismaSportEventRoundRepository } from '../../../packages/core-api/src/adapters';
import { readFieldMatchIds } from '../../../packages/core-api/src/adapters/field-match-read';
import { createRoundRows } from '../../support/sport-event-rows';
import { createContestSettlementService } from '../../../packages/core-api/src/modules/contests/wiring';
import { createRaceResultService } from '../../../packages/core-api/src/modules/events/wiring';
import {
  cleanupTestData,
  createTestUser,
  getApp,
  getAppPrisma,
  getPrisma,
  integrationSyncFindings,
  setupIntegrationTests,
  teardownIntegrationTests,
  withBackgroundJobsFailing,
  integrationSettlementWiring, integrationAdapters,
  integrationEventDerivations,
  viaRootAdminWriteRoute, viaScoreSyncUnit,
  asWriteRoute,
} from '../helpers';
import { freshEventEdition } from '../../support/event-edition';
import { eventLiveStandingsJob } from '../../support/live-standings-jobs';
import { participantLeagueId } from '../../support/participant-league';
import { sportRowKeys } from '../../support/sport-rows';
import { contestOnEvents, contestTemplateId, entrySlotsCreate } from '../../support/contest-rows';
import { finishSlotsAndSettle } from '../finish-slots';
import { newScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { createSlottedEvent } from '../../support/slotted-events';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { recordingDerivations } from '../../support/event-derivations';
import { resultsVersionsSince } from '../results-version';
import { scoreOfText } from '../../support/score-text';
import { expectDefined } from '../../support/expect-defined';

// The finish-position extension (#622) against real Postgres: what a finishing order leaves in
// the tables, that it is all or none, the constraints the table holds on its own, and a horse
// racing contest read and settled from the feed's order. No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const RUNNERS = ['Arrow', 'Bolt', 'Comet', 'Drift'];

/** A completed horse race with four runners on its field, the last one scratched. */
async function seedRace(status: 'SCHEDULED' | 'COMPLETED' = 'COMPLETED') {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  // cleanupTestData clears the sports table, the migration's reference row with it.
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.HORSE_RACING },
    create: { sport: Sport.HORSE_RACING, ...sportRowKeys(Sport.HORSE_RACING) },
    update: {},
  });
  const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma, { sport: Sport.HORSE_RACING })), name: `Harbour Stakes ${suffix}`, status, slots: [{ startsAt: new Date('2026-05-02T22:00:00.000Z'), endsAt: new Date('2026-05-02T22:05:00.000Z') }] });
  await asWriteRoute(() => createRoundRows(prisma, new PrismaSportEventRoundRepository(getAppPrisma()), event, [{ roundNumber: 1, scheduledDate: event.startDate }]));
  const field = [];
  for (const [index, name] of RUNNERS.entries()) {
    const participant = await prisma.sportLeagueParticipant.create({
      data: { sportLeagueId: await participantLeagueId(prisma, sport.id), name: `${name} ${suffix}`, participantType: 'INDIVIDUAL' },
    });
    field.push(await prisma.sportEventParticipant.create({
      data: { sportEventId: event.id, participantId: participant.id, status: index < 3 ? 'ACTIVE' : 'WITHDRAWN' },
    }));
  }
  const [arrow, bolt, comet, drift] = field;
  return { prisma, suffix, event, arrow, bolt, comet, drift };
}

const write = (sportEventParticipantId: string, position: number | null, status: GameSideStatus = GameSideStatus.FINISHED): FieldSideWrite => ({
  sportEventParticipantId, position, status, startPosition: null, score: null, scoreToPar: null, periodsCompleted: null,
});
const AT = new Date('2026-05-02T22:30:00.000Z');
const standing = (sportEventParticipantId: string, position: number | null): FieldStandingWrite => ({
  sportEventParticipantId,
  position,
  displayPosition: position === null ? null : String(position),
  status: 'COMPLETE',
  asOf: AT,
  total: null,
  scoreToPar: null,
});

/**
 * The FIELD Game repository as the race result service writes a race (#2008): the race is the
 * event's round 1, its one Game COMPLETED once the result is official.
 */
function raceRepository() {
  const repo = new PrismaFieldGameRepository(getAppPrisma());
  return {
    applyOrder: async (sportEventId: string, order: { sides: FieldSideWrite[]; isOfficial: boolean; at: Date; standings: FieldStandingWrite[]; jobs?: BackgroundJobRequest[] }) =>
      repo.applyResults(sportEventId, { standingsBefore: await repo.findStandings(sportEventId),
        writtenAt: new Date(),
        games: [{
          roundNumber: 1,
          status: order.isOfficial ? MatchStatus.COMPLETED : MatchStatus.IN_PROGRESS,
          completedAt: order.isOfficial ? order.at : null,
          sides: order.sides,
        }],
        standings: order.standings,
        jobs: order.jobs,
      }),
    findBySportEvent: async (sportEventId: string) => (await repo.findResults(sportEventId))
      .map((result) => ({ ...result, isOfficial: result.gameStatus === MatchStatus.COMPLETED })),
  };
}

describe('FieldGameRepository — the race as a FIELD match', () => {
  it('stores the results and each runner\'s standing, and reads back only the event\'s own results', async () => {
    const { prisma, event, arrow, bolt } = await seedRace();
    const other = await seedRace();
    const repo = raceRepository();

    await repo.applyOrder(event.id, {
      sides: [write(arrow.id, 1), { ...write(bolt.id, 2), startPosition: 5 }],
      isOfficial: false,
      at: AT,
      standings: [standing(arrow.id, 1), standing(bolt.id, 2)],
    });
    await repo.applyOrder(other.event.id, { sides: [write(other.arrow.id, 1)], isOfficial: false, at: AT, standings: [] });

    const results = await repo.findBySportEvent(event.id);
    expect(results.map((result) => [result.sportEventParticipantId, result.position, result.startPosition, result.isOfficial]))
      .toEqual([
        [arrow.id, 1, null, false],
        [bolt.id, 2, 5, false],
      ].sort(([left], [right]) => String(left).localeCompare(String(right))));
    const standings = await prisma.sportEventParticipantStanding.findMany({ where: { sportEventParticipant: { sportEventId: event.id } } });
    expect(standings.map((row) => [row.sportEventParticipantId, row.position, row.status]))
      .toEqual(expect.arrayContaining([[arrow.id, 1, 'COMPLETE'], [bolt.id, 2, 'COMPLETE']]));
    expect(standings).toHaveLength(2);
  });

  it('holds the race as one FIELD match in the event\'s first round, one Game, and a side numbered 1 to n per runner', async () => {
    const { prisma, event, arrow, bolt, comet } = await seedRace();
    const repo = raceRepository();

    await repo.applyOrder(event.id, { sides: [write(arrow.id, 1), write(bolt.id, 2)], isOfficial: false, at: AT, standings: [] });
    await repo.applyOrder(event.id, { sides: [write(comet.id, 3)], isOfficial: false, at: AT, standings: [] });

    const matches = await prisma.sportEventRoundMatch.findMany({
      where: { sportEventId: event.id },
      select: { status: true, sportEventRound: { select: { roundNumber: true } }, games: { select: { gameNumber: true, status: true } }, sides: { select: { sideNumber: true, sportEventParticipantId: true }, orderBy: { sideNumber: 'asc' } } },
    });
    expect(matches).toEqual([{
      status: 'IN_PROGRESS',
      sportEventRound: { roundNumber: 1 },
      games: [{ gameNumber: 1, status: 'IN_PROGRESS' }],
      sides: [
        { sideNumber: 1, sportEventParticipantId: expect.any(String) },
        { sideNumber: 2, sportEventParticipantId: expect.any(String) },
        { sideNumber: 3, sportEventParticipantId: comet.id },
      ],
    }]);
  });

  it('makes every result of the race official, including runners the write does not name, and stamps the Game completed', async () => {
    const { prisma, event, arrow, bolt } = await seedRace();
    const repo = raceRepository();
    await repo.applyOrder(event.id, { sides: [write(arrow.id, 1), write(bolt.id, 2)], isOfficial: false, at: AT, standings: [] });

    await repo.applyOrder(event.id, { sides: [write(arrow.id, 1)], isOfficial: true, at: AT, standings: [] });

    expect((await repo.findBySportEvent(event.id)).map((result) => result.isOfficial)).toEqual([true, true]);
    await expect(prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId: event.id }, select: { status: true, completedAt: true } }))
      .resolves.toEqual({ status: 'COMPLETED', completedAt: AT });
  });

  it('makes the race official and rewrites the standings when the write names no results, keeping the results already stored', async () => {
    const { prisma, event, arrow, bolt } = await seedRace();
    const repo = raceRepository();
    await repo.applyOrder(event.id, { sides: [write(arrow.id, 1), write(bolt.id, 2)], isOfficial: false, at: AT, standings: [] });

    await repo.applyOrder(event.id, { sides: [], isOfficial: true, at: AT, standings: [standing(arrow.id, 1)] });

    expect((await repo.findBySportEvent(event.id)).map((result) => [result.position, result.isOfficial]))
      .toEqual(expect.arrayContaining([[1, true], [2, true]]));
    const standings = await prisma.sportEventParticipantStanding.findMany({ where: { sportEventParticipant: { sportEventId: event.id } } });
    expect(standings.map((row) => [row.sportEventParticipantId, row.position])).toEqual([[arrow.id, 1]]);
  });

  it('writes nothing when one result names a field row that does not exist', async () => {
    const { prisma, event, arrow } = await seedRace();
    const repo = raceRepository();

    await expect(repo.applyOrder(event.id, {
      sides: [write(arrow.id, 1), write(randomUUID(), 2)],
      isOfficial: false,
      at: AT,
      standings: [standing(arrow.id, 1)],
    })).rejects.toThrow();

    await expect(repo.findBySportEvent(event.id)).resolves.toEqual([]);
    await expect(prisma.sportEventRoundMatch.count({ where: { sportEventId: event.id } })).resolves.toBe(0);
    await expect(prisma.sportEventParticipantStanding.count({ where: { sportEventParticipantId: arrow.id } })).resolves.toBe(0);
  });

  it.each([
    ['a place below 1', { position: 0 }],
    ['a start position below 1', { startPosition: 0 }],
    ['a place on a runner that did not finish', { status: GameSideStatus.DID_NOT_FINISH, position: 2 }],
  ])('refuses %s at the database', async (_case, values) => {
    const { event, arrow } = await seedRace();
    const repo = raceRepository();
    await expect(repo.applyOrder(event.id, { sides: [{ ...write(arrow.id, 1), ...values }], isOfficial: false, at: AT, standings: [] })).rejects.toThrow();
  });

  it('reads no FIELD match ids, and runs no statement, for no events', async () => {
    await expect(readFieldMatchIds(getAppPrisma(), [])).resolves.toEqual([]);
  });

  it('reads no results for an event with no race yet', async () => {
    const { event } = await seedRace();
    await expect(raceRepository().findBySportEvent(event.id)).resolves.toEqual([]);
  });

  it('reads back a runner with no result yet beside a placed one, and numbers the next runner after the race\'s sides', async () => {
    const { prisma, event, arrow, bolt, comet } = await seedRace();
    const repo = raceRepository();
    // A runner the feed names with no result yet, beside a placed one.
    await repo.applyOrder(event.id, { sides: [write(arrow.id, 1), { ...write(bolt.id, null), status: null }], isOfficial: false, at: AT, standings: [] });

    await expect(repo.findBySportEvent(event.id).then((results) => results.map((result) => [result.sportEventParticipantId, result.status])))
      .resolves.toEqual(expect.arrayContaining([[arrow.id, GameSideStatus.FINISHED], [bolt.id, null]]));

    await repo.applyOrder(event.id, { sides: [write(comet.id, 3)], isOfficial: false, at: AT, standings: [] });
    await expect(prisma.sportEventRoundMatchSide.findFirstOrThrow({ where: { sportEventParticipantId: comet.id }, select: { sideNumber: true } })).resolves.toEqual({ sideNumber: 3 });
  });

  it('refuses a race on an event with no round, writing nothing', async () => {
    const { prisma, event, arrow } = await seedRace();
    await prisma.sportEventRound.deleteMany({ where: { sportEventId: event.id } });

    await expect(raceRepository().applyOrder(event.id, { sides: [write(arrow.id, 1)], isOfficial: false, at: AT, standings: [standing(arrow.id, 1)] }))
      .rejects.toThrow(`Sport event ${event.id} has no round 1 to hold its results.`);
    await expect(prisma.sportEventParticipantStanding.count({ where: { sportEventParticipantId: arrow.id } })).resolves.toBe(0);
  });

  it('refuses a write to a race whose Game 1 is missing, leaving its results as they were', async () => {
    const { prisma, event, arrow, bolt } = await seedRace();
    const repo = raceRepository();
    await repo.applyOrder(event.id, { sides: [write(arrow.id, 1)], isOfficial: false, at: AT, standings: [] });
    await prisma.sportEventRoundMatchGame.deleteMany({ where: { sportEventId: event.id } });

    await expect(repo.applyOrder(event.id, { sides: [write(bolt.id, 2)], isOfficial: true, at: AT, standings: [] })).rejects.toThrow('has no Game');
    await expect(prisma.sportEventRoundMatchSide.count({ where: { sportEventParticipantId: bolt.id } })).resolves.toBe(0);
  });

  it('removes a runner\'s side and result with its field row', async () => {
    const { prisma, event, arrow } = await seedRace();
    const repo = raceRepository();
    await repo.applyOrder(event.id, { sides: [write(arrow.id, 1)], isOfficial: false, at: AT, standings: [] });

    await asWriteRoute(() => new PrismaSportEventParticipantRepository(getAppPrisma()).delete(arrow.id));

    await expect(prisma.sportEventRoundMatchSide.count({ where: { sportEventParticipantId: arrow.id } })).resolves.toBe(0);
    await expect(repo.findBySportEvent(event.id)).resolves.toEqual([]);
  });
});

describe('FieldGameRepository — the leaderboard rebuild a result carries (#1466)', () => {
  it('commits the live standings job with the result', async () => {
    const { prisma, event, arrow } = await seedRace();
    const repo = raceRepository();

    await repo.applyOrder(event.id, { sides: [write(arrow.id, 1)], isOfficial: true, at: AT, standings: [standing(arrow.id, 1)], jobs: [eventLiveStandingsJob(event.id, TEST_JOB_START)] });

    await expect(prisma.backgroundJob.count({ where: { dedupeKey: eventLiveStandingsJob(event.id, TEST_JOB_START).dedupeKey } })).resolves.toBe(1);
  });

  it('stores no result and no standing when the live standings job cannot be written', async () => {
    const { prisma, event, arrow } = await seedRace();
    const repo = raceRepository();

    await expect(withBackgroundJobsFailing('SPORT_EVENT_LIVE_STANDINGS', () => repo.applyOrder(event.id, {
      sides: [write(arrow.id, 1)], isOfficial: true, at: AT, standings: [standing(arrow.id, 1)], jobs: [eventLiveStandingsJob(event.id, TEST_JOB_START)],
    }))).rejects.toThrow();

    await expect(repo.findBySportEvent(event.id)).resolves.toEqual([]);
    await expect(prisma.sportEventParticipantStanding.count({ where: { sportEventParticipantId: arrow.id } })).resolves.toBe(0);
  });
});

/**
 * The race's finishing order as the feed sends it (#2045): the event's league reads its scores
 * from BALLDONTLIE's `f1` league, which plays the Race session, and each runner carries a feed id
 * mapped to them. Written by the one writer of a race's results (`persistSessionUpdatesForSportEvent`),
 * then derived as the score publisher derives its batch.
 */
async function feedOrder(
  sportEventId: string,
  order: { isOfficial: boolean; rows: ReadonlyArray<{ participantId: string; resultStatus: GameSideStatus; finishPosition: number | null }> },
  derivations: Pick<EventDerivations, 'afterWrite'> = integrationEventDerivations(),
): Promise<void> {
  const prisma = getPrisma();
  const event = await prisma.sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { sportLeagueId: true, startDate: true } });
  const providerLeague = await prisma.providerLeague.findFirstOrThrow({ where: { code: 'f1', provider: { code: ProviderCode.BALLDONTLIE } }, select: { id: true, providerId: true } });
  const mapping = await prisma.sportLeagueProviderMapping.upsert({
    where: { sportLeagueId_providerLeagueId: { sportLeagueId: event.sportLeagueId, providerLeagueId: providerLeague.id } },
    create: { sportLeagueId: event.sportLeagueId, providerLeagueId: providerLeague.id, sessionTypes: { create: [{ providerSessionType: 'Race' }] } },
    update: {},
    select: { id: true },
  });
  await selectSyncProvider(prisma, event.sportLeagueId, mapping.id, [ProviderSyncKind.SCORES]);
  await prisma.sportLeagueParticipantProviderMapping.createMany({
    data: order.rows.map((row) => ({ providerId: providerLeague.providerId, participantType: 'INDIVIDUAL' as const, externalId: row.participantId, participantId: row.participantId, sportLeagueId: event.sportLeagueId })),
    skipDuplicates: true,
  });
  const service = calledVia(createRaceResultService(integrationAdapters(), integrationSyncFindings(), derivations), viaRootAdminWriteRoute, { persistSessionUpdatesForSportEvent: viaScoreSyncUnit });
  const { changed } = await service.persistSessionUpdatesForSportEvent(sportEventId, [{
    providerSessionId: `race-${sportEventId}`,
    sessionType: 'Race',
    startsAt: event.startDate.toISOString(),
    isOfficial: order.isOfficial,
    runners: order.rows.map((row) => ({ participantExternalId: row.participantId, status: row.resultStatus, position: row.finishPosition })),
  }], ProviderCode.BALLDONTLIE);
  // What the score publisher runs once the batch is written.
  for (const change of changed) await derivations.afterWrite([change.sportEventId], change.wrote, [], change.results);
}

describe('horse racing contest — read and settled from the finishing order', () => {
  async function seedContest() {
    const race = await seedRace();
    const { prisma, suffix, event, arrow, bolt, comet, drift } = race;
    const owner = await createTestUser({ displayName: `Race Owner ${suffix}` });
    const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `HRS${suffix.toUpperCase()}`, name: `Paddock League ${suffix}` } });
    await prisma.leagueMembership.create({
      data: { leagueId: league.id, userId: owner.user.id, role: 'COMMISSIONER', status: 'ACTIVE', joinedAt: new Date() },
    });
    const [squadOne, squadTwo] = await Promise.all([1, 2].map((number) => prisma.squad.create({
      data: { leagueId: league.id, createdBy: owner.user.id, name: `Stable ${number} ${suffix}` },
    })));
    const contest = await prisma.contest.create({
      data: {
        leagueId: league.id, ...(await contestOnEvents(prisma, [event.id])), name: `Win Place Show ${suffix}`,
        status: 'ACTIVE', contestType: 'BUDGET_PICK',
      },
    });
    await prisma.contestConfiguration.create({
      data: {
        scoringConfigurationId: await newScoringConfigurationId(prisma, {
          scoringDefinition: 'FINISH_POSITION_POINTS',
          settings: { places: [{ place: 1, points: 5 }, { place: 2, points: 3 }, { place: 3, points: 1 }], didNotFinishPoints: 0 },
        }),
        contestId: contest.id,
        templateId: await contestTemplateId(prisma, contest.id),
        rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: 'BUDGET_PICK', rosterSize: 2, countedScores: 2 }),
      },
    });
    const [winners, scratch] = await Promise.all([
      prisma.contestEntry.create({ data: { contestId: contest.id, squadId: squadOne.id, entryNumber: 1, name: 'Arrow and Comet', slots: await entrySlotsCreate(prisma, contest.id, { status: 'SUBMITTED', submittedAt: new Date() }) } }),
      prisma.contestEntry.create({ data: { contestId: contest.id, squadId: squadTwo.id, entryNumber: 1, name: 'Bolt and Drift', slots: await entrySlotsCreate(prisma, contest.id, { status: 'SUBMITTED', submittedAt: new Date() }) } }),
    ]);
    await prisma.contestEntryPick.createMany({
      data: [
        { entryId: winners.id, sportEventParticipantId: arrow.id },
        { entryId: winners.id, sportEventParticipantId: comet.id },
        { entryId: scratch.id, sportEventParticipantId: bolt.id },
        { entryId: scratch.id, sportEventParticipantId: drift.id },
      ],
    });
    return { ...race, owner, contest, winners, scratch };
  }

  const officialOrder = (race: { arrow: { participantId: string }; bolt: { participantId: string }; comet: { participantId: string } }) => ({
    isOfficial: true,
    rows: [
      { participantId: race.arrow.participantId, resultStatus: GameSideStatus.FINISHED, finishPosition: 1, startPosition: null },
      { participantId: race.bolt.participantId, resultStatus: GameSideStatus.FINISHED, finishPosition: 2, startPosition: null },
      { participantId: race.comet.participantId, resultStatus: GameSideStatus.FINISHED, finishPosition: 3, startPosition: null },
    ],
  });

  it('ranks entries by points, higher first, with a scratched pick scoring the did-not-finish points', async () => {
    const seeded = await seedContest();
    const { suffix, event, owner, contest, winners, scratch } = seeded;
    await feedOrder(event.id, officialOrder(seeded));

    const response = await getApp().inject({ method: 'GET', url: `/api/v1/contests/${contest.id}/leaderboard`, headers: owner.headers });

    expect(response.statusCode).toBe(200);
    const board = ContestLeaderboardResponseSchema.parse(response.json());
    expect(board.scoringDefinitionId).toBe('FINISH_POSITION_POINTS');
    expect(board.entries.map((entry) => [entry.entryId, entry.displayPosition, scoreOfText(entry.totalScoreText)])).toEqual([
      [winners.id, '1', 6],
      [scratch.id, '2', 3],
    ]);
    expect(board.participants.find((participant) => participant.participant.name === `Arrow ${suffix}`)?.race)
      .toMatchObject({ finishPosition: 1, resultStatus: 'FINISHED', isOfficial: true });
  });

  it('moves the event\'s results version once with the official order, and not when the same order is sent again (#3113)', async () => {
    const seeded = await seedContest();
    const moved = await resultsVersionsSince([seeded.event.id]);

    await feedOrder(seeded.event.id, officialOrder(seeded));
    await expect(moved()).resolves.toEqual([1]);
    await feedOrder(seeded.event.id, officialOrder(seeded));
    await expect(moved()).resolves.toEqual([1]);
  });

  it('scores nobody while the result is provisional, so every entry stands level at 0', async () => {
    const seeded = await seedContest();
    const { event, owner, contest } = seeded;
    await feedOrder(event.id, { ...officialOrder(seeded), isOfficial: false });

    const response = await getApp().inject({ method: 'GET', url: `/api/v1/contests/${contest.id}/leaderboard`, headers: owner.headers });

    const board = ContestLeaderboardResponseSchema.parse(response.json());
    // No points yet, so the live board stands level: each entry reads the level score (#2632).
    expect(board.standsLevel).toBe(true);
    expect(board.entries.map((entry) => entry.totalScoreText)).toEqual(['0', '0']);
  });

  it('settles the contest, freezing each entry\'s points as its standing total, and the completed board reads them back', async () => {
    const seeded = await seedContest();
    const { prisma, event, owner, contest, winners, scratch } = seeded;
    await feedOrder(event.id, officialOrder(seeded));

    await expect(finishSlotsAndSettle(calledVia(createContestSettlementService(integrationAdapters(), undefined, { domainEvents: testDomainEvents(), ...integrationSettlementWiring() }), viaJobHandler), event.id, { settleAt: new Date() }))
      .resolves.toEqual([expect.objectContaining({ contestId: contest.id, completed: true, standingsUpserted: 2 })]);

    const standings = await prisma.contestEntryStanding.findMany({
      where: { contestId: contest.id },
      orderBy: { position: 'asc' },
    });
    expect(standings.map((row) => [row.contestEntryId, row.position, row.totalScore])).toEqual([
      [winners.id, 1, 6],
      [scratch.id, 2, 3],
    ]);
    await expect(prisma.contest.findUniqueOrThrow({ where: { id: contest.id }, select: { status: true } }))
      .resolves.toEqual({ status: 'COMPLETED' });

    const response = await getApp().inject({ method: 'GET', url: `/api/v1/contests/${contest.id}/leaderboard`, headers: owner.headers });
    const board = ContestLeaderboardResponseSchema.parse(response.json());
    expect(board.entries.map((entry) => [entry.entryId, entry.displayPosition, scoreOfText(entry.totalScoreText)])).toEqual([
      [winners.id, '1', 6],
      [scratch.id, '2', 3],
    ]);
  });
});

describe('horse racing — a finishing order changed after its slot completed (18.B)', () => {
  const order = (first: { participantId: string }, second: { participantId: string }, third: { participantId: string }) => ({
    isOfficial: true,
    rows: [first, second, third].map(({ participantId }, index) => ({ participantId, resultStatus: GameSideStatus.FINISHED, finishPosition: index + 1, startPosition: null })),
  });

  /**
   * The race's Season slot, moved to `status` as a slot whose play is over is. The slot is moved by
   * hand here, so these results derive nothing (#3111): the slot is where each test puts it.
   */
  async function slotOf(eventId: string, status: SeasonSlotStatus) {
    const prisma = getPrisma();
    const { sportLeagueSeasonCompetitionSlotId } = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: eventId }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    await setSlotStatusByHand(prisma, [sportLeagueSeasonCompetitionSlotId], status, (await createTestUser({ isRootAdmin: true })).user.id);
    return sportLeagueSeasonCompetitionSlotId;
  }

  const raisedFindings = (sportEventId: string) => getPrisma().providerSyncFinding.findMany({
    where: { kind: ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT, sportEventId },
    select: { status: true, severity: true, seasonSlotId: true },
  });

  it('stores the feed\'s change to the order of a race whose slot is COMPLETED and raises RESULT_CHANGED_AFTER_SETTLEMENT for that slot', async () => {
    const { event, arrow, bolt, comet } = await seedRace();
    await feedOrder(event.id, order(arrow, bolt, comet), recordingDerivations());
    const seasonSlotId = await slotOf(event.id, SeasonSlotStatus.COMPLETED);

    await feedOrder(event.id, order(bolt, arrow, comet), recordingDerivations());

    const results = await new PrismaFieldGameRepository(getAppPrisma()).findResults(event.id);
    expect(results.find((result) => result.sportEventParticipantId === bolt.id)?.position).toBe(1);
    await expect(raisedFindings(event.id)).resolves.toEqual([{ status: ProviderSyncFindingStatus.OPEN, severity: ProviderSyncFindingSeverity.WARNING, seasonSlotId }]);
  });

  it('raises nothing when a COMPLETED slot\'s order is sent again unchanged, or changed while its slot is still being played', async () => {
    const { event, arrow, bolt, comet } = await seedRace();
    await feedOrder(event.id, order(arrow, bolt, comet), recordingDerivations());
    await feedOrder(event.id, order(bolt, arrow, comet), recordingDerivations());
    await slotOf(event.id, SeasonSlotStatus.COMPLETED);

    await feedOrder(event.id, order(bolt, arrow, comet), recordingDerivations());

    await expect(raisedFindings(event.id)).resolves.toEqual([]);
  });
});

describe('horse racing — a root admin\'s place on a race (#3284, #3870)', () => {
  it('offers no place to enter and refuses one with 422 EVENT_PLACE_WORKED_OUT, opening no override: a race\'s places are worked out from its finishing order', async () => {
    const { event, arrow } = await seedRace();
    const admin = await createTestUser({ isRootAdmin: true });
    const url = `/api/v1/events/${event.id}/participants/${expectDefined(arrow).id}/place`;

    const offer = await getApp().inject({ method: 'GET', url, headers: { authorization: `Bearer ${admin.accessToken}` } });
    const refused = await getApp().inject({ method: 'PUT', url, headers: admin.headers, payload: { position: 2, tied: false, note: 'The stewards placed it second.' } });

    expect([offer.statusCode, offer.json<{ enterable: boolean }>().enterable]).toEqual([200, false]);
    expect([refused.statusCode, refused.json<{ error: { code: string } }>().error.code]).toEqual([422, 'EVENT_PLACE_WORKED_OUT']);
    await expect(getPrisma().adminOverride.count({ where: { sportEventParticipantId: expectDefined(arrow).id } })).resolves.toBe(0);
  });
});
