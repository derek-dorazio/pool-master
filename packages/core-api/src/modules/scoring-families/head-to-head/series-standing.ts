/**
 * A series' standing from its Games (#1545, #3284 F5, #3839): each side's series score and the
 * side that has won it, by the slot's format. A best-of series is won by the side that has won
 * more than half of its games; a tie over legs by the side with more goals once every leg is
 * final, a level aggregate by the last leg's shoot-out. The one decider of a series: the score
 * sync's writer counts a series this way from the Games as its batch leaves them, and a root
 * admin's corrected final on a series Game counts it the same way, from the Games as the
 * correction leaves them, so the two never disagree on who won a series.
 */
import { SeriesFormat } from '@poolmaster/contract';
import { MatchStatus, seriesScoresOf, seriesWinsNeeded, soleItem, type SeriesGameState, type SeriesMatch } from '@poolmaster/shared/domain';

export type { SeriesGameState, SeriesMatch } from '@poolmaster/shared/domain';

/** A series counted from its Games: each side's series score, its winner once decided, and whether any Game has started. */
export interface SeriesCount {
  /** Each side's series score, by side number (`seriesScoresOf`): Games won, or goals over the legs. */
  scores: ReadonlyMap<number, number>;
  /** The side that has won the series, or null while it is still on. */
  winnerSideNumber: number | null;
  /**
   * Each side's kicks in the shoot-out that decided a tie level on goals, by side number: its last
   * leg's (#3839). Null for every other series. Never part of `scores`.
   */
  shootoutScores: ReadonlyMap<number, number> | null;
  /** Whether any of its Games has started. */
  started: boolean;
}

/**
 * The series counted from its Games, or null where its Games do not fit it, so nothing is decided
 * from them and the feed and the bracket disagree: more decided games than the series can have
 * (more than its length, or a side past the wins it takes: 5-0 in a best of seven is as wrong as an
 * eighth game), or a leg of a tie cancelled, which leaves the tie fewer legs than it is played over.
 */
export function seriesStandingOf(match: SeriesMatch, games: readonly SeriesGameState[]): SeriesCount | null {
  const decision = seriesDecisionOf(match, games);
  if (decision === UNFIT) return null;
  return {
    scores: seriesScoresOf(match, games),
    ...decision,
    started: games.some((game) => game.status === MatchStatus.IN_PROGRESS || game.status === MatchStatus.COMPLETED),
  };
}

/** Games that do not fit their series. */
const UNFIT = Symbol('unfit');

/** Who has won a series, and the shoot-out that decided a level tie. */
type SeriesDecision = Pick<SeriesCount, 'winnerSideNumber' | 'shootoutScores'>;

/** Still on: no side has won it yet. */
const UNDECIDED: SeriesDecision = { winnerSideNumber: null, shootoutScores: null };

/** Who has won the series, or UNFIT where its Games do not fit it. */
function seriesDecisionOf(match: SeriesMatch, games: readonly SeriesGameState[]): SeriesDecision | typeof UNFIT {
  const length = match.slot.seriesGames;
  const format: SeriesFormat = match.slot.seriesFormat;
  switch (format) {
    case SeriesFormat.SINGLE_GAME:
    case SeriesFormat.BEST_OF: {
      const decided = games.filter((game) => game.status === MatchStatus.COMPLETED && game.winnerSideNumber !== null).length;
      const wins = seriesScoresOf(match, games);
      const needed = seriesWinsNeeded(length);
      if (decided > length || Math.max(...wins.values()) > needed) return UNFIT;
      return { winnerSideNumber: [...wins].find(([, won]) => won >= needed)?.[0] ?? null, shootoutScores: null };
    }
    case SeriesFormat.AGGREGATE: {
      const played = games.filter((game) => game.status === MatchStatus.COMPLETED);
      if (played.length > length || games.some((game) => game.status === MatchStatus.CANCELLED)) return UNFIT;
      // Every leg final with both sides scored, the last among them: until then, nothing is decided, however far ahead a side is.
      const scored = (game: SeriesGameState) => game.sides.length > 0 && game.sides.every((side) => side.score !== null);
      const lastLeg = played.find((game) => game.gameNumber === length);
      if (lastLeg === undefined || played.length < length || !played.every(scored)) return UNDECIDED;
      const goals = [...seriesScoresOf(match, games)];
      const most = Math.max(...goals.map(([, scored]) => scored));
      const ahead = soleItem(goals.filter(([, scored]) => scored === most));
      if (ahead !== undefined) return { winnerSideNumber: ahead[0], shootoutScores: null };
      // Level on goals: the last leg's shoot-out decides the tie; it is never added to the aggregate.
      const kicks = lastLeg.sides.flatMap((side): [number, number][] => (side.shootoutScore === null ? [] : [[side.sideNumber, side.shootoutScore]]));
      const mostKicks = Math.max(...kicks.map(([, scored]) => scored));
      const shootoutWinner = kicks.length === lastLeg.sides.length ? soleItem(kicks.filter(([, scored]) => scored === mostKicks)) : undefined;
      return shootoutWinner === undefined ? UNDECIDED : { winnerSideNumber: shootoutWinner[0], shootoutScores: new Map(kicks) };
    }
  }
}
