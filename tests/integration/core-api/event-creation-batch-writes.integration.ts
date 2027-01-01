import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { EventGrouping, ProviderCode, Sport, SportEventStatus, ProviderEventIdKind, type ProviderPlace, StartPrecision } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationSportEventServices, asWriteRoute } from '../helpers';
import { recordStatements, statementCounts } from '../statement-log';
import { expectDefined } from '../../support/expect-defined';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportRowKeys } from '../../support/sport-rows';
import { fixtureSeasonId, withCurrentSeason } from '../../support/event-edition';
import { sportPlay } from '../../support/sport-play';
import { testSlotId } from '../../support/test-slots';
import { createEventOnSlots } from '../../support/slotted-events';
import { syncLeagueTo } from '../../support/league-sync';
import { nameSlotDefinitionFor, syncSlotsFor } from '../../support/sync-slots';
import { vendor } from '../../support/provider-places';
import { eventViewOf } from '../../../packages/core-api/src/modules/events/event-standing';

// Creating and importing events against real Postgres (#1253): each writes its events,
// their series, rounds and default tiers in a fixed number of queries however many events, and
// answers summaries that match what a read of the events gives. No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** The provider the tour is synced from, under whose ids its imported events are kept (#2004). */
const PROVIDER_ID = ProviderCode.BALLDONTLIE;
const DAY = 24 * 60 * 60 * 1000;

/**
 * A golf tour of its own synced from BALLDONTLIE's PGA TOUR, with no events, whose current Season
 * is 2087's: a new event goes in it (#2003).
 */
/** A draft test event of the tour on a test slot of its current Season starting `startsAt`, as a test events document makes one. */
async function testEvent(sportLeagueId: string, startsAt: Date, name: string) {
  const prisma = getPrisma();
  const { currentSeasonId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: sportLeagueId }, select: { currentSeasonId: true } });
  return createEventOnSlots(prisma, { sportLeagueId, sportLeagueSeasonId: expectDefined(currentSeasonId), seasonSlotIds: [await testSlotId(prisma, sportLeagueId, startsAt)], name, status: SportEventStatus.DRAFT });
}

async function golfTour() {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.GOLF },
    create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
    update: {},
  });
  const tour = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Batch Tour ${randomUUID().slice(0, 8)}` } });
  await withCurrentSeason(prisma, tour.id, 2087);
  const sportLeagueProviderMappingId = await syncLeagueTo(prisma, tour.id, 'pga');
  return { ...tour, sportLeagueProviderMappingId };
}

/** A synced, template-listed slot in the Season for each provider event, mapped by the event's code (#2005). */
async function slotsFor(tour: { id: string; sportLeagueProviderMappingId: string }, sportLeagueSeasonId: string, slate: ReadonlyArray<{ providerSlots: ReadonlyArray<{ place: ProviderPlace | null }> }>): Promise<string[]> {
  const ids: string[] = [];
  for (const play of slate.flatMap((event) => event.providerSlots)) {
    ids.push(...await syncSlotsFor(getPrisma(), { sportLeagueId: tour.id, sportLeagueProviderMappingId: tour.sportLeagueProviderMappingId, place: play.place, seasonIds: [sportLeagueSeasonId] }));
  }
  await tournamentsEventEach(tour.id);
  return ids;
}

/** The tour's tournaments each make an event of their own, as a tour's regular season groups them (#2182). */
async function tournamentsEventEach(sportLeagueId: string): Promise<void> {
  await getPrisma().sportLeagueCompetition.updateMany({ where: { sportLeagueId }, data: { eventGrouping: EventGrouping.EVENT_PER_SLOT } });
}

/** `count` provider events a week apart in `year`, each played Thursday to Sunday. */
function providerSlate(count: number, year: number) {
  return Array.from({ length: count }, (_, index) => {
    const startDate = new Date(Date.UTC(year, 3, 2 + index * 7, 12));
    const endDate = new Date(startDate.getTime() + 3 * DAY);
    const externalId = `slate-${randomUUID()}`;
    return {
      externalId,
      idKind: ProviderEventIdKind.EVENT,
      name: `Open ${index + 1}`,
      venue: `Course ${index + 1}`, location: null,
      startDate,
      end: { at: endDate, precision: StartPrecision.DATE_TIME },
      // The feed lists a tournament's rounds (#2355).
      rounds: 4,
      providerSlots: [{ place: vendor(externalId), startsAt: startDate, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: endDate, endsAtPrecision: StartPrecision.DATE_TIME }],
    };
  });
}

describe('Importing a provider\'s Season of events (#1253, #2003)', () => {
  it('imports any number of events in the same number of queries', async () => {
    const tour = await golfTour();
    const counts = [];
    for (const [year, size] of [[2087, 2], [2088, 6]] as const) {
      const { sportEvents } = integrationSportEventServices();
      const sportLeagueSeasonId = await fixtureSeasonId(getPrisma(), tour.id, year);
      const slate = providerSlate(size, year);
      await slotsFor(tour, sportLeagueSeasonId, slate);
      const { result: { created, skipped }, statements } = await recordStatements(() => sportEvents.importProviderSeason({
        sportLeagueId: tour.id, sportLeagueSeasonId, providerCode: PROVIDER_ID, sportLeagueProviderMappingId: tour.sportLeagueProviderMappingId, providerEvents: slate,
      }));
      expect([created.length, skipped.length]).toEqual([size, 0]);
      counts.push(statementCounts(statements));
    }

    // One read of the Season's slots with their mappings and template coverage, the events and
    // their slots in one insert each, and the slot links and dates in one transaction; then one
    // derivation of every event created (#3117), each step reading once for all of them. Each slot
    // whose games moved is one update with its own dates, and one with its own lock, as a lock is
    // written once per distinct value (#2834): every slot on a Season's first sync, then only those
    // the provider reschedules. Nothing else grows with the slate.
    const slotUpdates = (count: ReadonlyArray<readonly [string, number]>) => count.find(([statement]) => statement === 'UPDATE sport_league_season_competition_slots')?.[1];
    expect([slotUpdates(counts[0]), slotUpdates(counts[1])]).toEqual([4, 12]);
    const others = (count: ReadonlyArray<readonly [string, number]>) => count.filter(([statement]) => statement !== 'UPDATE sport_league_season_competition_slots');
    expect(others(counts[1])).toEqual(others(counts[0]));
  });

  it('re-dates any number of imported events in the same number of queries: the moved slots, then one derivation of all of them (#3117)', async () => {
    const tour = await golfTour();
    const counts = [];
    for (const [year, size] of [[2089, 2], [2090, 6]] as const) {
      const { sportEvents } = integrationSportEventServices();
      const sportLeagueSeasonId = await fixtureSeasonId(getPrisma(), tour.id, year);
      const slate = providerSlate(size, year);
      await slotsFor(tour, sportLeagueSeasonId, slate);
      const season = { sportLeagueId: tour.id, sportLeagueSeasonId, providerCode: PROVIDER_ID, sportLeagueProviderMappingId: tour.sportLeagueProviderMappingId };
      await sportEvents.importProviderSeason({ ...season, providerEvents: slate });
      // The provider moves every tournament a day later.
      const later = (at: Date) => new Date(at.getTime() + DAY);
      const moved = slate.map((event) => ({
        ...event,
        startDate: later(event.startDate),
        end: { ...event.end, at: later(event.end.at) },
        providerSlots: event.providerSlots.map((play) => ({ ...play, startsAt: later(play.startsAt), endsAt: later(play.endsAt) })),
      }));
      const { result: { created, skipped }, statements } = await recordStatements(() => sportEvents.importProviderSeason({ ...season, providerEvents: moved }));
      expect([created.length, skipped.length]).toEqual([0, size]);
      counts.push(statementCounts(statements));
    }

    // Each moved slot is one update with its new dates and one with its new lock, as a lock is
    // written once per distinct value (#2834); the derivation of the re-dated events reads once
    // for all of them, so nothing else grows with the slate.
    const slotUpdates = (count: ReadonlyArray<readonly [string, number]>) => count.find(([statement]) => statement === 'UPDATE sport_league_season_competition_slots')?.[1];
    expect([slotUpdates(counts[0]), slotUpdates(counts[1])]).toEqual([4, 12]);
    const others = (count: ReadonlyArray<readonly [string, number]>) => count.filter(([statement]) => statement !== 'UPDATE sport_league_season_competition_slots');
    expect(others(counts[1])).toEqual(others(counts[0]));
  });

  it('places any number of tournaments by name in the same number of queries: one read of the league\'s name patterns, one write of the new slots and links, one re-read of the slots (#2011)', async () => {
    const tour = await golfTour();
    const counts = [];
    for (const [year, size] of [[2087, 2], [2088, 6]] as const) {
      const { sportEvents } = integrationSportEventServices();
      const sportLeagueSeasonId = await fixtureSeasonId(getPrisma(), tour.id, year);
      // Each tournament's id names no slot: its name is the only key the feed gives.
      const slate = providerSlate(size, year).map((event) => ({ ...event, name: `${event.name} ${randomUUID().slice(0, 8)} presented by Sponsor` }));
      for (const event of slate) {
        await nameSlotDefinitionFor(getPrisma(), {
          sportLeagueId: tour.id, sportLeagueProviderMappingId: tour.sportLeagueProviderMappingId, pattern: event.name.replace(/ presented by Sponsor$/u, '').toLowerCase(), seasonIds: [sportLeagueSeasonId],
        });
      }
      await tournamentsEventEach(tour.id);
      const { result: { created, unplacedNames }, statements } = await recordStatements(() => sportEvents.importProviderSeason({
        sportLeagueId: tour.id, sportLeagueSeasonId, providerCode: PROVIDER_ID, sportLeagueProviderMappingId: tour.sportLeagueProviderMappingId, providerEvents: slate,
      }));
      expect([created.length, unplacedNames.length]).toEqual([size, 0]);
      expect(created.every((summary) => summary.slots.length === 1)).toBe(true);
      counts.push(statementCounts(statements));
    }

    // Every new slot takes its tournament's dates, one update each; nothing else grows with the slate.
    const others = (count: ReadonlyArray<readonly [string, number]>) => count.filter(([statement]) => statement !== 'UPDATE sport_league_season_competition_slots');
    expect(others(counts[1])).toEqual(others(counts[0]));
  });

  it('creates each event linked to its provider with the rounds its dates imply and the default tiers, answering what a read gives', async () => {
    const tour = await golfTour();
    const slate = providerSlate(2, 2087);
    const { sportEvents } = integrationSportEventServices();
    const sportLeagueSeasonId = await fixtureSeasonId(getPrisma(), tour.id, 2087);
    await slotsFor(tour, sportLeagueSeasonId, slate);

    const { created } = await sportEvents.importProviderSeason({ sportLeagueId: tour.id, sportLeagueSeasonId, providerCode: PROVIDER_ID, sportLeagueProviderMappingId: tour.sportLeagueProviderMappingId, providerEvents: slate });

    expect(created.map(({ event }) => [event.name, event.status, event.roundCount])).toEqual(
      slate.map((providerEvent) => [providerEvent.name, 'DRAFT', 4]),
    );
    // The events just made are answered without how they are fed, which the read says.
    for (const [index, summary] of created.entries()) {
      const answered = await sportEvents.requireAdminSummary(summary.event.id);
      const { sync } = answered;
      expect(eventViewOf({ ...summary, sync }, new Date())).toEqual(answered);
      expect(sync.providerMappings).toEqual([{ providerCode: ProviderCode.BALLDONTLIE, providerName: 'BALLDONTLIE', externalId: slate[index]?.externalId }]);
    }
    const first = expectDefined(created[0]);
    const rounds = await getPrisma().sportEventRound.findMany({ where: { sportEventId: first.event.id }, orderBy: { roundNumber: 'asc' } });
    expect(rounds.map((round) => round.scheduledDate.toISOString().slice(0, 10))).toEqual(['2087-04-02', '2087-04-03', '2087-04-04', '2087-04-05']);
    expect(first).toMatchObject({ tierCount: 6, participantCount: 0, adminCounts: { emptyTierNumbers: [1, 2, 3, 4, 5, 6], contestCount: 0 } });
  });

  it('skips an event already linked, and creates a provider event whose name a hand-made event of the Season shares: events are told apart by feed id, never by name', async () => {
    const tour = await golfTour();
    const [linked, fresh] = providerSlate(2, 2087);
    const { sportEvents } = integrationSportEventServices();
    const sportLeagueSeasonId = await fixtureSeasonId(getPrisma(), tour.id, 2087);
    await slotsFor(tour, sportLeagueSeasonId, [expectDefined(linked), expectDefined(fresh)]);
    await sportEvents.importProviderSeason({ sportLeagueId: tour.id, sportLeagueSeasonId, providerCode: PROVIDER_ID, sportLeagueProviderMappingId: tour.sportLeagueProviderMappingId, providerEvents: [expectDefined(linked)] });
    await testEvent(tour.id, expectDefined(fresh).startDate, expectDefined(fresh).name);

    const result = await sportEvents.importProviderSeason({ sportLeagueId: tour.id, sportLeagueSeasonId, providerCode: PROVIDER_ID, sportLeagueProviderMappingId: tour.sportLeagueProviderMappingId, providerEvents: [expectDefined(linked), expectDefined(fresh)] });

    const made = expectDefined(result.created[0]).event.id;
    expect(result.created).toHaveLength(1);
    expect((await sportEvents.requireAdminSummary(made)).sync.providerMappings.map((mapping) => mapping.externalId)).toEqual([expectDefined(fresh).externalId]);
    expect(result.skipped).toEqual([{ externalId: expectDefined(linked).externalId, name: expectDefined(linked).name, reason: 'ALREADY_LINKED' }]);
  });
});

describe('Editing an event\'s tiers (#1253)', () => {
  /** A root admin saving a test event's tier list: a test event's own write asks no note. */
  const ADMIN = { userId: randomUUID(), note: null };
  const tier = (index: number) => ({ tierKey: `tier-${index}`, tierNumber: index });

  it('saves a tier list in the same number of queries however many tiers stay as they were', async () => {
    const tour = await golfTour();
    const { tiers } = integrationSportEventServices();
    const six = await testEvent(tour.id, new Date('2087-05-06T12:00:00.000Z'), 'Six Tier Open');
    const two = await testEvent(tour.id, new Date('2087-05-13T12:00:00.000Z'), 'Two Tier Open');
    await asWriteRoute(() => tiers.replaceTiers({ sportEventId: six.id, admin: ADMIN, tiers: [1, 2, 3, 4, 5, 6].map(tier) }));
    await asWriteRoute(() => tiers.replaceTiers({ sportEventId: two.id, admin: ADMIN, tiers: [tier(1), tier(2)] }));

    const counts = [];
    for (const [event, size] of [[two, 2], [six, 6]] as const) {
      const { statements } = await recordStatements(() => asWriteRoute(() => integrationSportEventServices().tiers.replaceTiers({
        sportEventId: event.id,
        admin: ADMIN,
        tiers: [...Array.from({ length: size }, (_, index) => tier(index + 1)), tier(size + 1)],
      })));
      counts.push(statementCounts(statements));
    }

    expect(counts[1]).toEqual(counts[0]);
  });

  it('reverses, removes and adds tiers in one save, a new tier taking a removed one\'s number and kept tiers keeping their rows', async () => {
    const tour = await golfTour();
    const { tiers } = integrationSportEventServices();
    const created = await testEvent(tour.id, new Date('2087-05-06T12:00:00.000Z'), 'Shuffle Open');
    await asWriteRoute(() => tiers.replaceTiers({ sportEventId: created.id, admin: ADMIN, tiers: [1, 2, 3, 4, 5, 6].map(tier) }));
    const before = await getPrisma().sportEventSlotTier.findMany({ where: { slot: { sportEventId: created.id } } });
    const idByKey = new Map(before.map((row) => [row.tierKey, row.id]));

    await asWriteRoute(() => tiers.replaceTiers({
      sportEventId: created.id,
      admin: ADMIN,
      tiers: [
        ...[1, 2, 3, 4, 5].map((index) => ({ ...tier(index), tierNumber: 6 - index })),
        { tierKey: 'tier-new', tierNumber: 6 },
      ],
    }));

    const after = await getPrisma().sportEventSlotTier.findMany({ where: { slot: { sportEventId: created.id } }, orderBy: { tierNumber: 'asc' } });
    expect(after.map((row) => [row.tierKey, row.tierNumber])).toEqual([
      ['tier-5', 1], ['tier-4', 2], ['tier-3', 3], ['tier-2', 4], ['tier-1', 5], ['tier-new', 6],
    ]);
    expect(after.filter((row) => row.tierKey !== 'tier-new').every((row) => row.id === idByKey.get(row.tierKey))).toBe(true);
  });
});
