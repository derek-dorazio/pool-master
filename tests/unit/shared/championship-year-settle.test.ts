import { championshipYearSettlesAt } from '@poolmaster/shared/domain';

const at = (iso: string) => new Date(iso);

describe('championshipYearSettlesAt (#2666)', () => {
  it('settles at the latest slot end plus that Season\'s provider stat correction hours', () => {
    expect(championshipYearSettlesAt([
      { slotCount: 18, datedSlotCount: 18, latestEndsAt: at('2027-02-14T04:00:00Z'), statCorrectionHours: 48 },
      { slotCount: 20, datedSlotCount: 20, latestEndsAt: at('2027-01-20T04:00:00Z'), statCorrectionHours: 48 },
    ])).toEqual(at('2027-02-16T04:00:00Z'));
  });

  it('takes the later sum when a Season with an earlier end has a longer correction window', () => {
    expect(championshipYearSettlesAt([
      { slotCount: 1, datedSlotCount: 1, latestEndsAt: at('2027-01-10T00:00:00Z'), statCorrectionHours: 24 },
      { slotCount: 1, datedSlotCount: 1, latestEndsAt: at('2027-01-09T00:00:00Z'), statCorrectionHours: 72 },
    ])).toEqual(at('2027-01-12T00:00:00Z'));
  });

  it('keeps the year open while any real slot has no end date', () => {
    expect(championshipYearSettlesAt([
      { slotCount: 18, datedSlotCount: 18, latestEndsAt: at('2027-02-14T04:00:00Z'), statCorrectionHours: 48 },
      { slotCount: 5, datedSlotCount: 4, latestEndsAt: at('2027-01-01T00:00:00Z'), statCorrectionHours: 48 },
    ])).toBeNull();
  });

  it('ignores a Season with no real slots, and has no date for a year with none', () => {
    expect(championshipYearSettlesAt([
      { slotCount: 0, datedSlotCount: 0, latestEndsAt: null, statCorrectionHours: 48 },
      { slotCount: 2, datedSlotCount: 2, latestEndsAt: at('2026-12-01T00:00:00Z'), statCorrectionHours: 0 },
    ])).toEqual(at('2026-12-01T00:00:00Z'));
    expect(championshipYearSettlesAt([{ slotCount: 0, datedSlotCount: 0, latestEndsAt: null, statCorrectionHours: 48 }])).toBeNull();
    expect(championshipYearSettlesAt([])).toBeNull();
  });

  it('keeps the year open for a Season that counts every slot dated but holds no latest end', () => {
    expect(championshipYearSettlesAt([
      { slotCount: 2, datedSlotCount: 2, latestEndsAt: null, statCorrectionHours: 48 },
    ])).toBeNull();
  });
});
