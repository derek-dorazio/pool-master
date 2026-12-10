import { randomUUID } from 'node:crypto';
import { getEvent, listEvents } from '@poolmaster/shared/generated/hey-api';
import { SportEventListResponseSchema, SportEventResponseSchema } from '@poolmaster/shared/dto';
import { dateSyncedSlot, deleteTestSportLeagues } from '../support/test-slots';
import { sportLeagueRowDefaults } from '../support/league-profiles';
import { syncLeagueTo, syncSeasonsTo } from '../support/league-sync';
import { syncSlotsFor } from '../support/sync-slots';
import { reg } from '../support/provider-places';
import { sportRowKeys } from '../support/sport-rows';
import { sportPlay } from '../support/sport-play';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { buildRegisteredUser, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma } from './setup';
import { createEventOnSlots } from '../support/slotted-events';
import { setProviderCatalogFromRows } from '../support/provider-catalog';

// A week event stores no name (#2314): the API sends its league's name and its slot's week number
// as `weekName`, and a screen words them ("NFL Week 5"). A named event sends its name and a null
// `weekName`. Through the SDK, read one by one and in a list.

const createdSportLeagueIds: string[] = [];

afterEach(async () => {
  // Its events first: an event's slot holds on to the Season slot the league's cleanup deletes.
  await getFunctionalPrisma().sportEvent.deleteMany({ where: { sportLeagueId: { in: createdSportLeagueIds } } });
  await deleteTestSportLeagues(getFunctionalPrisma(), createdSportLeagueIds.splice(0));
  await cleanupFunctionalData();
});

afterAll(async () => {
  await disconnectFunctionalPrisma();
});

/** A football league synced from BALLDONTLIE whose 2027 regular season makes an event per week, with a nameless event on its week 5 and a named one on its week 6. */
async function weekEvents() {
  const database = getFunctionalPrisma();
  // The events are written through the app's repository, which names their sync provider from the provider rows.
  await setProviderCatalogFromRows(database);
  const sport = await database.sport.upsert({ where: { sport: 'FOOTBALL' }, create: { sport: 'FOOTBALL', ...sportRowKeys('FOOTBALL') }, update: {} });
  const league = await database.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(database)), ...sportPlay(sport.sport), sportId: sport.id, name: `FAPI Week League ${randomUUID().slice(0, 8)}` },
  });
  createdSportLeagueIds.push(league.id);
  const sportLeagueProviderMappingId = await syncLeagueTo(database, league.id, 'nfl');
  const [seasonId] = await syncSeasonsTo(database, league.id, sportLeagueProviderMappingId, [2027]);
  const slotOf = async (week: number) => (await syncSlotsFor(database, { sportLeagueId: league.id, sportLeagueProviderMappingId, place: reg(week), seasonIds: [seasonId], weekNumber: week }))[0];
  await database.sportLeagueCompetition.updateMany({ where: { sportLeagueId: league.id }, data: { eventGrouping: 'EVENT_PER_SLOT' } });
  const eventOn = async (name: string | null, seasonSlotId: string, startDate: string) => {
    // The sync dates the week's slot from its games, and the event takes its dates from the slot.
    await dateSyncedSlot(database, seasonSlotId, { startsAt: new Date(startDate), endsAt: null });
    return (await createEventOnSlots(database, { name, sportLeagueId: league.id, sportLeagueSeasonId: seasonId, seasonSlotIds: [seasonSlotId] })).id;
  };
  const week5 = await eventOn(null, await slotOf(5), '2027-10-07T00:15:00.000Z');
  const kickoff = await eventOn('Thanksgiving Showcase', await slotOf(6), '2027-10-14T00:15:00.000Z');
  return { league, week5, kickoff };
}

describe('SDK Functional: a week event\'s name', () => {
  it('sends a week event\'s league and week number as weekName with a null name, and a named event\'s name with a null weekName, read alone and in a list', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Week Name Root Admin' });
    await promoteToRootAdmin(admin);
    const { league, week5, kickoff } = await weekEvents();

    const read = expectMatchesSchema(SportEventResponseSchema, (await getEvent({ client: admin.client, path: { eventId: week5 } })).data);
    const listed = expectMatchesSchema(SportEventListResponseSchema, (await listEvents({ client: admin.client, query: { sportLeagueId: league.id } })).data);

    expect(read.event).toMatchObject({ id: week5, name: null, weekName: { league: league.name, weekNumber: 5 } });
    expect(listed.events.map(({ id, name, weekName }) => ({ id, name, weekName }))).toEqual([
      { id: week5, name: null, weekName: { league: league.name, weekNumber: 5 } },
      { id: kickoff, name: 'Thanksgiving Showcase', weekName: null },
    ]);
  });
});
