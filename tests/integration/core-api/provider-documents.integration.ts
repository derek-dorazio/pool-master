import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { JobTrigger, ProviderCode, providerSourceIdOf, ProviderSyncKind, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { ProviderLeagueResponseSchema, ProviderListResponseSchema, SportLeagueResponseSchema, type ProviderDocumentLoadResponse } from '@poolmaster/shared/dto';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { PrismaProviderDocumentRepository } from '../../../packages/core-api/src/adapters/prisma-provider-document-repository';
import { PrismaSportEventRepository, PrismaSportEventRoundRepository } from '../../../packages/core-api/src/adapters';
import { syncLeagueEventsJob, SyncLeagueEventsOf } from '../../../packages/core-api/src/modules/events/league-events-sync-job';
import { expectDefined } from '../../support/expect-defined';
import { syncLeagueTo } from '../../support/league-sync';
import { eventsDocumentWire, fieldDocumentWire, scoresDocumentWire } from '../../support/provider-documents';
import { createMatchRow } from '../../support/match-rows';
import { createRoundRows, createSportEventRow } from '../../support/sport-event-rows';
import { deleteTestSportLeagues, linkTestSlot } from '../../support/test-slots';
import { insertTestSportLeague } from '../../support/test-sport-league';
import {
  asWriteRoute, cleanupTestData, integrationBackgroundJobs, createTestUser, getApp, getAppPrisma, getPrisma, holdingBackgroundJobs, setupIntegrationTests, teardownIntegrationTests, withBackgroundJobsFailing,
} from '../helpers';

// A provider whose reads return loaded documents (#3282), against the shared app and real
// Postgres: the route that adds one of its leagues, the route that loads a document, each with
// its documented answer and refusals, and the ProviderDocument table's reads. The syncs a load
// queues are held here; what they write is `tests/functional/provider-documents.functional.ts`.

const SEASON_ID = '2026';
const POOLMASTER_SOURCE = providerSourceIdOf(ProviderCode.POOLMASTER);

const sportLeagueIds: string[] = [];
const providerLeagueIds: string[] = [];

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
afterEach(async () => {
  const prisma = getPrisma();
  const leagueIds = sportLeagueIds.splice(0);
  await prisma.backgroundJob.deleteMany();
  await prisma.sportEventRoundMatch.deleteMany({ where: { sportEvent: { sportLeagueId: { in: leagueIds } } } });
  await prisma.sportEventRound.deleteMany({ where: { sportEvent: { sportLeagueId: { in: leagueIds } } } });
  await prisma.sportEvent.deleteMany({ where: { sportLeagueId: { in: leagueIds } } });
  await deleteTestSportLeagues(prisma, leagueIds);
  const madeProviderLeagueIds = providerLeagueIds.splice(0);
  await prisma.providerDocument.deleteMany({ where: { providerLeagueId: { in: madeProviderLeagueIds } } });
  await prisma.providerLeague.deleteMany({ where: { id: { in: madeProviderLeagueIds } } });
  // The app serves the provider rows it last read: a save re-reads them, without the leagues deleted here.
  const provider = await poolmaster();
  const admin = await createTestUser({ isRootAdmin: true });
  await getApp().inject({ method: 'PATCH', url: `/api/v1/ingestion/provider-settings/${provider.id}`, headers: admin.headers, payload: { hasPlayerStats: provider.hasPlayerStats } });
});

const repository = () => new PrismaProviderDocumentRepository(getAppPrisma());

function poolmaster() {
  return getPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER } });
}

function leagueBody(code: string) {
  return { code, name: `Documents ${code}`, sport: Sport.GOLF, quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120 };
}

const newCode = () => `docs-${randomUUID().slice(0, 12)}`;

function post(url: string, payload: unknown, headers: Record<string, string>) {
  return getApp().inject({ method: 'POST', url, headers, payload: JSON.stringify(payload) });
}

/** A league of the PoolMaster provider, added through the API as a root admin adds one. */
async function addedProviderLeague(headers: Record<string, string>, code = newCode()) {
  const res = await post(`/api/v1/ingestion/provider-settings/${(await poolmaster()).id}/leagues`, leagueBody(code), headers);
  expect(res.statusCode).toBe(201);
  const { league } = ProviderLeagueResponseSchema.parse(res.json());
  providerLeagueIds.push(league.id);
  return league;
}

/** A test sport league, mapped to the provider league and (unless `selected` is false) syncing from it, its current Season named `SEASON_ID` there. */
async function mappedLeague(providerLeague: { id: string; code: string }, selected = true) {
  const prisma = getPrisma();
  const league = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Documents ${randomUUID()}` });
  sportLeagueIds.push(league.id);
  const sportLeagueProviderMappingId = selected
    ? await syncLeagueTo(prisma, league.id, providerLeague.code, ProviderCode.POOLMASTER)
    : (await prisma.sportLeagueProviderMapping.create({ data: { sportLeagueId: league.id, providerLeagueId: providerLeague.id }, select: { id: true } })).id;
  const { currentSeasonId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: league.id }, select: { currentSeasonId: true } });
  const sportLeagueSeasonId = expectDefined(currentSeasonId ?? undefined, 'the league\'s current Season');
  await prisma.sportLeagueSeasonProviderMapping.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId, sportLeagueProviderMappingId, providerSeasonId: SEASON_ID } });
  return { sportLeagueId: league.id, sportLeagueSeasonId };
}

async function event(league: { sportLeagueId: string; sportLeagueSeasonId: string }, name: string, externalId?: string) {
  return createSportEventRow(new PrismaSportEventRepository(getAppPrisma()), {
    ...league,
    ...(externalId !== undefined && { providerRef: { providerId: POOLMASTER_SOURCE, externalId } }),
    name,
    startDate: new Date('2026-07-16T00:00:00.000Z'),
    status: SportEventStatus.DRAFT,
    autoLifecycleEnabled: true,
  });
}

function documentsOf(providerLeagueId: string) {
  return getPrisma().providerDocument.findMany({ where: { providerLeagueId }, orderBy: [{ loadedAt: 'asc' }, { id: 'asc' }] });
}

describe('createProviderLeague (#3282)', () => {
  it('adds a league to the provider that is never called and answers it, and the Providers list shows it under that provider with no connection', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const code = newCode();

    const league = await addedProviderLeague(admin.headers, code);

    expect(league).toMatchObject({ ...leagueBody(code), isEnabled: true });
    const listRes = await getApp().inject({ method: 'GET', url: '/api/v1/ingestion/providers', headers: admin.headers });
    const listed = ProviderListResponseSchema.parse(listRes.json()).providers.find((summary) => summary.settings?.code === ProviderCode.POOLMASTER);
    expect(listed?.settings).toMatchObject({ connection: null, syncStart: 'ON_LOAD', webhooksEnabled: false });
    expect(listed?.settings?.leagues.map((each) => each.id)).toContain(league.id);
  });

  it('refuses a code the provider already has (409), a provider that is called (422), an unknown provider (404), a body missing a field (400) and a member (403), adding no league', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const member = await createTestUser();
    const provider = await poolmaster();
    const called = await getPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE } });
    const taken = await addedProviderLeague(admin.headers);
    const before = await getPrisma().providerLeague.count();
    const url = (providerId: string) => `/api/v1/ingestion/provider-settings/${providerId}/leagues`;
    const nameless = { ...leagueBody(newCode()), name: undefined };

    const refusals = [
      await post(url(provider.id), leagueBody(taken.code), admin.headers),
      await post(url(called.id), leagueBody(newCode()), admin.headers),
      await post(url(randomUUID()), leagueBody(newCode()), admin.headers),
      await post(url(provider.id), nameless, admin.headers),
      await post(url(provider.id), leagueBody(newCode()), member.headers),
    ];

    expect(refusals.map((res) => res.statusCode)).toEqual([409, 422, 404, 400, 403]);
    expect(refusals.slice(0, 3).map((res) => zErrorEnvelope.parse(res.json()).error.code)).toEqual(['PROVIDER_LEAGUE_CODE_TAKEN', 'PROVIDER_LEAGUES_NOT_ADDABLE', 'PROVIDER_NOT_FOUND']);
    for (const res of refusals) expect(zErrorEnvelope.safeParse(res.json()).success).toBe(true);
    expect(await getPrisma().providerLeague.count()).toBe(before);
  });

  it('updateProviderSettings refuses a connection, or webhooks switched on, for the provider that is never called (422 PROVIDER_NOT_CALLED), leaving its row as it was', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const provider = await poolmaster();
    const patch = (payload: Record<string, unknown>) => getApp().inject({ method: 'PATCH', url: `/api/v1/ingestion/provider-settings/${provider.id}`, headers: admin.headers, payload });

    const refusals = [await patch({ connection: { requestsPerMinute: 10 } }), await patch({ webhooksEnabled: true })];

    expect(refusals.map((res) => res.statusCode)).toEqual([422, 422]);
    expect(refusals.map((res) => zErrorEnvelope.parse(res.json()).error.code)).toEqual(['PROVIDER_NOT_CALLED', 'PROVIDER_NOT_CALLED']);
    expect(await poolmaster()).toEqual(provider);
  });
});

describe('a provider league another task added (#3366)', () => {
  it('getSportLeague names the sync provider league of a sport league mapped to a provider league written after this app read its provider rows', async () => {
    const member = await createTestUser();
    const code = newCode();
    // Written to the database directly, as another task's createProviderLeague would: this app's provider rows never took it.
    const added = await getPrisma().providerLeague.create({
      data: {
        provider: { connect: { id: (await poolmaster()).id } }, code, name: `Documents ${code}`, sport: { connect: { sport: Sport.GOLF } },
        webhookEventSet: 'NONE', playoffSeeds: 'NOT_SENT', quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120,
      },
    });
    providerLeagueIds.push(added.id);
    const { sportLeagueId } = await mappedLeague(added);

    const res = await getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues/${sportLeagueId}`, headers: member.headers });

    expect(res.statusCode).toBe(200);
    // The Provider row id stays on the server (#3380).
    expect(res.body).not.toContain('providerRowId');
    expect(SportLeagueResponseSchema.parse(res.json()).sportLeague.selectedProviderMapping).toMatchObject({
      providerLeagueId: added.id, providerLeagueCode: code, providerLeagueName: `Documents ${code}`, providerCode: ProviderCode.POOLMASTER, providerId: POOLMASTER_SOURCE,
    });
  });
});

describe('loadProviderDocument (#3282)', () => {
  const load = (document: unknown, headers: Record<string, string>) => post('/api/v1/ingestion/provider-documents', document, headers);

  it('stores the document under its provider league and scope with who loaded it, queues its Season\'s events sync, and answers 202 with the document id and the syncs queued', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await addedProviderLeague(admin.headers);
    const league = await mappedLeague(providerLeague);
    const document = eventsDocumentWire({ providerLeagueCode: providerLeague.code, providerSeasonId: SEASON_ID });

    const res = await holdingBackgroundJobs(() => load(document, admin.headers));

    expect(res.statusCode).toBe(202);
    const answer = res.json<ProviderDocumentLoadResponse>();
    expect(answer).toEqual({ providerDocumentId: expect.any(String), syncsQueued: 1 });
    expect(await documentsOf(providerLeague.id)).toEqual([expect.objectContaining({
      id: answer.providerDocumentId, syncKind: ProviderSyncKind.EVENTS, providerSeasonId: SEASON_ID, eventReadId: null, shapeVersion: 1, document, loadedByUserId: admin.user.id,
    })]);
    const jobs = await getPrisma().backgroundJob.findMany({ where: { sportLeagueId: league.sportLeagueId }, select: { type: true } });
    expect(jobs).toEqual([{ type: 'SYNC_LEAGUE_EVENTS' }]);
  });

  it('refuses a document that does not fit its kind (400 naming the field), another shape version (422), an unknown league code (404), a called provider (422), a Season id nothing syncs (422) and a member (403), storing nothing and queuing nothing', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const member = await createTestUser();
    const providerLeague = await addedProviderLeague(admin.headers);
    await mappedLeague(providerLeague);
    const document = (overrides: Record<string, unknown> = {}) => ({ ...eventsDocumentWire({ providerLeagueCode: providerLeague.code, providerSeasonId: SEASON_ID }), ...overrides });
    const eventless = document({ events: undefined });
    const missingLeagueCode = newCode();

    const refusals = await holdingBackgroundJobs(async () => [
      await load(eventless, admin.headers),
      await load(document({ shapeVersion: 2 }), admin.headers),
      await load(document({ providerLeagueCode: missingLeagueCode }), admin.headers),
      await load(document({ providerCode: ProviderCode.BALLDONTLIE, providerLeagueCode: 'pga' }), admin.headers),
      await load(document({ providerSeasonId: '1999' }), admin.headers),
      await load(document(), member.headers),
    ]);

    expect(refusals.map((res) => res.statusCode)).toEqual([400, 422, 404, 422, 422, 403]);
    const errors = refusals.map((res) => zErrorEnvelope.parse(res.json()).error);
    expect(errors.slice(1, 5).map((error) => error.code)).toEqual(['PROVIDER_DOCUMENT_SHAPE_VERSION', 'PROVIDER_LEAGUE_NOT_FOUND', 'PROVIDER_TAKES_NO_DOCUMENTS', 'PROVIDER_DOCUMENT_SCOPE_UNKNOWN']);
    expect(JSON.stringify(errors[0])).toContain('events');
    expect(errors[2].message).toContain(missingLeagueCode);
    expect(errors[4].message).toContain('1999');
    expect(await getPrisma().providerDocument.count()).toBe(0);
    expect(await getPrisma().backgroundJob.count()).toBe(0);
  });

  it('refuses a document for a provider league switched off on the Providers page (422 PROVIDER_LEAGUE_DISABLED), storing nothing and queuing nothing', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await addedProviderLeague(admin.headers);
    await mappedLeague(providerLeague);
    const off = await getApp().inject({ method: 'PATCH', url: `/api/v1/ingestion/provider-settings/${(await poolmaster()).id}/leagues/${providerLeague.id}`, headers: admin.headers, payload: JSON.stringify({ isEnabled: false }) });
    expect(off.statusCode).toBe(200);

    const res = await holdingBackgroundJobs(() => load(eventsDocumentWire({ providerLeagueCode: providerLeague.code, providerSeasonId: SEASON_ID }), admin.headers));

    expect(res.statusCode).toBe(422);
    expect(zErrorEnvelope.parse(res.json()).error).toMatchObject({ code: 'PROVIDER_LEAGUE_DISABLED', message: expect.stringContaining(providerLeague.name) as unknown });
    expect(await getPrisma().providerDocument.count()).toBe(0);
    expect(await getPrisma().backgroundJob.count()).toBe(0);
  });

  it('stores the document as checked, without a key its schema does not name', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await addedProviderLeague(admin.headers);
    await mappedLeague(providerLeague);
    const document = eventsDocumentWire({ providerLeagueCode: providerLeague.code, providerSeasonId: SEASON_ID });

    const res = await holdingBackgroundJobs(() => load({ ...document, notInTheSchema: 'kept out' }, admin.headers));

    expect(res.statusCode).toBe(202);
    expect((await documentsOf(providerLeague.id)).map((row) => row.document)).toEqual([document]);
  });

  it('refuses a field document for an event the events sync has not made (422 PROVIDER_DOCUMENT_SCOPE_UNKNOWN naming the id), storing nothing', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await addedProviderLeague(admin.headers);
    await mappedLeague(providerLeague);

    const res = await load(fieldDocumentWire({ providerLeagueCode: providerLeague.code, eventReadId: 'open-9' }), admin.headers);

    expect(res.statusCode).toBe(422);
    expect(zErrorEnvelope.parse(res.json()).error).toMatchObject({ code: 'PROVIDER_DOCUMENT_SCOPE_UNKNOWN', message: expect.stringContaining('open-9') });
    expect(await documentsOf(providerLeague.id)).toEqual([]);
  });

  it('refuses game scores under an event read id with no field document loaded (422 PROVIDER_DOCUMENT_FIELD_NOT_LOADED), storing nothing', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await addedProviderLeague(admin.headers);
    const league = await mappedLeague(providerLeague);
    await event(league, 'Week one', 'week-1');

    const res = await load(scoresDocumentWire({ providerLeagueCode: providerLeague.code, eventReadId: 'week-1' }), admin.headers);

    expect(res.statusCode).toBe(422);
    expect(zErrorEnvelope.parse(res.json()).error).toMatchObject({ code: 'PROVIDER_DOCUMENT_FIELD_NOT_LOADED', message: expect.stringContaining('week-1') });
    expect(await documentsOf(providerLeague.id)).toEqual([]);
  });

  it('refuses a body over 5 MB with 413 before reading it, storing nothing', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await addedProviderLeague(admin.headers);
    await mappedLeague(providerLeague);
    const document = eventsDocumentWire({ providerLeagueCode: providerLeague.code, providerSeasonId: SEASON_ID });
    const [first] = document.events;

    const res = await load({ ...document, events: [{ ...first, name: 'x'.repeat(5 * 1024 * 1024) }] }, admin.headers);

    expect(res.statusCode).toBe(413);
    expect(zErrorEnvelope.safeParse(res.json()).success).toBe(true);
    expect(await documentsOf(providerLeague.id)).toEqual([]);
  });

  it('stores no document when the sync it starts cannot be queued: the document and its jobs are written together or not at all', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await addedProviderLeague(admin.headers);
    await mappedLeague(providerLeague);
    const document = eventsDocumentWire({ providerLeagueCode: providerLeague.code, providerSeasonId: SEASON_ID });

    const res = await withBackgroundJobsFailing('SYNC_LEAGUE_EVENTS', () => holdingBackgroundJobs(() => load(document, admin.headers)));

    expect(res.statusCode).toBe(500);
    expect(await documentsOf(providerLeague.id)).toEqual([]);
  });
});

describe('PrismaProviderDocumentRepository', () => {
  const eventsScope = { syncKind: ProviderSyncKind.EVENTS, providerSeasonId: SEASON_ID } as const;
  const write = (providerLeagueId: string, loadedByUserId: string, loadedAt: Date, marker: string, scope: Parameters<PrismaProviderDocumentRepository['findNewest']>[1] = eventsScope) => ({
    providerLeagueId, scope, shapeVersion: 1, document: { marker }, loadedByUserId, loadedAt,
  });
  const store = (...args: Parameters<typeof write>) => asWriteRoute(() => repository().store(write(...args), []));

  describe('findNewest', () => {
    it('[season-scope] answers the document of the Season id loaded last at the provider leagues named, the higher id when two were loaded at one moment, and null where none was loaded', async () => {
      const admin = await createTestUser({ isRootAdmin: true });
      const league = await addedProviderLeague(admin.headers);
      const other = await addedProviderLeague(admin.headers);
      const early = new Date('2026-07-01T00:00:00.000Z');
      const late = new Date('2026-07-02T00:00:00.000Z');
      const rosterScope = { syncKind: ProviderSyncKind.ROSTER, providerSeasonId: SEASON_ID } as const;
      await store(league.id, admin.user.id, late, 'late');
      await store(league.id, admin.user.id, early, 'early');
      await store(other.id, admin.user.id, early, 'other league');
      await store(league.id, admin.user.id, late, 'field', { syncKind: ProviderSyncKind.FIELD, eventReadId: SEASON_ID });
      const tied = [(await store(league.id, admin.user.id, late, 'roster a', rosterScope)).id, (await store(league.id, admin.user.id, late, 'roster b', rosterScope)).id].sort();

      await expect(repository().findNewest([league.id], eventsScope)).resolves.toMatchObject({ document: { marker: 'late' }, loadedAt: late, shapeVersion: 1 });
      await expect(repository().findNewest([other.id], eventsScope)).resolves.toMatchObject({ document: { marker: 'other league' } });
      await expect(repository().findNewest([league.id], rosterScope)).resolves.toMatchObject({ id: tied[1] });
      await expect(repository().findNewest([league.id], { syncKind: ProviderSyncKind.EVENTS, providerSeasonId: '2027' })).resolves.toBeNull();
      await expect(repository().findNewest([], eventsScope)).resolves.toBeNull();
    });

    it('[event-scope] answers the document of the kind and event read id loaded last, never a Season-scoped document under the same id or another kind\'s', async () => {
      const admin = await createTestUser({ isRootAdmin: true });
      const league = await addedProviderLeague(admin.headers);
      const early = new Date('2026-07-01T00:00:00.000Z');
      const late = new Date('2026-07-02T00:00:00.000Z');
      const fieldScope = { syncKind: ProviderSyncKind.FIELD, eventReadId: SEASON_ID } as const;
      await store(league.id, admin.user.id, late, 'events');
      await store(league.id, admin.user.id, early, 'field early', fieldScope);
      await store(league.id, admin.user.id, late, 'field late', fieldScope);
      await store(league.id, admin.user.id, late, 'another event', { syncKind: ProviderSyncKind.FIELD, eventReadId: 'open-1' });

      await expect(repository().findNewest([league.id], fieldScope)).resolves.toMatchObject({ document: { marker: 'field late' } });
      await expect(repository().findNewest([league.id], { syncKind: ProviderSyncKind.FIELD, eventReadId: 'open-1' })).resolves.toMatchObject({ document: { marker: 'another event' } });
      await expect(repository().findNewest([league.id], { syncKind: ProviderSyncKind.SCORES, eventReadId: SEASON_ID })).resolves.toBeNull();
    });
  });

  it('store writes the document with the jobs handed to it, and neither when a job cannot be written', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await addedProviderLeague(admin.headers);
    const league = await mappedLeague(providerLeague);
    const job = syncLeagueEventsJob(integrationBackgroundJobs().queue, { of: SyncLeagueEventsOf.SEASON, ...league }, { start: { trigger: JobTrigger.ADMIN, startedByUserId: admin.user.id } });
    const now = new Date('2026-07-01T00:00:00.000Z');

    await asWriteRoute(() => repository().store(write(providerLeague.id, admin.user.id, now, 'with a job'), [job]));
    await expect(withBackgroundJobsFailing('SYNC_LEAGUE_EVENTS', () => asWriteRoute(() => repository().store(write(providerLeague.id, admin.user.id, now, 'refused'), [job])))).rejects.toThrow();

    expect((await documentsOf(providerLeague.id)).map((row) => row.document)).toEqual([{ marker: 'with a job' }]);
    expect(await getPrisma().backgroundJob.count({ where: { sportLeagueId: league.sportLeagueId, type: 'SYNC_LEAGUE_EVENTS' } })).toBe(1);
  });

  it('findSeasonTargets answers the Seasons named by the id in leagues syncing from the provider league, not a league only mapped to it, another Season id or another provider league', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await addedProviderLeague(admin.headers);
    const otherProviderLeague = await addedProviderLeague(admin.headers);
    const syncing = await mappedLeague(providerLeague);
    await mappedLeague(providerLeague, false);
    await mappedLeague(otherProviderLeague);

    await expect(repository().findSeasonTargets(providerLeague.id, SEASON_ID)).resolves.toEqual([syncing]);
    await expect(repository().findSeasonTargets(providerLeague.id, '2027')).resolves.toEqual([]);
  });

  it('findEventTargets answers the event the provider league names by the id, and for a Season\'s id that Season\'s events with no id of their own there, never a test event', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await addedProviderLeague(admin.headers);
    const league = await mappedLeague(providerLeague);
    const elsewhere = await mappedLeague(await addedProviderLeague(admin.headers));
    const own = await event(league, 'Own id', 'open-1');
    const bySeason = await event(league, 'Read by its Season');
    const testEvent = await event(league, 'Test event');
    await linkTestSlot(getPrisma(), testEvent);
    await event(elsewhere, 'Another provider league', 'open-1');
    const target = (sportEventId: string) => ({ sportLeagueId: league.sportLeagueId, sportEventId });

    await expect(repository().findEventTargets(providerLeague.id, 'open-1')).resolves.toEqual([target(own.id)]);
    await expect(repository().findEventTargets(providerLeague.id, SEASON_ID)).resolves.toEqual([target(bySeason.id)]);
    await expect(repository().findEventTargets(providerLeague.id, 'open-2')).resolves.toEqual([]);
  });

  it('findGameTargets answers the Games the provider league names by the ids, each with its event, and none for an id it does not name', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await addedProviderLeague(admin.headers);
    const league = await mappedLeague(providerLeague);
    const week = await event(league, 'Week');
    const prisma = getPrisma();
    await createRoundRows(prisma, new PrismaSportEventRoundRepository(getAppPrisma()), week, [{ roundNumber: 1, scheduledDate: week.startDate }]);
    const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId: week.id }, select: { id: true, sportEventSlotId: true } });
    const match = await createMatchRow(prisma, { sportEventId: week.id, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber: 1, teams: [null, null], isNeutralSite: true, providerMapping: { providerCode: ProviderCode.POOLMASTER, externalId: 'game-1' } });
    const game = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: match.id }, select: { id: true } });

    await expect(repository().findGameTargets(providerLeague.id, ['game-1', 'game-2'])).resolves.toEqual([
      { sportLeagueId: league.sportLeagueId, sportEventId: week.id, sportEventRoundMatchGameId: game.id },
    ]);
    await expect(repository().findGameTargets(providerLeague.id, ['game-2'])).resolves.toEqual([]);
    await expect(repository().findGameTargets(providerLeague.id, [])).resolves.toEqual([]);
  });
});
