/**
 * The NCAA tournaments' round-of-64 seats, which migration 042600 seeds (10h.2f.1b, #2350), against
 * real Postgres: each region's sixteen seeds paired 1 v 16 to 2 v 15 with the better seed on side 1,
 * the bracket they make, whose national semifinals pair Region 1 with Region 2 and Region 3 with
 * Region 4 by match number alone, and every Season slot's copy. No mocks.
 */
import { expect } from '@jest/globals';
import { bracketFromSeats, SlotKind } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { kindDefinitionOf } from '../../support/slot-kind-definitions';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** The reference rows the baseline migration seeds. */
const TOURNAMENTS = [
  ['men\'s', '4d18eb42-0049-425e-a8f2-2122324123fc'],
  ['women\'s', 'ec248e1f-4468-4ecf-a9cf-51e02eebbf46'],
] as const;

/** The league's postseason slots with their seats, and its seed groups' codes by id. */
async function postseasonOf(sportLeagueId: string) {
  const prisma = getPrisma();
  const competition = await prisma.sportLeagueCompetition.findUniqueOrThrow({
    where: { sportLeagueId_code: { sportLeagueId, code: 'POSTSEASON' } },
    select: {
      slots: { select: { id: true, slotKind: true, pairing: true, bracketSeats: { select: { id: true, seedGroupId: true, seed: true, matchNumber: true, startingSideNumber: true } } } },
      seedGroups: { select: { id: true, code: true } },
    },
  });
  const codeOf = new Map(competition.seedGroups.map((group) => [group.id, group.code]));
  return { slots: competition.slots, codeOf: (id: string) => codeOf.get(id) ?? '?' };
}

describe.each(TOURNAMENTS)('the NCAA %s tournament\'s round-of-64 seats (migration 042600)', (_label, sportLeagueId) => {
  it('seats each region\'s sixteen seeds on the round of 64 in bracket order, 1 v 16, 8 v 9, 5 v 12, 4 v 13, 6 v 11, 3 v 14, 7 v 10, 2 v 15, the better seed on side 1, and no main-round slot but that one', async () => {
    const { slots, codeOf } = await postseasonOf(sportLeagueId);
    // The First Four's PLAY_IN seats are migration 042910's (below).
    const seated = slots.filter((slot) => slot.bracketSeats.length > 0 && slot.slotKind !== SlotKind.PLAY_IN);
    expect(seated.map((slot) => slot.slotKind)).toEqual([SlotKind.ROUND_OF_64]);
    const seats = seated[0].bracketSeats
      .map((seat) => [seat.matchNumber, seat.startingSideNumber, codeOf(seat.seedGroupId ?? ''), seat.seed] as const)
      .sort(([leftMatch, leftSide], [rightMatch, rightSide]) => (leftMatch ?? 0) - (rightMatch ?? 0) || (leftSide ?? 0) - (rightSide ?? 0));
    expect(seats).toHaveLength(64);
    const pairs = [[1, 16], [8, 9], [5, 12], [4, 13], [6, 11], [3, 14], [7, 10], [2, 15]];
    expect(seats).toEqual([1, 2, 3, 4].flatMap((region) => pairs.flatMap(([better, worse], index) => [
      [(region - 1) * 8 + index + 1, 1, `REGION_${String(region)}`, better],
      [(region - 1) * 8 + index + 1, 2, `REGION_${String(region)}`, worse],
    ])));
  });

  it('reads as a bracket from the round of 64 to the final with no shape problem, Region 1\'s winner meeting Region 2\'s in the first national semifinal and Region 3\'s meeting Region 4\'s in the second', async () => {
    const { slots, codeOf } = await postseasonOf(sportLeagueId);
    const { matches, problems } = bracketFromSeats(
      slots.map((slot) => ({ slotId: slot.id, kindDefinition: kindDefinitionOf(slot.slotKind), pairing: slot.pairing })),
      slots.flatMap((slot) => slot.bracketSeats.map(({ id, ...seat }) => ({ ...seat, seatId: id, slotId: slot.id, participantId: null, teamSetAt: null }))),
    );
    expect(problems).toEqual([]);
    const kindOf = new Map(slots.map((slot) => [slot.id, slot.slotKind]));
    const ofKind = (kind: SlotKind) => matches.filter((match) => kindOf.get(match.slotId) === kind).sort((left, right) => left.matchNumber - right.matchNumber);
    expect([SlotKind.ROUND_OF_64, SlotKind.ROUND_OF_32, SlotKind.ROUND_OF_16, SlotKind.QUARTERFINAL, SlotKind.SEMIFINAL, SlotKind.FINAL].map((kind) => ofKind(kind).length))
      .toEqual([32, 16, 8, 4, 2, 1]);
    expect(ofKind(SlotKind.QUARTERFINAL).map((match) => match.seedGroupIds.map(codeOf))).toEqual([['REGION_1'], ['REGION_2'], ['REGION_3'], ['REGION_4']]);
    expect(ofKind(SlotKind.SEMIFINAL).map((match) => match.seedGroupIds.map(codeOf).sort())).toEqual([['REGION_1', 'REGION_2'], ['REGION_3', 'REGION_4']]);
    // The First Four's four games stand apart, each winner linked to its round-of-64 seat only each Season.
    expect(ofKind(SlotKind.PLAY_IN).map((match) => [match.matchNumber, match.advancesTo])).toEqual([[1, null], [2, null], [3, null], [4, null]]);
  });

  it('gives every Season slot of the round of 64 a copy of each of its 64 seats, with no team yet', async () => {
    const prisma = getPrisma();
    const seasonSlots = await prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { sportLeagueId, definition: { slotKind: SlotKind.ROUND_OF_64 } },
      select: { bracketSeats: { select: { seasonTeamId: true } } },
    });
    expect(seasonSlots.length).toBeGreaterThan(0);
    expect(seasonSlots.map((slot) => [slot.bracketSeats.length, slot.bracketSeats.filter((seat) => seat.seasonTeamId !== null).length])).toEqual(seasonSlots.map(() => [64, 0]));
  });
});

describe.each(TOURNAMENTS)('the NCAA %s tournament\'s First Four seats (migration 042910)', (_label, sportLeagueId) => {
  it('seats four play-in games of two seats each with no seed line, since the First Four\'s lines change every year', async () => {
    const { slots } = await postseasonOf(sportLeagueId);
    const playIn = slots.find((slot) => slot.slotKind === SlotKind.PLAY_IN);
    const seats = (playIn?.bracketSeats ?? [])
      .map((seat) => [seat.matchNumber, seat.startingSideNumber, seat.seedGroupId, seat.seed] as const)
      .sort(([leftMatch, leftSide], [rightMatch, rightSide]) => (leftMatch ?? 0) - (rightMatch ?? 0) || (leftSide ?? 0) - (rightSide ?? 0));
    expect(seats).toEqual([1, 2, 3, 4].flatMap((match) => [[match, 1, null, null], [match, 2, null, null]]));
  });

  it('gives every Season slot of the First Four a copy of its eight seats, with no team and no link yet', async () => {
    const prisma = getPrisma();
    const seasonSlots = await prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { sportLeagueId, definition: { slotKind: SlotKind.PLAY_IN, competition: { code: 'POSTSEASON' } } },
      select: { bracketSeats: { select: { seasonTeamId: true, seed: true } }, playInLinks: { select: { id: true } } },
    });
    expect(seasonSlots.length).toBeGreaterThan(0);
    expect(seasonSlots.map((slot) => [slot.bracketSeats.length, slot.bracketSeats.filter((seat) => seat.seasonTeamId !== null || seat.seed !== null).length, slot.playInLinks.length]))
      .toEqual(seasonSlots.map(() => [8, 0, 0]));
  });
});
