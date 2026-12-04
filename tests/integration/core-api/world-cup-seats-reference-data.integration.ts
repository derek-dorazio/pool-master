/**
 * The World Cup's round-of-32 seats in the reference data (10h.3a), read from real Postgres: under
 * the generic rule (matches 2n-1 and 2n feed match n) they give FIFA's published pairings from the
 * round of 16 to the final, its group winners and runners-up each in their own match, and its eight
 * third-placed seats with no group, which each Season sets. No mocks.
 */
import { expect } from '@jest/globals';
import { bracketFromSeats, SlotKind, SlotPairing, type BracketSeat } from '@poolmaster/shared/domain';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());

/**
 * FIFA's published 2026 round of 32 (matches 73 to 88), each match by the group winner or runner-up
 * on its first side: a group winner facing a third-placed team is named by that winner alone.
 */
const FIFA_ROUND_OF_32: ReadonlyMap<string, number> = new Map([
  ['1E', 74], ['1I', 77], ['2A', 73], ['1F', 75], ['2K', 83], ['1H', 84], ['1D', 81], ['1G', 82],
  ['1C', 76], ['2E', 78], ['1A', 79], ['1L', 80], ['1J', 86], ['2D', 88], ['1B', 85], ['1K', 87],
]);

/** FIFA's published knockout schedule for 2026: each later match and the two matches whose winners meet in it. */
const FIFA_FEEDERS: ReadonlyMap<number, readonly [number, number]> = new Map([
  [89, [74, 77]], [90, [73, 75]], [91, [76, 78]], [92, [79, 80]], [93, [83, 84]], [94, [81, 82]], [95, [86, 88]], [96, [85, 87]],
  [97, [89, 90]], [98, [93, 94]], [99, [91, 92]], [100, [95, 96]],
  [101, [97, 98]], [102, [99, 100]],
  [104, [101, 102]],
]);

/** The round-of-32 seats of the league read from BALLDONTLIE's World Cup, with each seat's group code. */
async function worldCupSeats() {
  const league = await getPrisma().sportLeague.findFirstOrThrow({
    where: { sportLeagueProviderMappings: { some: { providerLeague: { providerId: BALLDONTLIE_TEST_PROVIDER_ID, code: 'worldcup' } } } },
    select: { id: true },
  });
  const seats = await getPrisma().sportLeagueCompetitionSlotBracketSeat.findMany({
    where: { slot: { sportLeagueId: league.id, key: SlotKind.ROUND_OF_32 } },
    select: { id: true, seed: true, matchNumber: true, startingSideNumber: true, seedGroup: { select: { code: true } } },
    orderBy: [{ matchNumber: 'asc' }, { startingSideNumber: 'asc' }],
  });
  return seats.map((seat) => ({ id: seat.id, group: seat.seedGroup?.code ?? null, seed: seat.seed, matchNumber: seat.matchNumber, side: seat.startingSideNumber }));
}

describe('the World Cup\'s round-of-32 seats in the reference data (10h.3a)', () => {
  it('seats each group\'s winner and runner-up once, and eight thirds with no group, two to a match on sixteen matches', async () => {
    const seats = await worldCupSeats();

    expect(seats).toHaveLength(32);
    const groups = 'ABCDEFGHIJKL'.split('').map((letter) => `GROUP_${letter}`);
    for (const seed of [1, 2]) {
      expect(seats.filter((seat) => seat.seed === seed).map((seat) => seat.group ?? '').sort((left, right) => left.localeCompare(right))).toEqual(groups);
    }
    expect(seats.filter((seat) => seat.seed === 3).map((seat) => seat.group)).toEqual(Array<null>(8).fill(null));
    expect(new Set(seats.map((seat) => `${String(seat.matchNumber)}/${String(seat.side)}`)).size).toBe(32);
  });

  it('gives FIFA\'s published pairings from the round of 16 to the final under the generic rule', async () => {
    const seats = await worldCupSeats();
    const slots = [SlotKind.ROUND_OF_32, SlotKind.ROUND_OF_16, SlotKind.QUARTERFINAL, SlotKind.SEMIFINAL, SlotKind.FINAL].map((slotKind) => ({ slotId: slotKind, slotKind, pairing: SlotPairing.FIXED }));
    const bracketSeats: BracketSeat[] = seats.map((seat) => ({
      seatId: seat.id, slotId: SlotKind.ROUND_OF_32, seedGroupId: seat.group, seed: seat.seed, matchNumber: seat.matchNumber, startingSideNumber: seat.side, participantId: null, teamSetAt: null,
    }));
    const { matches, problems } = bracketFromSeats(slots, bracketSeats);
    expect(problems).toEqual([]);

    // Each of our matches as FIFA numbers it: the round of 32 by the seat on its first side, each
    // later match by the FIFA match its two feeders' winners meet in.
    const fifaOf = new Map<string, number>();
    for (const seat of seats.filter((each) => each.side === 1)) {
      const fifa = FIFA_ROUND_OF_32.get(`${String(seat.seed)}${seat.group?.replace('GROUP_', '') ?? ''}`);
      expect(fifa).toBeDefined();
      fifaOf.set(`${SlotKind.ROUND_OF_32}#${String(seat.matchNumber)}`, fifa ?? 0);
    }
    expect(fifaOf.size).toBe(16);
    for (const slot of slots.slice(1)) {
      for (const match of matches.filter((each) => each.slotId === slot.slotId)) {
        const feeders = matches.filter((each) => each.advancesTo?.slotId === slot.slotId && each.advancesTo.matchNumber === match.matchNumber)
          .sort((left, right) => (left.advancesTo?.sideNumber ?? 0) - (right.advancesTo?.sideNumber ?? 0))
          .map((each) => fifaOf.get(`${each.slotId}#${String(each.matchNumber)}`));
        const fifa = [...FIFA_FEEDERS].find(([, pair]) => pair[0] === feeders[0] && pair[1] === feeders[1]);
        expect(fifa).toBeDefined();
        fifaOf.set(`${slot.slotId}#${String(match.matchNumber)}`, fifa?.[0] ?? 0);
      }
    }
    expect(fifaOf.get(`${SlotKind.FINAL}#1`)).toBe(104);
  });
});
