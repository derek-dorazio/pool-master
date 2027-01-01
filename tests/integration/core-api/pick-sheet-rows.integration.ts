/**
 * The pick sheet's row read (#3973) against real Postgres: `findPickSheetRows` answers each row of
 * one set kind of an event with its valuation in one slot's set, and nothing a screen shows. No
 * mocks of the database.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ParticipantType, Sport, SportEventParticipantStatus, SportEventStatus, TierSetKind } from '@poolmaster/shared/domain';
import { freshEventEdition, createEventOnRoundSlots } from '../../support/event-edition';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { expectDefined } from '../../support/expect-defined';
import { expectSameStatementCount } from '../query-scaling';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationOwners } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const KICKOFF = new Date(Math.floor((Date.now() + 30 * 24 * 60 * 60 * 1000) / 3_600_000) * 3_600_000);
const YEAR = new Date().getUTCFullYear();

/**
 * An event on two slots with `teams` team rows (the first withdrawn), each with one player row.
 * The first slot's team set prices and tiers every team row but the last, dearer down the field for
 * 3 picks and cheaper for 4; the second slot's team set prices them all at another price; the first slot's player set values every player row.
 */
async function eventWithSets(teams: number) {
  const prisma = getPrisma();
  const league = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Sheet ${randomUUID().slice(0, 8)}`, championshipYear: YEAR });
  const edition = await freshEventEdition(prisma, { sport: Sport.FOOTBALL, sportLeagueId: league.id, championshipYear: YEAR });
  const { event, eventSlotIds: [firstSlotId = '', secondSlotId = ''] } = await createEventOnRoundSlots(prisma, { ...edition, name: `Event ${randomUUID().slice(0, 8)}`, status: SportEventStatus.SCHEDULED }, [
    { slotKind: 'SEMIFINAL', startsAt: KICKOFF },
    { slotKind: 'FINAL', isNeutralSite: true, startsAt: new Date(KICKOFF.getTime() + 7 * 24 * 60 * 60 * 1000) },
  ]);
  const participants = await prisma.sportLeagueParticipant.createManyAndReturn({
    data: Array.from({ length: teams }, (_, index) => ({ sportLeagueId: league.id, name: `Team ${String(index)}`, participantType: ParticipantType.TEAM })),
    select: { id: true },
  });
  const teamRows = await prisma.sportEventParticipant.createManyAndReturn({
    data: participants.map((team, index) => ({ sportEventId: event.id, participantId: team.id, status: index === 0 ? SportEventParticipantStatus.WITHDRAWN : SportEventParticipantStatus.ACTIVE })),
    select: { id: true, participantId: true },
  });
  const players = await prisma.sportLeagueParticipant.createManyAndReturn({
    data: teamRows.map((_row, index) => ({ sportLeagueId: league.id, name: `Player ${String(index)}`, participantType: ParticipantType.INDIVIDUAL })),
    select: { id: true },
  });
  const playerRows = await prisma.sportEventParticipant.createManyAndReturn({
    data: players.map((player, index) => ({ sportEventId: event.id, participantId: player.id, teamSportEventParticipantId: teamRows[index]?.id ?? '' })),
    select: { id: true, participantId: true },
  });
  const teamTier = await prisma.sportEventSlotTier.create({ data: { sportEventSlotId: firstSlotId, setKind: TierSetKind.FIELD, tierKey: 'tier-1', tierNumber: 1 } });
  const playerTier = await prisma.sportEventSlotTier.create({ data: { sportEventSlotId: firstSlotId, setKind: TierSetKind.PLAYER, tierKey: 'tier-1', tierNumber: 1 } });
  await prisma.sportEventSlotParticipantValuation.createMany({
    data: [
      ...teamRows.slice(0, -1).map((row, index) => ({ sportEventId: event.id, sportEventSlotId: firstSlotId, sportEventParticipantId: row.id, setKind: TierSetKind.FIELD, sportEventSlotTierId: teamTier.id, tierOrderIndex: index + 1 })),
      ...teamRows.map((row) => ({ sportEventId: event.id, sportEventSlotId: secondSlotId, sportEventParticipantId: row.id, setKind: TierSetKind.FIELD })),
      ...playerRows.map((row, index) => ({ sportEventId: event.id, sportEventSlotId: firstSlotId, sportEventParticipantId: row.id, setKind: TierSetKind.PLAYER, sportEventSlotTierId: playerTier.id, tierOrderIndex: index + 1 })),
    ],
  });
  await prisma.sportEventSlotParticipantPrice.createMany({
    data: [
      ...teamRows.slice(0, -1).flatMap((row, index) => [{ rosterSize: 3, price: 10 + index }, { rosterSize: 4, price: 100 - index }].map((price) => ({ sportEventSlotId: firstSlotId, sportEventParticipantId: row.id, ...price }))),
      ...teamRows.map((row) => ({ sportEventSlotId: secondSlotId, sportEventParticipantId: row.id, rosterSize: 3, price: 99 })),
    ],
  });
  return { event, firstSlotId, secondSlotId, teamRows, playerRows, teamTierId: teamTier.id, playerTierId: playerTier.id };
}

const byId = <Row extends { id: string }>(rows: readonly Row[]) => [...rows].sort((left, right) => left.id.localeCompare(right.id));

describe('PrismaSportEventParticipantRepository.findPickSheetRows', () => {
  const allIds = (world: Awaited<ReturnType<typeof eventWithSets>>) => [...world.teamRows, ...world.playerRows].map((row) => row.id);

  it('[team-rows] answers the named team rows with their valuation in the asked slot\'s set only: valued, withdrawn and unvalued rows alike, and no player row', async () => {
    const world = await eventWithSets(3);
    const repo = integrationOwners().events.sportEventParticipants;

    const rows = await repo.findPickSheetRows({ sportEventId: world.event.id, setKind: TierSetKind.FIELD, sportEventSlotId: world.firstSlotId, rosterSize: 3, ids: allIds(world) });

    const [withdrawn, valued, unvalued] = world.teamRows.map((row) => expectDefined(row));
    expect(byId(rows)).toEqual(byId([
      { id: withdrawn.id, participantId: withdrawn.participantId, status: SportEventParticipantStatus.WITHDRAWN, valuation: { sportEventSlotTierId: world.teamTierId, price: 10 } },
      { id: valued.id, participantId: valued.participantId, status: SportEventParticipantStatus.ACTIVE, valuation: { sportEventSlotTierId: world.teamTierId, price: 11 } },
      // Priced only in the second slot's set, which this read does not ask about.
      { id: unvalued.id, participantId: unvalued.participantId, status: SportEventParticipantStatus.ACTIVE, valuation: null },
    ]));
  });

  it('[team-rows] answers only the rows named, leaving out an unknown id and another event\'s row', async () => {
    const world = await eventWithSets(3);
    const other = await eventWithSets(1);
    const named = expectDefined(world.teamRows[1]);

    const rows = await integrationOwners().events.sportEventParticipants.findPickSheetRows({
      sportEventId: world.event.id, setKind: TierSetKind.FIELD, sportEventSlotId: world.firstSlotId, rosterSize: 3,
      ids: [named.id, randomUUID(), expectDefined(other.teamRows[0]).id],
    });

    expect(rows.map((row) => row.id)).toEqual([named.id]);
  });

  it('[team-rows] answers the rows unvalued when the event holds no set (no slot asked)', async () => {
    const world = await eventWithSets(2);

    const rows = await integrationOwners().events.sportEventParticipants.findPickSheetRows({ sportEventId: world.event.id, setKind: TierSetKind.FIELD, sportEventSlotId: null, rosterSize: 3, ids: allIds(world) });

    expect(rows.map((row) => row.valuation)).toEqual([null, null]);
    expect(rows.map((row) => row.id).sort()).toEqual(world.teamRows.map((row) => row.id).sort());
  });

  it('[player-rows] answers the named player rows of a player set with their player valuations, leaving every team row out', async () => {
    const world = await eventWithSets(2);

    const rows = await integrationOwners().events.sportEventParticipants.findPickSheetRows({ sportEventId: world.event.id, setKind: TierSetKind.PLAYER, sportEventSlotId: world.firstSlotId, rosterSize: 3, ids: allIds(world) });

    expect(rows.map((row) => row.id).sort()).toEqual(world.playerRows.map((row) => row.id).sort());
    expect(rows.every((row) => row.valuation?.sportEventSlotTierId === world.playerTierId && row.valuation.price === null)).toBe(true);
  });

  it('reads the named rows in the same statements for 2 rows named and for 20', async () => {
    await expectSameStatementCount({
      seed: (rows) => eventWithSets(rows),
      call: (world) => integrationOwners().events.sportEventParticipants.findPickSheetRows({ sportEventId: world.event.id, setKind: TierSetKind.FIELD, sportEventSlotId: world.firstSlotId, rosterSize: 3, ids: world.teamRows.map((row) => row.id) }),
      rowsShown: (rows) => rows.length,
    });
  });
});

describe('PrismaSportEventParticipantRepository.findCheapestOpenRows', () => {
  it('[team-rows] answers the cheapest priced team rows still in the field, leaving out the excluded, the withdrawn and the unpriced, at most the limit', async () => {
    const world = await eventWithSets(5);
    // Team 0 is withdrawn; teams 1-3 are priced 11-13 in the first slot; team 4 is unpriced there.
    const [, cheapest, next, dearest] = world.teamRows.map((row) => expectDefined(row));
    const repo = integrationOwners().events.sportEventParticipants;
    const query = { sportEventId: world.event.id, setKind: TierSetKind.FIELD, sportEventSlotId: world.firstSlotId, rosterSize: 3 };

    const two = await repo.findCheapestOpenRows({ ...query, excludingIds: [], limit: 2 });
    const excluding = await repo.findCheapestOpenRows({ ...query, excludingIds: [cheapest.id], limit: 5 });

    expect(two.map((row) => [row.id, row.valuation?.price])).toEqual([[cheapest.id, 11], [next.id, 12]]);
    expect(excluding.map((row) => row.id)).toEqual([next.id, dearest.id]);
    // For 4 picks the same rows are priced the other way round, and a contest with no prices has none to offer.
    expect((await repo.findCheapestOpenRows({ ...query, rosterSize: 4, excludingIds: [], limit: 1 })).map((row) => [row.id, row.valuation?.price])).toEqual([[dearest.id, 97]]);
    await expect(repo.findCheapestOpenRows({ ...query, rosterSize: null, excludingIds: [], limit: 5 })).resolves.toEqual([]);
  });

  it('[player-rows] answers only player rows of a priced player set', async () => {
    const world = await eventWithSets(2);
    const repo = integrationOwners().events.sportEventParticipants;
    await getPrisma().sportEventSlotParticipantPrice.createMany({ data: world.playerRows.map((row) => ({ sportEventSlotId: world.firstSlotId, sportEventParticipantId: row.id, rosterSize: 3, price: 5 })) });

    const rows = await repo.findCheapestOpenRows({ sportEventId: world.event.id, setKind: TierSetKind.PLAYER, sportEventSlotId: world.firstSlotId, rosterSize: 3, excludingIds: [], limit: 5 });

    expect(rows.map((row) => row.id).sort()).toEqual(world.playerRows.map((row) => row.id).sort());
  });

  it('answers nothing for a sheet with no set or no open place', async () => {
    const world = await eventWithSets(2);
    const repo = integrationOwners().events.sportEventParticipants;

    await expect(repo.findCheapestOpenRows({ sportEventId: world.event.id, setKind: TierSetKind.FIELD, sportEventSlotId: null, rosterSize: 3, excludingIds: [], limit: 2 })).resolves.toEqual([]);
    await expect(repo.findCheapestOpenRows({ sportEventId: world.event.id, setKind: TierSetKind.FIELD, sportEventSlotId: world.firstSlotId, rosterSize: 3, excludingIds: [], limit: 0 })).resolves.toEqual([]);
  });

  it('reads the cheapest rows in the same statements for a field of 2 rows and of 20', async () => {
    await expectSameStatementCount({
      seed: (rows) => eventWithSets(rows),
      call: (world) => integrationOwners().events.sportEventParticipants.findCheapestOpenRows({ sportEventId: world.event.id, setKind: TierSetKind.FIELD, sportEventSlotId: world.firstSlotId, rosterSize: 3, excludingIds: [], limit: 1 }),
      rowsShown: (rows) => rows.length,
    });
  });
});

describe('PrismaSportEventParticipantRepository.findDrawRows', () => {
  it('answers each team row of the event with its participant and status, and no player row', async () => {
    const world = await eventWithSets(2);

    const rows = await integrationOwners().events.sportEventParticipants.findDrawRows(world.event.id);

    const [withdrawn, active] = world.teamRows.map((row) => expectDefined(row));
    expect(byId(rows)).toEqual(byId([
      { id: withdrawn.id, participantId: withdrawn.participantId, status: SportEventParticipantStatus.WITHDRAWN },
      { id: active.id, participantId: active.participantId, status: SportEventParticipantStatus.ACTIVE },
    ]));
  });
});

describe('PrismaSportEventParticipantRepository.findSportEventIdOf', () => {
  it('answers the event a field row is in, and null for an unknown row', async () => {
    const world = await eventWithSets(2);
    const repo = integrationOwners().events.sportEventParticipants;

    await expect(repo.findSportEventIdOf(expectDefined(world.teamRows[1]).id)).resolves.toBe(world.event.id);
    await expect(repo.findSportEventIdOf(expectDefined(world.playerRows[0]).id)).resolves.toBe(world.event.id);
    await expect(repo.findSportEventIdOf(randomUUID())).resolves.toBeNull();
  });
});
