import { asTestLaidJob } from '../../support/in-memory-background-jobs';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import {
  LeaguePhase, ParticipantType, ProviderCode, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncFindingStatus, ProviderSyncKind, ProviderSyncStart, Sport, SportEventStatus,
} from '@poolmaster/shared/domain';
import { PROVIDER_DOCUMENT_SHAPE_VERSIONS, ProviderCreatedResponseSchema, ProviderLeagueResponseSchema, ProviderListResponseSchema, SportLeagueListResponseSchema, type ProviderDocumentLoadResponse, type ProviderIdentityMappingsResponse } from '@poolmaster/shared/dto';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import type { ProviderDocumentRepository } from '@poolmaster/shared/db';
import { syncLeagueEventsJob, SyncLeagueEventsOf } from '../../../packages/core-api/src/modules/events/league-events-sync-job';
import { expectDefined } from '../../support/expect-defined';
import { expectSameStatementCount } from '../query-scaling';
import { recordStatements } from '../statement-log';
import { syncLeagueTo } from '../../support/league-sync';
import { eventsDocumentWire, fieldDocumentWire, scoresDocumentWire } from '../../support/provider-documents';
import { createMatchRow } from '../../support/match-rows';
import { createRoundRows, createSportEventRow } from '../../support/sport-event-rows';
import { deleteTestSportLeagues, linkTestSlot } from '../../support/test-slots';
import { insertTestSportLeague } from '../../support/test-sport-league';
import {
  asWriteRoute,
  cleanupTestData,
  integrationBackgroundJobs,
  createTestUser,
  getApp,
  getPrisma,
  holdingBackgroundJobs,
  setupIntegrationTests,
  teardownIntegrationTests,
  withBackgroundJobsFailing,
  integrationAdapters,
  integrationOwners,
} from '../helpers';

// A provider whose reads return loaded documents (#3282), against the shared app and real
// Postgres: the route that adds one of its leagues, the route that loads a document, each with
// its documented answer and refusals, and the ProviderDocument table's reads. The syncs a load
// queues are held here; what they write is `tests/functional/provider-documents.functional.ts`.

const SEASON_ID = '2026';
const POOLMASTER_SOURCE = ProviderCode.POOLMASTER;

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
  await prisma.sportLeagueParticipantProviderMapping.deleteMany({ where: { sportLeagueId: { in: leagueIds } } });
  await prisma.sportLeagueParticipant.deleteMany({ where: { sportLeagueId: { in: leagueIds } } });
  await deleteTestSportLeagues(prisma, leagueIds);
  const madeProviderLeagueIds = providerLeagueIds.splice(0);
  await prisma.providerDocument.deleteMany({ where: { providerLeagueId: { in: madeProviderLeagueIds } } });
  await prisma.providerLeague.deleteMany({ where: { id: { in: madeProviderLeagueIds } } });
  // The app serves the provider rows it last read: a save re-reads them, without the leagues deleted here.
  const provider = await poolmaster();
  const admin = await createTestUser({ isRootAdmin: true });
  await getApp().inject({ method: 'PATCH', url: `/api/v1/ingestion/provider-settings/${provider.id}`, headers: admin.headers, payload: { hasPlayerStats: provider.hasPlayerStats } });
});

const repository = () => integrationOwners().ingestion.providerDocuments;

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
  return createSportEventRow(integrationOwners().events.sportEvents, {
    ...league,
    ...(externalId !== undefined && { providerRef: { providerCode: POOLMASTER_SOURCE, externalId } }),
    name,
    startDate: new Date('2026-07-16T00:00:00.000Z'),
    status: SportEventStatus.DRAFT,
    autoLifecycleEnabled: true,
  });
}

/** `count` events under way in the league's Season, each with one Game, which holds its own id at the provider league: named there by an id of their own, or read by their Season's. */
async function eventsWithGames(league: { sportLeagueId: string; sportLeagueSeasonId: string }, count: number, named: 'BY_OWN_ID' | 'BY_SEASON'): Promise<string[]> {
  const prisma = getPrisma();
  const gameIds: string[] = [];
  for (let index = 1; index <= count; index += 1) {
    const made = await event(league, `Week ${String(index)}`, named === 'BY_OWN_ID' ? `week-${String(index)}-${randomUUID().slice(0, 8)}` : undefined);
    await asWriteRoute(() => createRoundRows(prisma, integrationOwners().events.sportEventRounds, made, [{ roundNumber: 1, scheduledDate: made.startDate }]));
    const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId: made.id }, select: { id: true, sportEventSlotId: true } });
    const match = await createMatchRow(prisma, { sportEventId: made.id, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber: 1, teams: [null, null], isNeutralSite: true });
    gameIds.push((await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: match.id }, select: { id: true } })).id);
    await prisma.sportEvent.update({ where: { id: made.id }, data: { status: SportEventStatus.IN_PROGRESS } });
  }
  return gameIds;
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
    const listed = ProviderListResponseSchema.parse(listRes.json()).providers.find((summary) => summary.settings.code === ProviderCode.POOLMASTER);
    expect(listed?.settings).toMatchObject({ connection: null, syncStart: 'ON_LOAD', webhooksEnabled: false });
    expect(listed?.settings.leagues.map((each) => each.id)).toContain(league.id);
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

  it('stores the weekly poll size a new league states (#2165), stores none when the body leaves it out, and refuses a size below 1 or above 100 (400), adding no league then', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const url = `/api/v1/ingestion/provider-settings/${(await poolmaster()).id}/leagues`;
    const ranked = await post(url, { ...leagueBody(newCode()), pollRankCount: 25 }, admin.headers);
    const unranked = await addedProviderLeague(admin.headers);
    const before = await getPrisma().providerLeague.count();

    const refusals = [await post(url, { ...leagueBody(newCode()), pollRankCount: 0 }, admin.headers), await post(url, { ...leagueBody(newCode()), pollRankCount: 101 }, admin.headers)];

    expect(ranked.statusCode).toBe(201);
    const { league } = ProviderLeagueResponseSchema.parse(ranked.json());
    providerLeagueIds.push(league.id);
    expect(league.pollRankCount).toBe(25);
    expect(unranked.pollRankCount).toBeNull();
    expect(await getPrisma().providerLeague.findUniqueOrThrow({ where: { id: league.id }, select: { pollRankCount: true } })).toEqual({ pollRankCount: 25 });
    expect(refusals.map((res) => res.statusCode)).toEqual([400, 400]);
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
  it('listSportLeagues names the sync provider league of a sport league mapped to a provider league written after this app read its provider rows', async () => {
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

    const res = await getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues?sport=${Sport.GOLF}`, headers: member.headers });

    expect(res.statusCode).toBe(200);
    // The Provider row id stays on the server (#3380).
    expect(res.body).not.toContain('providerRowId');
    expect(SportLeagueListResponseSchema.parse(res.json()).sportLeagues.find((league) => league.id === sportLeagueId)?.syncProviders.find((row) => row.syncKind === ProviderSyncKind.EVENTS)?.mapping).toMatchObject({
      providerLeagueId: added.id, providerLeagueCode: code, providerLeagueName: `Documents ${code}`, providerCode: ProviderCode.POOLMASTER,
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
    expect(answer).toEqual({ providerDocumentId: expect.any(String), syncsQueued: 1, gamesNotHeld: [] });
    expect(await documentsOf(providerLeague.id)).toEqual([expect.objectContaining({
      id: answer.providerDocumentId, syncKind: ProviderSyncKind.EVENTS, providerSeasonId: SEASON_ID, eventReadId: null, shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.EVENTS, document, loadedByUserId: admin.user.id,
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
    expect(await getPrisma().providerDocument.count()).toBe(0);
    expect(await getPrisma().backgroundJob.count()).toBe(0);
  });

  it('refuses a document for a provider league switched off on the Providers page (409 PROVIDER_LEAGUE_DISABLED), storing nothing and queuing nothing', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await addedProviderLeague(admin.headers);
    await mappedLeague(providerLeague);
    const off = await getApp().inject({ method: 'PATCH', url: `/api/v1/ingestion/provider-settings/${(await poolmaster()).id}/leagues/${providerLeague.id}`, headers: admin.headers, payload: JSON.stringify({ isEnabled: false }) });
    expect(off.statusCode).toBe(200);

    const res = await holdingBackgroundJobs(() => load(eventsDocumentWire({ providerLeagueCode: providerLeague.code, providerSeasonId: SEASON_ID }), admin.headers));

    expect(res.statusCode).toBe(409);
    expect(zErrorEnvelope.parse(res.json()).error).toMatchObject({ code: 'PROVIDER_LEAGUE_DISABLED' });
    expect(await getPrisma().providerDocument.count()).toBe(0);
    expect(await getPrisma().backgroundJob.count()).toBe(0);
  });

  it('refuses choosing a provider league switched off on the Providers page for the syncs of a sport league with 409 PROVIDER_NOT_RUNNING, choosing nothing', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await addedProviderLeague(admin.headers);
    const league = await insertTestSportLeague(getPrisma(), { sport: Sport.GOLF, name: `Documents ${randomUUID()}` });
    sportLeagueIds.push(league.id);
    const off = await getApp().inject({ method: 'PATCH', url: `/api/v1/ingestion/provider-settings/${(await poolmaster()).id}/leagues/${providerLeague.id}`, headers: admin.headers, payload: JSON.stringify({ isEnabled: false }) });
    expect(off.statusCode).toBe(200);

    const res = await getApp().inject({ method: 'PUT', url: `/api/v1/sport-leagues/${league.id}/sync-providers`, headers: admin.headers, payload: JSON.stringify({ providerLeagueId: providerLeague.id }) });

    expect([res.statusCode, zErrorEnvelope.parse(res.json()).error.code]).toEqual([409, 'PROVIDER_NOT_RUNNING']);
    expect(await getPrisma().sportLeagueSyncProvider.count({ where: { sportLeagueId: league.id } })).toBe(0);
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
    expect(zErrorEnvelope.parse(res.json()).error).toMatchObject({ code: 'PROVIDER_DOCUMENT_SCOPE_UNKNOWN' });
    expect(await documentsOf(providerLeague.id)).toEqual([]);
  });

  it('refuses game scores none of whose games is a Game of the events read by the id (409 PROVIDER_DOCUMENT_NOTHING_TO_SYNC), storing nothing (#3288)', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await addedProviderLeague(admin.headers);
    const league = await mappedLeague(providerLeague);
    await event(league, 'Week one', 'week-1');
    const unheld = { providerGameId: 'game-9', homeTeamExternalId: 'home', awayTeamExternalId: 'away', state: 'FINAL' as const, homeScore: 21, awayScore: 17 };

    const res = await load(scoresDocumentWire({ providerLeagueCode: providerLeague.code, eventReadId: 'week-1', scores: { category: 'GAME', games: [unheld] } }), admin.headers);

    expect(res.statusCode).toBe(409);
    expect(zErrorEnvelope.parse(res.json()).error).toMatchObject({ code: 'PROVIDER_DOCUMENT_NOTHING_TO_SYNC' });
    expect(await documentsOf(providerLeague.id)).toEqual([]);
  });

  it('queues the syncs of a Season\'s game scores in the same statements for 2 events and Games as for 20', async () => {
    const admin = await createTestUser({ isRootAdmin: true });

    await expectSameStatementCount({
      seed: async (rows) => {
        const providerLeague = await addedProviderLeague(admin.headers);
        const gameIds = await eventsWithGames(await mappedLeague(providerLeague), rows, 'BY_SEASON');
        const games = gameIds.map((providerGameId) => ({ providerGameId, homeTeamExternalId: 'home', awayTeamExternalId: 'away', state: 'FINAL' as const, homeScore: 21, awayScore: 17 }));
        return scoresDocumentWire({ providerLeagueCode: providerLeague.code, eventReadId: SEASON_ID, scores: { category: 'GAME', games } });
      },
      call: async (document) => {
        const res = await load(document, admin.headers);
        expect(res.statusCode).toBe(202);
        return res.json<ProviderDocumentLoadResponse>();
      },
      rowsShown: (loaded) => loaded.syncsQueued,
    });
  });

  it('refuses a body over 5 MB as an invalid request (400) before reading it, storing nothing', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await addedProviderLeague(admin.headers);
    await mappedLeague(providerLeague);
    const document = eventsDocumentWire({ providerLeagueCode: providerLeague.code, providerSeasonId: SEASON_ID });
    const [first] = document.events;

    const res = await load({ ...document, events: [{ ...first, name: 'x'.repeat(5 * 1024 * 1024) }] }, admin.headers);

    expect(res.statusCode).toBe(400);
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

/** Raises an open finding of the PoolMaster provider in the league, as its sync or check would. */
async function raisedFinding(sportLeagueId: string, subject: { kind: ProviderSyncFindingKind; providerValue?: string; syncKind?: ProviderSyncKind; sportLeagueCompetitionId?: string }) {
  const provider = await poolmaster();
  await integrationOwners().ingestion.providerSyncFindings.raise([{
    severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId, sportEventId: null, providerId: provider.id, providerValue: null, providerValueName: null, ...subject,
  }], new Date('2026-07-01T00:00:00.000Z'));
}

async function findingStatuses(sportLeagueId: string): Promise<Record<string, ProviderSyncFindingStatus>> {
  const rows = await getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId }, select: { kind: true, providerValue: true, syncKind: true, status: true } });
  return Object.fromEntries(rows.map((row) => [`${row.kind} ${row.providerValue ?? row.syncKind ?? ''}`, row.status]));
}

describe('writeSportLeagueProviderIdentityMappings (#3282)', () => {
  const write = (sportLeagueId: string, accessToken: string) => getApp().inject({ method: 'POST', url: `/api/v1/sport-leagues/${sportLeagueId}/provider-identity-mappings`, headers: { authorization: `Bearer ${accessToken}` } });
  const position = (sportLeagueId: string, code: string) => getPrisma().sportLeaguePosition.create({ data: { sportLeagueId, code, displayOrder: code.length, isFieldEligible: true }, select: { id: true } });
  const positionCodes = async (sportLeagueId: string) => (await getPrisma().sportLeaguePositionProviderMapping.findMany({ where: { sportLeagueId }, select: { providerCode: true }, orderBy: { providerCode: 'asc' } })).map((row) => row.providerCode);

  it('writes a row for each of the league\'s definitions by its own key or code and resolves the open findings about those values in the same request; a second call adds none, and a call after a definition is added writes only that one', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const league = await mappedLeague(await addedProviderLeague(admin.headers));
    await position(league.sportLeagueId, 'QB');
    await getPrisma().sportLeagueConference.create({ data: { sportLeagueId: league.sportLeagueId, code: 'EAST', name: 'East', description: 'The eastern teams.', displayOrder: 1 } });
    await raisedFinding(league.sportLeagueId, { kind: ProviderSyncFindingKind.CONFERENCE_UNMAPPED, providerValue: 'EAST' });
    await raisedFinding(league.sportLeagueId, { kind: ProviderSyncFindingKind.CONFERENCE_UNMAPPED, providerValue: 'NORTH' });
    const slots = await getPrisma().sportLeagueCompetitionSlot.count({ where: { sportLeagueId: league.sportLeagueId } });

    const first = await write(league.sportLeagueId, admin.accessToken);
    const second = await write(league.sportLeagueId, admin.accessToken);
    await position(league.sportLeagueId, 'RB');
    const afterAdded = await write(league.sportLeagueId, admin.accessToken);

    expect([first.statusCode, second.statusCode, afterAdded.statusCode]).toEqual([200, 200, 200]);
    expect(first.json<ProviderIdentityMappingsResponse>()).toEqual({ added: { slots, positions: 1, conferences: 1, divisions: 0, seedGroups: 0, events: 0, participants: 0, games: 0, seasons: 0 } });
    expect(second.json<ProviderIdentityMappingsResponse>()).toEqual({ added: { slots: 0, positions: 0, conferences: 0, divisions: 0, seedGroups: 0, events: 0, participants: 0, games: 0, seasons: 0 } });
    expect(afterAdded.json<ProviderIdentityMappingsResponse>()).toEqual({ added: { slots: 0, positions: 1, conferences: 0, divisions: 0, seedGroups: 0, events: 0, participants: 0, games: 0, seasons: 0 } });
    expect(await positionCodes(league.sportLeagueId)).toEqual(['QB', 'RB']);
    expect(await findingStatuses(league.sportLeagueId)).toEqual({ 'CONFERENCE_UNMAPPED EAST': ProviderSyncFindingStatus.RESOLVED, 'CONFERENCE_UNMAPPED NORTH': ProviderSyncFindingStatus.OPEN });
  });

  it('writes a seed group\'s row in each competition of the league whose group has the same code, so each competition\'s group reads as its own, and resolves each of those competitions\' open finding about that code, leaving open the finding of a competition with no such group', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const league = await mappedLeague(await addedProviderLeague(admin.headers));
    const phase = await prisma.sportLeaguePhase.upsert({ where: { sportLeagueId_phase: { sportLeagueId: league.sportLeagueId, phase: LeaguePhase.POSTSEASON } }, create: { sportLeagueId: league.sportLeagueId, phase: LeaguePhase.POSTSEASON, isSynced: true }, update: {}, select: { id: true, phase: true } });
    const competition = (code: string, orderIndex: number) => prisma.sportLeagueCompetition.create({
      data: { sportLeagueId: league.sportLeagueId, sportLeaguePhaseId: phase.id, leaguePhase: phase.phase, eventGrouping: 'ONE_EVENT', fieldSource: 'FEED', code, orderIndex },
      select: { id: true },
    });
    const first = await competition('EAST_CUP', 101);
    const second = await competition('WEST_CUP', 102);
    const groupOf = (sportLeagueCompetitionId: string) => prisma.sportLeagueCompetitionSeedGroup.create({
      data: { sportLeagueId: league.sportLeagueId, sportLeagueCompetitionId, code: 'A', name: 'Group A', description: 'The first group.', orderIndex: 1, namedPerSeason: false },
      select: { id: true },
    });
    const firstGroup = await groupOf(first.id);
    const secondGroup = await groupOf(second.id);
    const groupless = await competition('NORTH_CUP', 103);
    for (const each of [first, second, groupless]) {
      await raisedFinding(league.sportLeagueId, { kind: ProviderSyncFindingKind.SEED_GROUP_UNMAPPED, providerValue: 'A', sportLeagueCompetitionId: each.id });
    }

    const res = await write(league.sportLeagueId, admin.accessToken);

    expect(res.statusCode).toBe(200);
    expect(res.json<ProviderIdentityMappingsResponse>().added.seedGroups).toBe(2);
    const rows = await prisma.sportLeagueCompetitionSeedGroupProviderMapping.findMany({ where: { sportLeagueId: league.sportLeagueId }, select: { sportLeagueCompetitionId: true, seedGroupId: true, providerValue: true } });
    expect(new Map(rows.map((row) => [row.sportLeagueCompetitionId, row]))).toEqual(new Map([
      [first.id, { sportLeagueCompetitionId: first.id, seedGroupId: firstGroup.id, providerValue: 'A' }],
      [second.id, { sportLeagueCompetitionId: second.id, seedGroupId: secondGroup.id, providerValue: 'A' }],
    ]));
    expect(rows).toHaveLength(2);
    const seedGroupFindings = await prisma.providerSyncFinding.findMany({ where: { sportLeagueId: league.sportLeagueId, kind: ProviderSyncFindingKind.SEED_GROUP_UNMAPPED }, select: { sportLeagueCompetitionId: true, status: true } });
    expect(new Map(seedGroupFindings.map((row) => [row.sportLeagueCompetitionId, row.status]))).toEqual(new Map([
      [first.id, ProviderSyncFindingStatus.RESOLVED],
      [second.id, ProviderSyncFindingStatus.RESOLVED],
      [groupless.id, ProviderSyncFindingStatus.OPEN],
    ]));
  });

  it('writes the ids of 20 events, Games and participants in the same statements as of 2', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });

    await expectSameStatementCount({
      seed: async (rows) => {
        const league = await mappedLeague(await addedProviderLeague(admin.headers));
        await eventsWithGames(league, rows, 'BY_OWN_ID');
        // A Game made at this league holds its id from the start: without it, as one made before the league read this provider.
        await prisma.sportEventRoundMatchGameProviderMapping.deleteMany({ where: { sportLeagueId: league.sportLeagueId } });
        await prisma.sportLeagueParticipant.createMany({ data: Array.from({ length: rows }, (_, index) => ({ sportLeagueId: league.sportLeagueId, name: `Player ${String(index)}`, participantType: ParticipantType.INDIVIDUAL })) });
        return { league, rows };
      },
      call: async ({ league, rows }) => {
        const { added } = (await write(league.sportLeagueId, admin.accessToken)).json<ProviderIdentityMappingsResponse>();
        expect(added).toMatchObject({ participants: rows, games: rows });
        return added;
      },
      rowsShown: (added) => added.participants,
    });
  });

  it('refuses a league syncing from a provider that names its own values (422), a league that syncs from none (409), an unknown league (404) and a member (403), writing no row', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const member = await createTestUser();
    const licensed = await insertTestSportLeague(getPrisma(), { sport: Sport.GOLF, name: `Documents ${randomUUID()}` });
    const unsynced = await insertTestSportLeague(getPrisma(), { sport: Sport.GOLF, name: `Documents ${randomUUID()}` });
    sportLeagueIds.push(licensed.id, unsynced.id);
    await syncLeagueTo(getPrisma(), licensed.id, 'pga');
    await position(licensed.id, 'QB');
    await position(unsynced.id, 'QB');

    const refusals = [await write(licensed.id, admin.accessToken), await write(unsynced.id, admin.accessToken), await write(randomUUID(), admin.accessToken), await write(licensed.id, member.accessToken)];

    expect(refusals.map((res) => res.statusCode)).toEqual([422, 409, 404, 403]);
    expect(refusals.slice(0, 3).map((res) => zErrorEnvelope.parse(res.json()).error.code)).toEqual(['PROVIDER_NAMES_ITS_OWN_VALUES', 'SPORT_LEAGUE_NOT_SYNCED', 'SPORT_LEAGUE_NOT_FOUND']);
    expect(await positionCodes(licensed.id)).toEqual([]);
    expect(await positionCodes(unsynced.id)).toEqual([]);
  });
});

describe('a provider league\'s expected gaps between loads (#3282)', () => {
  const patch = (providerId: string, providerLeagueId: string, payload: Record<string, unknown>, headers: Record<string, string>) =>
    getApp().inject({ method: 'PATCH', url: `/api/v1/ingestion/provider-settings/${providerId}/leagues/${providerLeagueId}`, headers, payload });
  const savedGaps = async (providerLeagueId: string) => (await getPrisma().providerLeagueSyncExpectation.findMany({ where: { providerLeagueId }, select: { syncKind: true, expectedGapMinutes: true }, orderBy: { syncKind: 'asc' } }));

  it('updateProviderLeague saves the gaps given as the league\'s whole set and answers them, replaces the set on the next save, and leaves it alone when a save names none', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const provider = await poolmaster();
    const league = await addedProviderLeague(admin.headers);
    const scores = { syncKind: ProviderSyncKind.SCORES, expectedGapMinutes: 30 };
    const field = { syncKind: ProviderSyncKind.FIELD, expectedGapMinutes: 1440 };

    const saved = await patch(provider.id, league.id, { loadExpectations: [scores, field] }, admin.headers);
    const other = await patch(provider.id, league.id, { quietAfterMinutes: 200 }, admin.headers);
    const afterOther = await savedGaps(league.id);
    const replaced = await patch(provider.id, league.id, { loadExpectations: [{ ...scores, expectedGapMinutes: 45 }] }, admin.headers);

    expect([saved.statusCode, other.statusCode, replaced.statusCode]).toEqual([200, 200, 200]);
    expect(ProviderLeagueResponseSchema.parse(saved.json()).league.loadExpectations).toEqual([field, scores]);
    expect(afterOther).toEqual([field, scores]);
    expect(ProviderLeagueResponseSchema.parse(replaced.json()).league.loadExpectations).toEqual([{ ...scores, expectedGapMinutes: 45 }]);
    expect(await savedGaps(league.id)).toEqual([{ ...scores, expectedGapMinutes: 45 }]);
  });

  it('updateProviderLeague refuses a gap for a league of a provider that takes no documents (422), a gap outside the range (400) and one sync kind named twice (400), saving none', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const provider = await poolmaster();
    const league = await addedProviderLeague(admin.headers);
    const called = await getPrisma().providerLeague.findFirstOrThrow({ where: { code: 'pga', provider: { code: ProviderCode.BALLDONTLIE } }, select: { id: true, providerId: true } });
    const scores = { syncKind: ProviderSyncKind.SCORES, expectedGapMinutes: 30 };

    const refusals = [
      await patch(called.providerId, called.id, { loadExpectations: [scores] }, admin.headers),
      await patch(provider.id, league.id, { loadExpectations: [{ ...scores, expectedGapMinutes: 0 }] }, admin.headers),
      await patch(provider.id, league.id, { loadExpectations: [scores, scores] }, admin.headers),
    ];

    expect(refusals.map((res) => res.statusCode)).toEqual([422, 400, 400]);
    expect(zErrorEnvelope.parse(refusals[0].json()).error.code).toBe('PROVIDER_TAKES_NO_DOCUMENTS');
    expect(await savedGaps(league.id)).toEqual([]);
    expect(await savedGaps(called.id)).toEqual([]);
  });

  it('loadProviderDocument resolves the open overdue finding about the kind loaded in the leagues it is for, leaving another kind\'s open', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await addedProviderLeague(admin.headers);
    const league = await mappedLeague(providerLeague);
    await raisedFinding(league.sportLeagueId, { kind: ProviderSyncFindingKind.PROVIDER_LOAD_OVERDUE, syncKind: ProviderSyncKind.EVENTS });
    await raisedFinding(league.sportLeagueId, { kind: ProviderSyncFindingKind.PROVIDER_LOAD_OVERDUE, syncKind: ProviderSyncKind.ROSTER });

    const res = await holdingBackgroundJobs(() => post('/api/v1/ingestion/provider-documents', eventsDocumentWire({ providerLeagueCode: providerLeague.code, providerSeasonId: SEASON_ID }), admin.headers));

    expect(res.statusCode).toBe(202);
    expect(await findingStatuses(league.sportLeagueId)).toEqual({ 'PROVIDER_LOAD_OVERDUE EVENTS': ProviderSyncFindingStatus.RESOLVED, 'PROVIDER_LOAD_OVERDUE ROSTER': ProviderSyncFindingStatus.OPEN });
  });
});

describe('createTestDataProvider (#3282)', () => {
  const create = (accessToken: string) => getApp().inject({ method: 'POST', url: '/api/v1/ingestion/provider-settings/test-data', headers: { authorization: `Bearer ${accessToken}` } });

  it('makes the test data provider once however often it is called, answers its id, lets a league be added and a document loaded for it, and refuses a member (403)', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const member = await createTestUser();
    const prisma = getPrisma();
    try {
      const refused = await create(member.accessToken);
      const [first, second] = [await create(admin.accessToken), await create(admin.accessToken)];

      expect([refused.statusCode, first.statusCode, second.statusCode]).toEqual([403, 200, 200]);
      const { providerId } = ProviderCreatedResponseSchema.parse(first.json());
      expect(ProviderCreatedResponseSchema.parse(second.json())).toEqual({ providerId });
      expect(await prisma.provider.findMany({ where: { code: ProviderCode.TEST_DATA }, select: { id: true, syncStart: true, namesOurKeys: true, isEnabled: true, baseUrl: true } }))
        .toEqual([{ id: providerId, syncStart: ProviderSyncStart.ON_LOAD, namesOurKeys: true, isEnabled: true, baseUrl: null }]);

      const added = await post(`/api/v1/ingestion/provider-settings/${providerId}/leagues`, leagueBody(newCode()), admin.headers);
      expect(added.statusCode).toBe(201);
      const { league: providerLeague } = ProviderLeagueResponseSchema.parse(added.json());
      const league = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Documents ${randomUUID()}` });
      sportLeagueIds.push(league.id);
      const sportLeagueProviderMappingId = await syncLeagueTo(prisma, league.id, providerLeague.code, ProviderCode.TEST_DATA);
      const { currentSeasonId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: league.id }, select: { currentSeasonId: true } });
      await prisma.sportLeagueSeasonProviderMapping.create({
        data: { sportLeagueId: league.id, sportLeagueSeasonId: expectDefined(currentSeasonId ?? undefined, 'the league\'s current Season'), sportLeagueProviderMappingId, providerSeasonId: SEASON_ID },
      });
      const document = { ...eventsDocumentWire({ providerLeagueCode: providerLeague.code, providerSeasonId: SEASON_ID }), providerCode: ProviderCode.TEST_DATA };

      const loaded = await holdingBackgroundJobs(() => post('/api/v1/ingestion/provider-documents', document, admin.headers));

      expect(loaded.statusCode).toBe(202);
      expect(await prisma.providerDocument.count({ where: { providerLeagueId: providerLeague.id } })).toBe(1);
    } finally {
      // A provider row is reference data to every other test: this one's goes with its leagues.
      await prisma.backgroundJob.deleteMany();
      await deleteTestSportLeagues(prisma, sportLeagueIds.splice(0));
      await prisma.providerDocument.deleteMany({ where: { providerLeague: { provider: { code: ProviderCode.TEST_DATA } } } });
      await prisma.providerLeague.deleteMany({ where: { provider: { code: ProviderCode.TEST_DATA } } });
      await prisma.provider.deleteMany({ where: { code: ProviderCode.TEST_DATA } });
    }
  });
});

describe('PrismaProviderDocumentRepository', () => {
  const eventsScope = { syncKind: ProviderSyncKind.EVENTS, providerSeasonId: SEASON_ID } as const;
  const write = (providerLeagueId: string, loadedByUserId: string, loadedAt: Date, marker: string, scope: Parameters<ProviderDocumentRepository['findNewest']>[1] = eventsScope) => ({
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

  it('findNewestLoadTimes answers when each sync kind was last loaded at each provider league named, whatever its scope, and nothing for a league with no document or one not named', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const [league, second, empty, unnamed] = [await addedProviderLeague(admin.headers), await addedProviderLeague(admin.headers), await addedProviderLeague(admin.headers), await addedProviderLeague(admin.headers)];
    const early = new Date('2026-07-01T00:00:00.000Z');
    const late = new Date('2026-07-02T00:00:00.000Z');
    await store(league.id, admin.user.id, early, 'events early');
    await store(league.id, admin.user.id, late, 'events late', { syncKind: ProviderSyncKind.EVENTS, providerSeasonId: '2027' });
    await store(league.id, admin.user.id, early, 'scores', { syncKind: ProviderSyncKind.SCORES, eventReadId: 'open-1' });
    await store(second.id, admin.user.id, early, 'second league');
    await store(unnamed.id, admin.user.id, late, 'not asked');

    const times = await repository().findNewestLoadTimes([league.id, second.id, empty.id]);

    expect([...times].sort((a, b) => `${a.providerLeagueId} ${a.syncKind}`.localeCompare(`${b.providerLeagueId} ${b.syncKind}`))).toEqual([
      { providerLeagueId: league.id, syncKind: ProviderSyncKind.EVENTS, loadedAt: late },
      { providerLeagueId: league.id, syncKind: ProviderSyncKind.SCORES, loadedAt: early },
      { providerLeagueId: second.id, syncKind: ProviderSyncKind.EVENTS, loadedAt: early },
    ].sort((a, b) => `${a.providerLeagueId} ${a.syncKind}`.localeCompare(`${b.providerLeagueId} ${b.syncKind}`)));
    await expect(repository().findNewestLoadTimes([])).resolves.toEqual([]);
  });

  it('findLoadedScopes answers which of the scopes asked have a document at their provider league, in one statement however many are asked, and reads nothing for none', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const [league, other] = [await addedProviderLeague(admin.headers), await addedProviderLeague(admin.headers)];
    const at = new Date('2026-07-01T00:00:00.000Z');
    const fieldScope = { syncKind: ProviderSyncKind.FIELD, eventReadId: 'open-1' } as const;
    const rosterScope = { syncKind: ProviderSyncKind.ROSTER, providerSeasonId: SEASON_ID } as const;
    await store(league.id, admin.user.id, at, 'events');
    await store(league.id, admin.user.id, at, 'events again');
    await store(league.id, admin.user.id, at, 'field', fieldScope);
    await store(other.id, admin.user.id, at, 'roster elsewhere', rosterScope);
    const asked = [
      { providerLeagueId: league.id, scope: eventsScope },
      { providerLeagueId: league.id, scope: fieldScope },
      { providerLeagueId: league.id, scope: rosterScope },
      { providerLeagueId: league.id, scope: { syncKind: ProviderSyncKind.SCORES, eventReadId: 'open-1' } as const },
      { providerLeagueId: other.id, scope: eventsScope },
    ];

    const { result, statements } = await recordStatements(() => repository().findLoadedScopes(asked));
    const { statements: none } = await recordStatements(() => repository().findLoadedScopes([]));

    expect(result).toEqual([asked[0], asked[1]]);
    expect(statements).toHaveLength(1);
    expect(none).toHaveLength(0);
  });

  it('store writes the document with the jobs handed to it, and neither when a job cannot be written', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await addedProviderLeague(admin.headers);
    const league = await mappedLeague(providerLeague);
    const job = asTestLaidJob(() => syncLeagueEventsJob(integrationBackgroundJobs().queue, { of: SyncLeagueEventsOf.SEASON, ...league }, {}));
    const now = new Date('2026-07-01T00:00:00.000Z');

    await asWriteRoute(() => repository().store(write(providerLeague.id, admin.user.id, now, 'with a job'), [job]));
    await expect(withBackgroundJobsFailing('SYNC_LEAGUE_EVENTS', () => asWriteRoute(() => repository().store(write(providerLeague.id, admin.user.id, now, 'refused'), [job])))).rejects.toThrow();

    expect((await documentsOf(providerLeague.id)).map((row) => row.document)).toEqual([{ marker: 'with a job' }]);
    expect(await getPrisma().backgroundJob.count({ where: { sportLeagueId: league.sportLeagueId, type: 'SYNC_LEAGUE_EVENTS' } })).toBe(1);
  });

  it('PrismaSportLeagueSeasonRepository.findNamedAtProviderLeague answers the Seasons named by the id in leagues syncing from the provider league, not a league only mapped to it, another Season id or another provider league', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await addedProviderLeague(admin.headers);
    const otherProviderLeague = await addedProviderLeague(admin.headers);
    const syncing = await mappedLeague(providerLeague);
    await mappedLeague(providerLeague, false);
    await mappedLeague(otherProviderLeague);

    await expect(integrationAdapters().sportLeagueSeasons.findNamedAtProviderLeague(providerLeague.id, ProviderSyncKind.SCORES, SEASON_ID)).resolves.toEqual([syncing]);
    await expect(integrationAdapters().sportLeagueSeasons.findNamedAtProviderLeague(providerLeague.id, ProviderSyncKind.SCORES, '2027')).resolves.toEqual([]);
  });

  it('PrismaSportEventRepository.findReadBy answers the event a mapping names by the id, and for a Season\'s id that Season\'s events with no id of their own there: a test event among them whose Game holds the id its load wrote there, since the provider league names our keys, but not one made by hand, which holds none (#3290)', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await addedProviderLeague(admin.headers);
    const league = await mappedLeague(providerLeague);
    const elsewhere = await mappedLeague(await addedProviderLeague(admin.headers));
    const own = await event(league, 'Own id', 'open-1');
    const bySeason = await event(league, 'Read by its Season');
    const testEvent = await event(league, 'Test event');
    await linkTestSlot(getPrisma(), testEvent);
    const prisma = getPrisma();
    await asWriteRoute(() => createRoundRows(prisma, integrationOwners().events.sportEventRounds, testEvent, [{ roundNumber: 1, scheduledDate: testEvent.startDate }]));
    const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId: testEvent.id }, select: { id: true, sportEventSlotId: true } });
    // Its Game made on a test event holds no id of our own there; the load of its document writes the one it names.
    const match = await createMatchRow(prisma, { sportEventId: testEvent.id, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber: 1, teams: [null, null], isNeutralSite: true });
    const game = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: match.id }, select: { id: true } });
    const mapping = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: league.sportLeagueId, providerLeagueId: providerLeague.id }, select: { id: true } });
    await prisma.sportEventRoundMatchGameProviderMapping.create({ data: { sportEventRoundMatchGameId: game.id, sportLeagueId: league.sportLeagueId, sportLeagueProviderMappingId: mapping.id, externalId: 'game-1' } });
    const handMade = await event(league, 'Test event made by hand');
    await linkTestSlot(getPrisma(), handMade);
    await event(elsewhere, 'Another provider league', 'open-1');
    const target = (id: string) => ({ id, sportLeagueId: league.sportLeagueId });
    const readBy = (eventReadId: string, sportLeagueSeasonIds: string[] = []) => integrationAdapters().sportEvents.findReadBy({ sportLeagueProviderMappingIds: [mapping.id], kind: ProviderSyncKind.SCORES, eventReadId, sportLeagueSeasonIds });

    await expect(readBy('open-1')).resolves.toEqual([target(own.id)]);
    // A test event takes the documents of a provider naming our keys that can name it (`syncMayWrite`), whose leagues these are.
    expect(new Set(await readBy(SEASON_ID, [league.sportLeagueSeasonId]))).toEqual(new Set([target(bySeason.id), target(testEvent.id)]));
    await expect(readBy('open-2')).resolves.toEqual([]);
  });

  it('PrismaSportEventRoundMatchGameRepository.findNamedAtProviderLeague answers the Games the provider league names by the ids, each with its event, and none for an id it does not name', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await addedProviderLeague(admin.headers);
    const league = await mappedLeague(providerLeague);
    const week = await event(league, 'Week');
    const prisma = getPrisma();
    await asWriteRoute(() => createRoundRows(prisma, integrationOwners().events.sportEventRounds, week, [{ roundNumber: 1, scheduledDate: week.startDate }]));
    const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId: week.id }, select: { id: true, sportEventSlotId: true } });
    // Made at a league that reads a provider naming our keys, the Game is named there by its own id (#3288).
    const match = await createMatchRow(prisma, { sportEventId: week.id, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber: 1, teams: [null, null], isNeutralSite: true });
    const game = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: match.id }, select: { id: true } });

    for (const kind of [ProviderSyncKind.SCORES, ProviderSyncKind.BOX_SCORES] as const) {
      await expect(integrationAdapters().sportEventRoundMatchGames.findNamedAtProviderLeague(providerLeague.id, kind, [game.id, 'game-2'])).resolves.toEqual([
        { sportLeagueId: league.sportLeagueId, sportEventId: week.id, sportEventRoundMatchGameId: game.id, providerGameId: game.id },
      ]);
    }
    await expect(integrationAdapters().sportEventRoundMatchGames.findNamedAtProviderLeague(providerLeague.id, ProviderSyncKind.SCORES, ['game-2'])).resolves.toEqual([]);
    await expect(integrationAdapters().sportEventRoundMatchGames.findNamedAtProviderLeague(providerLeague.id, ProviderSyncKind.SCORES, [])).resolves.toEqual([]);
  });
});
