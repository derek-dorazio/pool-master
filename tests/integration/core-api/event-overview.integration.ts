/**
 * The root admin's Event page overview (#1889) against real Postgres, over HTTP: one event's field
 * and scores syncs from its own runs, its health and issues, its release, the value its field is
 * ordered by, and each field row's feed id and when a sync last saw it, in a fixed number of
 * statements however large the field. No mocks.
 */
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import {
  FieldOrderBasis,
  ProviderSyncKind,
  ProviderSyncRunStatus,
  SportEventReleaseAtKind,
  SportEventReleaseMode,
  SportEventStatus,
  SportLeagueIssueType,
  SportLeagueSyncHealth, ProviderCode } from '@poolmaster/shared/domain';
import { SportEventOverviewResponseSchema } from '@poolmaster/shared/dto';
import { syncLeagueTo } from '../../support/league-sync';
import { mapEventToProvider, putEventInSlot, keyedSlotDefinitionId } from '../../support/event-edition';
import { linkTestSlot } from '../../support/test-slots';
import { cleanupTestData, createTestUser, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { DAY, get, okBody, seedEventWithField } from '../list-route-seeds';
import { expectConstantQueries, measureQueryScaling } from '../query-scaling';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/**
 * The overview's whole cost, the root admin's session check included: the event; then its league,
 * its latest run of each kind, its field and the event page offering its series; then those latest runs and the
 * field's provider mappings; and the league's sync provider, its events sync row (#3288) and that row's mapping one read each, its
 * provider league and that league's provider one read each (#1997, #3366); and the event's provider mappings and their providers, one
 * read each (#2004); and the league's tier profile and its sources, one read each (#2160); and the
 * event's slots' timing, which its planned release counts from (#2049); and the event's Season
 * seats, which give a seated field its seeds (10h.2c.5). The event's read joins its slots, its
 * league's syncs and its provider mappings (#3706), so a few of these share one statement. A
 * ceiling, not an exact count: what it guards is a read sent per field row (the scaling check below).
 */
const OVERVIEW_STATEMENTS_AT_MOST = 17;

/**
 * A draft golf event `golfers` strong in a synced tour of its own that releases a week out, each
 * golfer with odds and a provider mapping the feed last listed an hour ago, and one failed field
 * run on the event.
 */
async function seedSyncedEvent(golfers: number) {
  const prisma = getPrisma();
  const { event, field } = await seedEventWithField(golfers, { status: SportEventStatus.DRAFT, ownSportLeague: true, startsInDays: 30 });
  const { sportLeagueId } = event;
  await prisma.sportLeague.update({ where: { id: sportLeagueId }, data: { autoReleaseDaysBeforeStart: 7 } });
  await syncLeagueTo(prisma, sportLeagueId, 'pga');
  await mapEventToProvider(prisma, event.id, { providerCode: ProviderCode.BALLDONTLIE, externalId: `overview-${event.id}` });
  // On a slot the sync keeps, starting with it: its planned release counts from its next slot (#2049).
  await linkTestSlot(prisma, event, false);
  const seenAt = new Date(Date.now() - 60 * 60 * 1000);
  for (const [index, row] of field.entries()) {
    await prisma.sportEventParticipant.update({ where: { id: row.id }, data: { oddsToWin: 10 + index } });
    await prisma.sportLeagueParticipantProviderMapping.create({
      data: { participantId: row.participantId, sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL', externalId: `bdl-${randomUUID().slice(0, 8)}`, lastSeenAt: seenAt },
    });
  }
  const failedRun = await prisma.providerSyncRun.create({
    data: { kind: 'FIELD', trigger: 'SCHEDULE', providerId: BALLDONTLIE_TEST_PROVIDER_ID, sportLeagueId, sportEventId: event.id, status: 'FAILED' },
  });
  return { event, field, seenAt, failedRun, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

describe('GET /api/v1/events/{eventId}/overview', () => {
  it('reports the event\'s failed field run as ERROR with a SYNC issue, its planned automatic release, its odds order and each row\'s last time in the feed', async () => {
    const { event, field, seenAt, failedRun, rootAdmin } = await seedSyncedEvent(2);

    const response = await get(`/api/v1/events/${event.id}/overview`, rootAdmin);

    expect(response.statusCode).toBe(200);
    const { overview } = SportEventOverviewResponseSchema.parse(response.json());
    expect(overview.syncHealth).toBe(SportLeagueSyncHealth.ERROR);
    expect(overview.syncs.map((sync) => [sync.kind, sync.health, sync.lastRun?.id ?? null])).toEqual([
      [ProviderSyncKind.FIELD, SportLeagueSyncHealth.ERROR, failedRun.id],
      [ProviderSyncKind.SCORES, SportLeagueSyncHealth.NOT_RUN_YET, null],
    ]);
    expect(overview.syncs[0]?.lastRun?.status).toBe(ProviderSyncRunStatus.FAILED);
    expect(overview.issues.map((issue) => [issue.type, issue.count])).toEqual([[SportLeagueIssueType.SYNC, 1]]);
    expect(overview).toMatchObject({
      releaseMode: SportEventReleaseMode.AUTO,
      releaseAt: new Date(event.startDate.getTime() - 7 * DAY).toISOString(),
      releaseAtKind: SportEventReleaseAtKind.PLANNED,
      tierOrderBasis: FieldOrderBasis.ODDS,
      tierOrderCoversField: true,
    });
    expect(new Set(overview.fieldFeed.map((row) => row.sportEventParticipantId))).toEqual(new Set(field.map((row) => row.id)));
    expect(overview.fieldFeed.every((row) => row.feedId !== null && row.lastInFeedAt === seenAt.toISOString())).toBe(true);
  });

  it('reads a test event, which no provider syncs, as OFF with a manual release, its field in name order and no feed ids', async () => {
    const { event } = await seedEventWithField(2, { status: SportEventStatus.DRAFT });
    // A test event is one on a test slot (#2004): the sync never reads it, so it is never released on its own.
    await linkTestSlot(getPrisma(), event);
    const rootAdmin = await createTestUser({ isRootAdmin: true });

    const { overview } = okBody(await get(`/api/v1/events/${event.id}/overview`, rootAdmin), SportEventOverviewResponseSchema);

    expect(overview).toMatchObject({ syncHealth: SportLeagueSyncHealth.OFF, issues: [], releaseMode: SportEventReleaseMode.MANUAL, tierOrderBasis: null });
    expect(overview.fieldFeed.map((row) => [row.feedId, row.lastInFeedAt])).toEqual([[null, null], [null, null]]);
  });

  it('names the active event page showing the event\'s slot definition, and none once that page is retired', async () => {
    const prisma = getPrisma();
    const { event } = await seedEventWithField(1, { status: SportEventStatus.DRAFT });
    const urlSegment = `event-overview-${randomUUID().slice(0, 8)}`;
    // The page offers the definition the event's Season slot plays (#2010).
    const definitionId = await keyedSlotDefinitionId(prisma, event.sportLeagueId, urlSegment.toUpperCase().replace(/-/g, '_'));
    await putEventInSlot(prisma, event.id, definitionId);
    const template = await prisma.contestConfigTemplate.findFirstOrThrow({ select: { id: true } });
    const page = await prisma.eventPage.create({ data: { urlSegment, displayOrder: 9000, sportLeagueId: event.sportLeagueId, sportLeagueCompetitionSlotId: definitionId } });
    await prisma.eventPageOffer.create({ data: { eventPageId: page.id, templateId: template.id, sortOrder: 1, isPrimary: true } });
    const rootAdmin = await createTestUser({ isRootAdmin: true });

    try {
      const offered = okBody(await get(`/api/v1/events/${event.id}/overview`, rootAdmin), SportEventOverviewResponseSchema);
      await prisma.eventPage.update({ where: { id: page.id }, data: { isActive: false } });
      const retired = okBody(await get(`/api/v1/events/${event.id}/overview`, rootAdmin), SportEventOverviewResponseSchema);

      const league = await prisma.sportLeague.findUniqueOrThrow({ where: { id: event.sportLeagueId }, select: { urlSegment: true } });
      expect([offered.overview.eventPagePath, retired.overview.eventPagePath]).toEqual([`/play/golf/${league.urlSegment}/${urlSegment}`, null]);
    } finally {
      await prisma.eventPage.delete({ where: { id: page.id } });
    }
  });

  it('refuses anyone but a root admin with 403, and an unknown event with 404', async () => {
    const { event } = await seedEventWithField(0);
    const member = await createTestUser();
    const rootAdmin = await createTestUser({ isRootAdmin: true });

    expect((await get(`/api/v1/events/${event.id}/overview`, member)).statusCode).toBe(403);
    expect((await get(`/api/v1/events/${randomUUID()}/overview`, rootAdmin)).statusCode).toBe(404);
  });

  it('costs the same statements for a field of 2 as for a field of 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/events/{eventId}/overview',
      seed: seedSyncedEvent,
      call: ({ event, rootAdmin }) => get(`/api/v1/events/${event.id}/overview`, rootAdmin),
      rowsShown: (response) => okBody(response, SportEventOverviewResponseSchema).overview.fieldFeed.length,
    });
  });

  it('sends at most 17 statements, the session check included, the same for a field of 2 and of 20: the event\'s Season seats, the league\'s events sync row (#3288), its mapping, its provider league, the provider, the gaps expected between loads (#3282), its tier profile and that profile\'s sources (#2160), and the event\'s provider mappings and their providers never read once per field row', async () => {
    const { small, large } = await measureQueryScaling({
      seed: seedSyncedEvent,
      call: ({ event, rootAdmin }) => get(`/api/v1/events/${event.id}/overview`, rootAdmin),
      rowsShown: (response) => okBody(response, SportEventOverviewResponseSchema).overview.fieldFeed.length,
    });

    expect(large.length).toBe(small.length);
    expect(small.length).toBeLessThanOrEqual(OVERVIEW_STATEMENTS_AT_MOST);
  });
});
