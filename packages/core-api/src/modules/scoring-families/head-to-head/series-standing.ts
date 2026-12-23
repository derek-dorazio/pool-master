/**
 * A best-of series' standing from its Games (#1545, #3284 F5): each side's Games won, and the side
 * that has won more than half of the series' games. The one count of a series: the score sync's
 * writer counts a series this way from the Games as its batch leaves them, and a root admin's
 * corrected final on a series Game counts it the same way, from the Games as the correction leaves
 * them, so the two never disagree on who won a series.
 */
import { MatchStatus, seriesWinsNeeded, type SportEventRoundMatch } from '@poolmaster/shared/domain';

/** What the count reads of the series' match: its length, from its slot, and its sides. */
export interface SeriesMatch {
  slot: Pick<SportEventRoundMatch['slot'], 'seriesGames'>;
  sides: readonly Pick<SportEventRoundMatch['sides'][number], 'sideNumber'>[];
}

/** A Game of the series as the count reads it: its status and the side that won it, if any. */
export interface SeriesGameState {
  id: string;
  status: MatchStatus;
  winnerSideNumber: number | null;
}

/** A series counted from its Games: each side's Games won, its winner once decided, and whether any Game has started. */
export interface SeriesCount {
  /** Games won, by side number. */
  wins: ReadonlyMap<number, number>;
  /** The side that has won more than half of the series' games, or null while it is still on. */
  winnerSideNumber: number | null;
  /** Whether any of its Games has started. */
  started: boolean;
}

/**
 * The series counted from its Games, or null where they have more decided games than the series
 * can have: more than its length, or a side past the wins it takes (5-0 in a best of seven is as
 * wrong as an eighth game). The feed and the bracket disagree there, and nothing is decided from it.
 */
export function seriesStandingOf(match: SeriesMatch, games: readonly SeriesGameState[]): SeriesCount | null {
  const length = match.slot.seriesGames;
  const winners = games.flatMap((game) => (game.status === MatchStatus.COMPLETED && game.winnerSideNumber !== null ? [game.winnerSideNumber] : []));
  const wins = new Map(match.sides.map(({ sideNumber }) => [sideNumber, winners.filter((winner) => winner === sideNumber).length]));
  const needed = seriesWinsNeeded(length);
  if (winners.length > length || Math.max(...wins.values()) > needed) return null;
  return {
    wins,
    winnerSideNumber: [...wins].find(([, won]) => won >= needed)?.[0] ?? null,
    started: games.some((game) => game.status === MatchStatus.IN_PROGRESS || game.status === MatchStatus.COMPLETED),
  };
}
