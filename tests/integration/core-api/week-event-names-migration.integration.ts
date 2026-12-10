/**
 * The week event names migration (#2314), in real Postgres: it nulls the stored name of each event
 * on a real WEEK slot of an EVENT_PER_SLOT competition, found by its slot link and never by its
 * name, and leaves every other event's name. The migration has already run on this database, so
 * the test seeds the rows it reads and runs its UPDATE statement again. No mocks.
 */
import { expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { EventGrouping, Sport, type ProviderPlace } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { syncLeagueTo, syncSeasonsTo } from '../../support/league-sync';
import { post, reg } from '../../support/provider-places';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { syncSlotsFor } from '../../support/sync-slots';
import { createSlottedEvent } from '../../support/slotted-events';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const MIGRATION = join(__dirname, '../../../packages/core-api/prisma/migrations/20271219000800_week_event_names_from_slot/migration.sql');

/** The migration's data step: its UPDATE, run again over the rows a test seeds. */
async function runNameUpdate(): Promise<void> {
  const sql = readFileSync(MIGRATION, 'utf8');
  const update = sql.slice(sql.indexOf('UPDATE'));
  await getPrisma().$executeRawUnsafe(update.slice(0, update.indexOf(';')));
}

describe('the week event names migration', () => {
  it('nulls the name of an event on a real week slot of an event-per-slot competition, and keeps a named week\'s, a test week\'s, a one-event week competition\'s and a playoff\'s', async () => {
    const prisma = getPrisma();
    const sport = await prisma.sport.upsert({ where: { sport: Sport.FOOTBALL }, create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) }, update: {} });
    const league = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Week Names ${randomUUID().slice(0, 8)}` } });
    const mappingId = await syncLeagueTo(prisma, league.id, 'nfl');
    const [seasonId] = await syncSeasonsTo(prisma, league.id, mappingId, [2027]);
    const slotOf = async (place: ProviderPlace, options: { weekNumber?: number; competitionCode?: string }) =>
      (await syncSlotsFor(prisma, { sportLeagueId: league.id, sportLeagueProviderMappingId: mappingId, place, seasonIds: [seasonId], ...options }))[0];
    const realWeek = await slotOf(reg(1), { weekNumber: 1 });
    const testWeek = await slotOf(reg(2), { weekNumber: 2 });
    const oneEventWeek = await slotOf(reg(3), { weekNumber: 3, competitionCode: 'ONE_EVENT_WEEKS' });
    const namedWeek = await slotOf(reg(4), { weekNumber: 4 });
    const playoff = await slotOf(post(1), { competitionCode: 'PLAYOFFS' });
    await prisma.sportLeagueCompetition.updateMany({ where: { sportLeagueId: league.id, code: { notIn: ['ONE_EVENT_WEEKS', 'PLAYOFFS'] } }, data: { eventGrouping: EventGrouping.EVENT_PER_SLOT } });
    await prisma.sportLeagueCompetition.updateMany({ where: { sportLeagueId: league.id, code: { in: ['ONE_EVENT_WEEKS', 'PLAYOFFS'] } }, data: { eventGrouping: EventGrouping.ONE_EVENT } });
    await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: testWeek }, data: { isTestData: true, label: 'QA week' } });
    const { sportLeagueCompetitionSlotId } = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: namedWeek }, select: { sportLeagueCompetitionSlotId: true } });
    await prisma.sportLeagueCompetitionSlot.update({ where: { id: sportLeagueCompetitionSlotId }, data: { name: 'Kickoff Week' } });
    const eventOn = async (name: string, seasonSlotId: string) => {
      const event = await createSlottedEvent(prisma, { name, sportLeagueId: league.id, sportLeagueSeasonId: seasonId, slots: [{ startsAt: new Date('2027-09-10T00:20:00Z') }] });
      await prisma.sportEventSlot.create({ data: { sportEventId: event.id, sportLeagueSeasonId: seasonId, sportLeagueSeasonCompetitionSlotId: seasonSlotId } });
      return event.id;
    };
    const ids = [
      await eventOn('NFL Week 1', realWeek),
      await eventOn('Test- NFL Week 2', testWeek),
      await eventOn('NFL Week 3', oneEventWeek),
      await eventOn('NFL Playoffs', playoff),
      await eventOn('Kickoff Week', namedWeek),
    ];

    await runNameUpdate();

    const names = await prisma.sportEvent.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
    expect(ids.map((id) => names.find((event) => event.id === id)?.name)).toEqual([null, 'Test- NFL Week 2', 'NFL Week 3', 'NFL Playoffs', 'Kickoff Week']);
  });
});
