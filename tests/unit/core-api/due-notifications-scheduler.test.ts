/**
 * The clock-driven emails (#845) each sweep on a timer and job lock of their own, so a slow kind
 * never holds up another or the event lifecycle sweep that puts contests live, and their first
 * sweeps are spread out by their lock keys. The sweep itself (overlap, failure, read memo, timer) is
 * `LockedSweep`'s, tested in locked-sweep.test.ts.
 */
import {
  DueNotificationKind,
  DueNotificationsScheduler,
  dueNotificationsSchedulersOf,
  type DueNotifications,
} from '../../../packages/core-api/src/modules/notifications';
import { fakeLogger } from '../../support/fake-logger';
import { heldElsewhere, heldHere } from '../../support/job-locks';
import { runnableSweep } from '../../support/runnable-sweep';
import { firstRunAfterMsOf } from '../../../packages/core-api/src/core/first-run-offset';
import { lockedSweeps } from '../../../packages/core-api/src/core/locked-sweep';
import { testJobStarts } from '../../support/in-memory-background-jobs';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { JobLockKey } from '../../../packages/core-api/src/core/job-lock';
import { TEST_TUNING } from '../../support/system-config';

const SWEPT_AT = new Date('2026-06-01T13:00:00.000Z');
const EVERY_MS = TEST_TUNING.checkEvery.regularMs;
const SPREAD_MS = TEST_TUNING.checkEvery.fastMs;

function scheduler(notifications: DueNotifications, options: { kind?: DueNotificationKind; jobLock?: ReturnType<typeof heldHere> } = {}) {
  return runnableSweep((sweeps) => new DueNotificationsScheduler({ intervalMs: TEST_TUNING.checkEvery.regularMs, sweeps,
    unitOfWork: passThroughUnitOfWork,
    kind: options.kind ?? DueNotificationKind.ENTRY_REMINDERS,
    notifications,
    jobLock: options.jobLock ?? heldHere(),
    logger: fakeLogger(),
    now: () => SWEPT_AT,
  }));
}

describe('DueNotificationsScheduler', () => {
  it('asks its kind to queue what is due at the sweep time, under a lock named for that kind', async () => {
    const keys: string[] = [];
    const notifications = { queueDue: jest.fn(async () => undefined) };
    const jobLock = { runExclusive: async (key: string, work: () => Promise<void>) => { keys.push(key); await work(); return true; } };

    await scheduler(notifications, { kind: DueNotificationKind.DRAFT_EVENT_NOTICES, jobLock }).runSweep();

    expect(notifications.queueDue).toHaveBeenCalledWith(SWEPT_AT);
    expect(keys).toEqual(['notifications-due:DRAFT_EVENT_NOTICES']);
  });

  it('gives every kind a lock of its own, so two kinds can sweep on different server tasks at once', async () => {
    const jobLock = heldElsewhere();
    for (const kind of Object.values(DueNotificationKind)) await scheduler({ queueDue: jest.fn() }, { kind, jobLock }).runSweep();
    const { keys } = jobLock;

    expect(keys).toHaveLength(Object.values(DueNotificationKind).length);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).not.toContain('event-lifecycle-sweep');
  });

  it('lets a slow kind run while another kind sweeps and finishes, rather than holding it up', async () => {
    let finishDigests!: () => void;
    const digests = { queueDue: jest.fn(() => new Promise<void>((resolve) => { finishDigests = resolve; })) };
    const reminders = { queueDue: jest.fn(async () => undefined) };

    const slow = scheduler(digests, { kind: DueNotificationKind.COMMISSIONER_NOTICES }).runSweep();
    await scheduler(reminders, { kind: DueNotificationKind.ENTRY_REMINDERS }).runSweep();

    expect(reminders.queueDue).toHaveBeenCalledTimes(1);
    finishDigests();
    await slow;
    expect(digests.queueDue).toHaveBeenCalledTimes(1);
  });

  it('queues nothing when another server task holds the kind\'s lock', async () => {
    const notifications = { queueDue: jest.fn(async () => undefined) };
    const jobLock = heldElsewhere();

    await scheduler(notifications, { jobLock }).runSweep();

    expect(jobLock.keys).toEqual(['notifications-due:ENTRY_REMINDERS']);
    expect(notifications.queueDue).not.toHaveBeenCalled();
  });

  describe('on its timer', () => {
    beforeEach(() => jest.useFakeTimers({ now: SWEPT_AT }));
    afterEach(() => jest.useRealTimers());

    it('sweeps at the time on the clock, first at the time its lock key gives and then every interval, until stopped', async () => {
      const notifications = { queueDue: jest.fn(async () => undefined) };
      const due = runnableSweep((sweeps) => new DueNotificationsScheduler({ intervalMs: EVERY_MS, now: () => new Date(), sweeps, unitOfWork: passThroughUnitOfWork, kind: DueNotificationKind.ENTRY_REMINDERS, notifications, jobLock: heldHere() }));
      const firstAfterMs = firstRunAfterMsOf(JobLockKey.NOTIFICATIONS_DUE_ENTRY_REMINDERS, SPREAD_MS);

      due.start();
      await jest.advanceTimersByTimeAsync(firstAfterMs);

      expect(notifications.queueDue).toHaveBeenCalledWith(new Date(SWEPT_AT.getTime() + firstAfterMs));
      await jest.advanceTimersByTimeAsync(EVERY_MS);
      expect(notifications.queueDue).toHaveBeenCalledTimes(2);
      due.stop();
      await jest.advanceTimersByTimeAsync(2 * EVERY_MS);
      expect(notifications.queueDue).toHaveBeenCalledTimes(2);
    });

    it('starts a sweep for each kind, each running once within the first minute', async () => {
      const kinds = Object.values(DueNotificationKind)
        .map((kind) => ({ kind, notifications: { queueDue: jest.fn(async () => undefined) } }));
      const schedulers = dueNotificationsSchedulersOf(kinds, { intervalMs: EVERY_MS, now: () => new Date(), unitOfWork: passThroughUnitOfWork, jobLock: heldHere(), sweeps: lockedSweeps(testJobStarts, { recheckMs: SPREAD_MS }) });

      schedulers.forEach((due) => due.start());
      await jest.advanceTimersByTimeAsync(SPREAD_MS);

      expect(kinds.map(({ notifications }) => notifications.queueDue.mock.calls.length)).toEqual(kinds.map(() => 1));
      schedulers.forEach((due) => due.stop());
    });
  });
});
