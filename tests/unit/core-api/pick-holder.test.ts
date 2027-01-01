/**
 * Which team a game pick means (#3843): `holderOf` is the one reader of a pick's two columns, a
 * field row or a play-in-fed seat, and `pickedTeamOf` the team a holder means now.
 */
import { expect } from '@jest/globals';
import { MatchSideOutcome, type SportEventRoundMatchResults, type SportEventRoundMatchSide, PickHolderKind } from '@poolmaster/shared/domain';
import { holderIdOf, holderOf } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/pick-holder';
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
