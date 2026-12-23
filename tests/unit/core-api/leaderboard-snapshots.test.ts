import { describe, expect, it } from '@jest/globals';
import { ContestType } from '@poolmaster/shared/domain';
import { LeaderboardRebuildSubject, rebuildLeaderboardsJobHandler } from '../../../packages/core-api/src/modules/contests/leaderboard-rebuild-job-requests';
import { leaderboardKindOf, LeaderboardKind, nextKickoffAfter } from '../../../packages/core-api/src/modules/contests/leaderboard-snapshots';

describe('rebuildLeaderboardsJobHandler (#3114)', () => {
  it('finishes a rebuild job queued before boards moved to the cache, changing nothing, since the next read computes each board from its inputs', async () => {
    const handler = rebuildLeaderboardsJobHandler();

    await expect(handler({ subject: LeaderboardRebuildSubject.EVENT, id: 'event-1' })).resolves.toEqual({ changedCount: 0 });
    await expect(handler({ subject: LeaderboardRebuildSubject.CONTEST, id: 'contest-1' })).resolves.toEqual({ changedCount: 0 });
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
