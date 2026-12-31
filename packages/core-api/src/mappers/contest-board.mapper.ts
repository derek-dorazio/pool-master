/** The times an answer that says when to read it again carries, worked out for that answer alone. */
import type { BoardCheckTimes } from '../modules/contests/contest-status-check';

/** When an answer was made and when to ask again, as every answer that carries them sends them. */
export function toCheckTimes({ answeredAt, checkAgainAt }: BoardCheckTimes): { answeredAt: string; checkAgainAt: string | null } {
  return { answeredAt: answeredAt.toISOString(), checkAgainAt: checkAgainAt?.toISOString() ?? null };
}

/** A leaderboard read (#3114) as the API answers it: the kept board (#4097), with when this answer was made and when to ask again. */
export function toBoardReadResponse<Board extends object>({ board, times }: { board: Board; times: BoardCheckTimes }): Board & { answeredAt: string; checkAgainAt: string | null } {
  return { ...board, ...toCheckTimes(times) };
}
