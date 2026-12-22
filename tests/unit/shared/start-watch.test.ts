/**
 * Unit tests: when a start is missing or late (#3064, epic #3063). The provider findings check
 * applies these rules to every league alike.
 */

import { expect } from '@jest/globals';
import {
  isNextGameToPlay,
  MatchStatus,
  OVERDUE_AFTER_MS,
  SeasonSlotStatus,
  slotGamesNotPlacedHolds,
  slotStartDueAt,
  startWatchHorizonEnd,
  type SlotWithoutStartFacts,
} from '@poolmaster/shared/domain';

const NOW = new Date('2026-12-10T18:00:00.000Z');
const HOUR_MS = 60 * 60 * 1000;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);
/** The next-start grace and the watch horizon (#3063): a day, and two. */
const NEXT_START_GRACE_MS = 24 * HOUR_MS;
const START_WATCH_HORIZON_MS = 48 * HOUR_MS;
type EarlierSlot = SlotWithoutStartFacts['coveringContests'][number]['earlierSlots'][number];

const completed = (endedAgoMs: number): EarlierSlot => ({ status: SeasonSlotStatus.COMPLETED, startsAt: at(-endedAgoMs - HOUR_MS), endsAt: at(-endedAgoMs) });
const inPlay = (): EarlierSlot => ({ status: SeasonSlotStatus.IN_PROGRESS, startsAt: at(-HOUR_MS), endsAt: at(HOUR_MS * 72) });
const undated = (): EarlierSlot => ({ status: SeasonSlotStatus.SCHEDULED, startsAt: null, endsAt: null });

describe('slotStartDueAt', () => {
  it('is the watch horizon before a start that came as a day only, so a missing time is flagged two days ahead even for a contest\'s first slot', () => {
    const day = at(5 * 24 * HOUR_MS);

    expect(slotStartDueAt({ dayOnlyStart: day, windowStartsAt: null, coveringContests: [{ earlierSlots: [] }] })).toEqual(new Date(day.getTime() - START_WATCH_HORIZON_MS));
  });

  it('takes the earlier of a day-only start\'s horizon and the slot\'s window start', () => {
    const day = at(5 * 24 * HOUR_MS);
    const windowStartsAt = at(-HOUR_MS);

    expect(slotStartDueAt({ dayOnlyStart: day, windowStartsAt, coveringContests: [] })).toEqual(windowStartsAt);
  });

  it('is a slot\'s window start when it is dated by window, whatever its contests\' earlier slots say', () => {
    const windowStartsAt = at(-HOUR_MS);

    expect(slotStartDueAt({ dayOnlyStart: null, windowStartsAt, coveringContests: [{ earlierSlots: [inPlay()] }] })).toEqual(windowStartsAt);
  });

  it('says nothing for a bracket\'s second round while its first round is still being played, so a round whose matchups are not set raises no missing start', () => {
    expect(slotStartDueAt({ dayOnlyStart: null, windowStartsAt: null, coveringContests: [{ earlierSlots: [inPlay()] }] })).toBeNull();
  });

  it('is a day after the end of the last earlier slot once every slot played before it has completed', () => {
    const due = slotStartDueAt({ dayOnlyStart: null, windowStartsAt: null, coveringContests: [{ earlierSlots: [completed(30 * HOUR_MS), completed(5 * HOUR_MS)] }] });

    expect(due).toEqual(at(-5 * HOUR_MS + NEXT_START_GRACE_MS));
  });

  it('says nothing for a third round while the second round before it is still undated, so only the next slot raises', () => {
    expect(slotStartDueAt({ dayOnlyStart: null, windowStartsAt: null, coveringContests: [{ earlierSlots: [completed(30 * HOUR_MS), undated()] }] })).toBeNull();
  });

  it('says nothing for a contest\'s first slot, since no slot before it says when its start is due', () => {
    expect(slotStartDueAt({ dayOnlyStart: null, windowStartsAt: null, coveringContests: [{ earlierSlots: [] }] })).toBeNull();
  });

  it('leaves a cancelled earlier slot out, and takes the earliest due moment over the covering contests', () => {
    const cancelled: EarlierSlot = { status: SeasonSlotStatus.CANCELLED, startsAt: at(HOUR_MS), endsAt: at(HOUR_MS) };
    const due = slotStartDueAt({
      dayOnlyStart: null,
      windowStartsAt: null,
      coveringContests: [
        { earlierSlots: [completed(2 * HOUR_MS), cancelled] },
        { earlierSlots: [completed(20 * HOUR_MS)] },
        { earlierSlots: [inPlay()] },
      ],
    });

    expect(due).toEqual(at(-20 * HOUR_MS + NEXT_START_GRACE_MS));
  });
});

describe('isNextGameToPlay', () => {
  const series = (statuses: MatchStatus[]) => ({ status: MatchStatus.IN_PROGRESS, games: statuses.map((status, index) => ({ gameNumber: index + 1, status })) });

  it('is Game 1 of a Match none of whose Games has completed', () => {
    expect(isNextGameToPlay({ gameNumber: 1 }, { status: MatchStatus.SCHEDULED, games: [{ gameNumber: 1, status: MatchStatus.SCHEDULED }] })).toBe(true);
  });

  it('is the Game after the last completed one of a series, and no Game further on, which may never be needed', () => {
    const match = series([MatchStatus.COMPLETED, MatchStatus.COMPLETED, MatchStatus.COMPLETED, MatchStatus.COMPLETED, MatchStatus.SCHEDULED, MatchStatus.SCHEDULED, MatchStatus.SCHEDULED]);

    expect(isNextGameToPlay({ gameNumber: 5 }, match)).toBe(true);
    expect(isNextGameToPlay({ gameNumber: 6 }, match)).toBe(false);
    expect(isNextGameToPlay({ gameNumber: 7 }, match)).toBe(false);
  });

  it('is no Game of a decided Match', () => {
    expect(isNextGameToPlay({ gameNumber: 5 }, { ...series([MatchStatus.COMPLETED, MatchStatus.COMPLETED, MatchStatus.COMPLETED, MatchStatus.COMPLETED, MatchStatus.SCHEDULED]), status: MatchStatus.COMPLETED })).toBe(false);
    expect(isNextGameToPlay({ gameNumber: 1 }, { status: MatchStatus.CANCELLED, games: [{ gameNumber: 1, status: MatchStatus.SCHEDULED }] })).toBe(false);
  });
});

describe('slotGamesNotPlacedHolds', () => {
  it('holds from the posted start until SLOT_HAS_NO_GAMES takes over an overdue wait after the end', () => {
    const slot = { startsAt: at(-HOUR_MS), endsAt: at(-HOUR_MS) };

    expect(slotGamesNotPlacedHolds(slot, NOW)).toBe(true);
    expect(slotGamesNotPlacedHolds({ startsAt: at(-OVERDUE_AFTER_MS), endsAt: at(-OVERDUE_AFTER_MS) }, NOW)).toBe(false);
    expect(slotGamesNotPlacedHolds({ startsAt: at(-OVERDUE_AFTER_MS), endsAt: at(-OVERDUE_AFTER_MS + 1) }, NOW)).toBe(true);
  });

  it('does not hold before the posted start', () => {
    expect(slotGamesNotPlacedHolds({ startsAt: at(HOUR_MS), endsAt: at(3 * HOUR_MS) }, NOW)).toBe(false);
  });
});

describe('startWatchHorizonEnd', () => {
  it('is the watch horizon after now', () => {
    expect(startWatchHorizonEnd(NOW)).toEqual(at(START_WATCH_HORIZON_MS));
  });
});
