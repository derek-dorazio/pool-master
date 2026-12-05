import { describe, expect, it, jest } from '@jest/globals';
import { RescheduleNoticeGap } from '../../../packages/core-api/src/modules/events/reschedule-notice-gap';

const NOW = new Date('2027-03-01T12:00:00.000Z');

function gap(rescheduleNoticeGapHours: number) {
  const findEventsToldOfMoveSince = jest.fn(async (_query: { sportEventIds: readonly string[]; since: Date }) => new Set(['event-1']));
  const findLastToldStarts = jest.fn(async (_sportEventIds: readonly string[]) => new Map([['event-1', NOW]]));
  const config = { rescheduleNoticeGapHours };
  return { findEventsToldOfMoveSince, findLastToldStarts, config, notices: new RescheduleNoticeGap({ messages: { findEventsToldOfMoveSince, findLastToldStarts }, readConfig: () => config, now: () => NOW }) };
}

describe('RescheduleNoticeGap (#1735)', () => {
  it('asks the outbox for moves told since the email settings\' gap before now, reading the setting on every call', async () => {
    const { findEventsToldOfMoveSince, config, notices } = gap(24);

    await expect(notices.toldRecently(['event-1', 'event-2'])).resolves.toEqual(new Set(['event-1']));
    config.rescheduleNoticeGapHours = 6;
    await notices.toldRecently(['event-1']);

    expect(findEventsToldOfMoveSince.mock.calls.map(([query]) => [query.sportEventIds, query.since.toISOString()])).toEqual([
      [['event-1', 'event-2'], '2027-02-28T12:00:00.000Z'],
      [['event-1'], '2027-03-01T06:00:00.000Z'],
    ]);
  });

  it('reads the start each event was last told it moved to from the outbox, whatever the gap', async () => {
    const { findLastToldStarts, notices } = gap(24);

    await expect(notices.lastToldStarts(['event-1', 'event-2'])).resolves.toEqual(new Map([['event-1', NOW]]));
    expect(findLastToldStarts).toHaveBeenCalledWith(['event-1', 'event-2']);
  });

  it('reads nothing when no event\'s start moved', async () => {
    const { findEventsToldOfMoveSince, notices } = gap(24);

    await expect(notices.toldRecently([])).resolves.toEqual(new Set());
    expect(findEventsToldOfMoveSince).not.toHaveBeenCalled();
  });
});
