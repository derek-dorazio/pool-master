import { expect } from '@jest/globals';
import { ContestEntryStatus, ContestType, SeasonSlotStatus, hasMissedCoveredSlot, isOutBeforeSlot } from '@poolmaster/shared/domain';
import { buildContest, buildCoveredSlot } from '../../factories';

const NOW = new Date('2026-10-10T12:00:00Z');
const LOCKED = new Date('2026-10-10T11:00:00Z');
const LATER = new Date('2026-10-10T13:00:00Z');

const slot = (contestSeasonSlotId: string, over: Parameters<typeof buildCoveredSlot>[0] = {}) => buildCoveredSlot({ contestSeasonSlotId, status: SeasonSlotStatus.SCHEDULED, locksAt: LOCKED, ...over });
const contestOf = (contestType: ContestType) => buildContest({ contestType, coveredSlots: [slot('week-1'), slot('week-2'), slot('week-3')] });
const survivor = contestOf(ContestType.SURVIVOR);
const NO_PICKS = { slots: [] };
const submittedOn = (contestSeasonSlotId: string) => ({ slots: [{ contestSeasonSlotId, status: ContestEntryStatus.SUBMITTED }] });

describe('hasMissedCoveredSlot', () => {
  it('says a slot was missed once it locked with nothing submitted on it, whatever the entry submitted elsewhere', () => {
    expect(hasMissedCoveredSlot(survivor, submittedOn('week-1'), slot('week-2'), null, NOW)).toBe(true);
  });

  it('says it was not missed when the entry submitted it', () => {
    expect(hasMissedCoveredSlot(survivor, submittedOn('week-2'), slot('week-2'), null, NOW)).toBe(false);
  });

  it.each([
    ['still open', { locksAt: LATER }],
    ['without a lock yet', { locksAt: null }],
    ['cancelled, whatever lock it had', { status: SeasonSlotStatus.CANCELLED }],
  ])('says a slot %s was not missed', (_state, over) => {
    expect(hasMissedCoveredSlot(survivor, NO_PICKS, slot('week-2', over), null, NOW)).toBe(false);
  });

  it('says an entry out in an earlier slot missed nothing after it, and did miss the slot that put it out', () => {
    expect(['week-2', 'week-3'].map((id) => hasMissedCoveredSlot(survivor, NO_PICKS, slot(id), 'week-2', NOW))).toEqual([true, false]);
  });

  it('says nothing was missed in a contest picked once, whose one window is not a slot\'s', () => {
    expect(hasMissedCoveredSlot(contestOf(ContestType.TIERED), NO_PICKS, slot('week-2'), null, NOW)).toBe(false);
  });
});

describe('isOutBeforeSlot', () => {
  it('has an entry out only after the slot that put it out, and never while it is in', () => {
    expect(['week-1', 'week-2', 'week-3'].map((id) => isOutBeforeSlot(survivor, 'week-2', id))).toEqual([false, false, true]);
    expect(isOutBeforeSlot(survivor, null, 'week-3')).toBe(false);
  });
});
