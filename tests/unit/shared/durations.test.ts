/** The units of time every rule counts in, checked against the clock's own arithmetic. */
import { expect } from '@jest/globals';
import { CUP_CROWNING_GRACE_MS, DAY_MS, HOUR_MS, MINUTE_MS } from '@poolmaster/shared/domain';

const at = (iso: string) => Date.parse(iso);

describe('the units of time', () => {
  it('are one minute, one hour and one 24-hour day in milliseconds', () => {
    expect(MINUTE_MS).toBe(at('2026-12-01T00:01:00Z') - at('2026-12-01T00:00:00Z'));
    expect(HOUR_MS).toBe(at('2026-12-01T01:00:00Z') - at('2026-12-01T00:00:00Z'));
    expect(DAY_MS).toBe(at('2026-12-02T00:00:00Z') - at('2026-12-01T00:00:00Z'));
  });

  it('give a finished cup two days for its contests to go final before it is flagged', () => {
    expect(CUP_CROWNING_GRACE_MS).toBe(at('2026-12-03T00:00:00Z') - at('2026-12-01T00:00:00Z'));
  });
});
