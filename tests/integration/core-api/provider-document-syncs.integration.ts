import { refusedFieldOf } from '@poolmaster/contract/error-details';
import type { ErrorEnvelope } from '@poolmaster/shared/dto';
import { viaSweep } from '../../support/in-memory-background-jobs';
import { join } from 'node:path';
import { readDocumentSet, shiftedDocument, weeksFrom, type TestDataDocument } from '@poolmaster/test-data-documents';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { AdminOverrideFact, AdminOverrideKind, AdminOverrideStatus, BackgroundJobStatus, GameSideStatus, JobErrorType, MatchStatus, ProviderCode, ProviderGameState, ProviderSyncFindingKind, ProviderSyncFindingStatus, ProviderSyncKind, ProviderSyncRunStatus, ProviderSyncStart, SeasonScheduleState, SeasonSlotStatus, Sport, SportEventStatus, StartPrecision, SyncRowFailureReason, SyncWriteDisposition, SyncWriteSubject, ValuationSource } from '@poolmaster/shared/domain';
import { SportLeagueParticipantListResponseSchema, ProviderDocumentSchema, ProviderLeagueResponseSchema, ProviderSyncRunDetailDtoSchema, SportEventOverviewResponseSchema, SportLeagueSyncListResponseSchema, SyncableProviderLeagueListResponseSchema, SyncProvidersResponseSchema, type FieldRowAdminActionsResponse, type ProviderDocumentWire, type RoundCallOffResponse, type ProviderIdentityMappingsResponse, PROVIDER_DOCUMENT_SHAPE_VERSIONS } from '@poolmaster/shared/dto';
import { zProviderDocumentLoadResponse } from '@poolmaster/contract/sdk/schemas';
import { zErrorEnvelope, zSportEventResponse, zSyncProviderChangeDto } from '@poolmaster/contract/sdk/schemas';
import { syncMayWrite } from '../../../packages/core-api/src/adapters/prisma-synced-event';
import { buildProviderAdapters } from '../../../packages/core-api/src/modules/ingestion/core/provider-wiring';
import { checkProviderFindingsJob } from '../../../packages/core-api/src/modules/ingestion/findings/provider-findings-job';
import { expectDefined } from '../../support/expect-defined';
import { expectConstantQueries, expectFixedQueries } from '../query-scaling';
import { expectCountsWithin, recordStatements, statementCounts } from '../statement-log';
import { fakeSportDataProvider } from '../../support/fake-sport-data-provider';
import { allReadSlate, unreadGameOf } from '../../support/feed-rows';
import { syncLeagueTo } from '../../support/league-sync';
import { vendor } from '../../support/provider-places';
import { syncSlotsFor, unmappedSlotFor } from '../../support/sync-slots';
import { deleteTestSportLeagues, linkTestSlot } from '../../support/test-slots';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { linkedProviderEvent } from '../../support/event-edition';
import { moveEventStatus } from '../../support/sport-event-status';
import { createMatchRow } from '../../support/match-rows';
import { createRoundRows, createSportEventRow } from '../../support/sport-event-rows';
import { deleteFieldRowsAndOverrides, deleteMatchesAndOverrides } from '../../support/override-held-deletes';
import { contestOnEvents, contestTemplateId, entrySlotsCreate } from '../../support/contest-rows';
import { newScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { scoreOfText } from '../../support/score-text';
import {
  asWriteRoute, cleanupTestData, createTestUser, getApp, getAppPrisma, getPrisma, getProviderRegistry, integrationBackgroundJobs, runningEveryBackgroundJob, setupIntegrationTests,
  withoutJsonBodyHeaders,
  teardownIntegrationTests,
  eachCallAsWriteRoute,
  integrationAdapters, integrationOwners, sportIdOf,
} from '../helpers';
import { adaptersOver, seedUnit } from '../../support/adapters-over';
import { TEST_PROVIDER_CALL_TUNING } from '../../support/system-config';
import type { GolfRoundUpdate, LiveScoreResult } from '@poolmaster/shared/dto';
import type { ProviderLiveScores } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import type { UnreadGame } from '../../../packages/core-api/src/modules/ingestion/core/short-game-list';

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
  for (const provider of buildProviderAdapters(integrationOwners().ingestion.providerDocuments, { balldontlieApiKey: null, tuning: TEST_PROVIDER_CALL_TUNING })) getProviderRegistry().register(provider);
});
afterEach(async () => {
  const prisma = getPrisma();
  const leagueIds = sportLeagueIds.splice(0);
  await prisma.backgroundJob.deleteMany();
  const ofLeagues = { sportEvent: { sportLeagueId: { in: leagueIds } } };
  await deleteMatchesAndOverrides(prisma, ofLeagues);
  await prisma.sportEventRound.deleteMany({ where: ofLeagues });
  const ofFields = { sportEventParticipant: ofLeagues };
  await prisma.sportEventParticipantStanding.deleteMany({ where: ofFields });
  await prisma.sportEventSlotParticipantValuation.deleteMany({ where: ofFields });
  // A contest's picks (#3700's contest on a shortened tournament) hang from the field rows; cleanupTestData takes its league.
  await prisma.contestEntryPick.deleteMany({ where: ofFields });
  await deleteFieldRowsAndOverrides(prisma, ofLeagues);
  // An event's own name and venue overrides (#3285) hang from the event.
  await prisma.adminOverride.deleteMany({ where: { sportEvent: { sportLeagueId: { in: leagueIds } } } });
  await prisma.sportEvent.deleteMany({ where: { sportLeagueId: { in: leagueIds } } });
  await prisma.sportLeagueParticipantProviderMapping.deleteMany({ where: { sportLeagueId: { in: leagueIds } } });
  await prisma.sportLeagueParticipant.deleteMany({ where: { sportLeagueId: { in: leagueIds } } });
  await prisma.contestEntry.deleteMany({ where: { contest: { sportLeagueSeason: { sportLeagueId: { in: leagueIds } } } } });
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
async function documentLeague(headers: Record<string, string>, sport: Sport = Sport.GOLF) {
  const poolmaster = await getPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER }, select: { id: true } });
  const code = `syncs-${randomUUID().slice(0, 12)}`;
  const added = await post(`/api/v1/ingestion/provider-settings/${poolmaster.id}/leagues`, { code, name: `Syncs ${code}`, sport, quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120 }, headers);
  expect(added.statusCode).toBe(201);
  const { league } = ProviderLeagueResponseSchema.parse(added.json());
  providerLeagueIds.push(league.id);
  return { id: league.id, code, providerId: poolmaster.id };
}

/**
 * What this file's test leagues' current Season holds: a day back to a month out, past every date its
 * tests give (from two hours ago to a tournament ten to thirteen days out). A Season named for one year holds them in late December too.
 */
function seasonHolds() {
  return { from: new Date(Date.now() - DAY), to: new Date(Date.now() + 30 * DAY) };
}

/** A league of `sport` (golf by default) syncing from the provider league, its current Season under `SEASON_ID` there. */
async function syncedLeague(providerLeagueCode: string, providerCode: ProviderCode, sport: Sport = Sport.GOLF) {
  const prisma = getPrisma();
  const league = await insertTestSportLeague(prisma, { sport, name: `Syncs ${randomUUID()}`, seasonHolds: seasonHolds() });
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
  const source = { providerCode: 'POOLMASTER', providerLeagueCode } as const;
  const theOpen = { idKind: 'EVENT' as const, externalId, name: 'The Open', location: 'St Andrews, Scotland', startDate, end: { at: endDate, precision: StartPrecision.DATE_TIME }, rounds: 4, providerSlots: [{ place: vendor(placeCode), startsAt: startDate, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: endDate, endsAtPrecision: StartPrecision.DATE_TIME }] };
  const round = (participantExternalId: string, strokes: number, scoreToPar: number) => ({ participantExternalId, round: 1, strokes, scoreToPar, thru: 18, status: 'FINISHED' as const });
  const documents = {
    events: { ...source, shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.EVENTS, kind: 'EVENTS', providerSeasonId: SEASON_ID, events: [theOpen] },
    field: { ...source, shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.FIELD, kind: 'FIELD', eventReadId: externalId, event: { ...theOpen, participants: GOLFERS.map((name, index) => ({ externalId: `g-${String(index + 1)}`, name, ranking: index + 1 })) } },
    scores: { ...source, shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.SCORES, kind: 'SCORES', eventReadId: externalId, scores: { category: 'GOLF', externalEventId: externalId, rounds: [round('g-1', 70, -2), round('g-2', 72, 0)] } },
  } satisfies Record<string, ProviderDocumentWire>;
  return { startDate, endDate, ...documents };
}

const DRIVERS = ['Ana Ruiz', 'Ben Cole', 'Cal Moss'] as const;

/**
 * One race weekend ten days out as documents state it, sending only the sessions it plays: its
 * EVENTS, FIELD and SCORES documents for the provider league, each of `sessionStarts` a session of
 * type `Race` (a label no mapping row names), and the drivers ranked and placed in order in each
 * session. Like the race feed, the field states each driver's ranking and no odds.
 */
function raceDocuments(providerLeagueCode: string, externalId: string, sessionStarts: readonly Date[]) {
  const startDate = new Date(Date.now() + 10 * DAY).toISOString();
  const endDate = new Date(Date.now() + 12 * DAY).toISOString();
  const source = { providerCode: 'POOLMASTER', providerLeagueCode } as const;
  const sessions = sessionStarts.map((startsAt, index) => ({ providerSessionId: `${externalId}-s${String(index + 1)}`, sessionType: 'Race', startsAt: startsAt.toISOString() }));
  const weekend = {
    idKind: 'EVENT' as const, externalId, name: 'Harbour Grand Prix', startDate, end: { at: endDate, precision: StartPrecision.DATE_TIME },
    providerSlots: [{ place: vendor(externalId), startsAt: startDate, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: endDate, endsAtPrecision: StartPrecision.DATE_TIME }],
    sessions,
  };
  const runners = DRIVERS.map((_name, index) => ({ participantExternalId: `d-${String(index + 1)}`, status: GameSideStatus.FINISHED, position: index + 1 }));
  return {
    events: { ...source, shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.EVENTS, kind: 'EVENTS', providerSeasonId: SEASON_ID, events: [weekend] },
    field: { ...source, shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.FIELD, kind: 'FIELD', eventReadId: externalId, event: { ...weekend, participants: DRIVERS.map((name, index) => ({ externalId: `d-${String(index + 1)}`, name, ranking: index + 1 })) } },
    scores: { ...source, shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.SCORES, kind: 'SCORES', eventReadId: externalId, scores: { category: 'RACE', externalEventId: externalId, sessions: sessions.map((session) => ({ ...session, isOfficial: true, runners })) } },
  } satisfies Record<string, ProviderDocumentWire>;
}

/** The race league's one event: its Rounds by number and start, and each placed driver by Round. */
async function raceLeftIn(sportLeagueId: string) {
  const prisma = getPrisma();
  const event = await prisma.sportEvent.findFirstOrThrow({ where: { sportLeagueId }, select: { id: true, roundSchedule: { select: { roundNumber: true, scheduledDate: true }, orderBy: { roundNumber: 'asc' } } } });
  const sides = await prisma.sportEventRoundMatchGameSideResult.findMany({
    where: { position: { not: null }, game: { match: { sportEventId: event.id } } },
    select: { position: true, side: { select: { sportEventParticipant: { select: { participant: { select: { name: true } } } } } }, game: { select: { match: { select: { sportEventRound: { select: { roundNumber: true } } } } } } },
  });
  return {
    rounds: event.roundSchedule,
    placed: sides.map((side) => [side.game.match.sportEventRound.roundNumber, side.position, side.side.sportEventParticipant?.participant.name ?? null]).sort((a, b) => String(a).localeCompare(String(b))),
  };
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

/** A golf scores document as a vendor's live read answers it: every golfer read, each with a round. */
function golfScoresOf(scores: LiveScoreResult): ProviderLiveScores {
  if (scores.category !== 'GOLF') throw new Error(`Expected GOLF scores, got ${scores.category}`);
  return { ...scores, notStartedExternalIds: [], failedRows: [] };
}

describe('a row of a vendor\'s answer that does not read is a failed row of its sync, not a failed sync (#4494)', () => {
  const GOOD_ROUND = { round: 1, strokes: 70, scoreToPar: -2, thru: 18, status: GameSideStatus.FINISHED } as const;
  /** A round no golfer plays: minus one strokes. */
  const UNREADABLE_ROUND = { ...GOOD_ROUND, strokes: -1 };

  /** A synced golf tournament with its field written, whose vendor answers whatever `answer.rounds` and `answer.final` hold. */
  async function vendorTournament() {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const externalId = `open-${randomUUID().slice(0, 8)}`;
    const documents = tournamentDocuments(VENDOR_LEAGUE_CODE, externalId, externalId);
    const stamp = { providerCode: ProviderCode.BALLDONTLIE, sport: Sport.GOLF, providerLeagueCode: VENDOR_LEAGUE_CODE };
    const events = ProviderDocumentSchema.parse(documents.events);
    const field = ProviderDocumentSchema.parse(documents.field);
    if (events.kind !== 'EVENTS' || field.kind !== 'FIELD') throw new Error('Expected the tournament\'s EVENTS and FIELD documents.');
    const answer: { rounds: Record<string, Omit<GolfRoundUpdate, 'participantExternalId'>>; final: boolean } = { rounds: {}, final: false };
    getProviderRegistry().register(fakeSportDataProvider({
      providerCode: ProviderCode.BALLDONTLIE,
      getUpcomingEvents: () => Promise.resolve(allReadSlate(events.events.map((event) => ({ ...event, ...stamp })))),
      getEventDetails: () => Promise.resolve({ ...field.event, ...stamp, failedRows: [], unreadGames: [], participants: field.event.participants.map((participant) => ({ ...participant, ...stamp })) }),
      getLiveScores: () => Promise.resolve({
        category: 'GOLF', externalEventId: externalId, final: answer.final, notStartedExternalIds: [], failedRows: [],
        rounds: Object.entries(answer.rounds).map(([participantExternalId, round]) => ({ participantExternalId, ...round })),
      }),
    }));
    const league = await syncedLeague(VENDOR_LEAGUE_CODE, ProviderCode.BALLDONTLIE);
    await syncSlotsFor(prisma, { sportLeagueId: league.sportLeagueId, sportLeagueProviderMappingId: league.sportLeagueProviderMappingId, place: vendor(externalId), seasonIds: [league.sportLeagueSeasonId] });
    const syncNow = async (path: string, payload: Record<string, unknown>) => expect((await runningEveryBackgroundJob(() => post(path, payload, admin.headers))).statusCode).toBe(202);
    await syncNow(`/api/v1/ingestion/sport-leagues/${league.sportLeagueId}/events-sync`, {});
    const event = await prisma.sportEvent.findFirstOrThrow({ where: { sportLeagueId: league.sportLeagueId }, select: { id: true } });
    await syncNow(`/api/v1/ingestion/events/${event.id}/sync`, { kinds: ['FIELD'] });
    await prisma.sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
    /** A root admin's Sync now of the scores: how its run and its job ended, with the run's failed rows. */
    const syncScores = async () => {
      await syncNow(`/api/v1/ingestion/events/${event.id}/sync`, { kinds: ['SCORES'] });
      const run = await prisma.providerSyncRun.findFirstOrThrow({ where: { sportEventId: event.id, kind: ProviderSyncKind.SCORES }, orderBy: { createdAt: 'desc' }, select: { id: true, status: true, errorCount: true, backgroundJobId: true } });
      const job = await prisma.backgroundJob.findUniqueOrThrow({ where: { id: expectDefined(run.backgroundJobId ?? undefined) }, select: { status: true, errorType: true, attempts: true } });
      const res = await getApp().inject({ method: 'GET', url: `/api/v1/ingestion/sync-runs/${run.id}`, headers: withoutJsonBodyHeaders(admin.headers) });
      expect(res.statusCode).toBe(200);
      const rows = ProviderSyncRunDetailDtoSchema.parse(res.json()).details?.writeDiagnostics?.rows ?? [];
      return { run: [run.status, run.errorCount], job, failed: rows.filter((row) => row.disposition === SyncWriteDisposition.FAILED).map((row) => [row.entityType, row.externalId, row.failureReason]) };
    };
    const scores = async () => (await leftIn(league.sportLeagueId)).scores.map((row) => [row.name, row.score]);
    const findings = async () => (await prisma.providerSyncFinding.findMany({ where: { sportEventId: event.id }, select: { kind: true, syncKind: true, status: true, reasonCount: true }, orderBy: { kind: 'asc' } }))
      .map((finding) => [finding.kind, finding.syncKind, finding.status, finding.reasonCount]);
    return { answer, admin, sportEventId: event.id, syncScores, scores, findings };
  }

  it('writes the golfers it can read, records the other as FAILED with its reason, ends its run and its job completed with item errors, and raises one SYNC_ROWS_FAILED that the next clean sync resolves', async () => {
    const { answer, syncScores, scores, findings } = await vendorTournament();
    answer.rounds = { 'g-1': GOOD_ROUND, 'g-2': UNREADABLE_ROUND };

    await expect(syncScores()).resolves.toMatchObject({
      run: [ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS, 1],
      job: { status: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS },
      failed: [[SyncWriteSubject.SPORT_EVENT_PARTICIPANT_STANDING, 'g-2', SyncRowFailureReason.UNREADABLE]],
    });
    expect(await scores()).toEqual([['Ada Stone', 70]]);
    const open = [[ProviderSyncFindingKind.SYNC_ROWS_FAILED, ProviderSyncKind.SCORES, ProviderSyncFindingStatus.OPEN, 1]];
    expect(await findings()).toEqual(open);

    // The same answer again is the same finding, not a second one.
    await syncScores();
    expect(await findings()).toEqual(open);

    answer.rounds = { 'g-1': GOOD_ROUND, 'g-2': { ...GOOD_ROUND, strokes: 72, scoreToPar: 0 } };
    await expect(syncScores()).resolves.toMatchObject({ run: [ProviderSyncRunStatus.COMPLETED, 0], job: { status: BackgroundJobStatus.SUCCEEDED }, failed: [] });
    expect(await scores()).toEqual([['Ada Stone', 70], ['Bea Lake', 72]]);
    expect(await findings()).toEqual([[ProviderSyncFindingKind.SYNC_ROWS_FAILED, ProviderSyncKind.SCORES, ProviderSyncFindingStatus.RESOLVED, 1]]);
  });

  it('ends its run and its job Failed when no golfer reads, writes nothing, and is not run again by itself after a Sync now', async () => {
    const { answer, syncScores, scores, findings } = await vendorTournament();
    answer.rounds = { 'g-1': UNREADABLE_ROUND, 'g-2': UNREADABLE_ROUND };

    await expect(syncScores()).resolves.toMatchObject({ run: [ProviderSyncRunStatus.FAILED, expect.any(Number)], job: { status: BackgroundJobStatus.FAILED, errorType: JobErrorType.NO_ITEM_DONE, attempts: 1 } });

    expect(await scores()).toEqual([]);
    expect(await findings()).toEqual([[ProviderSyncFindingKind.SYNC_FAILED, ProviderSyncKind.SCORES, ProviderSyncFindingStatus.OPEN, null]]);
  });

  it('does not finish the slot on the feed\'s final while a golfer\'s row fails, and finishes it once a root admin enters that golfer\'s round, though the row still fails', async () => {
    const { answer, admin, sportEventId, syncScores, scores, findings } = await vendorTournament();
    answer.rounds = { 'g-1': GOOD_ROUND, 'g-2': UNREADABLE_ROUND };
    answer.final = true;
    const feedFinalAt = async () => (await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId }, select: { feedFinalAt: true } })).feedFinalAt;

    await syncScores();
    expect(await feedFinalAt()).toBeNull();

    const golfer = await getPrisma().sportEventParticipant.findFirstOrThrow({ where: { sportEventId, participant: { name: 'Bea Lake' } }, select: { id: true } });
    const entered = await runningEveryBackgroundJob(() => getApp().inject({
      method: 'PATCH', url: `/api/v1/events/${sportEventId}/rounds/1/golf-scores/${golfer.id}`, headers: admin.headers,
      payload: { strokes: 72, scoreToPar: 0, thru: 18, status: GameSideStatus.FINISHED, note: 'Scorecard checked with the tournament office.' },
    }));
    expect([entered.statusCode, entered.body]).toEqual([200, expect.any(String)]);
    await expect(syncScores()).resolves.toMatchObject({ run: [ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS, 1] });

    expect(await feedFinalAt()).toBeInstanceOf(Date);
    expect(await scores()).toEqual([['Ada Stone', 70], ['Bea Lake', 72]]);
    expect(await findings()).toContainEqual([ProviderSyncFindingKind.SYNC_ROWS_FAILED, ProviderSyncKind.SCORES, ProviderSyncFindingStatus.OPEN, 1]);
  });
});

describe('the syncs a loaded provider document starts (#3282)', () => {
  it('leave the same events, field, scores, sync runs, findings and jobs as the same events, field and scores answered by a vendor\'s adapter, and list the same participants on each league\'s participants read, while each league\'s syncs read names its provider: the push provider on load for the documents league, the vendor for the other (#3871)', async () => {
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
    const vendorId = ProviderCode.BALLDONTLIE;
    const stamp = { providerCode: vendorId, sport: Sport.GOLF };
    const detail = read(documents.field).event;
    getProviderRegistry().register(fakeSportDataProvider({
      providerCode: vendorId,
      getUpcomingEvents: () => Promise.resolve(allReadSlate(read(documents.events).events.map((event) => ({ ...event, ...stamp, providerLeagueCode: VENDOR_LEAGUE_CODE })))),
      getEventDetails: () => Promise.resolve({ ...detail, ...stamp, failedRows: [], unreadGames: [], providerLeagueCode: VENDOR_LEAGUE_CODE, participants: detail.participants.map((participant) => ({ ...participant, ...stamp })) }),
      getLiveScores: () => Promise.resolve(golfScoresOf(read(documents.scores).scores)),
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
    // A participant is its league's, whatever loaded it (#3871): both reads answer the same rows.
    const listed = async (sportLeagueId: string) => {
      const res = await getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues/${sportLeagueId}/participants`, headers: admin.headers });
      expect(res.statusCode).toBe(200);
      return SportLeagueParticipantListResponseSchema.parse(res.json()).participants.map(({ id: _id, sportLeagueId: _league, createdAt: _created, updatedAt: _updated, ...rest }) => rest);
    };
    const [vendorListed, documentsListed] = [await listed(fromVendor.sportLeagueId), await listed(fromDocuments.sportLeagueId)];
    expect(documentsListed).toEqual(vendorListed);
    expect(documentsListed.map((row) => row.name)).toEqual(expect.arrayContaining([...GOLFERS]));
    // Whether a league's participants came from loaded documents is its provider's read, not the participant's (#3871).
    const syncsOf = async (sportLeagueId: string) => {
      const res = await getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues/${sportLeagueId}/syncs`, headers: withoutJsonBodyHeaders(admin.headers) });
      expect(res.statusCode).toBe(200);
      const { provider, syncs } = SportLeagueSyncListResponseSchema.parse(res.json());
      return { providerId: provider?.providerId ?? null, onLoad: syncs.filter((sync) => sync.mode === 'ON_LOAD').map((sync) => sync.kind).sort() };
    };
    const [vendorSyncs, documentsSyncs] = [await syncsOf(fromVendor.sportLeagueId), await syncsOf(fromDocuments.sportLeagueId)];
    expect(documentsSyncs.providerId).toBe(providerLeague.providerId);
    expect(documentsSyncs.onLoad).toEqual(expect.arrayContaining([ProviderSyncKind.EVENTS, ProviderSyncKind.FIELD, ProviderSyncKind.SCORES]));
    expect(vendorSyncs.providerId).not.toBeNull();
    expect(vendorSyncs.providerId).not.toBe(providerLeague.providerId);
    expect(vendorSyncs.onLoad).toEqual([]);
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

  it('place an event on the test slot a document of a provider naming our keys names by its id, leaving its definition\'s synced slot free, and take its FIELD and SCORES documents while it still counts as no real play (Upcoming starts, ratings, cups, the championship year); a vendor\'s feed naming the same id reaches no test slot, and its own place fills the synced slot alone (#3290)', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    /** A test slot of the definition its synced Season slot plays, made through the root admin's route. */
    const testSlotOf = async (sportLeagueId: string, seasonSlotId: string) => {
      const { sportLeagueCompetitionSlotId: slotDefinitionId } = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId }, select: { sportLeagueCompetitionSlotId: true } });
      const made = await post(`/api/v1/sport-leagues/${sportLeagueId}/test-slots`, { slotDefinitionId, label: 'Test open', start: { at: new Date(Date.now() + 10 * DAY).toISOString(), precision: 'DATE_TIME' }, end: { at: new Date(Date.now() + 13 * DAY).toISOString(), precision: 'DATE_TIME' } }, admin.headers);
      expect(made.statusCode).toBe(201);
      return made.json<{ slot: { id: string } }>().slot.id;
    };
    const eventsOn = async (seasonSlotIds: readonly string[]) => Object.fromEntries(await Promise.all(seasonSlotIds.map(async (id) => [id, (await prisma.sportEventSlot.findFirst({ where: { sportLeagueSeasonCompetitionSlotId: id }, select: { sportEventId: true } }))?.sportEventId ?? null] as const)));

    const providerLeague = await documentLeague(admin.headers);
    const fromDocuments = await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER);
    const [documentsSynced] = await syncSlotsFor(prisma, { sportLeagueId: fromDocuments.sportLeagueId, sportLeagueProviderMappingId: fromDocuments.sportLeagueProviderMappingId, place: vendor('the-open'), seasonIds: [fromDocuments.sportLeagueSeasonId] });
    const documentsTest = await testSlotOf(fromDocuments.sportLeagueId, expectDefined(documentsSynced, 'the synced slot'));

    const onTestSlot = tournamentDocuments(providerLeague.code, `open-${randomUUID().slice(0, 8)}`, documentsTest);
    await load(onTestSlot.events, admin.headers);

    const onDocumentSlots = await eventsOn([expectDefined(documentsSynced, 'the synced slot'), documentsTest]);
    const testEventId = expectDefined(onDocumentSlots[documentsTest] ?? undefined, 'the test event');
    expect(onDocumentSlots[expectDefined(documentsSynced, 'the synced slot')]).toBeNull();

    // Its FIELD and SCORES documents reach it through the same load, as they do a synced event.
    await load(onTestSlot.field, admin.headers);
    await prisma.sportEvent.update({ where: { id: testEventId }, data: { status: SportEventStatus.SCHEDULED } });
    await load(onTestSlot.scores, admin.headers);

    const testEventLeft = await leftIn(fromDocuments.sportLeagueId);
    expect(testEventLeft.field.map((row) => row.participant.name)).toEqual([...GOLFERS]);
    expect(testEventLeft.scores.map((row) => [row.name, row.score, row.scoreToPar])).toEqual([['Ada Stone', 70, -2], ['Bea Lake', 72, 0]]);

    // Its scores loaded, it still counts as no real play: Upcoming starts, ratings, cups and the championship year leave it out.
    const upcoming = await integrationAdapters().upcomingStarts.findUpcomingStarts({ from: new Date(), to: new Date(Date.now() + 30 * DAY) });
    expect(upcoming.map((slot) => slot.seasonSlotId)).not.toContain(documentsTest);
    await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: documentsTest }, data: { status: SeasonSlotStatus.COMPLETED } });
    await expect(integrationAdapters().ratingFacts.findAsOfSeasonSlotId(fromDocuments.sportLeagueId)).resolves.toBeNull();
    const { championshipYear } = await prisma.sportLeagueSeason.findUniqueOrThrow({ where: { id: fromDocuments.sportLeagueSeasonId }, select: { championshipYear: true } });
    const realSlots = await prisma.sportLeagueSeasonCompetitionSlot.count({ where: { sportLeagueSeasonId: fromDocuments.sportLeagueSeasonId, isTestData: false } });
    const cupSeasons = await integrationOwners().sportCatalog.championshipSeasons.findCupSeasons([fromDocuments.sportLeagueSeasonId]);
    expect(cupSeasons.map((season) => season.slots.length)).toEqual([realSlots]);
    const settling = (await integrationAdapters().settleSeasons.readSettleSeasons([championshipYear])).get(championshipYear) ?? [];
    expect(settling.find((season) => season.sportLeagueId === fromDocuments.sportLeagueId)?.slotCount).toBe(realSlots);

    const fromVendor = await syncedLeague(VENDOR_LEAGUE_CODE, ProviderCode.BALLDONTLIE);
    const [vendorSynced] = await syncSlotsFor(prisma, { sportLeagueId: fromVendor.sportLeagueId, sportLeagueProviderMappingId: fromVendor.sportLeagueProviderMappingId, place: vendor('the-open'), seasonIds: [fromVendor.sportLeagueSeasonId] });
    const vendorTest = await testSlotOf(fromVendor.sportLeagueId, expectDefined(vendorSynced, 'the vendor\'s synced slot'));
    /** The tournament as the vendor's feed answers it, placed by `placeCode`. */
    const fedAt = (externalId: string, placeCode: string) => {
      const parsed = ProviderDocumentSchema.parse(tournamentDocuments(VENDOR_LEAGUE_CODE, externalId, placeCode).events);
      if (parsed.kind !== 'EVENTS') throw new Error('An EVENTS document reads as one');
      return parsed.events.map((event) => ({ ...event, providerCode: ProviderCode.BALLDONTLIE, sport: Sport.GOLF, providerLeagueCode: VENDOR_LEAGUE_CODE }));
    };
    getProviderRegistry().register(fakeSportDataProvider({
      providerCode: ProviderCode.BALLDONTLIE,
      getUpcomingEvents: () => Promise.resolve(allReadSlate([...fedAt('open-by-id', vendorTest), ...fedAt('open-by-place', 'the-open')])),
    }));

    const synced = await runningEveryBackgroundJob(() => post(`/api/v1/ingestion/sport-leagues/${fromVendor.sportLeagueId}/events-sync`, {}, admin.headers));
    expect(synced.statusCode).toBe(202);

    const onVendorSlots = await eventsOn([expectDefined(vendorSynced, 'the vendor\'s synced slot'), vendorTest]);
    expect(onVendorSlots[vendorTest]).toBeNull();
    expect(onVendorSlots[expectDefined(vendorSynced, 'the vendor\'s synced slot')]).toEqual(expect.any(String));
    expect(await findingsOf(fromVendor.sportLeagueId)).toEqual({ [`SLOT_VALUE_UNMAPPED ${vendorTest}`]: ProviderSyncFindingStatus.OPEN });
  });

  it('raise no SLOT_OUTSIDE_SEASON finding for a test slot dated past the end of the Season, whose dates are its test event\'s and not bound to the Season, while the same dates on a synced slot raise one (#3290)', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await documentLeague(admin.headers);
    const league = await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER);
    const [synced] = await syncSlotsFor(prisma, { sportLeagueId: league.sportLeagueId, sportLeagueProviderMappingId: league.sportLeagueProviderMappingId, place: vendor('late-open'), seasonIds: [league.sportLeagueSeasonId] });
    const { sportLeagueCompetitionSlotId: slotDefinitionId } = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: expectDefined(synced, 'the synced slot') }, select: { sportLeagueCompetitionSlotId: true } });
    // Past the Season's own end, whatever today's date: a Season named for a year runs to that
    // year's end at least (`seasonHolds` only stretches it to a month out), so a date a set number
    // of days from today is past it only in late December.
    const season = await prisma.sportLeagueSeason.findUniqueOrThrow({ where: { id: league.sportLeagueSeasonId }, select: { endsAt: true } });
    const [startsAt, endsAt] = [new Date(season.endsAt.getTime() + 10 * DAY), new Date(season.endsAt.getTime() + 13 * DAY)];
    const made = await post(`/api/v1/sport-leagues/${league.sportLeagueId}/test-slots`, { slotDefinitionId, label: 'Late test open', start: { at: startsAt.toISOString(), precision: 'DATE_TIME' }, end: { at: endsAt.toISOString(), precision: 'DATE_TIME' } }, admin.headers);
    expect(made.statusCode).toBe(201);
    const testSlot = made.json<{ slot: { id: string } }>().slot.id;
    const late = (externalId: string, code: string) => {
      const documents = tournamentDocuments(providerLeague.code, externalId, code);
      const [event] = documents.events.events;
      const play = { ...expectDefined(event.providerSlots[0], 'the play'), startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() };
      return { ...documents.events, events: [{ ...event, startDate: startsAt.toISOString(), end: { at: endsAt.toISOString(), precision: StartPrecision.DATE_TIME }, providerSlots: [play] }] };
    };

    await load(late(`late-${randomUUID().slice(0, 8)}`, testSlot), admin.headers);
    const afterTest = await findingsOf(league.sportLeagueId);
    await load(late(`late-open-${randomUUID().slice(0, 8)}`, 'late-open'), admin.headers);
    const afterSynced = await findingsOf(league.sportLeagueId);

    expect(Object.keys(afterTest).filter((key) => key.startsWith('SLOT_OUTSIDE_SEASON'))).toEqual([]);
    expect(afterSynced['SLOT_OUTSIDE_SEASON late-open']).toBe(ProviderSyncFindingStatus.OPEN);
  });

  it('make a root admin\'s round entry and venue edit on a test event loaded as documents overrides, take the events document\'s location (#3710), as on any fed event: each entry needs a note, the next load of the same document is held and warns, and Remove puts the document\'s value back (#3290)', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await documentLeague(admin.headers);
    const league = await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER);
    const [syncedSlot] = await syncSlotsFor(prisma, { sportLeagueId: league.sportLeagueId, sportLeagueProviderMappingId: league.sportLeagueProviderMappingId, place: vendor('the-open'), seasonIds: [league.sportLeagueSeasonId] });
    const { sportLeagueCompetitionSlotId: slotDefinitionId } = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: expectDefined(syncedSlot, 'the synced slot') }, select: { sportLeagueCompetitionSlotId: true } });
    const made = await post(`/api/v1/sport-leagues/${league.sportLeagueId}/test-slots`, { slotDefinitionId, label: 'Test open', start: { at: new Date(Date.now() + 10 * DAY).toISOString(), precision: 'DATE_TIME' }, end: { at: new Date(Date.now() + 13 * DAY).toISOString(), precision: 'DATE_TIME' } }, admin.headers);
    const testSlotId = made.json<{ slot: { id: string } }>().slot.id;
    const documents = tournamentDocuments(providerLeague.code, `open-${randomUUID().slice(0, 8)}`, testSlotId);
    await load(documents.events, admin.headers);
    await load(documents.field, admin.headers);
    const { sportEventId } = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportLeagueSeasonCompetitionSlotId: testSlotId }, select: { sportEventId: true } });
    // The events document states where the event is played, which the event takes as fed (#3710).
    expect((await prisma.sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { location: true } })).location).toBe('St Andrews, Scotland');
    await prisma.sportEvent.update({ where: { id: sportEventId }, data: { status: SportEventStatus.SCHEDULED } });
    await load(documents.scores, admin.headers);
    const ada = await prisma.sportEventParticipant.findFirstOrThrow({ where: { sportEventId, participant: { name: 'Ada Stone' } }, select: { id: true } });
    const enter = (note: string | null) => runningEveryBackgroundJob(() => getApp().inject({ method: 'PATCH', url: `/api/v1/events/${sportEventId}/rounds/1/golf-scores/${ada.id}`, headers: admin.headers, payload: { strokes: 68, scoreToPar: -4, note } }));
    const adaRound = async () => (await leftIn(league.sportLeagueId)).scores.find((row) => row.name === 'Ada Stone')?.score;

    const unexplained = await enter(null);
    expect([unexplained.statusCode, unexplained.json<{ error: { code: string } }>().error.code]).toEqual([422, 'ADMIN_OVERRIDE_NOTE_REQUIRED']);
    expect(refusedFieldOf(unexplained.json<ErrorEnvelope>().error)).toBe('note');
    expect((await enter('The card was signed for 68.')).statusCode).toBe(200);
    const standing = await prisma.adminOverride.findMany({ where: { enteredByUserId: admin.user.id, status: 'OPEN' }, select: { id: true, fact: true, kind: true } });
    expect(standing).toEqual([{ id: expect.any(String), fact: AdminOverrideFact.STROKE_PLAY_ROUND, kind: AdminOverrideKind.CORRECTION }]);

    // The same document loaded again is held out by the override, and the disagreement is raised.
    await load(documents.scores, admin.headers);
    expect(await adaRound()).toBe(68);
    expect(await findingsOf(league.sportLeagueId)).toEqual({ FEED_DISAGREES_WITH_OVERRIDE: ProviderSyncFindingStatus.OPEN });

    const removed = await runningEveryBackgroundJob(() => getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${expectDefined(standing[0], 'the override').id}/removal`, headers: admin.headers, payload: {} }));
    expect(removed.statusCode).toBe(200);
    expect(await adaRound()).toBe(70);

    // The event's venue is the events document's too, so its edit is a correction with a note, not the admin's own write.
    const venue = (note: string | null) => getApp().inject({ method: 'PATCH', url: `/api/v1/events/${sportEventId}`, headers: admin.headers, payload: { venue: 'Old Course', ...(note !== null && { note }) } });
    const unexplainedVenue = await venue(null);
    expect([unexplainedVenue.statusCode, unexplainedVenue.json<{ error: { code: string } }>().error.code]).toEqual([422, 'ADMIN_OVERRIDE_NOTE_REQUIRED']);
    expect(refusedFieldOf(unexplainedVenue.json<ErrorEnvelope>().error)).toBe('note');
    expect((await venue('Moved to the Old Course.')).statusCode).toBe(200);
    expect(await prisma.adminOverride.findMany({ where: { enteredByUserId: admin.user.id, status: 'OPEN' }, select: { fact: true } })).toEqual([{ fact: AdminOverrideFact.EVENT_VENUE }]);
  });

  it('make a root admin\'s round on a test event loaded as documents, entered before any scores document states it, a FILL with the note; the scores document then states the round in full, which replaces the fill as any fed event\'s does, closing it as stated and raising ADMIN_FILL_REPLACED against it (#3870)', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await documentLeague(admin.headers);
    const league = await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER);
    const [syncedSlot] = await syncSlotsFor(prisma, { sportLeagueId: league.sportLeagueId, sportLeagueProviderMappingId: league.sportLeagueProviderMappingId, place: vendor('the-open'), seasonIds: [league.sportLeagueSeasonId] });
    const { sportLeagueCompetitionSlotId: slotDefinitionId } = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: expectDefined(syncedSlot, 'the synced slot') }, select: { sportLeagueCompetitionSlotId: true } });
    const made = await post(`/api/v1/sport-leagues/${league.sportLeagueId}/test-slots`, { slotDefinitionId, label: 'Test open', start: { at: new Date(Date.now() + 10 * DAY).toISOString(), precision: 'DATE_TIME' }, end: { at: new Date(Date.now() + 13 * DAY).toISOString(), precision: 'DATE_TIME' } }, admin.headers);
    const testSlotId = made.json<{ slot: { id: string } }>().slot.id;
    const documents = tournamentDocuments(providerLeague.code, `open-${randomUUID().slice(0, 8)}`, testSlotId);
    await load(documents.events, admin.headers);
    await load(documents.field, admin.headers);
    const { sportEventId } = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportLeagueSeasonCompetitionSlotId: testSlotId }, select: { sportEventId: true } });
    await prisma.sportEvent.update({ where: { id: sportEventId }, data: { status: SportEventStatus.SCHEDULED } });
    const ada = await prisma.sportEventParticipant.findFirstOrThrow({ where: { sportEventId, participant: { name: 'Ada Stone' } }, select: { id: true } });
    const adaRound = async () => (await leftIn(league.sportLeagueId)).scores.find((row) => row.name === 'Ada Stone')?.score;

    const filled = await runningEveryBackgroundJob(() => getApp().inject({ method: 'PATCH', url: `/api/v1/events/${sportEventId}/rounds/1/golf-scores/${ada.id}`, headers: admin.headers, payload: { strokes: 68, scoreToPar: -4, note: 'The card was signed for 68.' } }));
    expect(filled.statusCode).toBe(200);
    const [fill] = await prisma.adminOverride.findMany({ where: { enteredByUserId: admin.user.id }, select: { id: true, fact: true, kind: true, status: true, note: true } });
    expect(fill).toEqual({ id: expect.any(String), fact: AdminOverrideFact.STROKE_PLAY_ROUND, kind: AdminOverrideKind.FILL, status: 'OPEN', note: 'The card was signed for 68.' });

    // The scores document states Ada's round in full (70): a fill gives way to the feed's first full value (§17).
    await load(documents.scores, admin.headers);
    expect(await adaRound()).toBe(70);
    await expect(prisma.adminOverride.findUniqueOrThrow({ where: { id: expectDefined(fill, 'the fill').id }, select: { status: true, closeReason: true } })).resolves.toEqual({ status: 'CLOSED', closeReason: 'FEED_STATED' });
    expect(await findingsOf(league.sportLeagueId)).toEqual({ ADMIN_FILL_REPLACED: ProviderSyncFindingStatus.OPEN });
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
      return queue.enqueueAll([viaSweep(() => checkProviderFindingsJob(queue, { providerCode: ProviderCode.POOLMASTER }, {}))]);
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

  it('answer the last loaded document of each kind exactly as it was loaded, and loading that answer again changes nothing: the second run of each sync reports no changes', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await documentLeague(admin.headers);
    const league = await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER);
    const externalId = `open-${randomUUID().slice(0, 8)}`;
    await syncSlotsFor(prisma, { sportLeagueId: league.sportLeagueId, sportLeagueProviderMappingId: league.sportLeagueProviderMappingId, place: vendor(externalId), seasonIds: [league.sportLeagueSeasonId] });
    const documents = tournamentDocuments(providerLeague.code, externalId, externalId);
    await load(documents.events, admin.headers);
    await load(documents.field, admin.headers);
    const event = await prisma.sportEvent.findFirstOrThrow({ where: { sportLeagueId: league.sportLeagueId }, select: { id: true } });
    const newest = (kind: string, sportEventId?: string) => getApp().inject({
      method: 'GET', url: '/api/v1/ingestion/provider-documents/newest', headers: withoutJsonBodyHeaders(admin.headers),
      query: { sportLeagueId: league.sportLeagueId, kind, ...(sportEventId === undefined ? {} : { sportEventId }) },
    });

    const [events, field] = [await newest('EVENTS'), await newest('FIELD', event.id)];

    expect([events.statusCode, field.statusCode]).toEqual([200, 200]);
    expect(events.json()).toEqual(documents.events);
    expect(field.json()).toEqual(documents.field);

    // What the syncs wrote, apart from the runs and jobs the second loads add.
    const written = async () => { const left = await leftIn(league.sportLeagueId); return { events: left.events, findings: left.findings }; };
    const before = await written();
    await prisma.backgroundJob.deleteMany();
    await load(ProviderDocumentSchema.encode(ProviderDocumentSchema.decode(events.json())), admin.headers);
    await load(ProviderDocumentSchema.encode(ProviderDocumentSchema.decode(field.json())), admin.headers);

    const runs = await prisma.providerSyncRun.findMany({ where: { OR: [{ sportLeagueId: league.sportLeagueId }, { sportEventId: event.id }] }, select: { kind: true, status: true, changedCount: true }, orderBy: { createdAt: 'asc' } });
    expect(runs.slice(-2)).toEqual([
      { kind: 'EVENTS', status: 'COMPLETED', changedCount: 0 },
      { kind: 'FIELD', status: 'COMPLETED', changedCount: 0 },
    ]);
    expect(await written()).toEqual(before);
  });

  it('answer no last loaded document where none can be: each refusal with its own code, and a stored document that no longer reads as its kind with 409 PROVIDER_DOCUMENT_UNREADABLE', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await documentLeague(admin.headers);
    const league = await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER);
    const unsynced = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Unsynced ${randomUUID()}`, seasonHolds: seasonHolds() });
    sportLeagueIds.push(unsynced.id);
    const externalId = `open-${randomUUID().slice(0, 8)}`;
    await syncSlotsFor(prisma, { sportLeagueId: league.sportLeagueId, sportLeagueProviderMappingId: league.sportLeagueProviderMappingId, place: vendor(externalId), seasonIds: [league.sportLeagueSeasonId] });
    const refusal = async (query: Record<string, string>) => {
      const res = await getApp().inject({ method: 'GET', url: '/api/v1/ingestion/provider-documents/newest', headers: withoutJsonBodyHeaders(admin.headers), query });
      return [res.statusCode, zErrorEnvelope.parse(res.json()).error.code];
    };

    expect(await refusal({ sportLeagueId: randomUUID(), kind: 'EVENTS' })).toEqual([404, 'SPORT_LEAGUE_NOT_FOUND']);
    expect(await refusal({ sportLeagueId: unsynced.id, kind: 'EVENTS' })).toEqual([409, 'SPORT_LEAGUE_NOT_SYNCED']);
    expect(await refusal({ sportLeagueId: league.sportLeagueId, kind: 'EVENTS' })).toEqual([404, 'PROVIDER_DOCUMENT_NOT_LOADED']);
    expect(await refusal({ sportLeagueId: league.sportLeagueId, kind: 'FIELD' })).toEqual([422, 'PROVIDER_DOCUMENT_EVENT_REQUIRED']);
    expect(await refusal({ sportLeagueId: league.sportLeagueId, kind: 'EVENTS', sportLeagueSeasonId: randomUUID() })).toEqual([404, 'SPORT_LEAGUE_SEASON_NOT_FOUND']);
    expect(await refusal({ sportLeagueId: league.sportLeagueId, kind: 'FIELD', sportEventId: randomUUID() })).toEqual([404, 'SPORT_EVENT_NOT_FOUND']);

    const documents = tournamentDocuments(providerLeague.code, externalId, externalId);
    await load(documents.events, admin.headers);
    const event = await prisma.sportEvent.findFirstOrThrow({ where: { sportLeagueId: league.sportLeagueId }, select: { id: true } });
    expect(await refusal({ sportLeagueId: league.sportLeagueId, kind: 'FIELD', sportEventId: event.id })).toEqual([404, 'PROVIDER_DOCUMENT_NOT_LOADED']);
    expect(await refusal({ sportLeagueId: unsynced.id, kind: 'FIELD', sportEventId: event.id })).toEqual([409, 'SPORT_LEAGUE_NOT_SYNCED']);

    // Stored in a shape version a later release no longer reads.
    await prisma.providerDocument.updateMany({ where: { providerLeagueId: providerLeague.id, syncKind: 'EVENTS' }, data: { shapeVersion: 0 } });
    expect(await refusal({ sportLeagueId: league.sportLeagueId, kind: 'EVENTS' })).toEqual([409, 'PROVIDER_DOCUMENT_UNREADABLE']);

    const member = await createTestUser();
    const asMember = await getApp().inject({ method: 'GET', url: '/api/v1/ingestion/provider-documents/newest', headers: withoutJsonBodyHeaders(member.headers), query: { sportLeagueId: league.sportLeagueId, kind: 'EVENTS' } });
    expect(asMember.statusCode).toBe(403);
  });

  it('GET the last loaded document: the same statements for a document of 2 events as for one of 20', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    await expectConstantQueries({
      route: 'GET /api/v1/ingestion/provider-documents/newest',
      seed: async (events) => {
        const providerLeague = await documentLeague(admin.headers);
        const league = await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER);
        const { events: document } = tournamentDocuments(providerLeague.code, 'open', 'open');
        const stored = await post('/api/v1/ingestion/provider-documents', {
          ...document,
          events: Array.from({ length: events }, (_unused, index) => ({ ...document.events[0], externalId: `open-${String(index)}`, name: `Open ${String(index)}` })),
        }, admin.headers);
        expect(stored.statusCode).toBe(202);
        return league;
      },
      call: (league) => getApp().inject({
        method: 'GET', url: '/api/v1/ingestion/provider-documents/newest', headers: withoutJsonBodyHeaders(admin.headers), query: { sportLeagueId: league.sportLeagueId, kind: 'EVENTS' },
      }),
      rowsShown: (response) => {
        expect(response.statusCode).toBe(200);
        const document = ProviderDocumentSchema.parse(response.json());
        return document.kind === ProviderSyncKind.EVENTS ? document.events.length : 0;
      },
    });
  });

  it('show on the league\'s Syncs rows the provider by name, On load as what runs each, Load a document as the one action, and the expected gap of the kind that has one; the provider carries its whole set of gaps', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await documentLeague(admin.headers);
    const league = await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER);
    const expectations = [{ syncKind: 'SCORES', expectedGapMinutes: 15 }, { syncKind: 'ROSTER', expectedGapMinutes: 1440 }];
    const saved = await getApp().inject({
      method: 'PATCH', url: `/api/v1/ingestion/provider-settings/${providerLeague.providerId}/leagues/${providerLeague.id}`, headers: admin.headers, payload: JSON.stringify({ loadExpectations: expectations }),
    });
    expect(saved.statusCode).toBe(200);

    const res = await getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues/${league.sportLeagueId}/syncs`, headers: withoutJsonBodyHeaders(admin.headers) });

    expect(res.statusCode).toBe(200);
    const { provider, syncs } = SportLeagueSyncListResponseSchema.parse(res.json());
    expect(provider).toMatchObject({ providerId: providerLeague.providerId, providerLeagueId: providerLeague.id, offersIdentityMappings: true });
    expect([...(provider?.loadExpectations ?? [])].sort((a, b) => a.syncKind.localeCompare(b.syncKind))).toEqual([...expectations].sort((a, b) => a.syncKind.localeCompare(b.syncKind)));
    expect(syncs.map(({ kind, mode, action, expectedGapMinutes, providerName }) => ({ kind, mode, action, expectedGapMinutes, named: providerName === provider?.name }))).toEqual([
      { kind: 'EVENTS', mode: 'ON_LOAD', action: 'LOAD_DOCUMENT', expectedGapMinutes: null, named: true },
      { kind: 'FIELD', mode: 'ON_LOAD', action: 'LOAD_DOCUMENT', expectedGapMinutes: null, named: true },
      { kind: 'SCORES', mode: 'ON_LOAD', action: 'LOAD_DOCUMENT', expectedGapMinutes: 15, named: true },
    ]);
    // Only a Season kind's document can be fetched from a league's row: an event kind's needs its event. Nothing loaded yet, so a sample.
    expect(syncs.map((sync) => [sync.kind, sync.documentDownloads])).toEqual([['EVENTS', ['SAMPLE']], ['FIELD', []], ['SCORES', []]]);
  });

  it('GET a sample: a fixed number of statements, the example\'s rows being fixed by its schema (#3283)', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await documentLeague(admin.headers);
    const league = await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER);

    await expectFixedQueries({
      route: 'GET /api/v1/ingestion/provider-documents/sample',
      fixedBy: 'the example document of the kind, which the provider document schema holds',
      call: () => getApp().inject({ method: 'GET', url: '/api/v1/ingestion/provider-documents/sample', headers: withoutJsonBodyHeaders(admin.headers), query: { sportLeagueId: league.sportLeagueId, kind: 'ROSTER' } }),
      rowsShown: (response) => {
        const document = ProviderDocumentSchema.parse(response.json());
        return document.kind === ProviderSyncKind.ROSTER ? document.players.length : 0;
      },
      // The league with its sync providers (5), and its Seasons with their provider ids (2).
      statements: 7,
    });
  });

  it('offer the last loaded document on a Syncs row once a document is loaded for its scope, where they offered a sample before (#3283)', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await documentLeague(admin.headers);
    const league = await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER);
    const externalId = `open-${randomUUID().slice(0, 8)}`;
    await syncSlotsFor(getPrisma(), { sportLeagueId: league.sportLeagueId, sportLeagueProviderMappingId: league.sportLeagueProviderMappingId, place: vendor(externalId), seasonIds: [league.sportLeagueSeasonId] });
    const read = (url: string) => getApp().inject({ method: 'GET', url, headers: withoutJsonBodyHeaders(admin.headers) });
    const downloadsOf = (syncs: readonly { kind: string; documentDownloads: readonly string[] }[]) => syncs.map((sync) => [sync.kind, sync.documentDownloads]);

    await load(tournamentDocuments(providerLeague.code, externalId, externalId).events, admin.headers);
    const event = await getPrisma().sportEvent.findFirstOrThrow({ where: { sportLeagueId: league.sportLeagueId }, select: { id: true } });

    const leagueRows = SportLeagueSyncListResponseSchema.parse((await read(`/api/v1/sport-leagues/${league.sportLeagueId}/syncs`)).json()).syncs;
    const eventRows = SportEventOverviewResponseSchema.parse((await read(`/api/v1/events/${event.id}/overview`)).json()).overview.syncs;

    expect(downloadsOf(leagueRows)).toEqual([['EVENTS', ['LAST_LOADED']], ['FIELD', []], ['SCORES', []]]);
    expect(downloadsOf(eventRows)).toEqual([['FIELD', ['SAMPLE']], ['SCORES', ['SAMPLE']]]);
  });

  it('answer a sample of each kind with the scope\'s header, which a load refuses unchanged and takes once edited (#3283)', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await documentLeague(admin.headers);
    const league = await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER);
    const externalId = `open-${randomUUID().slice(0, 8)}`;
    await syncSlotsFor(prisma, { sportLeagueId: league.sportLeagueId, sportLeagueProviderMappingId: league.sportLeagueProviderMappingId, place: vendor(externalId), seasonIds: [league.sportLeagueSeasonId] });
    const sample = async (query: Record<string, string>) => {
      const res = await getApp().inject({ method: 'GET', url: '/api/v1/ingestion/provider-documents/sample', headers: withoutJsonBodyHeaders(admin.headers), query });
      return { status: res.statusCode, body: res.json<unknown>() };
    };

    const events = await sample({ sportLeagueId: league.sportLeagueId, kind: 'EVENTS' });
    expect(events.status).toBe(200);
    expect(ProviderDocumentSchema.parse(events.body)).toMatchObject({ kind: 'EVENTS', providerCode: 'POOLMASTER', providerLeagueCode: providerLeague.code, providerSeasonId: SEASON_ID });
    const refused = await post('/api/v1/ingestion/provider-documents', events.body, admin.headers);
    expect([refused.statusCode, zErrorEnvelope.parse(refused.json()).error.code]).toEqual([422, 'PROVIDER_DOCUMENT_IS_THE_SAMPLE']);
    expect(await prisma.providerDocument.count({ where: { providerLeagueId: providerLeague.id } })).toBe(0);

    const sampled = ProviderDocumentSchema.encode(ProviderDocumentSchema.parse(events.body));
    if (sampled.kind !== 'EVENTS') throw new Error('The EVENTS sample is an EVENTS document');
    await load({ ...sampled, events: tournamentDocuments(providerLeague.code, externalId, externalId).events.events }, admin.headers);

    const event = await prisma.sportEvent.findFirstOrThrow({ where: { sportLeagueId: league.sportLeagueId }, select: { id: true } });
    const field = await sample({ sportLeagueId: league.sportLeagueId, kind: 'FIELD', sportEventId: event.id });
    expect(field.status).toBe(200);
    expect(ProviderDocumentSchema.parse(field.body)).toMatchObject({ kind: 'FIELD', providerLeagueCode: providerLeague.code, eventReadId: externalId });

    const seasonAsked = await sample({ sportLeagueId: league.sportLeagueId, kind: 'EVENTS', sportLeagueSeasonId: league.sportLeagueSeasonId });
    expect(seasonAsked.status).toBe(200);
    await prisma.sportLeagueSeasonProviderMapping.deleteMany({ where: { sportLeagueSeasonId: league.sportLeagueSeasonId } });
    const noId = await sample({ sportLeagueId: league.sportLeagueId, kind: 'EVENTS' });
    expect([noId.status, zErrorEnvelope.parse(noId.body).error.code]).toEqual([409, 'PROVIDER_DOCUMENT_SCOPE_NOT_NAMED']);

    const member = await createTestUser();
    const asMember = await getApp().inject({ method: 'GET', url: '/api/v1/ingestion/provider-documents/sample', headers: withoutJsonBodyHeaders(member.headers), query: { sportLeagueId: league.sportLeagueId, kind: 'EVENTS' } });
    expect(asMember.statusCode).toBe(403);
  });

  it('refuse a document that is not in its kind\'s shape with 400 and where each problem is, as details the load screen lists', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await documentLeague(admin.headers);
    const { events: document } = tournamentDocuments(providerLeague.code, 'open', 'open');

    const res = await post('/api/v1/ingestion/provider-documents', { ...document, events: [{ ...document.events[0], startDate: 'soon' }] }, admin.headers);

    expect(res.statusCode).toBe(400);
    const { error } = zErrorEnvelope.parse(res.json());
    expect(error.code).toBe('FST_ERR_VALIDATION');
    expect(error.details).toEqual(expect.arrayContaining([expect.objectContaining({ path: ['events', 0, 'startDate'] })]));
  });
});

describe('a race whose sessions come from a provider that names our keys (#3290)', () => {
  /** A race league reading `providerLeagueCode` of `providerCode`, its weekend's slot placed by `externalId`. */
  async function raceLeague(providerLeagueCode: string, providerCode: ProviderCode, externalId: string) {
    const league = await syncedLeague(providerLeagueCode, providerCode, Sport.AUTO_RACING);
    await syncSlotsFor(getPrisma(), { sportLeagueId: league.sportLeagueId, sportLeagueProviderMappingId: league.sportLeagueProviderMappingId, place: vendor(externalId), seasonIds: [league.sportLeagueSeasonId] });
    return league;
  }

  /** Loads the weekend's EVENTS and FIELD documents, releases the event as a root admin would, then loads its SCORES. */
  async function loadWeekend(documents: ReturnType<typeof raceDocuments>, sportLeagueId: string, headers: Record<string, string>) {
    await load(documents.events, headers);
    await load(documents.field, headers);
    await getPrisma().sportEvent.updateMany({ where: { sportLeagueId }, data: { status: SportEventStatus.SCHEDULED } });
    await load(documents.scores, headers);
  }

  it('plays its one sent session as the event\'s one Round and writes its places there, with no session type mapping row', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await documentLeague(admin.headers, Sport.AUTO_RACING);
    const externalId = `gp-${randomUUID().slice(0, 8)}`;
    const raceStart = new Date(Date.now() + 11 * DAY);
    const { sportLeagueId, sportLeagueProviderMappingId } = await raceLeague(providerLeague.code, ProviderCode.POOLMASTER, externalId);

    await loadWeekend(raceDocuments(providerLeague.code, externalId, [raceStart]), sportLeagueId, admin.headers);

    expect(await getPrisma().sportLeagueProviderSessionTypeMapping.count({ where: { sportLeagueProviderMappingId } })).toBe(0);
    expect(await raceLeftIn(sportLeagueId)).toEqual({
      rounds: [{ roundNumber: 1, scheduledDate: raceStart }],
      placed: [[1, 1, 'Ana Ruiz'], [1, 2, 'Ben Cole'], [1, 3, 'Cal Moss']],
    });
  });

  it('plays each of two sent sessions as its own Round, numbered in the order they start', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await documentLeague(admin.headers, Sport.AUTO_RACING);
    const externalId = `gp-${randomUUID().slice(0, 8)}`;
    const [sprint, race] = [new Date(Date.now() + 11 * DAY), new Date(Date.now() + 12 * DAY - HOUR)];
    const { sportLeagueId } = await raceLeague(providerLeague.code, ProviderCode.POOLMASTER, externalId);

    await loadWeekend(raceDocuments(providerLeague.code, externalId, [race, sprint]), sportLeagueId, admin.headers);

    const left = await raceLeftIn(sportLeagueId);
    expect(left.rounds).toEqual([{ roundNumber: 1, scheduledDate: sprint }, { roundNumber: 2, scheduledDate: race }]);
    expect(left.placed.map(([roundNumber]) => roundNumber)).toEqual([1, 1, 1, 2, 2, 2]);
  });

  it('tiers and prices a loaded field that states rankings and no odds, as a race feed states it, by its rankings', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await documentLeague(admin.headers, Sport.AUTO_RACING);
    const externalId = `gp-${randomUUID().slice(0, 8)}`;
    const { sportLeagueId } = await raceLeague(providerLeague.code, ProviderCode.POOLMASTER, externalId);
    const documents = raceDocuments(providerLeague.code, externalId, [new Date(Date.now() + 11 * DAY)]);
    await load(documents.events, admin.headers);
    await load(documents.field, admin.headers);
    const slot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEvent: { sportLeagueId } }, select: { id: true, sportEventId: true, sportLeagueSeasonCompetitionSlotId: true } });
    const slotRoute = (path: string) => `/api/v1/events/${slot.sportEventId}/slots/${slot.sportLeagueSeasonCompetitionSlotId}/${path}`;
    const inject = (method: 'PUT' | 'POST', path: string, payload: unknown) => getApp().inject({ method, url: slotRoute(path), headers: admin.headers, payload: JSON.stringify(payload) });

    const tiers = await inject('PUT', 'tiers', { tiers: [{ tierKey: 'A', tierNumber: 1 }, { tierKey: 'B', tierNumber: 2 }] });
    const tiered = await inject('POST', 'tiers/auto-assign', {});
    const priced = await inject('POST', 'prices/auto-assign', {});

    expect([tiers.statusCode, tiered.statusCode, priced.statusCode]).toEqual([200, 200, 200]);
    const valued = await prisma.sportEventSlotParticipantValuation.findMany({
      where: { sportEventSlotId: slot.id },
      select: { tierAssignedSource: true, priceAssignedSource: true, prices: { where: { rosterSize: 3 }, select: { price: true } }, tier: { select: { tierKey: true } }, sportEventParticipant: { select: { participant: { select: { name: true } } } } },
    });
    const byName = valued.map((row) => [row.sportEventParticipant.participant.name, row.tier?.tierKey ?? null, row.tierAssignedSource, row.priceAssignedSource, row.prices[0]?.price ?? null] as const)
      .sort((left, right) => left[0].localeCompare(right[0]));
    expect(byName.map(([name, tierKey, tierSource, priceSource]) => [name, tierKey, tierSource, priceSource])).toEqual([
      ['Ana Ruiz', 'A', ValuationSource.AUTO_RANKING, ValuationSource.AUTO_RANKING],
      ['Ben Cole', 'A', ValuationSource.AUTO_RANKING, ValuationSource.AUTO_RANKING],
      ['Cal Moss', 'B', ValuationSource.AUTO_RANKING, ValuationSource.AUTO_RANKING],
    ]);
    const [ana, ben, cal] = byName.map((row) => row[4]);
    expect(ana >= ben && ben >= cal && ana > cal).toBe(true);
  });

  it('still skips with NO_PLAYED_SESSION a weekend from a vendor whose mapping names no session type, making no event', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const externalId = `gp-${randomUUID().slice(0, 8)}`;
    const documents = raceDocuments('f1', externalId, [new Date(Date.now() + 11 * DAY)]);
    const stamp = { providerCode: ProviderCode.BALLDONTLIE, sport: Sport.AUTO_RACING, providerLeagueCode: 'f1' };
    const parsed = ProviderDocumentSchema.parse(documents.events);
    if (parsed.kind !== 'EVENTS') throw new Error(`Read a ${parsed.kind} document for an EVENTS one.`);
    getProviderRegistry().register(fakeSportDataProvider({ providerCode: ProviderCode.BALLDONTLIE, getUpcomingEvents: () => Promise.resolve(allReadSlate(parsed.events.map((weekend) => ({ ...weekend, ...stamp })))) }));
    const { sportLeagueId, sportLeagueProviderMappingId } = await raceLeague('f1', ProviderCode.BALLDONTLIE, externalId);

    const synced = await runningEveryBackgroundJob(() => post(`/api/v1/ingestion/sport-leagues/${sportLeagueId}/events-sync`, {}, admin.headers));

    expect(synced.statusCode).toBe(202);
    expect(await getPrisma().sportLeagueProviderSessionTypeMapping.count({ where: { sportLeagueProviderMappingId } })).toBe(0);
    expect(await getPrisma().sportEvent.count({ where: { sportLeagueId } })).toBe(0);
    const run = await getPrisma().providerSyncRun.findFirstOrThrow({ where: { sportLeagueId, kind: ProviderSyncKind.EVENTS }, select: { status: true, stats: true } });
    expect(run).toEqual({ status: 'COMPLETED', stats: expect.objectContaining({ skipped: 1 }) });
  });
});

describe('an event whose one Season slot plays two of its rounds, loaded as documents (#3653)', () => {
  // A made-up league whose one slot plays a draw's two rounds; the rule is the same for every league.
  const PLAYERS = ['Ida Moss', 'Jo Vale', 'Kit Rowe', 'Lu Park'] as const;

  /** The draw's EVENTS and FIELD documents: two first-round matches and a final, each stating its round within the slot as `roundOf` gives it. */
  function drawDocuments(providerLeagueCode: string, externalId: string, roundOf: (roundNumber: number, matchNumber: number) => number | undefined) {
    const startDate = new Date(Date.now() + 10 * DAY).toISOString();
    const endDate = new Date(Date.now() + 12 * DAY).toISOString();
    const source = { providerCode: 'POOLMASTER', providerLeagueCode } as const;
    const draw = {
      idKind: 'EVENT' as const, externalId, name: 'Harbour Open', startDate, end: { at: endDate, precision: StartPrecision.DATE_TIME }, rounds: 2,
      providerSlots: [{ place: vendor(externalId), startsAt: startDate, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: endDate, endsAtPrecision: StartPrecision.DATE_TIME }],
      teams: PLAYERS.map((_name, index) => `p-${String(index + 1)}`),
    };
    const match = (roundNumber: number, matchNumber: number, home: number, away: number, hoursIn: number) => {
      const roundInPlace = roundOf(roundNumber, matchNumber);
      return {
        games: [{ providerGameId: `${externalId}-r${String(roundNumber)}-m${String(matchNumber)}`, gameNumber: 1 }],
        slotPlace: vendor(externalId),
        ...(roundInPlace !== undefined && { roundInPlace }),
        teams: { homeExternalId: `p-${String(home)}`, awayExternalId: `p-${String(away)}` },
        scheduledAt: { at: new Date(Date.parse(startDate) + hoursIn * HOUR).toISOString(), precision: StartPrecision.DATE_TIME },
      };
    };
    return {
      events: { ...source, shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.EVENTS, kind: 'EVENTS', providerSeasonId: SEASON_ID, events: [draw] },
      field: {
        ...source, shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.FIELD, kind: 'FIELD', eventReadId: externalId,
        event: { ...draw, participants: PLAYERS.map((name, index) => ({ externalId: `p-${String(index + 1)}`, name, ranking: index + 1 })), games: [match(1, 1, 1, 4, 1), match(1, 2, 2, 3, 2), match(2, 1, 1, 2, 30)] },
      },
    } satisfies Record<string, ProviderDocumentWire>;
  }

  async function drawLeague(headers: Record<string, string>, externalId: string) {
    const providerLeague = await documentLeague(headers, Sport.TENNIS);
    const league = await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER, Sport.TENNIS);
    await syncSlotsFor(getPrisma(), { sportLeagueId: league.sportLeagueId, sportLeagueProviderMappingId: league.sportLeagueProviderMappingId, place: vendor(externalId), seasonIds: [league.sportLeagueSeasonId] });
    return { ...league, providerLeagueCode: providerLeague.code };
  }

  /** The draw's matches, each as its round, its match number and its home player. */
  async function matchesLeftIn(sportLeagueId: string) {
    const matches = await getPrisma().sportEventRoundMatch.findMany({
      where: { sportEvent: { sportLeagueId } },
      select: { matchNumber: true, sportEventRound: { select: { roundNumber: true } }, sides: { select: { sideNumber: true, sportEventParticipant: { select: { participant: { select: { name: true } } } } }, orderBy: { sideNumber: 'asc' } } },
    });
    return matches.map((match) => [match.sportEventRound.roundNumber, match.matchNumber, match.sides.map((side) => side.sportEventParticipant?.participant.name ?? null)] as const)
      .sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  }

  const gamesFindings = async (sportLeagueId: string) => Object.fromEntries(Object.entries(await findingsOf(sportLeagueId)).filter(([key]) => key.startsWith('GAMES_')));

  it('loads the committed US Open draw with its seven rounds in one slot, every match in the round it states and no games finding open', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const set = readDocumentSet(join(__dirname, '../../../packages/test-data-documents/sets/tennis-2026-us-open/atp'));
    const providerLeague = await documentLeague(admin.headers, Sport.TENNIS);
    const league = await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER, Sport.TENNIS);
    await syncSlotsFor(getPrisma(), { sportLeagueId: league.sportLeagueId, sportLeagueProviderMappingId: league.sportLeagueProviderMappingId, place: vendor('US_OPEN'), seasonIds: [league.sportLeagueSeasonId] });
    // Moved by whole weeks to start within the test Season, as the sender moves a set, and sent as this league's provider.
    const events = expectDefined(set.documents.find(({ document }) => document.kind === 'EVENTS'), 'the EVENTS document').document;
    const offset = weeksFrom(new Date(events.kind === 'EVENTS' ? expectDefined(events.events.at(0), 'the draw').startDate : ''), new Date(Date.now() + 2 * DAY));
    const sent = (document: TestDataDocument) => ({ ...shiftedDocument(document, offset), providerCode: ProviderCode.POOLMASTER, providerLeagueCode: providerLeague.code }) as ProviderDocumentWire;

    for (const { document } of set.documents.filter((each) => each.document.kind === 'EVENTS' || each.document.kind === 'FIELD')) await load(sent(document), admin.headers);

    const perRound = new Map<number, number>();
    for (const [roundNumber] of await matchesLeftIn(league.sportLeagueId)) perRound.set(roundNumber, (perRound.get(roundNumber) ?? 0) + 1);
    expect([...perRound]).toEqual([[1, 64], [2, 32], [3, 16], [4, 8], [5, 4], [6, 2], [7, 1]]);
    expect(await getPrisma().sportEventRound.count({ where: { sportEvent: { sportLeagueId: league.sportLeagueId } } })).toBe(7);
    expect(await gamesFindings(league.sportLeagueId)).toEqual({});
  });

  it('places each loaded game in the round it states within the slot', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const externalId = `draw-${randomUUID().slice(0, 8)}`;
    const league = await drawLeague(admin.headers, externalId);
    const documents = drawDocuments(league.providerLeagueCode, externalId, (roundNumber) => roundNumber);

    await load(documents.events, admin.headers);
    await load(documents.field, admin.headers);

    expect((await matchesLeftIn(league.sportLeagueId)).map(([roundNumber, matchNumber]) => [roundNumber, matchNumber])).toEqual([[1, 1], [1, 2], [2, 1]]);
    expect(await gamesFindings(league.sportLeagueId)).toEqual({});
  });

  it('leaves out a game that states no round while the rest load, raising GAMES_UNPLACED, which a later load stating the round resolves', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const externalId = `draw-${randomUUID().slice(0, 8)}`;
    const league = await drawLeague(admin.headers, externalId);
    const noFinalRound = drawDocuments(league.providerLeagueCode, externalId, (roundNumber) => (roundNumber === 2 ? undefined : roundNumber));

    await load(noFinalRound.events, admin.headers);
    await load(noFinalRound.field, admin.headers);
    expect((await matchesLeftIn(league.sportLeagueId)).map(([roundNumber]) => roundNumber)).toEqual([1, 1]);
    expect(await gamesFindings(league.sportLeagueId)).toEqual({ GAMES_UNPLACED: ProviderSyncFindingStatus.OPEN });

    await load(drawDocuments(league.providerLeagueCode, externalId, (roundNumber) => roundNumber).field, admin.headers);
    expect((await matchesLeftIn(league.sportLeagueId)).map(([roundNumber]) => roundNumber)).toEqual([1, 1, 2]);
    expect(await gamesFindings(league.sportLeagueId)).toEqual({ GAMES_UNPLACED: ProviderSyncFindingStatus.RESOLVED });
  });

  /** The draw synced from a vendor whose games read, and do not, as `answer` says, its event released, with a root admin's Sync now of its field or its scores. */
  async function vendorDraw() {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const externalId = `draw-${randomUUID().slice(0, 8)}`;
    const documents = drawDocuments(VENDOR_LEAGUE_CODE, externalId, (roundNumber) => roundNumber);
    const stamp = { providerCode: ProviderCode.BALLDONTLIE, sport: Sport.TENNIS, providerLeagueCode: VENDOR_LEAGUE_CODE };
    const events = ProviderDocumentSchema.parse(documents.events);
    const field = ProviderDocumentSchema.parse(documents.field);
    if (events.kind !== 'EVENTS' || field.kind !== 'FIELD') throw new Error('Expected the draw\'s EVENTS and FIELD documents.');
    const listed = field.event.games ?? [];
    const answer: { games: typeof listed; unreadGames: UnreadGame[] } = { games: listed, unreadGames: [] };
    getProviderRegistry().register(fakeSportDataProvider({
      providerCode: ProviderCode.BALLDONTLIE,
      getUpcomingEvents: () => Promise.resolve(allReadSlate(events.events.map((event) => ({ ...event, ...stamp })))),
      getEventDetails: () => Promise.resolve({ ...field.event, ...stamp, failedRows: [], ...answer, participants: field.event.participants.map((participant) => ({ ...participant, ...stamp })) }),
      getLiveScores: () => Promise.resolve({
        category: 'GAME', unreadGames: answer.unreadGames,
        games: answer.games.map(({ games: [{ providerGameId }], teams }) => ({ providerGameId, homeTeamExternalId: expectDefined(teams ?? undefined).homeExternalId, awayTeamExternalId: expectDefined(teams ?? undefined).awayExternalId, state: ProviderGameState.IN_PROGRESS, homeScore: 1, awayScore: 0 })),
      }),
    }));
    const league = await syncedLeague(VENDOR_LEAGUE_CODE, ProviderCode.BALLDONTLIE, Sport.TENNIS);
    await syncSlotsFor(prisma, { sportLeagueId: league.sportLeagueId, sportLeagueProviderMappingId: league.sportLeagueProviderMappingId, place: vendor(externalId), seasonIds: [league.sportLeagueSeasonId] });
    const syncNow = async (path: string, payload: Record<string, unknown>) => expect((await runningEveryBackgroundJob(() => post(path, payload, admin.headers))).statusCode).toBe(202);
    await syncNow(`/api/v1/ingestion/sport-leagues/${league.sportLeagueId}/events-sync`, {});
    const event = await prisma.sportEvent.findFirstOrThrow({ where: { sportLeagueId: league.sportLeagueId }, select: { id: true } });
    const sync = async (kind: 'FIELD' | 'SCORES') => {
      await syncNow(`/api/v1/ingestion/events/${event.id}/sync`, { kinds: [kind] });
      const run = await prisma.providerSyncRun.findFirstOrThrow({ where: { sportEventId: event.id, kind }, orderBy: { createdAt: 'desc' }, select: { status: true, errorCount: true } });
      return [run.status, run.errorCount];
    };
    await sync('FIELD');
    await prisma.sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
    /** Each stored Game: its match's round and number, its feed ids, its match's kickoff and its status. */
    const games = async () => (await prisma.sportEventRoundMatchGame.findMany({
      where: { sportEventId: event.id },
      orderBy: [{ match: { sportEventRound: { roundNumber: 'asc' } } }, { match: { matchNumber: 'asc' } }],
      select: { providerMappings: { select: { externalId: true } }, match: { select: { scheduledDate: true } }, status: true },
    })).map((game) => ({ ids: game.providerMappings.map((mapping) => mapping.externalId), startsAt: game.match.scheduledDate, status: game.status }));
    const rowsFailed = async (syncKind: ProviderSyncKind) => (await prisma.providerSyncFinding.findMany({ where: { sportEventId: event.id, syncKind, kind: ProviderSyncFindingKind.SYNC_ROWS_FAILED }, select: { status: true, reasonCount: true } })).map((finding) => [finding.status, finding.reasonCount]);
    return { answer, listed, sync, games, rowsFailed };
  }

  it('syncs a vendor\'s games beside one that could not be read: the others take their new kickoffs, the unread one\'s stored Game keeps its id and kickoff, and the run\'s SYNC_ROWS_FAILED is resolved by the next clean sync (#4602)', async () => {
    const { answer, listed, sync, games, rowsFailed } = await vendorDraw();
    const before = await games();
    const [first, second, final] = listed;
    const moved = new Date(Date.now() + 11 * DAY);
    answer.games = [{ ...second, scheduledAt: { at: moved, precision: StartPrecision.DATE_TIME } }, final];
    answer.unreadGames = [unreadGameOf(first.games[0].providerGameId)];

    await expect(sync('FIELD')).resolves.toEqual([ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS, 1]);

    expect(before.map((game) => game.ids)).toEqual(listed.map((game) => [game.games[0].providerGameId]));
    expect(await games()).toEqual([before[0], { ...before[1], startsAt: moved }, before[2]]);
    expect(await rowsFailed(ProviderSyncKind.FIELD)).toEqual([[ProviderSyncFindingStatus.OPEN, 1]]);

    answer.games = [first, ...answer.games];
    answer.unreadGames = [];
    await expect(sync('FIELD')).resolves.toEqual([ProviderSyncRunStatus.COMPLETED, 0]);
    expect(await rowsFailed(ProviderSyncKind.FIELD)).toEqual([[ProviderSyncFindingStatus.RESOLVED, 1]]);
  });

  it('scores a vendor\'s games beside one that could not be read, leaving that one\'s Game as it was, and ends the run Failed with nothing written when no game read (#4602)', async () => {
    const { answer, listed, sync, games, rowsFailed } = await vendorDraw();
    const before = await games();
    const unread = listed.map((game) => unreadGameOf(game.games[0].providerGameId));
    answer.games = [];
    answer.unreadGames = unread;

    await expect(sync('SCORES')).resolves.toEqual([ProviderSyncRunStatus.FAILED, expect.any(Number)]);
    expect(await games()).toEqual(before);

    answer.games = [listed[1]];
    answer.unreadGames = [unread[0]];
    await expect(sync('SCORES')).resolves.toEqual([ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS, 1]);

    expect(before.map((game) => game.status)).toEqual(before.map(() => MatchStatus.SCHEDULED));
    expect((await games()).map((game) => game.status)).toEqual([MatchStatus.SCHEDULED, MatchStatus.IN_PROGRESS, MatchStatus.SCHEDULED]);
    expect(await rowsFailed(ProviderSyncKind.SCORES)).toEqual([[ProviderSyncFindingStatus.OPEN, 1]]);
  });

  it('adds the rounds a later EVENTS document states before the draw starts, and raises EVENT_ROUNDS_MISMATCH for one stating fewer, keeping every round, until a document agrees again', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const externalId = `draw-${randomUUID().slice(0, 8)}`;
    const league = await drawLeague(admin.headers, externalId);
    const documents = drawDocuments(league.providerLeagueCode, externalId, (roundNumber) => roundNumber);
    const withRounds = (rounds: number) => ({ ...documents.events, events: documents.events.events.map((event) => ({ ...event, rounds })) });
    const roundsHeld = async () => getPrisma().sportEventRound.count({ where: { sportEvent: { sportLeagueId: league.sportLeagueId } } });
    const mismatch = async () => (await getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId: league.sportLeagueId, kind: ProviderSyncFindingKind.EVENT_ROUNDS_MISMATCH }, select: { status: true, reasonCount: true, providerValue: true, sportEventId: true } }));

    await load(documents.events, admin.headers);
    expect(await roundsHeld()).toBe(2);

    await load(withRounds(3), admin.headers);
    expect(await roundsHeld()).toBe(3);
    expect(await mismatch()).toEqual([]);

    await load(withRounds(2), admin.headers);
    expect(await roundsHeld()).toBe(3);
    const event = await getPrisma().sportEvent.findFirstOrThrow({ where: { sportLeagueId: league.sportLeagueId }, select: { id: true } });
    expect(await mismatch()).toEqual([{ status: ProviderSyncFindingStatus.OPEN, reasonCount: 2, providerValue: externalId, sportEventId: event.id }]);

    await load(withRounds(3), admin.headers);
    expect(await mismatch()).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.RESOLVED })]);
  });

  it('resolves EVENT_ROUNDS_MISMATCH on the next EVENTS document once a root admin calls off the last round of a released draw the feed states one round fewer of (#3700)', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const externalId = `draw-${randomUUID().slice(0, 8)}`;
    const league = await drawLeague(admin.headers, externalId);
    const documents = drawDocuments(league.providerLeagueCode, externalId, (roundNumber) => roundNumber);
    const withRounds = (rounds: number) => ({ ...documents.events, events: documents.events.events.map((event) => ({ ...event, rounds })) });
    const mismatch = async () => (await prisma.providerSyncFinding.findMany({ where: { sportLeagueId: league.sportLeagueId, kind: ProviderSyncFindingKind.EVENT_ROUNDS_MISMATCH }, select: { status: true } })).map(({ status }) => status);
    await load(documents.events, admin.headers);
    await load(documents.field, admin.headers);
    // Scores are taken for a released event.
    await prisma.sportEvent.updateMany({ where: { sportLeagueId: league.sportLeagueId }, data: { status: SportEventStatus.SCHEDULED } });
    const event = await prisma.sportEvent.findFirstOrThrow({ where: { sportLeagueId: league.sportLeagueId }, select: { id: true } });
    await load(withRounds(1), admin.headers);
    const opened = await mismatch();

    const called = await runningEveryBackgroundJob(() => getApp().inject({ method: 'POST', url: `/api/v1/events/${event.id}/rounds/2/call-off`, headers: admin.headers, payload: { note: 'The final was not played.' } }));
    await load(withRounds(1), admin.headers);

    expect(opened).toEqual([ProviderSyncFindingStatus.OPEN]);
    expect(called.statusCode).toBe(200);
    const final = await prisma.sportEventRoundMatch.findFirstOrThrow({ where: { sportEventId: event.id, sportEventRound: { roundNumber: 2 } }, select: { status: true } });
    expect(final.status).toBe(MatchStatus.CANCELLED);
    expect(await mismatch()).toEqual([ProviderSyncFindingStatus.RESOLVED]);
  });

  it('takes a game\'s spread on a loaded event as a plain entry through its own route: answered 200, stored on the game, its results version moved, and no override written', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const externalId = `draw-${randomUUID().slice(0, 8)}`;
    const league = await drawLeague(admin.headers, externalId);
    const documents = drawDocuments(league.providerLeagueCode, externalId, (roundNumber) => roundNumber);
    await load(documents.events, admin.headers);
    await load(documents.field, admin.headers);
    const event = await getPrisma().sportEvent.findFirstOrThrow({ where: { sportLeagueId: league.sportLeagueId }, select: { id: true, resultsVersion: true } });
    const overridesBefore = await getPrisma().adminOverride.count();

    const set = await getApp().inject({ method: 'PUT', url: `/api/v1/events/${event.id}/bracket/rounds/1/matches/1/spread`, headers: admin.headers, payload: { spread: -2.5 } });

    expect([set.statusCode, set.body]).toEqual([200, expect.any(String)]);
    const sides = await getPrisma().sportEventRoundMatchSide.findMany({ where: { match: { sportEventId: event.id, matchNumber: 1, sportEventRound: { roundNumber: 1 } } }, select: { sideNumber: true, spread: true }, orderBy: { sideNumber: 'asc' } });
    expect(sides.map(({ sideNumber, spread }) => [sideNumber, spread?.toNumber() ?? null])).toEqual([[1, -2.5], [2, null]]);
    const after = await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { resultsVersion: true } });
    expect(after.resultsVersion).toBe(event.resultsVersion + 1);
    // The run is in band: any override written in this test is this route's.
    expect(await getPrisma().adminOverride.count()).toBe(overridesBefore);
  });

  it('sets aside each game naming a round the slot does not have and loads the others with the field, its run and its job completed with item errors and one SYNC_ROWS_FAILED finding (#4494)', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const externalId = `draw-${randomUUID().slice(0, 8)}`;
    const league = await drawLeague(admin.headers, externalId);
    const thirdRound = drawDocuments(league.providerLeagueCode, externalId, (roundNumber) => (roundNumber === 2 ? 3 : roundNumber));
    const whole = drawDocuments(league.providerLeagueCode, externalId, (roundNumber) => roundNumber);
    const rowFindings = async () => Object.fromEntries((await getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId: league.sportLeagueId }, select: { kind: true, status: true, reasonCount: true } })).map(({ kind, status, reasonCount }) => [kind, [status, reasonCount]]));

    await load(thirdRound.events, admin.headers);
    await load(thirdRound.field, admin.headers);

    expect((await matchesLeftIn(league.sportLeagueId)).map(([roundNumber]) => roundNumber)).toEqual([1, 1]);
    expect(await getPrisma().sportEventParticipant.count({ where: { sportEvent: { sportLeagueId: league.sportLeagueId } } })).toBe(PLAYERS.length);
    const run = await getPrisma().providerSyncRun.findFirstOrThrow({ where: { sportLeagueId: league.sportLeagueId, kind: ProviderSyncKind.FIELD }, orderBy: { createdAt: 'desc' }, select: { id: true, status: true, errorCount: true, backgroundJobId: true } });
    expect(run).toMatchObject({ status: ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS, errorCount: 1 });
    await expect(getPrisma().backgroundJob.findUniqueOrThrow({ where: { id: expectDefined(run.backgroundJobId) }, select: { status: true, itemErrorCount: true } })).resolves.toEqual({ status: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, itemErrorCount: 0 });
    const read = await getApp().inject({ method: 'GET', url: `/api/v1/ingestion/sync-runs/${run.id}`, headers: admin.headers });
    expect(read.statusCode).toBe(200);
    const rows = ProviderSyncRunDetailDtoSchema.parse(read.json()).details?.writeDiagnostics?.rows ?? [];
    expect(rows.filter((row) => row.disposition === SyncWriteDisposition.FAILED)).toEqual([expect.objectContaining({ failureReason: SyncRowFailureReason.ROUND_NOT_IN_SLOT, error: expect.stringContaining('round 3') })]);
    expect(await rowFindings()).toEqual({ SYNC_ROWS_FAILED: [ProviderSyncFindingStatus.OPEN, 1] });

    // The next clean sync writes the game and closes the finding.
    await load(whole.field, admin.headers);

    expect((await matchesLeftIn(league.sportLeagueId)).map(([roundNumber]) => roundNumber)).toEqual([1, 1, 2]);
    expect(await rowFindings()).toEqual({ SYNC_ROWS_FAILED: [ProviderSyncFindingStatus.RESOLVED, 1] });
  });
});

describe('what a root admin\'s entry may do on a tournament loaded as documents, read before any value (#3894)', () => {
  it('offers its fed field row\'s unstated odds and refuses its fed ranking with the code the save answers, and offers its event\'s name, venue and location as corrections with a note and no clear, as its edit answers', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await documentLeague(admin.headers);
    const league = await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER);
    const externalId = `open-${randomUUID().slice(0, 8)}`;
    await syncSlotsFor(prisma, { sportLeagueId: league.sportLeagueId, sportLeagueProviderMappingId: league.sportLeagueProviderMappingId, place: vendor(externalId), seasonIds: [league.sportLeagueSeasonId] });
    const documents = tournamentDocuments(providerLeague.code, externalId, externalId);
    await load(documents.events, admin.headers);
    await load(documents.field, admin.headers);
    const { id: eventId } = await prisma.sportEvent.findFirstOrThrow({ where: { sportLeagueId: league.sportLeagueId }, select: { id: true } });
    const { id: rowId } = await prisma.sportEventParticipant.findFirstOrThrow({ where: { sportEventId: eventId }, select: { id: true }, orderBy: { ranking: 'asc' } });
    const codeOf = (response: { statusCode: number; json: () => unknown }) => (response.statusCode === 200 ? null : zErrorEnvelope.parse(response.json()).error.code);
    const saveRow = (note: string | null, values: object) => getApp().inject({ method: 'PATCH', url: `/api/v1/events/${eventId}/participants`, headers: admin.headers, payload: { note, participants: [{ sportEventParticipantId: rowId, ...values }] } });
    const editEvent = (payload: object) => getApp().inject({ method: 'PATCH', url: `/api/v1/events/${eventId}`, headers: admin.headers, payload });

    const actions = (await getApp().inject({ method: 'GET', url: `/api/v1/events/${eventId}/participants/${rowId}/admin-actions`, headers: admin.headers })).json<FieldRowAdminActionsResponse>();
    const { factEntries } = zSportEventResponse.parse((await getApp().inject({ method: 'GET', url: `/api/v1/events/${eventId}`, headers: admin.headers })).json()).event;
    const ranking = await saveRow('The tour ranks him tenth.', { ranking: 10 });
    const noNote = await saveRow(null, { oddsToWin: 25 });
    const odds = await saveRow('The tour published his odds.', { oddsToWin: 25 });
    const venueNoNote = await editEvent({ venue: 'The Old Course' });
    const locationCleared = await editEvent({ location: null, note: 'Not known yet.' });
    const venue = await editEvent({ venue: 'The Old Course', note: 'The tour names the course.' });

    expect([actions.noteRequired, actions.entries]).toEqual([true, { ranking: { refusal: 'FIELD_ROW_VALUE_FROM_FEED', clearable: false }, seedNumber: { refusal: null, clearable: false }, oddsToWin: { refusal: null, clearable: false } }]);
    expect([codeOf(ranking), codeOf(noNote), codeOf(odds)]).toEqual([actions.entries.ranking.refusal, 'ADMIN_OVERRIDE_NOTE_REQUIRED', actions.entries.oddsToWin.refusal]);
    expect(factEntries).toEqual({
      name: { refusal: null, noteRequired: true, clearable: false },
      venue: { refusal: null, noteRequired: true, clearable: false },
      location: { refusal: null, noteRequired: true, clearable: false },
    });
    expect([codeOf(venueNoNote), codeOf(locationCleared), codeOf(venue)]).toEqual(['ADMIN_OVERRIDE_NOTE_REQUIRED', 'ADMIN_OVERRIDE_REMOVE_TO_CLEAR', factEntries?.venue.refusal]);
  });
});

describe('a shortened event, its round count set against the rounds not called off (#3679)', () => {
  it('raises EVENT_ROUNDS_MISMATCH for a feed stating three rounds of a four-round tournament, keeping every round, until the feed calls the fourth off and the next EVENTS document resolves it', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await documentLeague(admin.headers);
    const league = await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER);
    const externalId = `open-${randomUUID().slice(0, 8)}`;
    await syncSlotsFor(prisma, { sportLeagueId: league.sportLeagueId, sportLeagueProviderMappingId: league.sportLeagueProviderMappingId, place: vendor(externalId), seasonIds: [league.sportLeagueSeasonId] });
    const documents = tournamentDocuments(providerLeague.code, externalId, externalId);
    const withRounds = (rounds: number) => ({ ...documents.events, events: documents.events.events.map((event) => ({ ...event, rounds })) });
    const roundsHeld = () => prisma.sportEventRound.count({ where: { sportEvent: { sportLeagueId: league.sportLeagueId } } });
    const mismatch = async () => prisma.providerSyncFinding.findMany({ where: { sportLeagueId: league.sportLeagueId, kind: ProviderSyncFindingKind.EVENT_ROUNDS_MISMATCH }, select: { status: true, reasonCount: true } });
    // Three rounds played by each golfer, and the feed calling the tournament off before the fourth.
    const threeRoundsThenCalledOff = {
      ...documents.scores,
      scores: {
        ...documents.scores.scores,
        rounds: [1, 2, 3].flatMap((round) => ['g-1', 'g-2'].map((participantExternalId, index) => ({ participantExternalId, round, strokes: 70 + index, scoreToPar: index - 2, thru: 18, status: 'FINISHED' as const }))),
        cancelled: true,
      },
    } satisfies ProviderDocumentWire;
    await load(documents.events, admin.headers);
    await load(documents.field, admin.headers);
    // Scores are taken for a released event.
    await prisma.sportEvent.updateMany({ where: { sportLeagueId: league.sportLeagueId }, data: { status: SportEventStatus.SCHEDULED } });

    await load(withRounds(3), admin.headers);
    expect(await roundsHeld()).toBe(4);
    expect(await mismatch()).toEqual([{ status: ProviderSyncFindingStatus.OPEN, reasonCount: 3 }]);

    await load(threeRoundsThenCalledOff, admin.headers);
    await load(withRounds(3), admin.headers);

    expect(await roundsHeld()).toBe(4);
    const fourth = await prisma.sportEventRoundMatch.findFirstOrThrow({ where: { sportEvent: { sportLeagueId: league.sportLeagueId }, sportEventRound: { roundNumber: 4 } }, select: { status: true } });
    expect(fourth.status).toBe(MatchStatus.CANCELLED);
    expect(await mismatch()).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.RESOLVED })]);
  });
});

describe('a root admin calls off a loaded tournament\'s round (#3700)', () => {
  /** A four-round tournament loaded as documents, released, three rounds played; and what a test reads of its fourth round. */
  async function shortenedTournament() {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await documentLeague(admin.headers);
    const league = await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER);
    const externalId = `open-${randomUUID().slice(0, 8)}`;
    await syncSlotsFor(prisma, { sportLeagueId: league.sportLeagueId, sportLeagueProviderMappingId: league.sportLeagueProviderMappingId, place: vendor(externalId), seasonIds: [league.sportLeagueSeasonId] });
    const documents = tournamentDocuments(providerLeague.code, externalId, externalId);
    const withRounds = (rounds: number) => ({ ...documents.events, events: documents.events.events.map((event) => ({ ...event, rounds })) });
    const scoresOf = (rounds: readonly number[]) => ({
      ...documents.scores,
      scores: { ...documents.scores.scores, rounds: rounds.flatMap((round) => ['g-1', 'g-2'].map((participantExternalId, index) => ({ participantExternalId, round, strokes: 70 + index, scoreToPar: index - 2, thru: 18, status: 'FINISHED' as const }))) },
    } satisfies ProviderDocumentWire);
    await load(documents.events, admin.headers);
    await load(documents.field, admin.headers);
    // Scores are taken for a released event.
    await prisma.sportEvent.updateMany({ where: { sportLeagueId: league.sportLeagueId }, data: { status: SportEventStatus.SCHEDULED } });
    await load(scoresOf([1, 2, 3]), admin.headers);
    const { id: sportEventId } = await prisma.sportEvent.findFirstOrThrow({ where: { sportLeagueId: league.sportLeagueId }, select: { id: true } });
    const url = `/api/v1/events/${sportEventId}/rounds/4/call-off`;
    // The call-off runs with every job it queues, so none is left running when a later load's own jobs are drained.
    const callOff = (note: string | null) => runningEveryBackgroundJob(() => getApp().inject({ method: 'POST', url, headers: admin.headers, payload: { note } }));
    const read = async () => (await getApp().inject({ method: 'GET', url, headers: admin.headers })).json<RoundCallOffResponse>();
    const fourth = async () => (await prisma.sportEventRoundMatch.findFirst({ where: { sportEventId, sportEventRound: { roundNumber: 4 } }, select: { status: true } }))?.status ?? null;
    const overrides = () => prisma.adminOverride.findMany({ where: { game: { sportEventId } }, select: { id: true, fact: true, kind: true, status: true, closeReason: true, note: true } });
    const mismatch = async () => (await prisma.providerSyncFinding.findMany({ where: { sportLeagueId: league.sportLeagueId, kind: ProviderSyncFindingKind.EVENT_ROUNDS_MISMATCH }, select: { status: true } })).map(({ status }) => status);
    const totals = async () => (await prisma.sportEventParticipantStanding.findMany({ where: { sportEventParticipant: { sportEventId } }, select: { total: true }, orderBy: { total: 'asc' } })).map(({ total }) => total);
    /** A live contest, the tournament locked so its picks are shown, on the tournament whose one entry picked both golfers, scored on to par with +8 for a round a golfer did not play: its entry's board total. */
    const contestTotal = async () => {
      await prisma.sportLeagueSeasonCompetitionSlot.updateMany({ where: { eventSlot: { sportEventId } }, data: { locksAt: new Date(Date.now() - 60_000), lockSource: 'START_TIME' } });
      const suffix = randomUUID().slice(0, 8);
      const club = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `RCO${suffix.toUpperCase()}`, name: `Call-off League ${suffix}` } });
      await prisma.leagueMembership.create({ data: { leagueId: club.id, userId: admin.user.id, role: 'COMMISSIONER', status: 'ACTIVE', joinedAt: new Date() } });
      const contest = await prisma.contest.create({ data: { leagueId: club.id, ...(await contestOnEvents(prisma, [sportEventId])), name: `Call-off ${suffix}`, status: 'ACTIVE', contestType: 'TIERED' } });
      await prisma.contestConfiguration.create({
        data: {
          scoringConfigurationId: await newScoringConfigurationId(prisma, { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } }),
          contestId: contest.id,
          templateId: await contestTemplateId(prisma, contest.id),
          rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: 'TIERED', picksPerTier: 1, countedScores: 2 }),
        },
      });
      const squad = await prisma.squad.create({ data: { leagueId: club.id, createdBy: admin.user.id, name: `Call-off Squad ${suffix}` } });
      const entry = await prisma.contestEntry.create({ data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: 'Both golfers', slots: await entrySlotsCreate(prisma, contest.id, { status: 'SUBMITTED', submittedAt: new Date() }) } });
      const rows = await prisma.sportEventParticipant.findMany({ where: { sportEventId }, select: { id: true } });
      await prisma.contestEntryPick.createMany({ data: rows.map(({ id }) => ({ entryId: entry.id, sportEventParticipantId: id, pickedAt: new Date() })) });
      const board = await getApp().inject({ method: 'GET', url: `/api/v1/contests/${contest.id}/leaderboard`, headers: admin.headers });
      expect([board.statusCode, board.statusCode === 200 ? '' : board.body]).toEqual([200, '']);
      return board.json<{ entries: Array<{ totalText: string | null }> }>().entries.map(({ totalText }) => scoreOfText(totalText));
    };
    return { admin, documents, withRounds, scoresOf, sportEventId, callOff, read, fourth, overrides, mismatch, totals, contestTotal };
  }

  it('creates the never-played fourth round\'s Game CANCELLED as one CORRECTION with the note, which the next EVENTS document stating three rounds counts called off, resolving EVENT_ROUNDS_MISMATCH, and a contest on the event scores over the three rounds played', async () => {
    const { admin, withRounds, callOff, read, fourth, overrides, mismatch, contestTotal } = await shortenedTournament();
    await load(withRounds(3), admin.headers);
    expect(await mismatch()).toEqual([ProviderSyncFindingStatus.OPEN]);

    const offered = await read();
    const noNote = await callOff(null);
    const called = await callOff('The tour called the fourth round off for weather.');
    await load(withRounds(3), admin.headers);

    expect([offered.refusal, offered.noteRequired, offered.consequence.gameCount]).toEqual([null, true, 1]);
    expect(noNote.statusCode).toBe(422);
    expect(called.statusCode).toBe(200);
    expect(await fourth()).toBe(MatchStatus.CANCELLED);
    expect((await overrides()).map(({ fact, kind, status, note }) => [fact, kind, status, note])).toEqual([[AdminOverrideFact.GAME_STATUS, AdminOverrideKind.CORRECTION, AdminOverrideStatus.OPEN, 'The tour called the fourth round off for weather.']]);
    expect(await mismatch()).toEqual([ProviderSyncFindingStatus.RESOLVED]);
    expect((await read()).refusal).toBe('ADMIN_OVERRIDE_SAME_AS_FEED');
    // Contest scoring leaves the called-off round out: each golfer's three rounds (-2 and -1 each), no +8 for round 4.
    expect(await contestTotal()).toEqual([-9]);
  });

  it('holds the called-off round against a scores document that plays it, writing no golfer\'s fourth round and leaving the totals over three rounds, then closes the correction as the feed agreeing once the feed calls the tournament off', async () => {
    const { admin, documents, scoresOf, callOff, fourth, overrides, totals } = await shortenedTournament();
    expect((await callOff('Washed out.')).statusCode).toBe(200);
    const threeRounds = await totals();

    await load(scoresOf([1, 2, 3, 4]), admin.headers);
    const held = { round: await fourth(), totals: await totals(), overrides: (await overrides()).map(({ status }) => status) };
    await load({ ...documents.scores, scores: { ...scoresOf([1, 2, 3]).scores, cancelled: true } } satisfies ProviderDocumentWire, admin.headers);

    expect(held).toEqual({ round: MatchStatus.CANCELLED, totals: threeRounds, overrides: [AdminOverrideStatus.OPEN] });
    expect(await fourth()).toBe(MatchStatus.CANCELLED);
    expect((await overrides()).map(({ status, closeReason }) => [status, closeReason])).toEqual([[AdminOverrideStatus.CLOSED, 'FEED_AGREED']]);
  });

  it('puts the round back on the schedule when the root admin removes the correction, through the stroke-play round write', async () => {
    const { admin, callOff, fourth, overrides } = await shortenedTournament();
    expect((await callOff('Washed out.')).statusCode).toBe(200);
    const [override] = await overrides();

    const removed = await getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${override.id}/removal`, headers: { authorization: `Bearer ${admin.accessToken}` } });

    expect(removed.statusCode).toBe(200);
    expect(await fourth()).toBe(MatchStatus.SCHEDULED);
    expect((await overrides()).map(({ status, closeReason }) => [status, closeReason])).toEqual([[AdminOverrideStatus.CLOSED, 'RELEASED_BY_ADMIN']]);
  });

  it('refuses to call off a round under way with 409 MATCH_ALREADY_PLAYED, offering it with that refusal', async () => {
    const { admin, scoresOf, sportEventId } = await shortenedTournament();
    await load(scoresOf([1, 2, 3, 4]), admin.headers);
    const url = `/api/v1/events/${sportEventId}/rounds/3/call-off`;

    const read = (await getApp().inject({ method: 'GET', url, headers: admin.headers })).json<RoundCallOffResponse>();
    const refused = await getApp().inject({ method: 'POST', url, headers: admin.headers, payload: { note: 'No.' } });

    expect(read.refusal).toBe('MATCH_ALREADY_PLAYED');
    expect(refused.statusCode).toBe(409);
  });
});

describe('a provider and a provider league written after the app started (#3383)', () => {
  it('are served at once, with no restart and nothing read again on a timer: the league is offered for sync, sync turns on with it, its loaded document is taken and the job that names the new provider makes the event', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const rows = eachCallAsWriteRoute(integrationOwners().ingestion.providerSettings, ['createIfMissing', 'createLeague']);
    // Written by the repository alone, as another task's save reaches this one: only the database has the rows.
    const provider = await rows.createIfMissing({ code: ProviderCode.TEST_DATA, name: 'Test data', syncStart: ProviderSyncStart.ON_LOAD, namesOurKeys: true, hasPlayerStats: true });
    providerIds.push(provider.id);
    const code = `late-${randomUUID().slice(0, 12)}`;
    const providerLeague = await rows.createLeague(provider.id, { code, name: `Late ${code}`, sportId: await sportIdOf(Sport.GOLF), quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120 });
    if (providerLeague === 'CODE_TAKEN') throw new Error('The test league was not made');
    providerLeagueIds.push(providerLeague.id);
    const league = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Late ${randomUUID()}`, seasonHolds: seasonHolds() });
    sportLeagueIds.push(league.id);

    const offered = await getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues/${league.id}/provider-leagues`, headers: admin.headers });
    const on = await getApp().inject({ method: 'PUT', url: `/api/v1/sport-leagues/${league.id}/sync-providers`, headers: admin.headers, payload: JSON.stringify({ providerLeagueId: providerLeague.id }) });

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

describe('choosing the provider a sport league\'s syncs read (#3288)', () => {
  it('previewSyncProviderChange and selectSyncProviders match their DTOs: turning syncs on answers which read a provider, a switch with no finished re-map previews BLOCKED and is refused with 409 PROVIDER_SWITCH_NOT_READY, a sync not offered is refused with 422 SYNC_KIND_NOT_OFFERED, turning an active league\'s syncs off is refused with 409 SPORT_LEAGUE_NOT_SYNCED and once it is off answers none read one, and another sync with no events provider is refused with 409 SYNC_PROVIDER_EVENTS_REQUIRED', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const [from, to] = [await documentLeague(admin.headers), await documentLeague(admin.headers)];
    const league = await insertTestSportLeague(getPrisma(), { sport: Sport.GOLF, name: `Choose ${randomUUID()}`, seasonHolds: seasonHolds() });
    sportLeagueIds.push(league.id);
    const url = `/api/v1/sport-leagues/${league.id}/sync-providers`;
    const put = (payload: object) => getApp().inject({ method: 'PUT', url, headers: admin.headers, payload: JSON.stringify(payload) });

    const onRes = await put({ providerLeagueId: from.id });
    const previewRes = await getApp().inject({ method: 'GET', url: `${url}/change?providerLeagueId=${to.id}`, headers: admin.headers });
    const refusedRes = await put({ providerLeagueId: to.id });
    const notOfferedRes = await put({ providerLeagueId: from.id, syncKinds: [ProviderSyncKind.ROSTER] });
    const activeOffRes = await put({ providerLeagueId: null });
    const leagueOff = await getApp().inject({ method: 'PATCH', url: `/api/v1/sport-leagues/${league.id}`, headers: admin.headers, payload: JSON.stringify({ isActive: false }) });
    const offRes = await put({ providerLeagueId: null });
    const scoresRes = await put({ providerLeagueId: to.id, syncKinds: [ProviderSyncKind.SCORES] });

    const fedByProvider: ProviderSyncKind[] = [ProviderSyncKind.EVENTS, ProviderSyncKind.FIELD, ProviderSyncKind.SCORES];
    const all = Object.values(ProviderSyncKind);
    expect([onRes.statusCode, SyncProvidersResponseSchema.parse(onRes.json())]).toEqual([200, { covered: fedByProvider, uncovered: all.filter((kind) => !fedByProvider.includes(kind)) }]);
    expect([previewRes.statusCode, zSyncProviderChangeDto.parse(previewRes.json())]).toEqual([200, expect.objectContaining({ state: 'BLOCKED', switching: fedByProvider, blockers: ['REMAP_NOT_FINISHED'] })]);
    expect([refusedRes.statusCode, zErrorEnvelope.parse(refusedRes.json()).error.code]).toEqual([409, 'PROVIDER_SWITCH_NOT_READY']);
    expect([notOfferedRes.statusCode, zErrorEnvelope.parse(notOfferedRes.json()).error.code]).toEqual([422, 'SYNC_KIND_NOT_OFFERED']);
    expect([activeOffRes.statusCode, zErrorEnvelope.parse(activeOffRes.json()).error.code]).toEqual([409, 'SPORT_LEAGUE_NOT_SYNCED']);
    expect(leagueOff.statusCode).toBe(200);
    expect([offRes.statusCode, SyncProvidersResponseSchema.parse(offRes.json())]).toEqual([200, { covered: [], uncovered: all }]);
    expect([scoresRes.statusCode, zErrorEnvelope.parse(scoresRes.json()).error.code]).toEqual([409, 'SYNC_PROVIDER_EVENTS_REQUIRED']);
  });
});

describe('the preview of a provider switch (#3288)', () => {
  it('lists every standing admin override the switching syncs reach in the same statements however many there are', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    await expectConstantQueries({
      route: 'GET /api/v1/sport-leagues/{sportLeagueId}/sync-providers/change',
      seed: async (overrides) => {
        const [from, to] = [await documentLeague(admin.headers), await documentLeague(admin.headers)];
        const { sportLeagueId, sportLeagueSeasonId } = await syncedLeague(from.code, ProviderCode.POOLMASTER);
        const event = await linkedProviderEvent(prisma, { providerCode: ProviderCode.BALLDONTLIE, externalId: `switch-${randomUUID()}`, name: 'Switch Open', startDate: new Date(Date.now() + 10 * DAY), sportLeagueId, sportLeagueSeasonId });
        const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId: event.id, roundNumber: 1 }, select: { id: true } });
        const slot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { id: true } });
        for (let matchNumber = 1; matchNumber <= overrides; matchNumber += 1) {
          const match = await createMatchRow(prisma, { sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId: slot.id, matchNumber, teams: [null, null], isNeutralSite: true });
          const game = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: match.id, gameNumber: 1 }, select: { id: true } });
          await seedUnit(getPrisma(), () => adaptersOver(getPrisma()).adminOverrides.open({ subject: { fact: AdminOverrideFact.GAME_KICKOFF, subjectId: game.id }, kind: AdminOverrideKind.FILL, enteredByUserId: admin.user.id, enteredAt: new Date(), note: 'Kickoff from the league\'s site' }));
        }
        return { sportLeagueId, providerLeagueId: to.id };
      },
      call: ({ sportLeagueId, providerLeagueId }) => getApp().inject({
        method: 'GET', url: `/api/v1/sport-leagues/${sportLeagueId}/sync-providers/change`, headers: withoutJsonBodyHeaders(admin.headers), query: { providerLeagueId },
      }),
      rowsShown: (response) => {
        expect(response.statusCode).toBe(200);
        return zSyncProviderChangeDto.parse(response.json()).overrides.length;
      },
    });
    await prisma.adminOverride.deleteMany({ where: { enteredByUserId: admin.user.id } });
  });
});

describe('a league whose syncs read different providers (#3288)', () => {
  it('refuses a Sync now of event syncs that read different providers with 422 EVENT_SYNC_KINDS_READ_DIFFERENT_PROVIDERS, and a re-map of every sync with 422 PROVIDER_REMAP_KINDS_DIFFER, queuing nothing', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const documents = await documentLeague(admin.headers);
    const { sportLeagueId, sportLeagueSeasonId } = await syncedLeague(VENDOR_LEAGUE_CODE, ProviderCode.BALLDONTLIE);
    // Scores from loaded documents, the rest from the vendor: what a per-sync choice leaves.
    await integrationAdapters(getAppPrisma()).sportLeagues.setSyncProviders(sportLeagueId, { syncKinds: [ProviderSyncKind.SCORES], providerLeagueId: documents.id });
    // Made by the vendor's sync while its scores read documents, the event has its id there already: its own id (#3288 slice c).
    const event = await linkedProviderEvent(prisma, { providerCode: ProviderCode.BALLDONTLIE, externalId: `split-${randomUUID().slice(0, 8)}`, name: 'Split Open', startDate: new Date(Date.now() + 10 * DAY), sportLeagueId, sportLeagueSeasonId, asTheSyncMakesIt: true });

    const syncNow = await post(`/api/v1/ingestion/events/${event.id}/sync`, { kinds: [ProviderSyncKind.FIELD, ProviderSyncKind.SCORES] }, admin.headers);
    const remap = await post(`/api/v1/ingestion/sport-leagues/${sportLeagueId}/provider-remap`, { syncProviderLeagueId: documents.id }, admin.headers);

    expect([syncNow.statusCode, zErrorEnvelope.parse(syncNow.json()).error.code]).toEqual([422, 'EVENT_SYNC_KINDS_READ_DIFFERENT_PROVIDERS']);
    expect([remap.statusCode, zErrorEnvelope.parse(remap.json()).error.code]).toEqual([422, 'PROVIDER_REMAP_KINDS_DIFFER']);
    await expect(prisma.backgroundJob.count({ where: { sportLeagueId } })).resolves.toBe(0);
  });
});

describe('an event of a league one of whose syncs reads a provider naming our keys (#3288 slice c)', () => {
  it('is read there by its own id from the moment it is made: a SCORES document naming it by that id is taken and runs with no mapping written by hand, while an event made before the switch is taken once the identity action maps it', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const documents = await documentLeague(admin.headers);
    const { sportLeagueId, sportLeagueSeasonId } = await syncedLeague(VENDOR_LEAGUE_CODE, ProviderCode.BALLDONTLIE);
    const events = integrationOwners().events.sportEvents;
    const startDate = new Date(Date.now() + 10 * DAY);
    const before = await linkedProviderEvent(prisma, { providerCode: ProviderCode.BALLDONTLIE, externalId: `before-${randomUUID().slice(0, 8)}`, name: 'Spring Open', startDate, sportLeagueId, sportLeagueSeasonId, asTheSyncMakesIt: true });
    // Scores from loaded documents, the rest from the vendor, as the switch writes it once ready.
    await integrationAdapters(getAppPrisma()).sportLeagues.setSyncProviders(sportLeagueId, { syncKinds: [ProviderSyncKind.SCORES], providerLeagueId: documents.id });
    const after = await linkedProviderEvent(prisma, { providerCode: ProviderCode.BALLDONTLIE, externalId: `after-${randomUUID().slice(0, 8)}`, name: 'Summer Open', startDate, sportLeagueId, sportLeagueSeasonId, asTheSyncMakesIt: true });
    for (const event of [before, after]) await moveEventStatus(events, event.id, SportEventStatus.SCHEDULED);
    const scoresOf = (event: { id: string }) => ({ ...tournamentDocuments(documents.code, event.id, event.id).scores, eventReadId: event.id });
    const idsAtDocuments = async (sportEventId: string) => (await prisma.sportEventProviderMapping.findMany({ where: { sportEventId, provider: { code: ProviderCode.POOLMASTER } }, select: { externalId: true } })).map((row) => row.externalId);

    expect(await idsAtDocuments(after.id)).toEqual([after.id]);
    expect(await idsAtDocuments(before.id)).toEqual([]);
    await load(scoresOf(after), admin.headers);
    const refused = await post('/api/v1/ingestion/provider-documents', scoresOf(before), admin.headers);
    expect([refused.statusCode, zErrorEnvelope.parse(refused.json()).error.code]).toEqual([422, 'PROVIDER_DOCUMENT_SCOPE_UNKNOWN']);

    const mapped = await getApp().inject({ method: 'POST', url: `/api/v1/sport-leagues/${sportLeagueId}/provider-identity-mappings`, headers: { authorization: `Bearer ${admin.accessToken}` } });

    expect([mapped.statusCode, mapped.json<ProviderIdentityMappingsResponse>().added.events]).toEqual([200, 1]);
    expect(await idsAtDocuments(before.id)).toEqual([before.id]);
    await load(scoresOf(before), admin.headers);
    const scoreRuns = await prisma.providerSyncRun.findMany({ where: { kind: 'SCORES', sportEventId: { in: [before.id, after.id] } }, select: { sportEventId: true, status: true } });
    expect(new Map(scoreRuns.map((run) => [run.sportEventId, run.status]))).toEqual(new Map([[after.id, 'COMPLETED'], [before.id, 'COMPLETED']]));
  });
});

describe('the two forms of the rule for which syncs write an event (#3290)', () => {
  it('agree for every sync kind: the database form (syncMayWrite) lets each kind write exactly the kinds the read form (syncsTaken) says feed the event, so a test event whose EVENTS read names our keys and whose SCORES read a vendor is written by EVENTS alone once it holds an id there, one made by hand (holding none) by no kind, and a real event of the same league by every kind', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const documents = await documentLeague(admin.headers);
    const { sportLeagueId, sportLeagueSeasonId } = await syncedLeague(VENDOR_LEAGUE_CODE, ProviderCode.BALLDONTLIE);
    await integrationAdapters(getAppPrisma()).sportLeagues.setSyncProviders(sportLeagueId, { syncKinds: [ProviderSyncKind.EVENTS], providerLeagueId: documents.id });
    const events = integrationOwners().events.sportEvents;
    const eventOn = async (isTestData: boolean) => {
      const event = await asWriteRoute(async () => createSportEventRow(events, { sportLeagueId, sportLeagueSeasonId, name: `Agree ${randomUUID().slice(0, 8)}`, startDate: new Date(Date.now() + 10 * DAY), status: 'SCHEDULED', autoLifecycleEnabled: true }));
      await linkTestSlot(prisma, event, isTestData);
      return event;
    };
    const [testEvent, handMade, realEvent] = [await eventOn(true), await eventOn(true), await eventOn(false)];
    // The id its load wrote at the provider naming our keys.
    const at = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId, providerLeagueId: documents.id }, select: { id: true, providerLeague: { select: { providerId: true } } } });
    await prisma.sportEventProviderMapping.create({ data: { sportEventId: testEvent.id, providerId: at.providerLeague.providerId, sportLeagueProviderMappingId: at.id, externalId: testEvent.id } });
    const kinds = Object.values(ProviderSyncKind);
    /** Each kind the database form lets write the event, and each the read form says feeds it, in the order of the kinds. */
    const formsOf = async (sportEventId: string) => {
      const writtenBy: ProviderSyncKind[] = [];
      for (const kind of kinds) if (await prisma.sportEvent.count({ where: { id: sportEventId, ...syncMayWrite(kind) } }) === 1) writtenBy.push(kind);
      const state = expectDefined(await events.findHandEntryState(sportEventId) ?? undefined, 'the event');
      return { testEvent: state.testEvent, writtenBy, fedBy: kinds.filter((kind) => state.fedKinds.includes(kind)) };
    };

    expect(await formsOf(testEvent.id)).toEqual({ testEvent: true, writtenBy: [ProviderSyncKind.EVENTS], fedBy: [ProviderSyncKind.EVENTS] });
    expect(await formsOf(handMade.id)).toEqual({ testEvent: true, writtenBy: [], fedBy: [] });
    expect(await formsOf(realEvent.id)).toEqual({ testEvent: false, writtenBy: kinds, fedBy: kinds });
  });
});

describe('a field league whose scores are loaded as documents while its events and field come from a vendor (#3288 slice c3)', () => {
  it('scores each player from a POOLMASTER document naming them by their own ids: those the vendor fed before the switch once the identity action maps them, and one it feeds after with no action', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const documents = await documentLeague(admin.headers);
    const externalId = `split-${randomUUID().slice(0, 8)}`;
    const tournament = tournamentDocuments(documents.code, externalId, externalId);
    const vendorId = ProviderCode.BALLDONTLIE;
    const stamp = { providerCode: vendorId, sport: Sport.GOLF, providerLeagueCode: VENDOR_LEAGUE_CODE };
    const detail = ProviderDocumentSchema.parse(tournament.field);
    if (detail.kind !== 'FIELD') throw new Error('Read the tournament\'s field');
    const golfers = detail.event.participants.map((participant) => ({ ...participant, providerCode: vendorId, sport: Sport.GOLF }));
    // The vendor's field: the four golfers, and a fifth the vendor adds after the switch.
    let field = golfers.slice(0, 4);
    getProviderRegistry().register(fakeSportDataProvider({
      providerCode: vendorId,
      getUpcomingEvents: () => Promise.resolve(allReadSlate([{ ...detail.event, ...stamp }])),
      getEventDetails: () => Promise.resolve({ ...detail.event, ...stamp, failedRows: [], unreadGames: [], participants: field }),
    }));
    const league = await syncedLeague(VENDOR_LEAGUE_CODE, ProviderCode.BALLDONTLIE);
    await syncSlotsFor(prisma, { sportLeagueId: league.sportLeagueId, sportLeagueProviderMappingId: league.sportLeagueProviderMappingId, place: vendor(externalId), seasonIds: [league.sportLeagueSeasonId] });
    const syncNow = async (url: string, body: unknown) => expect((await runningEveryBackgroundJob(() => post(url, body, admin.headers))).statusCode).toBe(202);
    await syncNow(`/api/v1/ingestion/sport-leagues/${league.sportLeagueId}/events-sync`, {});
    const event = await prisma.sportEvent.findFirstOrThrow({ where: { sportLeagueId: league.sportLeagueId }, select: { id: true } });
    await syncNow(`/api/v1/ingestion/events/${event.id}/sync`, { kinds: ['FIELD'] });
    await prisma.sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
    // Scores from loaded documents, events and field from the vendor, as the switch writes it once ready.
    await integrationAdapters(getAppPrisma()).sportLeagues.setSyncProviders(league.sportLeagueId, { syncKinds: [ProviderSyncKind.SCORES], providerLeagueId: documents.id });
    const idOf = async (name: string) => (await prisma.sportLeagueParticipant.findFirstOrThrow({ where: { sportLeagueId: league.sportLeagueId, name }, select: { id: true } })).id;
    const round = (participantExternalId: string, strokes: number) => ({ participantExternalId, round: 1, strokes, scoreToPar: strokes - 72, thru: 18, status: 'FINISHED' as const });
    const scoresNaming = async (names: readonly string[]): Promise<ProviderDocumentWire> => ({
      ...tournament.scores, eventReadId: event.id,
      scores: { category: 'GOLF', externalEventId: event.id, rounds: await Promise.all(names.map(async (name, index) => round(await idOf(name), 70 + index))) },
    });
    const scored = async () => (await leftIn(league.sportLeagueId)).scores.map((row) => [row.name, row.score]);

    const mapped = await getApp().inject({ method: 'POST', url: `/api/v1/sport-leagues/${league.sportLeagueId}/provider-identity-mappings`, headers: { authorization: `Bearer ${admin.accessToken}` } });
    const added = mapped.json<ProviderIdentityMappingsResponse>().added;
    await load(await scoresNaming(['Ada Stone', 'Bea Lake']), admin.headers);

    // Before #3288 slice c3 the scores skipped every player as UNMAPPED_PARTICIPANT: no player held an id at the documents' provider.
    expect(await findingsOf(league.sportLeagueId)).toEqual({});
    expect(await scored()).toEqual([['Ada Stone', 70], ['Bea Lake', 71]]);
    expect([mapped.statusCode, added.events, added.participants]).toEqual([200, 1, 4]);

    // A golfer the vendor's field adds after the switch is read by their own id at once.
    field = [...golfers.slice(0, 4), { ...golfers[0], externalId: 'g-5', name: 'Eve Brook', ranking: 5 }];
    await syncNow(`/api/v1/ingestion/events/${event.id}/sync`, { kinds: ['FIELD'] });
    await load(await scoresNaming(['Ada Stone', 'Bea Lake', 'Eve Brook']), admin.headers);

    expect(new Set((await scored()).map(([name]) => name))).toEqual(new Set(['Ada Stone', 'Bea Lake', 'Eve Brook']));
    expect(await findingsOf(league.sportLeagueId)).toEqual({});
  });
});

/**
 * A football league whose events, field and Games a vendor fed, as its syncs leave it: its current
 * Season under the vendor's id `2026`, two teams the vendor names, and a Season slate event (read
 * by its Season, no id of its own, #2338) with one Game between them that the vendor names `bdl-1`.
 */
async function vendorSlateLeague() {
  const prisma = getPrisma();
  const { sportLeagueId, sportLeagueSeasonId } = await (async () => {
    const league = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Slate ${randomUUID()}`, seasonHolds: seasonHolds() });
    sportLeagueIds.push(league.id);
    const mappingId = await syncLeagueTo(prisma, league.id, 'nfl', ProviderCode.BALLDONTLIE);
    const { currentSeasonId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: league.id }, select: { currentSeasonId: true } });
    const seasonId = expectDefined(currentSeasonId ?? undefined, 'the league\'s current Season');
    await prisma.sportLeagueSeasonProviderMapping.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId: seasonId, sportLeagueProviderMappingId: mappingId, providerSeasonId: SEASON_ID } });
    return { sportLeagueId: league.id, sportLeagueSeasonId: seasonId };
  })();
  const vendorRow = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true } });
  const team = async (name: string) => {
    const made = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId, name, participantType: 'TEAM' }, select: { id: true } });
    await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId: made.id, sportLeagueId, participantType: 'TEAM', providerId: vendorRow.id, externalId: `bdl-${name}` } });
    return made;
  };
  const [away, home] = [await team('Harbor Gulls'), await team('Ridge Elks')];
  const kickoff = new Date(Date.now() + 2 * DAY);
  const event = await asWriteRoute(async () => createSportEventRow(integrationOwners().events.sportEvents, { sportLeagueId, sportLeagueSeasonId, name: 'Week 1', startDate: kickoff, autoLifecycleEnabled: true }));
  await asWriteRoute(() => createRoundRows(prisma, integrationOwners().events.sportEventRounds, event, [{ roundNumber: 1, scheduledDate: kickoff }]));
  const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId: event.id }, select: { id: true, sportEventSlotId: true } });
  const [awayRow, homeRow] = [await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: away.id } }), await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: home.id } })];
  const match = await createMatchRow(prisma, {
    sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber: 1, teams: [awayRow.id, homeRow.id], isNeutralSite: false,
    providerMapping: { providerCode: ProviderCode.BALLDONTLIE, externalId: 'bdl-1' },
  });
  const game = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: match.id }, select: { id: true } });
  await asWriteRoute(() => moveEventStatus(integrationOwners().events.sportEvents, event.id, SportEventStatus.SCHEDULED));
  return { sportLeagueId, sportLeagueSeasonId, event, game, away, home };
}

describe('a slate league that moves its scores to loaded documents while its events and field stay with a vendor (#3288 slice c3)', () => {
  it('is mapped to a documents provider league by its re-map, which writes our own ids there and raises nothing, switches, and scores its Game from a SCORES document naming our Season, Game and teams, with no FIELD document; a game no Game holds is listed and left out', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const league = await vendorSlateLeague();
    // A documents provider league a root admin adds on the Providers page: nothing maps the league to it yet.
    const documents = await documentLeague(admin.headers, Sport.FOOTBALL);
    const syncProvidersUrl = `/api/v1/sport-leagues/${league.sportLeagueId}/sync-providers`;
    expect(await prisma.sportLeagueProviderMapping.count({ where: { sportLeagueId: league.sportLeagueId, providerLeagueId: documents.id } })).toBe(0);

    const remap = await runningEveryBackgroundJob(() => post(`/api/v1/ingestion/sport-leagues/${league.sportLeagueId}/provider-remap`, { syncProviderLeagueId: documents.id, syncKinds: [ProviderSyncKind.SCORES] }, admin.headers));
    const preview = await getApp().inject({ method: 'GET', url: `${syncProvidersUrl}/change?providerLeagueId=${documents.id}&syncKinds=SCORES`, headers: withoutJsonBodyHeaders(admin.headers) });
    const switched = await getApp().inject({ method: 'PUT', url: syncProvidersUrl, headers: admin.headers, payload: JSON.stringify({ providerLeagueId: documents.id, syncKinds: [ProviderSyncKind.SCORES] }) });

    expect(remap.statusCode).toBe(202);
    const job = await prisma.backgroundJob.findFirstOrThrow({ where: { sportLeagueId: league.sportLeagueId, type: 'REMAP_PROVIDER' }, select: { status: true, result: true } });
    expect(job).toEqual({ status: 'SUCCEEDED', result: expect.objectContaining({ gamesUnmatched: 0, identityMappingsAdded: expect.objectContaining({ seasons: 1, participants: 2, games: 1 }) }) });
    expect(await findingsOf(league.sportLeagueId)).toEqual({});
    expect([preview.statusCode, zSyncProviderChangeDto.parse(preview.json()).state]).toEqual([200, 'READY']);
    expect([switched.statusCode, SyncProvidersResponseSchema.parse(switched.json()).covered]).toEqual([200, expect.arrayContaining([ProviderSyncKind.EVENTS, ProviderSyncKind.FIELD, ProviderSyncKind.SCORES])]);

    const game = (providerGameId: string) => ({ providerGameId, homeTeamExternalId: league.home.id, awayTeamExternalId: league.away.id, state: 'FINAL' as const, homeScore: 24, awayScore: 17 });
    const scores: ProviderDocumentWire = {
      providerCode: 'POOLMASTER', providerLeagueCode: documents.code, shapeVersion: 1, kind: 'SCORES', eventReadId: league.sportLeagueSeasonId,
      scores: { category: 'GAME', games: [game(league.game.id), game('not-one-of-ours')] },
    };
    const loaded = await runningEveryBackgroundJob(() => post('/api/v1/ingestion/provider-documents', scores, admin.headers));

    expect([loaded.statusCode, zProviderDocumentLoadResponse.parse(loaded.json()).gamesNotHeld]).toEqual([202, ['not-one-of-ours']]);
    const sides = await prisma.sportEventRoundMatchGameSideResult.findMany({
      where: { sportEventRoundMatchGameId: league.game.id },
      select: { score: true, side: { select: { sportEventParticipant: { select: { participantId: true } } } } },
    });
    expect(new Map(sides.map((side) => [side.side.sportEventParticipant?.participantId, side.score]))).toEqual(new Map([[league.home.id, 24], [league.away.id, 17]]));
    expect(await findingsOf(league.sportLeagueId)).toEqual({});
  });
});

describe('what started the jobs a root admin\'s request queues (#3152)', () => {
  it('records ADMIN and the signed-in root admin on the sync a Sync now queues and on those a document load queues, from the route\'s scope and not from the service', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await documentLeague(admin.headers);
    const fromVendor = await syncedLeague(VENDOR_LEAGUE_CODE, ProviderCode.BALLDONTLIE);
    const fromDocuments = await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER);
    const startsOf = (sportLeagueId: string) => prisma.backgroundJob.findMany({ where: { type: 'SYNC_LEAGUE_EVENTS', sportLeagueId }, select: { trigger: true, startedByUserId: true } });

    const syncNow = await post(`/api/v1/ingestion/sport-leagues/${fromVendor.sportLeagueId}/events-sync`, {}, admin.headers);
    const loaded = await post('/api/v1/ingestion/provider-documents', tournamentDocuments(providerLeague.code, `open-${randomUUID().slice(0, 8)}`, 'open').events, admin.headers);

    expect([syncNow.statusCode, loaded.statusCode]).toEqual([202, 202]);
    expect(await startsOf(fromVendor.sportLeagueId)).toEqual([{ trigger: 'ADMIN', startedByUserId: admin.user.id }]);
    expect(await startsOf(fromDocuments.sportLeagueId)).toEqual([{ trigger: 'ADMIN', startedByUserId: admin.user.id }]);
  });

  it('stores a Sync now as the root admin\'s own request for that sync, and the sync a document load queues as a follow-up to the load, though one root admin started both (#4529)', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await documentLeague(admin.headers);
    const fromVendor = await syncedLeague(VENDOR_LEAGUE_CODE, ProviderCode.BALLDONTLIE);
    const fromDocuments = await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER);
    const startedAsOf = async (sportLeagueId: string) => (await prisma.backgroundJob.findMany({ where: { type: 'SYNC_LEAGUE_EVENTS', sportLeagueId }, select: { trigger: true, startedAs: true } })).map((row) => [row.trigger, row.startedAs]);

    const syncNow = await post(`/api/v1/ingestion/sport-leagues/${fromVendor.sportLeagueId}/events-sync`, {}, admin.headers);
    const loaded = await post('/api/v1/ingestion/provider-documents', tournamentDocuments(providerLeague.code, `open-${randomUUID().slice(0, 8)}`, 'open').events, admin.headers);

    expect([syncNow.statusCode, loaded.statusCode]).toEqual([202, 202]);
    expect(await startedAsOf(fromVendor.sportLeagueId)).toEqual([['ADMIN', 'OWN_REQUEST']]);
    expect(await startedAsOf(fromDocuments.sportLeagueId)).toEqual([['ADMIN', 'FOLLOW_UP']]);
  });
});

/**
 * What stating a Season's schedule adds to an events sync (#2644): the Season's lock and its state's
 * read, the standing-override read, and the write of its state.
 */
const PINNED_SCHEDULE_STATEMENTS = new Map<string, number>([
  ['SELECT admin_overrides', 1],
  ['SELECT sport_league_seasons', 2],
  ['UPDATE sport_league_seasons', 1],
]);

describe('a Season\'s schedule its EVENTS document states (#2644)', () => {
  /** The league's Season's stated schedule, its standing and closed overrides of it, and their findings. */
  async function scheduleOf(league: { sportLeagueId: string; sportLeagueSeasonId: string }) {
    const prisma = getPrisma();
    const { scheduleState } = await prisma.sportLeagueSeason.findUniqueOrThrow({ where: { id: league.sportLeagueSeasonId }, select: { scheduleState: true } });
    const overrides = await prisma.adminOverride.findMany({ where: { sportLeagueSeasonId: league.sportLeagueSeasonId }, select: { kind: true, status: true, closeReason: true }, orderBy: { enteredAt: 'asc' } });
    const findings = await prisma.providerSyncFinding.findMany({ where: { sportLeagueId: league.sportLeagueId, adminOverrideId: { not: null } }, select: { kind: true, status: true, sportEventId: true } });
    return { scheduleState, overrides, findings };
  }

  function eventsDocument(providerLeagueCode: string, scheduleState?: SeasonScheduleState): ProviderDocumentWire {
    return {
      providerCode: 'POOLMASTER', providerLeagueCode, shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.EVENTS, kind: 'EVENTS', providerSeasonId: SEASON_ID, events: [],
      ...(scheduleState !== undefined && { scheduleState }),
    };
  }

  function stateComplete(league: { sportLeagueId: string; sportLeagueSeasonId: string }, headers: Record<string, string>) {
    return getApp().inject({ method: 'PUT', url: `/api/v1/sport-leagues/${league.sportLeagueId}/seasons/${league.sportLeagueSeasonId}/schedule-state`, headers, payload: { scheduleState: SeasonScheduleState.COMPLETE, note: 'The tour published its whole schedule.' } });
  }

  it('writes nothing for a document that does not say, writes the document\'s COMPLETE and then its INCOMPLETE, and refuses a root admin\'s COMPLETE over the fed INCOMPLETE with 409 SEASON_SCHEDULE_STATE_FED', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const providerLeague = await documentLeague(admin.headers);
    const league = await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER);

    await load(eventsDocument(providerLeague.code), admin.headers);
    const unsaid = await scheduleOf(league);
    await load(eventsDocument(providerLeague.code, SeasonScheduleState.COMPLETE), admin.headers);
    const complete = await scheduleOf(league);
    await load(eventsDocument(providerLeague.code, SeasonScheduleState.INCOMPLETE), admin.headers);
    const refused = await stateComplete(league, admin.headers);

    expect([unsaid.scheduleState, complete.scheduleState, (await scheduleOf(league)).scheduleState]).toEqual([null, SeasonScheduleState.COMPLETE, SeasonScheduleState.INCOMPLETE]);
    expect([refused.statusCode, refused.json<{ error: { code: string } }>().error.code]).toEqual([409, 'SEASON_SCHEDULE_STATE_FED']);
    expect((await scheduleOf(league)).overrides).toEqual([]);
  });

  it('[by-sync] adds to the events sync only its Season\'s lock, its standing-override read and its one write, however many events the document lists', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    /** What a load of `events` tournaments sends to the Season and override tables, for a document that states `scheduleState` or says nothing. */
    const scheduleStatements = async (events: number, scheduleState?: SeasonScheduleState) => {
      const providerLeague = await documentLeague(admin.headers);
      await syncedLeague(providerLeague.code, ProviderCode.POOLMASTER);
      const { events: document } = tournamentDocuments(providerLeague.code, 'open', 'open');
      const listed = Array.from({ length: events }, (_unused, index) => ({ ...document.events[0], externalId: `open-${String(index)}`, name: `Open ${String(index)}` }));
      const { statements } = await recordStatements(() => load({ ...document, events: listed, ...(scheduleState !== undefined && { scheduleState }) }, admin.headers));
      return new Map(statementCounts(statements).filter(([target]) => / (sport_league_seasons|admin_overrides)$/.test(target)));
    };
    /** What stating the schedule added to the same load, per verb and table. */
    const added = async (events: number) => {
      const [stated, unsaid] = [await scheduleStatements(events, SeasonScheduleState.COMPLETE), await scheduleStatements(events)];
      return new Map([...stated].map(([target, count]) => [target, count - (unsaid.get(target) ?? 0)] as const).filter(([, count]) => count !== 0));
    };

    const [one, three] = [await added(1), await added(3)];

    // No more for more events: the Season's lock and reads, then the write of its state.
    expect(three).toEqual(one);
    expectCountsWithin([...one], [...PINNED_SCHEDULE_STATEMENTS]);
  });

  it('closes a root admin\'s COMPLETE as stated when the document agrees, and replaces one the document says is INCOMPLETE, raising ADMIN_FILL_REPLACED about it with no event', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const agreeing = await documentLeague(admin.headers);
    const agreed = await syncedLeague(agreeing.code, ProviderCode.POOLMASTER);
    const differing = await documentLeague(admin.headers);
    const replaced = await syncedLeague(differing.code, ProviderCode.POOLMASTER);

    expect([(await stateComplete(agreed, admin.headers)).statusCode, (await stateComplete(replaced, admin.headers)).statusCode]).toEqual([200, 200]);
    await load(eventsDocument(agreeing.code, SeasonScheduleState.COMPLETE), admin.headers);
    await load(eventsDocument(differing.code, SeasonScheduleState.INCOMPLETE), admin.headers);

    expect(await scheduleOf(agreed)).toEqual({
      scheduleState: SeasonScheduleState.COMPLETE,
      overrides: [{ kind: AdminOverrideKind.FILL, status: 'CLOSED', closeReason: 'FEED_STATED' }],
      findings: [],
    });
    expect(await scheduleOf(replaced)).toEqual({
      scheduleState: SeasonScheduleState.INCOMPLETE,
      overrides: [{ kind: AdminOverrideKind.FILL, status: 'CLOSED', closeReason: 'FEED_STATED' }],
      findings: [{ kind: 'ADMIN_FILL_REPLACED', status: ProviderSyncFindingStatus.OPEN, sportEventId: null }],
    });
  });
});
