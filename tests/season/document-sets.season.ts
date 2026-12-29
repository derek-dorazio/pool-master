/**
 * Golf fed by a committed test data set (test code, #3291 S1): the PGA TOUR's last-season document
 * set (the LPGA Tour's is the same shape, loaded by `every-set.season.ts`, #3864), sent as it is by the sender in
 * `@poolmaster/test-data-documents`, with no document written here and no vendor. Each set's
 * league takes its syncs from the test data provider's league the set names, its events and fields
 * come in as the set's documents, moved by whole weeks to start ahead, and a run with nothing due
 * sends nothing. The first tournament is released, each cast league enters a budget roster and a
 * one-golfer draw on it, and
 * the set is played ahead through its own documents (`playedThrough`): they restate the
 * tournament's start as just past, so each contest goes live by its own lock, and its scores, once
 * due, are loaded and scored through the same sync as a vendor's and settle the contests (#3664). See `season.season.ts` for what the suite proves and
 * `README.md` for how a run is built.
 */
import { join } from 'node:path';
import { createProviderLeague, createTestDataProvider, getContest, getContestLeaderboard, listEventParticipants, listProviders, releaseEvent, runContestDraw, writeSportLeagueProviderIdentityMappings } from '@poolmaster/contract/sdk';
import { scoreRankOf } from '@poolmaster/shared/domain';
import { readDocumentSet, sendDocumentSet, SendOutcome, WEEK_MS, type DocumentSet, type SendRow } from '@poolmaster/test-data-documents';
import { playedThrough } from '@poolmaster/test-data-documents/play';
import { loadedOffsetOf } from '@poolmaster/test-data-documents/sender';
import { must, sleep } from './harness';
import { addSeasonSyncedFrom, championshipYearOfItsOwn, contestFromSetup, enter, entrySlotOf, openFindings, pickRoster, SCHEDULE_AHEAD_MS, seasonCast, settledWinners, type CastLeague, type SyncedLeague } from './journey';
import { SeasonRun } from './run';
import { leagueEventAtProviderId, leagueEventsListed } from '../support/league-event-reads';

const SETS = join(__dirname, '..', '..', 'packages', 'test-data-documents', 'sets', 'golf-2026');
const DAY_MS = 24 * 60 * 60 * 1000;
/** The rosters each cast league plays: a budget roster whose every pick counts, and a one-golfer draw. */
const BUDGET = 'golf-budget-pick-6-all-count';
const DRAW = 'golf-random-draw-1';
/** How long a contest is given to move once the documents say its tournament has started. */
const LOCK_WAIT_MS = 60_000;
/** A set spans about nine weeks; its Season covers that, the up to a week the move adds and some room. */
const SEASON_DAYS_AHEAD = 100;

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

/** Each contest's status, as its commissioner reads it. */
async function contestStatuses(plays: ReadonlyArray<{ castLeague: CastLeague; contestId: string }>): Promise<string[]> {
  return Promise.all(plays.map(async ({ castLeague, contestId }) => (await must(getContest({ client: castLeague.commissioner.client, path: { contestId } }), `Read ${castLeague.name}'s contest`)).contest.status));
}

/** The contests' statuses once none is still `from`, or as they stand when the wait runs out. */
async function contestStatusesOnceMoved(plays: ReadonlyArray<{ castLeague: CastLeague; contestId: string }>, from: string): Promise<string[]> {
  const by = Date.now() + LOCK_WAIT_MS;
  let statuses = await contestStatuses(plays);
  while (statuses.includes(from) && Date.now() < by) {
    await sleep(2_000);
    statuses = await contestStatuses(plays);
  }
  return statuses;
}

/** Each document's kind and what the sender did with it. */
const outcomes = (rows: readonly SendRow[]) => rows.map((row) => [row.kind, row.outcome] as const);

/** The set's events, as its EVENTS document names them, first to start first. */
function eventsOf(set: DocumentSet) {
  const events = set.documents.find(({ document }) => document.kind === 'EVENTS')?.document;
  if (events?.kind !== 'EVENTS') throw new Error(`${set.manifest.providerLeague.code} has no EVENTS document`);
  return [...events.events].sort((a, b) => Date.parse(a.startDate) - Date.parse(b.startDate));
}

/** The field each FIELD document sends, by the event it is read for. */
function fieldsOf(set: DocumentSet): Map<string, number> {
  return new Map(set.documents.flatMap(({ document }) => (document.kind === 'FIELD' ? [[document.eventReadId, document.event.participants.length] as const] : [])));
}

/**
 * Each golfer's place as a SCORES document states it: the place on their latest round, shown as
 * the API shows a stated place, or none where that round states none (a golfer who missed the cut).
 */
function statedPlacesOf(set: DocumentSet, index: number): Map<string, { position: number | null; displayPosition: string | null }> {
  const { document } = set.documents[index];
  if (document.kind !== 'SCORES' || document.scores.category !== 'GOLF') throw new Error(`Document ${String(index)} is not a golf SCORES document`);
  const latest = new Map<string, (typeof document.scores.rounds)[number]>();
  for (const row of document.scores.rounds) {
    const seen = latest.get(row.participantExternalId);
    if (seen === undefined || row.round > seen.round) latest.set(row.participantExternalId, row);
  }
  return new Map([...latest].map(([externalId, { place }]) => [externalId, place == null ? { position: null, displayPosition: null } : scoreRankOf(place.position, place.tied)]));
}

/**
 * The set's league synced from the test data provider's league the set names: made as the sender
 * makes it, and the run's Season added on it, long enough to hold the set's events.
 */
async function leagueFor(set: DocumentSet, year: number): Promise<SyncedLeague> {
  if (run === undefined) throw new Error('The run has not started');
  const { providerId } = await must(createTestDataProvider({ client: run.admin }), 'Make the test data provider');
  const settings = (await must(listProviders({ client: run.admin }), 'List the providers')).providers.map((each) => each.settings).find((each) => each.id === providerId);
  const existing = settings?.leagues.find((each) => each.code === set.manifest.providerLeague.code);
  const providerLeagueId = existing?.id ?? (await must(createProviderLeague({ client: run.admin, path: { providerId }, body: { ...set.manifest.providerLeague, sport: 'GOLF' } }), `Make ${set.manifest.providerLeague.code}`)).league.id;
  const league = await addSeasonSyncedFrom(run, set.manifest.sportLeagueUrlSegment, { id: providerLeagueId, code: set.manifest.providerLeague.code }, year, { endsDaysAhead: SEASON_DAYS_AHEAD });
  await must(writeSportLeagueProviderIdentityMappings({ client: run.admin, path: { sportLeagueId: league.id } }), `Write ${league.name}'s identity mappings`);
  return league;
}

test('the PGA TOUR\'s committed test data set loads through the sender with its dates moved by whole weeks, a run with nothing due sends nothing, and contests on the first tournament go live by their own lock once its documents say it has started and settle from its scores', async () => {
  const started = await SeasonRun.start([], () => ({}));
  run = started;
  const year = await championshipYearOfItsOwn(started.admin);
  const sets = ['pga'].map((folder) => readDocumentSet(join(SETS, folder)));
  const cast = await seasonCast(started, 'Season Suite Test Data Sets');
  const startedAt = Date.now();
  const sendAt = (set: DocumentSet, at: number) => sendDocumentSet(set, { client: started.admin, now: () => new Date(at), firstStartAfterMs: SCHEDULE_AHEAD_MS });

  for (const set of sets) {
    const league = await leagueFor(set, year);
    const committed = eventsOf(set);
    const fields = fieldsOf(set);

    // The first run loads the Season's events and every field; no round is due yet.
    const first = await sendAt(set, startedAt);
    expect(outcomes(first)).toEqual(set.documents.map(({ document }) => [document.kind, document.kind === 'SCORES' ? SendOutcome.NOT_DUE : SendOutcome.LOADED]));
    const events = await leagueEventsListed(run.admin, league.id);
    // Each of the set's events as the league lists it, found by the feed's id for it.
    const loaded: Array<{ externalId: string; event: (typeof events)[number] }> = [];
    for (const { externalId } of committed) {
      const found = await leagueEventAtProviderId(run.admin, league.id, 'TEST_DATA', externalId);
      const event = events.find((each) => each.id === found?.id);
      if (event === undefined) throw new Error(`${externalId} was not loaded into ${league.name}`);
      loaded.push({ externalId, event });
    }
    // Every event of the set is there, each moved by the same whole number of weeks, its first starting ahead.
    const moves = committed.map((event, index) => Date.parse(loaded[index].event.startDate) - Date.parse(event.startDate));
    expect(new Set(moves).size).toBe(1);
    expect(moves[0] % WEEK_MS).toBe(0);
    expect(Date.parse(committed[0].startDate) + moves[0]).toBeGreaterThanOrEqual(startedAt + SCHEDULE_AHEAD_MS);
    expect(loaded.map(({ event }) => event.fieldSize)).toEqual(loaded.map(({ externalId }) => fields.get(externalId) ?? null));
    expect(await openFindings(run.admin)).toEqual([]);

    // A second run with nothing due sends nothing: each document equals the one last loaded.
    expect(outcomes(await sendAt(set, startedAt))).toEqual(set.documents.map(({ document }) => [document.kind, document.kind === 'SCORES' ? SendOutcome.NOT_DUE : SendOutcome.UNCHANGED]));

    // The first tournament is released by the root admin, as every test event is (a test slot's
    // event never releases itself, #3290), and a run once its last round is due loads its final scores.
    const opening = loaded[0].event;
    await must(releaseEvent({ client: run.admin, path: { eventId: opening.id } }), `Release ${committed[0].externalId}`);

    // Each cast league enters a contest on the first tournament while it is still ahead (#3664).
    const plays: Array<{ castLeague: CastLeague; contestId: string }> = [];
    for (const castLeague of cast) {
      const { commissioner: { client: commissioner }, leagueId, leans } = castLeague;
      const contest = await contestFromSetup(commissioner, leagueId, league.id, BUDGET, [opening.id], `${castLeague.name} ${set.manifest.providerLeague.code} ${BUDGET}`);
      const entrySlotId = await entrySlotOf(commissioner, contest.id);
      for (const [member, lean] of leans) await pickRoster(member, contest.id, await enter(member, contest.id), entrySlotId, lean);
      plays.push({ castLeague, contestId: contest.id });
      const drawn = await contestFromSetup(commissioner, leagueId, league.id, DRAW, [opening.id], `${castLeague.name} ${set.manifest.providerLeague.code} ${DRAW}`);
      for (const [member] of leans) await enter(member, drawn.id);
      await must(runContestDraw({ client: commissioner, path: { contestId: drawn.id } }), `Run ${castLeague.name}'s draw`);
      plays.push({ castLeague, contestId: drawn.id });
    }
    expect(await contestStatuses(plays)).toEqual(plays.map(() => 'OPEN'));

    // The set is played ahead of real time the one way a loaded set is: its documents restate the
    // tournament's start as a moment ago, as a feed reports a start that has happened, and the
    // sender sends them through the load route. Nothing moves a clock or writes a start or a lock
    // by hand, so each contest goes live by its own lock.
    const offset = await loadedOffsetOf(started.admin, set);
    const through = new Date(Math.min(...committed[0].providerSlots.map((slot) => Date.parse(slot.startsAt)))).toISOString();
    const playing = playedThrough(set, { offset, steps: [{ through, startedAt: new Date() }] });
    await sendDocumentSet(playing, { client: started.admin, now: () => new Date(), firstStartAfterMs: SCHEDULE_AHEAD_MS });
    expect(await contestStatusesOnceMoved(plays, 'OPEN')).toEqual(plays.map(() => 'ACTIVE'));

    const openingRows = set.documents.flatMap(({ document, dueAt }, index) => (document.kind === 'SCORES' && document.eventReadId === committed[0].externalId ? [{ index, dueAt }] : []));
    const lastDue = Math.max(...openingRows.map(({ dueAt }) => Date.parse(dueAt ?? '') + moves[0]));
    const played = await sendAt(playing, lastDue + DAY_MS / 24);
    expect(openingRows.map(({ index }) => played[index].outcome)).toEqual(openingRows.map((_row, position) => (position === openingRows.length - 1 ? SendOutcome.LOADED : SendOutcome.SUPERSEDED)));
    const { participants } = await must(listEventParticipants({ client: run.admin, path: { eventId: opening.id } }), `Read ${committed[0].externalId}'s field`);
    // Every golfer of the field stands at the place the set's last scores state for them (a
    // stroke-play feed states each golfer's place, and the sync writes it as sent).
    expect(participants.length).toBe(fields.get(committed[0].externalId));
    const placesOf = (pairs: ReadonlyArray<readonly [number | null, string | null]>) => [...pairs].sort(([a], [b]) => (a ?? Infinity) - (b ?? Infinity) || 0).map((pair) => pair.join(' '));
    expect(placesOf(participants.map((row) => [row.standing?.position ?? null, row.standing?.displayPosition ?? null] as const)))
      .toEqual(placesOf([...statedPlacesOf(set, openingRows[openingRows.length - 1].index).values()].map((place) => [place.position, place.displayPosition] as const)));

    // Each contest settles from the set's final scores: its winners are the entries its board places first.
    for (const { castLeague, contestId } of plays) {
      const winners = await settledWinners(castLeague, year, [contestId], LOCK_WAIT_MS);
      const { entries } = await must(getContestLeaderboard({ client: castLeague.commissioner.client, path: { contestId } }), `Read ${castLeague.name}'s board`);
      const leaders = entries.filter((entry) => entry.position === 1).map((entry) => castLeague.members.find((member) => member.squadId === entry.squad.id)?.key ?? entry.squad.id);
      expect(leaders.length).toBeGreaterThan(0);
      expect(winners(contestId)).toEqual([...new Set(leaders)].sort());
    }
    expect(await contestStatuses(plays)).toEqual(plays.map(() => 'COMPLETED'));
    expect(await openFindings(run.admin)).toEqual([]);
  }

  // Nothing was read from a vendor: every fact of the league came in as a document.
  expect([run.vendor.unscripted, run.vendor.violations, run.vendor.failures]).toEqual([[], [], []]);
});
