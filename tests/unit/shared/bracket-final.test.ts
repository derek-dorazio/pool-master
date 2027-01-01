/**
 * Where a bracket's final is (#2006): the round of its FINAL slot, or, in an event played in one
 * slot with no FINAL kind, the round where its links end, or, with no links (a fed draw, #3722),
 * the last of the event's own rounds. Never the last round its games reach.
 */
import { expect } from '@jest/globals';
import { bracketFinal, finalRoundNumbers, isChampionPickOut, PickOutcome, SlotKind, type FinalCandidate } from '@poolmaster/shared/domain';
import { slotOfRound } from '../../support/round-slots';

function game(roundNumber: number, seasonSlotId: string, slotKind: SlotKind, advances: boolean): FinalCandidate {
  return { roundNumber, slot: { seasonSlotId, slotKind }, advances };
}

describe('finalRoundNumbers', () => {
  it('finds the final in the FINAL slot\'s round, even when a third-place game is played in a later round', () => {
    const games = [
      game(1, 'sf', SlotKind.SEMIFINAL, true), game(1, 'sf', SlotKind.SEMIFINAL, true),
      game(2, 'final', SlotKind.FINAL, false),
      game(3, 'third', SlotKind.THIRD_PLACE, false),
    ];

    expect(finalRoundNumbers(games, null)).toEqual(new Set([2]));
  });

  it('finds a one-slot bracket\'s final where its links end, the one game whose winner goes nowhere (a tennis Slam)', () => {
    const slam = (roundNumber: number, advances: boolean) => game(roundNumber, 'us-open', SlotKind.TOURNAMENT, advances);

    expect(finalRoundNumbers([slam(1, true), slam(1, true), slam(2, false)], null)).toEqual(new Set([2]));
  });

  it('finds no final for games that form no bracket: a week of unlinked games, or a one-slot bracket whose links end in two games', () => {
    expect(finalRoundNumbers([game(1, 'w1', SlotKind.WEEK, false), game(1, 'w1', SlotKind.WEEK, false)], null)).toEqual(new Set());
    const split = [game(1, 't', SlotKind.TOURNAMENT, true), game(2, 't', SlotKind.TOURNAMENT, false), game(2, 't', SlotKind.TOURNAMENT, false)];
    expect(finalRoundNumbers(split, null)).toEqual(new Set());
  });

  it('finds no final in the last round of a bracket of several slots that has no FINAL slot: the last round by number is not the final', () => {
    expect(finalRoundNumbers([game(1, 'r16', SlotKind.ROUND_OF_16, true), game(2, 'qf', SlotKind.QUARTERFINAL, false)], null)).toEqual(new Set());
  });

  it('finds a fed draw\'s final in the last of the event\'s own rounds when no link joins its games (#3722), and none while the round count is unknown or the event plays one round', () => {
    const draw = (roundNumber: number) => game(roundNumber, 'us-open', SlotKind.TOURNAMENT, false);
    const placedThroughRound3 = [draw(1), draw(1), draw(2), draw(3)];

    // Never the last round its games reach: round 3 is placed, and the event plays 7.
    expect(finalRoundNumbers(placedThroughRound3, 7)).toEqual(new Set([7]));
    expect(finalRoundNumbers(placedThroughRound3, null)).toEqual(new Set());
    // A one-round slate (bowl games) has no final of its own.
    expect(finalRoundNumbers([draw(1), draw(1)], 1)).toEqual(new Set());
  });
});

describe('bracketFinal', () => {
  const match = (id: string, roundNumber: number, slotKind: SlotKind, advancesToMatchId: string | null) => ({
    id, roundNumber, slot: { ...slotOfRound(roundNumber), seasonSlotId: slotKind, slotKind }, advancesToMatchId,
  });
  const semis = [match('sf-1', 1, SlotKind.SEMIFINAL, 'final'), match('sf-2', 1, SlotKind.SEMIFINAL, 'final')];

  it('answers the one game of the final\'s round, not the third-place game after it', () => {
    expect(bracketFinal([...semis, match('final', 2, SlotKind.FINAL, null), match('third', 3, SlotKind.THIRD_PLACE, null)])?.id).toBe('final');
  });

  it('answers none while the final is not on the schedule', () => {
    expect(bracketFinal(semis)).toBeNull();
  });
});

describe('isChampionPickOut', () => {
  it.each<[PickOutcome | null, boolean]>([
    [PickOutcome.BUSTED, true], [PickOutcome.PENDING, false], [PickOutcome.CORRECT, false], [null, false],
  ])('for a pick of the final whose outcome is %s answers %s: out only once it can no longer come true', (outcome, out) => {
    expect(isChampionPickOut({ outcome })).toBe(out);
  });
});
