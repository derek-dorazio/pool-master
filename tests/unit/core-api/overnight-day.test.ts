/** The day an overnight league email counts in: US Eastern time, read from the one wall clock (#2638). */
import { easternDateOf, easternDayOf } from '../../../packages/core-api/src/modules/notifications/overnight-day';

const at = (iso: string) => new Date(iso);

describe('the overnight email day', () => {
  it('counts an instant in US Eastern time: 1 AM Eastern on the 7th is the 7th, and 11 PM Eastern on the 6th is the 6th though UTC has reached the 7th', () => {
    expect(easternDateOf(at('2026-12-07T06:00:00Z'))).toBe('2026-12-07');
    expect(easternDateOf(at('2026-12-07T04:00:00Z'))).toBe('2026-12-06');
  });

  it('gives no day before the hour has come in Eastern time, and the Eastern date once it has, following daylight saving', () => {
    // 07:59 UTC is 2:59 AM EST; 08:00 UTC is 3 AM EST.
    expect(easternDayOf(at('2026-12-07T07:59:00Z'), 3)).toBeNull();
    expect(easternDayOf(at('2026-12-07T08:00:00Z'), 3)).toBe('2026-12-07');
    // In July, 3 AM EDT is 07:00 UTC.
    expect(easternDayOf(at('2026-07-13T07:00:00Z'), 3)).toBe('2026-07-13');
  });
});
