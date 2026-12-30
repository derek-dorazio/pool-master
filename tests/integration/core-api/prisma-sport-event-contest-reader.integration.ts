/**
 * The contests on one sport event (#1889) against Postgres: the contests covering its slots, newest
 * first, each with its league's id and its entries counted, and never a contest on another event.
 */
import { randomUUID } from 'node:crypto';
import { eventDatesFromSlots } from '@poolmaster/shared/domain';
import { expectDefined } from '../../support/expect-defined';
import { contestOnEvents } from '../../support/contest-rows';
import { freshEventEdition } from '../../support/event-edition';
import { createSlottedEvent } from '../../support/slotted-events';
import { recordStatements } from '../statement-log';
import { cleanupTestData, createTestUser, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationOwners } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

async function event(name: string, startDate: Date) {
  return getPrisma().sportEvent.create({ data: { ...(await freshEventEdition(getPrisma())), name: `${name} ${randomUUID().slice(0, 6)}`, startDate: expectDefined(eventDatesFromSlots([{ startsAt: startDate, endsAt: null, endsAtPrecision: null }])).startDate }, select: { id: true } });
}

describe('PrismaSportEventContestReader.findContests', () => {
  it('reads the contests covering the event newest first, each with its league and entry count, and leaves out a contest on another event', async () => {
    const prisma = getPrisma();
    const suffix = randomUUID().slice(0, 8);
    const owner = await createTestUser({ firstName: 'Reader', lastName: `Owner${suffix}` });
    const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `RDR${suffix.toUpperCase()}`, name: `Reader League ${suffix}`, iconKey: 'TROPHY' } });
    const squads = await Promise.all([1, 2].map((number) => prisma.squad.create({ data: { leagueId: league.id, name: `Reader Team ${String(number)} ${suffix}`, createdBy: owner.user.id } })));
    const here = await event('Here', new Date('2026-05-07T12:00:00.000Z'));
    const elsewhere = await event('Elsewhere', new Date('2026-06-07T12:00:00.000Z'));
    const contest = async (name: string, sportEventId: string, createdAt: Date) => prisma.contest.create({
      data: { leagueId: league.id, name, status: 'OPEN', contestType: 'RANDOM_DRAW', createdAt, ...(await contestOnEvents(prisma, [sportEventId])) },
      select: { id: true },
    });
    const older = await contest('Older', here.id, new Date('2026-04-01T00:00:00.000Z'));
    const newer = await contest('Newer', here.id, new Date('2026-04-02T00:00:00.000Z'));
    await contest('Elsewhere', elsewhere.id, new Date('2026-04-03T00:00:00.000Z'));
    await prisma.contestEntry.createMany({ data: squads.map((squad, index) => ({ contestId: older.id, squadId: squad.id, entryNumber: index + 1, name: `Entry ${String(index + 1)}` })) });

    const contests = await integrationOwners().contests.sportEventContests.findContests(here.id);

    expect(contests.map(({ id, name, entryCount, leagueId }) => ({ id, name, entryCount, leagueId }))).toEqual([
      { id: newer.id, name: 'Newer', entryCount: 0, leagueId: league.id },
      { id: older.id, name: 'Older', entryCount: 2, leagueId: league.id },
    ]);
  });

  it('PrismaSportEventContestReader.findContestIdsOnSlots answers the contests covering each slot asked, leaving out a slot no contest covers and one not asked, in one statement, and none for no slots', async () => {
    const prisma = getPrisma();
    const suffix = randomUUID().slice(0, 8);
    const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `SLT${suffix.toUpperCase()}`, name: `Slot League ${suffix}` } });
    const slotted = async (name: string) => createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: `${name} ${randomUUID().slice(0, 6)}`, status: 'SCHEDULED', slots: [{ startsAt: new Date('2026-05-07T12:00:00.000Z') }] });
    const [covered, other, uncovered] = [await slotted('Covered'), await slotted('Other'), await slotted('Uncovered')];
    const slotOf = async (sportEventId: string) => (await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId }, select: { sportLeagueSeasonCompetitionSlotId: true } })).sportLeagueSeasonCompetitionSlotId;
    const contest = async (sportEventId: string) => (await prisma.contest.create({ data: { leagueId: league.id, name: `On ${randomUUID()}`, status: 'OPEN', contestType: 'RANDOM_DRAW', ...(await contestOnEvents(prisma, [sportEventId])) }, select: { id: true } })).id;
    const here = [await contest(covered.id), await contest(covered.id)];
    await contest(other.id);
    const [coveredSlot, uncoveredSlot] = [await slotOf(covered.id), await slotOf(uncovered.id)];
    const { sportEventContests } = integrationOwners().contests;

    const found = await recordStatements(() => sportEventContests.findContestIdsOnSlots([coveredSlot, uncoveredSlot]));
    const none = await recordStatements(() => sportEventContests.findContestIdsOnSlots([]));

    expect([...found.result].map(([slotId, ids]) => [slotId, [...ids].sort()])).toEqual([[coveredSlot, here.sort()]]);
    expect(found.statements).toHaveLength(1);
    expect(none).toMatchObject({ result: new Map(), statements: [] });
  });
});
