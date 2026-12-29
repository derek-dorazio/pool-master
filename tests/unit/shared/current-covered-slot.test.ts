import { describe, expect, it } from '@jest/globals';
import { SeasonSlotStatus, currentCoveredSlot, latestLockedSlot } from '@poolmaster/shared/domain';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const at = (offsetHours: number) => new Date(NOW.getTime() + offsetHours * HOUR);

/** A covered slot with its lock (#3078): locked once its lock has passed, whatever its status or start says. */
function slot(seasonSlotId: string, locksAt: Date | null, status: SeasonSlotStatus = SeasonSlotStatus.SCHEDULED) {
  return { seasonSlotId, locksAt, status };
}

/** The slots with their play order, first given plays first. */
function played(...slots: ReturnType<typeof slot>[]) {
  return slots.map((each, playOrder) => ({ ...each, playOrder }));
}

describe('currentCoveredSlot — the slot a contest\'s pages open on', () => {
  it('opens on the first covered slot in play order whose lock has not passed', () => {
    const weeks = played(
      slot('s-14', at(-30 * 24), SeasonSlotStatus.COMPLETED),
      slot('s-15', at(-1)),
      slot('s-16', at(24)),
      slot('s-17', at(24 * 7)),
    );
    expect(currentCoveredSlot(weeks, NOW)?.seasonSlotId).toBe('s-16');
  });

  it('opens a bracket on its next round once its first has locked', () => {
    const rounds = played(slot('r64', at(-2), SeasonSlotStatus.IN_PROGRESS), slot('r32', at(48)), slot('s16', at(96)));
    expect(currentCoveredSlot(rounds, NOW)?.seasonSlotId).toBe('r32');
  });

  it('opens on the last covered slot once every one has locked', () => {
    expect(currentCoveredSlot(played(slot('s-14', at(-30 * 24)), slot('s-15', at(-1))), NOW)?.seasonSlotId).toBe('s-15');
  });

  it('counts a slot with no lock yet as not locked, though the slot before it has locked', () => {
    expect(currentCoveredSlot(played(slot('wild-card', at(-2), SeasonSlotStatus.IN_PROGRESS), slot('divisional', null)), NOW)?.seasonSlotId).toBe('divisional');
  });

  it('does not count a slot as locked while its lock is ahead, though the feed marks it under way (#3010, #3078)', () => {
    expect(currentCoveredSlot(played(slot('s-16', at(24), SeasonSlotStatus.IN_PROGRESS), slot('s-17', at(24 * 7))), NOW)?.seasonSlotId).toBe('s-16');
  });

  it('counts a slot as locked once its lock has passed, though its start is still ahead (#3078)', () => {
    expect(currentCoveredSlot(played(slot('s-16', at(-1), SeasonSlotStatus.SCHEDULED), slot('s-17', at(24 * 7))), NOW)?.seasonSlotId).toBe('s-17');
  });

  it('never opens on a cancelled slot, which is never the one being picked, but on the next one still to lock', () => {
    expect(currentCoveredSlot(played(slot('s-14', at(-30 * 24), SeasonSlotStatus.COMPLETED), slot('s-15', at(24), SeasonSlotStatus.CANCELLED), slot('s-16', at(24 * 3))), NOW)?.seasonSlotId).toBe('s-16');
  });

  it('reads the slots\' play order, not the order the list holds them in, for the slot still to lock and for the latest played', () => {
    const [s14, s15, s16, s17] = played(slot('s-14', at(-30 * 24)), slot('s-15', at(-1)), slot('s-16', at(24)), slot('s-17', at(24 * 7)));
    expect(currentCoveredSlot([s17, s16, s15, s14], NOW)?.seasonSlotId).toBe('s-16');
    expect(currentCoveredSlot([s15, s14], NOW)?.seasonSlotId).toBe('s-15');
  });

  it('answers no slot for a contest that covers none', () => {
    expect(currentCoveredSlot<ReturnType<typeof played>[number]>([], NOW)).toBeUndefined();
  });
});

describe('latestLockedSlot — the slot results are shown for', () => {
  it('is the last in play order whose lock has passed, passing over a cancelled one, whatever order the list holds', () => {
    const [s14, s15, s16, s17] = played(slot('s-14', at(-30 * 24)), slot('s-15', at(-1)), slot('s-16', at(-1), SeasonSlotStatus.CANCELLED), slot('s-17', at(24)));
    expect(latestLockedSlot([s17, s16, s15, s14], NOW)?.seasonSlotId).toBe('s-15');
  });

  it('is none before any slot has locked', () => {
    expect(latestLockedSlot(played(slot('s-16', at(1)), slot('s-17', null)), NOW)).toBeUndefined();
  });
});
