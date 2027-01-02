/** The times an answer that says when to read it again carries, worked out for that answer alone. */
import type { CheckTimes } from '@poolmaster/shared/domain';
import type { ContestTopStandingsResponse } from '@poolmaster/shared/dto';
import type { ContestTopStandingsView } from '../modules/contests/service';

/** When an answer was made and when to ask again, as every answer that carries them sends them. */
export function toCheckTimes({ answeredAt, checkAgainAt }: CheckTimes): { answeredAt: string; checkAgainAt: string | null } {
  return { answeredAt: answeredAt.toISOString(), checkAgainAt: checkAgainAt?.toISOString() ?? null };
}

/** A leaderboard read (#3114) as the API answers it: the kept board (#4097), with when this answer was made and when to ask again. */
export function toBoardReadResponse<Board extends object>({ board, times }: { board: Board; times: CheckTimes }): Board & { answeredAt: string; checkAgainAt: string | null } {
  return { ...board, ...toCheckTimes(times) };
}

/** The top of a contest's leaderboard (#4267): a few values of each board row as the board's own mapper made them, and whose each is. */
export function toContestTopStandingsResponse({ contestId, ranksEntries, standings, times }: ContestTopStandingsView): ContestTopStandingsResponse {
  return {
    contestId,
    ranksEntries,
    entries: standings.map(({ entry, isMine }) => ({ entryId: entry.id, name: entry.name, displayPosition: entry.displayPosition, totalText: entry.totalText, isMine })),
    ...toCheckTimes(times),
  };
}
