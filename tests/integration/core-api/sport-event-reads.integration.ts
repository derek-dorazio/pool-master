/**
 * The event reads by question (#3981) against real Postgres: how each says an event is fed, how many
 * statements each read takes, and that a read of several events takes the same for 2 as for 20. No
 * mocks. What each read answers of an event, and whom it leaves out, is the contract suite's
 * (`contracts/sport-events.contract.integration.ts`).
 */
import { randomUUID } from 'node:crypto';
import { ProviderCode, ProviderSyncKind, SportEventStatus } from '@poolmaster/shared/domain';
import type { SportEventRepository } from '@poolmaster/shared/db';
import { expectDefined } from '../../support/expect-defined';
import { draftGolfEvent } from '../draft-golf-event';
import { cleanupTestData, createTestUser, getPrisma, integrationAdapters, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { seedEventWithField } from '../list-route-seeds';
import { expectSameStatementCount } from '../query-scaling';
import { recordStatements } from '../statement-log';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

describe('SportEventRepository — how an event is fed', () => {
  it('answers a synced event\'s provider for each sync kind and its ids there, and a test event made by hand with none, though its league is synced', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const synced = (await draftGolfEvent(admin, { synced: true })).event.id;
    const byHand = (await draftGolfEvent(admin)).event.id;
    const { sportEvents } = integrationAdapters();
    const mappings = await getPrisma().sportEventProviderMapping.findMany({ where: { sportEventId: synced }, select: { externalId: true, provider: { select: { code: true, name: true } } } });

    const detail = expectDefined(await sportEvents.findSyncDetail(synced));

    expect(mappings).not.toEqual([]);
    expect(detail.providerMappings).toEqual(mappings.map(({ externalId, provider }) => ({ providerCode: provider.code, providerName: provider.name, externalId })));
    expect(detail).toMatchObject({ id: synced, status: SportEventStatus.DRAFT, syncProviderCode: ProviderCode.BALLDONTLIE, holdsUndecidedGame: false });
    expect(detail.kindSyncProviders).toContainEqual(expect.objectContaining({ syncKind: ProviderSyncKind.EVENTS, providerCode: ProviderCode.BALLDONTLIE }));
    await expect(sportEvents.findBracketSyncTarget(synced)).resolves.toMatchObject(detail);

    const unfed = expectDefined(await sportEvents.findSyncDetail(byHand));
    expect({ mappings: unfed.providerMappings, kinds: unfed.kindSyncProviders, code: unfed.syncProviderCode }).toEqual({ mappings: [], kinds: [], code: undefined });
  });
});

describe('SportEventRepository — statements per read', () => {
  const POINT_READS: Record<string, (events: SportEventRepository, id: string) => Promise<unknown>> = {
    existsById: (events, id) => events.existsById(id),
    findRowById: (events, id) => events.findRowById(id),
    findScoringFamily: (events, id) => events.findScoringFamily(id),
    findWithMatchFormats: (events, id) => events.findWithMatchFormats(id),
    findPlay: (events, id) => events.findPlay(id),
    findContestEvent: (events, id) => events.findContestEvent(id),
    findSyncDetail: (events, id) => events.findSyncDetail(id),
    findBracketSyncTarget: (events, id) => events.findBracketSyncTarget(id),
    findDraftToWarn: (events, id) => events.findDraftToWarn(id),
  };

  it.each(Object.entries(POINT_READS))('SportEventRepository.%s reads one event in one statement', async (_name, read) => {
    const { event } = await seedEventWithField(0, { status: SportEventStatus.DRAFT });

    const { result, statements } = await recordStatements(() => read(integrationAdapters().sportEvents, event.id));

    expect(result).toBeTruthy();
    expect(statements).toHaveLength(1);
  });

  const LIST_READS: Record<string, (events: SportEventRepository, ids: string[]) => Promise<ReadonlyArray<{ id: string }>>> = {
    findRowsByIds: (events, ids) => events.findRowsByIds(ids),
    findAllWithMatchFormats: (events, ids) => events.findAllWithMatchFormats(ids),
    findPlays: (events, ids) => events.findPlays(ids),
    findNoticeEvents: (events, ids) => events.findNoticeEvents(ids),
    findContestEvents: (events, ids) => events.findContestEvents(ids),
    findWithRoundCounts: (events, ids) => events.findWithRoundCounts(ids),
    findSyncDetails: (events, ids) => events.findSyncDetails(ids),
    findSyncedByIds: (events, ids) => events.findSyncedByIds(ids),
  };

  it.each(Object.entries(LIST_READS))('SportEventRepository.%s reads 20 events in the statements it reads 2 in, each in a sport league of its own', async (_name, read) => {
    await expectSameStatementCount({
      seed: async (rows) => {
        const ids = [];
        for (let index = 0; index < rows; index += 1) ids.push((await seedEventWithField(0, { ownSportLeague: true })).event.id);
        return ids;
      },
      call: (ids) => read(integrationAdapters().sportEvents, [...ids, randomUUID()]),
      rowsShown: (events) => events.length,
    });
  });
});
