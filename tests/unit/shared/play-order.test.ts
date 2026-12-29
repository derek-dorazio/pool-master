/**
 * The one play order of a Season's slots (#2971 slice A): phase, then competition, then the slot
 * within its competition, then id. FROM_SLOT coverage, a contest's covered slots and the
 * championship year's last slots all read it.
 */
import { LeaguePhase, SlotKind, compareInPlayOrder, coveredSlotsInPlayOrder, type PlayOrderSlot } from '@poolmaster/shared/domain';

const slot = (overrides: Partial<PlayOrderSlot>): PlayOrderSlot => ({
  id: 'slot',
  competitionOrderIndex: 1,
  phase: LeaguePhase.REGULAR,
  key: 'WEEK_1',
  slotKind: SlotKind.WEEK,
  weekNumber: 1,
  startsAt: null,
  isTestData: false,
  ...overrides,
});

const ids = (slots: readonly PlayOrderSlot[]): string[] => [...slots].sort(compareInPlayOrder).map((item) => item.id);

describe('the one play order of Season slots', () => {
  it('puts the postseason after the regular season even when a postseason slot starts first', () => {
    const final = slot({ id: 'final', phase: LeaguePhase.POSTSEASON, key: 'FINAL', slotKind: SlotKind.FINAL, weekNumber: null, startsAt: new Date('2026-01-01') });
    const week = slot({ id: 'week-18', key: 'WEEK_18', weekNumber: 18, startsAt: new Date('2026-02-01') });
    expect(ids([final, week])).toEqual(['week-18', 'final']);
  });

  it('puts competitions of one phase in their order, then weeks by number', () => {
    const second = slot({ id: 'second-week-1', competitionOrderIndex: 2 });
    const week2 = slot({ id: 'first-week-2', key: 'WEEK_2', weekNumber: 2 });
    const week1 = slot({ id: 'first-week-1' });
    expect(ids([second, week2, week1])).toEqual(['first-week-1', 'first-week-2', 'second-week-1']);
  });

  it('puts tournaments of one competition by their start, whatever their keys', () => {
    const late = slot({ id: 'a-late', key: 'A', slotKind: SlotKind.TOURNAMENT, weekNumber: null, startsAt: new Date('2026-06-01') });
    const early = slot({ id: 'z-early', key: 'Z', slotKind: SlotKind.TOURNAMENT, weekNumber: null, startsAt: new Date('2026-04-01') });
    expect(ids([late, early])).toEqual(['z-early', 'a-late']);
  });

  it('puts test slots of a definition after its synced slot, by start, an unscheduled one last, then by id', () => {
    const synced = slot({ id: 'synced', startsAt: new Date('2026-09-10') });
    const unscheduled = slot({ id: 'test-a', isTestData: true });
    const later = slot({ id: 'test-b', isTestData: true, startsAt: new Date('2026-09-20') });
    const earlier = slot({ id: 'test-c', isTestData: true, startsAt: new Date('2026-09-15') });
    const twin = slot({ id: 'test-0', isTestData: true, startsAt: new Date('2026-09-15') });
    expect(ids([unscheduled, later, earlier, synced, twin])).toEqual(['synced', 'test-0', 'test-c', 'test-b', 'test-a']);
  });

  it('orders two slots alike in every place by id, so the order never rests on the order rows were read in', () => {
    expect(compareInPlayOrder(slot({ id: 'b' }), slot({ id: 'a' }))).toBeGreaterThan(0);
    expect(compareInPlayOrder(slot({ id: 'a' }), slot({ id: 'a' }))).toBe(0);
  });
});

describe('a contest\'s covered slots in play order', () => {
  it('keeps an event\'s slots together at the place of its first, and a slot no event plays at its own', () => {
    const covered = [
      { sportEventId: 'late', place: slot({ id: 'week-4', key: 'WEEK_4', weekNumber: 4 }) },
      { sportEventId: 'early', place: slot({ id: 'week-3', key: 'WEEK_3', weekNumber: 3 }) },
      { sportEventId: null, place: slot({ id: 'week-2', key: 'WEEK_2', weekNumber: 2 }) },
      { sportEventId: 'early', place: slot({ id: 'week-1' }) },
    ];
    expect(coveredSlotsInPlayOrder(covered, (row) => row).map(({ place }) => place.id)).toEqual(['week-1', 'week-3', 'week-2', 'week-4']);
  });
});
