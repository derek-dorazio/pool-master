import { randomUUID } from 'node:crypto';
import { autoAssignEventSlotPrices, autoAssignEventSlotTiers, listSportLeagueSyncs, loadProviderDocument, releaseEvent, type Client } from '@poolmaster/contract/sdk';
import { documentSetOf, finishPositionDocuments, sendDocumentSet, SendOutcome, shiftedDocument, strokePlayDocuments, type DocumentSet, type FinishPositionEvent, type StrokePlayEvent } from '@poolmaster/test-data-documents';
import { Sport } from '@poolmaster/shared/domain';
import { buildRegisteredUser, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma, getFunctionalRunId } from './setup';
import { standardPricingFor } from './standard-pricing';
import { tierSetSlotPath } from './tier-set-slot';
import { unmappedSlotFor } from '../support/sync-slots';
import { deleteTestDataLeagues, testDataLeague, testDataSetOf } from '../support/test-data-league';

// Test data as documents (#3290): the sender loads a document set through the API as a root admin
// does, with its dates moved by one whole number of weeks, and a second run sends nothing new.

const RUN = getFunctionalRunId().slice(0, 8);
const DAY = 24 * 60 * 60 * 1000;
const GOLFERS = ['Ada Stone', 'Bea Lake', 'Cy Reed', 'Dee Marsh', 'Eve Hart', 'Flo Pine'] as const;

afterEach(async () => {
  await deleteTestDataLeagues(getFunctionalPrisma());
  await cleanupFunctionalData();
});

afterAll(async () => {
  await disconnectFunctionalPrisma();
});

async function rootAdmin(): Promise<Client> {
  const admin = await buildRegisteredUser({ displayName: `Test Data Admin ${RUN}` });
  await promoteToRootAdmin(admin);
  return admin.client;
}

/** A golf league of the test's own, with one tournament slot no provider maps yet, and a set of last season's tournament for it. */
async function golfLeagueAndItsSet(startDay: string): Promise<{ sportLeagueId: string; set: DocumentSet; event: StrokePlayEvent }> {
  const database = getFunctionalPrisma();
  const league = await testDataLeague(database, { sport: Sport.GOLF, name: `Test Data ${RUN} L${randomUUID().slice(0, 8)}` });
  const slot = await unmappedSlotFor(database, { sportLeagueId: league.sportLeagueId, seasonIds: [league.seasonId] });
  const event: StrokePlayEvent = {
    externalId: `open-${randomUUID().slice(0, 8)}`, name: `The Open ${RUN}`, slotKey: slot.key, startDay, endDay: dayOf(Date.parse(`${startDay}T00:00:00.000Z`) + 3 * DAY), rounds: 4, par: 71, holesPerRound: 18,
    field: GOLFERS.map((name, index) => ({ externalId: `g-${String(index + 1)}`, name: `${name} ${RUN}`, ranking: index + 1, rounds: [68 + index, 69 + index, 70 + index, 71 + index] })),
  };
  const set = testDataSetOf(league, strokePlayDocuments({ source: league.source, providerSeasonId: league.providerSeasonId, events: [event] }), { typicalGameMinutes: 300 });
  return { sportLeagueId: league.sportLeagueId, set, event };
}

const WEEK = 7 * DAY;
const dayOf = (instant: number) => new Date(instant).toISOString().slice(0, 10);
/** Last season's day 52 weeks before the day `msFromNow` from now falls on, and the move that brings it back to that day's start. */
function lastSeasonDay(msFromNow: number): { startDay: string; firstStartAfterMs: number; now: () => Date } {
  // The sender's clock is held at the moment the move was worked out from, so it moves exactly 52 weeks.
  const at = Date.now();
  const thisSeason = Date.parse(`${dayOf(at + msFromNow)}T00:00:00.000Z`);
  return { startDay: dayOf(thisSeason - 52 * WEEK), firstStartAfterMs: thisSeason - at, now: () => new Date(at) };
}

async function must<T>(call: Promise<{ data?: T; response?: Response }>): Promise<T> {
  const { data, response } = await call;
  if (data === undefined) throw new Error(`HTTP ${String(response?.status)}`);
  return data;
}

const outcomes = (rows: Awaited<ReturnType<typeof sendDocumentSet>>) => rows.map((row) => [row.kind, row.outcome]);

describe('SDK Functional: test data sent as documents', () => {
  it('loads a set with its dates moved by whole weeks onto a test slot it makes for each event, holds its scores until the event is released, then loads them, and a run with nothing new sends nothing', async () => {
    const client = await rootAdmin();
    const database = getFunctionalPrisma();
    // Last season's tournament moves 52 weeks, to start three days from now. The sync makes no
    // event that has started, so its documents load ahead of it; its scores load on later runs.
    const { startDay, firstStartAfterMs, now } = lastSeasonDay(3 * DAY);
    const { sportLeagueId, set, event } = await golfLeagueAndItsSet(startDay);
    const sendAt = (at: () => Date) => sendDocumentSet(set, { client, now: at, firstStartAfterMs, jobsTimeoutMs: 30_000 });

    expect(outcomes(await sendAt(now))).toEqual([
      ['EVENTS', SendOutcome.LOADED], ['FIELD', SendOutcome.LOADED],
      ['SCORES', SendOutcome.NOT_DUE], ['SCORES', SendOutcome.NOT_DUE], ['SCORES', SendOutcome.NOT_DUE], ['SCORES', SendOutcome.NOT_DUE],
    ]);
    const stored = await database.sportEvent.findFirstOrThrow({ where: { sportLeagueId }, select: { id: true, startDate: true } });
    expect(stored.startDate.getTime() - Date.parse(`${event.startDay}T00:00:00.000Z`)).toBe(52 * WEEK);
    // It lands on a test slot the sender made for its definition, never on the definition's synced slot.
    const slots = await database.sportEventSlot.findMany({ where: { sportEventId: stored.id }, select: { seasonSlot: { select: { isTestData: true, label: true } } } });
    expect(slots.map(({ seasonSlot }) => seasonSlot)).toEqual([{ isTestData: true, label: event.externalId }]);

    // A later run, two days and an hour into the tournament: the move is read back from the loaded
    // EVENTS document, not worked out from the new time, and rounds 1 and 2 are due.
    const twoRoundsIn = () => new Date(stored.startDate.getTime() + 2 * DAY + 60 * 60 * 1000);
    expect(outcomes(await sendAt(twoRoundsIn))).toEqual([
      ['EVENTS', SendOutcome.UNCHANGED], ['FIELD', SendOutcome.UNCHANGED],
      ['SCORES', SendOutcome.SUPERSEDED], ['SCORES', SendOutcome.NOT_TAKEN_NOW], ['SCORES', SendOutcome.NOT_DUE], ['SCORES', SendOutcome.NOT_DUE],
    ]);

    await release(client, stored.id);
    expect(outcomes(await sendAt(twoRoundsIn))).toEqual([
      ['EVENTS', SendOutcome.UNCHANGED], ['FIELD', SendOutcome.UNCHANGED],
      ['SCORES', SendOutcome.SUPERSEDED], ['SCORES', SendOutcome.LOADED], ['SCORES', SendOutcome.NOT_DUE], ['SCORES', SendOutcome.NOT_DUE],
    ]);
    const documents = () => database.providerDocument.count({ where: { providerLeague: { code: set.manifest.providerLeague.code } } });
    const loaded = await documents();
    expect(await database.sportEventParticipant.count({ where: { sportEventId: stored.id } })).toBe(GOLFERS.length);

    // Nothing new is due: nothing is sent.
    expect(outcomes(await sendAt(twoRoundsIn))).toEqual([
      ['EVENTS', SendOutcome.UNCHANGED], ['FIELD', SendOutcome.UNCHANGED],
      ['SCORES', SendOutcome.SUPERSEDED], ['SCORES', SendOutcome.UNCHANGED], ['SCORES', SendOutcome.NOT_DUE], ['SCORES', SendOutcome.NOT_DUE],
    ]);
    await expect(documents()).resolves.toBe(loaded);

    // The last document sent again, through the load route, writes nothing.
    const scored = () => database.sportEventRoundMatchGameSideResult.findMany({ where: { game: { match: { sportEventId: stored.id } } }, select: { id: true, score: true, updatedAt: true }, orderBy: { id: 'asc' } });
    const before = await scored();
    expect(before.filter((side) => side.score !== null)).toHaveLength(2 * GOLFERS.length);
    const { syncs } = await must(listSportLeagueSyncs({ throwOnError: false, client, path: { sportLeagueId } }));
    expect(syncs.find((sync) => sync.kind === 'SCORES')?.lastRun?.changedCount).toBeGreaterThan(0);
    await resendNewestScores(client, set, 52 * WEEK, twoRoundsIn());
    await expect(scored()).resolves.toEqual(before);
  });

  it('stores a day-only event\'s test slot start as a day, as its document states it, so the slot locks by the day rule and never from a timed midnight', async () => {
    const client = await rootAdmin();
    const database = getFunctionalPrisma();
    const { startDay, firstStartAfterMs, now } = lastSeasonDay(3 * DAY);
    const { sportLeagueId, set } = await golfLeagueAndItsSet(startDay);
    // The tournament's EVENTS document states its slot's start as a day only.
    const statedStarts = set.documents.flatMap(({ document }) => (document.kind === 'EVENTS' ? document.events.flatMap((event) => event.providerSlots.map((play) => play.startsAtPrecision)) : []));
    expect(statedStarts).toEqual(['DATE']);

    await sendDocumentSet(set, { client, now, firstStartAfterMs, jobsTimeoutMs: 30_000 });

    const slot = await database.sportLeagueSeasonCompetitionSlot.findFirstOrThrow({ where: { sportLeagueId, isTestData: true }, select: { startsAt: true, startsAtPrecision: true, lockSource: true } });
    expect([slot.startsAtPrecision, slot.lockSource]).toEqual(['DATE', 'START_DATE']);
  });

  it('stores a race described with a start time as a slot timed to that moment, so it locks the league\'s lead before the race (#3707)', async () => {
    const client = await rootAdmin();
    const database = getFunctionalPrisma();
    const { startDay, firstStartAfterMs, now } = lastSeasonDay(3 * DAY);
    const league = await testDataLeague(database, { sport: Sport.AUTO_RACING, name: `Test Data ${RUN} R${randomUUID().slice(0, 8)}` });
    const slot = await unmappedSlotFor(database, { sportLeagueId: league.sportLeagueId, seasonIds: [league.seasonId] });
    const race: FinishPositionEvent = {
      externalId: `race-${randomUUID().slice(0, 8)}`, name: `Harbour 400 ${RUN}`, slotKey: slot.key, startDay, endDay: startDay, startsAt: `${startDay}T18:00:00.000Z`,
      field: GOLFERS.map((name, index) => ({ externalId: `d-${String(index + 1)}`, name: `${name} ${RUN}`, result: { status: 'FINISHED', position: index + 1 } })),
    };
    const set = testDataSetOf(league, finishPositionDocuments({ source: league.source, providerSeasonId: league.providerSeasonId, sessionType: 'Race', events: [race] }), { typicalGameMinutes: 150 });

    await sendDocumentSet(set, { client, now, firstStartAfterMs, jobsTimeoutMs: 30_000 });

    // The race starts at 18:00 on the day the set moved to, three days from now.
    const startsAt = new Date(Date.parse(`${dayOf(Date.parse(`${startDay}T00:00:00.000Z`) + 52 * WEEK)}T18:00:00.000Z`));
    const { platformLockProfile } = await database.sportLeague.findUniqueOrThrow({ where: { id: league.sportLeagueId }, select: { platformLockProfile: { select: { leadMinutes: true } } } });
    const stored = await database.sportLeagueSeasonCompetitionSlot.findFirstOrThrow({ where: { sportLeagueId: league.sportLeagueId, isTestData: true }, select: { startsAt: true, startsAtPrecision: true, lockSource: true, locksAt: true } });
    expect(stored).toEqual({ startsAt, startsAtPrecision: 'DATE_TIME', lockSource: 'START_TIME', locksAt: new Date(startsAt.getTime() - platformLockProfile.leadMinutes * 60_000) });
  });

  it('holds scores whose round is not due, and loads nothing into a league whose sync of a kind reads another provider, saying so for each document of that kind', async () => {
    const client = await rootAdmin();
    const { startDay, firstStartAfterMs, now } = lastSeasonDay(14 * DAY);
    const { set } = await golfLeagueAndItsSet(startDay);
    const { set: other } = await golfLeagueAndItsSet(startDay);
    // The second set's league is the first's: its EVENTS sync then reads the first set's provider league.
    // Two weeks ahead, no round is due yet.
    expect(outcomes(await sendDocumentSet(set, { client, now, firstStartAfterMs, jobsTimeoutMs: 30_000 }))).toEqual([
      ['EVENTS', SendOutcome.LOADED], ['FIELD', SendOutcome.LOADED],
      ['SCORES', SendOutcome.NOT_DUE], ['SCORES', SendOutcome.NOT_DUE], ['SCORES', SendOutcome.NOT_DUE], ['SCORES', SendOutcome.NOT_DUE],
    ]);
    const crossed = documentSetOf({ ...other.manifest, sportLeagueUrlSegment: set.manifest.sportLeagueUrlSegment, documents: other.manifest.documents }, new Map(other.documents.map(({ file, document }) => [file, document])));

    const rows = await sendDocumentSet(crossed, { client, now, firstStartAfterMs, jobsTimeoutMs: 30_000 });

    expect(new Set(rows.map((row) => row.outcome))).toEqual(new Set([SendOutcome.OTHER_PROVIDER]));
    await expect(getFunctionalPrisma().providerDocument.count({ where: { providerLeague: { code: other.manifest.providerLeague.code } } })).resolves.toBe(0);
  });

  it('with release, releases each event once its field is in, so its due scores load on the same run, and a later run leaves the released event alone', async () => {
    const client = await rootAdmin();
    const database = getFunctionalPrisma();
    const { startDay, firstStartAfterMs, now } = lastSeasonDay(3 * DAY);
    const { sportLeagueId, set } = await golfLeagueAndItsSet(startDay);
    const sendAt = (at: () => Date) => sendDocumentSet(set, { client, now: at, firstStartAfterMs, jobsTimeoutMs: 30_000, release: true });

    expect(outcomes(await sendAt(now))).toEqual([
      ['EVENTS', SendOutcome.LOADED], ['FIELD', SendOutcome.LOADED], ['FIELD', SendOutcome.RELEASED],
      ['SCORES', SendOutcome.NOT_DUE], ['SCORES', SendOutcome.NOT_DUE], ['SCORES', SendOutcome.NOT_DUE], ['SCORES', SendOutcome.NOT_DUE],
    ]);
    const stored = await database.sportEvent.findFirstOrThrow({ where: { sportLeagueId }, select: { status: true, startDate: true } });
    expect(stored.status).toBe('SCHEDULED');

    // A day and an hour in, round 1 is due: the event is already released, so its scores load.
    const oneRoundIn = () => new Date(stored.startDate.getTime() + DAY + 60 * 60 * 1000);
    expect(outcomes(await sendAt(oneRoundIn))).toEqual([
      ['EVENTS', SendOutcome.UNCHANGED], ['FIELD', SendOutcome.UNCHANGED],
      ['SCORES', SendOutcome.LOADED], ['SCORES', SendOutcome.NOT_DUE], ['SCORES', SendOutcome.NOT_DUE], ['SCORES', SendOutcome.NOT_DUE],
    ]);
  });
});

/** Releases a draft event as a root admin does: its field tiered one to a tier and priced by the Standard profile. */
async function release(client: Client, eventId: string): Promise<void> {
  const slotPath = await tierSetSlotPath(client, eventId);
  expect((await autoAssignEventSlotTiers({ throwOnError: false, client, path: slotPath, body: { tierSize: 1 } })).response?.status).toBe(200);
  expect((await autoAssignEventSlotPrices({ throwOnError: false, client, path: slotPath, body: await standardPricingFor(client) })).response?.status).toBe(200);
  const released = await releaseEvent({ throwOnError: false, client, path: { eventId } });
  expect([released.response?.status, released.error]).toEqual([200, undefined]);
}

/** Sends the set's last due SCORES document again straight through the load route, moved as the sender moved it, and waits for its sync. */
async function resendNewestScores(client: Client, set: DocumentSet, movedMs: number, at: Date): Promise<void> {
  const due = set.documents.filter(({ document, dueAt }) => document.kind === 'SCORES' && dueAt !== null && Date.parse(dueAt) + movedMs <= at.getTime());
  const last = due.at(-1);
  if (last === undefined) throw new Error('No SCORES document is due');
  const since = new Date();
  const loaded = await loadProviderDocument({ throwOnError: false, client, body: shiftedDocument(last.document, { weeks: movedMs / (7 * DAY) }) });
  expect(loaded.response?.status).toBe(202);
  const deadline = Date.now() + 30_000;
  const database = getFunctionalPrisma();
  while (await database.backgroundJob.count({ where: { createdAt: { gte: since }, status: { in: ['QUEUED', 'RUNNING'] } } }) > 0) {
    if (Date.now() > deadline) throw new Error('The re-sent scores\' sync did not finish');
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}
