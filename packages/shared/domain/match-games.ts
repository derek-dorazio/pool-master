/**
 * Facts about a match read from its Games (#2047). A match keeps no completion time or
 * neutral-site flag of its own: each is its Games', and every reader takes it from here.
 */

import { HomeAway, MatchStatus } from '@poolmaster/contract';
import { homeAwayOf, matchHomeAwayOf } from './match-sides';
import type { SportEventRoundMatchSchedule, SportEventRoundMatchScheduledGame } from './sport-catalog-types';

type MatchWithGames = Pick<SportEventRoundMatchSchedule, 'status' | 'games'>;

/**
 * When the match's result was recorded: the latest completion time among its Games, once the
 * match is COMPLETED. Null in any other status.
 */
export function matchCompletedAt(match: MatchWithGames): Date | null {
  if (match.status !== MatchStatus.COMPLETED) return null;
  const times = match.games.flatMap((game) => (game.completedAt === null ? [] : [game.completedAt.getTime()]));
  return times.length === 0 ? null : new Date(Math.max(...times));
}

/** Neither side is at home in any of the match's Games: screens then say "vs" rather than "at". */
export function matchIsNeutralSite(match: Pick<SportEventRoundMatchSchedule, 'games'>): boolean {
  return match.games.length > 0 && match.games.every((game) => game.isNeutralSite);
}

/** Two sides in the order a schedule names them, and whether they meet at a neutral site ("vs") or one hosts ("at"). */
export interface ScheduleNaming<Side> {
  isNeutralSite: boolean;
  sides: Side[];
}

/**
 * The one rule for the order a schedule names two sides in: the side playing away first ("away at
 * home"), and side 1 first where neither side is home or away. An undecided side keeps its place.
 *
 * The order is a property of a sport or league. Every one Poolmaster plays names its games this way;
 * if one ever differs, read its order from the model here, never by a branch on the sport.
 */
function inScheduleOrder<Side extends { sideNumber: number }>(sides: readonly Side[], homeAwayOn: (sideNumber: number) => HomeAway): Side[] {
  const rank = (side: Side) => (homeAwayOn(side.sideNumber) === HomeAway.AWAY ? 0 : 1);
  return [...sides].sort((left, right) => rank(left) - rank(right) || left.sideNumber - right.sideNumber);
}

/** How a schedule names a match: by where its sides play Game 1, found by its number, so a series is named as its opener is. */
export function matchScheduleNaming<Side extends { sideNumber: number }>(match: Pick<SportEventRoundMatchSchedule, 'games'> & { sides: readonly Side[] }): ScheduleNaming<Side> {
  return { isNeutralSite: matchIsNeutralSite(match), sides: inScheduleOrder(match.sides, (sideNumber) => matchHomeAwayOf(match, sideNumber)) };
}

/**
 * How a schedule names one Game: by where the sides play it, so a series' later Games follow their
 * own host. `sides` are the rows to order: the match's sides, or the Game's results.
 */
export function gameScheduleNaming<Side extends { sideNumber: number }>(game: Pick<SportEventRoundMatchScheduledGame, 'sides' | 'isNeutralSite'>, sides: readonly Side[]): ScheduleNaming<Side> {
  return { isNeutralSite: game.isNeutralSite, sides: inScheduleOrder(sides, (sideNumber) => homeAwayOf(game, sideNumber)) };
}
