/**
 * The seats the group and league bracket seats migration seeds (#3693 part 2), against real
 * Postgres: the NWSL playoffs, the NCAA men's hockey tournament, the Euro, and the Copa América, each on its published format's first round with the better seat on side 1;
 * the bracket each makes; and each real Season slot's copy. No mocks.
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

async function postseason(urlSegment: string) {
  return getPrisma().sportLeagueCompetition.findFirstOrThrow({
    where: { code: 'POSTSEASON', sportLeague: { urlSegment } },
    select: {
      sportLeagueId: true,
      seedGroups: { select: { code: true }, orderBy: { orderIndex: 'asc' } },
      slots: {
        select: {
          id: true,
          key: true,
          slotKind: true,
          pairing: true,
          bracketSeats: { select: { id: true, seedGroupId: true, seed: true, matchNumber: true, startingSideNumber: true, seedGroup: { select: { code: true } } } },
        },
      },
    },
  });
}

/** A seat as "match/side group seed", the group "-" where the Season sets it. */
function seatsAsText(seats: Awaited<ReturnType<typeof postseason>>['slots'][number]['bracketSeats']): string[] {
  return seats
    .map((seat) => ({ order: (seat.matchNumber ?? 0) * 10 + (seat.startingSideNumber ?? 0), text: `${String(seat.matchNumber)}/${String(seat.startingSideNumber)} ${seat.seedGroup?.code ?? '-'} ${String(seat.seed)}` }))
    .sort((left, right) => left.order - right.order)
    .map((seat) => seat.text);
}

/** Each first-round match as "group seed v group seed", in match order. */
function pairings(...matches: readonly (readonly [string, number, string, number])[]): string[] {
  return matches.flatMap(([leftGroup, leftSeed, rightGroup, rightSeed], index) => [
    `${String(index + 1)}/1 ${leftGroup} ${String(leftSeed)}`,
    `${String(index + 1)}/2 ${rightGroup} ${String(rightSeed)}`,
  ]);
}

const CASES = [
  {
    league: 'nwsl', slotKey: 'QUARTERFINAL', groups: ['LEAGUE'],
    seats: pairings(['LEAGUE', 1, 'LEAGUE', 8], ['LEAGUE', 4, 'LEAGUE', 5], ['LEAGUE', 2, 'LEAGUE', 7], ['LEAGUE', 3, 'LEAGUE', 6]),
  },
  {
    league: 'ncaamh', slotKey: 'ROUND_OF_16', groups: ['REGION_1', 'REGION_2', 'REGION_3', 'REGION_4'],
    seats: pairings(...[1, 2, 3, 4].flatMap((region) => {
      const group = `REGION_${String(region)}`;
      return [[group, 1, group, 4], [group, 2, group, 3]] as const;
    })),
  },
  {
    league: 'euro', slotKey: 'ROUND_OF_16', groups: ['GROUP_A', 'GROUP_B', 'GROUP_C', 'GROUP_D', 'GROUP_E', 'GROUP_F'],
    seats: pairings(
      ['GROUP_B', 1, '-', 3], ['GROUP_A', 1, 'GROUP_C', 2], ['GROUP_F', 1, '-', 3], ['GROUP_D', 2, 'GROUP_E', 2],
      ['GROUP_E', 1, '-', 3], ['GROUP_D', 1, 'GROUP_F', 2], ['GROUP_C', 1, '-', 3], ['GROUP_A', 2, 'GROUP_B', 2],
    ),
  },
  {
    league: 'copa-america', slotKey: 'QUARTERFINAL', groups: ['GROUP_A', 'GROUP_B', 'GROUP_C', 'GROUP_D'],
    seats: pairings(['GROUP_A', 1, 'GROUP_B', 2], ['GROUP_B', 1, 'GROUP_A', 2], ['GROUP_C', 1, 'GROUP_D', 2], ['GROUP_D', 1, 'GROUP_C', 2]),
  },
] as const;

describe('the group and league bracket seats of four postseasons (#3693 part 2)', () => {
  it.each(CASES)('seats $league\'s $slotKey by its published format, the better seat on side 1, and no other slot', async ({ league, slotKey, groups, seats }) => {
    const competition = await postseason(league);
    expect(competition.seedGroups.map((group) => group.code)).toEqual(groups);
    const seated = competition.slots.filter((slot) => slot.bracketSeats.length > 0);
    expect(seated.map((slot) => slot.key)).toEqual([slotKey]);
    expect(seatsAsText(seated[0]?.bracketSeats ?? [])).toEqual(seats);
  });

  it.each(CASES)('reads $league\'s seats as one fixed bracket with no shape problem, matches 2n-1 and 2n meeting next', async ({ league, slotKey }) => {
    const competition = await postseason(league);
    const slots = competition.slots.filter((slot) => slot.slotKind !== SlotKind.WEEK && slot.slotKind !== SlotKind.THIRD_PLACE);
    const seats = slots.flatMap((slot) => slot.bracketSeats.map((seat) => ({ seatId: seat.id, slotId: slot.id, seedGroupId: seat.seedGroupId, seed: seat.seed, matchNumber: seat.matchNumber, startingSideNumber: seat.startingSideNumber, participantId: null, teamSetAt: null })));
    const { matches, problems } = bracketFromSeats(slots.map((slot) => ({ slotId: slot.id, kindDefinition: kindDefinitionOf(slot.slotKind), pairing: slot.pairing })), seats, []);
    expect(problems).toEqual([]);
    const firstRound = slots.find((slot) => slot.key === slotKey);
    const opening = matches.filter((match) => match.slotId === firstRound?.id);
    expect(opening.length).toBe(seats.length / 2);
    expect(opening.map((match) => [match.matchNumber, match.advancesTo?.matchNumber, match.advancesTo?.sideNumber])).toEqual(
      opening.map((_, index) => [index + 1, Math.floor(index / 2) + 1, (index % 2) + 1]),
    );
  });

  it.each(CASES)('gives every real Season slot of $league\'s $slotKey a copy of each seat, with no team and, on a Euro third-placed seat, no group yet', async ({ league, slotKey }) => {
    const prisma = getPrisma();
    const competition = await postseason(league);
    const definition = competition.slots.find((slot) => slot.key === slotKey);
    const seasonSlots = await prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { sportLeagueCompetitionSlotId: definition?.id, isTestData: false }, select: { id: true } });
    expect(seasonSlots.length).toBeGreaterThan(0);
    for (const { id } of seasonSlots) {
      const copies = await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findMany({ where: { sportLeagueSeasonCompetitionSlotId: id }, select: { definitionSeatId: true, seedGroupId: true, seasonTeamId: true } });
      const definitionGroupOf = new Map((definition?.bracketSeats ?? []).map((seat) => [seat.id, seat.seedGroupId]));
      expect(copies.map((copy) => copy.definitionSeatId).sort()).toEqual((definition?.bracketSeats ?? []).map((seat) => seat.id).sort());
      expect(copies.every((copy) => copy.seasonTeamId === null && copy.seedGroupId === definitionGroupOf.get(copy.definitionSeatId))).toBe(true);
    }
  });
});
