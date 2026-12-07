import { describe, expect, it, jest } from '@jest/globals';
import { BackgroundJobStatus, BackgroundJobType, ContestType } from '@poolmaster/shared/domain';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import { JobLeaderboardRebuilds, LeaderboardRebuildSubject, rebuildLeaderboardsJobHandler } from '../../../packages/core-api/src/modules/contests/leaderboard-rebuild-job-requests';
import {
  LEADERBOARD_BOARD_FORMAT,
  LEADERBOARD_SNAPSHOT_MAX_AGE_MS,
  isSnapshotCurrent,
  leaderboardKindOf,
  LeaderboardKind,
  nextKickoffAfter,
  readLeaderboardSnapshotMaxAgeMs,
} from '../../../packages/core-api/src/modules/contests/leaderboard-snapshots';
import { inMemoryBackgroundJobs, type InMemoryBackgroundJobs, testCurrentJobStart } from '../../support/in-memory-background-jobs';

function setup() {
  const jobs = inMemoryBackgroundJobs();
  const queue = new BackgroundJobQueue({ jobs, currentStart: testCurrentJobStart });
  const runner = { wake: jest.fn() };
  queue.wakes(runner);
  return { jobs, queue, runner, rebuilds: new JobLeaderboardRebuilds(queue) };
}

const waiting = (jobs: InMemoryBackgroundJobs) => jobs.rows
  .filter((row) => row.status === BackgroundJobStatus.QUEUED)
  .map((row) => ({ type: row.type, payload: row.payload }));

describe('JobLeaderboardRebuilds', () => {
  it('queues one rebuild job per event a burst of writes names, however often each is named', async () => {
    const { jobs, rebuilds, runner } = setup();

    await rebuilds.eventsChanged(['event-1', 'event-1', 'event-2']);
    await rebuilds.eventsChanged(['event-1']);

    expect(waiting(jobs)).toEqual([
      { type: BackgroundJobType.REBUILD_LEADERBOARDS, payload: { subject: LeaderboardRebuildSubject.EVENT, id: 'event-1' } },
      { type: BackgroundJobType.REBUILD_LEADERBOARDS, payload: { subject: LeaderboardRebuildSubject.EVENT, id: 'event-2' } },
    ]);
    expect(runner.wake).toHaveBeenCalledTimes(2);
  });

  it('queues one more rebuild for a write made while the event\'s rebuild runs, so that write is not missed', async () => {
    const { jobs, rebuilds } = setup();
    await rebuilds.eventsChanged(['event-1']);

    // The runner claims the waiting job, which releases its key, as a rebuild starting does.
    await jobs.claimDue({ now: new Date(Date.now() + 1_000), limit: 10, leaseUntil: new Date(Date.now() + 60_000) });
    await rebuilds.eventsChanged(['event-1']);
    await rebuilds.eventsChanged(['event-1']);

    expect(jobs.rows.map((row) => row.status)).toEqual([BackgroundJobStatus.RUNNING, BackgroundJobStatus.QUEUED]);
  });

  it('queues one rebuild job per contest a read found a stale stored board for, however often each is named (#1788)', async () => {
    const { jobs, rebuilds } = setup();

    await rebuilds.contestsChanged(['contest-1', 'contest-2', 'contest-1']);
    await rebuilds.contestsChanged(['contest-2']);

    expect(waiting(jobs)).toEqual([
      { type: BackgroundJobType.REBUILD_LEADERBOARDS, payload: { subject: LeaderboardRebuildSubject.CONTEST, id: 'contest-1' } },
      { type: BackgroundJobType.REBUILD_LEADERBOARDS, payload: { subject: LeaderboardRebuildSubject.CONTEST, id: 'contest-2' } },
    ]);
  });

  it('writes nothing and wakes nothing when a write named no event', async () => {
    const { jobs, rebuilds, runner } = setup();

    await rebuilds.eventsChanged([]);

    expect(jobs.rows).toEqual([]);
    expect(runner.wake).not.toHaveBeenCalled();
  });
});

describe('rebuildLeaderboardsJobHandler (#2691)', () => {
  function handler() {
    const { jobs, queue } = setup();
    const findKeysByContestsOrEvents = jest.fn(async (_contestIds: readonly string[], _sportEventIds: readonly string[]) => [
      { contestId: 'contest-1', contestSeasonSlotId: null },
      { contestId: 'contest-1', contestSeasonSlotId: 'slot-1' },
      { contestId: 'contest-2', contestSeasonSlotId: null },
    ]);
    const rebuildLeaderboardSnapshots = jest.fn(async (_changes: { sportEventIds: readonly string[]; contestIds: readonly string[] }) => 3);
    const run = rebuildLeaderboardsJobHandler({ snapshots: { findKeysByContestsOrEvents }, jobs: queue, rebuilder: { rebuildLeaderboardSnapshots } });
    return { jobs, run, findKeysByContestsOrEvents, rebuildLeaderboardSnapshots };
  }

  it('turns an event\'s rebuild into one rebuild job per contest with boards on it, building none itself, with one read however many contests', async () => {
    const { jobs, run, findKeysByContestsOrEvents, rebuildLeaderboardSnapshots } = handler();

    await expect(run({ subject: LeaderboardRebuildSubject.EVENT, id: 'event-1' })).resolves.toEqual({ changedCount: 2 });

    expect(findKeysByContestsOrEvents.mock.calls).toEqual([[[], ['event-1']]]);
    expect(rebuildLeaderboardSnapshots).not.toHaveBeenCalled();
    expect(waiting(jobs)).toEqual([
      { type: BackgroundJobType.REBUILD_LEADERBOARDS, payload: { subject: 'CONTEST', id: 'contest-1' } },
      { type: BackgroundJobType.REBUILD_LEADERBOARDS, payload: { subject: 'CONTEST', id: 'contest-2' } },
    ]);
  });

  it('queues no second job for a contest still waiting when the event\'s job runs again', async () => {
    const { jobs, run } = handler();

    await run({ subject: LeaderboardRebuildSubject.EVENT, id: 'event-1' });
    await run({ subject: LeaderboardRebuildSubject.EVENT, id: 'event-1' });

    expect(waiting(jobs)).toHaveLength(2);
  });

  it('rebuilds a contest\'s own boards in its job', async () => {
    const { run, rebuildLeaderboardSnapshots } = handler();

    await expect(run({ subject: LeaderboardRebuildSubject.CONTEST, id: 'contest-9' })).resolves.toEqual({ changedCount: 3 });
    expect(rebuildLeaderboardSnapshots).toHaveBeenCalledWith({ sportEventIds: [], contestIds: ['contest-9'] });
  });
});

describe('isSnapshotCurrent', () => {
  const contestUpdatedAt = new Date('2026-11-07T20:00:00.000Z');
  const computedFrom = new Date('2026-11-07T21:00:00.000Z');
  const later = (ms: number) => new Date(computedFrom.getTime() + ms);
  const stored = { boardFormat: LEADERBOARD_BOARD_FORMAT, computedFrom, validUntil: null, contestUpdatedAt };

  it('answers a read with the stored board until it reaches the max age, then not', () => {
    expect(isSnapshotCurrent(stored, { updatedAt: contestUpdatedAt }, later(LEADERBOARD_SNAPSHOT_MAX_AGE_MS - 1), LEADERBOARD_SNAPSHOT_MAX_AGE_MS)).toBe(true);
    expect(isSnapshotCurrent(stored, { updatedAt: contestUpdatedAt }, later(LEADERBOARD_SNAPSHOT_MAX_AGE_MS), LEADERBOARD_SNAPSHOT_MAX_AGE_MS)).toBe(false);
  });

  it('is no longer current once the next event it does not show has started', () => {
    const withNextEvent = { ...stored, validUntil: later(60_000) };

    expect(isSnapshotCurrent(withNextEvent, { updatedAt: contestUpdatedAt }, later(59_999), LEADERBOARD_SNAPSHOT_MAX_AGE_MS)).toBe(true);
    expect(isSnapshotCurrent(withNextEvent, { updatedAt: contestUpdatedAt }, later(60_000), LEADERBOARD_SNAPSHOT_MAX_AGE_MS)).toBe(false);
  });

  it('is no longer current once the contest itself changed, such as completing at settlement', () => {
    expect(isSnapshotCurrent(stored, { updatedAt: later(1) }, later(2), LEADERBOARD_SNAPSHOT_MAX_AGE_MS)).toBe(false);
  });

  it('is never current when it was stored under an older board format, such as before a deploy that added a field the response must carry', () => {
    const olderFormat = { ...stored, boardFormat: LEADERBOARD_BOARD_FORMAT - 1 };

    expect(isSnapshotCurrent(olderFormat, { updatedAt: contestUpdatedAt }, later(1), LEADERBOARD_SNAPSHOT_MAX_AGE_MS)).toBe(false);
  });

  it('stays current when stored under a newer board format, so a task still on older code mid-deploy serves it rather than rebuilding it under its own', () => {
    const newerFormat = { ...stored, boardFormat: LEADERBOARD_BOARD_FORMAT + 1 };

    expect(isSnapshotCurrent(newerFormat, { updatedAt: contestUpdatedAt }, later(1), LEADERBOARD_SNAPSHOT_MAX_AGE_MS)).toBe(true);
  });
});

describe('nextKickoffAfter', () => {
  const now = new Date('2026-11-08T18:00:00.000Z');
  const at = (hours: number) => new Date(now.getTime() + hours * 3_600_000);

  it('is the soonest event or game start still to come, skipping those already started and games with no date', () => {
    expect(nextKickoffAfter(now, [{ startDate: at(-48) }, { startDate: at(72) }], [{ scheduledDate: at(-1) }, { scheduledDate: null }, { scheduledDate: at(5) }]))
      .toEqual(at(5));
  });

  it('is null once everything has started, so only a write changes the board', () => {
    expect(nextKickoffAfter(now, [{ startDate: at(-48) }], [{ scheduledDate: now }])).toBeNull();
  });
});

describe('leaderboardKindOf', () => {
  it('stores lineup contests as the roster board, each prediction format as its own, and squares as none', () => {
    expect(Object.fromEntries(Object.values(ContestType).map((contestType) => [contestType, leaderboardKindOf({ contestType })]))).toEqual({
      [ContestType.TIERED]: LeaderboardKind.ROSTER,
      [ContestType.BUDGET_PICK]: LeaderboardKind.ROSTER,
      [ContestType.RANDOM_DRAW]: LeaderboardKind.ROSTER,
      [ContestType.CLUTCH_CARD]: LeaderboardKind.ROSTER,
      [ContestType.BRACKET]: LeaderboardKind.BRACKET,
      [ContestType.PICK_EM]: LeaderboardKind.PICK_EM,
      [ContestType.SURVIVOR]: LeaderboardKind.SURVIVOR,
      [ContestType.SQUARES]: null,
    });
  });
});

describe('leaderboard snapshot settings', () => {
  it('keeps a stored board up to 5 minutes when the max age is unset', () => {
    expect(readLeaderboardSnapshotMaxAgeMs({ LEADERBOARD_SNAPSHOT_MAX_AGE_MS: '' })).toBe(300_000);
  });
});
