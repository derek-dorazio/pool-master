/**
 * Which team a game pick means (#3843): `holderOf` is the one reader of a pick's two columns, a
 * field row or a play-in-fed seat, and `pickedTeamOf` the team a holder means now.
 */
import { expect } from '@jest/globals';
import { MatchSideOutcome, type SportEventRoundMatchResults, type SportEventRoundMatchSide, PickHolderKind } from '@poolmaster/shared/domain';
import { columnsOf, holderIdOf, holderOf, pickedSideOf, reachedByPickOutcomeOf, teamHolder, type PickHolder } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/pick-holder';
import { pickedTeamOf, type FedSeat } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/bracket-picks';

const SEAT: FedSeat = { seasonSeatId: 'seat-16', sportEventRoundMatchId: 'm1', sideNumber: 2, seed: 16, seedGroupId: null, candidateParticipantIds: ['howard', 'wagner'] };

/** The first-round game the seat is on: the 1 seed on side 1, and on side 2 whoever came through the seat, or no one yet. */
function bracket(cameThrough: string | null): Pick<SportEventRoundMatchResults, 'id' | 'sides'>[] {
  const side = (sideNumber: number, sportEventParticipantId: string | null): SportEventRoundMatchSide => ({
    id: `side-${String(sideNumber)}`, sideNumber, sportEventParticipantId, spread: null, outcome: MatchSideOutcome.PENDING, teamSetAt: null,
  });
  return [{ id: 'm1', sides: [side(1, 'row-houston'), side(2, cameThrough)] }];
}

describe('which team a game pick means', () => {
  it('reads a pick of a field row as that team, and means that team whatever the bracket holds', () => {
    const holder = holderOf({ sportEventParticipantId: 'row-houston', fedSeasonSeatId: null });

    expect(holder).toEqual({ kind: PickHolderKind.TEAM, participantId: 'row-houston' });
    expect(holderIdOf(holder)).toBe('row-houston');
    expect(pickedTeamOf(holder, bracket(null), [SEAT])).toBe('row-houston');
  });

  it('reads a pick of a fed seat as the seat, meaning the team that came through it once its play-in is played and no team while it is not', () => {
    const holder = holderOf({ sportEventParticipantId: null, fedSeasonSeatId: 'seat-16' });

    expect(holder).toEqual({ kind: PickHolderKind.FED_SEAT, seasonSeatId: 'seat-16' });
    expect(holderIdOf(holder)).toBe('seat-16');
    expect(pickedTeamOf(holder, bracket('row-howard'), [SEAT])).toBe('row-howard');
    expect(pickedTeamOf(holder, bracket(null), [SEAT])).toBeNull();
  });

  it('throws on a pick naming neither, which the database check never holds, rather than read it as no pick', () => {
    expect(() => holderOf({ sportEventParticipantId: null, fedSeasonSeatId: null })).toThrow('names neither a team nor a fed seat');
  });
});

describe('a holder and the two columns it is saved as', () => {
  it('writes a team as its field row with no seat, and a fed seat as its seat with no team, each read back as the same holder', () => {
    const team = teamHolder('row-houston');
    const seat: PickHolder = { kind: PickHolderKind.FED_SEAT, seasonSeatId: 'seat-16' };

    expect(columnsOf(team)).toEqual({ sportEventParticipantId: 'row-houston', fedSeasonSeatId: null });
    expect(columnsOf(seat)).toEqual({ sportEventParticipantId: null, fedSeasonSeatId: 'seat-16' });
    expect([holderOf(columnsOf(team)), holderOf(columnsOf(seat))]).toEqual([team, seat]);
  });
});

describe('the side of a game a pick is on', () => {
  const sides = [{ sideNumber: 1, pickHolder: teamHolder('row-houston') }, { sideNumber: 2, pickHolder: { kind: PickHolderKind.FED_SEAT, seasonSeatId: 'seat-16' } as PickHolder }];

  it('is the side holding what the pick names: a team pick its team\'s, a seat pick its seat\'s', () => {
    expect(pickedSideOf(sides, { sportEventParticipantId: 'row-houston', fedSeasonSeatId: null })?.sideNumber).toBe(1);
    expect(pickedSideOf(sides, { sportEventParticipantId: null, fedSeasonSeatId: 'seat-16' })?.sideNumber).toBe(2);
  });

  it('is neither side for a pick of a holder on neither, for a team pick whose id a seat shares, and on an open side', () => {
    expect(pickedSideOf(sides, { sportEventParticipantId: 'row-duke', fedSeasonSeatId: null })).toBeUndefined();
    expect(pickedSideOf(sides, { sportEventParticipantId: 'seat-16', fedSeasonSeatId: null })).toBeUndefined();
    expect(pickedSideOf([{ sideNumber: 1, pickHolder: null }], { sportEventParticipantId: 'row-houston', fedSeasonSeatId: null })).toBeUndefined();
  });
});

describe('how the pick that sent a holder on to a side stands', () => {
  const houston = teamHolder('row-houston');
  const seat: PickHolder = { kind: PickHolderKind.FED_SEAT, seasonSeatId: 'seat-16' };
  const reachedBy = reachedByPickOutcomeOf([
    { roundNumber: 1, holder: houston, outcome: 'CORRECT' },
    { roundNumber: 1, holder: seat, outcome: 'BUSTED' },
    { roundNumber: 2, holder: houston, outcome: null },
  ], [1, 2, 3]);

  it('is the outcome of the pick of that holder in the round before the side\'s game, a team\'s or a seat\'s', () => {
    expect(reachedBy(2, houston)).toBe('CORRECT');
    expect(reachedBy(2, seat)).toBe('BUSTED');
  });

  it('is null in a first round, on an open side, for a holder no pick of the round before names, and while that pick shows no outcome', () => {
    expect(reachedBy(1, houston)).toBeNull();
    expect(reachedBy(2, null)).toBeNull();
    expect(reachedBy(2, teamHolder('row-duke'))).toBeNull();
    expect(reachedBy(3, houston)).toBeNull();
    // Two rounds on, the first round's pick is not the one that put the holder there.
    expect(reachedBy(3, seat)).toBeNull();
  });

  it('reads the knockout round before, past a round that is not one of the bracket\'s (a third-place game), and is null for a game in no knockout round', () => {
    // Round 3 is the third-place game: the final, round 4, is reached by the semifinal picks of round 2.
    const withThirdPlace = reachedByPickOutcomeOf([
      { roundNumber: 2, holder: houston, outcome: 'CORRECT' },
      { roundNumber: 3, holder: teamHolder('row-duke'), outcome: 'BUSTED' },
      { roundNumber: 3, holder: houston, outcome: 'BUSTED' },
    ], [1, 2, 4]);

    expect(withThirdPlace(4, houston)).toBe('CORRECT');
    expect(withThirdPlace(4, teamHolder('row-duke'))).toBeNull();
    expect(withThirdPlace(3, houston)).toBeNull();
  });
});
