import { randomUUID } from 'node:crypto';
import {
  addSportLeagueSeasonProviderId,
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  createProviderLeague,
  getSampleProviderDocument,
  loadProviderDocument,
  releaseEvent,
  selectSyncProviders,
  type Client,
  writeSportLeagueProviderIdentityMappings,
} from '@poolmaster/contract/sdk';
import { ProviderDocumentSchema, ProviderLeagueResponseSchema, type ProviderDocumentWire, PROVIDER_DOCUMENT_SHAPE_VERSIONS } from '@poolmaster/shared/dto';
import { BackgroundJobStatus, EventGrouping, ProviderCode, Sport, StartPrecision } from '@poolmaster/shared/domain';
import { buildRegisteredUser, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma, getFunctionalRunId } from './setup';
import { standardPricingFor } from './standard-pricing';
import { tierSetSlotPath } from './tier-set-slot';
import { expectDefined } from '../support/expect-defined';
import type { EventWire } from '../support/provider-documents';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { vendor } from '../support/provider-places';
import { unmappedSlotFor } from '../support/sync-slots';
import { deleteTestSportLeagues } from '../support/test-slots';
import { insertTestSportLeague } from '../support/test-sport-league';
import { syncMappingIdOf } from '../support/league-sync';

// A provider whose reads return loaded documents (#3282), through the running API: a root admin
// adds its league, turns a sport league's sync on with it, and loads documents; the sync jobs the
// load queues read them through the same sync a licensed feed's adapter feeds, and write the
// league's events, fields and scores.

const RUN = getFunctionalRunId().slice(0, 8);
const DAY = 24 * 60 * 60 * 1000;
const JOB_WAIT_MS = 30_000;

/** A tournament's field, in name order: enough golfers to fill the six tiers a release asks for. */
const GOLFERS = ['Ada Stone', 'Bea Lake', 'Cy Reed', 'Dee Marsh', 'Eve Hart', 'Flo Pine'] as const;

const sportLeagueIds: string[] = [];
const providerLeagueIds: string[] = [];

afterEach(async () => {
  const database = getFunctionalPrisma();
  const leagueIds = sportLeagueIds.splice(0);
  // What the syncs wrote, children first: a league's delete restricts on its events and their fields.
  const ofLeagues = { sportEvent: { sportLeagueId: { in: leagueIds } } };
  await database.sportEventRoundMatch.deleteMany({ where: ofLeagues });
  await database.sportEventRound.deleteMany({ where: ofLeagues });
  const ofFields = { sportEventParticipant: ofLeagues };
  await database.sportEventParticipantStanding.deleteMany({ where: ofFields });
  await database.sportEventSlotParticipantValuation.deleteMany({ where: ofFields });
  await database.sportEventParticipant.deleteMany({ where: ofLeagues });
  await database.sportEvent.deleteMany({ where: { sportLeagueId: { in: leagueIds } } });
  await database.sportLeagueParticipantProviderMapping.deleteMany({ where: { sportLeagueId: { in: leagueIds } } });
  await database.sportLeagueSeasonTeam.deleteMany({ where: { sportLeagueId: { in: leagueIds } } });
  await database.sportLeagueParticipant.deleteMany({ where: { sportLeagueId: { in: leagueIds } } });
  await deleteTestSportLeagues(database, leagueIds);
  const madeProviderLeagueIds = providerLeagueIds.splice(0);
  await database.providerDocument.deleteMany({ where: { providerLeagueId: { in: madeProviderLeagueIds } } });
  await database.providerLeague.deleteMany({ where: { id: { in: madeProviderLeagueIds } } });
  await cleanupFunctionalData();
});

afterAll(async () => {
  await disconnectFunctionalPrisma();
});

async function rootAdmin() {
  const admin = await buildRegisteredUser({ displayName: `Documents Admin ${RUN}` });
  await promoteToRootAdmin(admin);
  return admin;
}

async function poolmasterProviderId(): Promise<string> {
  return (await getFunctionalPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER }, select: { id: true } })).id;
}

/**
 * A sport league of the test's own, synced from a league of the PoolMaster provider a root admin
 * adds for it through the API, with its current Season under `providerSeasonId` there.
 */
async function leagueSyncedFromDocuments(client: Client, sport: Sport, providerSeasonId: string) {
  const database = getFunctionalPrisma();
  const code = `docs-${RUN}-${randomUUID().slice(0, 8)}`;
  const made = await createProviderLeague({
    throwOnError: false,
    client,
    path: { providerId: await poolmasterProviderId() },
    body: { code, name: `Documents ${code}`, sport, quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120 },
  });
  expect(made.response?.status).toBe(201);
  const { league: providerLeague } = expectMatchesSchema(ProviderLeagueResponseSchema, made.data);
  providerLeagueIds.push(providerLeague.id);

  const league = await insertTestSportLeague(database, { sport, name: `Documents ${RUN} L${randomUUID().slice(0, 8)}`, timeZone: 'UTC' });
  sportLeagueIds.push(league.id);
  const synced = await selectSyncProviders({ throwOnError: false, client, path: { sportLeagueId: league.id }, body: { providerLeagueId: providerLeague.id } });
  expect(synced.response?.status).toBe(200);
  const { currentSeasonId } = await database.sportLeague.findUniqueOrThrow({ where: { id: league.id }, select: { currentSeasonId: true } });
  const eventsMappingId = await syncMappingIdOf(database, league.id);
  const seasonId = expectDefined(currentSeasonId ?? undefined, 'the league\'s current Season');
  const named = await addSportLeagueSeasonProviderId({
    throwOnError: false, client, path: { sportLeagueId: league.id, sportLeagueSeasonId: seasonId }, body: { providerLeagueId: providerLeague.id, providerSeasonId },
  });
  expect(named.response?.status).toBe(201);
  return { league, seasonId, providerLeague, providerLeagueCode: code, sportLeagueProviderMappingId: expectDefined(eventsMappingId ?? undefined, 'the league\'s selected provider mapping') };
}

/**
 * Maps the league's definitions to the provider's values as a root admin does for a provider that
 * names our keys: the identity mapping action, which answers how many slot rows it added.
 */
async function mapDefinitions(client: Client, sportLeagueId: string): Promise<number> {
  const mapped = await writeSportLeagueProviderIdentityMappings({ throwOnError: false, client, path: { sportLeagueId } });
  expect([mapped.response?.status, mapped.error]).toEqual([200, undefined]);
  return expectDefined(mapped.data, 'the identity mapping action\'s answer').added.slots;
}

/**
 * Loads a document as the root admin and waits for the syncs it queued and for every job those
 * queue for the league's events in turn (an event's games and tiers follow its field). Answers how
 * many syncs the load queued.
 */
async function load(client: Client, sportLeagueId: string, document: ProviderDocumentWire): Promise<number> {
  const database = getFunctionalPrisma();
  const since = new Date();
  const loaded = await loadProviderDocument({ throwOnError: false, client, body: document });
  expect(loaded.response?.status).toBe(202);
  const { syncsQueued } = expectDefined(loaded.data, 'the load\'s answer');
  const deadline = Date.now() + JOB_WAIT_MS;
  for (;;) {
    const eventIds = (await database.sportEvent.findMany({ where: { sportLeagueId }, select: { id: true } })).map((event) => event.id);
    const jobs = await database.backgroundJob.findMany({
      where: {
        createdAt: { gte: since },
        OR: [{ sportLeagueId }, { sportEventId: { in: eventIds } }, ...eventIds.map((id) => ({ payload: { path: ['sportEventId'], equals: id } }))],
      },
      select: { type: true, status: true, lastError: true },
    });
    const failed = jobs.find((job) => job.status === BackgroundJobStatus.FAILED || job.lastError !== null);
    if (failed !== undefined) throw new Error(`${failed.type} failed: ${failed.lastError ?? 'no error recorded'}`);
    const synced = jobs.filter((job) => job.type.startsWith('SYNC_')).length >= syncsQueued;
    if (synced && jobs.every((job) => job.status === BackgroundJobStatus.SUCCEEDED)) return syncsQueued;
    if (Date.now() > deadline) throw new Error(`The load's jobs were still running after ${String(JOB_WAIT_MS)} ms: ${JSON.stringify(jobs)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Releases a draft event as a root admin does: its field tiered one to a tier and priced by the Standard profile. */
async function release(client: Client, eventId: string): Promise<void> {
  const slotPath = await tierSetSlotPath(client, eventId);
  const tiered = await autoAssignEventSlotTiers({ throwOnError: false, client, path: slotPath, body: { tierSize: 1 } });
  expect([tiered.response?.status, tiered.error]).toEqual([200, undefined]);
  expect((await autoAssignEventSlotPrices({ throwOnError: false, client, path: slotPath, body: await standardPricingFor(client) })).response?.status).toBe(200);
  const released = await releaseEvent({ throwOnError: false, client, path: { eventId } });
  expect([released.response?.status, released.error]).toEqual([200, undefined]);
}

/** Every side of the league's Games that has a score, by its participant's name: what the scores syncs wrote. */
async function sideScores(sportLeagueId: string) {
  const rows = await getFunctionalPrisma().sportEventRoundMatchGameSideResult.findMany({
    where: { score: { not: null }, game: { match: { sportEvent: { sportLeagueId } } } },
    select: { id: true, score: true, scoreToPar: true, status: true, updatedAt: true, side: { select: { sportEventParticipant: { select: { participant: { select: { name: true } } } } } } },
  });
  return rows
    .map(({ side, ...row }) => ({ ...row, name: side.sportEventParticipant?.participant.name ?? null }))
    .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
}

describe('SDK Functional: a league synced from loaded provider documents', () => {
  it('downloads a sample EVENTS document naming the league\'s provider league and Season, which a load refuses until its example values are replaced (#3283)', async () => {
    const admin = await rootAdmin();
    const providerSeasonId = `season-${RUN}`;
    const { league, providerLeagueCode } = await leagueSyncedFromDocuments(admin.client, Sport.GOLF, providerSeasonId);

    const sample = await getSampleProviderDocument({ throwOnError: false, client: admin.client, query: { sportLeagueId: league.id, kind: 'EVENTS' } });

    expect(sample.response?.status).toBe(200);
    const document = expectMatchesSchema(ProviderDocumentSchema, sample.data);
    expect(document).toMatchObject({ kind: 'EVENTS', providerCode: 'POOLMASTER', providerLeagueCode, providerSeasonId });
    expectFunctionalError(await loadProviderDocument({ throwOnError: false, client: admin.client, body: ProviderDocumentSchema.encode(document) }), { status: 422, code: 'PROVIDER_DOCUMENT_IS_THE_SAMPLE' });
    await expect(getFunctionalPrisma().providerDocument.count({ where: { providerLeague: { code: providerLeagueCode } } })).resolves.toBe(0);
  });

  it('makes a league\'s own event from a loaded EVENTS document and its field from a loaded FIELD document, and a load of either again changes nothing', async () => {
    const database = getFunctionalPrisma();
    const admin = await rootAdmin();
    const providerSeasonId = `season-${RUN}`;
    const { league, seasonId, providerLeagueCode } = await leagueSyncedFromDocuments(admin.client, Sport.GOLF, providerSeasonId);
    const externalId = `open-${randomUUID().slice(0, 8)}`;
    // The tournament's slot is mapped by the identity action, so the document names its place by the slot's own key.
    const slot = await unmappedSlotFor(database, { sportLeagueId: league.id, seasonIds: [seasonId] });
    expect(await mapDefinitions(admin.client, league.id)).toBe(1);
    const startDate = new Date(Date.now() + 10 * DAY).toISOString();
    const endDate = new Date(Date.now() + 13 * DAY).toISOString();
    const source = { providerCode: 'POOLMASTER', providerLeagueCode } as const;
    const theOpen: EventWire = { idKind: 'EVENT', externalId, name: `The Open ${RUN}`, startDate, end: { at: endDate, precision: 'DATE_TIME' }, rounds: 4, providerSlots: [{ place: vendor(slot.key), startsAt: startDate, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: endDate, endsAtPrecision: StartPrecision.DATE_TIME }] };
    const eventsDocument: ProviderDocumentWire = { ...source, shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.EVENTS, kind: 'EVENTS', providerSeasonId, events: [theOpen] };
    const fieldDocument: ProviderDocumentWire = {
      ...source, shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.FIELD, kind: 'FIELD', eventReadId: externalId,
      event: { ...theOpen, participants: GOLFERS.map((name, index) => ({ externalId: `g-${String(index + 1)}`, name: `${name} ${RUN}`, ranking: index + 1 })) },
    };
    const events = () => database.sportEvent.findMany({ where: { sportLeagueId: league.id }, select: { id: true, name: true, startDate: true, updatedAt: true, providerMappings: { select: { externalId: true } } } });
    const field = () => database.sportEventParticipant.findMany({ where: { sportEvent: { sportLeagueId: league.id } }, select: { id: true, status: true, updatedAt: true, participant: { select: { name: true } } }, orderBy: { participant: { name: 'asc' } } });

    // A FIELD document for an event no EVENTS document has stated is refused, and stores nothing.
    expectFunctionalError(await loadProviderDocument({ throwOnError: false, client: admin.client, body: fieldDocument }), { status: 422, code: 'PROVIDER_DOCUMENT_SCOPE_UNKNOWN' });
    await expect(database.providerDocument.count({ where: { providerLeague: { code: providerLeagueCode } } })).resolves.toBe(0);

    expect(await load(admin.client, league.id, eventsDocument)).toBe(1);
    const [event] = await events();
    expect(event).toMatchObject({ name: theOpen.name, startDate: new Date(startDate), providerMappings: [{ externalId }] });
    // The events sync made the event and read no field: nothing was loaded for it, and none is invented.
    expect(await field()).toEqual([]);

    expect(await load(admin.client, league.id, fieldDocument)).toBe(1);
    const loadedField = await field();
    expect(loadedField.map((row) => [row.participant.name, row.status])).toEqual(GOLFERS.map((name) => [`${name} ${RUN}`, 'ACTIVE']));
    // The field it wrote is a result its boards read: the event has a new results version (#3113).
    const [fielded] = await events();
    expect(fielded).toMatchObject({ id: event.id, name: theOpen.name });

    // The same documents again: the newest of each scope states what the last did, so nothing changes,
    // and the EVENTS load removes no one from the field.
    await load(admin.client, league.id, eventsDocument);
    await load(admin.client, league.id, fieldDocument);
    expect(await events()).toEqual([fielded]);
    expect(await field()).toEqual(loadedField);
    await expect(database.providerDocument.count({ where: { providerLeague: { code: providerLeagueCode } } })).resolves.toBe(4);

    // Scores are taken once the event is released: before, a SCORES document has nothing to sync and is not stored.
    const round = (participantExternalId: string, strokes: number, scoreToPar: number) => ({ participantExternalId, round: 1, strokes, scoreToPar, thru: 18, status: 'FINISHED' as const });
    const scoresDocument: ProviderDocumentWire = { ...source, shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.SCORES, kind: 'SCORES', eventReadId: externalId, scores: { category: 'GOLF', externalEventId: externalId, rounds: [round('g-1', 70, -2), round('g-2', 72, 0)] } };
    expectFunctionalError(await loadProviderDocument({ throwOnError: false, client: admin.client, body: scoresDocument }), { status: 422, code: 'PROVIDER_DOCUMENT_NOTHING_TO_SYNC' });
    await release(admin.client, event.id);
    const scores = () => sideScores(league.id);

    expect(await load(admin.client, league.id, scoresDocument)).toBe(1);
    const loadedScores = await scores();
    expect(loadedScores.map((row) => [row.name, row.score, row.scoreToPar])).toEqual([[`Ada Stone ${RUN}`, 70, -2], [`Bea Lake ${RUN}`, 72, 0]]);
    // No one the SCORES document leaves out is withdrawn: the field is the FIELD document's to state.
    expect((await field()).map((row) => row.status)).toEqual(GOLFERS.map(() => 'ACTIVE'));

    await load(admin.client, league.id, scoresDocument);
    expect(await scores()).toEqual(loadedScores);
  });

  it('makes an event for each week of a Season\'s games from one EVENTS document, and gives each its own games and teams from one FIELD document of the Season', async () => {
    const database = getFunctionalPrisma();
    const admin = await rootAdmin();
    const providerSeasonId = `slate-${RUN}`;
    const { league, seasonId, providerLeagueCode } = await leagueSyncedFromDocuments(admin.client, Sport.FOOTBALL, providerSeasonId);
    // Two regular-season weeks, each an event of its own, mapped by the identity action: the documents name each week's place by its slot's own key.
    const [slotOne, slotTwo] = [await unmappedSlotFor(database, { sportLeagueId: league.id, seasonIds: [seasonId], weekNumber: 1 }), await unmappedSlotFor(database, { sportLeagueId: league.id, seasonIds: [seasonId], weekNumber: 2 })];
    expect(await mapDefinitions(admin.client, league.id)).toBe(2);
    await database.sportLeagueCompetition.updateMany({ where: { sportLeagueId: league.id }, data: { eventGrouping: EventGrouping.EVENT_PER_SLOT } });
    const at = (days: number, hours = 0) => new Date(Date.now() + days * DAY + hours * 60 * 60 * 1000).toISOString();
    const weekOne = { place: vendor(slotOne.key), startsAt: at(10), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at(10, 4), endsAtPrecision: StartPrecision.DATE_TIME };
    const weekTwo = { place: vendor(slotTwo.key), startsAt: at(17), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: at(17, 4), endsAtPrecision: StartPrecision.DATE_TIME };
    // Ten teams: eight play week one's four games, enough to fill the tiers a release asks for, and two play week two's one.
    const teams = Array.from({ length: 10 }, (_, index) => ({ externalId: `t-${String(index).padStart(2, '0')}`, name: `Team ${String(index).padStart(2, '0')} ${RUN}`, abbreviation: `T${String(index).padStart(2, '0')}`, ranking: index + 1 }));
    const slate: EventWire = { idKind: 'SEASON_SLATE', externalId: providerSeasonId, startDate: weekOne.startsAt, end: { at: weekTwo.endsAt, precision: 'DATE_TIME' }, providerSlots: [weekOne, weekTwo], teams: teams.map((team) => team.externalId) };
    const source = { providerCode: 'POOLMASTER', providerLeagueCode } as const;
    const game = (providerGameId: string, week: typeof weekOne, home: string, away: string) => ({
      games: [{ providerGameId, gameNumber: 1 }], slotPlace: week.place, teams: { homeExternalId: home, awayExternalId: away }, scheduledAt: { at: week.startsAt, precision: 'DATE_TIME' as const },
    });
    const WEEK_ONE_GAMES = ['game-1', 'game-2', 'game-3', 'game-4'] as const;
    /** Week one's game N is played by teams 2N-2 and 2N-1. */
    const teamOf = (providerGameId: string, side: 0 | 1) => teams[(WEEK_ONE_GAMES.findIndex((each) => each === providerGameId)) * 2 + side].externalId;
    const eventsDocument: ProviderDocumentWire = { ...source, shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.EVENTS, kind: 'EVENTS', providerSeasonId, events: [slate], leagueParticipants: teams };
    const fieldDocument: ProviderDocumentWire = {
      ...source, shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.FIELD, kind: 'FIELD', eventReadId: providerSeasonId,
      event: { ...slate, participants: teams, games: [...WEEK_ONE_GAMES.map((each) => game(each, weekOne, teamOf(each, 0), teamOf(each, 1))), game('game-5', weekTwo, 't-08', 't-09')] },
    };
    /** Each of the league's events in start order: its games' provider ids and the teams on its field. */
    const weeks = async () => {
      const events = await database.sportEvent.findMany({
        where: { sportLeagueId: league.id },
        orderBy: { startDate: 'asc' },
        select: {
          id: true,
          sportEventParticipants: { select: { participant: { select: { name: true } } }, orderBy: { participant: { name: 'asc' } } },
          matches: { select: { games: { select: { providerMappings: { select: { externalId: true } } } } } },
        },
      });
      return events.map((event) => ({
        id: event.id,
        games: event.matches.flatMap((match) => match.games.flatMap((each) => each.providerMappings.map((mapping) => mapping.externalId))),
        teams: event.sportEventParticipants.map((row) => row.participant.name),
      }));
    };

    expect(await load(admin.client, league.id, eventsDocument)).toBe(1);
    expect((await weeks()).map((week) => week.games)).toEqual([[], []]);

    // One document of the Season's games: a field sync for each of its two events.
    expect(await load(admin.client, league.id, fieldDocument)).toBe(2);
    const made = await weeks();
    expect(made.map((week) => [week.games.sort(), week.teams])).toEqual([
      [[...WEEK_ONE_GAMES], teams.slice(0, 8).map((team) => team.name)],
      [['game-5'], teams.slice(8).map((team) => team.name)],
    ]);


    // Week one is released; week two is still a draft, and a draft week of games takes the feed's
    // scores too (#3278). One SCORES document of the Season's games syncs each week, and gives each
    // only its own games' scores; week two stays a draft.
    await release(admin.client, made[0].id);
    const final = (providerGameId: string, home: string, away: string, homeScore: number, awayScore: number) => ({ providerGameId, homeTeamExternalId: home, awayTeamExternalId: away, state: 'FINAL' as const, homeScore, awayScore });
    const scoresDocument: ProviderDocumentWire = {
      ...source, shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.SCORES, kind: 'SCORES', eventReadId: providerSeasonId,
      scores: { category: 'GAME', games: [final('game-1', teamOf('game-1', 0), teamOf('game-1', 1), 24, 17), final('game-5', 't-08', 't-09', 3, 0)] },
    };

    expect(await load(admin.client, league.id, scoresDocument)).toBe(2);
    const loadedScores = await sideScores(league.id);
    expect(loadedScores.map((row) => [row.name, row.score])).toEqual([[teams[0].name, 24], [teams[1].name, 17], [teams[8].name, 3], [teams[9].name, 0]]);
    expect((await database.sportEvent.findUniqueOrThrow({ where: { id: made[1].id }, select: { status: true } })).status).toBe('DRAFT');

    await load(admin.client, league.id, scoresDocument);
    expect(await sideScores(league.id)).toEqual(loadedScores);
  });
});
