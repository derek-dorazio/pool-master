/**
 * A stored play-in link row read as the bracket reads it (10h.2f.2), and a field row given its
 * seat's seed: the pure halves of the bracket seat reads.
 */
import { expect } from '@jest/globals';
import { PlayInLinkTargetKind, PlayInOutcome } from '@poolmaster/shared/domain';
import { toPlayInLink } from '../../../packages/core-api/src/adapters/prisma-bracket-seat-repository';
import { seededBySeat } from '../../../packages/core-api/src/adapters/seat-seeds';

describe('toPlayInLink', () => {
  const row = { seasonSlotId: 'play-in', matchNumber: 1, outcome: PlayInOutcome.WINNER, toSeasonSeatId: null, toMatchNumber: null, toSideNumber: null };

  it('reads a row naming a seat as a link to that seat', () => {
    expect(toPlayInLink({ ...row, toSeasonSeatId: 'seat-16' })).toEqual({ slotId: 'play-in', matchNumber: 1, outcome: PlayInOutcome.WINNER, target: { kind: PlayInLinkTargetKind.SEAT, seatId: 'seat-16' } });
  });

  it('reads a row naming a match and side as a link to that side', () => {
    expect(toPlayInLink({ ...row, outcome: PlayInOutcome.LOSER, toMatchNumber: 3, toSideNumber: 2 }).target).toEqual({ kind: PlayInLinkTargetKind.SIDE, matchNumber: 3, sideNumber: 2 });
  });
});

describe('seededBySeat', () => {
  const fieldRow = { sportEventId: 'event-1', participantId: 'team-a', seedNumber: 7 };

  it('gives a seated event\'s field row its seat\'s seed, and no seed to a team on no seat', () => {
    const seeds = new Map([['event-1', new Map([['team-a', 2]])]]);

    expect(seededBySeat(fieldRow, seeds)).toEqual({ ...fieldRow, seedNumber: 2 });
    expect(seededBySeat({ ...fieldRow, participantId: 'team-b' }, seeds)).toEqual({ ...fieldRow, participantId: 'team-b', seedNumber: null });
  });

  it('leaves an unseated event\'s field row with its own seed', () => {
    expect(seededBySeat(fieldRow, new Map())).toBe(fieldRow);
  });
});
