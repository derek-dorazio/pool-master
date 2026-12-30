/**
 * The test-event guard's one read (#2074, #2253): the admin result routes write only on an event
 * that covers a test slot and that no provider feeds, and `findHandEntryState` answers that in one
 * statement by the event's id, its slots joined, not counted with a relation `_count`, which groups
 * the whole slot table and joins the groups back.
 */
import { randomUUID } from 'node:crypto';
import { asWriteRoute, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationOwners } from '../helpers';
import { recordStatements, statementCounts, statementParams, statementsOn, StatementVerb } from '../statement-log';
import { fixtureSeasonId, fixtureTourId } from '../../support/event-edition';
import { createSportEventRow } from '../../support/sport-event-rows';
import { linkTestSlot } from '../../support/test-slots';

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());

/** The guard's one statement: the event joined to its slots and its league's sync rows (#3290). */
const PINNED_COUNTS: Array<[string, number]> = [
  ['SELECT sport_events', 1],
  // Which kinds the league's feeds sync, asked of its sport league's owner.
  ['SELECT sport_league_sync_providers', 1],
];

async function eventOnSlot(isTestData: boolean) {
  const prisma = getPrisma();
  const sportLeagueId = await fixtureTourId(prisma);
  const event = await asWriteRoute(async () => createSportEventRow(integrationOwners().events.sportEvents, {
    sportLeagueId,
    sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeagueId, 2026),
    name: `Guard ${randomUUID().slice(0, 8)}`,
    startDate: new Date('2026-06-01T12:00:00.000Z'),
    status: 'SCHEDULED',
    autoLifecycleEnabled: true,
  }));
  await linkTestSlot(prisma, event, isTestData);
  return event;
}

describe('findHandEntryState', () => {
  it('says an event on a test slot is a test event fed by no provider, in one statement by the event id that joins its slots with no grouped count, and one of its league\'s sync rows', async () => {
    const event = await eventOnSlot(true);

    const { result, statements } = await recordStatements(() => integrationOwners().events.sportEvents.findHandEntryState(event.id));

    expect(result).toEqual({ testEvent: true, fedKinds: [] });
    const eventReads = statementsOn(statements, StatementVerb.SELECT, 'sport_events');
    expect(eventReads.map((statement) => statementParams(statement))).toEqual([expect.arrayContaining([event.id])]);
    expect(statements.filter((statement) => /GROUP BY/i.test(statement.sql))).toEqual([]);
    expect(statementCounts(statements)).toEqual(PINNED_COUNTS);
  });

  it('says an event on a slot the sync keeps is no test event, and an unknown event is not found', async () => {
    const event = await eventOnSlot(false);
    const events = integrationOwners().events.sportEvents;

    await expect(events.findHandEntryState(event.id)).resolves.toEqual({ testEvent: false, fedKinds: [] });
    await expect(events.findHandEntryState(randomUUID())).resolves.toBeNull();
  });
});
