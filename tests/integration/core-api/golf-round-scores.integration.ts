import { TEST_DATA_SOURCE } from '../../support/fed-facts';
import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { randomUUID } from 'node:crypto';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { expect } from '@jest/globals';
import { testDomainEvents } from '../../support/domain-events';
import type { LiveScoreResult, SportEventParticipantResponse } from '@poolmaster/shared/dto';
import { zGolfRoundEntryResponse } from '@poolmaster/contract/sdk/schemas';
import { asJobUnit,
  cleanupTestData,
  createTestUser,
  getApp,
  getAppPrisma, getPrisma,
  getProviderRegistry,
  setupIntegrationTests,
  teardownIntegrationTests,
  drainBackgroundJobs,
  integrationBackgroundJobs, integrationSportEventServices, integrationSyncFindings, integrationAdapters,
  integrationEventDerivations, providerRowIdOf,
  viaRootAdminWriteRoute,
  viaScoreSyncUnit,
  asWriteRoute,
} from '../helpers';
import { AdminOverrideCloseReason, AdminOverrideFact, BackgroundJobType, JobTrigger, AdminOverrideKind, AdminOverrideStatus, CompetitionFieldSource, ContestStatus, MatchFormat, SlotKind, MatchStatus, PeriodUnit, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncFindingStatus, ScoringFamily, SeasonSlotStatus, Sport, SportEventStatus, ProviderCode } from '@poolmaster/shared/domain';
import { expectAtMostStatements, recordStatements } from '../statement-log';
import { contestOnEvents, contestTemplateId, entrySlotsCreate } from '../../support/contest-rows';
import {
  StrokePlayResultError,
  type GolfScoreRowInput,
} from '../../../packages/core-api/src/modules/scoring-families/stroke-play/stroke-play-result-service';
import { createStrokePlayResultService } from '../../../packages/core-api/src/modules/events/wiring';
import { publishLiveScoreUpdate, type LiveScorePublisherDeps } from '../../../packages/core-api/src/modules/ingestion/core/score-publisher';
import { scoringFamilyForEvent } from '../../../packages/core-api/src/modules/scoring-families';
import { feedScopeOf, fixtureTourId, freshEventEdition, mapEventToProvider } from '../../support/event-edition';

/** Publishes scores as a scores job does, for the event the test linked the result's id to. */
const publishLinked = async (result: Extract<LiveScoreResult, { category: 'GOLF' }>, deps: LiveScorePublisherDeps) => viaJobHandler(() => asJobUnit(async () => publishLiveScoreUpdate(result, await feedScopeOf(getPrisma(), { providerCode: deps.providerCode, externalId: result.externalEventId }), deps)));
import { enterGolfRound, writeGolfRounds } from '../golf-rounds';
import { sportRowKeys } from '../../support/sport-rows';
import { setEventSlotPeriods } from '../../support/test-slots';
import { oneEventSlotId } from '../../support/test-slots';
import { expectDefined } from '../../support/expect-defined';
import { newScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { createSlottedEvent } from '../../support/slotted-events';
import { fakeSportDataProvider } from '../../support/fake-sport-data-provider';
import { selectSyncProvider } from '../../support/league-sync';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';

/** The seeded BALLDONTLIE Provider row the syncs' findings are raised under (#3406), read once the database is set up. */
let PROVIDER_ROW_ID: string;

// The admin round-score surface against real Postgres. A golfer's round is their side result in
// that round's FIELD Game (#2008), and their standing carries their event totals; these cases
// assert what the service reads and writes there, not how it calls the client.

import { resultsVersionsSince } from '../results-version';
beforeAll(async () => { await setupIntegrationTests(); PROVIDER_ROW_ID = await providerRowIdOf(ProviderCode.BALLDONTLIE); });
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

async function createField(suffix: string, rounds = 1, isTestData = true) {
  const prisma = getPrisma();
  await prisma.sport.upsert({
    where: { sport: Sport.GOLF },
    create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
    update: {},
  });
  // The admin score correction writes only on a test event (#2074).
  const created = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: `Round Scores Open ${suffix}`, status: 'IN_PROGRESS', slots: [{ startsAt: new Date('2026-05-07T12:00:00.000Z') }], isTestData, rounds });
  // A round of it is 18 holes, its slot's period count (#2047).
  await setEventSlotPeriods(prisma, created.id, { unit: PeriodUnit.HOLE, count: 18 });
  // The provider's id for the event, which a live-score sync names it by (#2004).
  const event = { ...created, externalId: `golf-round-scores-${created.id}` };
  await mapEventToProvider(prisma, event.id, { providerCode: ProviderCode.BALLDONTLIE, externalId: event.externalId });
  const round1 = await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: event.id, roundNumber: 1 } } });
  const golfers = await Promise.all(['Rory McIlroy', 'Jordan Spieth'].map(async (name) => {
    const participant = await prisma.participant.create({
      data: { sportLeagueId: await fixtureTourId(prisma), name, participantType: 'INDIVIDUAL' },
    });
    const sep = await prisma.sportEventParticipant.create({
      data: { sportEventId: event.id, participantId: participant.id },
    });
    return { participant, sep };
  }));
  return { event, round1, rory: golfers[0], jordan: golfers[1] };
}

function row(participantId: string, overrides: Partial<GolfScoreRowInput> = {}): GolfScoreRowInput {
  return { participantId, strokes: 68, scoreToPar: -4, thru: 18, status: 'FINISHED', ...overrides };
}

/** The golfer's side results in the event's FIELD Games: their rounds as stored. */
function roundsOf(sportEventParticipantId: string) {
  return getPrisma().sportEventRoundMatchGameSideResult.findMany({ where: { side: { sportEventParticipantId } } });
}

/** How many rounds the golfer has stored. */
function roundCount(sportEventParticipantId: string) {
  return getPrisma().sportEventRoundMatchGameSideResult.count({ where: { side: { sportEventParticipantId } } });
}

/** The golfer's one stored round. */
async function onlyRoundOf(sportEventParticipantId: string) {
  const [round, ...more] = await roundsOf(sportEventParticipantId);
  expect(more).toEqual([]);
  return expectDefined(round);
}

describe('Golf round scores — admin correction surface', () => {
  it('reads every field golfer, with round scores and standing where they exist and nulls where they do not', async () => {
    const { event, round1, rory } = await createField('read');
    // Rory's round entered as an upload enters it; his standing (-3, 69, complete) follows from it.
    await enterGolfRound(event.id, round1.roundNumber, [{ participantId: rory.participant.id, strokes: 69, scoreToPar: -3 }]);

    // #236 — the per-round score read is the field read now: every field row with its
    // FIELD Game results (#2008) and its standing.
    const views = await integrationSportEventServices().field.listEventParticipants(event.id);
    const byName = new Map(views.map((view) => [view.participant.name, view]));

    expect(byName.get('Jordan Spieth')).toMatchObject({ fieldResults: [], standing: null });
    expect(byName.get('Rory McIlroy')).toMatchObject({
      fieldResults: [expect.objectContaining({ roundNumber: 1, result: expect.objectContaining({ score: 69, scoreToPar: -3, status: 'FINISHED' }) })],
      standing: expect.objectContaining({ status: 'COMPLETE', scoreToPar: -3, total: 69 }),
    });
  });

  it('previews CREATE for a new round, UNCHANGED for an identical one, UPDATE for a changed one, and never fakes a match', async () => {
    const { event, round1, rory, jordan } = await createField('preview');
    await writeGolfRounds(getPrisma(), event.id, [{ roundNumber: round1.roundNumber, scores: [{ sportEventParticipantId: rory.sep.id, strokes: 68, scoreToPar: -4 }] }]);
    const service = calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), integrationEventDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit });

    const preview = await service.previewRoundScores(event.id, 1, [
      row(rory.participant.id),
      row(jordan.participant.id),
      row(rory.participant.id, { strokes: 70, scoreToPar: -2 }),
      row('00000000-0000-4000-8000-000000000000'),
    ]);

    expect(preview.map((p) => [p.resolution, p.change])).toEqual([
      ['MATCHED', 'UNCHANGED'],
      ['MATCHED', 'CREATE'],
      ['MATCHED', 'UPDATE'],
      ['UNRESOLVED', 'CREATE'],
    ]);
    expect(preview[2].before).toEqual({ strokes: 68, scoreToPar: -4, thru: 18, status: 'FINISHED' });
    expect(preview[3]).toMatchObject({ sportEventParticipantId: null, participantName: null, before: null });
    expect(await getPrisma().sportEventRoundMatchGameSideResult.count({ where: { game: { sportEventId: event.id } } })).toBe(1);
  });

  it('refuses an upload with any unresolved row with 422 ROUND_SCORE_ROWS_UNRESOLVED, and writes nothing', async () => {
    const { event, rory } = await createField('unresolved');
    const service = calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), integrationEventDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit });

    const attempt = service.applyRoundScores(event.id, 1, [
      row(rory.participant.id),
      row('00000000-0000-4000-8000-000000000000'),
    ]);

    await expect(attempt).rejects.toBeInstanceOf(StrokePlayResultError);
    await expect(attempt).rejects.toMatchObject({ code: 'ROUND_SCORE_ROWS_UNRESOLVED', statusCode: 422 });
    expect(await getPrisma().sportEventRoundMatchGameSideResult.count({ where: { game: { sportEventId: event.id } } })).toBe(0);
    expect(await getPrisma().sportEventParticipantStanding.count({ where: { sportEventParticipant: { sportEventId: event.id } } })).toBe(0);
  });

  it('applies an upload: the round written as the golfer\'s side in the round\'s FIELD Game, completed once every golfer in it finished, and the standing recomputed', async () => {
    const { event, rory } = await createField('apply');
    const service = calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), integrationEventDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit });

    await service.applyRoundScores(event.id, 1, [row(rory.participant.id)]);

    await expect(roundsOf(rory.sep.id)).resolves.toEqual([
      expect.objectContaining({ status: 'FINISHED', score: 68, scoreToPar: -4, periodsCompleted: 18 }),
    ]);
    await expect(getPrisma().sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId: event.id } }))
      .resolves.toMatchObject({ gameNumber: 1, status: 'COMPLETED', completedAt: expect.any(Date) });
    const standing = await getPrisma().sportEventParticipantStanding.findUniqueOrThrow({
      where: { sportEventParticipantId: rory.sep.id },
    });
    expect(standing).toMatchObject({ status: 'COMPLETE', scoreToPar: -4, total: 68, position: 1, displayPosition: '1' });
  });

  it('moves the event\'s results version once with an uploaded round, and not when the same round is uploaded again (#3113)', async () => {
    const { event, rory } = await createField('version');
    const service = calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), integrationEventDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit });
    const moved = await resultsVersionsSince([event.id]);

    await service.applyRoundScores(event.id, 1, [row(rory.participant.id)]);
    const once = (await moved())[0];
    expect(once).toBeGreaterThan(0);
    await service.applyRoundScores(event.id, 1, [row(rory.participant.id)]);
    await expect(moved()).resolves.toEqual([once]);
  });

  it('skips a row with no strokes, as the sync path does, persisting neither a round nor a standing', async () => {
    const { event, rory } = await createField('null-strokes');
    const service = calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), integrationEventDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit });

    await service.applyRoundScores(event.id, 1, [row(rory.participant.id, { strokes: null })]);

    expect(await roundCount(rory.sep.id)).toBe(0);
    expect(await getPrisma().sportEventParticipantStanding.count({ where: { sportEventParticipantId: rory.sep.id } })).toBe(0);
  });

  it('patches only the supplied round fields and recomputes the standing from the result', async () => {
    const { event, round1, rory } = await createField('patch');
    await writeGolfRounds(getPrisma(), event.id, [{ roundNumber: round1.roundNumber, scores: [{ sportEventParticipantId: rory.sep.id, strokes: 68, scoreToPar: -4 }] }]);

    await calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), integrationEventDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit }).updateRoundScore(event.id, 1, rory.sep.id, { strokes: 70, scoreToPar: -2 }, TEST_DATA_SOURCE);

    await expect(onlyRoundOf(rory.sep.id)).resolves.toMatchObject({ status: 'FINISHED', score: 70, scoreToPar: -2, periodsCompleted: 18 });
    await expect(getPrisma().sportEventParticipantStanding.findUniqueOrThrow({ where: { sportEventParticipantId: rory.sep.id } }))
      .resolves.toMatchObject({ scoreToPar: -2, total: 70 });
  });

  it('a PATCH correcting strokes and to par stores both as sent, and the standing and rank follow the corrected to par', async () => {
    const { event, rory, jordan } = await createField('patch-route');
    const service = calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), integrationEventDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit });
    await service.applyRoundScores(event.id, 1, [
      row(rory.participant.id, { strokes: 68, scoreToPar: -4 }),
      row(jordan.participant.id, { strokes: 70, scoreToPar: -2 }),
    ]);
    const admin = await createTestUser({ isRootAdmin: true });

    const res = await getApp().inject({
      method: 'PATCH',
      url: `/api/v1/events/${event.id}/rounds/1/golf-scores/${rory.sep.id}`,
      headers: admin.headers,
      payload: { strokes: 73, scoreToPar: 1, completedAt: '2026-05-07T22:15:00.000Z', note: null },
    });

    expect(res.statusCode).toBe(200);
    const { participant } = res.json<SportEventParticipantResponse>();
    expect(participant.rounds).toEqual([
      expect.objectContaining({
        roundNumber: 1,
        status: 'FINISHED',
        periodsCompleted: 18,
        completedAt: '2026-05-07T22:15:00.000Z',
        golf: { strokes: 73, scoreToPar: 1, scoreText: '73' },
      }),
    ]);
    expect(participant.standing).toMatchObject({ position: 2, golf: { eventStrokes: 73, eventScoreToPar: 1 } });
    const jordanStanding = await getPrisma().sportEventParticipantStanding.findUniqueOrThrow({
      where: { sportEventParticipantId: jordan.sep.id },
    });
    expect(jordanStanding.position).toBe(1);
  });

  it('a PATCH changing only the completion time writes nothing: a round\'s completion time is its Game\'s, stamped when its last golfer finished', async () => {
    const { event, rory } = await createField('patch-clear');
    await calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), integrationEventDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit }).applyRoundScores(event.id, 1, [
      row(rory.participant.id, { completedAt: '2026-05-07T22:15:00.000Z' }),
    ]);
    const admin = await createTestUser({ isRootAdmin: true });

    const res = await getApp().inject({
      method: 'PATCH',
      url: `/api/v1/events/${event.id}/rounds/1/golf-scores/${rory.sep.id}`,
      headers: admin.headers,
      payload: { completedAt: null, note: null },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json<SportEventParticipantResponse>().participant.rounds).toEqual([
      expect.objectContaining({ completedAt: '2026-05-07T22:15:00.000Z', status: 'FINISHED' }),
    ]);
  });

  it('a PATCH with thru null clears the stored thru, so the golfer no longer shows as mid-round', async () => {
    const { event, rory } = await createField('patch-clear-thru');
    await calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), integrationEventDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit }).applyRoundScores(event.id, 1, [
      row(rory.participant.id, { thru: 12, status: null }),
    ]);
    const admin = await createTestUser({ isRootAdmin: true });

    const res = await getApp().inject({
      method: 'PATCH',
      url: `/api/v1/events/${event.id}/rounds/1/golf-scores/${rory.sep.id}`,
      headers: admin.headers,
      payload: { thru: null, note: null },
    });

    expect(res.statusCode).toBe(200);
    await expect(onlyRoundOf(rory.sep.id)).resolves.toMatchObject({ score: 68, periodsCompleted: null });
  });

  it.each([
    ['0 strokes', { strokes: 0 }],
    ['negative strokes', { strokes: -1 }],
    ['a negative thru', { thru: -1 }],
  ])('a PATCH with %s is refused with 400 and leaves the stored round as it was', async (_label, payload) => {
    const { event, rory } = await createField(`patch-bounds-${Object.keys(payload)[0]}-${Object.values(payload)[0]}`);
    await calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), integrationEventDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit }).applyRoundScores(event.id, 1, [row(rory.participant.id)]);
    const admin = await createTestUser({ isRootAdmin: true });

    const res = await getApp().inject({
      method: 'PATCH',
      url: `/api/v1/events/${event.id}/rounds/1/golf-scores/${rory.sep.id}`,
      headers: admin.headers,
      payload,
    });

    expect(res.statusCode).toBe(400);
    await expect(onlyRoundOf(rory.sep.id)).resolves.toMatchObject({ score: 68, periodsCompleted: 18 });
  });

  it.each([
    ['upload', '0 strokes', { strokes: 0 }, ''],
    ['upload', 'a negative thru', { thru: -1 }, ''],
    ['preview', '0 strokes', { strokes: 0 }, '/preview'],
    ['preview', 'a negative thru', { thru: -1 }, '/preview'],
  ])('%s: a row with %s is refused with 400 and writes nothing', async (operation, _label, overrides, suffix) => {
    const { event, rory } = await createField(`${operation}-bounds-${Object.keys(overrides)[0]}`);
    const admin = await createTestUser({ isRootAdmin: true });

    const res = await getApp().inject({
      method: 'POST',
      url: `/api/v1/events/${event.id}/rounds/1/golf-scores${suffix}`,
      headers: admin.headers,
      payload: { rows: [row(rory.participant.id, overrides)] },
    });

    expect(res.statusCode).toBe(400);
    expect(await roundCount(rory.sep.id)).toBe(0);
  });
});

describe('Golf round scores — holes completed are bounded by the round\'s slot', () => {
  it('refuses a correction and an upload with more holes completed than the round\'s 18 with 422 ROUND_THRU_BEYOND_HOLES, leaving the stored round as it was', async () => {
    const { event, rory } = await createField('thru-beyond-holes');
    await calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), integrationEventDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit }).applyRoundScores(event.id, 1, [row(rory.participant.id)]);
    const admin = await createTestUser({ isRootAdmin: true });

    const patch = await getApp().inject({
      method: 'PATCH',
      url: `/api/v1/events/${event.id}/rounds/1/golf-scores/${rory.sep.id}`,
      headers: admin.headers,
      payload: { thru: 19, note: null },
    });
    const upload = await getApp().inject({
      method: 'POST',
      url: `/api/v1/events/${event.id}/rounds/1/golf-scores`,
      headers: admin.headers,
      payload: { rows: [row(rory.participant.id, { strokes: 66, thru: 19 })] },
    });

    expect([patch.statusCode, patch.json<{ error: { code: string } }>().error.code, upload.statusCode, upload.json<{ error: { code: string } }>().error.code]).toEqual([422, 'ROUND_THRU_BEYOND_HOLES', 422, 'ROUND_THRU_BEYOND_HOLES']);
    await expect(onlyRoundOf(rory.sep.id)).resolves.toMatchObject({ score: 68, periodsCompleted: 18 });
  });
});

// #375 — nothing is scored after the 18th hole of the event's last round: a playoff reported as a
// fifth round of a four-round event (four Round rows) never becomes a round row or a score.
describe('Golf round scores — bounded by the event\'s scheduled rounds', () => {
  it('a score sync of a 4-round event skips round 5 and holes past 18, so the 72-hole score stands', async () => {
    const { event, rory, jordan } = await createField('beyond-schedule-sync');
    const prisma = getPrisma();
    const sportEventSlotId = await oneEventSlotId(prisma, event.id);
    await prisma.sportEventRound.createMany({
      data: [2, 3, 4].map((roundNumber) => ({ sportEventId: event.id, sportEventSlotId, roundNumber, scheduledDate: new Date('2026-05-07T12:00:00.000Z') })),
    });
    await prisma.participantProviderMapping.createMany({
      data: [
        { providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL', externalId: 'ext-rory', participantId: rory.participant.id, sportLeagueId: rory.participant.sportLeagueId },
        { providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL', externalId: 'ext-jordan', participantId: jordan.participant.id, sportLeagueId: jordan.participant.sportLeagueId },
      ],
    });
    const update = (participantExternalId: string, round: number, thru = 18) => ({
      participantExternalId, round, strokes: 70, scoreToPar: -2, thru, status: 'FINISHED' as const,
    });

    const result = await publishLinked({
      category: 'GOLF',
      externalEventId: event.externalId,
      rounds: [1, 2, 3, 4].map((round) => update('ext-rory', round)).concat(update('ext-rory', 5), update('ext-jordan', 1, 19)),
    }, { now: () => new Date(), ports: integrationAdapters(getAppPrisma()), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, domainEvents: testDomainEvents(), scoringFamilyForEvent, findings: integrationSyncFindings(), derivations: integrationEventDerivations() });

    expect(result).toMatchObject({ updatesReturned: 6, updatesPersisted: 4, updatesSkipped: 2 });
    const roundNumbers = (await prisma.sportEventRound.findMany({ where: { sportEventId: event.id } })).map((round) => round.roundNumber).sort((left, right) => left - right);
    expect(roundNumbers).toEqual([1, 2, 3, 4]);
    expect(await roundCount(jordan.sep.id)).toBe(0);
    const standing = await prisma.sportEventParticipantStanding.findUniqueOrThrow({
      where: { sportEventParticipantId: rory.sep.id },
    });
    expect(standing.scoreToPar).toBe(-8);
  });

  it('refuses an admin upload for round 2 of an event that has only round 1 with 422 ROUND_BEYOND_SCHEDULE, creating no round', async () => {
    const { event, rory } = await createField('beyond-schedule-admin');
    const service = calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), integrationEventDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit });

    await expect(service.applyRoundScores(event.id, 2, [row(rory.participant.id)]))
      .rejects.toMatchObject({ code: 'ROUND_BEYOND_SCHEDULE', statusCode: 422 });
    expect(await getPrisma().sportEventRound.count({ where: { sportEventId: event.id, roundNumber: 2 } })).toBe(0);
  });

  it('refuses a thru-only correction for a golfer with no stored round with 422 ROUND_VALUES_REQUIRED, writing no round and no standing', async () => {
    const { event, rory } = await createField('thru-only-no-round');
    const service = calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), integrationEventDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit });

    await expect(service.updateRoundScore(event.id, 1, rory.sep.id, { thru: 9 }, TEST_DATA_SOURCE))
      .rejects.toMatchObject({ code: 'ROUND_VALUES_REQUIRED', statusCode: 422 });
    expect(await roundCount(rory.sep.id)).toBe(0);
    expect(await getPrisma().sportEventParticipantStanding.count({ where: { sportEventParticipantId: rory.sep.id } })).toBe(0);
  });
});

// #1164 — a live tick re-sends the whole field every few minutes, and most of it has not moved.
// Only the golfers whose scores changed are written; the rest keep their rows untouched.
describe('Golf round scores — a root admin\'s round on a synced event (#3284)', () => {
  it('opens a correction on the golfer\'s round with the note, which the score sync keeps while the feed differs, raising FEED_DISAGREES_WITH_OVERRIDE, and refuses a round with no note with 422', async () => {
    const { event, rory } = await createField('synced-round', 1, false);
    const prisma = getPrisma();
    await prisma.participantProviderMapping.create({
      data: { providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL', externalId: 'ext-rory', participantId: rory.participant.id, sportLeagueId: rory.participant.sportLeagueId },
    });
    const tick = () => publishLinked({
      category: 'GOLF',
      externalEventId: event.externalId,
      rounds: [{ participantExternalId: 'ext-rory', round: 1, strokes: 70, scoreToPar: -2, thru: 18, status: 'FINISHED' }],
    }, { now: () => new Date(), ports: integrationAdapters(getAppPrisma()), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, domainEvents: testDomainEvents(), scoringFamilyForEvent, findings: integrationSyncFindings(), derivations: integrationEventDerivations() });
    await tick();
    const admin = await createTestUser({ isRootAdmin: true });
    const patch = (payload: Record<string, unknown>) => getApp().inject({ method: 'PATCH', url: `/api/v1/events/${event.id}/rounds/1/golf-scores/${rory.sep.id}`, headers: admin.headers, payload });

    const unnoted = await patch({ strokes: 69, scoreToPar: -3, note: null });
    expect([unnoted.statusCode, unnoted.json<{ error: { code: string } }>().error.code]).toEqual([422, 'ADMIN_OVERRIDE_NOTE_REQUIRED']);
    const entered = await patch({ strokes: 69, scoreToPar: -3, note: 'The card was signed for 69.' });
    expect(entered.statusCode).toBe(200);
    await tick();

    const round = await onlyRoundOf(rory.sep.id);
    expect([round.score, round.scoreToPar]).toEqual([69, -3]);
    const override = await prisma.adminOverride.findFirstOrThrow({ where: { sportEventRoundMatchGameSideResultId: round.id }, select: { id: true, fact: true, kind: true, status: true, note: true, enteredByUserId: true } });
    expect(override).toMatchObject({ fact: AdminOverrideFact.STROKE_PLAY_ROUND, kind: AdminOverrideKind.CORRECTION, status: AdminOverrideStatus.OPEN, note: 'The card was signed for 69.', enteredByUserId: admin.user.id });
    await expect(prisma.providerSyncFinding.findMany({ where: { adminOverrideId: override.id }, select: { kind: true, status: true } }))
      .resolves.toEqual([{ kind: ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, status: ProviderSyncFindingStatus.OPEN }]);
    const same = await patch({ strokes: 69, scoreToPar: -3, note: 'Again.' });
    expect([same.statusCode, same.json<{ error: { code: string } }>().error.code]).toEqual([409, 'ADMIN_OVERRIDE_SAME_AS_FEED']);
  });

  /** A synced event whose feed sends Rory's round 1, with the root admin's PATCH of that round and the override actions. */
  async function syncedRound(name: string, rounds = 1) {
    const { event, rory } = await createField(name, rounds, false);
    const prisma = getPrisma();
    await prisma.participantProviderMapping.create({
      data: { providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL', externalId: 'ext-rory', participantId: rory.participant.id, sportLeagueId: rory.participant.sportLeagueId },
    });
    /** One score sync sending Rory's finished round 1, and any later rounds given. */
    const tick = (strokes: number, scoreToPar: number, later: ReadonlyArray<{ round: number; strokes: number; scoreToPar: number }> = []) => publishLinked({
      category: 'GOLF',
      externalEventId: event.externalId,
      rounds: [{ round: 1, strokes, scoreToPar }, ...later].map((round) => ({ participantExternalId: 'ext-rory', ...round, thru: 18, status: 'FINISHED' as const })),
    }, { now: () => new Date(), ports: integrationAdapters(getAppPrisma()), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, domainEvents: testDomainEvents(), scoringFamilyForEvent, findings: integrationSyncFindings(), derivations: integrationEventDerivations() });
    const admin = await createTestUser({ isRootAdmin: true });
    const patch = (payload: Record<string, unknown>) => getApp().inject({ method: 'PATCH', url: `/api/v1/events/${event.id}/rounds/1/golf-scores/${rory.sep.id}`, headers: admin.headers, payload });
    const act = (overrideId: string, action: 'removal' | 'keep', note?: string) => getApp().inject({
      method: 'POST', url: `/api/v1/admin-overrides/${overrideId}/${action}`, ...(note === undefined ? { headers: { authorization: `Bearer ${admin.accessToken}` } } : { headers: admin.headers, payload: { note } }),
    });
    /** Rory's round overrides, oldest first: kind, status, why it closed. */
    const overrides = () => prisma.adminOverride.findMany({
      where: { sideResult: { side: { sportEventParticipantId: rory.sep.id } } },
      select: { id: true, kind: true, status: true, closeReason: true },
      orderBy: { enteredAt: 'asc' },
    });
    const findingsOf = (adminOverrideId: string) => prisma.providerSyncFinding.findMany({ where: { adminOverrideId }, select: { kind: true, status: true, seenCount: true }, orderBy: { kind: 'asc' } });
    return { event, rory, tick, patch, act, overrides, findingsOf };
  }

  it('reads a synced round\'s results, round and settled slots once and takes the event\'s lock once when a root admin enters it, with no read of the results after the write (#3731)', async () => {
    const { tick, patch } = await syncedRound('reads-once');
    await tick(70, -2);

    const { result, statements } = await recordStatements(() => patch({ strokes: 69, scoreToPar: -3, note: 'The card was signed for 69.' }));

    expect(result.statusCode).toBe(200);
    // The entry's lock, before the reads it protects; the write under it takes no second one.
    expect(statements.filter(({ sql }) => sql.includes('FROM "sport_events" WHERE id = $1::uuid FOR NO KEY UPDATE'))).toHaveLength(1);
    // The round's slot and its settled status are read once, and the side result's id comes back from the write: 83 statements before #3731.
    expectAtMostStatements(statements, 67);
  });

  it('closes a correction as FEED_AGREED once the feed sends the admin\'s round, which then stands as the feed\'s', async () => {
    const { rory, tick, patch, overrides } = await syncedRound('round-agreed');
    await tick(70, -2);
    expect((await patch({ strokes: 69, scoreToPar: -3, note: 'The card was signed for 69.' })).statusCode).toBe(200);

    await tick(69, -3);

    expect(await overrides()).toEqual([expect.objectContaining({ kind: AdminOverrideKind.CORRECTION, status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_AGREED })]);
    expect(await onlyRoundOf(rory.sep.id)).toMatchObject({ score: 69, scoreToPar: -3 });
  });

  it('writes the feed\'s round on the next sync once the root admin removes the correction, closed RELEASED_BY_ADMIN', async () => {
    const { event, rory, tick, patch, act, overrides } = await syncedRound('round-released');
    await tick(70, -2);
    expect((await patch({ strokes: 69, scoreToPar: -3, note: 'The card was signed for 69.' })).statusCode).toBe(200);
    await tick(70, -2);
    const [{ id }] = await overrides();
    // A removed correction asks for the feed's scores sync, so the event's league is synced, as its settings Save makes it.
    getProviderRegistry().register(fakeSportDataProvider({ providerCode: ProviderCode.BALLDONTLIE }));
    const mapping = await getPrisma().sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: event.sportLeagueId }, select: { id: true } });
    await selectSyncProvider(getPrisma(), event.sportLeagueId, mapping.id);

    try {
      expect((await act(id, 'removal')).statusCode).toBe(200);
      await tick(70, -2);
    } finally {
      await selectSyncProvider(getPrisma(), event.sportLeagueId, null);
    }

    expect(await overrides()).toEqual([expect.objectContaining({ id, status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.RELEASED_BY_ADMIN })]);
    expect(await onlyRoundOf(rory.sep.id)).toMatchObject({ score: 70, scoreToPar: -2 });
  });

  it('raises one FEED_CORRECTION_PAST_WINDOW warning for a feed round past the event\'s correction window that differs from the stored one, writing nothing, and resolves it when a refused round agrees (#3798)', async () => {
    const { event, rory, tick } = await syncedRound('late-correction');
    await tick(70, -2);
    // The event finished a month ago, so its correction window has closed.
    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.COMPLETED, endDate: new Date(Date.now() - 30 * 24 * 60 * 60_000) } });
    const lateCorrections = () => getPrisma().providerSyncFinding.findMany({ where: { sportEventId: event.id, kind: ProviderSyncFindingKind.FEED_CORRECTION_PAST_WINDOW }, select: { status: true, severity: true, reasonCount: true } });

    await expect(tick(71, -1)).resolves.toMatchObject({ updatesPersisted: 0 });

    expect(await lateCorrections()).toEqual([{ status: ProviderSyncFindingStatus.OPEN, severity: ProviderSyncFindingSeverity.WARNING, reasonCount: 1 }]);
    expect(await onlyRoundOf(rory.sep.id)).toMatchObject({ score: 70, scoreToPar: -2 });

    await tick(70, -2);
    expect(await lateCorrections()).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.RESOLVED })]);
  });

  it('removes a correction on a synced event past its sync window by writing the feed\'s round it held out, as the feed\'s, closed RELEASED_BY_ADMIN with no sync asked (#3502)', async () => {
    const { event, rory, tick, patch, act, overrides } = await syncedRound('round-released-held');
    await tick(70, -2);
    expect((await patch({ strokes: 69, scoreToPar: -3, note: 'The card was signed for 69.' })).statusCode).toBe(200);
    await tick(70, -2);
    const [{ id }] = await overrides();
    // The event's league syncs its scores from the feed, as its settings Save makes it; the event finished a month ago, so that sync no longer runs on it.
    const mapping = await getPrisma().sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: event.sportLeagueId }, select: { id: true } });
    await selectSyncProvider(getPrisma(), event.sportLeagueId, mapping.id);
    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.COMPLETED, endDate: new Date(Date.now() - 30 * 24 * 60 * 60_000) } });

    try {
      const removed = await act(id, 'removal');

      expect(removed.statusCode).toBe(200);
      expect(await overrides()).toEqual([expect.objectContaining({ id, status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.RELEASED_BY_ADMIN })]);
      expect(await onlyRoundOf(rory.sep.id)).toMatchObject({ score: 70, scoreToPar: -2 });
      await expect(getPrisma().providerSyncRun.count({ where: { sportEventId: event.id, trigger: JobTrigger.ADMIN } })).resolves.toBe(0);
    } finally {
      await selectSyncProvider(getPrisma(), event.sportLeagueId, null);
    }
  });

  it('totals a golfer the feed names from the round a correction holds, not the feed\'s, with the feed\'s other rounds', async () => {
    const { rory, tick, patch } = await syncedRound('round-held-standing', 2);
    await tick(70, -2);
    expect((await patch({ strokes: 69, scoreToPar: -3, note: 'The card was signed for 69.' })).statusCode).toBe(200);

    await tick(71, -1, [{ round: 2, strokes: 68, scoreToPar: -4 }]);

    await expect(getPrisma().sportEventParticipantStanding.findUniqueOrThrow({ where: { sportEventParticipantId: rory.sep.id } }))
      .resolves.toMatchObject({ total: 69 + 68, scoreToPar: -3 - 4 });
  });

  it('keeps a kept correction\'s round while the feed sends the value it was kept against, and opens and flags it again, still held, when the feed sends a new value', async () => {
    const { rory, tick, patch, act, overrides, findingsOf } = await syncedRound('round-kept');
    await tick(70, -2);
    expect((await patch({ strokes: 69, scoreToPar: -3, note: 'The card was signed for 69.' })).statusCode).toBe(200);
    await tick(70, -2);
    const [{ id }] = await overrides();

    expect((await act(id, 'keep', 'The committee confirmed 69.')).statusCode).toBe(200);
    await tick(70, -2);
    expect(await findingsOf(id)).toEqual([{ kind: ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, status: ProviderSyncFindingStatus.RESOLVED, seenCount: expect.any(Number) }]);
    await tick(71, -1);

    // The feed's new value is one the keep did not decide against: the correction stands open again, flagged.
    expect(await overrides()).toEqual([expect.objectContaining({ id, kind: AdminOverrideKind.CORRECTION, status: AdminOverrideStatus.OPEN })]);
    expect(await onlyRoundOf(rory.sep.id)).toMatchObject({ score: 69, scoreToPar: -3 });
    expect(await findingsOf(id)).toEqual([{ kind: ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, status: ProviderSyncFindingStatus.OPEN, seenCount: expect.any(Number) }]);
  });

  it('refuses a round equal to the one it holds with 409 and opens no second override', async () => {
    const { tick, patch, overrides } = await syncedRound('round-same');
    await tick(70, -2);
    expect((await patch({ strokes: 69, scoreToPar: -3, note: 'The card was signed for 69.' })).statusCode).toBe(200);

    const again = await patch({ strokes: 69, scoreToPar: -3, note: 'Again.' });

    expect(again.statusCode).toBe(409);
    expect(await overrides()).toHaveLength(1);
  });

  it('refuses a missed cut or a finish time on a synced event\'s round with 422 ROUND_VALUE_FEED_ONLY, opening no override and keeping the feed\'s round', async () => {
    const { tick, patch, overrides } = await syncedRound('round-feed-only');
    await tick(70, -2);

    const cut = await patch({ strokes: 69, scoreToPar: -3, missedCut: true, note: 'Missed the cut.' });

    expect([cut.statusCode, cut.json<{ error: { code: string } }>().error.code]).toEqual([422, 'ROUND_VALUE_FEED_ONLY']);
    expect(await overrides()).toHaveLength(0);
  });

  it('removes a fill the feed never sent a round for, so the golfer\'s round goes back to having no score', async () => {
    const { rory, patch, act, overrides } = await syncedRound('round-fill-removed');
    expect((await patch({ strokes: 69, scoreToPar: -3, note: 'From the signed card.' })).statusCode).toBe(200);
    const [{ id, kind }] = await overrides();
    expect(kind).toBe(AdminOverrideKind.FILL);

    const removed = await act(id, 'removal');

    expect(removed.statusCode).toBe(200);
    expect(await overrides()).toEqual([expect.objectContaining({ id, status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.RELEASED_BY_ADMIN })]);
    expect(await onlyRoundOf(rory.sep.id)).toMatchObject({ score: null, scoreToPar: null });
  });

  it('answers a round entered in a COMPLETED slot with the automatic Re-settle it is followed by and the Re-settle it left queued', async () => {
    const { event, tick, patch } = await syncedRound('round-settled-slot');
    await tick(70, -2);
    const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    await setSlotStatusByHand(getPrisma(), [seasonSlotId], SeasonSlotStatus.COMPLETED, (await createTestUser({ isRootAdmin: true })).user.id);

    const entered = await patch({ strokes: 69, scoreToPar: -3, note: 'The card was signed for 69.' });

    expect(entered.statusCode).toBe(200);
    const { entry } = zGolfRoundEntryResponse.parse(entered.json());
    expect(entry?.automaticResettle).toEqual({ seasonSlotId, resettles: { contests: 0, leagues: 0 }, standsYearClosed: { contests: 0, leagues: 0 } });
    const queued = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.RESETTLE_SLOT_CONTESTS, status: 'QUEUED' }, select: { runAt: true } });
    expect(queued.map(({ runAt }) => runAt.toISOString())).toEqual(entry?.resettleQueued === null || entry?.resettleQueued === undefined ? [] : [entry.resettleQueued.dueAt]);
  });

  /** A synced event where the root admin entered a round for each of two golfers, each held by its override. */
  async function bothRoundsEntered(name: string) {
    const { event, rory, jordan } = await createField(name, 1, false);
    const admin = await createTestUser({ isRootAdmin: true });
    for (const { sep } of [rory, jordan]) {
      const entered = await getApp().inject({ method: 'PATCH', url: `/api/v1/events/${event.id}/rounds/1/golf-scores/${sep.id}`, headers: admin.headers, payload: { strokes: 70, scoreToPar: -2, note: 'From the signed card.' } });
      expect(entered.statusCode).toBe(200);
    }
    const heldOf = async (sportEventParticipantId: string) => ({
      overrides: await getPrisma().adminOverride.count({ where: { sideResult: { side: { sportEventParticipantId } } } }),
      rounds: await getPrisma().sportEventRoundMatchGameSideResult.count({ where: { side: { sportEventParticipantId } } }),
      rows: await getPrisma().sportEventParticipant.count({ where: { id: sportEventParticipantId } }),
    });
    return { admin, event, rory, jordan, heldOf };
  }

  it('removes a golfer whose round holds an override from the field, the round\'s override first, so the remove is not refused by its key', async () => {
    const { admin, event, rory, jordan, heldOf } = await bothRoundsEntered('remove-held-round');
    await expect(heldOf(rory.sep.id)).resolves.toEqual({ overrides: 1, rounds: 1, rows: 1 });

    const removed = await getApp().inject({ method: 'DELETE', url: `/api/v1/events/${event.id}/participants/${rory.sep.id}`, headers: { authorization: admin.headers['authorization'] } });

    expect(removed.statusCode).toBe(204);
    await expect(heldOf(rory.sep.id)).resolves.toEqual({ overrides: 0, rounds: 0, rows: 0 });
    await expect(heldOf(jordan.sep.id)).resolves.toEqual({ overrides: 1, rounds: 1, rows: 1 });
  });

  it('[leaves-others] PrismaSportEventParticipantRepository.delete and deleteMany remove the named golfers\' round overrides with their rows and keep every other golfer\'s round and override', async () => {
    const { rory, jordan, heldOf } = await bothRoundsEntered('remove-many-held-rounds');
    const other = await bothRoundsEntered('remove-many-held-rounds-other');

    await asWriteRoute(() => integrationAdapters().sportEventParticipants.deleteMany([rory.sep.id]));
    await asWriteRoute(() => integrationAdapters().sportEventParticipants.delete(other.rory.sep.id));

    await expect(heldOf(rory.sep.id)).resolves.toEqual({ overrides: 0, rounds: 0, rows: 0 });
    await expect(heldOf(other.rory.sep.id)).resolves.toEqual({ overrides: 0, rounds: 0, rows: 0 });
    await expect(heldOf(jordan.sep.id)).resolves.toEqual({ overrides: 1, rounds: 1, rows: 1 });
    await expect(heldOf(other.jordan.sep.id)).resolves.toEqual({ overrides: 1, rounds: 1, rows: 1 });
  });
});

describe('Golf round scores — a root admin\'s place on a synced event (#3284)', () => {
  /** A synced event whose feed places Rory, with the root admin's place routes and the override actions. */
  async function syncedPlace(name: string, isTestData = false) {
    const { event, rory } = await createField(name, 1, isTestData);
    const prisma = getPrisma();
    await prisma.participantProviderMapping.create({
      data: { providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL', externalId: 'ext-rory', participantId: rory.participant.id, sportLeagueId: rory.participant.sportLeagueId },
    });
    /** One score sync sending Rory's finished round 1 with the place the feed states for him. */
    const tick = (scoreToPar: number, place: { position: number; tied: boolean } | null) => publishLinked({
      category: 'GOLF',
      externalEventId: event.externalId,
      rounds: [{ participantExternalId: 'ext-rory', round: 1, strokes: 72 + scoreToPar, scoreToPar, thru: 18, status: 'FINISHED' as const, ...(place === null ? {} : { place }) }],
    }, { now: () => new Date(), ports: integrationAdapters(getAppPrisma()), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, domainEvents: testDomainEvents(), scoringFamilyForEvent, findings: integrationSyncFindings(), derivations: integrationEventDerivations() });
    const admin = await createTestUser({ isRootAdmin: true });
    const url = `/api/v1/events/${event.id}/participants/${rory.sep.id}/place`;
    const enter = (payload: Record<string, unknown>) => getApp().inject({ method: 'PUT', url, headers: admin.headers, payload });
    const offer = () => getApp().inject({ method: 'GET', url, headers: { authorization: `Bearer ${admin.accessToken}` } });
    const act = (overrideId: string, action: 'removal' | 'keep', note?: string) => getApp().inject({
      method: 'POST', url: `/api/v1/admin-overrides/${overrideId}/${action}`, ...(note === undefined ? { headers: { authorization: `Bearer ${admin.accessToken}` } } : { headers: admin.headers, payload: { note } }),
    });
    /** Rory's place overrides, oldest first. */
    const overrides = () => prisma.adminOverride.findMany({
      where: { sportEventParticipantId: rory.sep.id, fact: AdminOverrideFact.FIELD_ROW_PLACE },
      select: { id: true, kind: true, status: true, closeReason: true, note: true },
      orderBy: { enteredAt: 'asc' },
    });
    const placeOf = async () => prisma.sportEventParticipantStanding.findUniqueOrThrow({ where: { sportEventParticipantId: rory.sep.id }, select: { position: true, displayPosition: true, total: true, scoreToPar: true } });
    const findingsOf = (adminOverrideId: string) => prisma.providerSyncFinding.findMany({ where: { adminOverrideId }, select: { kind: true, status: true } });
    return { event, rory, tick, enter, offer, act, overrides, placeOf, findingsOf };
  }
  const NOTE = 'The playoff was won at the second extra hole.';

  it('gives the event its new results version with a root admin\'s place, and none for the same place entered again (#3113)', async () => {
    const { event, tick, enter } = await syncedPlace('place-version');
    await tick(-4, { position: 2, tied: true });
    const moved = await resultsVersionsSince([event.id]);

    expect((await enter({ position: 1, tied: false, note: NOTE })).statusCode).toBe(200);
    const [afterEntry] = await moved();
    expect(afterEntry).toBeGreaterThan(0);
    const again = await enter({ position: 1, tied: false, note: NOTE });

    expect(again.statusCode).toBe(409);
    await expect(moved()).resolves.toEqual([afterEntry]);
  });

  it('offers the place of a golfer the feed placed, then opens a correction with the note that the score sync keeps while the feed states another place, raising FEED_DISAGREES_WITH_OVERRIDE', async () => {
    const { tick, enter, offer, overrides, placeOf, findingsOf } = await syncedPlace('place-held');
    await tick(-4, { position: 2, tied: true });
    const offered = await offer();
    expect([offered.statusCode, offered.json()]).toEqual([200, expect.objectContaining({ place: { position: 2, displayPosition: 'T2' }, enterable: true, adminOverrideId: null })]);

    const entered = await enter({ position: 1, tied: false, note: NOTE });
    expect([entered.statusCode, entered.json()]).toEqual([200, expect.objectContaining({ place: { position: 1, displayPosition: '1' } })]);
    await tick(-5, { position: 2, tied: true });

    // The feed's totals are written; its place is held out.
    expect(await placeOf()).toEqual({ position: 1, displayPosition: '1', total: 67, scoreToPar: -5 });
    const [override] = await overrides();
    expect(override).toMatchObject({ kind: AdminOverrideKind.CORRECTION, status: AdminOverrideStatus.OPEN, note: NOTE });
    await expect(findingsOf(expectDefined(override).id)).resolves.toEqual([{ kind: ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, status: ProviderSyncFindingStatus.OPEN }]);
    expect((await offer()).json()).toMatchObject({ adminOverrideId: override.id });
  });

  it('keeps the feed\'s stated place when a root admin corrects the golfer\'s round through the round PATCH, while the totals follow the corrected round', async () => {
    const { event, rory, tick, placeOf } = await syncedPlace('place-kept-on-round-patch');
    await tick(-4, { position: 2, tied: true });
    const admin = await createTestUser({ isRootAdmin: true });

    const res = await getApp().inject({
      method: 'PATCH',
      url: `/api/v1/events/${event.id}/rounds/1/golf-scores/${rory.sep.id}`,
      headers: admin.headers,
      payload: { strokes: 60, scoreToPar: -12, note: 'The card was signed for 60.' },
    });

    expect(res.statusCode).toBe(200);
    expect(await placeOf()).toEqual({ position: 2, displayPosition: 'T2', total: 60, scoreToPar: -12 });
  });

  it('closes a corrected place as FEED_AGREED once the feed states it, which then stands as the feed\'s', async () => {
    const { tick, enter, overrides, placeOf } = await syncedPlace('place-agreed');
    await tick(-4, { position: 2, tied: true });
    expect((await enter({ position: 1, tied: false, note: NOTE })).statusCode).toBe(200);

    await tick(-4, { position: 1, tied: false });

    expect(await overrides()).toEqual([expect.objectContaining({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_AGREED })]);
    expect(await placeOf()).toMatchObject({ position: 1, displayPosition: '1' });
  });

  it('removes a correction on a synced event past its sync window by writing the feed\'s place it held out, as the feed\'s, closed RELEASED_BY_ADMIN', async () => {
    const { event, tick, enter, act, overrides, placeOf } = await syncedPlace('place-released-held');
    await tick(-4, { position: 2, tied: true });
    expect((await enter({ position: 1, tied: false, note: NOTE })).statusCode).toBe(200);
    await tick(-4, { position: 3, tied: false });
    const [{ id }] = await overrides();
    const mapping = await getPrisma().sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: event.sportLeagueId }, select: { id: true } });
    await selectSyncProvider(getPrisma(), event.sportLeagueId, mapping.id);
    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.COMPLETED, endDate: new Date(Date.now() - 30 * 24 * 60 * 60_000) } });

    try {
      expect((await act(id, 'removal')).statusCode).toBe(200);
    } finally {
      await selectSyncProvider(getPrisma(), event.sportLeagueId, null);
    }

    expect(await overrides()).toEqual([expect.objectContaining({ id, status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.RELEASED_BY_ADMIN })]);
    expect(await placeOf()).toMatchObject({ position: 3, displayPosition: '3' });
  });

  it('keeps a kept correction\'s place while the feed states the place it was kept against, and opens it again, still held, when the feed states a new one', async () => {
    const { tick, enter, act, overrides, placeOf } = await syncedPlace('place-kept');
    await tick(-4, { position: 2, tied: true });
    expect((await enter({ position: 1, tied: false, note: NOTE })).statusCode).toBe(200);
    await tick(-4, { position: 2, tied: true });
    const [{ id }] = await overrides();

    expect((await act(id, 'keep', 'The committee confirmed the playoff.')).statusCode).toBe(200);
    await tick(-4, { position: 2, tied: true });
    expect(await overrides()).toEqual([expect.objectContaining({ id, status: AdminOverrideStatus.KEPT_OVER_FEED })]);
    await tick(-4, { position: 3, tied: false });

    expect(await overrides()).toEqual([expect.objectContaining({ id, status: AdminOverrideStatus.OPEN })]);
    expect(await placeOf()).toMatchObject({ position: 1, displayPosition: '1' });
  });

  it('refuses the place the golfer holds with 409 ADMIN_OVERRIDE_SAME_AS_FEED, a golfer with no standing with 409 EVENT_PLACE_NO_STANDING, and a place with no note with 400, opening no override', async () => {
    const { tick, enter, offer, overrides } = await syncedPlace('place-refused');
    const unplaced = await enter({ position: 1, tied: false, note: NOTE });
    expect([unplaced.statusCode, unplaced.json<{ error: { code: string } }>().error.code]).toEqual([409, 'EVENT_PLACE_NO_STANDING']);
    expect((await offer()).json()).toMatchObject({ place: null, enterable: false });
    await tick(-4, { position: 2, tied: true });

    const same = await enter({ position: 2, tied: true, note: NOTE });
    const unnoted = await enter({ position: 1, tied: false });

    expect([same.statusCode, same.json<{ error: { code: string } }>().error.code]).toEqual([409, 'ADMIN_OVERRIDE_SAME_AS_FEED']);
    expect(unnoted.statusCode).toBe(400);
    expect(await overrides()).toHaveLength(0);
  });

  it('does not offer, and refuses with 422 EVENT_PLACE_WORKED_OUT, a place on a test event, whose places are worked out from its results', async () => {
    const { event, rory, enter, offer, overrides } = await syncedPlace('place-test-event', true);
    await enterGolfRound(event.id, 1, [{ participantId: rory.participant.id, strokes: 68, scoreToPar: -4 }]);

    const refused = await enter({ position: 2, tied: false, note: NOTE });

    expect([refused.statusCode, refused.json<{ error: { code: string } }>().error.code]).toEqual([422, 'EVENT_PLACE_WORKED_OUT']);
    expect((await offer()).json()).toMatchObject({ place: { position: 1, displayPosition: '1' }, enterable: false });
    expect(await overrides()).toHaveLength(0);
  });

  it('answers 404 EVENT_PARTICIPANT_NOT_FOUND for a field row not on the event\'s field', async () => {
    const { event } = await syncedPlace('place-not-on-field');
    const other = await createField('place-other-field', 1, false);

    const refused = await getApp().inject({ method: 'GET', url: `/api/v1/events/${event.id}/participants/${other.rory.sep.id}/place`, headers: { authorization: `Bearer ${(await createTestUser({ isRootAdmin: true })).accessToken}` } });

    expect([refused.statusCode, refused.json<{ error: { code: string } }>().error.code]).toEqual([404, 'EVENT_PARTICIPANT_NOT_FOUND']);
  });
});

describe('Golf round scores — a live sync writes only what changed', () => {
  it('a repeated tick leaves every round and standing row untouched, and a changed golfer\'s rows are rewritten while the rest are only re-ranked', async () => {
    const { event, rory, jordan } = await createField('unchanged-sync');
    const prisma = getPrisma();
    await prisma.participantProviderMapping.createMany({
      data: [
        { providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL', externalId: 'ext-rory', participantId: rory.participant.id, sportLeagueId: rory.participant.sportLeagueId },
        { providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL', externalId: 'ext-jordan', participantId: jordan.participant.id, sportLeagueId: jordan.participant.sportLeagueId },
      ],
    });
    const tick = (jordanToPar: number) => publishLinked({
      category: 'GOLF',
      externalEventId: event.externalId,
      rounds: [
        { participantExternalId: 'ext-rory', round: 1, strokes: 33, scoreToPar: -3, thru: 9, status: null },
        { participantExternalId: 'ext-jordan', round: 1, strokes: 36 + jordanToPar, scoreToPar: jordanToPar, thru: 9, status: null },
      ],
    }, { now: () => new Date(), ports: integrationAdapters(getAppPrisma()), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, domainEvents: testDomainEvents(), scoringFamilyForEvent, findings: integrationSyncFindings(), derivations: integrationEventDerivations() });
    const stamps = async (): Promise<Record<string, Array<string | undefined>>> => {
      const byEntry: Record<string, Array<string | undefined>> = {};
      for (const { sep } of [rory, jordan]) {
        const round = await onlyRoundOf(sep.id);
        const standing = await prisma.sportEventParticipantStanding.findUniqueOrThrow({ where: { sportEventParticipantId: sep.id } });
        byEntry[sep.id] = [round.updatedAt, standing.updatedAt].map((at) => at.toISOString());
      }
      return byEntry;
    };

    await tick(1);
    const afterFirst = await stamps();
    const repeated = await tick(1);

    expect(repeated.writeDiagnostics.summary).toMatchObject({ unchanged: 4, created: 0, updated: 0 });
    expect(await stamps()).toEqual(afterFirst);

    await tick(-5);
    const afterChange = await stamps();

    // Rory's scores did not move, so only his rank (on his standing) is rewritten.
    const [roundAt, standingAt] = afterFirst[rory.sep.id];
    expect(afterChange[rory.sep.id]).toEqual([roundAt, expect.any(String)]);
    expect(afterChange[rory.sep.id][1]).not.toBe(standingAt);
    expect(afterChange[jordan.sep.id].every((at, index) => at !== afterFirst[jordan.sep.id][index])).toBe(true);
    const standings = await prisma.sportEventParticipantStanding.findMany({ where: { sportEventParticipantId: { in: [rory.sep.id, jordan.sep.id] } } });
    expect(Object.fromEntries(standings.map((standing) => [standing.sportEventParticipantId, standing.displayPosition]))).toEqual({
      [jordan.sep.id]: '1',
      [rory.sep.id]: '2',
    });
  });
});

describe('Golf round scores — the results version boards read (#1466, #3114)', () => {
  const resultsVersion = async (sportEventId: string) => (await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { resultsVersion: true } })).resultsVersion;

  it('gives the event a new results version with the round and the standing an admin upload changes, and queues no leaderboard job', async () => {
    const { event, round1, rory } = await createField('ranks-carry');
    const before = await resultsVersion(event.id);

    await calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), integrationEventDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit }).applyRoundScores(event.id, round1.roundNumber, [row(rory.participant.id)]);

    await expect(resultsVersion(event.id)).resolves.toBe(before + 1);
    expect(await roundCount(rory.sep.id)).toBe(1);
  });

  it('gives the event a new results version with a live tick\'s rounds', async () => {
    const { event, rory } = await createField('live-rebuild');
    const prisma = getPrisma();
    await prisma.participantProviderMapping.create({ data: { providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL', externalId: 'ext-rory-live', participantId: rory.participant.id, sportLeagueId: rory.participant.sportLeagueId } });
    const before = await resultsVersion(event.id);

    await publishLinked({
      category: 'GOLF',
      externalEventId: event.externalId,
      rounds: [{ participantExternalId: 'ext-rory-live', round: 1, strokes: 33, scoreToPar: -3, thru: 9, status: null }],
    }, { now: () => new Date(), ports: integrationAdapters(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, domainEvents: testDomainEvents({ queue: integrationBackgroundJobs().queue }), scoringFamilyForEvent, findings: integrationSyncFindings(), derivations: integrationEventDerivations() });

    await expect(resultsVersion(event.id)).resolves.toBe(before + 1);
  });
});

describe('Golf round scores — a tournament the feed calls off (18.A)', () => {
  it('cancels its rounds, played or not, so its slot is CANCELLED, and its contest completes with no standings', async () => {
    const prisma = getPrisma();
    const { event } = await createField('called off', 2);
    const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `GCO${event.id.slice(0, 6).toUpperCase()}`, name: `Called Off League ${event.id}` } });
    const contest = await prisma.contest.create({
      data: { leagueId: league.id, ...(await contestOnEvents(prisma, [event.id])), name: 'Called Off Pool', status: 'ACTIVE', contestType: 'TIERED' },
    });

    await calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), integrationEventDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit })
      .persistRoundUpdatesForSportEvent(event.id, [], ProviderCode.BALLDONTLIE, { cancelled: true });
    // What the score publisher runs once the call-off's batch is written (#3111).
    await integrationEventDerivations().afterWrite([event.id], []);
    await drainBackgroundJobs();

    const matches = await prisma.sportEventRoundMatch.findMany({ where: { sportEventId: event.id }, select: { status: true } });
    expect(matches.map(({ status }) => status)).toEqual([MatchStatus.CANCELLED, MatchStatus.CANCELLED]);
    const slot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { seasonSlot: { select: { status: true } } } });
    expect(slot.seasonSlot.status).toBe(SeasonSlotStatus.CANCELLED);
    await expect(prisma.contest.findUniqueOrThrow({ where: { id: contest.id }, select: { status: true } })).resolves.toEqual({ status: ContestStatus.COMPLETED });
    await expect(prisma.contestEntryStanding.count({ where: { contestId: contest.id } })).resolves.toBe(0);
  });
  it('completes its slot on the round played when the feed calls it off after round 1, and its contest settles (#2384)', async () => {
    const prisma = getPrisma();
    const { event, round1, rory, jordan } = await createField('called off part-played', 2);
    const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `GCP${event.id.slice(0, 6).toUpperCase()}`, name: `Part Played League ${event.id}` } });
    const contest = await prisma.contest.create({
      data: { leagueId: league.id, ...(await contestOnEvents(prisma, [event.id])), name: 'Part Played Pool', status: 'ACTIVE', contestType: 'TIERED' },
    });
    // Its rules: the golfer's total to par, with a penalty for a round the golfer missed (#2384 settles on them).
    await prisma.contestConfiguration.create({
      data: {
        scoringConfigurationId: await newScoringConfigurationId(prisma, { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } }),
        contestId: contest.id,
        templateId: await contestTemplateId(prisma, contest.id),
        rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: 'TIERED', picksPerTier: 1, countedScores: 2 }),
      },
    });
    // One team's entry on both golfers.
    const owner = await createTestUser({ displayName: `Part Played Owner ${event.id.slice(0, 6)}` });
    const squad = await prisma.squad.create({ data: { leagueId: league.id, createdBy: owner.user.id, name: 'Part Played Team' } });
    const entry = await prisma.contestEntry.create({
      data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: 'Both golfers', slots: await entrySlotsCreate(prisma, contest.id, { status: 'SUBMITTED', submittedAt: new Date() }) },
    });
    await prisma.contestEntryPick.createMany({ data: [rory, jordan].map((golfer) => ({ entryId: entry.id, sportEventParticipantId: golfer.sep.id })) });
    const service = calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), integrationEventDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit });
    await service.applyRoundScores(event.id, round1.roundNumber, [row(rory.participant.id), row(jordan.participant.id, { strokes: 70, scoreToPar: -2 })]);

    await service.persistRoundUpdatesForSportEvent(event.id, [], ProviderCode.BALLDONTLIE, { cancelled: true });
    // What the score publisher runs once the call-off's batch is written (#3111).
    await integrationEventDerivations().afterWrite([event.id], []);
    await drainBackgroundJobs();

    const rounds = await prisma.sportEventRoundMatch.findMany({ where: { sportEventId: event.id }, select: { status: true, sportEventRound: { select: { roundNumber: true } } }, orderBy: { sportEventRound: { roundNumber: 'asc' } } });
    expect(rounds.map(({ status, sportEventRound }) => [sportEventRound.roundNumber, status])).toEqual([[1, MatchStatus.COMPLETED], [2, MatchStatus.CANCELLED]]);
    const slot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { feedFinalAt: true, seasonSlot: { select: { status: true } } } });
    expect(slot.feedFinalAt).toBeInstanceOf(Date);
    expect(slot.seasonSlot.status).toBe(SeasonSlotStatus.COMPLETED);
    await expect(prisma.contest.findUniqueOrThrow({ where: { id: contest.id }, select: { status: true } })).resolves.toEqual({ status: ContestStatus.COMPLETED });
    // Settled on what was played: each golfer's round 1 to par, -4 and -2. The called-off round 2 was played by nobody, so it counts for
    // nobody: the rule's unplayedRoundToPar (+8) is for a golfer who missed a round the field played, and does not apply.
    await expect(prisma.contestEntryStanding.findMany({ where: { contestId: contest.id }, select: { contestEntryId: true, totalScore: true, position: true } }))
      .resolves.toEqual([{ contestEntryId: entry.id, totalScore: -6, position: 1 }]);
  });

  it('charges no golfer for a round the feed called off part way through, and drops the strokes played in it from the contest and from the event\'s own standing (#3359, #3529)', async () => {
    const prisma = getPrisma();
    const { event, round1, rory, jordan } = await createField('called off mid-round', 2);
    const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `GCM${event.id.slice(0, 6).toUpperCase()}`, name: `Mid Round League ${event.id}` } });
    const contest = await prisma.contest.create({
      data: { leagueId: league.id, ...(await contestOnEvents(prisma, [event.id])), name: 'Mid Round Pool', status: 'ACTIVE', contestType: 'TIERED' },
    });
    await prisma.contestConfiguration.create({
      data: {
        scoringConfigurationId: await newScoringConfigurationId(prisma, { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } }),
        contestId: contest.id,
        templateId: await contestTemplateId(prisma, contest.id),
        rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: 'TIERED', picksPerTier: 1, countedScores: 2 }),
      },
    });
    const owner = await createTestUser({ displayName: `Mid Round Owner ${event.id.slice(0, 6)}` });
    const squad = await prisma.squad.create({ data: { leagueId: league.id, createdBy: owner.user.id, name: 'Mid Round Team' } });
    const entry = await prisma.contestEntry.create({
      data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: 'Both golfers', slots: await entrySlotsCreate(prisma, contest.id, { status: 'SUBMITTED', submittedAt: new Date() }) },
    });
    await prisma.contestEntryPick.createMany({ data: [rory, jordan].map((golfer) => ({ entryId: entry.id, sportEventParticipantId: golfer.sep.id })) });
    const service = calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), integrationEventDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit });
    await service.applyRoundScores(event.id, round1.roundNumber, [row(rory.participant.id), row(jordan.participant.id, { strokes: 70, scoreToPar: -2 })]);
    // Rory is nine holes into round 2 when play is called off; Jordan has not teed off in it.
    await service.applyRoundScores(event.id, 2, [row(rory.participant.id, { strokes: 34, scoreToPar: -2, thru: 9, status: null })]);

    await service.persistRoundUpdatesForSportEvent(event.id, [], ProviderCode.BALLDONTLIE, { cancelled: true });
    await integrationEventDerivations().afterWrite([event.id], []);
    await drainBackgroundJobs();

    const rounds = await prisma.sportEventRoundMatch.findMany({ where: { sportEventId: event.id }, select: { status: true, sportEventRound: { select: { roundNumber: true } } }, orderBy: { sportEventRound: { roundNumber: 'asc' } } });
    expect(rounds.map(({ status, sportEventRound }) => [sportEventRound.roundNumber, status])).toEqual([[1, MatchStatus.COMPLETED], [2, MatchStatus.CANCELLED]]);
    await expect(prisma.contest.findUniqueOrThrow({ where: { id: contest.id }, select: { status: true } })).resolves.toEqual({ status: ContestStatus.COMPLETED });
    // Settled on round 1 alone, -4 and -2: round 2 was called off, so neither Rory's nine holes in
    // it nor Jordan's missing it count, and nobody takes the unplayed round's +8.
    await expect(prisma.contestEntryStanding.findMany({ where: { contestId: contest.id }, select: { contestEntryId: true, totalScore: true, position: true } }))
      .resolves.toEqual([{ contestEntryId: entry.id, totalScore: -6, position: 1 }]);
    // The event's own standing stands on round 1 too: Rory's 34 strokes (-2) through nine holes of the
    // called-off round leave his total and to-par.
    await expect(prisma.sportEventParticipantStanding.findMany({
      where: { sportEventParticipantId: { in: [rory.sep.id, jordan.sep.id] } },
      select: { sportEventParticipantId: true, total: true, scoreToPar: true },
      orderBy: { scoreToPar: 'asc' },
    })).resolves.toEqual([
      { sportEventParticipantId: rory.sep.id, total: 68, scoreToPar: -4 },
      { sportEventParticipantId: jordan.sep.id, total: 70, scoreToPar: -2 },
    ]);
  });
});

describe('Golf round scores — a round changed after its slot completed (18.B)', () => {
  /** The event's one Season slot, moved to `status` as a slot whose play is over is. */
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

  it('stores a round corrected in a COMPLETED slot and raises RESULT_CHANGED_AFTER_SETTLEMENT for that slot', async () => {
    const { event, round1, rory, jordan } = await createField('corrected after settled');
    const service = calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), integrationEventDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit });
    await service.applyRoundScores(event.id, round1.roundNumber, [row(rory.participant.id), row(jordan.participant.id, { strokes: 70, scoreToPar: -2 })]);
    const seasonSlotId = await slotOf(event.id, SeasonSlotStatus.COMPLETED);

    await service.updateRoundScore(event.id, round1.roundNumber, rory.sep.id, { strokes: 69, scoreToPar: -3 }, TEST_DATA_SOURCE);

    expect(await onlyRoundOf(rory.sep.id)).toMatchObject({ score: 69, scoreToPar: -3 });
    await expect(raisedFindings(event.id)).resolves.toEqual([{ status: ProviderSyncFindingStatus.OPEN, severity: ProviderSyncFindingSeverity.WARNING, seasonSlotId }]);
  });

  it('raises nothing when a COMPLETED slot\'s rounds are sent again unchanged, or a round is corrected while its slot is still being played', async () => {
    const { event, round1, rory, jordan } = await createField('unchanged after settled');
    const service = calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), integrationEventDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit });
    const rows = [row(rory.participant.id), row(jordan.participant.id, { strokes: 70, scoreToPar: -2 })];
    await service.applyRoundScores(event.id, round1.roundNumber, rows);
    await service.updateRoundScore(event.id, round1.roundNumber, rory.sep.id, { strokes: 69, scoreToPar: -3 }, TEST_DATA_SOURCE);
    await slotOf(event.id, SeasonSlotStatus.COMPLETED);

    await service.updateRoundScore(event.id, round1.roundNumber, rory.sep.id, { strokes: 69, scoreToPar: -3 }, TEST_DATA_SOURCE);

    await expect(raisedFindings(event.id)).resolves.toEqual([]);
  });
});

/** The statements the live-score publish's read of its event takes: one, its relations joined (#3786). */
const LIVE_SCORE_TARGET_STATEMENTS = 1;

describe('SportEventRepository', () => {
  describe('findLiveScoreTarget', () => {
    it('reads the event\'s status, end, league, sport and scoring family, its slots\' kinds and match formats (#3278), its fed field, then SEATS once its competition is seats-fed, whether it holds a Game not decided (#3786), and null for an unknown event, in one statement', async () => {
      const prisma = getPrisma();
      const { event } = await createField('Live Score Target');
      const sportEvents = integrationAdapters().sportEvents;
      const { sportLeagueSeason } = await prisma.sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { sportLeagueSeason: { select: { sportLeagueId: true } } } });

      const { result: target, statements } = await recordStatements(() => sportEvents.findLiveScoreTarget(event.id));
      expect(target).toEqual({
        id: event.id,
        status: SportEventStatus.IN_PROGRESS,
        endsBy: null,
        syncCorrectionHours: null,
        sportLeagueId: sportLeagueSeason.sportLeagueId,
        sport: Sport.GOLF,
        scoringFamily: ScoringFamily.STROKE_PLAY,
        fieldSource: CompetitionFieldSource.FEED,
        slotDefinitions: [{ slotKind: SlotKind.TOURNAMENT, matchFormat: MatchFormat.FIELD }],
        holdsUndecidedGame: false,
      });
      // The relations are joined (#3786): the slots' kinds and the undecided Games' count add no statement.
      expect(statements.length).toBe(LIVE_SCORE_TARGET_STATEMENTS);

      const { slots: [slot] } = await prisma.sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { slots: { select: { seasonSlot: { select: { definition: { select: { competition: { select: { id: true, fieldSource: true } } } } } } } } } });
      const { competition } = expectDefined(slot).seasonSlot.definition;
      await prisma.sportLeagueCompetition.update({ where: { id: competition.id }, data: { fieldSource: CompetitionFieldSource.SEATS } });
      try {
        await expect(sportEvents.findLiveScoreTarget(event.id)).resolves.toMatchObject({ fieldSource: CompetitionFieldSource.SEATS });
      } finally {
        await prisma.sportLeagueCompetition.update({ where: { id: competition.id }, data: { fieldSource: competition.fieldSource } });
      }
      await expect(sportEvents.findLiveScoreTarget(randomUUID())).resolves.toBeNull();
    });
  });
});
