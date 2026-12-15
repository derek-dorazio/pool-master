import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { JobTrigger, ProviderCode, providerSourceIdOf, ProviderSyncFindingStatus, ProviderSyncKind, ProviderSyncStart, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { ProviderDocumentSchema, ProviderLeagueResponseSchema, SyncableProviderLeagueListResponseSchema, type ProviderDocumentWire, type ProviderIdentityMappingsResponse } from '@poolmaster/shared/dto';
import { PrismaProviderSettingsRepository } from '../../../packages/core-api/src/adapters/prisma-provider-settings-repository';
import { PrismaProviderDocumentRepository } from '../../../packages/core-api/src/adapters/prisma-provider-document-repository';
import { buildProviderAdapters } from '../../../packages/core-api/src/modules/ingestion/core/provider-wiring';
import { checkProviderFindingsJob } from '../../../packages/core-api/src/modules/ingestion/findings/provider-findings-job';
import { expectDefined } from '../../support/expect-defined';
import { fakeSportDataProvider } from '../../support/fake-sport-data-provider';
import { syncLeagueTo } from '../../support/league-sync';
import { vendor } from '../../support/provider-places';
import { syncSlotsFor, unmappedSlotFor } from '../../support/sync-slots';
import { deleteTestSportLeagues } from '../../support/test-slots';
import { insertTestSportLeague } from '../../support/test-sport-league';
import {
  asWriteRoute, cleanupTestData, createTestUser, getApp, getAppPrisma, getPrisma, getProviderRegistry, integrationBackgroundJobs, runningEveryBackgroundJob, setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';

// The syncs a loaded document starts (#3282), on the shared app and real Postgres, each run as the
// app's own background jobs with every job they queue in turn: the same events, field and scores
// once answered by a vendor's adapter and once loaded as documents; a stored document that no
// longer reads; a slot definition with no mapping row; and a load that is overdue. The vendor is
// the one stand-in. The provider that reads documents is the adapter the app's start builds from
// its Provider code as the task starts (#3383): no Provider row is read for it, so a provider and
// a provider league written to the database after the app started are served at once.

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const SEASON_ID = '2026';
const VENDOR_LEAGUE_CODE = 'pga';
const GOLFERS = ['Ada Stone', 'Bea Lake', 'Cy Reed', 'Dee Marsh'] as const;

const sportLeagueIds: string[] = [];
const providerLeagueIds: string[] = [];
/** Provider rows a test made, deleted once their leagues are. */
const providerIds: string[] = [];

beforeAll(async () => {
  await setupIntegrationTests();
  // The adapters the app's start builds with no secret set: those whose reads return loaded documents.
  for (const provider of buildProviderAdapters(new PrismaProviderDocumentRepository(getAppPrisma()), {})) getProviderRegistry().register(provider);
});
afterEach(async () => {
  const prisma = getPrisma();
  const leagueIds = sportLeagueIds.splice(0);
  await prisma.backgroundJob.deleteMany();
  const ofLeagues = { sportEvent: { sportLeagueId: { in: leagueIds } } };
  await prisma.sportEventRoundMatch.deleteMany({ where: ofLeagues });
  await prisma.sportEventRound.deleteMany({ where: ofLeagues });
  const ofFields = { sportEventParticipant: ofLeagues };
  await prisma.sportEventParticipantStanding.deleteMany({ where: ofFields });
  await prisma.sportEventSlotParticipantValuation.deleteMany({ where: ofFields });
  await prisma.sportEventParticipant.deleteMany({ where: ofLeagues });
  await prisma.sportEvent.deleteMany({ where: { sportLeagueId: { in: leagueIds } } });
  await prisma.participantProviderMapping.deleteMany({ where: { sportLeagueId: { in: leagueIds } } });
  await prisma.participant.deleteMany({ where: { sportLeagueId: { in: leagueIds } } });
  await deleteTestSportLeagues(prisma, leagueIds);
  const madeProviderIds = providerIds.splice(0);
  const madeLeagues = { OR: [{ id: { in: providerLeagueIds.splice(0) } }, { providerId: { in: madeProviderIds } }] };
  await prisma.providerDocument.deleteMany({ where: { providerLeague: madeLeagues } });
  await prisma.providerLeague.deleteMany({ where: madeLeagues });
  await prisma.providerSyncRun.deleteMany({ where: { providerId: { in: madeProviderIds } } });
  await prisma.provider.deleteMany({ where: { id: { in: madeProviderIds } } });
  await cleanupTestData();
});
afterAll(async () => {
  await teardownIntegrationTests();
});

function post(url: string, payload: unknown, headers: Record<string, string>) {
  return getApp().inject({ method: 'POST', url, headers, payload: JSON.stringify(payload) });
}

/** Loads the document as the root admin, and runs the syncs it queues and every job those queue. */
async function load(document: ProviderDocumentWire, headers: Record<string, string>): Promise<void> {
  const loaded = await runningEveryBackgroundJob(() => post('/api/v1/ingestion/provider-documents', document, headers));
  expect([loaded.statusCode, loaded.body]).toEqual([202, expect.any(String)]);
}

/** A league of the PoolMaster provider, added through the API as a root admin adds one. */
async function documentLeague(headers: Record<string, string>) {
  const poolmaster = await getPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER }, select: { id: true } });
  const code = `syncs-${randomUUID().slice(0, 12)}`;
  const added = await post(`/api/v1/ingestion/provider-settings/${poolmaster.id}/leagues`, { code, name: `Syncs ${code}`, sport: Sport.GOLF, quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120 }, headers);
  expect(added.statusCode).toBe(201);
  const { league } = ProviderLeagueResponseSchema.parse(added.json());
  providerLeagueIds.push(league.id);
  return { id: league.id, code, providerId: poolmaster.id };
}

/** A golf league syncing from the provider league, its current Season under `SEASON_ID` there. */
async function syncedLeague(providerLeagueCode: string, providerCode: ProviderCode) {
  const prisma = getPrisma();
  const league = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Syncs ${randomUUID()}` });
  sportLeagueIds.push(league.id);
  const sportLeagueProviderMappingId = await syncLeagueTo(prisma, league.id, providerLeagueCode, providerCode);
  const { currentSeasonId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: league.id }, select: { currentSeasonId: true } });
  const sportLeagueSeasonId = expectDefined(currentSeasonId ?? undefined, 'the league\'s current Season');
  await prisma.sportLeagueSeasonProviderMapping.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId, sportLeagueProviderMappingId, providerSeasonId: SEASON_ID } });
  return { sportLeagueId: league.id, sportLeagueSeasonId, sportLeagueProviderMappingId };
}

/** One tournament ten days out as documents state it: its EVENTS, FIELD and SCORES documents for the provider league, the tournament placed by `placeCode`. */
function tournamentDocuments(providerLeagueCode: string, externalId: string, placeCode: string) {
  const startDate = new Date(Date.now() + 10 * DAY).toISOString();
  const endDate = new Date(Date.now() + 13 * DAY).toISOString();
  const source = { providerCode: 'POOLMASTER', providerLeagueCode, shapeVersion: 1 } as const;
  const theOpen = { idKind: 'EVENT' as const, externalId, name: 'The Open', startDate, endDate, rounds: 4, providerSlots: [{ place: vendor(placeCode), startsAt: startDate, endsAt: endDate }] };
  const round = (participantExternalId: string, strokes: number, scoreToPar: number) => ({ participantExternalId, round: 1, strokes, scoreToPar, thru: 18, status: 'FINISHED' as const });
  const documents = {
    events: { ...source, kind: 'EVENTS', providerSeasonId: SEASON_ID, events: [theOpen] },
    field: { ...source, kind: 'FIELD', eventReadId: externalId, event: { ...theOpen, participants: GOLFERS.map((name, index) => ({ externalId: `g-${String(index + 1)}`, name, ranking: index + 1 })) } },
    scores: { ...source, kind: 'SCORES', eventReadId: externalId, scores: { category: 'GOLF', externalEventId: externalId, rounds: [round('g-1', 70, -2), round('g-2', 72, 0)] } },
  } satisfies Record<string, ProviderDocumentWire>;
  return { startDate, endDate, ...documents };
}

/** The league's findings, each by its kind and what it is about. */
async function findingsOf(sportLeagueId: string): Promise<Record<string, ProviderSyncFindingStatus>> {
  const rows = await getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId }, select: { kind: true, providerValue: true, syncKind: true, status: true } });
  return Object.fromEntries(rows.map((row) => [`${row.kind} ${row.providerValue ?? row.syncKind ?? ''}`.trim(), row.status]));
}

/** What the syncs left in the league, with nothing that names a row or a moment: ids, times and the provider are left out. */
async function leftIn(sportLeagueId: string) {
  const prisma = getPrisma();
  const events = await prisma.sportEvent.findMany({
    where: { sportLeagueId },
    select: { id: true, name: true, startDate: true, endDate: true, status: true, providerMappings: { select: { externalId: true } } },
    orderBy: { startDate: 'asc' },
  });
  const eventIds = events.map((event) => event.id);
  const field = await prisma.sportEventParticipant.findMany({
    where: { sportEventId: { in: eventIds } },
    select: { status: true, participant: { select: { name: true, providerMappings: { select: { externalId: true } } } } },
    orderBy: { participant: { name: 'asc' } },
  });
  const scores = await prisma.sportEventRoundMatchGameSideResult.findMany({
    where: { score: { not: null }, game: { match: { sportEventId: { in: eventIds } } } },
    select: { score: true, scoreToPar: true, status: true, side: { select: { sportEventParticipant: { select: { participant: { select: { name: true } } } } } } },
  });
  const runs = await prisma.providerSyncRun.findMany({
    where: { OR: [{ sportLeagueId }, { sportEventId: { in: eventIds } }] },
    select: { kind: true, status: true, outcomeCode: true, errorMessage: true, stats: true, changedCount: true, errorCount: true },
    orderBy: [{ createdAt: 'asc' }, { kind: 'asc' }],
  });
  const findings = await prisma.providerSyncFinding.findMany({ where: { sportLeagueId }, select: { kind: true, status: true, providerValue: true, syncKind: true }, orderBy: [{ kind: 'asc' }, { providerValue: 'asc' }] });
  const jobs = await prisma.backgroundJob.findMany({
    where: { OR: [{ sportLeagueId }, { sportEventId: { in: eventIds } }, ...eventIds.map((id) => ({ payload: { path: ['sportEventId'], equals: id } }))] },
    select: { type: true, status: true, lastError: true },
  });
  return {
    events: events.map(({ id: _id, ...event }) => event),
    field,
    scores: scores.map(({ side, ...row }) => ({ ...row, name: side.sportEventParticipant?.participant.name ?? null })).sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '')),
    runs,
    findings,
    jobs: jobs.map((job) => `${job.type} ${job.status} ${job.lastError ?? ''}`.trim()).sort(),
  };
}

describe('the syncs a loaded provider document starts (#3282)', () => {
  it('leave the same events, field, scores, sync runs, findings and jobs as the same events, field and scores answered by a vendor\'s adapter', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await documentLeague(admin.headers);
    const externalId = `open-${randomUUID().slice(0, 8)}`;
    // The data, stated once: the documents hold it, and the vendor answers it as its feed would.
    const documents = tournamentDocuments(providerLeague.code, externalId, externalId);
    const read = <Kind extends ProviderDocumentWire['kind']>(document: ProviderDocumentWire & { kind: Kind }) => {
      const parsed = ProviderDocumentSchema.parse(document);
      if (parsed.kind !== document.kind) throw new Error(`Read a ${parsed.kind} document for a ${document.kind} one.`);
      return parsed as Extract<typeof parsed, { kind: Kind }>;
    };
    const vendorId = providerSourceIdOf(ProviderCode.BALLDONTLIE);
    const stamp = { providerId: vendorId, sport: Sport.GOLF };
    const detail = read(documents.field).event;
    getProviderRegistry().register(fakeSportDataProvider({
      providerId: vendorId,
      providerCode: ProviderCode.BALLDONTLIE,
      getUpcomingEvents: () => Promise.resolve(read(documents.events).events.map((event) => ({ ...event, ...stamp, providerLeagueCode: VENDOR_LEAGUE_CODE }))),
      getEventDetails: () => Promise.resolve({ ...detail, ...stamp, providerLeagueCode: VENDOR_LEAGUE_CODE, participants: detail.participants.map((participant) => ({ ...participant, ...stamp })) }),
      getLiveScores: () => Promise.resolve(read(documents.scores).scores),
    }));
    const fromVendor = await syncedLeague(VENDOR_LEAGUE_CODE, ProviderCode.BALLDONTLIE);
    const fromDocuments = await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER);
    for (const league of [fromVendor, fromDocuments]) {
      await syncSlotsFor(prisma, { sportLeagueId: league.sportLeagueId, sportLeagueProviderMappingId: league.sportLeagueProviderMappingId, place: vendor(externalId), seasonIds: [league.sportLeagueSeasonId] });
    }
    const vendorEvent = async () => (await prisma.sportEvent.findFirstOrThrow({ where: { sportLeagueId: fromVendor.sportLeagueId }, select: { id: true } })).id;
    /** A root admin's Sync now for the vendor's league, and a load of the document for the other. */
    const sync = async (document: ProviderDocumentWire) => {
      const now = await runningEveryBackgroundJob(async () => (document.kind === 'EVENTS'
        ? post(`/api/v1/ingestion/sport-leagues/${fromVendor.sportLeagueId}/events-sync`, {}, admin.headers)
        : post(`/api/v1/ingestion/events/${await vendorEvent()}/sync`, { kinds: [document.kind] }, admin.headers)));
      expect(now.statusCode).toBe(202);
      await load(document, admin.headers);
    };

    await sync(documents.events);
    await sync(documents.field);
    // Scores are taken for a released event: both are released the same way, outside what is compared.
    await prisma.sportEvent.updateMany({ where: { sportLeagueId: { in: [fromVendor.sportLeagueId, fromDocuments.sportLeagueId] } }, data: { status: SportEventStatus.SCHEDULED } });
    await sync(documents.scores);

    const [vendorLeft, documentsLeft] = [await leftIn(fromVendor.sportLeagueId), await leftIn(fromDocuments.sportLeagueId)];
    expect(documentsLeft).toEqual(vendorLeft);
    // And they left something: one event, in play once it has scores, its whole field, two scores, a run a sync and no finding.
    expect(documentsLeft.events).toEqual([{ name: 'The Open', startDate: new Date(documents.startDate), endDate: new Date(documents.endDate), status: SportEventStatus.IN_PROGRESS, providerMappings: [{ externalId }] }]);
    expect(documentsLeft.field.map((row) => row.participant.name)).toEqual([...GOLFERS]);
    expect(documentsLeft.scores.map((row) => [row.name, row.score, row.scoreToPar])).toEqual([['Ada Stone', 70, -2], ['Bea Lake', 72, 0]]);
    expect(documentsLeft.runs.map((run) => [run.kind, run.status])).toEqual([['EVENTS', 'COMPLETED'], ['FIELD', 'COMPLETED'], ['SCORES', 'COMPLETED']]);
    expect(documentsLeft.findings).toEqual([]);
  });

  it('fail with a SYNC_FAILED finding and write no field when the stored document no longer reads as its kind, and the next load of a readable one resolves it', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await documentLeague(admin.headers);
    const league = await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER);
    const externalId = `open-${randomUUID().slice(0, 8)}`;
    await syncSlotsFor(prisma, { sportLeagueId: league.sportLeagueId, sportLeagueProviderMappingId: league.sportLeagueProviderMappingId, place: vendor(externalId), seasonIds: [league.sportLeagueSeasonId] });
    const documents = tournamentDocuments(providerLeague.code, externalId, externalId);
    await load(documents.events, admin.headers);
    const fieldRuns = async () => (await prisma.providerSyncRun.findMany({ where: { kind: 'FIELD', sportEvent: { sportLeagueId: league.sportLeagueId } }, select: { status: true }, orderBy: { createdAt: 'asc' } })).map((run) => run.status);
    const fieldSize = () => prisma.sportEventParticipant.count({ where: { sportEvent: { sportLeagueId: league.sportLeagueId } } });

    // The document is stored as it was checked, and then stops reading: as one stored in a shape a later release no longer reads.
    const stored = await runningEveryBackgroundJob(async () => {
      const res = await post('/api/v1/ingestion/provider-documents', documents.field, admin.headers);
      await prisma.providerDocument.updateMany({ where: { providerLeagueId: providerLeague.id, syncKind: 'FIELD' }, data: { document: { ...documents.field, event: 'not an event' } } });
      return res;
    });

    expect(stored.statusCode).toBe(202);
    expect(await fieldRuns()).toEqual(['FAILED']);
    expect(await fieldSize()).toBe(0);
    expect(await findingsOf(league.sportLeagueId)).toEqual({ 'SYNC_FAILED FIELD': ProviderSyncFindingStatus.OPEN });

    await prisma.backgroundJob.deleteMany();
    await load(documents.field, admin.headers);

    expect(await fieldSize()).toBe(GOLFERS.length);
    expect(await findingsOf(league.sportLeagueId)).toEqual({ 'SYNC_FAILED FIELD': ProviderSyncFindingStatus.RESOLVED });
  });

  it('raise the unmapped-value finding for a slot definition with no mapping row and make no event; the identity mapping action writes the row and resolves it, and the next load makes the event', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await documentLeague(admin.headers);
    const league = await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER);
    const slot = await unmappedSlotFor(prisma, { sportLeagueId: league.sportLeagueId, seasonIds: [league.sportLeagueSeasonId] });
    // The document names the tournament's place by the slot definition's own key.
    const documents = tournamentDocuments(providerLeague.code, `open-${randomUUID().slice(0, 8)}`, slot.key);
    const events = () => prisma.sportEvent.count({ where: { sportLeagueId: league.sportLeagueId } });

    await load(documents.events, admin.headers);

    expect(await events()).toBe(0);
    expect(await findingsOf(league.sportLeagueId)).toEqual({ [`SLOT_VALUE_UNMAPPED ${slot.key}`]: ProviderSyncFindingStatus.OPEN });

    const mapped = await getApp().inject({ method: 'POST', url: `/api/v1/sport-leagues/${league.sportLeagueId}/provider-identity-mappings`, headers: { authorization: `Bearer ${admin.accessToken}` } });

    expect(mapped.statusCode).toBe(200);
    expect(mapped.json<ProviderIdentityMappingsResponse>().added.slots).toBe(1);
    expect(await findingsOf(league.sportLeagueId)).toEqual({ [`SLOT_VALUE_UNMAPPED ${slot.key}`]: ProviderSyncFindingStatus.RESOLVED });

    await load(documents.events, admin.headers);

    expect(await events()).toBe(1);
    expect(await findingsOf(league.sportLeagueId)).toEqual({ [`SLOT_VALUE_UNMAPPED ${slot.key}`]: ProviderSyncFindingStatus.RESOLVED });
  });

  it('are found overdue by the provider\'s findings check once a Season slot of the league has been in progress its expected gap with no load of the kind, though its Games carry no start time, and the next load of that kind resolves the finding', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await documentLeague(admin.headers);
    const league = await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER);
    const externalId = `open-${randomUUID().slice(0, 8)}`;
    await syncSlotsFor(prisma, { sportLeagueId: league.sportLeagueId, sportLeagueProviderMappingId: league.sportLeagueProviderMappingId, place: vendor(externalId), seasonIds: [league.sportLeagueSeasonId] });
    const documents = tournamentDocuments(providerLeague.code, externalId, externalId);
    await load(documents.events, admin.headers);
    await load(documents.field, admin.headers);
    await prisma.sportEvent.updateMany({ where: { sportLeagueId: league.sportLeagueId }, data: { status: SportEventStatus.SCHEDULED } });
    const saved = await getApp().inject({
      method: 'PATCH', url: `/api/v1/ingestion/provider-settings/${providerLeague.providerId}/leagues/${providerLeague.id}`, headers: admin.headers,
      payload: { loadExpectations: [{ syncKind: ProviderSyncKind.SCORES, expectedGapMinutes: 30 }] },
    });
    expect(saved.statusCode).toBe(200);
    /** The findings check of the provider, as the sync tick queues it. */
    const check = () => runningEveryBackgroundJob(() => asWriteRoute(() => {
      const { queue } = integrationBackgroundJobs();
      return queue.enqueueAll([checkProviderFindingsJob(queue, { providerCode: ProviderCode.POOLMASTER }, { start: { trigger: JobTrigger.SCHEDULE } })]);
    }));
    const { scores } = documents.scores;
    /** The scores with every golfer still out on the course, so the tournament's Game stays in play. */
    const inPlay: ProviderDocumentWire = { ...documents.scores, scores: { ...scores, rounds: scores.rounds.map((round) => ({ ...round, thru: 9, status: null })) } };
    const overdue = async () => (await findingsOf(league.sportLeagueId))['PROVIDER_LOAD_OVERDUE SCORES'];

    // The tournament's slot has not started: no slot is in progress, so nothing is overdue.
    await check();
    expect(await overdue()).toBeUndefined();

    // The feed re-dates the tournament to have started two hours ago, and scores were loaded a
    // moment ago: its slot is in progress, but nothing is overdue yet.
    const twoHoursAgo = new Date(Date.now() - 2 * HOUR);
    const started = { ...documents.events, events: documents.events.events.map((event) => ({
      ...event,
      startDate: twoHoursAgo.toISOString(),
      providerSlots: event.providerSlots.map((slot) => ({ ...slot, startsAt: twoHoursAgo.toISOString() })),
    })) };
    await load(started, admin.headers);
    await load(inPlay, admin.headers);
    // The loaded tournament's Games carry no start time: the slot's own dates decide it.
    expect(await prisma.sportEventRoundMatchGame.count({ where: { match: { sportEvent: { sportLeagueId: league.sportLeagueId } }, scheduledDate: { not: null } } })).toBe(0);
    await check();
    expect(await overdue()).toBeUndefined();

    // Two hours on, as the rows would read then: the last scores load that old.
    await prisma.providerDocument.updateMany({ where: { providerLeagueId: providerLeague.id, syncKind: 'SCORES' }, data: { loadedAt: twoHoursAgo } });
    await check();
    expect(await overdue()).toBe(ProviderSyncFindingStatus.OPEN);

    await load(inPlay, admin.headers);
    expect(await overdue()).toBe(ProviderSyncFindingStatus.RESOLVED);

    // And the check leaves it resolved: the newest load is within the gap.
    await check();
    expect(await overdue()).toBe(ProviderSyncFindingStatus.RESOLVED);
  });
});

describe('a provider and a provider league written after the app started (#3383)', () => {
  it('are served at once, with no restart and nothing read again on a timer: the league is offered for sync, sync turns on with it, its loaded document is taken and the job that names the new provider makes the event', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const rows = new PrismaProviderSettingsRepository(prisma);
    // Written by the repository alone, as another task's save reaches this one: only the database has the rows.
    const provider = await rows.createIfMissing({ code: ProviderCode.TEST_DATA, name: 'Test data', syncStart: ProviderSyncStart.ON_LOAD, namesOurKeys: true });
    providerIds.push(provider.id);
    const code = `late-${randomUUID().slice(0, 12)}`;
    const providerLeague = await rows.createLeague(provider.id, { code, name: `Late ${code}`, sport: Sport.GOLF, quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120 });
    if (providerLeague === 'CODE_TAKEN') throw new Error('The test league was not made');
    providerLeagueIds.push(providerLeague.id);
    const league = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Late ${randomUUID()}` });
    sportLeagueIds.push(league.id);

    const offered = await getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues/${league.id}/provider-leagues`, headers: admin.headers });
    const on = await getApp().inject({ method: 'PATCH', url: `/api/v1/sport-leagues/${league.id}`, headers: admin.headers, payload: JSON.stringify({ syncProviderLeagueId: providerLeague.id }) });

    expect(SyncableProviderLeagueListResponseSchema.parse(offered.json()).providerLeagues).toContainEqual(expect.objectContaining({ providerLeagueId: providerLeague.id, providerName: 'Test data' }));
    expect([on.statusCode, on.body]).toEqual([200, expect.any(String)]);
    const mapping = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: league.id, providerLeagueId: providerLeague.id }, select: { id: true } });
    const { currentSeasonId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: league.id }, select: { currentSeasonId: true } });
    const sportLeagueSeasonId = expectDefined(currentSeasonId ?? undefined, 'the league\'s current Season');
    await prisma.sportLeagueSeasonProviderMapping.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId, sportLeagueProviderMappingId: mapping.id, providerSeasonId: SEASON_ID } });
    const externalId = `late-${randomUUID().slice(0, 8)}`;
    await syncSlotsFor(prisma, { sportLeagueId: league.id, sportLeagueProviderMappingId: mapping.id, place: vendor(externalId), seasonIds: [sportLeagueSeasonId] });

    await load({ ...tournamentDocuments(code, externalId, externalId).events, providerCode: 'TEST_DATA' }, admin.headers);

    const left = await leftIn(league.id);
    expect(left.events.map((event) => [event.name, event.providerMappings])).toEqual([['The Open', [{ externalId }]]]);
    expect(left.runs.map((run) => [run.kind, run.status])).toEqual([['EVENTS', 'COMPLETED']]);
    expect(left.jobs.filter((job) => !job.endsWith('SUCCEEDED'))).toEqual([]);
  });
});
