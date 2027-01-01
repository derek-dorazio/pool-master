import type { ContestDetailDto, ContestStatusDto, ContestStatusResponse } from '@/lib/api';

/** The status check's answer for a contest as its own read answers it: nothing changed, and nothing left to watch for. */
export function contestStatusFixture(contest: ContestDetailDto, overrides: Partial<ContestStatusDto> = {}): ContestStatusResponse {
  return {
    contestStatus: {
      contestId: contest.id,
      status: contest.status,
      locksAt: contest.locksAt ?? null,
      startsAt: contest.startsAt ?? null,
      drawnAt: contest.drawnAt ?? null,
      updatedAt: contest.updatedAt,
      answeredAt: '2026-04-01T12:00:00.000Z',
      checkAgainAt: null,
      ...overrides,
    },
  };
}
