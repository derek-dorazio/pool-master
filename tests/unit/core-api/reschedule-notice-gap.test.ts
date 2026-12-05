import { describe, expect, it, jest } from '@jest/globals';
import { ContestEventChangeKind } from '@poolmaster/shared/domain';
import { RescheduleNoticeGap } from '../../../packages/core-api/src/modules/events/reschedule-notice-gap';

const NOW = new Date('2027-03-01T12:00:00.000Z');

function gap(rescheduleNoticeGapHours: number) {
  const findEventsToldOfChangeSince = jest.fn(async (_query: { sportEventIds: readonly string[]; eventChangeKind: ContestEventChangeKind; since: Date }) => new Set(['event-1']));
  const findLastToldStarts = jest.fn(async (_sportEventIds: readonly string[]) => new Map([['event-1', NOW]]));
  const config = { rescheduleNoticeGapHours };
  return { findEventsToldOfChangeSince, findLastToldStarts, config, notices: new RescheduleNoticeGap({ messages: { findEventsToldOfChangeSince, findLastToldStarts }, readConfig: () => config, now: () => NOW }) };
}

describe('RescheduleNoticeGap (#1735)', () => {
  it('asks the outbox for moves told since the email settings\' gap before now, reading the setting on every call', async () => {
    const { findEventsToldOfChangeSince, config, notices } = gap(24);

    await expect(notices.toldRecently(['event-1', 'event-2'])).resolves.toEqual(new Set(['event-1']));
    config.rescheduleNoticeGapHours = 6;
    await notices.toldRecently(['event-1']);

    expect(findEventsToldOfChangeSince.mock.calls.map(([query]) => [query.sportEventIds, query.eventChangeKind, query.since.toISOString()])).toEqual([
      [['event-1', 'event-2'], ContestEventChangeKind.RESCHEDULED, '2027-02-28T12:00:00.000Z'],
      [['event-1'], ContestEventChangeKind.RESCHEDULED, '2027-03-01T06:00:00.000Z'],
    ]);
  });

  it('reads the start each event was last told it moved to from the outbox, whatever the gap', async () => {
    const { findLastToldStarts, notices } = gap(24);

    await expect(notices.lastToldStarts(['event-1', 'event-2'])).resolves.toEqual(new Map([['event-1', NOW]]));
    expect(findLastToldStarts).toHaveBeenCalledWith(['event-1', 'event-2']);
  });

  it('reads nothing when no event\'s start moved', async () => {
    const { findEventsToldOfChangeSince, notices } = gap(24);

    await expect(notices.toldRecently([])).resolves.toEqual(new Set());
    expect(findEventsToldOfChangeSince).not.toHaveBeenCalled();
  });
});
