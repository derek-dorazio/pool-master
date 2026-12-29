/**
 * Working out an event's lock times (#3077, epic #3074): `LockTimeService` locks each Game the
 * profile's lead before its kickoff and each slot at its earliest Game lock, else its posted start,
 * else its window, writing only the locks that move and never one that has passed.
 */
import { expect } from '@jest/globals';
import type { EventLockGame, GameLockWrites, SlotLockWrites } from '@poolmaster/shared/db';
import type { EventLocks, EventLockSlot } from '../../../packages/core-api/src/modules/events/event-locks-reader';
import { BackgroundJobType, LockSource, MatchStatus, SeasonSlotStatus, StartPrecision, type BackgroundJobRequest, type LockTime, type StartWithPrecision } from '@poolmaster/shared/domain';
import { gameLockOf, LockTimeService } from '../../../packages/core-api/src/modules/events/lock-time-service';
import { DomainEventType, type ContestLocksMoved, type DomainEvent } from '../../../packages/core-api/src/modules/domain-events/domain-event';
import { TEST_JOB_START } from '../../support/in-memory-background-jobs';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';

/** The follow-up job the fake domain events give for CONTEST_LOCKS_MOVED, written with the locks. */
const MOVED_JOB: BackgroundJobRequest = { type: BackgroundJobType.ACTIVATE_EVENT_CONTESTS, payload: { sportEventId: 'event-1' }, start: TEST_JOB_START };

/** Who the fake notice says a root admin's lock move would tell. */
const TOLD = { contests: 2, leagues: 1 };
const ACTOR = { userId: 'admin-1' };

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
  const written: Array<SlotLockWrites & Pick<GameLockWrites, 'games'>> = [];
  const steps: string[] = [];
  const event: EventLocks | null = slots === null ? null : {
    sportEventId: 'event-week-5',
    timeZone: 'America/New_York',
    profile: { leadMinutes: 5, fallbackDaysBefore: 0, fallbackMinuteOfDay: 12 * 60 },
    slots,
  };
  const said: DomainEvent[] = [];
  const told: ContestLocksMoved[] = [];
  const logged: object[] = [];
  const service = new LockTimeService({
    years: OPEN_CHAMPIONSHIP_YEARS,
    locks: {
      lock: async (scope) => { steps.push(`lock ${scope.kind}`); },
      lockEach: async (kind, ids) => { steps.push(`lock each ${kind} ${ids.join(',')}`); },
    },
    eventLocks: {
      findEventLocks: async (sportEventIds) => { steps.push('read'); return event === null ? [] : sportEventIds.map((sportEventId) => ({ ...event, sportEventId })); },
      findSlotLocks: async ({ sportEventId, seasonSlotId }) => {
        steps.push(`read slot ${seasonSlotId}`);
        const slots = event?.slots.filter((each) => each.seasonSlotId === seasonSlotId) ?? [];
        return event === null || slots.length === 0 ? null : { ...event, sportEventId, slots };
      },
      findGameSlotLocks: async (sportEventId, gameId) => {
        steps.push(`read slot of ${gameId}`);
        const slots = event?.slots.filter((each) => each.games.some((game) => game.gameId === gameId)) ?? [];
        return event === null || slots.length === 0 ? null : { ...event, sportEventId, slots };
      },
      findUnfinishedEventLocks: async (sportLeagueId) => { steps.push(`read unfinished ${sportLeagueId}`); return event === null ? [] : [event]; },
    },
    // One entry in `written` per move: the slots' locks with the jobs of both, then the Games'.
    seasons: { writeSlotLocks: async (writes) => { steps.push('write'); written.push({ ...writes, games: [] }); } },
    slotPlayWriter: {
      writeGameLocks: async ({ games, now }) => {
        const move = written.at(-1);
        if (move === undefined || move.now !== now) throw new Error('A move writes its slots\' locks first, by the same clock.');
        written.splice(-1, 1, { ...move, games });
      },
    },
    sportEvents: { existsById: async () => event !== null },
    schedule: {
      markScheduleChanged: async (sportEventIds) => { if (sportEventIds.length > 0) steps.push(`schedule ${sportEventIds.join(',')}`); },
    },
    domainEvents: { collectAll: async (domainEvents) => { said.push(...domainEvents); return { jobs: [MOVED_JOB], jobsFor: () => [], queued: () => undefined }; } },
    toldOfLockMove: { lockMovedReach: async (moved) => { told.push(moved); return TOLD; } },
    logger: { info: (fields: object) => { logged.push(fields); } },
    now: () => now,
  });
  return { service, written, said, steps, told, logged };
}

describe('LockTimeService.refreshEventLocks', () => {
  it('locks each Game five minutes before its kickoff and the slot at its earliest Game lock, saying CONTEST_LOCKS_MOVED with its follow-ups in the same write', async () => {
    const { service, written, said } = serviceOver([slot({
      startsAt: at('2027-10-08T00:15:00Z'),
      games: [game(), game({ gameId: 'game-sun', kickoff: kick('2027-10-10T17:00:00Z') })],
    })]);

    await expect(service.refreshEventLocks(['event-week-5'])).resolves.toEqual({ changedCount: 3 });
    expect(written).toEqual([{
      games: [{ gameId: 'game-thu', ...timed('2027-10-08T00:10:00Z')}, { gameId: 'game-sun', ...timed('2027-10-10T16:55:00Z')}],
      slots: [{ seasonSlotId: 'week-5', ...timed('2027-10-08T00:10:00Z')}],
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

  it('gives an event whose locks moved a new schedule version in the same write, but not one the same write created, whose schedule no board has read yet (#3114)', async () => {
    const moving = serviceOver([slot({ games: [game()] })]);
    await moving.service.refreshHeldEventLocks(['event-week-5'], []);
    expect(moving.steps).toEqual(['read', 'write', 'schedule event-week-5']);

    const created = serviceOver([slot({ games: [game()] })]);
    await created.service.refreshHeldEventLocks(['event-week-5'], ['event-week-5']);
    expect(created.steps).toEqual(['read', 'write']);
  });

  it('[leaves-others] works out one slot\'s lock and its Games\' alone when only that slot\'s start moved, reading and writing no other slot, and nothing for a slot the event does not play', async () => {
    const { service, written, steps } = serviceOver([
      slot({ games: [game()] }),
      slot({ seasonSlotId: 'week-6', games: [game({ gameId: 'game-week-6', kickoff: kick('2027-10-15T00:15:00Z') })] }),
    ]);

    await expect(service.refreshHeldSlotLocks('event-week-5', 'week-5')).resolves.toEqual({ changedCount: 2 });
    await expect(service.refreshHeldSlotLocks('event-week-5', 'week-9')).resolves.toEqual({ changedCount: 0 });

    expect(written).toEqual([expect.objectContaining({
      slots: [{ seasonSlotId: 'week-5', ...timed('2027-10-08T00:10:00Z') }],
      games: [{ gameId: 'game-thu', ...timed('2027-10-08T00:10:00Z') }],
    })]);
    expect(steps).toEqual(['read slot week-5', 'write', 'schedule event-week-5', 'read slot week-9']);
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
    expect(written[0]?.games).toEqual([{ gameId: 'game-thu', ...timed('2027-10-07T00:10:00Z')}]);
    expect(written[0]?.slots).toEqual([{ seasonSlotId: 'week-5', ...timed('2027-10-07T00:10:00Z')}]);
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
    expect(written[0]?.slots).toEqual([{ seasonSlotId: 'week-5', ...timed('2027-10-10T16:55:00Z')}]);
  });

  it('locks a slot with no Game kickoff before its posted start, and one with neither at its window\'s fallback time', async () => {
    const { service, written } = serviceOver([
      slot({ seasonSlotId: 'dated-by-sync', startsAt: at('2027-10-08T00:15:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, games: [game({ kickoff: null })] }),
      slot({ seasonSlotId: 'bowl-window', windowStartsAt: at('2027-12-19T05:00:00Z') }),
    ]);

    await service.refreshEventLocks(['event-bowls']);
    expect(written[0]?.slots).toEqual([
      { seasonSlotId: 'dated-by-sync', ...timed('2027-10-08T00:10:00Z')},
      { seasonSlotId: 'bowl-window', locksAt: at('2027-12-19T17:00:00Z'), lockSource: LockSource.WINDOW},
    ]);
  });

  it('locks a slot with no Game kickoff whose posted start is a day only at the profile\'s fallback time that day, not before midnight UTC', async () => {
    const { service, written } = serviceOver([slot({ startsAt: at('2027-10-08T00:00:00Z'), startsAtPrecision: StartPrecision.DATE, games: [game({ kickoff: null })] })]);

    await service.refreshEventLocks(['event-week-5']);
    // Noon in New York on 8 October (EDT), as a Game fed a day only locks.
    expect(written[0]?.slots).toEqual([{ seasonSlotId: 'week-5', locksAt: at('2027-10-08T16:00:00Z'), lockSource: LockSource.START_DATE}]);
  });

  it('locks a Game fed a day only at the profile\'s fallback time that day in the league\'s zone, not at midnight UTC, and its slot with it (#3068)', async () => {
    const { service, written } = serviceOver([slot({ games: [game({ kickoff: onDay('2027-10-08') })] })]);

    await service.refreshEventLocks(['event-week-5']);
    // Noon in New York on 8 October (EDT), the profile's fallback time with no days before.
    const dateLock = { locksAt: at('2027-10-08T16:00:00Z'), lockSource: LockSource.START_DATE };
    expect(written[0]?.games).toEqual([{ gameId: 'game-thu', ...dateLock}]);
    expect(written[0]?.slots).toEqual([{ seasonSlotId: 'week-5', ...dateLock}]);
  });

  it('moves a day-only lock to the timed one once the feed sends the kickoff\'s time, and never back to a day-only lock after', async () => {
    const dateLock = { locksAt: at('2027-10-08T16:00:00Z'), lockSource: LockSource.START_DATE };
    const timedNow = serviceOver([slot({ games: [game({ kickoff: kick('2027-10-08T23:15:00Z'), lock: dateLock })] })]);
    const dayAgain = serviceOver([slot({ games: [game({ kickoff: onDay('2027-10-08'), lock: timed('2027-10-08T23:10:00Z') })] })]);

    await timedNow.service.refreshEventLocks(['event-week-5']);
    await dayAgain.service.refreshEventLocks(['event-week-5']);

    expect(timedNow.written[0]?.games).toEqual([{ gameId: 'game-thu', ...timed('2027-10-08T23:10:00Z')}]);
    expect(dayAgain.written[0]?.games).toEqual([]);
  });

  it('gives the event a new schedule version when the feed restates a timed slot\'s kickoff as another day only, since its lock moves to that day (#3694, #3114)', async () => {
    const timedLock = timed('2027-10-08T00:10:00Z');
    const { service, written, steps } = serviceOver([slot({ lock: timedLock, games: [game({ kickoff: onDay('2027-10-11'), lock: timedLock })] })]);

    await service.refreshHeldEventLocks(['event-week-5'], []);

    expect(written[0]?.slots.map(({ seasonSlotId }) => seasonSlotId)).toEqual(['week-5']);
    expect(steps).toEqual(['read', 'write', 'schedule event-week-5']);
  });

  it('locks a slot whose earliest Game lock is a root admin\'s with that Game kickoff\'s source, not ADMIN, so a later Game move still moves the slot (#3080)', async () => {
    const { service, written } = serviceOver([slot({
      games: [game({ lock: { locksAt: at('2027-10-07T23:00:00Z'), lockSource: LockSource.ADMIN } }), game({ gameId: 'game-sun', kickoff: kick('2027-10-10T17:00:00Z'), lock: timed('2027-10-10T16:55:00Z') })],
    })]);

    await service.refreshEventLocks(['event-week-5']);
    expect(written[0]?.slots).toEqual([{ seasonSlotId: 'week-5', ...timed('2027-10-07T23:00:00Z')}]);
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

    expect(newGames.map((each) => ({ gameId: each.gameId, ...gameLockOf(each, rule, BEFORE_ALL)}))).toEqual(written[0]?.games);
  });

  it('gives no lock to a Game cancelled or moved, or to one with no kickoff', () => {
    expect([
      gameLockOf(game({ status: MatchStatus.CANCELLED }), rule, BEFORE_ALL),
      gameLockOf(game({ moved: true }), rule, BEFORE_ALL),
      gameLockOf(game({ kickoff: null }), rule, BEFORE_ALL),
    ]).toEqual([null, null, null]);
  });
});

describe('LockTimeService root admin lock moves (#3080)', () => {
  const admin = (iso: string): LockTime => ({ locksAt: at(iso), lockSource: LockSource.ADMIN });
  // Week 5 locks at Thursday 8:10 PM ET from its first Game; Thanksgiving's Wednesday game is not in the feed yet.
  const week5 = () => [slot({
    lock: timed('2027-10-08T00:10:00Z'),
    games: [game({ lock: timed('2027-10-08T00:10:00Z') }), game({ gameId: 'game-sun', kickoff: kick('2027-10-10T17:00:00Z'), lock: timed('2027-10-10T16:55:00Z') })],
  })];

  it('sets a slot\'s lock earlier behind the event\'s row lock, says CONTEST_LOCKS_MOVED with the lock it replaced, answers who the email tells, and logs who moved it from what', async () => {
    const { service, written, said, steps, told, logged } = serviceOver(week5());

    await expect(service.setAdminLock('event-week-5', { seasonSlotId: 'week-5' }, at('2027-10-07T00:10:00Z'), ACTOR)).resolves.toEqual({ toldOfMove: TOLD });

    expect(steps).toEqual(['lock SPORT_EVENT', 'read slot week-5', 'write', 'schedule event-week-5']);
    expect(written).toEqual([{ slots: [{ seasonSlotId: 'week-5', ...admin('2027-10-07T00:10:00Z') }], games: [], now: BEFORE_ALL, jobs: [MOVED_JOB] }]);
    const moved = {
      type: DomainEventType.CONTEST_LOCKS_MOVED,
      sportEventId: 'event-week-5',
      slotLocks: [{ seasonSlotId: 'week-5', locksAt: at('2027-10-07T00:10:00Z'), previousLocksAt: at('2027-10-08T00:10:00Z') }],
      gameLocks: [],
    };
    // The consequence is read from the very moves the write says.
    expect(said).toEqual([moved]);
    expect(told).toEqual([moved]);
    expect(logged).toContainEqual(expect.objectContaining({ action: 'events.lock.setByHand', seasonSlotId: 'week-5', userId: 'admin-1', previous: timed('2027-10-08T00:10:00Z'), lock: admin('2027-10-07T00:10:00Z') }));
  });

  it('sets a Game\'s lock earlier and moves its slot\'s with it, as a timed lock and not as ADMIN, so the slot keeps following its Games', async () => {
    const { service, written } = serviceOver(week5());

    await service.setAdminLock('event-week-5', { gameId: 'game-thu' }, at('2027-10-07T23:00:00Z'), ACTOR);

    expect(written[0]?.games).toEqual([{ gameId: 'game-thu', ...admin('2027-10-07T23:00:00Z') }]);
    expect(written[0]?.slots).toEqual([{ seasonSlotId: 'week-5', ...timed('2027-10-07T23:00:00Z') }]);
  });

  it('[late-data] moves a slot locked from a Game\'s admin lock back later when the admin clears the Game\'s lock', async () => {
    const { service, written } = serviceOver([slot({
      lock: timed('2027-10-07T23:00:00Z'),
      games: [game({ lock: admin('2027-10-07T23:00:00Z') }), game({ gameId: 'game-sun', kickoff: kick('2027-10-10T17:00:00Z'), lock: timed('2027-10-10T16:55:00Z') })],
    })]);

    await service.clearAdminLock('event-week-5', { gameId: 'game-thu' }, ACTOR);

    expect(written[0]?.games).toEqual([{ gameId: 'game-thu', ...timed('2027-10-08T00:10:00Z') }]);
    expect(written[0]?.slots).toEqual([{ seasonSlotId: 'week-5', ...timed('2027-10-08T00:10:00Z') }]);
  });

  it('clears a slot\'s admin lock back to the lock its Games give', async () => {
    const weekLocked = week5().map((each) => ({ ...each, lock: admin('2027-10-07T00:10:00Z') }));
    const { service, written } = serviceOver(weekLocked);

    await service.clearAdminLock('event-week-5', { seasonSlotId: 'week-5' }, ACTOR);

    expect(written[0]?.slots).toEqual([{ seasonSlotId: 'week-5', ...timed('2027-10-08T00:10:00Z') }]);
  });

  it('sets a slot dated only by its window later than its fallback, and a refresh after keeps it (a golf week whose fallback falls before its first tee time)', async () => {
    const windowed = [slot({ seasonSlotId: 'masters', windowStartsAt: at('2028-04-06T04:00:00Z'), lock: { locksAt: at('2028-04-06T16:00:00Z'), lockSource: LockSource.WINDOW } })];
    const set = serviceOver(windowed);
    await set.service.setAdminLock('event-masters', { seasonSlotId: 'masters' }, at('2028-04-06T20:00:00Z'), ACTOR);
    const refreshed = serviceOver([{ ...windowed[0], lock: admin('2028-04-06T20:00:00Z') }]);

    await expect(refreshed.service.refreshEventLocks(['event-masters'])).resolves.toEqual({ changedCount: 0 });
    expect(set.written[0]?.slots).toEqual([{ seasonSlotId: 'masters', ...admin('2028-04-06T20:00:00Z') }]);
    expect(refreshed.written).toEqual([]);
  });

  it('[late-data] lets an earlier fed start win over an admin lock at the next refresh, telling members once', async () => {
    const { service, written, said } = serviceOver([slot({
      lock: admin('2027-10-07T23:00:00Z'),
      // Thanksgiving's Wednesday game arrives in the feed, earlier than the hand-set lock.
      games: [game({ gameId: 'game-wed', kickoff: kick('2027-10-07T20:00:00Z') }), game({ lock: timed('2027-10-08T00:10:00Z') })],
    })]);

    await service.refreshEventLocks(['event-week-5']);

    expect(written[0]?.slots).toEqual([{ seasonSlotId: 'week-5', ...timed('2027-10-07T19:55:00Z') }]);
    expect(said).toHaveLength(1);
  });

  it('writes nothing and tells no one when the admin sets the lock the row already has', async () => {
    const weekLocked = week5().map((each) => ({ ...each, lock: admin('2027-10-07T00:10:00Z') }));
    const { service, written, told } = serviceOver(weekLocked);

    await expect(service.setAdminLock('event-week-5', { seasonSlotId: 'week-5' }, at('2027-10-07T00:10:00Z'), ACTOR)).resolves.toEqual({ toldOfMove: { contests: 0, leagues: 0 } });
    expect(written).toEqual([]);
    expect(told).toEqual([]);
  });

  it('refuses a lock that has passed with 409 LOCK_PASSED, and writes nothing', async () => {
    const { service, written } = serviceOver(week5(), at('2027-10-08T00:11:00Z'));

    await expect(service.setAdminLock('event-week-5', { seasonSlotId: 'week-5' }, at('2027-10-08T00:30:00Z'), ACTOR)).rejects.toMatchObject({ code: 'LOCK_PASSED', statusCode: 409 });
    expect(written).toEqual([]);
  });

  it('refuses a time not ahead with 422 LOCK_NOT_AHEAD, and one after its start\'s lock with 422 LOCK_AFTER_START, since the start\'s earlier lock would win', async () => {
    const { service, written } = serviceOver(week5(), at('2027-10-06T12:00:00Z'));

    await expect(service.setAdminLock('event-week-5', { seasonSlotId: 'week-5' }, at('2027-10-06T12:00:00Z'), ACTOR)).rejects.toMatchObject({ code: 'LOCK_NOT_AHEAD', statusCode: 422 });
    await expect(service.setAdminLock('event-week-5', { gameId: 'game-thu' }, at('2027-10-08T00:11:00Z'), ACTOR)).rejects.toMatchObject({ code: 'LOCK_AFTER_START', statusCode: 422 });
    expect(written).toEqual([]);
  });

  it('refuses a cancelled slot or Game with 409 LOCK_NOT_TAKEN, one the event does not play with 404, a clear of a lock not set by hand with 409 LOCK_NOT_SET_BY_ADMIN, and a clear with nothing to work a lock out from with 409 LOCK_NOT_COMPUTED', async () => {
    const { service, written } = serviceOver([
      slot({ seasonSlotId: 'cancelled', status: SeasonSlotStatus.CANCELLED }),
      slot({ seasonSlotId: 'round-2', lock: admin('2027-10-20T00:00:00Z'), games: [game({ gameId: 'game-off', status: MatchStatus.CANCELLED })] }),
      ...week5(),
    ]);

    await expect(service.setAdminLock('event-1', { seasonSlotId: 'cancelled' }, at('2027-10-07T00:00:00Z'), ACTOR)).rejects.toMatchObject({ code: 'LOCK_NOT_TAKEN', statusCode: 409 });
    await expect(service.setAdminLock('event-1', { gameId: 'game-off' }, at('2027-10-07T00:00:00Z'), ACTOR)).rejects.toMatchObject({ code: 'LOCK_NOT_TAKEN', statusCode: 409 });
    await expect(service.clearAdminLock('event-1', { seasonSlotId: 'elsewhere' }, ACTOR)).rejects.toMatchObject({ code: 'LOCK_SLOT_NOT_FOUND', statusCode: 404 });
    await expect(service.clearAdminLock('event-1', { gameId: 'elsewhere' }, ACTOR)).rejects.toMatchObject({ code: 'LOCK_GAME_NOT_FOUND', statusCode: 404 });
    await expect(service.clearAdminLock('event-1', { seasonSlotId: 'week-5' }, ACTOR)).rejects.toMatchObject({ code: 'LOCK_NOT_SET_BY_ADMIN', statusCode: 409 });
    await expect(service.clearAdminLock('event-1', { seasonSlotId: 'round-2' }, ACTOR)).rejects.toMatchObject({ code: 'LOCK_NOT_COMPUTED', statusCode: 409 });
    expect(written).toEqual([]);
  });

  it('[leaves-others] moves only the slot\'s own lock, or the lock of the Game\'s slot, reading and writing no other slot of the event, though another has no lock yet (#4124)', async () => {
    const unlocked = slot({ seasonSlotId: 'week-6', games: [game({ gameId: 'game-week-6', kickoff: kick('2027-10-15T00:15:00Z') })] });
    const ofSlot = serviceOver([...week5(), unlocked]);
    const ofGame = serviceOver([...week5(), unlocked]);

    await ofSlot.service.setAdminLock('event-week-5', { seasonSlotId: 'week-5' }, at('2027-10-07T00:10:00Z'), ACTOR);
    await ofGame.service.setAdminLock('event-week-5', { gameId: 'game-thu' }, at('2027-10-07T23:00:00Z'), ACTOR);

    expect([ofSlot.steps[1], ofGame.steps[1]]).toEqual(['read slot week-5', 'read slot of game-thu']);
    expect([ofSlot, ofGame].map(({ written }) => written.map(({ slots, games }) => [slots.map((each) => each.seasonSlotId), games.map((each) => each.gameId)]))).toEqual([[[['week-5'], []]], [[['week-5'], ['game-thu']]]]);
  });

  it('refuses an event that is gone with 404 EVENT_NOT_FOUND', async () => {
    const { service } = serviceOver(null);

    await expect(service.clearAdminLock('event-gone', { seasonSlotId: 'week-5' }, ACTOR)).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', statusCode: 404 });
  });
});

describe('LockTimeService.adminLockOptions', () => {
  const admin = (iso: string): LockTime => ({ locksAt: at(iso), lockSource: LockSource.ADMIN });
  const week5 = () => [slot({ lock: timed('2027-10-08T00:10:00Z'), games: [game({ lock: timed('2027-10-08T00:10:00Z') })] })];

  it('answers the latest time a set may take, the lock its fed start gives, and why a lock not set by hand cannot be cleared, without a row lock or a write', async () => {
    const { service, written, steps } = serviceOver(week5());

    await expect(service.adminLockOptions('event-week-5', { seasonSlotId: 'week-5' })).resolves.toEqual({
      lock: timed('2027-10-08T00:10:00Z'),
      adjustRefusal: null,
      latestLocksAt: at('2027-10-08T00:10:00Z'),
      clear: { refusal: 'LOCK_NOT_SET_BY_ADMIN', consequence: null },
    });
    expect(steps).toEqual(['read slot week-5']);
    expect(written).toEqual([]);
  });

  it('answers a clear\'s consequence for a hand-set lock by the rule the clear takes', async () => {
    const { service, told } = serviceOver(week5().map((each) => ({ ...each, lock: admin('2027-10-07T00:10:00Z') })));

    const options = await service.adminLockOptions('event-week-5', { seasonSlotId: 'week-5' });

    expect(options.clear).toEqual({ refusal: null, consequence: { toldOfMove: TOLD } });
    expect(told).toEqual([{ type: DomainEventType.CONTEST_LOCKS_MOVED, sportEventId: 'event-week-5', slotLocks: [{ seasonSlotId: 'week-5', locksAt: at('2027-10-08T00:10:00Z'), previousLocksAt: at('2027-10-07T00:10:00Z') }], gameLocks: [] }]);
  });

  it('answers no latest time for a slot dated only by its window, and why not adjust a passed lock', async () => {
    const windowed = serviceOver([slot({ seasonSlotId: 'masters', windowStartsAt: at('2028-04-06T04:00:00Z'), lock: { locksAt: at('2028-04-06T16:00:00Z'), lockSource: LockSource.WINDOW } })]);
    const passed = serviceOver(week5(), at('2027-10-08T00:11:00Z'));

    await expect(windowed.service.adminLockOptions('event-masters', { seasonSlotId: 'masters' })).resolves.toMatchObject({ adjustRefusal: null, latestLocksAt: null });
    await expect(passed.service.adminLockOptions('event-week-5', { gameId: 'game-thu' })).resolves.toMatchObject({ adjustRefusal: 'LOCK_PASSED', latestLocksAt: null, clear: { refusal: 'LOCK_PASSED', consequence: null } });
  });
});

describe('LockTimeService.lockProfileChange (#3080)', () => {
  /** A profile with a two-hour lead, as a league moving to an earlier close would name. */
  const LONG_LEAD = { leadMinutes: 120, fallbackDaysBefore: 0, fallbackMinuteOfDay: 12 * 60 };
  const KICKOFF = '2027-10-08T00:15:00Z';
  const admin = (iso: string): LockTime => ({ locksAt: at(iso), lockSource: LockSource.ADMIN });
  /** A week whose one Game kickoff gives the five-minute lead's lock, its slot set by hand at `slotLock`. */
  const handSetWeek = (slotLock: LockTime) => [slot({ lock: slotLock, games: [game({ kickoff: kick(KICKOFF), lock: timed('2027-10-08T00:10:00Z') })] })];

  it('leaves a hand-set lock the new profile\'s start lock is still later than, counting the event for its Game\'s lock alone, in one read with no lock and no write', async () => {
    // Set by hand three hours before kickoff: the two-hour lead's lock is later, so the admin's stands.
    const { service, steps, written } = serviceOver(handSetWeek(admin('2027-10-07T21:15:00Z')));

    await expect(service.lockProfileChange('league-1', LONG_LEAD)).resolves.toEqual({ sportEventIds: ['event-week-5'], consequence: { events: 1, adminLocksMovedEarlier: 0 } });
    expect(steps).toEqual(['read unfinished league-1']);
    expect(written).toEqual([]);
  });

  it('counts a hand-set lock the new profile\'s earlier start lock takes over, by the one rule a refresh then writes', async () => {
    // Set by hand one hour before kickoff: the two-hour lead's lock is earlier, so it wins.
    const week = handSetWeek(admin('2027-10-07T23:15:00Z'));
    const { service } = serviceOver(week);

    await expect(service.lockProfileChange('league-1', LONG_LEAD)).resolves.toEqual({ sportEventIds: ['event-week-5'], consequence: { events: 1, adminLocksMovedEarlier: 1 } });
  });

  it('names no event when the new profile moves no lock, as for the profile the event already locks by', async () => {
    const { service } = serviceOver(handSetWeek(admin('2027-10-07T23:15:00Z')));

    await expect(service.lockProfileChange('league-1', { leadMinutes: 5, fallbackDaysBefore: 0, fallbackMinuteOfDay: 12 * 60 })).resolves.toEqual({ sportEventIds: [], consequence: { events: 0, adminLocksMovedEarlier: 0 } });
  });
});
