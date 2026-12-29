/** What every kept leaderboard (#4097) gains when it is answered: the times, worked out for that answer alone. */
import type { BoardCheckTimes } from '../modules/contests/contest-status-check';

/** A leaderboard read (#3114) as the API answers it: the kept board, with when this answer was made and when to ask again. */
export function toBoardReadResponse<Board extends object>({ board, times: { answeredAt, checkAgainAt } }: { board: Board; times: BoardCheckTimes }): Board & { answeredAt: string; checkAgainAt: string | null } {
  return { ...board, answeredAt: answeredAt.toISOString(), checkAgainAt: checkAgainAt?.toISOString() ?? null };
}
