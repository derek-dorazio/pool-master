import { MatchStatus, chooseSlotTiebreakerGame, hasTiebreakerGameStarted, slotTiebreakerCandidates, SlotPollStatus, type SlotTiebreakerCandidate } from '@poolmaster/shared/domain';

const game = (id: string, scheduledDate: string | null, overrides: Partial<SlotTiebreakerCandidate> = {}): SlotTiebreakerCandidate => ({
  id,
  scheduledDate: scheduledDate === null ? null : new Date(scheduledDate),
  roundNumber: 1,
  status: MatchStatus.SCHEDULED,
  moved: false,
  ...overrides,
});

describe('chooseSlotTiebreakerGame', () => {
  it('picks the game with the latest scheduled start, wherever it sits in the list', () => {
    const late = game('b0000000-0000-4000-8000-000000000002', '2027-01-10T21:25:00Z');
    expect(chooseSlotTiebreakerGame([
      game('a0000000-0000-4000-8000-000000000001', '2027-01-10T18:00:00Z'),
      late,
      game('c0000000-0000-4000-8000-000000000003', '2027-01-10T13:00:00Z'),
    ])).toBe(late);
  });

  it('breaks a tie on the latest start by the lower Game id, not by list order', () => {
    const lower = game('a0000000-0000-4000-8000-000000000001', '2027-01-10T21:25:00Z');
    expect(chooseSlotTiebreakerGame([
      game('f0000000-0000-4000-8000-000000000009', '2027-01-10T21:25:00Z'),
      lower,
    ])).toBe(lower);
  });

  it('never picks a cancelled game or a game moved to another slot, and ranks a game with no start yet after every scheduled one', () => {
    const kept = game('d0000000-0000-4000-8000-000000000004', '2027-01-10T13:00:00Z');
    expect(chooseSlotTiebreakerGame([
      game('a0000000-0000-4000-8000-000000000001', '2027-01-11T01:00:00Z', { status: MatchStatus.CANCELLED }),
      game('b0000000-0000-4000-8000-000000000002', '2027-01-11T02:00:00Z', { moved: true }),
      game('c0000000-0000-4000-8000-000000000003', null),
      kept,
    ])).toBe(kept);
  });

  it('names a bracket\'s unscheduled final when no game of the slot has a start: the later round first, whatever the ids', () => {
    const final = game('f0000000-0000-4000-8000-000000000009', null, { roundNumber: 3 });
    expect(chooseSlotTiebreakerGame([
      game('a0000000-0000-4000-8000-000000000001', null, { roundNumber: 1 }),
      game('b0000000-0000-4000-8000-000000000002', null, { roundNumber: 2 }),
      final,
    ])).toBe(final);
  });

  it('breaks a tie between unscheduled games of the same round by the lower Game id', () => {
    const lower = game('a0000000-0000-4000-8000-000000000001', null);
    expect(chooseSlotTiebreakerGame([game('c0000000-0000-4000-8000-000000000003', null), lower])).toBe(lower);
  });

  it('is null for a slot with no game that can be one', () => {
    expect(chooseSlotTiebreakerGame([game('a0000000-0000-4000-8000-000000000001', null, { status: MatchStatus.CANCELLED })])).toBeNull();
    expect(chooseSlotTiebreakerGame([])).toBeNull();
  });

  it('ranks a scheduled game ahead of one with no start yet, whichever of the two is listed first', () => {
    const scheduled = game('b0000000-0000-4000-8000-000000000002', '2027-01-10T13:00:00Z');
    const unscheduled = game('a0000000-0000-4000-8000-000000000001', null, { roundNumber: 4 });
    expect(chooseSlotTiebreakerGame([unscheduled, scheduled])).toBe(scheduled);
    expect(chooseSlotTiebreakerGame([scheduled, unscheduled])).toBe(scheduled);
  });

  it('breaks a tie on the same start by the lower Game id even where the other game plays a later round', () => {
    const lower = game('a0000000-0000-4000-8000-000000000001', '2027-01-10T21:25:00Z', { roundNumber: 1 });
    expect(chooseSlotTiebreakerGame([lower, game('b0000000-0000-4000-8000-000000000002', '2027-01-10T21:25:00Z', { roundNumber: 2 })])).toBe(lower);
  });

  it('keeps the lower Game id on a tied start when it is listed first, so a later game of the tie does not replace it', () => {
    const lower = game('a0000000-0000-4000-8000-000000000001', '2027-01-10T21:25:00Z');
    expect(chooseSlotTiebreakerGame([lower, game('f0000000-0000-4000-8000-000000000009', '2027-01-10T21:25:00Z')])).toBe(lower);
  });
});

describe('hasTiebreakerGameStarted', () => {
  const now = new Date('2027-01-10T20:00:00Z');

  it('is false for a scheduled game whose start is still ahead', () => {
    expect(hasTiebreakerGameStarted(game('a', '2027-01-10T21:25:00Z'), now)).toBe(false);
  });

  it('is true once its start has passed, even before the feed says it is under way', () => {
    expect(hasTiebreakerGameStarted(game('a', '2027-01-10T19:00:00Z'), now)).toBe(true);
  });

  it('is true for a game under way or played, whatever its start says', () => {
    expect(hasTiebreakerGameStarted(game('a', '2027-01-10T21:25:00Z', { status: MatchStatus.IN_PROGRESS }), now)).toBe(true);
    expect(hasTiebreakerGameStarted(game('a', null, { status: MatchStatus.COMPLETED }), now)).toBe(true);
  });

  it('is false for a game with no start yet that has not been played', () => {
    expect(hasTiebreakerGameStarted(game('a', null), now)).toBe(false);
  });

  it('is true at the very moment of its scheduled start', () => {
    expect(hasTiebreakerGameStarted(game('a', '2027-01-10T20:00:00Z'), now)).toBe(true);
  });

  it('is true for a postponed game whose first start has passed, until its new start is written, and false once it is', () => {
    expect(hasTiebreakerGameStarted(game('a', '2027-01-10T19:00:00Z', { status: MatchStatus.POSTPONED }), now)).toBe(true);
    expect(hasTiebreakerGameStarted(game('a', '2027-01-12T01:15:00Z', { status: MatchStatus.POSTPONED }), now)).toBe(false);
  });
});

describe('slotTiebreakerCandidates', () => {
  const NOW = new Date('2027-09-15T12:00:00.000Z');
  const ranked = { id: 'ranked', ranked: true, scheduledDate: new Date('2027-09-18T16:00:00.000Z') };
  const unranked = { id: 'unranked', ranked: false, scheduledDate: new Date('2027-09-19T00:00:00.000Z') };

  it('offers every game of a slot that takes no poll', () => {
    expect(slotTiebreakerCandidates(SlotPollStatus.NOT_POLLED, [ranked, unranked], NOW)).toEqual([ranked, unranked]);
  });

  it('offers no game while a polled week waits for its poll, so the choice is not made and then switched', () => {
    expect(slotTiebreakerCandidates(SlotPollStatus.AWAITED, [ranked, unranked], NOW)).toEqual([]);
  });

  it('offers every game once a missing poll is within the poll-missing lead of the week\'s first game, so a contest picking every game keeps its tiebreaker', () => {
    // The poll-missing lead is a day before the first game.
    const leadBefore = new Date('2027-09-17T16:00:00.000Z');
    expect(slotTiebreakerCandidates(SlotPollStatus.AWAITED, [ranked, unranked], new Date(leadBefore.getTime() - 60_000))).toEqual([]);
    expect(slotTiebreakerCandidates(SlotPollStatus.AWAITED, [ranked, unranked], leadBefore)).toEqual([ranked, unranked]);
    expect(slotTiebreakerCandidates(SlotPollStatus.AWAITED, [{ ...ranked, scheduledDate: null }], leadBefore)).toEqual([]);
  });

  it('counts the poll-missing lead from the week\'s earliest start, wherever that game is listed and past games with no start', () => {
    const noStart = { id: 'no-start', ranked: false, scheduledDate: null };
    const earliest = { id: 'earliest', ranked: false, scheduledDate: new Date('2027-09-18T16:00:00.000Z') };
    const later = { id: 'later', ranked: true, scheduledDate: new Date('2027-09-20T16:00:00.000Z') };
    // A day before the earliest start, the wait is over; it would not be, a day before the later one.
    expect(slotTiebreakerCandidates(SlotPollStatus.AWAITED, [later, earliest, noStart], new Date('2027-09-17T16:00:00.000Z'))).toEqual([later, earliest, noStart]);
    expect(slotTiebreakerCandidates(SlotPollStatus.AWAITED, [noStart, earliest, later], new Date('2027-09-17T16:00:00.000Z'))).toEqual([noStart, earliest, later]);
  });

  it('offers only games with a ranked team once the week\'s poll is set', () => {
    expect(slotTiebreakerCandidates(SlotPollStatus.SET, [ranked, unranked], NOW)).toEqual([ranked]);
  });
});
