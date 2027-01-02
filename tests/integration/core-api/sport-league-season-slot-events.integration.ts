/**
 * The Season list's covering event and findings count per slot (#3409) against real Postgres:
 * an event across two slots is sent alike on both with its counts, a free slot has none, and each
 * slot counts its own findings needing action. No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ProviderSyncFindingKind, ProviderSyncFindingSeverity, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { SportLeagueSeasonListResponseSchema } from '@poolmaster/shared/dto/sport-catalog.dto';
import { integrationAdapters, cleanupTestData, createTestUser, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationOwners } from '../helpers';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportRowKeys } from '../../support/sport-rows';
import { sportPlay } from '../../support/sport-play';
import { fixtureSeasonId } from '../../support/event-edition';
import { createEventOnSlots } from '../../support/slotted-events';
import { testSlotIdIn } from '../../support/test-slots';
import { expectDefined } from '../../support/expect-defined';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const day = (offset: number) => new Date(Date.UTC(2026, 5, 1 + offset, 12));

async function golfLeague() {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.GOLF }, create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) }, update: {} });
  return prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.GOLF), sportId: sport.id, name: `Slot Events Tour ${randomUUID().slice(0, 8)}` } });
}

async function openFinding(input: { sportLeagueId: string; seasonSlotId: string; sportEventId: string | null; severity?: ProviderSyncFindingSeverity; status?: 'OPEN' | 'RESOLVED' }) {
  await getPrisma().providerSyncFinding.create({
    data: {
      kind: ProviderSyncFindingKind.EVENT_ROUND_NOT_SCORED, severity: input.severity ?? ProviderSyncFindingSeverity.WARNING, status: input.status ?? 'OPEN',
      sportLeagueId: input.sportLeagueId, seasonSlotId: input.seasonSlotId, sportEventId: input.sportEventId, providerId: BALLDONTLIE_TEST_PROVIDER_ID,
      providerValue: randomUUID(), firstSeenAt: day(0), lastSeenAt: day(0), statusChangedAt: day(0),
    },
  });
}

describe('GET /api/v1/sport-leagues/:sportLeagueId/seasons: each slot\'s covering event and findings (#3409)', () => {
  it('sends an event across two slots alike on both with its findings count, no event and no status move on a free slot, and each slot\'s own open findings that need action', async () => {
    const prisma = getPrisma();
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const league = await golfLeague();
    const sportLeagueSeasonId = await fixtureSeasonId(prisma, league.id, 2026);
    const first = await testSlotIdIn(prisma, league.id, sportLeagueSeasonId, day(1));
    const second = await testSlotIdIn(prisma, league.id, sportLeagueSeasonId, day(2));
    const free = await testSlotIdIn(prisma, league.id, sportLeagueSeasonId, day(10));
    const event = await createEventOnSlots(prisma, { sportLeagueId: league.id, sportLeagueSeasonId, name: 'Two Day Open', seasonSlotIds: [first, second], status: SportEventStatus.DRAFT });
    await openFinding({ sportLeagueId: league.id, seasonSlotId: first, sportEventId: event.id });
    await openFinding({ sportLeagueId: league.id, seasonSlotId: first, sportEventId: event.id, severity: ProviderSyncFindingSeverity.ERROR });
    // Neither a resolved finding nor one of a severity that needs no action is counted.
    await openFinding({ sportLeagueId: league.id, seasonSlotId: second, sportEventId: event.id, status: 'RESOLVED' });
    await openFinding({ sportLeagueId: league.id, seasonSlotId: free, sportEventId: null, severity: ProviderSyncFindingSeverity.INFO });

    const response = await getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues/${league.id}/seasons`, headers: rootAdmin.headers });

    expect(response.statusCode).toBe(200);
    const season = expectDefined(SportLeagueSeasonListResponseSchema.parse(response.json()).seasons.find((each) => each.id === sportLeagueSeasonId));
    const slots = season.phases.flatMap((phase) => phase.competitions).flatMap((competition) => competition.slots);
    const slotOf = (id: string) => expectDefined(slots.find((slot) => slot.id === id));
    const covering = { id: event.id, name: 'Two Day Open', weekName: null, status: SportEventStatus.DRAFT, autoReleaseOutcome: null, contestCount: 0, openFindingCount: 2 };
    expect(slotOf(first)).toMatchObject({ sportEventId: event.id, event: covering, openFindingCount: 2 });
    expect(slotOf(second)).toMatchObject({ sportEventId: event.id, event: covering, openFindingCount: 0 });
    expect(slotOf(free)).toMatchObject({ sportEventId: null, event: null, openFindingCount: 0 });
    // A status move is made through the slot's event, so a slot no event plays is offered none.
    expect([slotOf(first).allowedStatusMoves, slotOf(free).allowedStatusMoves]).toEqual([['IN_PROGRESS', 'COMPLETED', 'CANCELLED'], []]);
  });
});

describe('PrismaProviderSyncFindingRepository.countOpenOfSeveritiesBySubject and SportLeaguePageReader.readSlotEvents', () => {
  it('counts one league\'s open findings of the severities asked by Season slot and by event, leaving out a resolved one, another severity and another league\'s', async () => {
    const prisma = getPrisma();
    const [league, other] = [await golfLeague(), await golfLeague()];
    const seasonId = await fixtureSeasonId(prisma, league.id, 2026);
    const otherSeasonId = await fixtureSeasonId(prisma, other.id, 2026);
    const [first, second] = [await testSlotIdIn(prisma, league.id, seasonId, day(1)), await testSlotIdIn(prisma, league.id, seasonId, day(2))];
    const otherSlot = await testSlotIdIn(prisma, other.id, otherSeasonId, day(1));
    const event = await createEventOnSlots(prisma, { sportLeagueId: league.id, sportLeagueSeasonId: seasonId, name: 'Counted Open', seasonSlotIds: [first, second], status: SportEventStatus.DRAFT });
    await openFinding({ sportLeagueId: league.id, seasonSlotId: first, sportEventId: event.id });
    await openFinding({ sportLeagueId: league.id, seasonSlotId: first, sportEventId: null, severity: ProviderSyncFindingSeverity.ERROR });
    await openFinding({ sportLeagueId: league.id, seasonSlotId: second, sportEventId: event.id, status: 'RESOLVED' });
    await openFinding({ sportLeagueId: league.id, seasonSlotId: second, sportEventId: null, severity: ProviderSyncFindingSeverity.INFO });
    await openFinding({ sportLeagueId: other.id, seasonSlotId: otherSlot, sportEventId: null });

    const counts = await integrationOwners().ingestion.providerSyncFindings
      .countOpenOfSeveritiesBySubject(league.id, [ProviderSyncFindingSeverity.ERROR, ProviderSyncFindingSeverity.WARNING]);

    expect([...counts.bySeasonSlot.entries()]).toEqual([[first, 2]]);
    expect([...counts.bySportEvent.entries()]).toEqual([[event.id, 1]]);
  });

  it('reads each event asked for once, with its shown name, status and release outcome, in id order, and nothing for no ids', async () => {
    const prisma = getPrisma();
    const league = await golfLeague();
    const seasonId = await fixtureSeasonId(prisma, league.id, 2026);
    const slot = await testSlotIdIn(prisma, league.id, seasonId, day(1));
    const asked = await createEventOnSlots(prisma, { sportLeagueId: league.id, sportLeagueSeasonId: seasonId, name: 'Asked Open', seasonSlotIds: [slot], status: SportEventStatus.DRAFT });
    await createEventOnSlots(prisma, { sportLeagueId: league.id, sportLeagueSeasonId: seasonId, name: 'Unasked Open', seasonSlotIds: [await testSlotIdIn(prisma, league.id, seasonId, day(3))], status: SportEventStatus.DRAFT });
    const reader = integrationAdapters().sportLeaguePages;

    await expect(reader.readSlotEvents([asked.id, asked.id])).resolves.toEqual([
      { id: asked.id, name: { name: 'Asked Open', weekName: null }, status: SportEventStatus.DRAFT, autoReleaseOutcome: null },
    ]);
    await expect(reader.readSlotEvents([])).resolves.toEqual([]);
  });
});
