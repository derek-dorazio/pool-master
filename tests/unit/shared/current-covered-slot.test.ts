import { describe, expect, it } from '@jest/globals';
import { SeasonSlotStatus, SportEventStatus, currentCoveredSlot } from '@poolmaster/shared/domain';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const at = (offsetHours: number) => new Date(NOW.getTime() + offsetHours * HOUR);

function event(startOffsetHours: number, status: SportEventStatus = SportEventStatus.SCHEDULED) {
  return { status, startDate: at(startOffsetHours) };
}

/** A synced covered slot: started by its status, or once its first game's start has passed. */
function slot(seasonSlotId: string, sportEventId: string | null, startsAt: Date | null, status: SeasonSlotStatus = SeasonSlotStatus.SCHEDULED) {
  return { seasonSlotId, sportEventId, startsAt, status, isTestData: false };
}

/** A test slot, which goes by its event's timing. */
function testSlot(seasonSlotId: string, sportEventId: string) {
  return { seasonSlotId, sportEventId, startsAt: null, status: SeasonSlotStatus.SCHEDULED, isTestData: true };
}

const events = new Map([
  ['week-14', event(-30 * 24, SportEventStatus.COMPLETED)],
  ['week-15', event(-1)], // start time passed, status not yet moved on
  ['week-16', event(24)],
  ['week-17', event(24 * 7)],
  ['bracket', event(-2, SportEventStatus.IN_PROGRESS)],
]);

describe('currentCoveredSlot — the slot a contest\'s pages open on', () => {
  it('opens on the first covered slot in play order that has not started', () => {
    const weeks = [
      slot('s-14', 'week-14', at(-30 * 24), SeasonSlotStatus.COMPLETED),
      slot('s-15', 'week-15', at(-1)),
      slot('s-16', 'week-16', at(24)),
      slot('s-17', 'week-17', at(24 * 7)),
    ];
    expect(currentCoveredSlot(weeks, events, NOW)?.seasonSlotId).toBe('s-16');
  });

  it('opens a bracket on its next round once its first is played, though both share one event', () => {
    const rounds = [slot('r64', 'bracket', at(-2), SeasonSlotStatus.IN_PROGRESS), slot('r32', 'bracket', at(48)), slot('s16', 'bracket', at(96))];
    expect(currentCoveredSlot(rounds, events, NOW)?.seasonSlotId).toBe('r32');
  });

  it('opens on the last covered slot once every one has started', () => {
    expect(currentCoveredSlot([slot('s-14', 'week-14', at(-30 * 24)), slot('s-15', 'week-15', at(-1))], events, NOW)?.seasonSlotId).toBe('s-15');
  });

  it('counts a synced slot with no start placed yet as not started, though its event has started, as the one slot-started rule says', () => {
    expect(currentCoveredSlot([slot('wild-card', 'bracket', at(-2), SeasonSlotStatus.IN_PROGRESS), slot('divisional', 'bracket', null)], events, NOW)?.seasonSlotId).toBe('divisional');
  });

  it('does not count a synced slot as started while its posted start is ahead, though the feed marks it under way (#3010)', () => {
    expect(currentCoveredSlot([slot('s-16', 'week-16', at(24), SeasonSlotStatus.IN_PROGRESS), slot('s-17', 'week-17', at(24 * 7))], events, NOW)?.seasonSlotId).toBe('s-16');
  });

  it('never counts as started a slot no event plays yet', () => {
    expect(currentCoveredSlot([slot('s-none', null, at(-5)), slot('s-17', 'week-17', at(24 * 7))], events, NOW)?.seasonSlotId).toBe('s-none');
  });

  it('goes by its event\'s timing for a test slot', () => {
    expect(currentCoveredSlot([testSlot('t-15', 'week-15'), testSlot('t-16', 'week-16')], events, NOW)?.seasonSlotId).toBe('t-16');
  });

  it('never opens on a cancelled slot, which is never the one being picked, but on the next one still to start', () => {
    expect(currentCoveredSlot([slot('s-14', 'week-14', at(-30 * 24), SeasonSlotStatus.COMPLETED), slot('s-15', 'week-15', at(24), SeasonSlotStatus.CANCELLED), slot('s-16', 'week-16', at(24 * 3))], events, NOW)?.seasonSlotId).toBe('s-16');
  });

  it('answers no slot for a contest that covers none', () => {
    expect(currentCoveredSlot<ReturnType<typeof slot>>([], events, NOW)).toBeUndefined();
  });
});
