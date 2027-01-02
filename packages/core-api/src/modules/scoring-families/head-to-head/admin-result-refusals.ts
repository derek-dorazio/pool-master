/**
 * Why a root admin's entry of a head-to-head result is refused before any value is typed (#3284):
 * the one rule of `MatchResultService`'s writes, which word each refusal, and of the results read,
 * which offers an entry exactly where the write takes one. A refusal the value itself decides is
 * the write's alone.
 */
import type { CodedError, SportEventRoundMatchResults } from '@poolmaster/shared/domain';
import { AdminOverrideFact, eventTakesAdminResults, gameScoreOf, isEventReleased, isMatchStarted, MatchEnding, MatchStatus } from '@poolmaster/shared/domain';
import { sidePeriodScoresOf } from '../../admin-overrides/fact-policies';

type RefusalCode<Code extends CodedError['code']> = Code | null;

/**
 * Whether the event takes a root admin's result at all (`eventTakesAdminResults`, #3798): past its
 * correction window too, not once it is cancelled, and a draft only while it plays rounds of games alone.
 */
export function adminResultsRefusalOf(event: Parameters<typeof eventTakesAdminResults>[0]): RefusalCode<'SPORT_EVENT_NOT_RELEASED' | 'SPORT_EVENT_TAKES_NO_SCORES'> {
  if (eventTakesAdminResults(event)) return null;
  return isEventReleased(event) ? 'SPORT_EVENT_TAKES_NO_SCORES' : 'SPORT_EVENT_NOT_RELEASED';
}

/** Whether the match was decided by a walkover, which has no score. */
export function isWalkover(match: Pick<SportEventRoundMatchResults, 'status' | 'ending'>): boolean {
  return match.status === MatchStatus.COMPLETED && match.ending === MatchEnding.WALKOVER;
}

/**
 * Whether a side of the Game takes this score. Its periods: before the Game begins too, but not on
 * a walkover that holds none to clear. Its final: once the Game has begun, and on a decided single
 * game, whose result the final changes, only where that result can be written again: in a released
 * event, never a walkover's, and with the other side's score stored, since one score alone is no result.
 */
export function sideScoreRefusalOf(
  event: Parameters<typeof isEventReleased>[0],
  match: Pick<SportEventRoundMatchResults, 'status' | 'ending' | 'sides'> & { slot: Pick<SportEventRoundMatchResults['slot'], 'seriesGames'> },
  game: SportEventRoundMatchResults['games'][number],
  sideNumber: number,
  fact: typeof AdminOverrideFact.GAME_SIDE_SCORE | typeof AdminOverrideFact.GAME_PERIOD_SCORES,
): RefusalCode<'MATCH_SIDES_NOT_SET' | 'MATCH_CANCELLED' | 'MATCH_PERIOD_INVALID' | 'GAME_NOT_UNDER_WAY' | 'SPORT_EVENT_NOT_RELEASED' | 'MATCH_RESULT_INVALID'> {
  if (match.sides.some((side) => side.sportEventParticipantId === null)) return 'MATCH_SIDES_NOT_SET';
  if (match.status === MatchStatus.CANCELLED || game.status === MatchStatus.CANCELLED) return 'MATCH_CANCELLED';
  if (fact === AdminOverrideFact.GAME_PERIOD_SCORES) {
    return isWalkover(match) && (sidePeriodScoresOf(game, sideNumber) ?? []).length === 0 ? 'MATCH_PERIOD_INVALID' : null;
  }
  if (!isMatchStarted(game.status)) return 'GAME_NOT_UNDER_WAY';
  if (match.slot.seriesGames !== 1 || match.status !== MatchStatus.COMPLETED) return null;
  if (!isEventReleased(event)) return 'SPORT_EVENT_NOT_RELEASED';
  const otherSideUnscored = match.sides.some((side) => side.sideNumber !== sideNumber && gameScoreOf(game, side.sideNumber) === null);
  return isWalkover(match) || otherSideUnscored ? 'MATCH_RESULT_INVALID' : null;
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
