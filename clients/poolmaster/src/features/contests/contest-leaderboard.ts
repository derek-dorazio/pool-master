import type { ApiErrorCode } from '@poolmaster/contract';
import { hasErrorCode } from '@/lib/errors';

/**
 * The refusals a contest leaderboard can meet, the roster and the bracket board alike: a second
 * read gives the same answer, so the board says why instead of offering Try again.
 */
export const LEADERBOARD_REFUSAL_CODES: readonly ApiErrorCode[] = [
  'CONTEST_LEADERBOARD_PICKS_HIDDEN',
  'LEAGUE_MEMBERSHIP_REQUIRED',
  'LEAGUE_MEMBERSHIP_INACTIVE',
];

/** The refusal a failed board read met; undefined for a failure another read may get past. */
export function leaderboardRefusalOf(error: unknown): ApiErrorCode | undefined {
  return LEADERBOARD_REFUSAL_CODES.find((code) => hasErrorCode(error, code));
}
