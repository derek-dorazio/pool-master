/**
 * Working out an event's lock times (#3077, epic #3074): `LockTimeService` locks each Game the
 * profile's lead before its kickoff and each slot at its earliest Game lock, else its posted start,
 * else its window, writing only the locks that move and never one that has passed.
 */
import { expect } from '@jest/globals';
import type { EventLockGame, EventLockSlot, EventLocks, LockWrites } from '@poolmaster/shared/db';
import { BackgroundJobType, LockSource, MatchStatus, SeasonSlotStatus, StartPrecision, type BackgroundJobRequest, type LockTime, type StartWithPrecision } from '@poolmaster/shared/domain';
import { gameLockOf, LockTimeService } from '../../../packages/core-api/src/modules/events/lock-time-service';
import { DomainEventType, type DomainEvent } from '../../../packages/core-api/src/modules/domain-events/domain-event';
import { TEST_JOB_START } from '../../support/in-memory-background-jobs';

/** The follow-up job the fake domain events give for CONTEST_LOCKS_MOVED, written with the locks. */
const MOVED_JOB: BackgroundJobRequest = { type: BackgroundJobType.ACTIVATE_EVENT_CONTESTS, payload: { sportEventId: 'event-1' }, start: TEST_JOB_START };

const at = (iso: string) => new Date(iso);
const timed = (iso: string): LockTime => ({ locksAt: at(iso), lockSource: LockSource.START_TIME });
const BEFORE_ALL = at('2027-10-01T00:00:00Z');
/** A kickoff fed with its time of day. */
const kick = (iso: string): StartWithPrecision => ({ at: at(iso), precision: StartPrecision.DATE_TIME });
/** A kickoff fed as a day only, stored at 00:00 UTC of that day (#3068). */
const onDay = (day: string): StartWithPrecision => ({ at: at(`${day}T00:00:00Z`), precision: StartPrecision.DATE });

function game(overrides: Partial<EventLockGame> = {}): EventLockGame {
  return { gameId: 'game-thu', status: MatchStatus.SCHEDULED, moved: false, kickoff: kick('2027-10-08T00:15:00Z'), lock: null, ...overrides };
}

function slot(overrides: Partial<EventLockSlot> = {}): EventLockSlot {
  return { seasonSlotId: 'week-5', status: SeasonSlotStatus.SCHEDULED, startsAt: null, startsAtPrecision: null, windowStartsAt: null, lock: null, games: [], ...overrides };
}

function serviceOver(slots: EventLockSlot[] | null, now = BEFORE_ALL) {
  const written: LockWrites[] = [];
  const event: EventLocks | null = slots === null ? null : {
    sportEventId: 'event-week-5',
    timeZone: 'America/New_York',
    profile: { leadMinutes: 5, fallbackDaysBefore: 0, fallbackMinuteOfDay: 12 * 60 },
    slots,
  };
  const said: DomainEvent[] = [];
  const service = new LockTimeService({
    seasons: {
      findEventLocks: async (sportEventIds) => (event === null ? [] : sportEventIds.map((sportEventId) => ({ ...event, sportEventId }))),
      writeLocks: async (writes) => { written.push(writes); },
    },
    domainEvents: { collectAll: async (domainEvents) => { said.push(...domainEvents); return { jobs: [MOVED_JOB], jobsFor: () => [], queued: () => undefined }; } },
    now: () => now,
  });
  return { service, written, said };
}

describe('LockTimeService.refreshEventLocks', () => {
  it('locks each Game five minutes before its kickoff and the slot at its earliest Game lock, saying CONTEST_LOCKS_MOVED with its follow-ups in the same write', async () => {
    const { service, written, said } = serviceOver([slot({
      startsAt: at('2027-10-08T00:15:00Z'),
      games: [game(), game({ gameId: 'game-sun', kickoff: kick('2027-10-10T17:00:00Z') })],
    })]);

    await expect(service.refreshEventLocks(['event-week-5'])).resolves.toEqual({ changedCount: 3 });
    expect(written).toEqual([{
      games: [{ gameId: 'game-thu', ...timed('2027-10-08T00:10:00Z') }, { gameId: 'game-sun', ...timed('2027-10-10T16:55:00Z') }],
      slots: [{ seasonSlotId: 'week-5', ...timed('2027-10-08T00:10:00Z') }],
      now: BEFORE_ALL,
      jobs: [MOVED_JOB],
    }]);
    // First locks: each names no lock it replaced, so no contest is told a deadline moved (#3440).
    expect(said).toEqual([{
      type: DomainEventType.CONTEST_LOCKS_MOVED,
      sportEventId: 'event-week-5',
      slotLocks: [{ seasonSlotId: 'week-5', locksAt: at('2027-10-08T00:10:00Z'), previousLocksAt: null }],
      gameLocks: [
        { gameId: 'game-thu', locksAt: at('2027-10-08T00:10:00Z'), previousLocksAt: null },
        { gameId: 'game-sun', locksAt: at('2027-10-10T16:55:00Z'), previousLocksAt: null },
      ],
    }]);
  });

  it('says CONTEST_LOCKS_MOVED, naming each lock written beside the one it replaced, when the feed moves a kickoff later before the lock, and says nothing when no lock moves', async () => {
    const moved = serviceOver([slot({
      lock: timed('2027-10-08T00:10:00Z'),
      games: [game({ kickoff: kick('2027-10-09T00:15:00Z'), lock: timed('2027-10-08T00:10:00Z') })],
    })]);
    const still = serviceOver([slot({ lock: timed('2027-10-08T00:10:00Z'), games: [game({ lock: timed('2027-10-08T00:10:00Z') })] })]);

    await moved.service.refreshEventLocks(['event-week-5']);
    await still.service.refreshEventLocks(['event-week-5']);

    expect(moved.said).toEqual([{
      type: DomainEventType.CONTEST_LOCKS_MOVED,
      sportEventId: 'event-week-5',
      slotLocks: [{ seasonSlotId: 'week-5', locksAt: at('2027-10-09T00:10:00Z'), previousLocksAt: at('2027-10-08T00:10:00Z') }],
      gameLocks: [{ gameId: 'game-thu', locksAt: at('2027-10-09T00:10:00Z'), previousLocksAt: at('2027-10-08T00:10:00Z') }],
    }]);
    expect(still.said).toEqual([]);
  });

  it('[run-twice] writes no lock when every lock is already the one its start gives', async () => {
    const { service, written } = serviceOver([slot({ lock: timed('2027-10-08T00:10:00Z'), games: [game({ lock: timed('2027-10-08T00:10:00Z') })] })]);

    await expect(service.refreshEventLocks(['event-week-5'])).resolves.toEqual({ changedCount: 0 });
    expect(written).toEqual([]);
  });

  it('[late-data] keeps a Game\'s and its slot\'s locks once passed when the feed then moves the kickoff later (a postponement after the lock)', async () => {
    const { service, written } = serviceOver([slot({
      lock: timed('2027-10-08T00:10:00Z'),
      games: [game({ kickoff: kick('2027-10-09T00:15:00Z'), lock: timed('2027-10-08T00:10:00Z') })],
    })], at('2027-10-08T00:12:00Z'));

    await expect(service.refreshEventLocks(['event-week-5'])).resolves.toEqual({ changedCount: 0 });
    expect(written).toEqual([]);
  });

  it('[late-data] keeps the last lock when the feed drops a kickoff before the lock (a postponement with no new date locks at the old time)', async () => {
    const { service, written } = serviceOver([slot({
      lock: timed('2027-10-08T00:10:00Z'),
      games: [game({ status: MatchStatus.POSTPONED, kickoff: null, lock: timed('2027-10-08T00:10:00Z') })],
    })]);

    await expect(service.refreshEventLocks(['event-week-5'])).resolves.toEqual({ changedCount: 0 });
    expect(written).toEqual([]);
  });

  it('moves a Game\'s and its slot\'s lock earlier when the feed moves the kickoff earlier before the lock', async () => {
    const { service, written } = serviceOver([slot({
      lock: timed('2027-10-08T00:10:00Z'),
      games: [game({ kickoff: kick('2027-10-07T00:15:00Z'), lock: timed('2027-10-08T00:10:00Z') })],
    })]);

    await service.refreshEventLocks(['event-week-5']);
    expect(written[0]?.games).toEqual([{ gameId: 'game-thu', ...timed('2027-10-07T00:10:00Z') }]);
    expect(written[0]?.slots).toEqual([{ seasonSlotId: 'week-5', ...timed('2027-10-07T00:10:00Z') }]);
  });

  it('leaves cancelled and moved Games out: they take no lock and do not set their slot\'s', async () => {
    const { service, written } = serviceOver([slot({
      games: [
        game({ gameId: 'game-cancelled', status: MatchStatus.CANCELLED, kickoff: kick('2027-10-07T00:15:00Z') }),
        game({ gameId: 'game-moved', moved: true, kickoff: kick('2027-10-07T17:00:00Z') }),
        game({ gameId: 'game-sun', kickoff: kick('2027-10-10T17:00:00Z') }),
      ],
    })]);

    await service.refreshEventLocks(['event-week-5']);
    expect(written[0]?.games.map((written) => written.gameId)).toEqual(['game-sun']);
    expect(written[0]?.slots).toEqual([{ seasonSlotId: 'week-5', ...timed('2027-10-10T16:55:00Z') }]);
  });

  it('locks a slot with no Game kickoff before its posted start, and one with neither at its window\'s fallback time', async () => {
    const { service, written } = serviceOver([
      slot({ seasonSlotId: 'dated-by-sync', startsAt: at('2027-10-08T00:15:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, games: [game({ kickoff: null })] }),
      slot({ seasonSlotId: 'bowl-window', windowStartsAt: at('2027-12-19T05:00:00Z') }),
    ]);

    await service.refreshEventLocks(['event-bowls']);
    expect(written[0]?.slots).toEqual([
      { seasonSlotId: 'dated-by-sync', ...timed('2027-10-08T00:10:00Z') },
      { seasonSlotId: 'bowl-window', locksAt: at('2027-12-19T17:00:00Z'), lockSource: LockSource.WINDOW },
    ]);
  });

  it('locks a slot with no Game kickoff whose posted start is a day only at the profile\'s fallback time that day, not before midnight UTC', async () => {
    const { service, written } = serviceOver([slot({ startsAt: at('2027-10-08T00:00:00Z'), startsAtPrecision: StartPrecision.DATE, games: [game({ kickoff: null })] })]);

    await service.refreshEventLocks(['event-week-5']);
    // Noon in New York on 8 October (EDT), as a Game fed a day only locks.
    expect(written[0]?.slots).toEqual([{ seasonSlotId: 'week-5', locksAt: at('2027-10-08T16:00:00Z'), lockSource: LockSource.START_DATE }]);
  });

  it('locks a Game fed a day only at the profile\'s fallback time that day in the league\'s zone, not at midnight UTC, and its slot with it (#3068)', async () => {
    const { service, written } = serviceOver([slot({ games: [game({ kickoff: onDay('2027-10-08') })] })]);

    await service.refreshEventLocks(['event-week-5']);
    // Noon in New York on 8 October (EDT), the profile's fallback time with no days before.
    const dateLock = { locksAt: at('2027-10-08T16:00:00Z'), lockSource: LockSource.START_DATE };
    expect(written[0]?.games).toEqual([{ gameId: 'game-thu', ...dateLock }]);
    expect(written[0]?.slots).toEqual([{ seasonSlotId: 'week-5', ...dateLock }]);
  });

  it('moves a day-only lock to the timed one once the feed sends the kickoff\'s time, and never back to a day-only lock after', async () => {
    const dateLock = { locksAt: at('2027-10-08T16:00:00Z'), lockSource: LockSource.START_DATE };
    const timedNow = serviceOver([slot({ games: [game({ kickoff: kick('2027-10-08T23:15:00Z'), lock: dateLock })] })]);
    const dayAgain = serviceOver([slot({ games: [game({ kickoff: onDay('2027-10-08'), lock: timed('2027-10-08T23:10:00Z') })] })]);

    await timedNow.service.refreshEventLocks(['event-week-5']);
    await dayAgain.service.refreshEventLocks(['event-week-5']);

    expect(timedNow.written[0]?.games).toEqual([{ gameId: 'game-thu', ...timed('2027-10-08T23:10:00Z') }]);
    expect(dayAgain.written[0]?.games).toEqual([]);
  });

  it('gives a later round with no Game, start or window no lock yet', async () => {
    const { service, written } = serviceOver([slot({ seasonSlotId: 'round-2' })]);

    await expect(service.refreshEventLocks(['event-playoffs'])).resolves.toEqual({ changedCount: 0 });
    expect(written).toEqual([]);
  });

  it('leaves a cancelled slot\'s lock as it was', async () => {
    const { service, written } = serviceOver([slot({ status: SeasonSlotStatus.CANCELLED, lock: timed('2027-10-08T00:10:00Z'), games: [game({ kickoff: kick('2027-10-09T00:15:00Z') })] })]);

    await expect(service.refreshEventLocks(['event-week-5'])).resolves.toEqual({ changedCount: 0 });
    expect(written).toEqual([]);
  });

  it('writes nothing for an event that is gone', async () => {
    const { service, written } = serviceOver(null);

    await expect(service.refreshEventLocks(['event-gone'])).resolves.toEqual({ changedCount: 0 });
    expect(written).toEqual([]);
  });
});

describe('gameLockOf', () => {
  const rule = { timeZone: 'America/New_York', profile: { leadMinutes: 5, fallbackDaysBefore: 0, fallbackMinuteOfDay: 12 * 60 } };

  it('gives a new Game the very lock refreshEventLocks writes for it, timed or fed as a day, so a bracket write and the lock job lock a Game alike', async () => {
    const newGames = [game(), game({ gameId: 'game-sun', kickoff: onDay('2027-10-10') })];
    const { service, written } = serviceOver([slot({ games: newGames })]);

    await service.refreshEventLocks(['event-week-5']);

    expect(newGames.map((each) => ({ gameId: each.gameId, ...gameLockOf(each, rule, BEFORE_ALL) }))).toEqual(written[0]?.games);
  });

  it('gives no lock to a Game cancelled or moved, or to one with no kickoff', () => {
    expect([
      gameLockOf(game({ status: MatchStatus.CANCELLED }), rule, BEFORE_ALL),
      gameLockOf(game({ moved: true }), rule, BEFORE_ALL),
      gameLockOf(game({ kickoff: null }), rule, BEFORE_ALL),
    ]).toEqual([null, null, null]);
  });
});
