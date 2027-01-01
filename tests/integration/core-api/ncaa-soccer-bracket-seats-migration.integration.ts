/**
 * The NCAA soccer tournaments' seats, which the NCAA soccer bracket seats migration seeds (#3695),
 * against real Postgres: the men's 32 unseeded first-round places and 16 national seeds in the
 * second round, the women's four brackets of eight seeds each against an unseeded place, the
 * bracket each makes with its later rounds, and each Season's copy. No mocks.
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

/** The leagues' reference rows, which the baseline migration seeds. */
const NCAA_MEN = 'a91d9af2-757f-4d46-845f-fbd621a2ce6d';
const NCAA_WOMEN = '28014434-2aa7-4950-af84-f952a7e81f42';

async function postseason(sportLeagueId: string) {
  return getPrisma().sportLeagueCompetition.findUniqueOrThrow({
    where: { sportLeagueId_code: { sportLeagueId, code: 'POSTSEASON' } },
    select: {
      id: true,
      slots: {
        select: {
          id: true,
          slotKind: true,
          pairing: true,
          bracketSeats: { select: { id: true, seedGroupId: true, seed: true, matchNumber: true, startingSideNumber: true, seedGroup: { select: { code: true } } } },
        },
      },
    },
  });
}

type Slots = Awaited<ReturnType<typeof postseason>>['slots'];

/** A slot's seats as match, side, group and seed, in bracket order; an unseeded seat has neither group nor seed. */
function seatsOf(slots: Slots, slotKind: SlotKind) {
  const slot = slots.find((each) => each.slotKind === slotKind);
  if (slot === undefined) throw new Error(`No ${slotKind} slot.`);
  return slot.bracketSeats
    .map((seat) => [seat.matchNumber, seat.startingSideNumber, seat.seedGroup?.code ?? null, seat.seed] as const)
    .sort(([leftMatch, leftSide], [rightMatch, rightSide]) => (leftMatch ?? 0) - (rightMatch ?? 0) || (leftSide ?? 0) - (rightSide ?? 0));
}

function bracketOf(slots: Slots) {
  return bracketFromSeats(
    slots.map((slot) => ({ slotId: slot.id, kindDefinition: kindDefinitionOf(slot.slotKind), pairing: slot.pairing })),
    slots.flatMap((slot) => slot.bracketSeats.map((seat) => ({ seatId: seat.id, slotId: slot.id, seedGroupId: seat.seedGroupId, seed: seat.seed, matchNumber: seat.matchNumber, startingSideNumber: seat.startingSideNumber, participantId: null, teamSetAt: null }))),
  );
}

/** Each match of a slot as its sides' seeds, `U` for an unseeded place and `_` for a winner's side. */
function sidesOf(slots: Slots, slotKind: SlotKind): string[] {
  const slotId = slots.find((slot) => slot.slotKind === slotKind)?.id;
  return bracketOf(slots).matches.filter((match) => match.slotId === slotId).map((match) => match.sides.map((side) => (side.seat === null ? '_' : side.seat.seed === null ? 'U' : String(side.seat.seed))).join(' v '));
}

/** Which first-round matches can reach each match of a slot: the seeds of the second round it collects, by bracket. */
function seedsReaching(slots: Slots, slotKind: SlotKind, fromKind: SlotKind): number[][] {
  const { matches } = bracketOf(slots);
  const slotIdOf = (kind: SlotKind) => slots.find((slot) => slot.slotKind === kind)?.id;
  const reach = (slotId: string | undefined, matchNumber: number): number[] => {
    const match = matches.find((each) => each.slotId === slotId && each.matchNumber === matchNumber);
    if (match === undefined) return [];
    const own = match.sides.flatMap((side) => (side.seat?.seed == null || match.slotId !== slotIdOf(fromKind) ? [] : [side.seat.seed]));
    const fed = matches.filter((each) => each.advancesTo?.slotId === slotId && each.advancesTo?.matchNumber === matchNumber).flatMap((each) => reach(each.slotId, each.matchNumber));
    return [...own, ...fed];
  };
  return matches.filter((match) => match.slotId === slotIdOf(slotKind)).map((match) => reach(match.slotId, match.matchNumber).sort((left, right) => left - right));
}

describe('the NCAA men\'s soccer tournament\'s seats (#3695)', () => {
  it('holds 32 unseeded first-round places, two to each of 16 matches', async () => {
    const seats = seatsOf((await postseason(NCAA_MEN)).slots, SlotKind.ROUND_OF_64);
    expect(seats).toEqual(Array.from({ length: 16 }, (_, index) => [[index + 1, 1, null, null], [index + 1, 2, null, null]]).flat());
  });

  it('starts the 16 national seeds in the second round on side 1, in bracket order, opposite a first-round winner', async () => {
    const order = [1, 16, 8, 9, 4, 13, 5, 12, 2, 15, 7, 10, 3, 14, 6, 11];
    expect(seatsOf((await postseason(NCAA_MEN)).slots, SlotKind.ROUND_OF_32)).toEqual(order.map((seed, index) => [index + 1, 1, 'NATIONAL', seed]));
    expect(sidesOf((await postseason(NCAA_MEN)).slots, SlotKind.ROUND_OF_32)).toEqual(order.map((seed) => `${String(seed)} v _`));
  });

  it('reads as one bracket with no shape problem, in which seed s meets seed 17 - s in the third round and the 1 and 2 seeds meet only in the final', async () => {
    const { slots } = await postseason(NCAA_MEN);
    expect(bracketOf(slots).problems).toEqual([]);
    expect(seedsReaching(slots, SlotKind.ROUND_OF_16, SlotKind.ROUND_OF_32)).toEqual([[1, 16], [8, 9], [4, 13], [5, 12], [2, 15], [7, 10], [3, 14], [6, 11]]);
    expect(seedsReaching(slots, SlotKind.SEMIFINAL, SlotKind.ROUND_OF_32)).toEqual([[1, 4, 5, 8, 9, 12, 13, 16], [2, 3, 6, 7, 10, 11, 14, 15]]);
  });
});

describe('the NCAA women\'s soccer tournament\'s seats (#3695)', () => {
  it('seats each bracket\'s eight seeds on side 1 of its eight first-round matches in bracket order, each opposite an unseeded place, bracket 1\'s first', async () => {
    const order = [1, 8, 4, 5, 3, 6, 2, 7];
    const expected = ['REGION_1', 'REGION_2', 'REGION_3', 'REGION_4'].flatMap((group, bracket) => order.flatMap((seed, index) => [
      [bracket * 8 + index + 1, 1, group, seed],
      [bracket * 8 + index + 1, 2, null, null],
    ]));
    expect(seatsOf((await postseason(NCAA_WOMEN)).slots, SlotKind.ROUND_OF_64)).toEqual(expected);
  });

  it('reads as one bracket with no shape problem, each bracket\'s 1 v 8 and 4 v 5 sides meeting, and brackets 1 and 2 meeting in the first semifinal', async () => {
    const { slots } = await postseason(NCAA_WOMEN);
    const { matches, problems } = bracketOf(slots);
    expect(problems).toEqual([]);
    expect(seedsReaching(slots, SlotKind.ROUND_OF_16, SlotKind.ROUND_OF_64).slice(0, 2)).toEqual([[1, 4, 5, 8], [2, 3, 6, 7]]);
    const groupsOf = (kind: SlotKind) => {
      const slotId = slots.find((slot) => slot.slotKind === kind)?.id;
      const codeOf = new Map(slots.flatMap((slot) => slot.bracketSeats.flatMap((seat) => (seat.seedGroupId === null || seat.seedGroup === null ? [] : [[seat.seedGroupId, seat.seedGroup.code] as const]))));
      return matches.filter((match) => match.slotId === slotId).map((match) => match.seedGroupIds.map((id) => codeOf.get(id) ?? '').sort((left, right) => left.localeCompare(right)));
    };
    expect(groupsOf(SlotKind.SEMIFINAL)).toEqual([['REGION_1', 'REGION_2'], ['REGION_3', 'REGION_4']]);
  });
});

describe('each Season\'s copy of the NCAA soccer seats (#3695)', () => {
  it('copies every seat, unseeded places included, onto each real Season slot of the definitions, with no team', async () => {
    const prisma = getPrisma();
    for (const [sportLeagueId, perSeason] of [[NCAA_MEN, 48], [NCAA_WOMEN, 64]] as const) {
      const seasons = await prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { sportLeagueId, isTestData: false, definition: { slotKind: SlotKind.ROUND_OF_64 } }, select: { sportLeagueSeasonId: true } });
      expect(seasons.length).toBeGreaterThan(0);
      for (const { sportLeagueSeasonId } of seasons) {
        const seats = await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findMany({ where: { sportLeagueSeasonId, isTestData: false }, select: { seed: true, seasonTeamId: true } });
        expect([seats.length, seats.filter((seat) => seat.seed === null).length, seats.filter((seat) => seat.seasonTeamId !== null).length]).toEqual([perSeason, 32, 0]);
      }
    }
  });
});
