import { randomUUID } from 'node:crypto';
import { seededBalldontlieLeague } from '../../support/balldontlie-provider-rows';
import { syncRunOutcome } from '../../support/sync-run-payload';
import { SCHEDULED_SCORES_RUN, seedSyncRun } from '../../support/sync-run-fixtures';
import { ProviderCode, ProviderSyncRunStatus, Sport, StartPrecision, SYNC_RUN_COMPLETE, SYNC_RUN_START } from '@poolmaster/shared/domain';
import {
  PrismaProviderSyncRunRepository,
  PrismaSportEventRepository,
} from '../../../packages/core-api/src/adapters';
import {
  ProviderSeasonScheduleReader,
} from '../../../packages/core-api/src/modules/events/provider-season-schedule-reader';
import {
  cleanupTestData,
  getAppPrisma,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  integrationAdapters,
  eachCallAsWriteRoute,
  asWriteRoute,
} from '../helpers';
import { createSportEventRow } from '../../support/sport-event-rows';
import { fixtureTourId, freshEventEdition, mapEventToProvider } from '../../support/event-edition';
import { fakeSportDataProvider, registryWith } from '../../support/fake-sport-data-provider';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { SYNCED_PROVIDER_CODE, syncLeagueTo } from '../../support/league-sync';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { sportRowKeys } from '../../support/sport-rows';
import { sportPlay } from '../../support/sport-play';
import { recordStatements, statementCounts } from '../statement-log';

// Sync-run history, which only the HTTP contract tests reached before (#508): which runs each
// filter keeps and in what order; and the provider Season schedule the events sync reads.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

describe('ProviderSyncRunRepository run names', () => {
  it('names each run\'s Provider row, and reads its event id from the sport event it is linked to', async () => {
    const repo = eachCallAsWriteRoute(new PrismaProviderSyncRunRepository(getAppPrisma()), ['create', 'move', 'failInterrupted']);
    const externalId = `feed-event-${randomUUID().slice(0, 8)}`;
    const event = await asWriteRoute(async () => createSportEventRow(new PrismaSportEventRepository(getAppPrisma()), {
      ...(await freshEventEdition(getPrisma())),
      name: `Run Event ${randomUUID().slice(0, 8)}`,
      startDate: new Date('2026-06-04T12:00:00.000Z'),
      end: { at: new Date('2026-06-07T12:00:00.000Z'), precision: StartPrecision.DATE_TIME },
      status: 'SCHEDULED',
      autoLifecycleEnabled: true,
    }));
    await mapEventToProvider(getPrisma(), event.id, { providerCode: SYNCED_PROVIDER_CODE, externalId });
    const linked = await seedSyncRun(repo, {
      ...SCHEDULED_SCORES_RUN, sportEventId: event.id, providerCode: ProviderCode.BALLDONTLIE, 
      status: ProviderSyncRunStatus.COMPLETED, startedAt: null, completedAt: null, ...syncRunOutcome(),
    });
    const unlinked = await seedSyncRun(repo, {
      ...SCHEDULED_SCORES_RUN, providerCode: ProviderCode.BALLDONTLIE, 
      status: ProviderSyncRunStatus.COMPLETED, startedAt: null, completedAt: null, ...syncRunOutcome(),
    });

    expect(linked).toMatchObject({ providerId: BALLDONTLIE_TEST_PROVIDER_ID, providerName: 'BALLDONTLIE', sportEventId: event.id, eventId: externalId });
    expect(unlinked).toMatchObject({ providerId: BALLDONTLIE_TEST_PROVIDER_ID, providerName: 'BALLDONTLIE', sportEventId: null, eventId: null });
    await expect(repo.findById(linked.id)).resolves.toMatchObject({ providerName: 'BALLDONTLIE', eventId: externalId });
  });
});

describe('ProviderSyncRunRepository.failInterrupted', () => {
  it('[leaves-others] fails the named runs still submitted or in progress as interrupted, and leaves a finished one and an unnamed one as they were', async () => {
    const repo = eachCallAsWriteRoute(new PrismaProviderSyncRunRepository(getAppPrisma()), ['create', 'move', 'failInterrupted']);
    const run = async (status: ProviderSyncRunStatus) => (await seedSyncRun(repo, {
      ...SCHEDULED_SCORES_RUN, sportLeagueId: await fixtureTourId(getPrisma(), Sport.GOLF), providerCode: ProviderCode.BALLDONTLIE,
      status, startedAt: null, completedAt: null, ...syncRunOutcome(),
    })).id;
    const [submitted, running, finished, unnamed] = [
      await run(ProviderSyncRunStatus.SUBMITTED), await run(ProviderSyncRunStatus.IN_PROGRESS),
      await run(ProviderSyncRunStatus.COMPLETED), await run(ProviderSyncRunStatus.IN_PROGRESS),
    ];
    const completedAt = new Date('2026-05-01T09:00:00.000Z');

    const failed = await repo.failInterrupted([submitted, running, finished], { completedAt, errorMessage: 'Restarted mid-run' });

    expect([...failed].sort()).toEqual([submitted, running].sort());
    const rows = await getPrisma().providerSyncRun.findMany({ where: { id: { in: [submitted, running, finished, unnamed] } }, select: { id: true, status: true, outcomeCode: true, errorMessage: true } });
    expect(new Map(rows.map((row) => [row.id, row.status]))).toEqual(new Map([
      [submitted, ProviderSyncRunStatus.FAILED], [running, ProviderSyncRunStatus.FAILED],
      [finished, ProviderSyncRunStatus.COMPLETED], [unnamed, ProviderSyncRunStatus.IN_PROGRESS],
    ]));
    expect(rows.find((row) => row.id === running)).toMatchObject({ outcomeCode: 'INTERRUPTED', errorMessage: 'Restarted mid-run' });
    await expect(repo.failInterrupted([], { completedAt, errorMessage: 'none' })).resolves.toEqual([]);
  });
});

describe('ProviderSyncRunRepository details (#1174)', () => {
  const repo = () => eachCallAsWriteRoute(new PrismaProviderSyncRunRepository(getAppPrisma()), ['create', 'move', 'failInterrupted']);
  const submitted = () => repo().create({
    ...SCHEDULED_SCORES_RUN,
    providerCode: ProviderCode.BALLDONTLIE,
    status: ProviderSyncRunStatus.SUBMITTED,
    startedAt: null,
    completedAt: null,
    ...syncRunOutcome(),
  });
  const details = { jobPayload: { recordsProcessed: 3 }, writeDiagnostics: { summary: { total: 3 }, rows: [] } };

  it('lists runs with their outcome columns and without their detailed diagnostics, and reads one run with them', async () => {
    const run = await submitted();
    await repo().move(run.id, { move: SYNC_RUN_START, ...syncRunOutcome() });
    await repo().move(run.id, {
      move: SYNC_RUN_COMPLETE,
      outcomeCode: null,
      errorMessage: null,
      stats: { participantsReturned: 3 },
      changedCount: 2,
      errorCount: 0,
      details,
    });

    const [listed] = await repo().findManyByIds([run.id]);
    const read = await repo().findById(run.id);

    expect(listed).toEqual(expect.objectContaining({ id: run.id, outcomeCode: null, errorMessage: null, stats: { participantsReturned: 3 }, changedCount: 2, errorCount: 0 }));
    expect(listed).not.toHaveProperty('details');
    expect(read).toEqual(expect.objectContaining({ id: run.id, status: ProviderSyncRunStatus.COMPLETED, details }));
  });

  it('reads null details for a run that has none stored, and null for a run that does not exist', async () => {
    const run = await submitted();

    expect((await repo().findById(run.id))?.details).toBeNull();
    expect(await repo().findById(randomUUID())).toBeNull();
  });

  it('keeps the stored details when an update leaves them out', async () => {
    const run = await submitted();
    await repo().move(run.id, { move: SYNC_RUN_START, ...syncRunOutcome(), details });

    await repo().move(run.id, { move: SYNC_RUN_COMPLETE, ...syncRunOutcome({ changedCount: 0 }) });

    expect((await repo().findById(run.id))?.details).toEqual(details);
  });
});

describe('ProviderSeasonScheduleReader tour reads', () => {
  // Synced leagues read their provider league through their selected mapping, which only a
  // provider with a row can have (#1997): the feed stands in for BALLDONTLIE here.
  const providerEvent = (externalId: string, name: string, providerLeagueCode: string | null) => ({
    externalId,
    providerCode: SYNCED_PROVIDER_CODE,
    sport: Sport.GOLF,
    name,
    startDate: new Date('2027-04-08T00:00:00.000Z'),
    status: 'SCHEDULED' as const,
    ...(providerLeagueCode !== null && { providerLeagueCode }),
  });
  const getUpcomingEvents = jest.fn().mockResolvedValue([
    providerEvent('pga-1', 'Spring Classic', 'pga'),
    providerEvent('lpga-1', 'Spring Invitational', 'lpga'),
    providerEvent('none-1', 'PGA Tour Charity Day', null),
  ]);
  const provider = fakeSportDataProvider({ providerCode: SYNCED_PROVIDER_CODE, getUpcomingEvents });

  function service() {
    return new ProviderSeasonScheduleReader(integrationAdapters(getAppPrisma()).sportLeagues, registryWith(provider));
  }

  async function createTourLeague(providerLeagueCode: string | null) {
    const prisma = getPrisma();
    const sport = await prisma.sport.upsert({
      where: { sport: Sport.GOLF },
      create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
      update: {},
    });
    const league = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Tour ${randomUUID()}` } });
    if (providerLeagueCode !== null) await syncLeagueTo(prisma, league.id, providerLeagueCode);
    return league;
  }

  it('lists a league\'s Season from its selected provider league alone, asked for by the provider\'s Season id and filtered by the code the provider stamps on each event, and asked for no season type and no date window when the league maps no season place and no dated slot', async () => {
    const league = await createTourLeague('pga');

    const events = await service().listSeasonEvents(league.id, '2027');

    expect(events.map((event) => event.externalId)).toEqual(['pga-1']);
    expect(getUpcomingEvents).toHaveBeenLastCalledWith(Sport.GOLF, undefined, { providerLeague: seededBalldontlieLeague('pga'), providerSeasonId: '2027', seasonTypes: [], dateWindow: null });
  });

  it('refuses a Season read for an unknown league, and for a league with no selected provider league', async () => {
    const unsynced = await createTourLeague(null);

    await expect(service().listSeasonEvents(randomUUID(), '2027'))
      .rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND', statusCode: 404 });
    await expect(service().listSeasonEvents(unsynced.id, '2027'))
      .rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_SYNCED', statusCode: 422 });
  });

  it('reads one league\'s Season in the same statements however many other leagues are synced, since it asks for its own league alone', async () => {
    const league = await createTourLeague('pga');
    const alone = await recordStatements(() => service().listSeasonEvents(league.id, '2027'));
    for (let index = 0; index < 4; index += 1) await createTourLeague('pga');

    const amongMany = await recordStatements(() => service().listSeasonEvents(league.id, '2027'));

    expect(alone.statements.length).toBeGreaterThan(0);
    expect(statementCounts(amongMany.statements)).toEqual(statementCounts(alone.statements));
  });
});
