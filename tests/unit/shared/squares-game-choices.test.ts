/**
 * The order the Games a squares contest can be played on are offered in (#711, #2050). Which Games
 * those are is the database's check, tested with the match repository.
 */
import { expect } from '@jest/globals';
import { inSquaresChoiceOrder, SlotKind, type SquaresGameChoice } from '@poolmaster/shared/domain';
import { legacyMatch } from '../../support/match-sides';
import { roundSlot } from '../../support/round-slots';

const SEMIFINAL = roundSlot(SlotKind.SEMIFINAL);
const FINAL = roundSlot(SlotKind.FINAL);

/** Each Game of the matches as a choice. */
const choicesOf = (matches: ReturnType<typeof legacyMatch>[]): SquaresGameChoice[] => matches.flatMap(({ games, ...match }) => games.map((game) => ({ game, match })));
const idsOf = (choices: readonly SquaresGameChoice[]) => inSquaresChoiceOrder(choices).map(({ game }) => game.id);

describe('inSquaresChoiceOrder', () => {
  it('puts the final\'s Games first, though it is played last, then the soonest to lock, then by match number', () => {
    const matches = [
      legacyMatch({ id: 'late-semi', slot: SEMIFINAL, matchNumber: 13, scheduledDate: new Date('2099-01-26T00:00:00.000Z') }),
      legacyMatch({ id: 'same-time-semi', slot: SEMIFINAL, matchNumber: 12, scheduledDate: new Date('2099-01-25T20:00:00.000Z') }),
      legacyMatch({ id: 'early-semi', slot: SEMIFINAL, matchNumber: 11, scheduledDate: new Date('2099-01-25T20:00:00.000Z') }),
      legacyMatch({ id: 'final', slot: FINAL, roundNumber: 2, scheduledDate: new Date('2099-02-07T23:30:00.000Z') }),
    ];

    expect(idsOf(choicesOf(matches))).toEqual(['final-g1', 'early-semi-g1', 'same-time-semi-g1', 'late-semi-g1']);
  });

  it('puts a series\' Games locking together in game order', () => {
    const [choice] = choicesOf([legacyMatch({ id: 'finals', slot: FINAL, scheduledDate: new Date('2099-06-01T00:30:00.000Z') })]);
    const gameOf = (gameNumber: number) => ({ ...choice, game: { ...choice.game, id: `finals-g${String(gameNumber)}`, gameNumber } });

    expect(idsOf([gameOf(3), gameOf(1), gameOf(2)])).toEqual(['finals-g1', 'finals-g2', 'finals-g3']);
  });
});
