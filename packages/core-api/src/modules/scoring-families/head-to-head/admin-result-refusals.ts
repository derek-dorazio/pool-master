/**
 * Why a root admin's entry of a head-to-head result is refused before any value is typed (#3284):
 * the one rule of `MatchResultService`'s writes, which word each refusal, and of the results read,
 * which offers an entry exactly where the write takes one. A refusal the value itself decides is
 * the write's alone.
 */
import type { CodedError, SportEventRoundMatchResults } from '@poolmaster/shared/domain';
import { AdminOverrideFact, eventTakesAdminResults, isEventReleased, isMatchStarted, MatchStatus } from '@poolmaster/shared/domain';

type RefusalCode<Code extends CodedError['code']> = Code | null;

/**
 * Whether the event takes a root admin's result at all (`eventTakesAdminResults`, #3798): past its
 * correction window too, not once it is cancelled, and a draft only while it plays rounds of games alone.
 */
export function adminResultsRefusalOf(event: Parameters<typeof eventTakesAdminResults>[0]): RefusalCode<'SPORT_EVENT_NOT_RELEASED' | 'SPORT_EVENT_TAKES_NO_SCORES'> {
  if (eventTakesAdminResults(event)) return null;
  return isEventReleased(event) ? 'SPORT_EVENT_TAKES_NO_SCORES' : 'SPORT_EVENT_NOT_RELEASED';
}

/** Whether a side of the Game takes this score: its final only once the Game has begun, its periods before then too. */
export function sideScoreRefusalOf(
  match: Pick<SportEventRoundMatchResults, 'status' | 'sides'>,
  game: Pick<SportEventRoundMatchResults['games'][number], 'status'>,
  fact: typeof AdminOverrideFact.GAME_SIDE_SCORE | typeof AdminOverrideFact.GAME_PERIOD_SCORES,
): RefusalCode<'MATCH_SIDES_NOT_SET' | 'MATCH_CANCELLED' | 'GAME_NOT_UNDER_WAY'> {
  if (match.sides.some((side) => side.sportEventParticipantId === null)) return 'MATCH_SIDES_NOT_SET';
  if (match.status === MatchStatus.CANCELLED || game.status === MatchStatus.CANCELLED) return 'MATCH_CANCELLED';
  return fact === AdminOverrideFact.GAME_SIDE_SCORE && !isMatchStarted(game.status) ? 'GAME_NOT_UNDER_WAY' : null;
}

/** Whether the match's status is ever written by hand: a series' Games take theirs from the score sync. */
export function takesStatusByHand(match: { slot: Pick<SportEventRoundMatchResults['slot'], 'seriesGames'> }): boolean {
  return match.slot.seriesGames === 1;
}

/** Whether a single game not yet called off can be: not once it has a result, nor where the event's games form a bracket (`formsNoBracket`). */
export function cancelRefusalOf(match: Pick<SportEventRoundMatchResults, 'status'>, inBracket: boolean): RefusalCode<'MATCH_ALREADY_PLAYED' | 'MATCH_IN_BRACKET'> {
  if (match.status === MatchStatus.COMPLETED) return 'MATCH_ALREADY_PLAYED';
  return inBracket ? 'MATCH_IN_BRACKET' : null;
}
