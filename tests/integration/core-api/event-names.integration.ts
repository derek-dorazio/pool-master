/**
 * The shown names of the events a read selects by their own rows (#2314), in real Postgres: a
 * named event is answered from its row with no statement, and a week event, which stores no name,
 * by its league's name and its WEEK slot's number, read in one fixed batch. No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { EventGrouping, Sport } from '@poolmaster/shared/domain';
import { eventNameIn, eventNamesOf } from '../../../packages/core-api/src/adapters/event-names';
import { cleanupTestData, getAppPrisma, getPrisma, integrationOwners, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { expectAtMostStatements, recordStatements } from '../statement-log';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { syncLeagueTo, syncSeasonsTo } from '../../support/league-sync';
import { reg } from '../../support/provider-places';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { syncSlotsFor } from '../../support/sync-slots';
import { createEventOnSlots } from '../../support/slotted-events';
import { dateSyncedSlot } from '../../support/test-slots';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** A league whose regular season makes an event per week, with a nameless event on its week 3 and a named one on its week 4. */
async function weekEvents() {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.FOOTBALL }, create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) }, update: {} });
  const league = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Event Names ${randomUUID().slice(0, 8)}` } });
  const mappingId = await syncLeagueTo(prisma, league.id, 'nfl');
  const [seasonId] = await syncSeasonsTo(prisma, league.id, mappingId, [2027]);
  await prisma.sportLeagueCompetition.updateMany({ where: { sportLeagueId: league.id }, data: { eventGrouping: EventGrouping.EVENT_PER_SLOT } });
  const eventOn = async (name: string | null, week: number) => {
    const [seasonSlotId] = await syncSlotsFor(prisma, { sportLeagueId: league.id, sportLeagueProviderMappingId: mappingId, place: reg(week), seasonIds: [seasonId], weekNumber: week });
    await dateSyncedSlot(prisma, seasonSlotId, { startsAt: new Date('2027-09-10T00:20:00Z'), endsAt: new Date('2027-09-10T04:00:00Z') });
    const event = await createEventOnSlots(prisma, { name, sportLeagueId: league.id, sportLeagueSeasonId: seasonId, seasonSlotIds: [seasonSlotId] });
    return { id: event.id, name };
  };
  return { league, week3: await eventOn(null, 3), showcase: await eventOn('Thanksgiving Showcase', 4) };
}

describe('eventNamesOf', () => {
  it('answers a named event from its row with no statement, and week events by their league and week number in one fixed batch of reads (their slots, Season slots, definitions and leagues)', async () => {
    const { league, week3, showcase } = await weekEvents();

    const named = await recordStatements(() => eventNamesOf(getAppPrisma(), [showcase]));
    const both = await recordStatements(() => eventNamesOf(getAppPrisma(), [week3, showcase, week3]));

    expect(named.statements).toHaveLength(0);
    expect(eventNameIn(named.result, showcase.id)).toEqual({ name: 'Thanksgiving Showcase', weekName: null });
    expectAtMostStatements(both.statements, 4);
    expect(eventNameIn(both.result, week3.id)).toEqual({ name: null, weekName: { league: league.name, weekNumber: 3 } });
  });

  it('refuses to name an event that was not among those read', async () => {
    const { showcase } = await weekEvents();
    const names = await eventNamesOf(getAppPrisma(), [showcase]);

    expect(() => eventNameIn(names, 'not-read')).toThrow('Sport event not-read was not among the events whose names were read.');
  });
});

describe('EventNameReader.findNamed (#3975)', () => {
  it('names each event asked with its sport league, a week event by its league and week number, in one read of the events and the fixed batch for the week events, leaving out an id with no event', async () => {
    const { league, week3, showcase } = await weekEvents();
    const { eventNames } = integrationOwners().events;

    const { result, statements } = await recordStatements(() => eventNames.findNamed([week3.id, showcase.id, week3.id, randomUUID()]));
    const named = await recordStatements(() => eventNames.findNamed([showcase.id]));

    expect(new Map(result)).toEqual(new Map([
      [week3.id, { name: { name: null, weekName: { league: league.name, weekNumber: 3 } }, sportLeagueId: league.id }],
      [showcase.id, { name: { name: 'Thanksgiving Showcase', weekName: null }, sportLeagueId: league.id }],
    ]));
    expectAtMostStatements(statements, 5);
    expect(named.statements).toHaveLength(1);
  });

  it('reads nothing for no events', async () => {
    const { result, statements } = await recordStatements(() => integrationOwners().events.eventNames.findNamed([]));

    expect(result.size).toBe(0);
    expect(statements).toHaveLength(0);
  });
});
