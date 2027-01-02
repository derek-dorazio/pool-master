import { markSlotsAfterEnd, slotsPlayed } from '@poolmaster/shared/domain';

const SLOTS = [{ contestSeasonSlotId: 'week-1' }, { contestSeasonSlotId: 'week-2' }, { contestSeasonSlotId: 'week-3' }];
const playedIds = (endedEarlyOnSlotId: string | null) => slotsPlayed(markSlotsAfterEnd(SLOTS, endedEarlyOnSlotId)).map((slot) => slot.contestSeasonSlotId);

describe('the slots a contest plays (#4625)', () => {
  it('are its whole coverage while it has not ended early, and those up to and including the one it ended on once it has', () => {
    expect(playedIds(null)).toEqual(['week-1', 'week-2', 'week-3']);
    expect(playedIds('week-2')).toEqual(['week-1', 'week-2']);
    expect(playedIds('week-3')).toEqual(['week-1', 'week-2', 'week-3']);
  });

  it('marks the slots after the end and keeps them in the coverage', () => {
    expect(markSlotsAfterEnd(SLOTS, 'week-1').map((slot) => slot.isAfterEnd)).toEqual([false, true, true]);
  });

  it('refuses an end on a slot the contest does not cover, rather than play none or all of it', () => {
    expect(() => markSlotsAfterEnd(SLOTS, 'another-contests-week')).toThrow('The contest ended on slot another-contests-week, which it does not cover.');
  });
});
