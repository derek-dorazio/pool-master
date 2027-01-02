import { expect } from '@jest/globals';
import { syncIntervalOf } from '@poolmaster/shared/domain';

describe('syncIntervalOf', () => {
  it('reads an interval in the unit it is set in, with its length in seconds, seconds winning where both are given', () => {
    expect(syncIntervalOf({ intervalMinutes: 90 })).toEqual({ unit: 'MINUTES', every: 90, everySeconds: 5400 });
    expect(syncIntervalOf({ intervalSeconds: 90 })).toEqual({ unit: 'SECONDS', every: 90, everySeconds: 90 });
    expect(syncIntervalOf({ intervalSeconds: 30, intervalMinutes: 5 })).toEqual({ unit: 'SECONDS', every: 30, everySeconds: 30 });
  });

  it('is a fault, not a guessed wait, for an interval that names neither unit', () => {
    expect(() => syncIntervalOf({})).toThrow('names neither minutes nor seconds');
  });
});
