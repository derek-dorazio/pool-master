import { viaAdmin } from '../../support/in-memory-background-jobs';
import { randomUUID } from 'crypto';
import { Sport } from '@poolmaster/shared/domain';
import { SportEventParticipantListResponseSchema, type SportEventListResponse, type SportEventResponse } from '@poolmaster/shared/dto';
import {
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  integrationEventLifecycle,
  setupIntegrationTests,
  teardownIntegrationTests,
  withoutJsonBodyHeaders,
} from '../helpers';
import { fixtureSeasonId, freshEventEdition, createEventOnRoundSlots } from '../../support/event-edition';
import { standardPricingIn } from '../../support/budget-pricing';
import { tierSetSlot, tierSetSlotRoute, defineTiersByHand, valueByHand } from '../../support/event-tier-sets';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { participantLeagueIdForSport } from '../../support/participant-league';
import { sportRowKeys } from '../../support/sport-rows';
import { sportPlay } from '../../support/sport-play';
import { createMatchRow } from '../../support/match-rows';
import { expectSameStatementCount } from '../query-scaling';
import { newScoringConfigurationId } from '../../support/scoring-configuration';
import { recordStatements, statementCounts } from '../statement-log';
import { newRulesConfigurationId, testRules } from '../../support/rules-configuration';
import { createSlottedEvent } from '../../support/slotted-events';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});


/**
 * Makes the event's first slot's set through the route while the event is a draft, then releases
 * it through the lifecycle (the release route's readiness checks are not this file's subject):
 * a released event's tier-set slot already holds its set, as one released in production does.
 */
async function releaseWithFirstSetMade(admin: { headers: Record<string, string>; user: { id: string } }, sportEventId: string, firstSeasonSlotId: string): Promise<void> {
  const made = await getApp().inject({ method: 'PUT', url: `/api/v1/events/${sportEventId}/slots/${firstSeasonSlotId}/tiers`, headers: admin.headers, payload: { tiers: [{ tierKey: 'A', tierNumber: 1 }] } });
  expect(made.statusCode).toBe(200);
  // The root admin's release request moves the event.
  await viaAdmin(admin.user.id)(() => integrationEventLifecycle().applySportEventStatusTransition({ sportEventId, toStatus: 'SCHEDULED', actor: { type: 'ROOT_ADMIN' }, release: { autoReleaseCheck: null } }));
}

describe('events routes', () => {
  it('filters events by status and returns contest-eligible readiness for loaded fields', async () => {
    const prisma = getPrisma();
    const viewer = await createTestUser({ displayName: 'Events Route Viewer' });
    const participantId = randomUUID();

    await prisma.sport.upsert({
      where: { sport: Sport.GOLF },
      update: {},
      create: {
        id: randomUUID(),
        sport: Sport.GOLF,
        ...sportRowKeys(Sport.GOLF),
      },
    });

    const slots = [{ startsAt: new Date('2099-04-20T15:00:00.000Z'), endsAt: new Date('2099-04-23T23:00:00.000Z') }] as const;
    const { id: eligibleEventId } = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: 'Eligible Golf Event', status: 'SCHEDULED', slots });
    const { id: filteredOutEventId } = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: 'Filtered Out Event', status: 'COMPLETED', slots });

    await prisma.participant.create({
      data: {
        id: participantId,
        sportLeagueId: await participantLeagueIdForSport(prisma, Sport.GOLF),
        participantType: 'INDIVIDUAL',
        name: 'Ready Golfer',
      },
    });
    await prisma.sportEventParticipant.create({
      data: {
        sportEventId: eligibleEventId,
        participantId,
      },
    });

    try {
      const res = await getApp().inject({
        method: 'GET',
        url: '/api/v1/events/?sport=GOLF',
        headers: viewer.headers,
      });

      expect(res.statusCode).toBe(200);
      const events = res.json<{ events: Array<{ id: string }> }>().events;
      expect(events).toContainEqual(
        expect.objectContaining({
          id: eligibleEventId,
          providerMappings: [],
          sport: Sport.GOLF,
          readinessStatus: 'CONTEST_ELIGIBLE',
          contestEligible: true,
        }),
      );
      expect(events.map((event) => event.id)).not.toContain(filteredOutEventId);
    } finally {
      await prisma.sportEventParticipantStanding.deleteMany({
        where: {
          sportEventParticipant: { sportEventId: eligibleEventId },
        },
      });
      await prisma.sportEventParticipant.deleteMany({
        where: { sportEventId: eligibleEventId },
      });
      await prisma.participant.deleteMany({ where: { id: participantId } });
      await prisma.sportEvent.deleteMany({
        where: { id: { in: [eligibleEventId, filteredOutEventId] } },
      });
    }
  });

  it('lists a draft event, as not released, to a root admin only, and a released event whose start has passed as started', async () => {
    const prisma = getPrisma();
    const viewer = await createTestUser({ displayName: 'Events Readiness Viewer' });
    const admin = await createTestUser({ displayName: 'Events Readiness Admin', isRootAdmin: true });
    const participantId = randomUUID();

    await prisma.sport.upsert({
      where: { sport: Sport.GOLF },
      update: {},
      create: {
        id: randomUUID(),
        sport: Sport.GOLF,
        ...sportRowKeys(Sport.GOLF),
      },
    });

    const { id: notReleasedEventId } = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: 'Not Released Event', status: 'DRAFT', slots: [{ startsAt: new Date('2099-04-20T15:00:00.000Z') }] });
    // Released, but its start time has passed: the contest cutoff.
    const { id: lockedEventId } = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: 'Started Event', status: 'SCHEDULED', slots: [{ startsAt: new Date('2000-04-20T15:00:00.000Z') }] });

    await prisma.participant.create({
      data: {
        id: participantId,
        sportLeagueId: await participantLeagueIdForSport(prisma, Sport.GOLF),
        participantType: 'INDIVIDUAL',
        name: 'Locked Golfer',
      },
    });
    await prisma.sportEventParticipant.create({
      data: {
        sportEventId: lockedEventId,
        participantId,
      },
    });

    try {
      type EventList = { events: Array<{ id: string; status: string; readinessStatus: string }> };
      // A draft can take no contest yet, so it is in its Season's list, not the sport's offerable one.
      const draftSeasonId = (await prisma.sportEvent.findUniqueOrThrow({ where: { id: notReleasedEventId }, select: { sportLeagueSeasonId: true } })).sportLeagueSeasonId;
      const adminSeasonRes = await getApp().inject({
        method: 'GET',
        url: `/api/v1/events/?sportLeagueSeasonId=${draftSeasonId}`,
        headers: admin.headers,
      });
      expect(adminSeasonRes.statusCode).toBe(200);
      const adminRes = await getApp().inject({
        method: 'GET',
        url: '/api/v1/events/?sport=GOLF',
        headers: admin.headers,
      });
      expect(adminRes.statusCode).toBe(200);
      const adminEvents = adminRes.json<EventList>().events;
      expect(adminEvents.map((event) => event.id)).not.toContain(notReleasedEventId);
      expect(adminSeasonRes.json<EventList>().events.find((event) => event.id === notReleasedEventId)).toMatchObject({
        status: 'DRAFT',
        readinessStatus: 'NOT_RELEASED',
      });
      expect(adminEvents.find((event) => event.id === lockedEventId)).toMatchObject({
        readinessStatus: 'EVENT_STARTED',
      });

      const viewerRes = await getApp().inject({
        method: 'GET',
        url: '/api/v1/events/?sport=GOLF',
        headers: viewer.headers,
      });
      expect(viewerRes.statusCode).toBe(200);
      const viewerIds = viewerRes.json<EventList>().events.map((event) => event.id);
      expect(viewerIds).toContain(lockedEventId);
      expect(viewerIds).not.toContain(notReleasedEventId);
    } finally {
      await prisma.sportEventParticipantStanding.deleteMany({
        where: {
          sportEventParticipant: { sportEventId: lockedEventId },
        },
      });
      await prisma.sportEventParticipant.deleteMany({
        where: { sportEventId: lockedEventId },
      });
      await prisma.participant.deleteMany({ where: { id: participantId } });
      await prisma.sportEvent.deleteMany({
        where: { id: { in: [notReleasedEventId, lockedEventId] } },
      });
    }
  });

  describe('release for contests', () => {
    /**
     * A draft PGA TOUR event on a test slot of a tournament its seeded tiered and budget setups
     * cover, so its tiers and prices are release checks.
     */
    async function seedDraftGolfEvent(options: { tiered: boolean }) {
      const prisma = getPrisma();
      const participantId = randomUUID();
      const { id: eventId } = await createSlottedEvent(prisma, {
        ...(await freshEventEdition(prisma, { onPgaTour: true })), name: 'Release Route Open', status: 'DRAFT', slots: [{ startsAt: new Date('2099-04-20T15:00:00.000Z') }], isTestData: true,
      });
      await prisma.participant.create({
        data: {
          id: participantId,
          sportLeagueId: await participantLeagueIdForSport(prisma, Sport.GOLF),
          participantType: 'INDIVIDUAL',
          name: 'Release Route Golfer',
        },
      });
      const entry = await prisma.sportEventParticipant.create({
        // A rank gives the field an order to tier and price by (#2040: never by name).
        data: { sportEventId: eventId, participantId, ranking: 1 },
      });
      // Its one slot holds its tiers and prices (#2044).
      const slot = await tierSetSlot(prisma, eventId);
      if (options.tiered) {
        await defineTiersByHand(prisma, slot, [{ tierKey: 'A', tierNumber: 1 }]);
        await valueByHand(prisma, slot, [{ sportEventParticipantId: entry.id, tierKey: 'A', tierOrderIndex: 1 }]);
      }
      return eventId;
    }

    const tierPayload = {
      tiers: [{ tierKey: 'A', tierNumber: 1 }],
    };

    it("refuses a tier size on an event of a league whose tier profile lays tiers out by ranges, with 422 TIER_SIZE_NOT_FOR_RANGES", async () => {
      const prisma = getPrisma();
      const admin = await createTestUser({ displayName: 'Range Tier Admin', isRootAdmin: true });
      // The NFL's own tier profile is seed ranges (#2160); the draft is a test event of this test's own on it.
      const nfl = await prisma.sportLeague.findFirstOrThrow({ where: { platformTierProfile: { type: 'RANGES' }, sport: { sport: Sport.FOOTBALL } }, select: { id: true } });
      const { id: eventId } = await createSlottedEvent(prisma, {
        ...(await freshEventEdition(prisma, { sport: Sport.FOOTBALL, sportLeagueId: nfl.id })), name: 'Range Tier Open', status: 'DRAFT', slots: [{ startsAt: new Date('2099-04-20T15:00:00.000Z') }], isTestData: true,
      });
      try {
        const sized = await getApp().inject({ method: 'POST', url: await tierSetSlotRoute(prisma, eventId, 'tiers/auto-assign'), headers: admin.headers, payload: { tierSize: 4 } });
        expect([sized.statusCode, sized.json<{ error: { code: string } }>().error.code]).toEqual([422, 'TIER_SIZE_NOT_FOR_RANGES']);
      } finally {
        await prisma.sportEvent.delete({ where: { id: eventId } });
      }
    });

    it('releases a tiered draft for a root admin, clearing its held automatic check in the one write that releases it, then locks its tiers', async () => {
      const admin = await createTestUser({ displayName: 'Release Route Admin', isRootAdmin: true });
      const eventId = await seedDraftGolfEvent({ tiered: true });

      const draftTierRes = await getApp().inject({
        method: 'PUT',
        url: await tierSetSlotRoute(getPrisma(), eventId, 'tiers'),
        headers: admin.headers,
        payload: tierPayload,
      });
      expect(draftTierRes.statusCode).toBe(200);

      const unpricedRes = await getApp().inject({
        method: 'POST',
        url: `/api/v1/events/${eventId}/release`,
        headers: withoutJsonBodyHeaders(admin.headers),
      });
      expect(unpricedRes.statusCode).toBe(422);
      const unpriced = unpricedRes.json<{ error: { code: string; message: string } }>();
      expect(unpriced.error.code).toBe('SPORT_EVENT_NOT_READY');
      expect(unpriced.error.message).toContain('its prices have not been assigned');
      // The read offers no release while the release is refused (#3300).
      const readEvent = async () => (await getApp().inject({ method: 'GET', url: `/api/v1/events/${eventId}`, headers: withoutJsonBodyHeaders(admin.headers) })).json<SportEventResponse>().event;
      expect((await readEvent()).releaseConsequence).toBeNull();

      const pricesRes = await getApp().inject({
        method: 'POST',
        url: await tierSetSlotRoute(getPrisma(), eventId, 'prices/auto-assign'),
        headers: admin.headers,
        payload: await standardPricingIn(getPrisma()),
      });
      expect(pricesRes.statusCode).toBe(200);
      expect(SportEventParticipantListResponseSchema.safeParse(pricesRes.json()).success).toBe(true);
      expect(pricesRes.json()).toMatchObject({ participants: [{ valuation: { price: 12000, priceAssignedSource: 'AUTO_RANKING' } }] });

      // The sweep held it earlier; the root admin's release replaces that judgement.
      await getPrisma().sportEvent.update({
        where: { id: eventId },
        data: { autoReleaseCheckedAt: new Date(), autoReleaseOutcome: 'HELD', autoReleaseFailedChecks: ['PRICES_ASSIGNED'] },
      });
      // Once ready, the read offers what the release will do: one slot to start, its tiers and prices locking.
      const offered = (await readEvent()).releaseConsequence;
      expect(offered).toEqual({ eventBecomes: 'SCHEDULED', slotsToStart: 1, slotsStarted: 0, locksTiers: true, locksSeeds: false, undoable: false });
      const { result: releaseRes, statements } = await recordStatements(() => getApp().inject({
        method: 'POST',
        url: `/api/v1/events/${eventId}/release`,
        headers: withoutJsonBodyHeaders(admin.headers),
      }));
      expect(releaseRes.statusCode).toBe(200);
      // The release answers what the read offered, and the event then stands where it said.
      expect(releaseRes.json()).toEqual({ eventId, consequence: offered });
      const released = await readEvent();
      expect(released).toMatchObject({ id: eventId, status: offered?.eventBecomes, readinessStatus: 'CONTEST_ELIGIBLE', releaseConsequence: null });
      // The status, the release time and the cleared check are one statement.
      expect(statementCounts(statements)).toEqual(expect.arrayContaining([['UPDATE sport_events', 1]]));
      await expect(getPrisma().sportEvent.findUniqueOrThrow({
        where: { id: eventId },
        select: { autoReleaseCheckedAt: true, autoReleaseOutcome: true, autoReleaseFailedChecks: true },
      })).resolves.toEqual({ autoReleaseCheckedAt: null, autoReleaseOutcome: null, autoReleaseFailedChecks: [] });

      const lockedTierRes = await getApp().inject({
        method: 'PUT',
        url: await tierSetSlotRoute(getPrisma(), eventId, 'tiers'),
        headers: admin.headers,
        payload: tierPayload,
      });
      expect(lockedTierRes.statusCode).toBe(409);
      expect(lockedTierRes.json()).toMatchObject({ error: { code: 'SPORT_EVENT_TIERS_LOCKED' } });
      expect(released).toMatchObject({ pricing: await standardPricingIn(getPrisma()) });

      const lockedPricesRes = await getApp().inject({
        method: 'POST',
        url: await tierSetSlotRoute(getPrisma(), eventId, 'prices/auto-assign'),
        headers: admin.headers,
        payload: { ...(await standardPricingIn(getPrisma())), salaryCap: 5000, unit: 10 },
      });
      expect(lockedPricesRes.statusCode).toBe(409);
      expect(lockedPricesRes.json()).toMatchObject({ error: { code: 'SPORT_EVENT_TIERS_LOCKED' } });

      const againRes = await getApp().inject({
        method: 'POST',
        url: `/api/v1/events/${eventId}/release`,
        headers: withoutJsonBodyHeaders(admin.headers),
      });
      expect(againRes.statusCode).toBe(409);
      expect(againRes.json()).toMatchObject({ error: { code: 'SPORT_EVENT_NOT_DRAFT' } });
    });

    it('prices with the profile a request names by id and records that id, dropping a profile name sent with it like any unknown key (#2205)', async () => {
      const admin = await createTestUser({ displayName: 'Price By Id Admin', isRootAdmin: true });
      const eventId = await seedDraftGolfEvent({ tiered: true });
      const standard = await standardPricingIn(getPrisma());

      const res = await getApp().inject({
        method: 'POST',
        url: await tierSetSlotRoute(getPrisma(), eventId, 'prices/auto-assign'),
        headers: admin.headers,
        payload: { ...standard, profileName: 'Standard' },
      });

      expect(res.statusCode).toBe(200);
      const stored = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: eventId }, select: { platformPricingProfileId: true, salaryCap: true } });
      expect(stored).toEqual({ platformPricingProfileId: standard.platformPricingProfileId, salaryCap: standard.salaryCap });
    });

    it('keeps a priced slot naming its pricing profile by id when the profile is renamed, so the event read still answers that profile (#2044, #2205)', async () => {
      const admin = await createTestUser({ displayName: 'Price Rename Admin', isRootAdmin: true });
      const eventId = await seedDraftGolfEvent({ tiered: true });
      const standard = await standardPricingIn(getPrisma());
      const priced = await getApp().inject({ method: 'POST', url: await tierSetSlotRoute(getPrisma(), eventId, 'prices/auto-assign'), headers: admin.headers, payload: standard });
      expect(priced.statusCode).toBe(200);
      const { name } = await getPrisma().platformPricingProfile.findUniqueOrThrow({ where: { id: standard.platformPricingProfileId }, select: { name: true } });

      await getPrisma().platformPricingProfile.update({ where: { id: standard.platformPricingProfileId }, data: { name: `Renamed ${randomUUID()}` } });
      try {
        const read = await getApp().inject({ method: 'GET', url: `/api/v1/events/${eventId}`, headers: withoutJsonBodyHeaders(admin.headers) });
        const { event } = read.json<{ event: { tierSets: Array<{ isTierSetSlot: boolean; pricing: { platformPricingProfileId: string } | null }> } }>();
        expect(event.tierSets.find((set) => set.isTierSetSlot)?.pricing?.platformPricingProfileId).toBe(standard.platformPricingProfileId);
        const stored = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: eventId }, select: { platformPricingProfileId: true, salaryCap: true } });
        expect(stored).toEqual({ platformPricingProfileId: standard.platformPricingProfileId, salaryCap: standard.salaryCap });
      } finally {
        // The Standard profile is shared seed data: it gets its name back.
        await getPrisma().platformPricingProfile.update({ where: { id: standard.platformPricingProfileId }, data: { name } });
      }
    });

    it('refuses to price with a pricing profile id there is no profile for with 404 PLATFORM_PRICING_PROFILE_NOT_FOUND and records no pricing (#2205)', async () => {
      const admin = await createTestUser({ displayName: 'Price Unknown Profile Admin', isRootAdmin: true });
      const eventId = await seedDraftGolfEvent({ tiered: true });

      const res = await getApp().inject({
        method: 'POST',
        url: await tierSetSlotRoute(getPrisma(), eventId, 'prices/auto-assign'),
        headers: admin.headers,
        payload: { ...(await standardPricingIn(getPrisma())), platformPricingProfileId: randomUUID() },
      });

      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ error: { code: 'PLATFORM_PRICING_PROFILE_NOT_FOUND' } });
      const stored = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: eventId }, select: { platformPricingProfileId: true, salaryCap: true } });
      expect(stored).toEqual({ platformPricingProfileId: null, salaryCap: null });
    });

    it('refuses to release a draft whose golfer has no tier with 422 SPORT_EVENT_NOT_READY and leaves it a draft', async () => {
      const admin = await createTestUser({ displayName: 'Release Untiered Admin', isRootAdmin: true });
      const eventId = await seedDraftGolfEvent({ tiered: false });

      const res = await getApp().inject({
        method: 'POST',
        url: `/api/v1/events/${eventId}/release`,
        headers: withoutJsonBodyHeaders(admin.headers),
      });

      expect(res.statusCode).toBe(422);
      expect(res.json()).toMatchObject({ error: { code: 'SPORT_EVENT_NOT_READY' } });
      const stored = await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: eventId } });
      expect(stored.status).toBe('DRAFT');
    });

    it('refuses to release a tiered, priced draft that has an empty tier with 422 SPORT_EVENT_NOT_READY naming the tier by its number, and leaves it a draft', async () => {
      const admin = await createTestUser({ displayName: 'Release Empty Tier Admin', isRootAdmin: true });
      const eventId = await seedDraftGolfEvent({ tiered: true });
      await defineTiersByHand(getPrisma(), await tierSetSlot(getPrisma(), eventId), [{ tierKey: 'A', tierNumber: 1 }, { tierKey: 'B', tierNumber: 2 }]);
      const pricesRes = await getApp().inject({
        method: 'POST',
        url: await tierSetSlotRoute(getPrisma(), eventId, 'prices/auto-assign'),
        headers: admin.headers,
        payload: await standardPricingIn(getPrisma()),
      });
      expect(pricesRes.statusCode).toBe(200);

      const res = await getApp().inject({
        method: 'POST',
        url: `/api/v1/events/${eventId}/release`,
        headers: withoutJsonBodyHeaders(admin.headers),
      });

      expect(res.statusCode).toBe(422);
      const body = res.json<{ error: { code: string; message: string } }>();
      expect(body.error.code).toBe('SPORT_EVENT_NOT_READY');
      expect(body.error.message).toContain('Tier 2 has no golfers');
      const stored = await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: eventId } });
      expect(stored.status).toBe('DRAFT');
    });

    it('refuses a release from a user who is not a root admin with 403 and leaves the event a draft', async () => {
      const viewer = await createTestUser({ displayName: 'Release Route Member' });
      const eventId = await seedDraftGolfEvent({ tiered: true });

      const res = await getApp().inject({
        method: 'POST',
        url: `/api/v1/events/${eventId}/release`,
        headers: withoutJsonBodyHeaders(viewer.headers),
      });

      expect(res.statusCode).toBe(403);
      const stored = await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: eventId } });
      expect(stored.status).toBe('DRAFT');
    });

    it('hides a draft event from a signed-in user who is not a root admin with 404 EVENT_NOT_FOUND, while a root admin reads it', async () => {
      const admin = await createTestUser({ displayName: 'Draft Read Admin', isRootAdmin: true });
      const viewer = await createTestUser({ displayName: 'Draft Read Member' });
      const eventId = await seedDraftGolfEvent({ tiered: true });

      const viewerRes = await getApp().inject({
        method: 'GET',
        url: `/api/v1/events/${eventId}`,
        headers: viewer.headers,
      });
      expect(viewerRes.statusCode).toBe(404);
      expect(viewerRes.json()).toMatchObject({ error: { code: 'EVENT_NOT_FOUND' } });

      const adminRes = await getApp().inject({
        method: 'GET',
        url: `/api/v1/events/${eventId}`,
        headers: admin.headers,
      });
      expect(adminRes.statusCode).toBe(200);
      expect(adminRes.json()).toMatchObject({ event: { id: eventId, status: 'DRAFT' } });
    });

    it('lists a Season\'s DRAFT event to a root admin but leaves it out for a signed-in user who is not one', async () => {
      const prisma = getPrisma();
      const admin = await createTestUser({ displayName: 'Season List Admin', isRootAdmin: true });
      const viewer = await createTestUser({ displayName: 'Season List Member' });
      const sport = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.GOLF } });
      const sportLeague = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Season List Tour ${randomUUID()}` } });
      const sportLeagueSeasonId = await fixtureSeasonId(prisma, sportLeague.id, 2098);
      await prisma.sportEvent.createMany({
        data: [
          { sportLeagueId: sportLeague.id, status: 'SCHEDULED' as const, startDate: new Date('2098-04-20T15:00:00.000Z'), name: 'Season List Classic' },
          { sportLeagueId: sportLeague.id, status: 'DRAFT' as const, startDate: new Date('2098-05-20T15:00:00.000Z'), name: 'Season List Open' },
        ].map((edition) => ({
          ...edition,
          sportLeagueSeasonId,
        })),
      });
      const url = `/api/v1/events?sportLeagueSeasonId=${sportLeagueSeasonId}`;

      const viewerRes = await getApp().inject({ method: 'GET', url, headers: viewer.headers });
      expect(viewerRes.statusCode).toBe(200);
      expect(viewerRes.json<SportEventListResponse>().events.map((event) => event.name)).toEqual(['Season List Classic']);

      const adminRes = await getApp().inject({ method: 'GET', url, headers: admin.headers });
      expect(adminRes.statusCode).toBe(200);
      expect(adminRes.json<SportEventListResponse>().events.map((event) => String(event.name)).sort((a, b) => a.localeCompare(b))).toEqual(['Season List Classic', 'Season List Open']);
    });
  });
});

describe('each slot a tiered or budget template lists holds its own tier set (#2044)', () => {
  it('reads, edits and prices a later listed slot on its slot routes while the tier-set slot keeps its own, refuses an unknown slot with 404 and a slot no such template lists with 409', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ displayName: 'Slot Tier Admin', isRootAdmin: true });
    const { event, eventSlotIds: slotIds } = await createEventOnRoundSlots(prisma, { ...(await freshEventEdition(prisma)), name: 'Slot Tier Open', status: 'DRAFT' }, [{ slotKind: 'PLAY_IN', startsAt: new Date(Date.UTC(2099, 3, 20, 15)) }, { slotKind: 'ROUND_OF_64', startsAt: new Date(Date.UTC(2099, 3, 27, 15)) }, { slotKind: 'ROUND_OF_32', startsAt: new Date(Date.UTC(2099, 4, 4, 15)) }]);
    const slots = await prisma.sportEventSlot.findMany({
      where: { id: { in: slotIds } },
      select: { id: true, sportLeagueSeasonCompetitionSlotId: true, seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } },
    });
    const [playIn, roundOf64, roundOf32] = slotIds.map((id) => {
      const slot = slots.find((row) => row.id === id);
      if (!slot) throw new Error(`Slot ${id} was not made`);
      return slot;
    });
    // Tiered contests may start at the round of 64 or the round of 32; only a bracket lists the play-in.
    const template = { sportLeagueId: event.sportLeagueId, coverageMode: 'ONE_SLOT', name: 'Setup', description: 'Setup', sortOrder: 1 } as const;
    const templateIds: string[] = [];
    for (const [contestType, slot] of [['TIERED', roundOf64], ['BUDGET_PICK', roundOf32], ['BRACKET', playIn]] as const) {
      templateIds.push((await prisma.contestConfigTemplate.create({
        data: { scoringConfigurationId: await newScoringConfigurationId(prisma), rulesConfigurationId: await newRulesConfigurationId(prisma, testRules(contestType)), ...template, contestType, active: true, templateKey: `slot-tiers-${randomUUID()}`, slots: { create: { sportLeagueCompetitionSlotId: slot.seasonSlot.sportLeagueCompetitionSlotId } } },
        select: { id: true },
      })).id);
    }
    const participant = await prisma.participant.create({
      data: { id: randomUUID(), sportLeagueId: await participantLeagueIdForSport(prisma, Sport.GOLF), participantType: 'INDIVIDUAL', name: 'Slot Tier Golfer' },
    });
    await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id, ranking: 1 } });
    const slotUrl = (seasonSlotId: string, path: string) => `/api/v1/events/${event.id}/slots/${seasonSlotId}/${path}`;
    const inject = (method: 'GET' | 'PUT' | 'POST', url: string, payload?: object) => getApp().inject({
      method, url, headers: payload ? admin.headers : withoutJsonBodyHeaders(admin.headers), ...(payload ? { payload } : {}),
    });

    try {
      const later = roundOf32.sportLeagueSeasonCompetitionSlotId;
      const replaced = await inject('PUT', slotUrl(later, 'tiers'), { tiers: [{ tierKey: 'A', tierNumber: 1 }, { tierKey: 'B', tierNumber: 2 }] });
      expect(replaced.statusCode).toBe(200);
      const assigned = await inject('POST', slotUrl(later, 'tiers/auto-assign'), {});
      expect(assigned.statusCode).toBe(200);
      const priced = await inject('POST', slotUrl(later, 'prices/auto-assign'), await standardPricingIn(prisma));
      expect(priced.statusCode).toBe(200);
      expect(SportEventParticipantListResponseSchema.safeParse(priced.json()).success).toBe(true);

      const [laterTiers, tierSetTiers, laterField, tierSetField] = await Promise.all([
        inject('GET', slotUrl(later, 'tiers')),
        inject('GET', slotUrl(roundOf64.sportLeagueSeasonCompetitionSlotId, 'tiers')),
        inject('GET', slotUrl(later, 'participants')),
        inject('GET', `/api/v1/events/${event.id}/participants`),
      ]);
      const laterTierList = laterTiers.json<{ tiers: Array<{ id: string; tierKey: string }> }>().tiers;
      expect(laterTierList.map((tier) => tier.tierKey)).toEqual(['A', 'B']);
      expect(tierSetTiers.json<{ tiers: unknown[] }>().tiers).not.toHaveLength(2);
      expect(laterField.json()).toMatchObject({ participants: [{ valuation: { price: 12000, sportEventTierId: laterTierList[0]?.id } }] });
      expect(tierSetField.json<{ participants: Array<{ valuation?: { price?: number | null } | null }> }>().participants[0]?.valuation?.price ?? null).toBeNull();
      expect(await prisma.sportEventSlotTier.count({ where: { sportEventSlotId: roundOf32.id } })).toBe(2);
      expect(await prisma.sportEventSlotTier.count({ where: { sportEventSlotId: roundOf64.id, tierKey: 'B', tierNumber: 2 } })).toBe(0);

      const unknown = await inject('GET', slotUrl(randomUUID(), 'tiers'));
      expect(unknown.statusCode).toBe(404);
      expect(unknown.json()).toMatchObject({ error: { code: 'SPORT_EVENT_SLOT_NOT_FOUND' } });
      const noSet = await inject('PUT', slotUrl(playIn.sportLeagueSeasonCompetitionSlotId, 'tiers'), { tiers: [{ tierKey: 'A', tierNumber: 1 }] });
      expect(noSet.statusCode).toBe(409);
      expect(noSet.json()).toMatchObject({ error: { code: 'SLOT_HOLDS_NO_TIER_SET' } });
      expect(await prisma.sportEventSlotTier.count({ where: { sportEventSlotId: playIn.id } })).toBe(0);
    } finally {
      // The setups have no rules of their own: other tests list every template.
      await prisma.contestConfigTemplate.deleteMany({ where: { id: { in: templateIds } } });
    }
  });

  it('tiers a later slot from the teams that lost no decided game in an earlier slot, in Postgres: a loser is left out, a team on a bye and both teams of an unplayed game are in', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ displayName: 'Still In Admin', isRootAdmin: true });
    const { event, eventSlotIds: [roundOf64SlotId, roundOf32SlotId] } = await createEventOnRoundSlots(prisma, { ...(await freshEventEdition(prisma, { sport: Sport.BASKETBALL })), name: 'Still In Open', status: 'DRAFT' }, [{ slotKind: 'ROUND_OF_64', startsAt: new Date(Date.UTC(2099, 3, 20, 15)) }, { slotKind: 'ROUND_OF_32', startsAt: new Date(Date.UTC(2099, 3, 27, 15)) }]);
    const slots = await prisma.sportEventSlot.findMany({
      where: { sportEventId: event.id },
      select: { id: true, sportLeagueSeasonCompetitionSlotId: true, seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } },
    });
    const later = slots.find((slot) => slot.id === roundOf32SlotId);
    if (!later) throw new Error('The round of 32 slot was not made');
    // A knockout's games are head to head. A tiered contest may start at either round, so each holds a set.
    const template = await prisma.contestConfigTemplate.create({
      data: {
        scoringConfigurationId: await newScoringConfigurationId(prisma),
        sportLeagueId: event.sportLeagueId, coverageMode: 'ONE_SLOT', name: 'Setup', description: 'Setup', sortOrder: 1, rulesConfigurationId: await newRulesConfigurationId(prisma, testRules('TIERED')),
        contestType: 'TIERED', active: true, templateKey: `still-in-${randomUUID()}`,
        slots: { create: slots.map((slot) => ({ sportLeagueCompetitionSlotId: slot.seasonSlot.sportLeagueCompetitionSlotId })) },
      },
      select: { id: true },
    });
    const participantLeagueId = await participantLeagueIdForSport(prisma, Sport.BASKETBALL);
    const names = ['Loser', 'Winner', 'Unplayed One', 'Unplayed Two', 'Bye'];
    const rows = new Map<string, string>();
    const row = (name: string) => {
      const id = rows.get(name);
      if (id === undefined) throw new Error(`No field row for ${name}`);
      return id;
    };
    for (const [index, name] of names.entries()) {
      const participant = await prisma.participant.create({ data: { sportLeagueId: participantLeagueId, participantType: 'TEAM', name: `Still In ${name}` } });
      rows.set(name, (await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id, ranking: index + 1 } })).id);
    }
    const first = slots.find((slot) => slot.id === roundOf64SlotId);
    if (!first) throw new Error('The round of 64 slot was not made');
    // Released once its first slot's set is made: only a released event's games take results, and a later slot's set stays open until that slot starts.
    await releaseWithFirstSetMade(admin, event.id, first.sportLeagueSeasonCompetitionSlotId);
    const round = await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: event.id, roundNumber: 1 } } });
    const game = (matchNumber: number, teams: readonly [string, string], result?: { winnerSideNumber: number; scores: readonly [number, number] }) => createMatchRow(prisma, {
      sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber, teams, isNeutralSite: true, ...(result ? { result } : {}),
    });
    await game(1, [row('Loser'), row('Winner')], { winnerSideNumber: 2, scores: [1, 3] });
    await game(2, [row('Unplayed One'), row('Unplayed Two')]);
    const slotRoute = (path: string) => `/api/v1/events/${event.id}/slots/${later.sportLeagueSeasonCompetitionSlotId}/${path}`;

    try {
      expect((await getApp().inject({ method: 'PUT', url: slotRoute('tiers'), headers: admin.headers, payload: { tiers: [{ tierKey: 'A', tierNumber: 1 }] } })).statusCode).toBe(200);
      expect((await getApp().inject({ method: 'POST', url: slotRoute('tiers/auto-assign'), headers: admin.headers, payload: {} })).statusCode).toBe(200);

      const tiered = await prisma.sportEventSlotParticipantValuation.findMany({
        where: { sportEventSlotId: later.id, sportEventSlotTierId: { not: null } },
        select: { sportEventParticipantId: true },
      });
      const nameOf = new Map([...rows].map(([name, id]) => [id, name]));
      expect(tiered.map((row) => nameOf.get(row.sportEventParticipantId) ?? '').sort((left, right) => left.localeCompare(right))).toEqual(['Bye', 'Unplayed One', 'Unplayed Two', 'Winner']);
    } finally {
      await prisma.contestConfigTemplate.deleteMany({ where: { id: template.id } });
    }
  });

  it("auto-assigns a later slot's tiers in the same statements for 2 teams knocked out before it as for 20", async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ displayName: 'Still In Scaling Admin', isRootAdmin: true });
    const templateIds: string[] = [];
    try {
      await expectSameStatementCount({
        seed: async (losers) => {
          const { event, eventSlotIds: [roundOf64SlotId, roundOf32SlotId] } = await createEventOnRoundSlots(prisma, { ...(await freshEventEdition(prisma, { sport: Sport.BASKETBALL })), name: `Still In Scaling ${String(losers)}`, status: 'DRAFT' }, [{ slotKind: 'ROUND_OF_64', startsAt: new Date(Date.UTC(2099, 3, 20, 15)) }, { slotKind: 'ROUND_OF_32', startsAt: new Date(Date.UTC(2099, 3, 27, 15)) }]);
          const slots = await prisma.sportEventSlot.findMany({
            where: { sportEventId: event.id },
            select: { id: true, sportLeagueSeasonCompetitionSlotId: true, seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } },
          });
          const later = slots.find((slot) => slot.id === roundOf32SlotId);
          if (!later) throw new Error('The round of 32 slot was not made');
          templateIds.push((await prisma.contestConfigTemplate.create({
            data: {
              scoringConfigurationId: await newScoringConfigurationId(prisma),
              sportLeagueId: event.sportLeagueId, coverageMode: 'ONE_SLOT', name: 'Setup', description: 'Setup', sortOrder: 1, rulesConfigurationId: await newRulesConfigurationId(prisma, testRules('TIERED')),
              contestType: 'TIERED', active: true, templateKey: `still-in-scaling-${randomUUID()}`,
              slots: { create: slots.map((slot) => ({ sportLeagueCompetitionSlotId: slot.seasonSlot.sportLeagueCompetitionSlotId })) },
            },
            select: { id: true },
          })).id);
          const participantLeagueId = await participantLeagueIdForSport(prisma, Sport.BASKETBALL);
          const first = slots.find((slot) => slot.id === roundOf64SlotId);
          if (!first) throw new Error('The round of 64 slot was not made');
          const round = await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: event.id, roundNumber: 1 } } });
          const pairs: Array<[string, string]> = [];
          for (let game = 0; game < losers; game += 1) {
            pairs.push(await Promise.all([2 * game + 1, 2 * game + 2].map(async (ranking) => {
              const participant = await prisma.participant.create({ data: { sportLeagueId: participantLeagueId, participantType: 'TEAM', name: `Still In Scaling ${String(ranking)}` } });
              return (await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id, ranking } })).id;
            })) as [string, string]);
          }
          await releaseWithFirstSetMade(admin, event.id, first.sportLeagueSeasonCompetitionSlotId);
          for (const [game, [loser, winner]] of pairs.entries()) {
            await createMatchRow(prisma, {
              sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber: game + 1, teams: [loser, winner], isNeutralSite: true,
              result: { winnerSideNumber: 2, scores: [1, 3] },
            });
          }
          const slotRoute = (path: string) => `/api/v1/events/${event.id}/slots/${later.sportLeagueSeasonCompetitionSlotId}/${path}`;
          expect((await getApp().inject({ method: 'PUT', url: slotRoute('tiers'), headers: admin.headers, payload: { tiers: [{ tierKey: 'A', tierNumber: 1 }] } })).statusCode).toBe(200);
          return slotRoute('tiers/auto-assign');
        },
        call: (url) => getApp().inject({ method: 'POST', url, headers: admin.headers, payload: {} }),
        // Only the winners are tiered, so the write read every decided game.
        rowsShown: (response) => SportEventParticipantListResponseSchema.parse(response.json()).participants
          .filter((participant) => participant.valuation?.sportEventTierId != null).length,
      });
    } finally {
      await prisma.contestConfigTemplate.deleteMany({ where: { id: { in: templateIds } } });
    }
  });

  it('keeps a later listed slot editable on its slot route once the event is released, while the tier-set slot locks', async () => {
    const prisma = getPrisma();
    const admin = await createTestUser({ displayName: 'Released Slot Tier Admin', isRootAdmin: true });
    const { event, eventSlotIds: slotIds } = await createEventOnRoundSlots(prisma, { ...(await freshEventEdition(prisma)), name: 'Released Slot Tier Open', status: 'SCHEDULED' }, [{ slotKind: 'ROUND_OF_64', startsAt: new Date(Date.UTC(2099, 3, 20, 15)) }, { slotKind: 'ROUND_OF_32', startsAt: new Date(Date.UTC(2099, 3, 27, 15)) }]);
    const slots = await prisma.sportEventSlot.findMany({
      where: { id: { in: slotIds } },
      select: { id: true, sportLeagueSeasonCompetitionSlotId: true, seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } },
    });
    const [first, later] = slotIds.map((id) => {
      const slot = slots.find((row) => row.id === id);
      if (!slot) throw new Error(`Slot ${id} was not made`);
      return slot;
    });
    const created = await prisma.contestConfigTemplate.create({
      data: {
        scoringConfigurationId: await newScoringConfigurationId(prisma),
        sportLeagueId: event.sportLeagueId, coverageMode: 'ONE_SLOT', name: 'Setup', description: 'Setup', sortOrder: 1, rulesConfigurationId: await newRulesConfigurationId(prisma, testRules('TIERED')),
        contestType: 'TIERED', active: true, templateKey: `released-slot-tiers-${randomUUID()}`,
        slots: { create: [first, later].map((slot) => ({ sportLeagueCompetitionSlotId: slot.seasonSlot.sportLeagueCompetitionSlotId })) },
      },
      select: { id: true },
    });
    const payload = { tiers: [{ tierKey: 'A', tierNumber: 1 }] };
    const put = (seasonSlotId: string) => getApp().inject({ method: 'PUT', url: `/api/v1/events/${event.id}/slots/${seasonSlotId}/tiers`, headers: admin.headers, payload });

    try {
      const [lockedRes, laterRes] = [await put(first.sportLeagueSeasonCompetitionSlotId), await put(later.sportLeagueSeasonCompetitionSlotId)];
      expect([lockedRes.statusCode, laterRes.statusCode]).toEqual([409, 200]);
      expect(lockedRes.json()).toMatchObject({ error: { code: 'SPORT_EVENT_TIERS_LOCKED' } });
    } finally {
      await prisma.contestConfigTemplate.deleteMany({ where: { id: created.id } });
    }
  });
});
