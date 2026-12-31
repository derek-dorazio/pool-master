/**
 * #2042 — a sport event and a sync run keep no copy of their sport: each belongs to a sport
 * league, and the league's sport is the row's sport. Their DTOs still carry `sport` (and an event
 * its sport's URL segment), read through the league on every answer. A contest template carries
 * no sport at all (#2010): a screen reads it from the template's sport league.
 *
 * Each case puts the row on a league of a sport other than golf, the fixtures' default, so an
 * answer that read the sport from anywhere but the league would show it.
 */
import { expect } from '@jest/globals';
import { Sport } from '@poolmaster/shared/domain';
import {
  ProviderSyncRunDetailDtoSchema,
  SportEventResponseSchema,
} from '@poolmaster/shared/dto';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { fixtureTourId, freshEventEdition } from '../../support/event-edition';
import { cleanupTestData, createTestUser, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { get, okBody } from '../list-route-seeds';
import { createSlottedEvent } from '../../support/slotted-events';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

describe('a row\'s sport is its sport league\'s (#2042)', () => {
  it('answers a sport event with its Season\'s league\'s sport and that sport\'s URL segment', async () => {
    const prisma = getPrisma();
    const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma, { sport: Sport.BASKETBALL })), name: 'Read Through Classic', status: 'SCHEDULED', slots: [{ startsAt: new Date('2099-03-19T16:00:00.000Z') }] });

    const answered = okBody(await get(`/api/v1/events/${event.id}`, await createTestUser({ isRootAdmin: true })), SportEventResponseSchema);

    expect([answered.event.sport, answered.event.sportUrlSegment]).toEqual([Sport.BASKETBALL, 'basketball']);
  });

  it('answers a sport event with the name of its Season\'s league, so a page can name the league the event is played in', async () => {
    const prisma = getPrisma();
    const edition = await freshEventEdition(prisma, { sport: Sport.BASKETBALL });
    const event = await createSlottedEvent(prisma, { ...edition, name: 'Named League Classic', status: 'SCHEDULED', slots: [{ startsAt: new Date('2099-03-19T16:00:00.000Z') }] });
    const league = await prisma.sportLeague.findUniqueOrThrow({ where: { id: edition.sportLeagueId }, select: { name: true } });

    const answered = okBody(await get(`/api/v1/events/${event.id}`, await createTestUser({ isRootAdmin: true })), SportEventResponseSchema);

    expect(league.name).not.toBe('');
    expect(answered.event.sportLeagueName).toBe(league.name);
  });

  it('answers a sync run with its sport league\'s sport', async () => {
    const prisma = getPrisma();
    const hockey = await fixtureTourId(prisma, Sport.HOCKEY);
    const run = await prisma.providerSyncRun.create({
      data: { kind: 'EVENTS', trigger: 'SCHEDULE', providerId: BALLDONTLIE_TEST_PROVIDER_ID, sportLeagueId: hockey, status: 'COMPLETED' },
      select: { id: true },
    });

    const answered = okBody(await get(`/api/v1/ingestion/sync-runs/${run.id}`, await createTestUser({ isRootAdmin: true })), ProviderSyncRunDetailDtoSchema);

    expect([answered.sport, answered.sportLeagueId]).toEqual([Sport.HOCKEY, hockey]);
  });
});
