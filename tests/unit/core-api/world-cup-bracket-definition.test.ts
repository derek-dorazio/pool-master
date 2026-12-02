/**
 * The World Cup's round-of-32 seats as migration 043800 writes them (10h.3a), read back from the
 * migration itself: under the generic rule (matches 2n-1 and 2n feed match n) they give FIFA's
 * published pairings from the round of 16 to the final, its group winners and runners-up each in
 * their own match, and its eight third-placed seats with no group, which each Season sets.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect } from '@jest/globals';
import { bracketFromSeats, SlotKind, SlotPairing, type BracketSeat } from '@poolmaster/shared/domain';

const MIGRATION = path.join(__dirname, '../../../packages/core-api/prisma/migrations/20271218043800_world_cup_seats/migration.sql');

/** Each seat of the migration's VALUES list, with the FIFA match its line's comment names. */
function migrationSeats(): Array<{ group: string | null; seed: number; matchNumber: number; side: number; fifaMatch: number }> {
  const seats: Array<{ group: string | null; seed: number; matchNumber: number; side: number; fifaMatch: number }> = [];
  for (const line of readFileSync(MIGRATION, 'utf8').split('\n')) {
    const fifa = /-- FIFA (\d+):/.exec(line);
    if (fifa === null) continue;
    for (const seat of line.matchAll(/\((NULL|'(GROUP_[A-L])'), (\d), (\d+), (\d)\)/g)) {
      seats.push({ group: seat[1] === 'NULL' ? null : seat[2], seed: Number(seat[3]), matchNumber: Number(seat[4]), side: Number(seat[5]), fifaMatch: Number(fifa[1]) });
    }
  }
  return seats;
}

/** FIFA's published knockout schedule for 2026: each later match and the two matches whose winners meet in it. */
const FIFA_FEEDERS: ReadonlyMap<number, readonly [number, number]> = new Map([
  [89, [74, 77]], [90, [73, 75]], [91, [76, 78]], [92, [79, 80]], [93, [83, 84]], [94, [81, 82]], [95, [86, 88]], [96, [85, 87]],
  [97, [89, 90]], [98, [93, 94]], [99, [91, 92]], [100, [95, 96]],
  [101, [97, 98]], [102, [99, 100]],
  [104, [101, 102]],
]);

describe('the World Cup\'s round-of-32 seats (10h.3a)', () => {
  const seats = migrationSeats();

  it('seats each group\'s winner and runner-up once, and eight thirds with no group, two to a match on sixteen matches', () => {
    expect(seats).toHaveLength(32);
    const groups = 'ABCDEFGHIJKL'.split('').map((letter) => `GROUP_${letter}`);
    for (const seed of [1, 2]) {
      expect(seats.filter((seat) => seat.seed === seed).map((seat) => seat.group ?? '').sort((left, right) => left.localeCompare(right))).toEqual(groups);
    }
    expect(seats.filter((seat) => seat.seed === 3).map((seat) => seat.group)).toEqual(Array<null>(8).fill(null));
    expect(new Set(seats.map((seat) => `${String(seat.matchNumber)}/${String(seat.side)}`)).size).toBe(32);
  });

  it('gives FIFA\'s published pairings from the round of 16 to the final under the generic rule', () => {
    const slots = [SlotKind.ROUND_OF_32, SlotKind.ROUND_OF_16, SlotKind.QUARTERFINAL, SlotKind.SEMIFINAL, SlotKind.FINAL].map((slotKind) => ({ slotId: slotKind, slotKind, pairing: SlotPairing.FIXED }));
    const bracketSeats: BracketSeat[] = seats.map((seat, index) => ({
      seatId: String(index), slotId: SlotKind.ROUND_OF_32, seedGroupId: seat.group, seed: seat.seed, matchNumber: seat.matchNumber, startingSideNumber: seat.side, participantId: null, teamSetAt: null,
    }));
    const { matches, problems } = bracketFromSeats(slots, bracketSeats);
    expect(problems).toEqual([]);

    // Each of our matches as FIFA numbers it: the round of 32 by the migration's comments, each later
    // match by the FIFA match its two feeders' winners meet in.
    const fifaOf = new Map<string, number>(seats.map((seat) => [`${SlotKind.ROUND_OF_32}#${String(seat.matchNumber)}`, seat.fifaMatch]));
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
