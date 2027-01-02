/**
 * The sync tick's reads and writes against real Postgres (#2009): the slots each synced league
 * plays next, the linked events whose Games are due or in play, each subject's latest job, and the
 * tick's one write, at a fixed few statements however many leagues and events there are. No mocks.
 */
import { balldontlieTestProvider } from '../../support/balldontlie-provider-rows';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { SyncedLeagueRef } from '@poolmaster/shared/db';
import { JobSchedule, JobStartedAs, BackgroundJobStatus, BackgroundJobType, ContestStatus, JobErrorType, ContestType, fieldWindowEventIds, JobTrigger, MatchStatus, OVERDUE_AFTER_MS, POSTPONED_NO_DATE_AFTER_MS, ProviderCode, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncFindingStatus, ProviderSyncKind, scoresDueSince, MATCH_INITIAL_STATUS, SeasonScheduleState, SeasonSlotStatus, Sport, SportEventStatus, SyncSeasonState, syncSeasonStateOf, StartPrecision } from '@poolmaster/shared/domain';
import { dayOnlyGamesDueInLeagues, dayOnlyGamesDueOnEvents } from '../../../packages/core-api/src/adapters/prisma-game-in-play';
import { expectDefined } from '../../support/expect-defined';
import { createGames, createMatches, moveMatchStatus } from '../../../packages/core-api/src/adapters/match-status';
import { syncGameMoved, syncGameStatus } from '../../support/feed-game-writes';
import { FEED_SOURCE } from '../../support/fed-facts';
import { adaptersOver, seedUnit } from '../../support/adapters-over';
import { ProviderSyncFindingService } from '../../../packages/core-api/src/modules/ingestion/findings/provider-sync-finding-service';
import { testDomainEvents, testJobQueue } from '../../support/domain-events';
import { failedJob, systemJobRequests } from '../../support/failed-jobs';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import { SyncTick, type NotifiedProviderCadence } from '../../../packages/core-api/src/modules/ingestion/sync-tick';
import { EventSyncOf } from '../../../packages/core-api/src/modules/ingestion/event-sync-job-requests';
import { ProviderFindingsCheck } from '../../../packages/core-api/src/modules/ingestion/findings/provider-findings-check';
import { CheckProviderFindingsJobPayloadSchema } from '../../../packages/core-api/src/modules/ingestion/findings/provider-findings-job';
import { DISCARD_BACKGROUND_JOB, type BackgroundJobAnswer } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { INGESTION_SCHEDULE_SETTINGS } from '../../../packages/core-api/src/modules/platform/ingestion-config-service';
import { asJobUnit, asWriteRoute, cleanupTestData, createTestUser, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationAdapters, integrationOverrideOffers, integrationParticipantService, integrationOwners } from '../helpers';
import { findUnindexedScans } from '../index-check';
import { expectSameStatementCount } from '../query-scaling';
import { expectAtMostStatements, recordStatements } from '../statement-log';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { linkedProviderEvent } from '../../support/event-edition';
import { fakeSportDataProvider, registryWith } from '../../support/fake-sport-data-provider';
import { heldHere } from '../../support/job-locks';
import { asTestLaidJob, testCurrentJobStart } from '../../support/in-memory-background-jobs';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { syncLeagueTo } from '../../support/league-sync';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { createContestRow } from '../../support/contest-rows';
import { playerPickTemplate } from '../../support/player-pick-template';
import { ensureChampionshipYears } from '../../support/championship-years';
import { mapGameAtProvider } from '../../support/game-provider-mappings';
import { inParts, inPartsStoppedAfter } from '../../support/fetch-then-write';
import { whileTableRefuses } from '../refused-writes';
import { PermanentBackgroundJobError } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import { PrismaUnitOfWork } from '../../../packages/core-api/src/adapters/prisma-unit-of-work';
import { dateSyncedSlot, linkUndatedSyncedSlot } from '../../support/test-slots';
import { setEventSlotsStatusByHand, setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { runnableSweep } from '../../support/runnable-sweep';
import { timedPrecisionOf } from '../../support/timed-starts';
import { providerRowsReading } from '../../support/provider-rows-reading';
import { JOB_UNIT_OF_WORK, TEST_TUNING } from '../../support/system-config';
import { syncFindingActionDefinitions, syncFindingKindDefinitions } from '../../support/sync-finding-definitions';
import { scheduleDoorOf } from '../../support/job-schedule-doors';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTickData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTickData());

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
/** Every provider league's typical game length in these tests. */
const TYPICAL_GAME_MINUTES = 180;
/** Every provider league's stat correction window in these tests, in hours. */
const STAT_CORRECTION_HOURS = 48;
const NOW = new Date('2027-05-01T18:00:00.000Z');
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

/** The provider leagues these tests wrote, taken away after each test. */
const madeProviderLeagueIds: string[] = [];

/**
 * An active golf league synced from a BALLDONTLIE provider league of its own, as the tick names it.
 * The provider league is written to the database here, after the app started, as another task's
 * `createProviderLeague` would: the tick and the check read its pace with the league (#3384). Its
 * quiet window is a whole day unless a test gives one, so nothing in these tests is quiet by
 * accident.
 */
async function syncedLeague({ quietAfterMinutes = 24 * 60, webhookEventSet = 'GOLF_ROUNDS', statCorrectionHours = STAT_CORRECTION_HOURS }: { quietAfterMinutes?: number; webhookEventSet?: 'GOLF_ROUNDS' | 'NONE'; statCorrectionHours?: number } = {}): Promise<SyncedLeagueRef> {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.GOLF }, create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) }, update: {} });
  const league = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Tick Tour ${randomUUID().slice(0, 8)}`, isActive: true },
  });
  const code = `tick-${randomUUID().slice(0, 8)}`;
  const providerLeague = await prisma.providerLeague.create({
    data: {
      provider: { connect: { code: ProviderCode.BALLDONTLIE } }, code, name: `Tick ${code}`, sport: { connect: { sport: Sport.GOLF } },
      webhookEventSet, playoffSeeds: 'NOT_SENT', quietAfterMinutes, typicalGameMinutes: TYPICAL_GAME_MINUTES, statCorrectionHours,
    },
  });
  madeProviderLeagueIds.push(providerLeague.id);
  const sportLeagueProviderMappingId = await syncLeagueTo(prisma, league.id, code);
  return { sportLeagueId: league.id, sportLeagueProviderMappingId };
}

/** BALLDONTLIE's `hasPlayerStats` as its migration left it, put back after each test that sets it. */
let providerHadPlayerStats: boolean | null = null;

/** Gives BALLDONTLIE's row a plan with player stats, until this test's clean-up. */
async function withProviderPlayerStats(): Promise<void> {
  const prisma = getPrisma();
  providerHadPlayerStats ??= (await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { hasPlayerStats: true } })).hasPlayerStats;
  await prisma.provider.update({ where: { code: ProviderCode.BALLDONTLIE }, data: { hasPlayerStats: true } });
}

/**
 * Takes away the test data, then the provider leagues it was synced from, and puts back the
 * shared BALLDONTLIE row's flag a test set: the row is seeded by migration and every suite reads it.
 */
async function cleanupTickData(): Promise<void> {
  await cleanupTestData();
  const prisma = getPrisma();
  await prisma.providerLeague.deleteMany({ where: { id: { in: madeProviderLeagueIds.splice(0) } } });
  if (providerHadPlayerStats !== null) {
    await prisma.provider.update({ where: { code: ProviderCode.BALLDONTLIE }, data: { hasPlayerStats: providerHadPlayerStats } });
    providerHadPlayerStats = null;
  }
}

/** An event of the league linked to the provider, its one synced slot starting at `startsAt` and ending at `endsAt` (at its one kickoff by default). */
async function linkedEventStarting(league: SyncedLeagueRef, startsAt: Date, endsAt: Date | null = null) {
  const prisma = getPrisma();
  const event = await linkedProviderEvent(prisma, {
    providerCode: ProviderCode.BALLDONTLIE, externalId: `tick-${randomUUID()}`, name: 'Tick Open', startDate: startsAt, sportLeagueId: league.sportLeagueId,
  });
  const slot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { id: true, sportLeagueSeasonCompetitionSlotId: true } });
  // The sync dates both ends from the slot's kickoffs: with no end given, it ends at its one kickoff.
  await dateSyncedSlot(prisma, slot.sportLeagueSeasonCompetitionSlotId, { startsAt, endsAt: endsAt ?? startsAt });
  return { ...event, sportEventSlotId: slot.id };
}

/**
 * A Game of the event's first round, in the status and at the start given: its Match and Game
 * created as the feed's Game sync creates them (unplayed), then moved to the status and last
 * heard from as the score sync records them. Game 1's kickoff is its Match's (`gameKickoffOf`), so
 * the start goes on the Match, sent with its time unless `precision` says a day only. Game 1's own
 * column holds the same start unless `ownScheduledDate` gives another: a seated bracket's later
 * round leaves it null, and a moved kickoff leaves it stale (#2947).
 */
async function gameOf(event: { id: string; sportEventSlotId: string }, game: { status: MatchStatus; scheduledDate: Date | null; precision?: StartPrecision; ownScheduledDate?: Date | null; lastProviderNotificationAt?: Date | null }) {
  const prisma = getPrisma();
  const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId: event.id, roundNumber: 1 }, select: { id: true } });
  const matchNumber = await prisma.sportEventRoundMatch.count({ where: { sportEventId: event.id } }) + 1;
  const matchId = randomUUID();
  const gameId = randomUUID();
  const precisionOf = (start: Date | null) => (start === null ? null : game.precision ?? timedPrecisionOf(start));
  const ownScheduledDate = game.ownScheduledDate === undefined ? game.scheduledDate : game.ownScheduledDate;
  // The Match and its Game 1 land together, as the field sync's bracket write lands them (#3697).
  await asWriteRoute(async () => {
    await createMatches(getAppPrisma(), [{
      id: matchId, sportEventId: event.id, sportEventRoundId: round.id, matchNumber, status: MATCH_INITIAL_STATUS,
      scheduledDate: game.scheduledDate, scheduledDatePrecision: precisionOf(game.scheduledDate),
    }]);
    await createGames(getAppPrisma(), [{
      id: gameId, sportEventId: event.id, sportEventRoundMatchId: matchId, sportEventSlotId: event.sportEventSlotId, gameNumber: 1, status: MATCH_INITIAL_STATUS,
      scheduledDate: ownScheduledDate, scheduledDatePrecision: precisionOf(ownScheduledDate),
    }]);
  });
  const feedGame = { id: gameId, sportEventId: event.id, sportEventRoundMatchId: matchId };
  if (game.status !== MATCH_INITIAL_STATUS) await syncGameStatus(prisma, feedGame, game.status);
  const notifiedAt = game.lastProviderNotificationAt;
  if (notifiedAt) await seedUnit(prisma, async () => adaptersOver(prisma).sportEventRoundMatchGames.recordProviderNotification([gameId], notifiedAt));
  return prisma.sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: gameId } });
}

describe("whether each synced league is in season", () => {
  it("reads each named league's Seasons that have not ended, one under way and one ahead, leaving out one that ended and another league's", async () => {
    const league = await syncedLeague();
    const other = await syncedLeague();
    const prisma = getPrisma();
    const season = (sportLeagueId: string, championshipYear: number, startsAt: Date, endsAt: Date) => prisma.sportLeagueSeason.create({
      data: { sportLeagueId, name: String(championshipYear), championshipYear, startsAt, endsAt },
    });
    await ensureChampionshipYears(prisma, [2091, 2092, 2093]);
    await season(league.sportLeagueId, 2091, at(-400 * 24 * HOUR), at(-30 * 24 * HOUR));
    const underWay = await season(league.sportLeagueId, 2092, at(-24 * HOUR), at(90 * 24 * HOUR));
    const ahead = await season(league.sportLeagueId, 2093, at(200 * 24 * HOUR), at(300 * 24 * HOUR));
    await season(other.sportLeagueId, 2092, at(-24 * HOUR), at(90 * 24 * HOUR));

    const spans = await integrationAdapters().syncDueWork.findSeasonSpans({ leagues: [league], now: NOW });

    expect(spans.every((span) => span.sportLeagueId === league.sportLeagueId && span.endsAt >= NOW)).toBe(true);
    expect(spans).toEqual(expect.arrayContaining([
      { sportLeagueId: league.sportLeagueId, startsAt: underWay.startsAt, endsAt: underWay.endsAt },
      { sportLeagueId: league.sportLeagueId, startsAt: ahead.startsAt, endsAt: ahead.endsAt },
    ]));
    expect(syncSeasonStateOf(spans, NOW, 0)).toBe(SyncSeasonState.IN_SEASON);
  });
});

describe('the slots each synced league plays next', () => {
  it("names the events of the league's earliest unstarted synced slot, judged by its start, one found by its slots with no id of its own among them: not a started slot, a later one or a test slot", async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    const started = await linkedEventStarting(league, at(-HOUR));
    const next = await linkedEventStarting(league, at(24 * HOUR));
    // A Season slate's event, found by its slots, holds no provider id of its own and is still synced.
    const slotFound = await linkedEventStarting(league, at(24 * HOUR));
    await prisma.sportEventProviderMapping.deleteMany({ where: { sportEventId: slotFound.id } });
    const later = await linkedEventStarting(league, at(7 * 24 * HOUR));
    // A test slot starting sooner.
    const testSlotEvent = await linkedEventStarting(league, at(2 * HOUR));
    await prisma.sportLeagueSeasonCompetitionSlot.updateMany({ where: { eventSlot: { sportEventId: testSlotEvent.id } }, data: { isTestData: true, label: 'a test slot' } });

    const slots = await integrationAdapters().syncDueWork.findNextSlots({ leagues: [league], now: NOW });

    expect(new Set(fieldWindowEventIds(slots, NOW))).toEqual(new Set([next.id, slotFound.id]));
    expect(slots.map((slot) => slot.sportEventId)).toEqual(expect.not.arrayContaining([started.id, later.id, testSlotEvent.id]));
  });

  it('skips a cancelled slot starting sooner and names the events of the next slot still to be played (#2977)', async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    const cancelled = await linkedEventStarting(league, at(2 * HOUR));
    // A root admin calls the slot off.
    await setSlotStatusByHand(prisma, [await seasonSlotOf(cancelled)], SeasonSlotStatus.CANCELLED, (await createTestUser({ isRootAdmin: true })).user.id);
    const next = await linkedEventStarting(league, at(24 * HOUR));

    const slots = await integrationAdapters().syncDueWork.findNextSlots({ leagues: [league], now: NOW });

    expect(slots.map((slot) => slot.sportEventId)).toEqual([next.id]);
  });

  it("passes over a slot whose start came as a day only once its day has begun in its league's time zone, though its play has not started, and names the next slot still to come (#3097)", async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    await prisma.sportLeague.update({ where: { id: league.sportLeagueId }, data: { timeZone: 'America/New_York' } });
    const today = await linkedEventStarting(league, at(-3 * HOUR), at(2 * 24 * HOUR));
    await dateSyncedSlot(prisma, await seasonSlotOf(today), { startsAt: new Date('2027-05-01T00:00:00Z'), startsAtPrecision: StartPrecision.DATE, endsAt: at(2 * 24 * HOUR) });
    const next = await linkedEventStarting(league, at(24 * HOUR));

    const slots = await integrationAdapters().syncDueWork.findNextSlots({ leagues: [league], now: NOW });

    expect(slots.map((slot) => slot.sportEventId)).toEqual([next.id]);
  });

  it("names a slot whose start came as a day only as the next one between 00:00 UTC and its day's local midnight, while its stored day has passed but its day has not begun in its league's time zone (#3097)", async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    await prisma.sportLeague.update({ where: { id: league.sportLeagueId }, data: { timeZone: 'America/New_York' } });
    const tomorrow = await linkedEventStarting(league, at(6 * HOUR), at(2 * 24 * HOUR));
    await dateSyncedSlot(prisma, await seasonSlotOf(tomorrow), { startsAt: new Date('2027-05-02T00:00:00Z'), startsAtPrecision: StartPrecision.DATE, endsAt: at(2 * 24 * HOUR) });
    await linkedEventStarting(league, at(3 * 24 * HOUR));

    // 02:00 UTC on 2 May: New York's 2 May begins at 04:00 UTC.
    const slots = await integrationAdapters().syncDueWork.findNextSlots({ leagues: [league], now: new Date('2027-05-02T02:00:00Z') });

    expect(slots.map((slot) => slot.sportEventId)).toEqual([tomorrow.id]);
  });

  it("names a timed slot at 02:00 UTC as next ahead of a New York slot whose start came as that day only, since the day-only slot is due at its local midnight, not at its stored 00:00 UTC (#3537)", async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    await prisma.sportLeague.update({ where: { id: league.sportLeagueId }, data: { timeZone: 'America/New_York' } });
    const dayOnly = await linkedEventStarting(league, new Date('2027-05-03T16:00:00Z'), at(3 * 24 * HOUR));
    await dateSyncedSlot(prisma, await seasonSlotOf(dayOnly), { startsAt: new Date('2027-05-03T00:00:00Z'), startsAtPrecision: StartPrecision.DATE, endsAt: at(3 * 24 * HOUR) });
    const timed = await linkedEventStarting(league, new Date('2027-05-03T02:00:00Z'));

    const { result: slots, statements } = await recordStatements(() => integrationAdapters().syncDueWork.findNextSlots({ leagues: [league], now: NOW }));

    expect(slots.map((slot) => slot.sportEventId)).toEqual([timed.id]);
    // The day-only slots near now, each league's earliest start of each precision, then those slots
    // joined to their league's time zone, then the event on each: four, however many leagues and slots.
    expectAtMostStatements(statements, 4);
  });

  it("names a New York day-only slot as next when its local midnight comes before the next timed slot, though its stored 00:00 UTC is later than nothing else (#3537)", async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    await prisma.sportLeague.update({ where: { id: league.sportLeagueId }, data: { timeZone: 'America/New_York' } });
    const dayOnly = await linkedEventStarting(league, new Date('2027-05-03T16:00:00Z'), at(3 * 24 * HOUR));
    await dateSyncedSlot(prisma, await seasonSlotOf(dayOnly), { startsAt: new Date('2027-05-03T00:00:00Z'), startsAtPrecision: StartPrecision.DATE, endsAt: at(3 * 24 * HOUR) });
    await linkedEventStarting(league, new Date('2027-05-03T06:00:00Z'));

    const slots = await integrationAdapters().syncDueWork.findNextSlots({ leagues: [league], now: NOW });

    expect(slots.map((slot) => slot.sportEventId)).toEqual([dayOnly.id]);
  });

  it('names a slot the feed calls under way before its posted start as the next one, since it has not started (#3010)', async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    const feedEarly = await linkedEventStarting(league, at(2 * HOUR));
    // The slot is called under way early (here by a root admin's move); the reader must go by its posted start.
    await setSlotStatusByHand(prisma, [await seasonSlotOf(feedEarly)], SeasonSlotStatus.IN_PROGRESS, (await createTestUser({ isRootAdmin: true })).user.id);
    await linkedEventStarting(league, at(24 * HOUR));

    const slots = await integrationAdapters().syncDueWork.findNextSlots({ leagues: [league], now: NOW });

    expect(slots.map((slot) => slot.sportEventId)).toEqual([feedEarly.id]);
  });

  it('reads no slot of a league the tick did not name', async () => {
    const league = await syncedLeague();
    const other = await syncedLeague();
    await linkedEventStarting(other, at(HOUR));

    await expect(integrationAdapters().syncDueWork.findNextSlots({ leagues: [league], now: NOW })).resolves.toEqual([]);
  });
});

/**
 * A real Season slot no event plays, beside the event's own in its Season and competition, ending
 * at `endsAt`: as the import leaves one whose provider event had started when the league was synced.
 */
async function slotNoEventPlays(event: { sportEventSlotId: string }, endsAt: Date | null, { isTestData = false, dayOnlyEnd = false }: { isTestData?: boolean; dayOnlyEnd?: boolean } = {}): Promise<string> {
  const prisma = getPrisma();
  const row = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({
    where: { id: await seasonSlotOf(event) },
    select: { sportLeagueId: true, sportLeagueSeasonId: true, sportLeagueSeasonCompetitionId: true, sportLeagueCompetitionSlotId: true, seriesFormat: true, seriesGames: true, pairing: true },
  });
  const definition = await prisma.sportLeagueCompetitionSlot.findUniqueOrThrow({
    where: { id: row.sportLeagueCompetitionSlotId },
    select: { sportLeagueId: true, sportLeagueCompetitionId: true, slotKind: true, awardsTrophy: true, squaresEligible: true, isNeutralSite: true, seriesFormat: true, seriesGames: true, pairing: true, matchFormat: true, canEndTied: true },
  });
  const { id: definitionId } = await prisma.sportLeagueCompetitionSlot.create({ data: { ...definition, key: `UNPLAYED_${randomUUID().replaceAll('-', '_').toUpperCase()}` }, select: { id: true } });
  const { id } = await prisma.sportLeagueSeasonCompetitionSlot.create({
    data: { ...row, sportLeagueCompetitionSlotId: definitionId, isTestData, ...(isTestData && { label: `Unplayed ${randomUUID().slice(0, 8)}` }), startsAt: endsAt, startsAtPrecision: endsAt === null ? null : StartPrecision.DATE_TIME, endsAt, endsAtPrecision: endsAt === null ? null : dayOnlyEnd ? StartPrecision.DATE : StartPrecision.DATE_TIME },
    select: { id: true },
  });
  return id;
}

describe('SyncDueWorkReader.findSeasonsWithNoSlotToStart (#2644)', () => {
  const read = (leagues: SyncedLeagueRef[]) => integrationAdapters().syncDueWork.findSeasonsWithNoSlotToStart({ leagues });
  /** A league whose one event's slot is in `status`, its Season's schedule as `scheduleState` says. */
  async function leagueWithSlot(status: SeasonSlotStatus, scheduleState: 'INCOMPLETE' | 'COMPLETE' | null = null) {
    const prisma = getPrisma();
    const league = await syncedLeague();
    const event = await linkedEventStarting(league, at(-5 * 24 * HOUR), at(-4 * 24 * HOUR));
    if (status !== SeasonSlotStatus.SCHEDULED) await setEventSlotsStatusByHand(prisma, event.id, status, (await createTestUser({ isRootAdmin: true })).user.id);
    await prisma.sportLeagueSeason.update({ where: { id: event.sportLeagueSeasonId }, data: { scheduleState } });
    return { league, event, sportLeagueSeasonId: event.sportLeagueSeasonId };
  }

  it('answers each Season not stated complete whose real slots an event plays have none left to start, once, though a test slot is still to start, leaving out one with a real slot still scheduled, one stated complete, one whose only slot an event plays is a test slot and another league\'s', async () => {
    const prisma = getPrisma();
    const finished = await leagueWithSlot(SeasonSlotStatus.COMPLETED);
    // A test slot still to start never holds the Season's schedule back.
    const testSlotEvent = await linkedEventStarting(finished.league, at(-4 * 24 * HOUR), at(-3 * 24 * HOUR));
    await prisma.sportLeagueSeasonCompetitionSlot.updateMany({ where: { eventSlot: { sportEventId: testSlotEvent.id } }, data: { isTestData: true, label: 'a test slot' } });
    // A Season with no real slot an event plays has nothing to measure its schedule by.
    const testSlotsOnly = await leagueWithSlot(SeasonSlotStatus.COMPLETED);
    await prisma.sportLeagueSeasonCompetitionSlot.updateMany({ where: { eventSlot: { sportEventId: testSlotsOnly.event.id } }, data: { isTestData: true, label: 'a test slot' } });
    const feedSaysIncomplete = await leagueWithSlot(SeasonSlotStatus.CANCELLED, 'INCOMPLETE');
    const stillToStart = await leagueWithSlot(SeasonSlotStatus.SCHEDULED);
    const stated = await leagueWithSlot(SeasonSlotStatus.COMPLETED, 'COMPLETE');
    const other = await leagueWithSlot(SeasonSlotStatus.COMPLETED);
    // A slot no event plays is not what the schedule is measured by, so a scheduled one holds nothing back.
    await slotNoEventPlays(finished.event, at(24 * HOUR));

    const held = await read([finished.league, feedSaysIncomplete.league, stillToStart.league, stated.league, testSlotsOnly.league]);

    expect(new Set(held)).toEqual(new Set([
      { sportLeagueId: finished.league.sportLeagueId, sportLeagueSeasonId: finished.sportLeagueSeasonId },
      { sportLeagueId: feedSaysIncomplete.league.sportLeagueId, sportLeagueSeasonId: feedSaysIncomplete.sportLeagueSeasonId },
    ].map((season) => expect.objectContaining(season))));
    expect(held).toHaveLength(2);
    expect(held.map((season) => season.sportLeagueId)).not.toContain(other.league.sportLeagueId);
  });

  it('reads nothing for no leagues, and reads in the same statements however many leagues and Seasons', async () => {
    await expect(read([])).resolves.toEqual([]);
    await expectSameStatementCount({
      seed: async (leagues) => Promise.all(Array.from({ length: leagues }, async () => (await leagueWithSlot(SeasonSlotStatus.COMPLETED)).league)),
      call: read,
      rowsShown: (held) => held.length,
    });
  });
});

describe('SyncDueWorkReader.findSlotsNoEventPlays (#2644)', () => {
  const read = (leagues: SyncedLeagueRef[]) => integrationAdapters().syncDueWork.findSlotsNoEventPlays({ leagues, now: NOW });

  it('answers each real scheduled slot no event plays whose fed end has passed, leaving out one ending later, one whose end came as today\'s date only (over at the end of its league\'s local day, #3570), an undated one, a test slot, one an event plays, one a root admin finished, one an active contest covers (SLOT_HAS_NO_GAMES says that) and another league\'s', async () => {
    const prisma = getPrisma();
    const league = await syncedLeague();
    const other = await syncedLeague();
    const played = await linkedEventStarting(league, at(-5 * 24 * HOUR), at(-4 * 24 * HOUR));
    const ended = await slotNoEventPlays(played, at(-HOUR));
    await slotNoEventPlays(played, at(HOUR));
    await slotNoEventPlays(played, new Date('2027-05-01T00:00:00Z'), { dayOnlyEnd: true });
    await slotNoEventPlays(played, null);
    await slotNoEventPlays(played, at(-HOUR), { isTestData: true });
    const finished = await slotNoEventPlays(played, at(-HOUR));
    await setSlotStatusByHand(prisma, [finished], SeasonSlotStatus.CANCELLED, (await createTestUser({ isRootAdmin: true })).user.id);
    await slotNoEventPlays(await linkedEventStarting(other, at(-5 * 24 * HOUR), at(-4 * 24 * HOUR)), at(-HOUR));
    const covered = await slotNoEventPlays(played, at(-HOUR));
    const contest = await contestOver([played.id]);
    await prisma.contestSeasonSlot.create({ data: { contestId: contest.id, sportLeagueSeasonId: played.sportLeagueSeasonId, sportLeagueSeasonCompetitionSlotId: covered } });

    await expect(read([league])).resolves.toEqual([{ sportLeagueId: league.sportLeagueId, seasonSlotId: ended, endsAt: at(-HOUR) }]);
  });

  it('answers an undated slot no event plays only once its Season\'s schedule is stated complete and every real slot an event plays has finished, and never an undated test slot or covered slot (#3505)', async () => {
    const prisma = getPrisma();
    const admin = (await createTestUser({ isRootAdmin: true })).user.id;
    const league = await syncedLeague();
    const played = await linkedEventStarting(league, at(-5 * 24 * HOUR), at(-4 * 24 * HOUR));
    const undated = await slotNoEventPlays(played, null);
    await slotNoEventPlays(played, null, { isTestData: true });
    const covered = await slotNoEventPlays(played, null);
    const contest = await contestOver([played.id]);
    await prisma.contestSeasonSlot.create({ data: { contestId: contest.id, sportLeagueSeasonId: played.sportLeagueSeasonId, sportLeagueSeasonCompetitionSlotId: covered } });
    const stateSchedule = (scheduleState: SeasonScheduleState | null) => prisma.sportLeagueSeason.update({ where: { id: played.sportLeagueSeasonId }, data: { scheduleState } });

    // The played slot still to finish: an event may still be listed, whatever the Season says.
    await stateSchedule(SeasonScheduleState.COMPLETE);
    await expect(read([league])).resolves.toEqual([]);

    await setEventSlotsStatusByHand(prisma, played.id, SeasonSlotStatus.COMPLETED, admin);
    await stateSchedule(SeasonScheduleState.INCOMPLETE);
    await expect(read([league])).resolves.toEqual([]);
    await stateSchedule(null);
    await expect(read([league])).resolves.toEqual([]);

    await stateSchedule(SeasonScheduleState.COMPLETE);
    await expect(read([league])).resolves.toEqual([{ sportLeagueId: league.sportLeagueId, seasonSlotId: undated, endsAt: null }]);
  });

  it('reads nothing for no leagues, and reads in the same statements however many leagues and slots', async () => {
    await expect(read([])).resolves.toEqual([]);
    await expectSameStatementCount({
      seed: async (leagues) => Promise.all(Array.from({ length: leagues }, async () => {
        const league = await syncedLeague();
        await slotNoEventPlays(await linkedEventStarting(league, at(-5 * 24 * HOUR), at(-4 * 24 * HOUR)), at(-HOUR));
        return league;
      })),
      call: read,
      rowsShown: (held) => held.length,
    });
  });
});

describe('SyncDueWorkReader.findLeaguesWithSlotInProgress (#3385)', () => {
  const read = (leagues: SyncedLeagueRef[]) => integrationAdapters().syncDueWork.findLeaguesWithSlotInProgress({ leagues, now: NOW });

  it('answers each league once, from the earliest start of its slots in progress, leaving out a slot not started, one ended, one completed, a test slot and another league\'s', async () => {
    const prisma = getPrisma();
    const league = await syncedLeague();
    const other = await syncedLeague();
    await linkedEventStarting(league, at(-3 * HOUR), at(2 * 24 * HOUR));
    await linkedEventStarting(league, at(-1 * HOUR), at(1 * 24 * HOUR));
    await linkedEventStarting(league, at(1 * HOUR), at(2 * 24 * HOUR));
    await linkedEventStarting(league, at(-5 * 24 * HOUR), at(-4 * 24 * HOUR));
    const completed = await linkedEventStarting(league, at(-6 * HOUR), at(1 * 24 * HOUR));
    await setEventSlotsStatusByHand(prisma, completed.id, SeasonSlotStatus.COMPLETED, (await createTestUser({ isRootAdmin: true })).user.id);
    const testSlot = await linkedEventStarting(league, at(-9 * HOUR), at(1 * 24 * HOUR));
    await prisma.sportLeagueSeasonCompetitionSlot.updateMany({ where: { eventSlot: { sportEventId: testSlot.id } }, data: { isTestData: true, label: 'a test slot' } });
    await linkedEventStarting(other, at(-8 * HOUR), at(1 * 24 * HOUR));

    const { result, statements } = await recordStatements(() => read([league]));

    expect(result).toEqual([{ sportLeagueId: league.sportLeagueId, inProgressSince: at(-3 * HOUR) }]);
    // The day-only starts and the day-only ends near now, then the slots in progress with their leagues' time zones (season, league).
    expectAtMostStatements(statements, 5);
  });

  it("counts a slot whose start came as a day only from its day's local midnight in its league's time zone, though its status is still scheduled, and not one whose day has not begun there (#3097)", async () => {
    const prisma = getPrisma();
    const dayOnlyLeague = async (timeZone: string, day: string) => {
      const league = await syncedLeague();
      await prisma.sportLeague.update({ where: { id: league.sportLeagueId }, data: { timeZone } });
      const tournament = await linkedEventStarting(league, at(-3 * HOUR), at(2 * 24 * HOUR));
      await dateSyncedSlot(prisma, await seasonSlotOf(tournament), { startsAt: new Date(`${day}T00:00:00Z`), startsAtPrecision: StartPrecision.DATE, endsAt: at(2 * 24 * HOUR) });
      return league;
    };
    // At 18:00 UTC on 1 May: New York's 1 May began at 04:00 UTC, Tokyo's 2 May at 15:00 UTC, New York's 2 May is still to come.
    const newYork = await dayOnlyLeague('America/New_York', '2027-05-01');
    const tokyo = await dayOnlyLeague('Asia/Tokyo', '2027-05-02');
    const notYet = await dayOnlyLeague('America/New_York', '2027-05-02');

    const inProgress = await read([newYork, tokyo, notYet]);

    expect(new Map(inProgress.map((league) => [league.sportLeagueId, league.inProgressSince]))).toEqual(new Map([
      [newYork.sportLeagueId, new Date('2027-05-01T04:00:00Z')],
      [tokyo.sportLeagueId, new Date('2027-05-01T15:00:00Z')],
    ]));
  });

  it("counts a slot whose end came as a day only until that day ends in its league's time zone, not from 00:00 UTC, and not one whose day has ended there (#3570)", async () => {
    const prisma = getPrisma();
    const STARTED = new Date('2027-04-29T12:00:00Z');
    const endingOn = async (timeZone: string, day: string) => {
      const league = await syncedLeague();
      await prisma.sportLeague.update({ where: { id: league.sportLeagueId }, data: { timeZone } });
      const tournament = await linkedEventStarting(league, at(-3 * HOUR), at(2 * 24 * HOUR));
      await dateSyncedSlot(prisma, await seasonSlotOf(tournament), { startsAt: STARTED, endsAt: new Date(`${day}T00:00:00Z`), endsAtPrecision: StartPrecision.DATE });
      return league;
    };
    // At 18:00 UTC on 1 May: New York's 1 May ends at 04:00 UTC on the 2nd, Tokyo's ended at 15:00 UTC, New York's 30 April ended at 04:00 UTC.
    const newYork = await endingOn('America/New_York', '2027-05-01');
    const tokyo = await endingOn('Asia/Tokyo', '2027-05-01');
    const yesterday = await endingOn('America/New_York', '2027-04-30');

    const inProgress = await read([newYork, tokyo, yesterday]);

    expect(inProgress).toEqual([{ sportLeagueId: newYork.sportLeagueId, inProgressSince: STARTED }]);
  });

  it('reads nothing, sending no statement, when the check names no league', async () => {
    const { result, statements } = await recordStatements(() => read([]));

    expect(result).toEqual([]);
    expect(statements).toHaveLength(0);
  });
});

describe('the synced events whose Games are due or in play', () => {
  it('reads an event with a Game in play or one whose start has come, with each such Game, and none with only Games yet to start, finished, postponed, cancelled or long overdue', async () => {
    const league = await syncedLeague();
    const live = await linkedEventStarting(league, at(-2 * HOUR));
    await gameOf(live, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-2 * HOUR) });
    await gameOf(live, { status: MatchStatus.SCHEDULED, scheduledDate: at(-10 * 60_000) });
    await gameOf(live, { status: MatchStatus.SCHEDULED, scheduledDate: at(HOUR) });
    const finished = await linkedEventStarting(league, at(-5 * HOUR));
    await gameOf(finished, { status: MatchStatus.COMPLETED, scheduledDate: at(-5 * HOUR) });
    const overdue = await linkedEventStarting(league, at(-30 * 24 * HOUR));
    await gameOf(overdue, { status: MatchStatus.SCHEDULED, scheduledDate: at(-30 * 24 * HOUR) });
    // Started on time and then stopped: the reader is the only judge of in play, so these never reach the tick.
    const postponed = await linkedEventStarting(league, at(-HOUR));
    await gameOf(postponed, { status: MatchStatus.POSTPONED, scheduledDate: at(-HOUR) });
    const cancelled = await linkedEventStarting(league, at(-HOUR));
    await gameOf(cancelled, { status: MatchStatus.CANCELLED, scheduledDate: at(-HOUR) });

    const events = await integrationAdapters().syncDueWork.findLiveEvents({ leagues: [league], now: NOW });

    expect(events).toEqual([{
      sportEventId: live.id,
      sportLeagueId: league.sportLeagueId,
      timeZone: 'UTC',
      games: expect.arrayContaining([
        { status: MatchStatus.IN_PROGRESS, kickoff: { at: at(-2 * HOUR), precision: StartPrecision.DATE_TIME }, playStartedAt: at(-2 * HOUR), playedAsField: expect.any(Boolean) },
        { status: MatchStatus.SCHEDULED, kickoff: { at: at(-10 * 60_000), precision: StartPrecision.DATE_TIME }, playStartedAt: null, playedAsField: expect.any(Boolean) },
      ]),
      lastHeardAt: null,
      lastScoresChangedAt: null,
    }]);
    expect(events[0]?.games).toHaveLength(2);
  });

  it('reads no event whose only Games not decided have no start or are postponed, however long ago it ended: a completed event that takes scores for an undecided Game is due only by its Games (#3786)', async () => {
    const league = await syncedLeague();
    const ended = await linkedEventStarting(league, at(-30 * 24 * HOUR));
    await gameOf(ended, { status: MatchStatus.COMPLETED, scheduledDate: at(-30 * 24 * HOUR) });
    await gameOf(ended, { status: MatchStatus.SCHEDULED, scheduledDate: null });
    await gameOf(ended, { status: MatchStatus.POSTPONED, scheduledDate: null });

    const events = await integrationAdapters().syncDueWork.findLiveEvents({ leagues: [league], now: NOW });

    expect(events.map((event) => event.sportEventId)).not.toContain(ended.id);
  });

  it('reads a scheduled Game starting exactly at the overdue edge or exactly now, and not one starting a millisecond before the edge', async () => {
    const league = await syncedLeague();
    const atEdge = await linkedEventStarting(league, scoresDueSince(NOW));
    await gameOf(atEdge, { status: MatchStatus.SCHEDULED, scheduledDate: scoresDueSince(NOW) });
    const pastEdge = await linkedEventStarting(league, new Date(scoresDueSince(NOW).getTime() - 1));
    await gameOf(pastEdge, { status: MatchStatus.SCHEDULED, scheduledDate: new Date(scoresDueSince(NOW).getTime() - 1) });
    const startingNow = await linkedEventStarting(league, NOW);
    await gameOf(startingNow, { status: MatchStatus.SCHEDULED, scheduledDate: NOW });

    const events = await integrationAdapters().syncDueWork.findLiveEvents({ leagues: [league], now: NOW });

    expect(new Set(events.map((event) => event.sportEventId))).toEqual(new Set([atEdge.id, startingNow.id]));
  });

  it("reads a scheduled Game whose kickoff the feed sent as a day only as in play from its day's local midnight in its league's time zone until the overdue wait after that day ends, and none outside (#3098)", async () => {
    const prisma = getPrisma();
    const zoned = async (timeZone: string) => {
      const league = await syncedLeague();
      await prisma.sportLeague.update({ where: { id: league.sportLeagueId }, data: { timeZone } });
      return league;
    };
    // At 18:00 UTC on 1 May: Tokyo's 2 May has begun (15:00 UTC) and its 3 May has not; New York's 30 April ended at 04:00 UTC on 1 May, more than the wait ago.
    const tokyo = await zoned('Asia/Tokyo');
    const newYork = await zoned('America/New_York');
    const begun = await linkedEventStarting(tokyo, at(-3 * HOUR));
    await gameOf(begun, { status: MatchStatus.SCHEDULED, scheduledDate: new Date('2027-05-02T00:00:00Z'), precision: StartPrecision.DATE });
    const ahead = await linkedEventStarting(tokyo, at(24 * HOUR));
    await gameOf(ahead, { status: MatchStatus.SCHEDULED, scheduledDate: new Date('2027-05-03T00:00:00Z'), precision: StartPrecision.DATE });
    const over = await linkedEventStarting(newYork, at(-30 * HOUR));
    await gameOf(over, { status: MatchStatus.SCHEDULED, scheduledDate: new Date('2027-04-30T00:00:00Z'), precision: StartPrecision.DATE });

    const events = await integrationAdapters().syncDueWork.findLiveEvents({ leagues: [tokyo, newYork], now: NOW });

    expect(events.map((event) => event.sportEventId)).toEqual([begun.id]);
    expect(events[0].games).toEqual([expect.objectContaining({ status: MatchStatus.SCHEDULED, kickoff: { at: new Date('2027-05-02T00:00:00Z'), precision: StartPrecision.DATE } })]);
  });

  describe('the day-only Games due for scores', () => {
    /** Two Tokyo leagues, each with an event whose day-only Game's day has begun at NOW. */
    async function twoTokyoLeagues() {
      const prisma = getPrisma();
      const sides = await Promise.all([0, 1].map(async () => {
        const league = await syncedLeague();
        await prisma.sportLeague.update({ where: { id: league.sportLeagueId }, data: { timeZone: 'Asia/Tokyo' } });
        const event = await linkedEventStarting(league, at(-3 * HOUR));
        await gameOf(event, { status: MatchStatus.SCHEDULED, scheduledDate: new Date('2027-05-02T00:00:00Z'), precision: StartPrecision.DATE });
        const game = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId: event.id }, select: { id: true } });
        return { league, event, gameId: game.id };
      }));
      return { asked: expectDefined(sides[0]) };
    }

    it('dayOnlyGamesDueInLeagues answers the due day-only Games of the sport leagues asked, and not another league\'s (#3098)', async () => {
      const { asked } = await twoTokyoLeagues();

      await expect(dayOnlyGamesDueInLeagues(getAppPrisma(), NOW, [asked.league.sportLeagueId])).resolves.toEqual([asked.gameId]);
    });

    it('dayOnlyGamesDueOnEvents answers the due day-only Games of the events asked, and not another event\'s (#3098)', async () => {
      const { asked } = await twoTokyoLeagues();

      await expect(dayOnlyGamesDueOnEvents(getAppPrisma(), NOW, [asked.event.id])).resolves.toEqual([asked.gameId]);
    });
  });

  it("reads a Game 1 by its Match's kickoff, not its own column: one whose own column is null or stale and whose Match is due is read at the Match's kickoff, and one whose own column is due but Match is not is left out (#2947)", async () => {
    const league = await syncedLeague();
    const seated = await linkedEventStarting(league, at(-HOUR));
    await gameOf(seated, { status: MatchStatus.SCHEDULED, scheduledDate: at(-HOUR), ownScheduledDate: null });
    const movedEarlier = await linkedEventStarting(league, at(-2 * HOUR));
    await gameOf(movedEarlier, { status: MatchStatus.SCHEDULED, scheduledDate: at(-2 * HOUR), ownScheduledDate: at(24 * HOUR) });
    const movedLater = await linkedEventStarting(league, at(24 * HOUR));
    await gameOf(movedLater, { status: MatchStatus.SCHEDULED, scheduledDate: at(24 * HOUR), ownScheduledDate: at(-HOUR) });

    const events = await integrationAdapters().syncDueWork.findLiveEvents({ leagues: [league], now: NOW });

    expect(new Map(events.map((event) => [event.sportEventId, event.games.map((game) => game.kickoff?.at)]))).toEqual(new Map([
      [seated.id, [at(-HOUR)]],
      [movedEarlier.id, [at(-2 * HOUR)]],
    ]));
  });

  it('hears an event last when the provider last notified about any of its due Games, the latest of them', async () => {
    const league = await syncedLeague();
    const live = await linkedEventStarting(league, at(-HOUR));
    await gameOf(live, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR), lastProviderNotificationAt: at(-40 * 60_000) });
    await gameOf(live, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR), lastProviderNotificationAt: at(-5 * 60_000) });
    const never = await linkedEventStarting(league, at(-HOUR));
    await gameOf(never, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR), lastProviderNotificationAt: null });

    const events = await integrationAdapters().syncDueWork.findLiveEvents({ leagues: [league], now: NOW });

    const heard = new Map(events.map((event) => [event.sportEventId, event.lastHeardAt]));
    expect(heard.get(live.id)).toEqual(at(-5 * 60_000));
    expect(heard.get(never.id)).toBeNull();
  });

  it('reads nothing, sending no statement, when the tick names no league', async () => {
    const reader = integrationAdapters().syncDueWork;

    await expect(reader.findLiveEvents({ leagues: [], now: NOW })).resolves.toEqual([]);
    await expect(reader.findNextSlots({ leagues: [], now: NOW })).resolves.toEqual([]);
    await expect(reader.findSeasonSpans({ leagues: [], now: NOW })).resolves.toEqual([]);
  });
});

describe('when a live event\'s scores last changed (#2094)', () => {
  it('counts a scores run that completed with item errors and changed something: what it wrote is kept', async () => {
    const league = await syncedLeague();
    const live = await linkedEventStarting(league, at(-HOUR));
    await gameOf(live, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR) });
    const run = (status: 'COMPLETED' | 'COMPLETED_WITH_ITEM_ERRORS', changedCount: number, createdAt: Date) => ({
      kind: 'SCORES' as const, status, changedCount, createdAt, errorCount: status === 'COMPLETED' ? 0 : 1, trigger: JobTrigger.SCHEDULE, providerId: BALLDONTLIE_TEST_PROVIDER_ID, sportLeagueId: league.sportLeagueId, sportEventId: live.id,
    });
    await getPrisma().providerSyncRun.createMany({ data: [run('COMPLETED', 2, at(-40 * 60_000)), run('COMPLETED_WITH_ITEM_ERRORS', 1, at(-10 * 60_000)), run('COMPLETED_WITH_ITEM_ERRORS', 0, at(-5 * 60_000))] });

    const events = await integrationAdapters().syncDueWork.findLiveEvents({ leagues: [league], now: NOW });

    expect(events.at(0)?.lastScoresChangedAt).toEqual(at(-10 * 60_000));
  });

  it('is its latest completed scores run that changed something, not a run that changed nothing, a failed one or a field run', async () => {
    const league = await syncedLeague();
    const live = await linkedEventStarting(league, at(-HOUR));
    await gameOf(live, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR) });
    const run = (kind: 'FIELD' | 'SCORES', status: 'COMPLETED' | 'FAILED', changedCount: number | null, createdAt: Date) => ({
      kind, status, changedCount, createdAt, trigger: JobTrigger.SCHEDULE, providerId: BALLDONTLIE_TEST_PROVIDER_ID, sportLeagueId: league.sportLeagueId, sportEventId: live.id,
    });
    await getPrisma().providerSyncRun.createMany({
      data: [
        run('SCORES', 'COMPLETED', 2, at(-40 * 60_000)),
        run('SCORES', 'COMPLETED', 0, at(-10 * 60_000)),
        run('SCORES', 'FAILED', null, at(-5 * 60_000)),
        run('FIELD', 'COMPLETED', 3, at(-2 * 60_000)),
      ],
    });

    const { result: events, statements } = await recordStatements(() => integrationAdapters().syncDueWork.findLiveEvents({ leagues: [league], now: NOW }));

    expect(events.at(0)?.lastScoresChangedAt).toEqual(at(-40 * 60_000));
    // The day-only Games near now (#3098), the Games with their Matches (Game 1's kickoff, #2947), slots,
    // events and leagues' time zones, then one grouped read of the runs.
    expectAtMostStatements(statements, 9);
    await expect(findUnindexedScans(statements.map(({ sql }) => ({ sql, test: 'SyncDueWorkReader.findLiveEvents' })))).resolves.toEqual([]);
  });
});

describe("each subject's latest job", () => {
  it("answers each event's latest run time due by now for one job type, leaving out a job due later, another type's jobs and an event with none", async () => {
    const prisma = getPrisma();
    const [first, second, none] = [randomUUID(), randomUUID(), randomUUID()];
    const job = (type: BackgroundJobType, sportEventId: string, runAt: Date) => ({ type, sportEventId, runAt, trigger: JobTrigger.SCHEDULE, startedAs: JobStartedAs.SCHEDULE_RUN, payload: { sportEventId } });
    await prisma.backgroundJob.createMany({
      data: [
        job(BackgroundJobType.SYNC_EVENT_SCORES, first, at(-10 * 60_000)),
        job(BackgroundJobType.SYNC_EVENT_SCORES, first, at(-2 * 60_000)),
        job(BackgroundJobType.SYNC_EVENT_SCORES, first, at(10 * 60_000)),
        job(BackgroundJobType.SYNC_EVENT_SCORES, second, at(-HOUR)),
        job(BackgroundJobType.SYNC_EVENT_FIELD, second, at(-60_000)),
      ],
    });

    const latest = await integrationOwners().jobQueue.backgroundJobs.findLatestRunAt({
      type: BackgroundJobType.SYNC_EVENT_SCORES, by: 'sportEventId', ids: [first, second, none], dueBy: at(0),
    });

    expect(latest).toEqual(new Map([[first, at(-2 * 60_000)], [second, at(-HOUR)]]));
  });
});

/** A Clutch Card contest, a contest type picking players, covering the event's slot, in its own league. */
async function playerPickContestOn(sportEventId: string, status: ContestStatus) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `BOX${suffix.toUpperCase()}`, name: `Box ${suffix}` } });
  return createContestRow(prisma, integrationAdapters().contests, {
    leagueId: league.id, sportEventIds: [sportEventId], name: `Clutch ${suffix}`, status, contestType: ContestType.CLUTCH_CARD,
  });
}

describe('the Games whose box scores the tick reads (#2026)', () => {
  it('names only the synced leagues with an active template picking players', async () => {
    const offering = await syncedLeague();
    await playerPickTemplate(getPrisma(), offering.sportLeagueId);
    const switchedOff = await syncedLeague();
    await playerPickTemplate(getPrisma(), switchedOff.sportLeagueId, false);
    const none = await syncedLeague();

    const ids = await integrationAdapters().syncDueWork.findPlayerPickLeagueIds({ leagues: [offering, switchedOff, none] });

    expect([...ids]).toEqual([offering.sportLeagueId]);
  });

  it('reads a Game in play or final of a slot an open or live player-pick contest covers, and none due later, of a contest\'s slot settled before the correction window, of an uncovered slot or of a league with no such template', async () => {
    const league = await syncedLeague();
    await playerPickTemplate(getPrisma(), league.sportLeagueId);
    const covered = await linkedEventStarting(league, at(-2 * HOUR));
    const inPlay = await gameOf(covered, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-2 * HOUR) });
    const final = await gameOf(covered, { status: MatchStatus.COMPLETED, scheduledDate: at(-3 * HOUR) });
    await gameOf(covered, { status: MatchStatus.SCHEDULED, scheduledDate: at(5 * HOUR) });
    await playerPickContestOn(covered.id, ContestStatus.ACTIVE);
    const settled = await linkedEventStarting(league, at(-26 * HOUR));
    await gameOf(settled, { status: MatchStatus.COMPLETED, scheduledDate: at(-26 * HOUR) });
    const settledContest = await playerPickContestOn(settled.id, ContestStatus.COMPLETED);
    await getPrisma().contest.update({ where: { id: settledContest.id }, data: { endsAt: at(-25 * HOUR) } });
    const uncovered = await linkedEventStarting(league, at(-HOUR));
    await gameOf(uncovered, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR) });
    const other = await syncedLeague();
    const otherEvent = await linkedEventStarting(other, at(-HOUR));
    await gameOf(otherEvent, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR) });

    const games = await integrationAdapters().syncDueWork.findBoxScoreGames({ leagues: [league, other].map((each) => ({ ...each, correctionsSince: at(-24 * HOUR) })), now: NOW });

    expect(games).toEqual([inPlay.id, final.id].sort().map((sportEventRoundMatchGameId) => ({ sportLeagueId: league.sportLeagueId, sportEventId: covered.id, sportEventRoundMatchGameId })));
  });

  it("reads a final Game of a slot whose only covering player-pick contest settled inside its league's correction window, and not once the window has passed", async () => {
    const league = await syncedLeague();
    await playerPickTemplate(getPrisma(), league.sportLeagueId);
    const event = await linkedEventStarting(league, at(-30 * HOUR));
    const final = await gameOf(event, { status: MatchStatus.COMPLETED, scheduledDate: at(-30 * HOUR) });
    const contest = await playerPickContestOn(event.id, ContestStatus.COMPLETED);
    await getPrisma().contest.update({ where: { id: contest.id }, data: { endsAt: at(-20 * HOUR) } });
    const reader = integrationAdapters().syncDueWork;

    const inside = await reader.findBoxScoreGames({ leagues: [{ ...league, correctionsSince: at(-24 * HOUR) }], now: NOW });
    const past = await reader.findBoxScoreGames({ leagues: [{ ...league, correctionsSince: at(-12 * HOUR) }], now: NOW });

    expect(inside).toEqual([{ sportLeagueId: league.sportLeagueId, sportEventId: event.id, sportEventRoundMatchGameId: final.id }]);
    expect(past).toEqual([]);
  });

  it('reads nothing, sending no statement, when the tick names no league', async () => {
    const reader = integrationAdapters().syncDueWork;

    await expect(reader.findPlayerPickLeagueIds({ leagues: [] })).resolves.toEqual(new Set());
    await expect(reader.findBoxScoreGames({ leagues: [], now: NOW })).resolves.toEqual([]);
  });
});

describe('one sync tick', () => {
  function tick(cadence?: NotifiedProviderCadence) {
    const jobs = integrationOwners().jobQueue.backgroundJobs;
    return runnableSweep((sweeps) => new SyncTick({ recheckMs: TEST_TUNING.checkEvery.fastMs, sweeps,
      unitOfWork: new PrismaUnitOfWork(getAppPrisma(), JOB_UNIT_OF_WORK),
      sportLeagues: integrationAdapters(getAppPrisma()).sportLeagueSyncs,
      dueWork: integrationAdapters().syncDueWork,
      jobHistory: jobs,
      jobs: scheduleDoorOf(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs, currentStart: testCurrentJobStart }), JobSchedule.SYNC_TICK),
      registry: registryWith(fakeSportDataProvider()),
      schedule: { getConfig: () => Promise.resolve(INGESTION_SCHEDULE_SETTINGS.defaults('test')) },
      notifiedProviderCadence: () => Promise.resolve(cadence ?? new Map()),
      jobLock: heldHere(),
      now: () => NOW,
    }));
  }

  it('paces a live event by its own provider league\'s webhook set, read with the league for a provider league written after the app started: a notified league waits for the webhook pace, a league whose provider league sends none polls at the admin\'s interval (#3384)', async () => {
    const notified = await syncedLeague();
    const polled = await syncedLeague({ webhookEventSet: 'NONE' });
    const lastScoresRun = async (league: SyncedLeagueRef) => {
      const live = await linkedEventStarting(league, at(-HOUR));
      await gameOf(live, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR) });
      // Its last live-score sync ran six minutes ago: past the admin's five, inside the webhook pace's ten.
      const jobs = integrationOwners().jobQueue.backgroundJobs;
      const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => at(-6 * MINUTE), jobs, currentStart: testCurrentJobStart });
      // A run already finished, so it holds no dedupe key.
      const ran = await asJobUnit(() => queue.enqueueRequestReturning(asTestLaidJob(() => queue.request(BackgroundJobType.SYNC_EVENT_SCORES, { of: EventSyncOf.OWN_RUN, sportEventId: live.id }, { runAt: at(-6 * MINUTE), dedupeKey: null }))));
      await getPrisma().backgroundJob.update({ where: { id: ran.id }, data: { status: 'SUCCEEDED', startedAt: at(-6 * MINUTE), completedAt: at(-6 * MINUTE) } });
      return live;
    };
    await lastScoresRun(notified);
    const polledLive = await lastScoresRun(polled);

    await tick(new Map([[ProviderCode.BALLDONTLIE, { pollIntervalMs: 10 * MINUTE, roundPollIntervalMs: 10 * MINUTE }]])).runSweep();

    const queuedScores = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.SYNC_EVENT_SCORES, status: 'QUEUED' }, select: { sportEventId: true } });
    expect(queuedScores).toEqual([{ sportEventId: polledLive.id }]);
  });

  it("queues each synced league's events sync, its next slot's field and its live event's scores, and its provider's findings check, and nothing again a tick later", async () => {
    const league = await syncedLeague();
    const next = await linkedEventStarting(league, at(24 * HOUR));
    const live = await linkedEventStarting(league, at(-HOUR));
    await gameOf(live, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR) });

    await tick().runSweep();

    const queued = await getPrisma().backgroundJob.findMany({ select: { type: true, sportLeagueId: true, sportEventId: true, trigger: true } });
    expect(queued).toEqual(expect.arrayContaining([
      { type: BackgroundJobType.SYNC_LEAGUE_EVENTS, sportLeagueId: league.sportLeagueId, sportEventId: null, trigger: JobTrigger.SCHEDULE },
      { type: BackgroundJobType.SYNC_EVENT_FIELD, sportLeagueId: null, sportEventId: next.id, trigger: JobTrigger.SCHEDULE },
      { type: BackgroundJobType.SYNC_EVENT_SCORES, sportLeagueId: null, sportEventId: live.id, trigger: JobTrigger.SCHEDULE },
      { type: BackgroundJobType.CHECK_PROVIDER_FINDINGS, sportLeagueId: null, sportEventId: null, trigger: JobTrigger.SCHEDULE },
    ]));
    expect(queued).toHaveLength(4);
    // The jobs just queued pace the next tick: none is due again yet, and the findings check still waiting holds its provider's.
    await tick().runSweep();
    await expect(getPrisma().backgroundJob.count()).resolves.toBe(4);
  });

  it("queues no field or scores sync for a test event, though it is next and in play and its league's field and scores read a provider that names our keys: the tick pulls feeds, and a test event takes only the documents loaded for it (#3290)", async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    // Its field and scores are loaded as documents; its events sync is still pulled, so the tick names the league.
    const documents = await prisma.providerLeague.create({
      data: { provider: { connect: { code: ProviderCode.POOLMASTER } }, code: `tick-docs-${randomUUID().slice(0, 8)}`, name: 'Tick documents', sport: { connect: { sport: Sport.GOLF } }, webhookEventSet: 'NONE', playoffSeeds: 'NOT_SENT', quietAfterMinutes: 24 * 60, typicalGameMinutes: TYPICAL_GAME_MINUTES, statCorrectionHours: STAT_CORRECTION_HOURS },
    });
    madeProviderLeagueIds.push(documents.id);
    const documentsMapping = await prisma.sportLeagueProviderMapping.create({ data: { sportLeagueId: league.sportLeagueId, providerLeagueId: documents.id }, select: { id: true } });
    await prisma.sportLeagueSyncProvider.updateMany({ where: { sportLeagueId: league.sportLeagueId, syncKind: { in: [ProviderSyncKind.FIELD, ProviderSyncKind.SCORES] } }, data: { sportLeagueProviderMappingId: documentsMapping.id } });
    const next = await linkedEventStarting(league, at(24 * HOUR));
    const live = await linkedEventStarting(league, at(-HOUR));
    await gameOf(live, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR) });
    await prisma.sportLeagueSeasonCompetitionSlot.updateMany({ where: { eventSlot: { sportEventId: { in: [next.id, live.id] } } }, data: { isTestData: true, label: 'a test slot' } });

    await tick().runSweep();

    const queued = await prisma.backgroundJob.findMany({ select: { type: true, sportEventId: true } });
    expect(queued).toEqual(expect.arrayContaining([
      { type: BackgroundJobType.SYNC_LEAGUE_EVENTS, sportEventId: null },
      { type: BackgroundJobType.CHECK_PROVIDER_FINDINGS, sportEventId: null },
    ]));
    expect(queued.filter((job) => job.sportEventId !== null)).toEqual([]);
  });

  it("queues one box score job per event naming its player-pick contest's Games in play, and none for a league offering no player-pick contest", async () => {
    // The plan's stats are read from the provider's row with the league (#3384): this provider's plan has them.
    await withProviderPlayerStats();
    const league = await syncedLeague();
    await playerPickTemplate(getPrisma(), league.sportLeagueId);
    const live = await linkedEventStarting(league, at(-HOUR));
    const game = await gameOf(live, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR) });
    await playerPickContestOn(live.id, ContestStatus.ACTIVE);
    const plain = await syncedLeague();
    const plainLive = await linkedEventStarting(plain, at(-HOUR));
    await gameOf(plainLive, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR) });

    await tick().runSweep();

    const boxScoreJobs = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.SYNC_EVENT_BOX_SCORES }, select: { sportLeagueId: true, sportEventId: true, payload: true } });
    expect(boxScoreJobs).toEqual([{
      sportLeagueId: league.sportLeagueId, sportEventId: live.id,
      payload: { sportLeagueId: league.sportLeagueId, sportEventId: live.id, sportEventRoundMatchGameIds: [game.id] },
    }]);
    await tick().runSweep();
    await expect(getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.SYNC_EVENT_BOX_SCORES } })).resolves.toBe(1);
  });

  it('reads a settled contest\'s final Games again only inside its own provider league\'s stat-correction window, read with the league for a provider league written after the app started (#3384)', async () => {
    await withProviderPlayerStats();
    const settledFinal = async (statCorrectionHours: number) => {
      const league = await syncedLeague({ statCorrectionHours });
      await playerPickTemplate(getPrisma(), league.sportLeagueId);
      const event = await linkedEventStarting(league, at(-30 * HOUR));
      await gameOf(event, { status: MatchStatus.COMPLETED, scheduledDate: at(-30 * HOUR) });
      const contest = await playerPickContestOn(event.id, ContestStatus.COMPLETED);
      // Settled twenty hours ago: inside a day's window, past half a day's.
      await getPrisma().contest.update({ where: { id: contest.id }, data: { endsAt: at(-20 * HOUR) } });
      return event;
    };
    const dayWindow = await settledFinal(24);
    await settledFinal(12);

    await tick().runSweep();

    const boxScoreJobs = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.SYNC_EVENT_BOX_SCORES }, select: { sportEventId: true } });
    expect(boxScoreJobs).toEqual([{ sportEventId: dayWindow.id }]);
  });

  it('reads and writes in the same statements however many player-pick leagues and covered events are due', async () => {
    await expectSameStatementCount({
      seed: async (leagues) => {
        for (let index = 0; index < leagues; index += 1) {
          const league = await syncedLeague();
          await playerPickTemplate(getPrisma(), league.sportLeagueId);
          const live = await linkedEventStarting(league, at(-HOUR));
          await gameOf(live, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR) });
          await playerPickContestOn(live.id, ContestStatus.ACTIVE);
        }
        return tick();
      },
      // Through its starter, the sweep, which opens the tick's unit of work (#3697); answers the jobs this run queued.
      call: async (syncTick) => {
        const before = await getPrisma().backgroundJob.count();
        await syncTick.runSweep();
        return (await getPrisma().backgroundJob.count()) - before;
      },
      rowsShown: (queued) => queued,
    });
  });

  it('reads and writes in the same statements however many synced leagues and events are due', async () => {
    await expectSameStatementCount({
      seed: async (leagues) => {
        for (let index = 0; index < leagues; index += 1) {
          const league = await syncedLeague();
          await linkedEventStarting(league, at(24 * HOUR));
          const live = await linkedEventStarting(league, at(-HOUR));
          await gameOf(live, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR) });
        }
        return tick();
      },
      // Through its starter, the sweep, which opens the tick's unit of work (#3697); answers the jobs this run queued.
      call: async (syncTick) => {
        const before = await getPrisma().backgroundJob.count();
        await syncTick.runSweep();
        return (await getPrisma().backgroundJob.count()) - before;
      },
      rowsShown: (queued) => queued,
    });
  });
});

/** A start that puts the Game's expected end (its start plus the typical length) `endedAgoMs` before NOW. */
const startEnding = (endedAgoMs: number) => at(-endedAgoMs - TYPICAL_GAME_MINUTES * 60_000);

/** The Game's id at BALLDONTLIE. */
async function mapGame(gameId: string, externalId: string): Promise<void> {
  const game = await getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: gameId }, select: { id: true, sportEventId: true } });
  await mapGameAtProvider(getPrisma(), game, externalId);
}

describe('the Games that may be overdue (#2013)', () => {
  it('reads a synced event\'s Game still scheduled, in progress or postponed that started before the overdue wait, with its provider id and when it was placed (#3278), though the event is found by its slots, and none finished, moved, recent or of a test event', async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    const event = await linkedEventStarting(league, at(-30 * HOUR));
    const late = await gameOf(event, { status: MatchStatus.SCHEDULED, scheduledDate: startEnding(OVERDUE_AFTER_MS + HOUR) });
    await mapGame(late.id, 'bdl-late');
    const playing = await gameOf(event, { status: MatchStatus.IN_PROGRESS, scheduledDate: startEnding(OVERDUE_AFTER_MS + HOUR) });
    const postponed = await gameOf(event, { status: MatchStatus.POSTPONED, scheduledDate: at(-POSTPONED_NO_DATE_AFTER_MS - HOUR) });
    await gameOf(event, { status: MatchStatus.COMPLETED, scheduledDate: startEnding(OVERDUE_AFTER_MS + HOUR) });
    await gameOf(event, { status: MatchStatus.SCHEDULED, scheduledDate: at(-HOUR) });
    const moved = await gameOf(event, { status: MatchStatus.SCHEDULED, scheduledDate: startEnding(OVERDUE_AFTER_MS + HOUR) });
    await prisma.sportEventRoundMatchGame.update({ where: { id: moved.id }, data: { movedToGameId: late.id } });
    await prisma.sportEventProviderMapping.deleteMany({ where: { sportEventId: event.id } });
    const testEvent = await linkedEventStarting(league, at(-30 * HOUR));
    await gameOf(testEvent, { status: MatchStatus.SCHEDULED, scheduledDate: startEnding(OVERDUE_AFTER_MS + HOUR) });
    await prisma.sportLeagueSeasonCompetitionSlot.updateMany({ where: { eventSlot: { sportEventId: testEvent.id } }, data: { isTestData: true, label: 'a test slot' } });

    const { result: games, statements } = await recordStatements(() => integrationAdapters().syncDueWork.findOverdueGames({ leagues: [league], now: NOW }));

    expect(games).toEqual(expect.arrayContaining([
      { sportEventId: event.id, sportLeagueId: league.sportLeagueId, status: MatchStatus.SCHEDULED, latestStart: late.scheduledDate, placedAt: late.createdAt, providerGameIds: [{ providerCode: ProviderCode.BALLDONTLIE, externalId: 'bdl-late' }] },
      { sportEventId: event.id, sportLeagueId: league.sportLeagueId, status: MatchStatus.IN_PROGRESS, latestStart: playing.scheduledDate, placedAt: playing.createdAt, providerGameIds: [] },
      { sportEventId: event.id, sportLeagueId: league.sportLeagueId, status: MatchStatus.POSTPONED, latestStart: postponed.scheduledDate, placedAt: postponed.createdAt, providerGameIds: [] },
    ]));
    expect(games).toHaveLength(3);
    await expect(findUnindexedScans(statements.map(({ sql }) => ({ sql, test: 'SyncDueWorkReader.findOverdueGames' })))).resolves.toEqual([]);
  });

  it("reads a scheduled or in-progress Game whose kickoff the feed sent as a day only with the end of its day in its league's time zone as its latest start, so a stuck one is overdue from there (#3098)", async () => {
    const league = await syncedLeague();
    await getPrisma().sportLeague.update({ where: { id: league.sportLeagueId }, data: { timeZone: 'America/New_York' } });
    const event = await linkedEventStarting(league, at(-3 * 24 * HOUR));
    await gameOf(event, { status: MatchStatus.SCHEDULED, scheduledDate: new Date('2027-04-28T00:00:00Z'), precision: StartPrecision.DATE });
    await gameOf(event, { status: MatchStatus.IN_PROGRESS, scheduledDate: new Date('2027-04-29T00:00:00Z'), precision: StartPrecision.DATE });

    const games = await integrationAdapters().syncDueWork.findOverdueGames({ leagues: [league], now: NOW });

    // New York's 28 April ends at 04:00 UTC on the 29th, its 29th at 04:00 UTC on the 30th.
    expect(games.map((game) => [game.status, game.latestStart])).toEqual(expect.arrayContaining([
      [MatchStatus.SCHEDULED, new Date('2027-04-29T04:00:00Z')],
      [MatchStatus.IN_PROGRESS, new Date('2027-04-30T04:00:00Z')],
    ]));
    expect(games).toHaveLength(2);
  });

  it("judges a Game 1 by its Match's kickoff, not its own column: one whose own column is null or recent and whose Match started long ago is read at the Match's kickoff, and one whose own column is old but Match recent is left out (#2947)", async () => {
    const league = await syncedLeague();
    const event = await linkedEventStarting(league, at(-30 * HOUR));
    const longAgo = startEnding(OVERDUE_AFTER_MS + HOUR);
    await gameOf(event, { status: MatchStatus.SCHEDULED, scheduledDate: longAgo, ownScheduledDate: null });
    await gameOf(event, { status: MatchStatus.IN_PROGRESS, scheduledDate: longAgo, ownScheduledDate: at(-HOUR) });
    await gameOf(event, { status: MatchStatus.SCHEDULED, scheduledDate: at(-HOUR), ownScheduledDate: longAgo });

    const { result: games, statements } = await recordStatements(() => integrationAdapters().syncDueWork.findOverdueGames({ leagues: [league], now: NOW }));

    expect(games.map((game) => [game.status, game.latestStart])).toEqual(expect.arrayContaining([[MatchStatus.SCHEDULED, longAgo], [MatchStatus.IN_PROGRESS, longAgo]]));
    expect(games).toHaveLength(2);
    await expect(findUnindexedScans(statements.map(({ sql }) => ({ sql, test: 'SyncDueWorkReader.findOverdueGames' })))).resolves.toEqual([]);
  });

  it('reads nothing, sending no statement, when the tick names no league', async () => {
    const { result, statements } = await recordStatements(() => integrationAdapters().syncDueWork.findOverdueGames({ leagues: [], now: NOW }));

    expect(result).toEqual([]);
    expect(statements).toHaveLength(0);
  });

  /**
   * A sync tick over the real reader and findings, its clock moved by `advance`: each tick runs the
   * findings checks it queued (#2921), as the job runner would, through the app's check.
   */
  async function realTick() {
    const provider = await getPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE } });
    let now = NOW;
    const findings = new ProviderSyncFindingService({
      kindDefinitions: syncFindingKindDefinitions,
      actionDefinitions: syncFindingActionDefinitions,
      jobs: testJobQueue(),
      ownRequestJobs: testJobQueue().as(JobStartedAs.OWN_REQUEST),
      domainEvents: testDomainEvents(),
      repository: integrationOwners().ingestion.providerSyncFindings,
      offers: integrationOverrideOffers(getAppPrisma()),
      queuedJobs: integrationAdapters(getAppPrisma()).backgroundJobs,
      providers: providerRowsReading([balldontlieTestProvider({ id: provider.id, leagues: [] })]),
      participants: integrationParticipantService(getAppPrisma(), testDomainEvents()),
      slotDefinitions: integrationAdapters().slotDefinitions,
      slotNamePatterns: integrationAdapters().providerDefinitionMappings,
      slotRevisions: integrationAdapters().slotStatuses,
      now: () => now,
    });
    const jobs = integrationOwners().jobQueue.backgroundJobs;
    const syncTick = runnableSweep((sweeps) => new SyncTick({ recheckMs: TEST_TUNING.checkEvery.fastMs, sweeps,
      unitOfWork: new PrismaUnitOfWork(getAppPrisma(), JOB_UNIT_OF_WORK),
      sportLeagues: integrationAdapters(getAppPrisma()).sportLeagueSyncs,
      dueWork: integrationAdapters().syncDueWork,
      jobHistory: jobs,
      jobs: scheduleDoorOf(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs, currentStart: testCurrentJobStart }), JobSchedule.SYNC_TICK),
      registry: registryWith(fakeSportDataProvider()),
      schedule: { getConfig: () => Promise.resolve(INGESTION_SCHEDULE_SETTINGS.defaults('test')) },
      notifiedProviderCadence: () => Promise.resolve(new Map()),
      jobLock: heldHere(),
      now: () => now,
    }));
    const check = new ProviderFindingsCheck({
      kindDefinitions: syncFindingKindDefinitions,
      sportLeagues: integrationAdapters(getAppPrisma()).sportLeagueSyncs,
      dueWork: integrationAdapters().syncDueWork,
      registry: registryWith(fakeSportDataProvider()),
      schedule: { getConfig: () => Promise.resolve(INGESTION_SCHEDULE_SETTINGS.defaults('test')) },
      documents: integrationOwners().ingestion.providerDocuments,
      failedJobs: jobs,
      findings,
      now: () => now,
    });
    /** Each findings check queued, run and taken off the table; answers what each run answered. */
    const runChecks = async () => {
      const queued = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.CHECK_PROVIDER_FINDINGS, status: 'QUEUED' } });
      expect(queued).toHaveLength(1);
      const answers: BackgroundJobAnswer[] = [];
      for (const job of queued) answers.push(await inParts(check.parts(CheckProviderFindingsJobPayloadSchema.parse(job.payload)), new PrismaUnitOfWork(getAppPrisma(), JOB_UNIT_OF_WORK)));
      await getPrisma().backgroundJob.deleteMany({ where: { id: { in: queued.map((job) => job.id) } } });
      return answers;
    };
    /** The findings check a tick queued, stopped as a task that stops mid-job leaves it: `committed` of its parts saved, no closing write. */
    const stopCheckAfter = async (committed: number) => {
      const queued = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.CHECK_PROVIDER_FINDINGS, status: 'QUEUED' } });
      expect(queued).toHaveLength(1);
      const stopped = await inPartsStoppedAfter(check.parts(CheckProviderFindingsJobPayloadSchema.parse(expectDefined(queued[0]).payload)), committed, new PrismaUnitOfWork(getAppPrisma(), JOB_UNIT_OF_WORK));
      await getPrisma().backgroundJob.deleteMany({ where: { id: { in: queued.map((job) => job.id) } } });
      return stopped;
    };
    /** One tick through its starter, the sweep (#3697), then each findings check it queued. */
    const tickAndCheck = async () => {
      await syncTick.runSweep();
      return runChecks();
    };
    return { provider, syncTick: { tick: tickAndCheck, tickOnly: () => syncTick.runSweep() }, runChecks, stopCheckAfter, advance: (ms: number) => { now = new Date(now.getTime() + ms); } };
  }

  const findingsOf = (kind: ProviderSyncFindingKind, sportLeagueId: string) => getPrisma().providerSyncFinding.findMany({
    where: { kind, sportLeagueId },
    select: { status: true, severity: true, sportEventId: true, providerId: true, providerValue: true },
  });

  it('raises EVENT_ROUND_NOT_SCORED on a completed tournament for its rounds neither scored nor called off, moves the count from 2 to 1, keeps it open once the event leaves its correction window, and resolves it in the write that scores the last round (#3523)', async () => {
    const league = await syncedLeague();
    const event = await linkedEventStarting(league, at(-4 * 24 * HOUR), at(-6 * HOUR));
    const seasonSlotId = await seasonSlotOf(event);
    await scoreRounds(event.id, [1, 2], MatchStatus.COMPLETED);
    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.COMPLETED, endDate: at(-6 * HOUR), endDatePrecision: StartPrecision.DATE_TIME } });
    const { provider, syncTick, advance } = await realTick();
    const notScored = () => getPrisma().providerSyncFinding.findMany({
      where: { kind: ProviderSyncFindingKind.EVENT_ROUND_NOT_SCORED, sportLeagueId: league.sportLeagueId },
      select: { status: true, severity: true, sportEventId: true, seasonSlotId: true, providerId: true, reason: true, reasonCount: true },
    });

    await syncTick.tick();
    expect(await notScored()).toEqual([{ status: ProviderSyncFindingStatus.OPEN, severity: 'WARNING', sportEventId: event.id, seasonSlotId, providerId: provider.id, reason: 'ROUNDS_NOT_SCORED', reasonCount: 2 }]);

    // The feed scores round 3: one round is left, and the next run counts it.
    await scoreRounds(event.id, [3], MatchStatus.COMPLETED);
    advance(MINUTE);
    await syncTick.tick();
    expect(await notScored()).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.OPEN, reasonCount: 1 })]);

    // Past its correction window the check reads the event no more, and leaves its finding open.
    advance(STAT_CORRECTION_HOURS * HOUR);
    await syncTick.tick();
    expect(await notScored()).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.OPEN, reasonCount: 1 })]);

    // A late score of round 4 through the one round writer resolves it there. No real-event writer
    // reaches this past the window today (the feed's scores are refused, a root admin's round entry
    // is test-event only) until the override of field round results lands: this pins the mechanism.
    await scoreRounds(event.id, [4], MatchStatus.COMPLETED);
    expect(await notScored()).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.RESOLVED })]);
  });

  it('raises GAME_OVERDUE on the Game under its provider id on the tick its wait (its own provider league\'s typical game length, read with the league for a provider league written after the app started, #3384) runs out, and resolves it on a tick after the Game completes', async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    const event = await linkedEventStarting(league, at(-30 * HOUR));
    const game = await gameOf(event, { status: MatchStatus.IN_PROGRESS, scheduledDate: startEnding(OVERDUE_AFTER_MS + 30_000) });
    await mapGame(game.id, 'bdl-overdue');
    const { provider, syncTick, advance } = await realTick();

    await syncTick.tick();
    expect(await findingsOf(ProviderSyncFindingKind.GAME_OVERDUE, league.sportLeagueId)).toEqual([{ status: ProviderSyncFindingStatus.OPEN, severity: 'WARNING', sportEventId: event.id, providerId: provider.id, providerValue: 'bdl-overdue' }]);

    await prisma.sportEventRoundMatchGame.update({ where: { id: game.id }, data: { status: MatchStatus.COMPLETED, completedAt: NOW } });
    advance(60_000);
    await syncTick.tick();
    expect(await findingsOf(ProviderSyncFindingKind.GAME_OVERDUE, league.sportLeagueId)).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.RESOLVED, providerValue: 'bdl-overdue' })]);
  });

  it('waits from when a Game was placed, not from its kickoff, before calling a Game the feed placed days after it was played overdue: none at its placing, GAME_OVERDUE once the wait has run from it (#3278)', async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    const event = await linkedEventStarting(league, at(-10 * 24 * HOUR));
    const game = await gameOf(event, { status: MatchStatus.SCHEDULED, scheduledDate: at(-10 * 24 * HOUR) });
    await mapGame(game.id, 'bdl-placed-late');
    // The feed placed it just now, ten days after its kickoff.
    await prisma.sportEventRoundMatchGame.update({ where: { id: game.id }, data: { createdAt: NOW } });
    const { syncTick, advance } = await realTick();

    await syncTick.tick();
    const atPlacing = await findingsOf(ProviderSyncFindingKind.GAME_OVERDUE, league.sportLeagueId);
    advance(OVERDUE_AFTER_MS + 60_000);
    await syncTick.tick();

    expect(atPlacing).toEqual([]);
    expect(await findingsOf(ProviderSyncFindingKind.GAME_OVERDUE, league.sportLeagueId)).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.OPEN, providerValue: 'bdl-placed-late' })]);
  });

  it('raises NO_PROVIDER_LIVE_SCORES on an event in play the provider has said nothing about for its own provider league\'s quiet wait, read with the league for a provider league written after the app started, and leaves an event it has just heard from alone (#2686, #3384)', async () => {
    const league = await syncedLeague({ quietAfterMinutes: 30 });
    const quiet = await linkedEventStarting(league, at(-HOUR));
    await gameOf(quiet, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR) });
    const heard = await linkedEventStarting(league, at(-HOUR));
    await gameOf(heard, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR), lastProviderNotificationAt: NOW });
    const { provider, syncTick } = await realTick();

    await syncTick.tick();

    expect(await findingsOf(ProviderSyncFindingKind.NO_PROVIDER_LIVE_SCORES, league.sportLeagueId)).toEqual([
      { status: ProviderSyncFindingStatus.OPEN, severity: ProviderSyncFindingSeverity.WARNING, sportEventId: quiet.id, providerId: provider.id, providerValue: null },
    ]);
  });

  it('raises GAME_POSTPONED_NO_DATE, and no GAME_OVERDUE, on a Game the feed postponed a whole postponed wait ago, and resolves it once the feed moves the Game to a new date', async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    const event = await linkedEventStarting(league, at(-30 * HOUR));
    const game = await gameOf(event, { status: MatchStatus.POSTPONED, scheduledDate: at(-POSTPONED_NO_DATE_AFTER_MS - 30_000) });
    await mapGame(game.id, 'bdl-postponed');
    const { provider, syncTick, advance } = await realTick();

    await syncTick.tick();
    expect(await findingsOf(ProviderSyncFindingKind.GAME_POSTPONED_NO_DATE, league.sportLeagueId)).toEqual([{ status: ProviderSyncFindingStatus.OPEN, severity: 'WARNING', sportEventId: event.id, providerId: provider.id, providerValue: 'bdl-postponed' }]);
    expect(await findingsOf(ProviderSyncFindingKind.GAME_OVERDUE, league.sportLeagueId)).toEqual([]);

    const newDate = await gameOf(event, { status: MatchStatus.SCHEDULED, scheduledDate: at(2 * 24 * HOUR) });
    await prisma.sportEventRoundMatchGame.update({ where: { id: game.id }, data: { movedToGameId: newDate.id } });
    advance(60_000);
    await syncTick.tick();
    expect(await findingsOf(ProviderSyncFindingKind.GAME_POSTPONED_NO_DATE, league.sportLeagueId)).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.RESOLVED, providerValue: 'bdl-postponed' })]);
  });
  it('keeps open the overdue finding of a league that starts syncing after the tick queued the findings check, since the check reads the provider\'s leagues when it runs', async () => {
    const steady = await syncedLeague();
    const newcomer = await syncedLeague();
    const event = await linkedEventStarting(newcomer, at(-30 * HOUR));
    const game = await gameOf(event, { status: MatchStatus.IN_PROGRESS, scheduledDate: startEnding(OVERDUE_AFTER_MS + 30_000) });
    await mapGame(game.id, 'bdl-newcomer');
    await linkedEventStarting(steady, at(24 * HOUR));
    const { syncTick, runChecks } = await realTick();
    await syncTick.tick();
    expect(await findingsOf(ProviderSyncFindingKind.GAME_OVERDUE, newcomer.sportLeagueId)).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.OPEN })]);

    // The newcomer is off when the tick queues the check, and syncing again before it runs.
    await getPrisma().sportLeague.update({ where: { id: newcomer.sportLeagueId }, data: { isActive: false } });
    await syncTick.tickOnly();
    await getPrisma().sportLeague.update({ where: { id: newcomer.sportLeagueId }, data: { isActive: true } });
    await runChecks();

    expect(await findingsOf(ProviderSyncFindingKind.GAME_OVERDUE, newcomer.sportLeagueId)).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.OPEN, providerValue: 'bdl-newcomer' })]);
  });

  it('CHECK_PROVIDER_FINDINGS in parts: when the overdue check\'s last write is refused, none of that check\'s rows stay (no GAME_OVERDUE, the postponed finding still open) while the slot check\'s SLOT_HAS_NO_GAMES commits, and the job fails for good (#3005)', async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    const event = await linkedEventStarting(league, at(-30 * HOUR));
    const postponed = await gameOf(event, { status: MatchStatus.POSTPONED, scheduledDate: at(-POSTPONED_NO_DATE_AFTER_MS - 30_000) });
    await mapGame(postponed.id, 'bdl-parts-postponed');
    const { syncTick, advance } = await realTick();
    await syncTick.tick();
    expect(await findingsOf(ProviderSyncFindingKind.GAME_POSTPONED_NO_DATE, league.sportLeagueId)).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.OPEN })]);

    // The postponed Game moves, so the overdue check resolves its finding last; a new Game is overdue, and a covered slot is empty.
    const newDate = await gameOf(event, { status: MatchStatus.SCHEDULED, scheduledDate: at(2 * 24 * HOUR) });
    await prisma.sportEventRoundMatchGame.update({ where: { id: postponed.id }, data: { movedToGameId: newDate.id } });
    const overdue = await gameOf(event, { status: MatchStatus.IN_PROGRESS, scheduledDate: startEnding(OVERDUE_AFTER_MS + 30_000) });
    await mapGame(overdue.id, 'bdl-parts-overdue');
    await coveredSlotEnded(league, OVERDUE_AFTER_MS + 30_000);
    advance(60_000);

    await expect(whileTableRefuses(prisma, 'provider_sync_findings', 'UPDATE', () => syncTick.tick(), "OLD.kind = 'GAME_POSTPONED_NO_DATE' AND NEW.status = 'RESOLVED'"))
      .rejects.toBeInstanceOf(PermanentBackgroundJobError);

    expect(await findingsOf(ProviderSyncFindingKind.GAME_OVERDUE, league.sportLeagueId)).toEqual([]);
    expect(await findingsOf(ProviderSyncFindingKind.GAME_POSTPONED_NO_DATE, league.sportLeagueId)).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.OPEN })]);
    expect(await findingsOf(ProviderSyncFindingKind.SLOT_HAS_NO_GAMES, league.sportLeagueId)).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.OPEN })]);
  });

  it('CHECK_PROVIDER_FINDINGS [stopped-halfway]: a check stopped after any number of its parts committed leaves nothing the next check cannot finish: each finding is open once, and a check after that opens and resolves nothing', async () => {
    const { syncTick, stopCheckAfter, advance } = await realTick();
    /** A league with an overdue Game and an empty covered slot, which two of the check's parts each raise a finding for. */
    const leagueWithTwoFindings = async (label: string) => {
      const league = await syncedLeague();
      const event = await linkedEventStarting(league, at(-30 * HOUR));
      const game = await gameOf(event, { status: MatchStatus.IN_PROGRESS, scheduledDate: startEnding(OVERDUE_AFTER_MS + 30_000) });
      await mapGame(game.id, `bdl-stopped-${label}`);
      await coveredSlotEnded(league, OVERDUE_AFTER_MS + 30_000);
      return league;
    };
    const findingsOfLeague = (sportLeagueId: string) => getPrisma().providerSyncFinding.findMany({
      where: { sportLeagueId },
      select: { id: true, kind: true, status: true, firstSeenAt: true },
      orderBy: { kind: 'asc' },
    });
    await leagueWithTwoFindings('count');
    await syncTick.tickOnly();
    const { partCount } = await stopCheckAfter(0);
    expect(partCount).toBeGreaterThan(1);

    for (let committed = 1; committed <= partCount; committed += 1) {
      // Each stop point starts from no league and no finding, as the test did.
      await cleanupTickData();
      const league = await leagueWithTwoFindings(String(committed));
      advance(60_000);
      await syncTick.tickOnly();
      // The task stops: these checks' findings are saved, and the rest and the closing write never run.
      await stopCheckAfter(committed);

      advance(60_000);
      await syncTick.tick();

      const afterClean = await findingsOfLeague(league.sportLeagueId);
      expect({ committed, findings: afterClean.map((finding) => [finding.kind, finding.status]) }).toEqual({ committed, findings: [
        [ProviderSyncFindingKind.GAME_OVERDUE, ProviderSyncFindingStatus.OPEN],
        [ProviderSyncFindingKind.SLOT_HAS_NO_GAMES, ProviderSyncFindingStatus.OPEN],
      ] });
      advance(60_000);
      const [again] = await syncTick.tick();
      expect(again).toBe(DISCARD_BACKGROUND_JOB);
      expect(await findingsOfLeague(league.sportLeagueId)).toEqual(afterClean);
    }
  });

  it('CHECK_PROVIDER_FINDINGS [run-twice]: a second run over the same overdue Game and empty covered slot opens and resolves nothing, leaves no row, and keeps both findings open as they were', async () => {
    const league = await syncedLeague();
    const event = await linkedEventStarting(league, at(-30 * HOUR));
    const game = await gameOf(event, { status: MatchStatus.IN_PROGRESS, scheduledDate: startEnding(OVERDUE_AFTER_MS + 30_000) });
    await mapGame(game.id, 'bdl-run-twice');
    await coveredSlotEnded(league, OVERDUE_AFTER_MS + 30_000);
    const { syncTick, advance } = await realTick();
    const openFindings = () => getPrisma().providerSyncFinding.findMany({
      where: { sportLeagueId: league.sportLeagueId },
      select: { id: true, kind: true, status: true, firstSeenAt: true },
      orderBy: { kind: 'asc' },
    });

    const [first] = await syncTick.tick();
    const afterFirst = await openFindings();
    advance(60_000);
    const [second] = await syncTick.tick();

    expect(first).toEqual(expect.objectContaining({ changedCount: 2 }));
    expect(afterFirst.map((finding) => [finding.kind, finding.status])).toEqual([
      [ProviderSyncFindingKind.GAME_OVERDUE, ProviderSyncFindingStatus.OPEN],
      [ProviderSyncFindingKind.SLOT_HAS_NO_GAMES, ProviderSyncFindingStatus.OPEN],
    ]);
    expect(second).toBe(DISCARD_BACKGROUND_JOB);
    expect(await openFindings()).toEqual(afterFirst);
  });

  it('raises SLOT_GAMES_NOT_PLACED_AT_START on a covered slot past its start grace with no Game, and resolves it once a Game is placed in it', async () => {
    const league = await syncedLeague();
    const started = await coveredSlotEnded(league, -HOUR);
    const { provider, syncTick, advance } = await realTick();
    const startFindings = () => getPrisma().providerSyncFinding.findMany({
      where: { kind: ProviderSyncFindingKind.SLOT_GAMES_NOT_PLACED_AT_START, sportLeagueId: league.sportLeagueId },
      select: { status: true, severity: true, providerId: true, seasonSlotId: true },
    });

    await syncTick.tick();
    expect(await startFindings()).toEqual([{ status: ProviderSyncFindingStatus.OPEN, severity: 'WARNING', providerId: provider.id, seasonSlotId: started.seasonSlotId }]);

    await gameOf(started.event, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-2 * HOUR) });
    advance(60_000);
    await syncTick.tick();
    expect(await startFindings()).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.RESOLVED })]);
  });

  it('raises START_TIME_MISSING on the next playoff round with no start a day after the round before it completed, though the final is dated, and not on the undated round after it; and resolves it once the round is dated', async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    // The playoffs' first round played; its next two rounds slots the sync has not dated yet, made
    // in play order, so round two comes before round three.
    const roundOne = await linkedEventStarting(league, at(-5 * 24 * HOUR), at(-25 * HOUR));
    const roundTwoSlotId = await linkUndatedSyncedSlot(prisma, roundOne);
    await linkUndatedSyncedSlot(prisma, roundOne);
    const final = await linkedEventStarting(league, at(30 * 24 * HOUR), at(30 * 24 * HOUR + 3 * HOUR));
    await setSlotStatusByHand(prisma, [await seasonSlotOf(roundOne)], SeasonSlotStatus.COMPLETED, (await createTestUser({ isRootAdmin: true })).user.id);
    await contestOver([roundOne.id, final.id]);
    const { provider, syncTick, advance } = await realTick();
    const missingStarts = () => prisma.providerSyncFinding.findMany({
      where: { kind: ProviderSyncFindingKind.START_TIME_MISSING, sportLeagueId: league.sportLeagueId },
      select: { status: true, severity: true, providerId: true, seasonSlotId: true },
    });

    await syncTick.tick();
    expect(await missingStarts()).toEqual([{ status: ProviderSyncFindingStatus.OPEN, severity: 'WARNING', providerId: provider.id, seasonSlotId: roundTwoSlotId }]);

    await dateSyncedSlot(prisma, roundTwoSlotId, { startsAt: at(24 * HOUR), endsAt: at(26 * HOUR) });
    advance(60_000);
    await syncTick.tick();
    expect(await missingStarts()).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.RESOLVED })]);
  });

  it('raises GAME_KICKOFF_MISSING under the provider\'s game id on a covered Game with no kickoff in a slot starting within the horizon, and resolves it once the feed sends a kickoff', async () => {
    const league = await syncedLeague();
    const soon = await linkedEventStarting(league, at(10 * HOUR));
    await contestOver([soon.id]);
    const game = await gameOf(soon, { status: MatchStatus.SCHEDULED, scheduledDate: null });
    await mapGame(game.id, 'bdl-undated');
    const { provider, syncTick, advance } = await realTick();

    await syncTick.tick();
    expect(await findingsOf(ProviderSyncFindingKind.GAME_KICKOFF_MISSING, league.sportLeagueId)).toEqual([
      { status: ProviderSyncFindingStatus.OPEN, severity: ProviderSyncFindingSeverity.WARNING, sportEventId: soon.id, providerId: provider.id, providerValue: 'bdl-undated' },
    ]);

    // Game 1's kickoff is its Match's (`gameKickoffOf`).
    await kickoffOf(game, at(10 * HOUR));
    advance(60_000);
    await syncTick.tick();
    expect(await findingsOf(ProviderSyncFindingKind.GAME_KICKOFF_MISSING, league.sportLeagueId)).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.RESOLVED })]);
  });

  it('raises GAME_KICKOFF_MISSING on a covered Game whose kickoff the feed sent as a day with no time, and never GAME_NOT_STARTED_AT_KICKOFF once that day began', async () => {
    const league = await syncedLeague();
    const today = await linkedEventStarting(league, at(-2 * HOUR));
    await contestOver([today.id]);
    const game = await gameOf(today, { status: MatchStatus.SCHEDULED, scheduledDate: null });
    await mapGame(game.id, 'bdl-day-only');
    await kickoffOf(game, at(-2 * HOUR), StartPrecision.DATE);
    const { syncTick } = await realTick();

    await syncTick.tick();

    expect(await findingsOf(ProviderSyncFindingKind.GAME_KICKOFF_MISSING, league.sportLeagueId)).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.OPEN, providerValue: 'bdl-day-only' })]);
    expect(await findingsOf(ProviderSyncFindingKind.GAME_NOT_STARTED_AT_KICKOFF, league.sportLeagueId)).toEqual([]);
  });

  it('raises GAME_NOT_STARTED_AT_KICKOFF under the provider\'s game id on a Game still scheduled 31 minutes after its timed kickoff, none at 29, and resolves it once the feed moves its status', async () => {
    const league = await syncedLeague();
    const event = await linkedEventStarting(league, at(-HOUR));
    const late = await gameOf(event, { status: MatchStatus.SCHEDULED, scheduledDate: null });
    await mapGame(late.id, 'bdl-late');
    await kickoffOf(late, at(-31 * MINUTE));
    const onTime = await gameOf(event, { status: MatchStatus.SCHEDULED, scheduledDate: null });
    await mapGame(onTime.id, 'bdl-on-time');
    await kickoffOf(onTime, at(-29 * MINUTE));
    const { provider, syncTick, advance } = await realTick();

    await syncTick.tick();
    expect(await findingsOf(ProviderSyncFindingKind.GAME_NOT_STARTED_AT_KICKOFF, league.sportLeagueId)).toEqual([
      { status: ProviderSyncFindingStatus.OPEN, severity: ProviderSyncFindingSeverity.WARNING, sportEventId: event.id, providerId: provider.id, providerValue: 'bdl-late' },
    ]);

    // The feed's scores sync calls the late Game under way.
    await syncGameStatus(getPrisma(), late, MatchStatus.IN_PROGRESS);
    advance(60_000);
    await syncTick.tick();
    // A minute on, the on-time Game is 30 minutes past its kickoff, so it is late now too.
    const byGame = (await findingsOf(ProviderSyncFindingKind.GAME_NOT_STARTED_AT_KICKOFF, league.sportLeagueId)).sort((left, right) => String(left.providerValue).localeCompare(String(right.providerValue)));
    expect(byGame).toEqual([
      expect.objectContaining({ status: ProviderSyncFindingStatus.RESOLVED, providerValue: 'bdl-late' }),
      expect.objectContaining({ status: ProviderSyncFindingStatus.OPEN, providerValue: 'bdl-on-time' }),
    ]);
  });

  it('raises SLOT_HAS_NO_GAMES on a covered slot a whole overdue wait past its end with no Game, and resolves it once a Game is placed in it, or a root admin cancels it', async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    const unfilled = await coveredSlotEnded(league, OVERDUE_AFTER_MS + 30_000);
    const abandoned = await coveredSlotEnded(league, OVERDUE_AFTER_MS + 30_000);
    const { provider, syncTick, advance } = await realTick();
    const slotFindings = () => prisma.providerSyncFinding.findMany({
      where: { kind: ProviderSyncFindingKind.SLOT_HAS_NO_GAMES, sportLeagueId: league.sportLeagueId },
      select: { status: true, severity: true, providerId: true, seasonSlotId: true },
      orderBy: { seasonSlotId: 'asc' },
    });
    const finding = (seasonSlotId: string, status: ProviderSyncFindingStatus) => ({ status, severity: 'WARNING', providerId: provider.id, seasonSlotId });
    const bySlot = (rows: Array<{ seasonSlotId: string | null }>) => [...rows].sort((left, right) => String(left.seasonSlotId).localeCompare(String(right.seasonSlotId)));

    await syncTick.tick();
    expect(await slotFindings()).toEqual(bySlot([finding(unfilled.seasonSlotId, ProviderSyncFindingStatus.OPEN), finding(abandoned.seasonSlotId, ProviderSyncFindingStatus.OPEN)]));

    await gameOf(unfilled.event, { status: MatchStatus.SCHEDULED, scheduledDate: at(HOUR) });
    await setSlotStatusByHand(prisma, [abandoned.seasonSlotId], SeasonSlotStatus.CANCELLED, (await createTestUser({ isRootAdmin: true })).user.id);
    advance(60_000);
    await syncTick.tick();
    expect(await slotFindings()).toEqual(bySlot([finding(unfilled.seasonSlotId, ProviderSyncFindingStatus.RESOLVED), finding(abandoned.seasonSlotId, ProviderSyncFindingStatus.RESOLVED)]));
  });

  it('raises SLOT_NOT_SETTLED once over two runs on a covered slot the feed called final a typical game length ago, naming its event, and the root admin\'s Complete resolves it with no run in between', async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    const rootAdminId = (await createTestUser({ isRootAdmin: true })).user.id;
    const finished = await coveredSlotEnded(league, 2 * HOUR);
    await setSlotStatusByHand(prisma, [finished.seasonSlotId], SeasonSlotStatus.IN_PROGRESS, rootAdminId);
    await prisma.sportEventSlot.update({ where: { id: finished.event.sportEventSlotId }, data: { feedFinalAt: at(-TYPICAL_GAME_MINUTES * MINUTE - 30_000) } });
    const { provider, syncTick, advance } = await realTick();
    const notSettled = () => prisma.providerSyncFinding.findMany({
      where: { kind: ProviderSyncFindingKind.SLOT_NOT_SETTLED, sportLeagueId: league.sportLeagueId },
      select: { status: true, severity: true, providerId: true, sportEventId: true, seasonSlotId: true, seenCount: true },
    });

    await syncTick.tick();
    advance(60_000);
    await syncTick.tick();
    expect(await notSettled()).toEqual([{ status: ProviderSyncFindingStatus.OPEN, severity: 'WARNING', providerId: provider.id, sportEventId: finished.event.id, seasonSlotId: finished.seasonSlotId, seenCount: 2 }]);

    await setSlotStatusByHand(prisma, [finished.seasonSlotId], SeasonSlotStatus.COMPLETED, rootAdminId);
    expect(await notSettled()).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.RESOLVED })]);
  });

  it('raises SEASON_SCHEDULE_NOT_COMPLETE on a Season not stated complete once its last real slot an event plays is finished, and the next run resolves it once the feed adds a slot still to start (#2644)', async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    const finished = await linkedEventStarting(league, at(-5 * 24 * HOUR), at(-4 * 24 * HOUR));
    await setEventSlotsStatusByHand(prisma, finished.id, SeasonSlotStatus.COMPLETED, (await createTestUser({ isRootAdmin: true })).user.id);
    const { provider, syncTick, advance } = await realTick();
    const notComplete = () => prisma.providerSyncFinding.findMany({
      where: { kind: ProviderSyncFindingKind.SEASON_SCHEDULE_NOT_COMPLETE, sportLeagueId: league.sportLeagueId },
      select: { status: true, providerId: true, sportLeagueSeasonId: true },
    });

    await syncTick.tick();
    expect(await notComplete()).toEqual([{ status: ProviderSyncFindingStatus.OPEN, providerId: provider.id, sportLeagueSeasonId: finished.sportLeagueSeasonId }]);

    const added = await linkedEventStarting(league, at(24 * HOUR));
    expect(added.sportLeagueSeasonId).toBe(finished.sportLeagueSeasonId);
    advance(60_000);
    await syncTick.tick();
    expect(await notComplete()).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.RESOLVED })]);
  });

  it('shows a slot whose settle job failed for good once: the run after the failure resolves the slot\'s SLOT_NOT_SETTLED, none is raised while the failure is open, and one is raised again once a root admin closes it (#3546)', async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    const rootAdminId = (await createTestUser({ isRootAdmin: true })).user.id;
    const finished = await coveredSlotEnded(league, 2 * HOUR);
    await setSlotStatusByHand(prisma, [finished.seasonSlotId], SeasonSlotStatus.IN_PROGRESS, rootAdminId);
    await prisma.sportEventSlot.update({ where: { id: finished.event.sportEventSlotId }, data: { feedFinalAt: at(-TYPICAL_GAME_MINUTES * MINUTE - 30_000) } });
    const { syncTick, advance } = await realTick();
    const notSettled = async () => (await prisma.providerSyncFinding.findMany({
      where: { kind: ProviderSyncFindingKind.SLOT_NOT_SETTLED, seasonSlotId: finished.seasonSlotId },
      select: { status: true }, orderBy: { firstSeenAt: 'asc' },
    })).map((row) => row.status);

    await syncTick.tick();
    expect(await notSettled()).toEqual([ProviderSyncFindingStatus.OPEN]);

    const settle = systemJobRequests(getAppPrisma()).request(BackgroundJobType.SETTLE_SLOT_CONTESTS, { seasonSlotId: finished.seasonSlotId, sportEventId: finished.event.id, settleAt: at(-HOUR).toISOString() }, { dedupeKey: null });
    const failedId = await failedJob(getAppPrisma(), settle, JobErrorType.BAD_DATA);
    advance(60_000);
    await syncTick.tick();
    advance(60_000);
    await syncTick.tick();
    expect(await notSettled()).toEqual([ProviderSyncFindingStatus.RESOLVED]);

    await prisma.backgroundJob.update({ where: { id: failedId }, data: { status: BackgroundJobStatus.CLOSED, closedAt: new Date(), closedByUserId: rootAdminId } });
    advance(60_000);
    await syncTick.tick();
    expect((await notSettled()).filter((status) => status === ProviderSyncFindingStatus.OPEN)).toHaveLength(1);
  });

  it('raises NEXT_SEASON_MISSING once over two runs on a league whose Season ends inside the platform lead with none after it, and resolves it on the run after the next Season is there', async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    await ensureChampionshipYears(prisma, [2094, 2095]);
    await prisma.sportLeagueSeason.create({ data: { sportLeagueId: league.sportLeagueId, name: '2094', championshipYear: 2094, startsAt: at(-200 * 24 * HOUR), endsAt: at(30 * 24 * HOUR) } });
    const { provider, syncTick, advance } = await realTick();
    const nextSeason = () => prisma.providerSyncFinding.findMany({
      where: { kind: ProviderSyncFindingKind.NEXT_SEASON_MISSING, sportLeagueId: league.sportLeagueId },
      select: { status: true, severity: true, providerId: true, sportEventId: true, seenCount: true },
    });

    await syncTick.tick();
    advance(60_000);
    await syncTick.tick();
    expect(await nextSeason()).toEqual([{ status: ProviderSyncFindingStatus.OPEN, severity: 'WARNING', providerId: provider.id, sportEventId: null, seenCount: 2 }]);

    await prisma.sportLeagueSeason.create({ data: { sportLeagueId: league.sportLeagueId, name: '2095', championshipYear: 2095, startsAt: at(60 * 24 * HOUR), endsAt: at(400 * 24 * HOUR) } });
    advance(60_000);
    await syncTick.tick();
    expect(await nextSeason()).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.RESOLVED })]);
  });
});

/**
 * A linked event of the league whose one Season slot ended `endedAgoMs` before NOW, covered by a
 * contest in `status`; the event's slot and its Season slot.
 */
async function coveredSlotEnded(league: SyncedLeagueRef, endedAgoMs: number, status: ContestStatus = ContestStatus.ACTIVE) {
  const event = await linkedEventStarting(league, at(-endedAgoMs - 3 * HOUR), at(-endedAgoMs));
  const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await getPrisma().sportEventSlot.findUniqueOrThrow({ where: { id: event.sportEventSlotId }, select: { sportLeagueSeasonCompetitionSlotId: true } });
  await playerPickContestOn(event.id, status);
  return { event, seasonSlotId };
}

describe('the covered Season slots past their start with no Games (#2383, #3064)', () => {
  it('reads a slot a live or open contest covers, still scheduled or in progress, started, with no Game, and none with a Game, completed, cancelled, not yet started, covered only by a settled contest, or a test slot', async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    const rootAdminId = (await createTestUser({ isRootAdmin: true })).user.id;
    const empty = await coveredSlotEnded(league, HOUR);
    const open = await coveredSlotEnded(league, 2 * HOUR, ContestStatus.OPEN);
    await setSlotStatusByHand(prisma, [open.seasonSlotId], SeasonSlotStatus.IN_PROGRESS, rootAdminId);
    const played = await coveredSlotEnded(league, HOUR);
    await gameOf(played.event, { status: MatchStatus.COMPLETED, scheduledDate: at(-2 * HOUR) });
    const completed = await coveredSlotEnded(league, HOUR);
    await setSlotStatusByHand(prisma, [completed.seasonSlotId], SeasonSlotStatus.COMPLETED, rootAdminId);
    const cancelled = await coveredSlotEnded(league, HOUR);
    await setSlotStatusByHand(prisma, [cancelled.seasonSlotId], SeasonSlotStatus.CANCELLED, rootAdminId);
    await coveredSlotEnded(league, -4 * HOUR);
    const started = await coveredSlotEnded(league, -HOUR);
    await coveredSlotEnded(league, HOUR, ContestStatus.COMPLETED);
    const testSlot = await coveredSlotEnded(league, HOUR);
    await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: testSlot.seasonSlotId }, data: { isTestData: true, label: 'a test slot' } });

    const { result: slots, statements } = await recordStatements(() => integrationAdapters().syncDueWork.findCoveredSlotsWithoutGames({ leagues: [league], now: NOW }));

    expect(slots).toEqual(expect.arrayContaining([
      { sportLeagueId: league.sportLeagueId, seasonSlotId: empty.seasonSlotId, startsAt: at(-4 * HOUR), endsAt: at(-HOUR) },
      { sportLeagueId: league.sportLeagueId, seasonSlotId: open.seasonSlotId, startsAt: at(-5 * HOUR), endsAt: at(-2 * HOUR) },
      { sportLeagueId: league.sportLeagueId, seasonSlotId: started.seasonSlotId, startsAt: at(-2 * HOUR), endsAt: at(HOUR) },
    ]));
    expect(slots).toHaveLength(3);
    // The day-only slots near now, then the covered slots with their leagues' time zones for their ends (season, league, #3570).
    expectAtMostStatements(statements, 4);
    await expect(findUnindexedScans(statements.map(({ sql }) => ({ sql, test: 'SyncDueWorkReader.findCoveredSlotsWithoutGames' })))).resolves.toEqual([]);
  });

  it("reads a covered slot whose start came as a day only once its day has begun in its league's time zone, though it has not started, and not one whose day has not begun there (#3097)", async () => {
    const prisma = getPrisma();
    const dayOnly = async (league: SyncedLeagueRef, day: string) => {
      const covered = await coveredSlotEnded(league, -2 * 24 * HOUR);
      await dateSyncedSlot(prisma, covered.seasonSlotId, { startsAt: new Date(`${day}T00:00:00Z`), startsAtPrecision: StartPrecision.DATE, endsAt: at(2 * 24 * HOUR) });
      return covered;
    };
    const league = await syncedLeague();
    await prisma.sportLeague.update({ where: { id: league.sportLeagueId }, data: { timeZone: 'Asia/Tokyo' } });
    // At 18:00 UTC on 1 May Tokyo's 2 May has begun (at 15:00 UTC), though its stored day is still ahead, and its 3 May has not.
    const today = await dayOnly(league, '2027-05-02');
    await dayOnly(league, '2027-05-03');

    const slots = await integrationAdapters().syncDueWork.findCoveredSlotsWithoutGames({ leagues: [league], now: NOW });

    expect(slots.map((slot) => slot.seasonSlotId)).toEqual([today.seasonSlotId]);
  });

  it('reads nothing, sending no statement, when the tick names no league', async () => {
    const { result, statements } = await recordStatements(() => integrationAdapters().syncDueWork.findCoveredSlotsWithoutGames({ leagues: [], now: NOW }));

    expect(result).toEqual([]);
    expect(statements).toHaveLength(0);
  });

  it('reads in the same statements however many leagues have covered slots with no Games', async () => {
    const leagues: SyncedLeagueRef[] = [];
    await expectSameStatementCount({
      seed: async (count) => {
        for (let index = 0; index < count; index += 1) {
          const league = await syncedLeague();
          leagues.push(league);
          await coveredSlotEnded(league, HOUR);
        }
        return integrationAdapters().syncDueWork;
      },
      call: (reader) => reader.findCoveredSlotsWithoutGames({ leagues, now: NOW }),
      rowsShown: (slots) => slots.length,
    });
  });
});

/** A contest in `status` covering every one of the events, as a whole-playoff contest covers its rounds. */
async function contestOver(sportEventIds: string[], status: ContestStatus = ContestStatus.ACTIVE) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const customerLeague = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `SW${suffix.toUpperCase()}`, name: `Starts ${suffix}` } });
  return createContestRow(prisma, integrationAdapters().contests, {
    leagueId: customerLeague.id, sportEventIds, name: `Playoffs ${suffix}`, status, contestType: ContestType.CLUTCH_CARD,
  });
}

/** The Season slot of an event's one slot. */
async function seasonSlotOf(event: { sportEventSlotId: string }): Promise<string> {
  const slot = await getPrisma().sportEventSlot.findUniqueOrThrow({ where: { id: event.sportEventSlotId }, select: { sportLeagueSeasonCompetitionSlotId: true } });
  return slot.sportLeagueSeasonCompetitionSlotId;
}

/** The event's rounds written by the one FIELD round writer, as the feed's or a root admin's score is, with no golfer's line. */
async function scoreRounds(sportEventId: string, roundNumbers: readonly number[], status: MatchStatus, cancelUnfinished = false): Promise<void> {
  await integrationOwners().events.fieldGames.applyResults(sportEventId, { standingsBefore: await integrationOwners().events.fieldGames.findStandings(sportEventId),
    writtenAt: NOW,
    games: roundNumbers.map((roundNumber) => ({ roundNumber, status, completedAt: status === MatchStatus.COMPLETED ? NOW : null, sides: [] })),
    standings: [],
    ...(cancelUnfinished && { cancelUnfinished }),
  });
}

/** A linked event of the league in `status`, ended `endedAgoMs` ago, its rounds 1 and 2 decided as given. */
async function endedTournament(league: SyncedLeagueRef, endedAgoMs: number, status: SportEventStatus = SportEventStatus.COMPLETED) {
  const event = await linkedEventStarting(league, at(-endedAgoMs - 4 * 24 * HOUR), at(-endedAgoMs));
  await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status, endDate: at(-endedAgoMs), endDatePrecision: StartPrecision.DATE_TIME } });
  return { ...event, seasonSlotId: await seasonSlotOf(event) };
}

/** A completed linked event of the league whose feed states only its last day (#3570): stored at 00:00 UTC of `lastDay`. */
async function endedOnDay(league: SyncedLeagueRef, lastDay: string) {
  const endDate = new Date(`${lastDay}T00:00:00.000Z`);
  const event = await linkedEventStarting(league, new Date(endDate.getTime() - 4 * 24 * HOUR), endDate);
  await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.COMPLETED, endDate, endDatePrecision: StartPrecision.DATE } });
  return event;
}

describe('the completed FIELD events within their correction window (#3523)', () => {
  it('reads each completed event of the leagues that ended within its league\'s window with its rounds neither scored nor called off, and none past the window, still in progress, or of a league not read', async () => {
    const [league, other] = [await syncedLeague(), await syncedLeague()];
    const missing = await endedTournament(league, 6 * HOUR);
    await scoreRounds(missing.id, [1], MatchStatus.COMPLETED);
    await scoreRounds(missing.id, [2], MatchStatus.CANCELLED);
    const decided = await endedTournament(league, 6 * HOUR);
    await scoreRounds(decided.id, [1, 2], MatchStatus.COMPLETED);
    await scoreRounds(decided.id, [], MatchStatus.CANCELLED, true);
    const pastWindow = await endedTournament(league, (STAT_CORRECTION_HOURS + 1) * HOUR);
    const playing = await endedTournament(league, 6 * HOUR, SportEventStatus.IN_PROGRESS);
    const otherLeagues = await endedTournament(other, 6 * HOUR);
    const endedSince = at(-STAT_CORRECTION_HOURS * HOUR);

    const events = await integrationAdapters().syncDueWork.findCompletedFieldEvents({ leagues: [{ ...league, endedSince }] });

    expect(events.map((event) => event.sportEventId).sort()).toEqual([missing.id, decided.id].sort());
    expect(events.find((event) => event.sportEventId === missing.id)).toEqual({
      sportLeagueId: league.sportLeagueId, sportEventId: missing.id, undecidedRounds: [{ seasonSlotId: missing.seasonSlotId, roundNumber: 3 }, { seasonSlotId: missing.seasonSlotId, roundNumber: 4 }],
    });
    expect(events.find((event) => event.sportEventId === decided.id)?.undecidedRounds).toEqual([]);
    expect([pastWindow.id, playing.id, otherLeagues.id].filter((id) => events.some((event) => event.sportEventId === id))).toEqual([]);
  });

  it('reads a completed event with a day-only end while its window, counted from the end of its last day in the league\'s zone, is open, though its stored 00:00 UTC is past the window (#3570)', async () => {
    const league = await syncedLeague();
    // The window opened 48 hours before NOW: 2027-04-29T18:00Z, after the 29th's stored 00:00 UTC.
    const endedOnThe29th = await endedOnDay(league, '2027-04-29');
    const endedOnThe28th = await endedOnDay(league, '2027-04-28');

    const events = await integrationAdapters().syncDueWork.findCompletedFieldEvents({ leagues: [{ ...league, endedSince: at(-STAT_CORRECTION_HOURS * HOUR) }] });

    expect(events.map((event) => event.sportEventId)).toEqual([endedOnThe29th.id]);
    expect(events.some((event) => event.sportEventId === endedOnThe28th.id)).toBe(false);
  });

  it('reads in the same statements however many leagues have completed events in their window', async () => {
    const leagues: (SyncedLeagueRef & { endedSince: Date })[] = [];
    await expectSameStatementCount({
      seed: async (count) => {
        for (let index = 0; index < count; index += 1) {
          const league = await syncedLeague();
          leagues.push({ ...league, endedSince: at(-STAT_CORRECTION_HOURS * HOUR) });
          await endedTournament(league, HOUR);
        }
        return integrationAdapters().syncDueWork;
      },
      call: (reader) => reader.findCompletedFieldEvents({ leagues }),
      rowsShown: (events) => events.length,
    });
  });
});

describe('ProviderSyncFindingRepository.resolveEventRoundNotScored', () => {
  it('[leaves-others] ProviderSyncFindingRepository.resolveEventRoundNotScored: a round write leaving the event\'s slot with no round undecided resolves its own finding at the write\'s time, and leaves it open while a round is undecided and another event\'s finding open', async () => {
    const league = await syncedLeague();
    const provider = await getPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true } });
    const [scored, other] = [await endedTournament(league, HOUR), await endedTournament(league, HOUR)];
    await integrationOwners().ingestion.providerSyncFindings.raise([scored, other].map((event) => ({
      kind: ProviderSyncFindingKind.EVENT_ROUND_NOT_SCORED, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: league.sportLeagueId,
      sportEventId: event.id, seasonSlotId: event.seasonSlotId, providerId: provider.id, providerValue: null, providerValueName: null,
    })), at(-HOUR));
    const statuses = async () => Object.fromEntries((await getPrisma().providerSyncFinding.findMany({
      where: { kind: ProviderSyncFindingKind.EVENT_ROUND_NOT_SCORED, sportLeagueId: league.sportLeagueId },
      select: { sportEventId: true, status: true, statusChangedAt: true },
    })).map((row) => [row.sportEventId === scored.id ? 'scored' : 'other', { status: row.status, at: row.statusChangedAt }]));

    await scoreRounds(scored.id, [1, 2, 3], MatchStatus.COMPLETED);
    expect((await statuses())['scored'].status).toBe(ProviderSyncFindingStatus.OPEN);
    await scoreRounds(scored.id, [4], MatchStatus.COMPLETED);
    expect(await statuses()).toEqual({ scored: { status: ProviderSyncFindingStatus.RESOLVED, at: NOW }, other: { status: ProviderSyncFindingStatus.OPEN, at: at(-HOUR) } });
    // The predicate is the one the write and the check share: called directly, it resolves nothing more.
    await expect(asWriteRoute(() => integrationOwners().ingestion.providerSyncFindings.resolveEventRoundNotScored(other.id, NOW))).resolves.toBe(0);
  });
});

describe('the covered Season slots whose play is over and not settled (#3301)', () => {
  it('reads a covered slot still scheduled or in progress whose event the feed called final, or whose every Match is decided, and none with a Match to play, completed, covered only by a settled contest, or a test slot', async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    const rootAdminId = (await createTestUser({ isRootAdmin: true })).user.id;
    const calledFinal = await coveredSlotEnded(league, HOUR);
    await prisma.sportEventSlot.update({ where: { id: calledFinal.event.sportEventSlotId }, data: { feedFinalAt: at(-HOUR) } });
    const decided = await coveredSlotEnded(league, HOUR);
    const decidedGame = await gameOf(decided.event, { status: MatchStatus.COMPLETED, scheduledDate: at(-3 * HOUR) });
    await getAppPrisma().$transaction((tx) => moveMatchStatus(tx, [decidedGame.sportEventRoundMatchId], { from: [MatchStatus.SCHEDULED], to: MatchStatus.COMPLETED }));
    const playing = await coveredSlotEnded(league, HOUR);
    await gameOf(playing.event, { status: MatchStatus.IN_PROGRESS, scheduledDate: at(-HOUR) });
    const completed = await coveredSlotEnded(league, HOUR);
    await prisma.sportEventSlot.update({ where: { id: completed.event.sportEventSlotId }, data: { feedFinalAt: at(-HOUR) } });
    await setSlotStatusByHand(prisma, [completed.seasonSlotId], SeasonSlotStatus.COMPLETED, rootAdminId);
    const settledContest = await coveredSlotEnded(league, HOUR, ContestStatus.COMPLETED);
    await prisma.sportEventSlot.update({ where: { id: settledContest.event.sportEventSlotId }, data: { feedFinalAt: at(-HOUR) } });

    const slots = await integrationAdapters().syncDueWork.findCoveredSlotsAwaitingSettle({ leagues: [league] });

    expect(slots.map((slot) => slot.seasonSlotId).sort()).toEqual([calledFinal.seasonSlotId, decided.seasonSlotId].sort());
    expect(slots.find((slot) => slot.seasonSlotId === decided.seasonSlotId)).toEqual(expect.objectContaining({
      sportLeagueId: league.sportLeagueId, sportEventId: decided.event.id, status: SeasonSlotStatus.SCHEDULED, matchStatuses: [MatchStatus.COMPLETED], feedFinalAt: null,
    }));
  });

  it('reads in the same statements however many leagues have covered slots whose play is over', async () => {
    const leagues: SyncedLeagueRef[] = [];
    await expectSameStatementCount({
      seed: async (count) => {
        for (let index = 0; index < count; index += 1) {
          const league = await syncedLeague();
          leagues.push(league);
          const slot = await coveredSlotEnded(league, HOUR);
          await getPrisma().sportEventSlot.update({ where: { id: slot.event.sportEventSlotId }, data: { feedFinalAt: at(-HOUR) } });
        }
        return integrationAdapters().syncDueWork;
      },
      call: (reader) => reader.findCoveredSlotsAwaitingSettle({ leagues }),
      rowsShown: (slots) => slots.length,
    });
  });
});

describe('the covered Season slots with no posted start (#3064)', () => {
  it('reads a slot an open or live contest covers with no start, with the slots each covering contest plays before it in play order, and none with a start, covered only by a settled contest, or completed', async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    const rootAdminId = (await createTestUser({ isRootAdmin: true })).user.id;
    // The playoffs' first round played; its second a slot the sync has not dated yet.
    const roundOne = await linkedEventStarting(league, at(-30 * HOUR), at(-26 * HOUR));
    const roundTwo = await linkUndatedSyncedSlot(prisma, roundOne);
    await setSlotStatusByHand(prisma, [await seasonSlotOf(roundOne)], SeasonSlotStatus.COMPLETED, rootAdminId);
    // A final the feed dated months ahead is played after round 2, so it is not among its earlier slots.
    const final = await linkedEventStarting(league, at(30 * 24 * HOUR), at(30 * 24 * HOUR + 3 * HOUR));
    await contestOver([final.id, roundOne.id]);
    // Another league event's undated round, each covered as named; their dated first rounds have a start.
    const undatedRoundOf = async () => {
      const event = await linkedEventStarting(league, at(-60 * 24 * HOUR), at(-60 * 24 * HOUR + 3 * HOUR));
      await setSlotStatusByHand(prisma, [await seasonSlotOf(event)], SeasonSlotStatus.COMPLETED, rootAdminId);
      return { event, seasonSlotId: await linkUndatedSyncedSlot(prisma, event) };
    };
    const settledOnly = await undatedRoundOf();
    await contestOver([settledOnly.event.id], ContestStatus.COMPLETED);
    const completed = await undatedRoundOf();
    await setSlotStatusByHand(prisma, [completed.seasonSlotId], SeasonSlotStatus.COMPLETED, rootAdminId);
    await contestOver([completed.event.id]);

    const { result: slots, statements } = await recordStatements(() => integrationAdapters().syncDueWork.findCoveredSlotsWithoutStart({ leagues: [league] }));

    expect(slots).toEqual([{
      sportLeagueId: league.sportLeagueId,
      seasonSlotId: roundTwo,
      dayOnlyStart: null,
      windowStartsAt: null,
      coveringContests: [{ earlierSlots: [{ status: SeasonSlotStatus.COMPLETED, startsAt: at(-30 * HOUR), endsAt: at(-26 * HOUR) }] }],
    }]);
    await expect(findUnindexedScans(statements.map(({ sql }) => ({ sql, test: 'SyncDueWorkReader.findCoveredSlotsWithoutStart' })))).resolves.toEqual([]);
  });

  it('reads a covered slot whose start came as a day only, with that day, as a slot still missing its time', async () => {
    const league = await syncedLeague();
    const prisma = getPrisma();
    const day = new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), NOW.getUTCDate() + 3));
    const tournament = await linkedEventStarting(league, at(3 * 24 * HOUR), at(4 * 24 * HOUR));
    const seasonSlotId = await seasonSlotOf(tournament);
    await dateSyncedSlot(prisma, seasonSlotId, { startsAt: day, startsAtPrecision: StartPrecision.DATE, endsAt: at(4 * 24 * HOUR) });
    await contestOver([tournament.id]);

    const slots = await integrationAdapters().syncDueWork.findCoveredSlotsWithoutStart({ leagues: [league] });

    expect(slots).toEqual([{ sportLeagueId: league.sportLeagueId, seasonSlotId, dayOnlyStart: day, windowStartsAt: null, coveringContests: [{ earlierSlots: [] }] }]);
  });

  it('reads nothing, sending no statement, when the tick names no league', async () => {
    const { result, statements } = await recordStatements(() => integrationAdapters().syncDueWork.findCoveredSlotsWithoutStart({ leagues: [] }));

    expect(result).toEqual([]);
    expect(statements).toHaveLength(0);
  });

  it('reads in the same statements however many leagues have covered slots with no start', async () => {
    const leagues: SyncedLeagueRef[] = [];
    await expectSameStatementCount({
      seed: async (count) => {
        for (let index = 0; index < count; index += 1) {
          const league = await syncedLeague();
          leagues.push(league);
          const event = await linkedEventStarting(league, at(-30 * HOUR), at(-26 * HOUR));
          await linkUndatedSyncedSlot(getPrisma(), event);
          await contestOver([event.id]);
        }
        return integrationAdapters().syncDueWork;
      },
      call: (reader) => reader.findCoveredSlotsWithoutStart({ leagues }),
      rowsShown: (slots) => slots.length,
    });
  });
});

/** Sets a Game 1's kickoff, which is its Match's (`gameKickoffOf`), as the feed's Game sync would, with how precise the feed sent it. */
async function kickoffOf(game: { sportEventRoundMatchId: string }, kickoff: Date, precision: StartPrecision = StartPrecision.DATE_TIME): Promise<void> {
  await seedUnit(getPrisma(), async () => adaptersOver(getPrisma()).sportEventRoundMatches.edit(game.sportEventRoundMatchId, { kickoff: { scheduled: { scheduledDate: kickoff, scheduledDatePrecision: precision }, source: FEED_SOURCE } }));
}

describe('the covered Games with no kickoff (#3064)', () => {
  it('reads a covered Game whose kickoff the feed sent as a day with no time, its time missing (#3068), and not one sent with its time', async () => {
    const league = await syncedLeague();
    const soon = await linkedEventStarting(league, at(10 * HOUR));
    await contestOver([soon.id]);
    const dayOnly = await gameOf(soon, { status: MatchStatus.SCHEDULED, scheduledDate: null });
    await mapGame(dayOnly.id, 'day-only-1');
    await kickoffOf(dayOnly, at(10 * HOUR), StartPrecision.DATE);
    const timed = await gameOf(soon, { status: MatchStatus.SCHEDULED, scheduledDate: null });
    await kickoffOf(timed, at(10 * HOUR));

    const { result: games, statements } = await recordStatements(() => integrationAdapters().syncDueWork.findUndatedCoveredGames({ leagues: [league], horizonEnd: at(48 * HOUR) }));

    expect(games.map((game) => game.providerGameIds)).toEqual([[{ providerCode: ProviderCode.BALLDONTLIE, externalId: 'day-only-1' }]]);
    await expect(findUnindexedScans(statements.map(({ sql }) => ({ sql, test: 'SyncDueWorkReader.findUndatedCoveredGames' })))).resolves.toEqual([]);
  });

  it('reads a scheduled Game with no kickoff in a covered slot starting within the horizon, with its Match and provider id, and none with a kickoff, cancelled, moved, of a slot beyond the horizon, uncovered, or of a test slot', async () => {
    const league = await syncedLeague();
    const soon = await linkedEventStarting(league, at(10 * HOUR));
    await contestOver([soon.id]);
    const undated = await gameOf(soon, { status: MatchStatus.SCHEDULED, scheduledDate: null });
    await mapGame(undated.id, 'undated-1');
    const dated = await gameOf(soon, { status: MatchStatus.SCHEDULED, scheduledDate: at(10 * HOUR) });
    // Game 1's kickoff is its Match's (`gameKickoffOf`).
    await kickoffOf(dated, at(10 * HOUR));
    const far = await linkedEventStarting(league, at(72 * HOUR));
    await contestOver([far.id]);
    await gameOf(far, { status: MatchStatus.SCHEDULED, scheduledDate: null });
    const uncovered = await linkedEventStarting(league, at(10 * HOUR));
    await gameOf(uncovered, { status: MatchStatus.SCHEDULED, scheduledDate: null });
    await gameOf(soon, { status: MatchStatus.CANCELLED, scheduledDate: null });
    const moved = await gameOf(soon, { status: MatchStatus.SCHEDULED, scheduledDate: null });
    const movedTo = await gameOf(far, { status: MatchStatus.SCHEDULED, scheduledDate: at(80 * HOUR) });
    // The sync records that the provider moved this Game to another week.
    await syncGameMoved(getPrisma(), moved, movedTo.id);
    const testEvent = await linkedEventStarting(league, at(10 * HOUR));
    await getPrisma().sportLeagueSeasonCompetitionSlot.update({ where: { id: await seasonSlotOf(testEvent) }, data: { isTestData: true, label: 'a test slot' } });
    await contestOver([testEvent.id]);
    await gameOf(testEvent, { status: MatchStatus.SCHEDULED, scheduledDate: null });

    const { result: games, statements } = await recordStatements(() => integrationAdapters().syncDueWork.findUndatedCoveredGames({ leagues: [league], horizonEnd: at(48 * HOUR) }));

    expect(games).toEqual([{
      sportEventId: soon.id,
      sportLeagueId: league.sportLeagueId,
      gameNumber: 1,
      match: { status: MatchStatus.SCHEDULED, games: [{ gameNumber: 1, status: MatchStatus.SCHEDULED }] },
      providerGameIds: [{ providerCode: ProviderCode.BALLDONTLIE, externalId: 'undated-1' }],
    }]);
    await expect(findUnindexedScans(statements.map(({ sql }) => ({ sql, test: 'SyncDueWorkReader.findUndatedCoveredGames' })))).resolves.toEqual([]);
  });

  it('reads nothing, sending no statement, when the tick names no league', async () => {
    const { result, statements } = await recordStatements(() => integrationAdapters().syncDueWork.findUndatedCoveredGames({ leagues: [], horizonEnd: at(48 * HOUR) }));

    expect(result).toEqual([]);
    expect(statements).toHaveLength(0);
  });

  it('reads in the same statements however many leagues have covered Games with no kickoff', async () => {
    const leagues: SyncedLeagueRef[] = [];
    await expectSameStatementCount({
      seed: async (count) => {
        for (let index = 0; index < count; index += 1) {
          const league = await syncedLeague();
          leagues.push(league);
          const event = await linkedEventStarting(league, at(10 * HOUR));
          await contestOver([event.id]);
          const game = await gameOf(event, { status: MatchStatus.SCHEDULED, scheduledDate: null });
          await mapGame(game.id, `undated-${index}-${randomUUID().slice(0, 6)}`);
        }
        return integrationAdapters().syncDueWork;
      },
      call: (reader) => reader.findUndatedCoveredGames({ leagues, horizonEnd: at(48 * HOUR) }),
      rowsShown: (games) => games.length,
    });
  });
});

describe('the Games past a timed kickoff (#3068)', () => {
  it('reads a synced Game still scheduled whose timed kickoff is in the window, with that kickoff and its provider id, and none sent as a day only, under way, moved, or with a kickoff outside the window', async () => {
    const league = await syncedLeague();
    const event = await linkedEventStarting(league, at(-2 * HOUR));
    const late = await gameOf(event, { status: MatchStatus.SCHEDULED, scheduledDate: null });
    await mapGame(late.id, 'late-1');
    await kickoffOf(late, at(-HOUR));
    await kickoffOf(await gameOf(event, { status: MatchStatus.SCHEDULED, scheduledDate: null }), at(-HOUR), StartPrecision.DATE);
    await kickoffOf(await gameOf(event, { status: MatchStatus.IN_PROGRESS, scheduledDate: null }), at(-HOUR));
    await kickoffOf(await gameOf(event, { status: MatchStatus.SCHEDULED, scheduledDate: null }), at(-13 * HOUR));
    await kickoffOf(await gameOf(event, { status: MatchStatus.SCHEDULED, scheduledDate: null }), at(-10 * MINUTE));
    const moved = await gameOf(event, { status: MatchStatus.SCHEDULED, scheduledDate: null });
    await kickoffOf(moved, at(-HOUR));
    // The sync records that the provider moved this Game to another week.
    await syncGameMoved(getPrisma(), moved, late.id);

    const { result: games, statements } = await recordStatements(() => integrationAdapters().syncDueWork.findGamesPastKickoff({ leagues: [league], from: at(-12 * HOUR), to: at(-30 * MINUTE) }));

    expect(games).toEqual([{
      sportEventId: event.id,
      sportLeagueId: league.sportLeagueId,
      status: MatchStatus.SCHEDULED,
      kickoff: { at: at(-HOUR), precision: StartPrecision.DATE_TIME },
      placedAt: late.createdAt,
      providerGameIds: [{ providerCode: ProviderCode.BALLDONTLIE, externalId: 'late-1' }],
    }]);
    await expect(findUnindexedScans(statements.map(({ sql }) => ({ sql, test: 'SyncDueWorkReader.findGamesPastKickoff' })))).resolves.toEqual([]);
  });

  it('reads nothing, sending no statement, when the tick names no league', async () => {
    const { result, statements } = await recordStatements(() => integrationAdapters().syncDueWork.findGamesPastKickoff({ leagues: [], from: at(-12 * HOUR), to: at(-30 * MINUTE) }));

    expect(result).toEqual([]);
    expect(statements).toHaveLength(0);
  });
});
