import { HomeAway, MatchSideOutcome } from '@poolmaster/contract';
import type { GamePicksResponse, GameSideResultDto, SportEventRoundMatchDto, SportEventRoundMatchGameDto, SportEventRoundMatchSideDto } from './api';

/**
 * Reading a match on its sides (#2184): each side by its number, the team on it, its result, and
 * where it played game 1. Every screen that shows a match reads it through these, so none of them
 * reaches into the sides list on its own. The facts are the API's; these only look them up.
 */

type MatchSides = Pick<SportEventRoundMatchDto, 'sides'>;
type GamePickSideDto = GamePicksResponse['games'][number]['sides'][number];

/** A match's side by its number. */
function sideOn(match: MatchSides, sideNumber: number): SportEventRoundMatchSideDto | undefined {
  return match.sides.find((side) => side.sideNumber === sideNumber);
}

/** The field row on a side, or null while the side is undecided. */
export function teamOn(match: MatchSides, sideNumber: number): string | null {
  return sideOn(match, sideNumber)?.sportEventParticipantId ?? null;
}

/** A side as any match read carries it: its number and how it came out. */
type DecidedSide = Pick<SportEventRoundMatchSideDto, 'sideNumber' | 'outcome'>;

/** The side playing against the given one. */
export function opposingSide<Side extends DecidedSide>(match: { sides: readonly Side[] }, sideNumber: number): Side | undefined {
  return match.sides.find((side) => side.sideNumber !== sideNumber);
}

/** The side whose outcome is WON, or undefined while undecided and for a game left level. */
export function winningSide<Side extends DecidedSide>(match: { sides: readonly Side[] }): Side | undefined {
  return match.sides.find((side) => side.outcome === MatchSideOutcome.WON);
}

/** Whether a decided game ended level: both sides TIED. */
export function isTied(match: { sides: readonly DecidedSide[] }): boolean {
  return match.sides.length > 0 && match.sides.every((side) => side.outcome === MatchSideOutcome.TIED);
}

/** A match's game 1: a single game's only game, a series' opener. */
export function gameOne(match: Pick<SportEventRoundMatchDto, 'games'>): SportEventRoundMatchGameDto | undefined {
  return match.games.find((game) => game.gameNumber === 1);
}

/** One side's result in a game. */
export function sideResultIn(game: SportEventRoundMatchGameDto | undefined, sideNumber: number): GameSideResultDto | undefined {
  return game?.sideResults.find((result) => result.sideNumber === sideNumber);
}

/** Two sides in the order a schedule names them, and whether a "vs" joins them in place of "at". */
export interface BilledSides<Side> {
  first: Side | undefined;
  second: Side | undefined;
  isNeutralSite: boolean;
}

/**
 * Sides in the order a schedule names them, "away at home", from where each plays: the side
 * playing away first. Where neither side is home or away (HomeAway NONE, a neutral site), side 1
 * first, and the two are joined by "vs".
 */
function billInOrder<Side extends { sideNumber: number }>(sides: readonly Side[], homeAway: (side: Side) => HomeAway): BilledSides<Side> {
  // The side playing away first, else side 1 (a neutral site).
  const first = sides.find((side) => homeAway(side) === HomeAway.AWAY) ?? sides.find((side) => side.sideNumber === 1);
  return {
    first,
    second: sides.find((side) => side !== first),
    isNeutralSite: sides.every((side) => homeAway(side) === HomeAway.NONE),
  };
}

/** A match's two sides as a schedule bills them, from where each side plays game 1. */
export function billedSides(match: Pick<SportEventRoundMatchDto, 'sides' | 'games'>): BilledSides<SportEventRoundMatchSideDto> {
  const game = gameOne(match);
  return billInOrder(match.sides, (side) => sideResultIn(game, side.sideNumber)?.homeAway ?? HomeAway.NONE);
}

/** The two sides of a game whose read says where each plays (a pick screen's, #2016, a pick'em board's, a squares game choice's), as a schedule bills them. */
export function billedPickSides<Side extends Pick<GamePickSideDto, 'sideNumber' | 'homeAway'>>(game: { sides: readonly Side[] }): BilledSides<Side> {
  return billInOrder(game.sides, (side) => side.homeAway);
}
