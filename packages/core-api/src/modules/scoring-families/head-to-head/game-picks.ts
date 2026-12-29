/**
 * Pick'em scoring (#717, the #599 knockout plan §5.5): a week's game picks scored
 * against the games' results. The pure rules, all here:
 *
 * - **A correct pick** names the game's winner. It earns 1 point in a straight-up pool, and its
 *   confidence value in a confidence pool.
 * - **A pick on a lost game, or a team pick on a tie,** earns nothing. A tie has no winner, so every
 *   team pick on it is wrong (an NFL tie scores 0).
 * - **A tie pick** (#792), in a sport that offers one (soccer's draw), is correct when the game ends
 *   level and wrong when either team wins. It is worth what a team pick is.
 * - **Against the spread** (#720) a correct pick names the team that covers: side 1's score plus
 *   its spread (the spread is side 1's, #2046) beats side 2's. A game that lands exactly on the spread is a
 *   push, and every pick on it earns nothing, as does a game completed without its scores, which
 *   cannot be measured against the spread. A game ended early (#825: a retirement, walkover or
 *   default) has no real final score, so its winner covers whatever the score and spread.
 *   Contest setup refuses a week with a game missing its spread, and a released game's spread
 *   can't be cleared, so every game of such a contest has one.
 * - **A cancelled game** is not one of the week's games, so a pick on it is not scored or counted,
 *   even when it was made before the cancellation. A confidence pool keeps the other picks' values
 *   as they were submitted, unrenumbered, so nobody's ranking moves after kickoff.
 * - **The tiebreaker** is the total points of the game the week's slot names as its tiebreaker
 *   (#2048), both teams together: the week's last kickoff, Monday night, by the slot rule. Among
 *   entries with the same points, the one closest to it ranks first (`rankPredictionStandings`).
 */
import {
  MatchEnding,
  MatchStatus,
  matchScoreOf,
  matchSpread,
  leadingParticipantId,
  opposingSideOf,
  winnerParticipantId,
  GamePickBasis,
  PickEmMode,
  PickOutcome,
  type SportEventRoundMatchResults,
  type SportEventRoundMatchStructure,
  soleItem,
} from '@poolmaster/shared/domain';
import type { BracketScore, ScoredBracketPick } from './bracket-picks';
import { holderOf, PickHolderKind, type PickTeamColumns } from './pick-holder';

/**
 * One pick'em pick: the team an entry says wins one game, with its confidence value in a
 * confidence pool. There are no tie picks (#2016): a pick on a game that ends level earns nothing.
 */
export interface GamePick {
  sportEventRoundMatchId: string;
  /**
   * The team picked; null only for a bracket's pick of a play-in-fed seat (10h.2f.2), which the
   * prediction service never takes in a pick'em or survivor pool, and which no game result matches.
   */
  sportEventParticipantId: string | null;
  confidence: number | null;
}

/** A pick that names a team: what every pick of a pick'em or survivor pool is. */
export type TeamPick<Pick extends { sportEventParticipantId: string | null }> = Pick & { sportEventParticipantId: string };

/**
 * A weekly pool's picks as team picks (10h.2f.2). A seat pick is a bracket's only: the prediction
 * service refuses one in a pick'em or survivor pool (PICK_SEAT_NOT_FED), so one here is a broken
 * invariant, thrown, never skipped.
 */
export function weeklyTeamPicks<Pick extends PickTeamColumns>(picks: readonly Pick[]): TeamPick<Pick>[] {
  return picks.map((pick) => {
    const holder = holderOf(pick);
    if (holder.kind !== PickHolderKind.TEAM) throw new Error('A pick\'em or survivor pick names a fed seat, not a team.');
    return { ...pick, sportEventParticipantId: holder.participantId };
  });
}

/** A weekly pool's picks across events as team picks, each with the participant its field row stands for. */
export function weeklySeasonTeamPicks<Pick extends PickTeamColumns & { participantId: string | null }>(picks: readonly Pick[]): Array<TeamPick<Pick> & { participantId: string }> {
  return weeklyTeamPicks(picks).map((pick) => {
    const participant = pick.participantId;
    if (participant === null) throw new Error('A pick\'em or survivor pick names no participant.');
    return { ...pick, participantId: participant };
  });
}

/**
 * Whether a completed game's result is what the pick says: its team won. A tied game has no
 * winner, so no pick on it comes true. Its one caller asks only of a completed game.
 */
function pickCameTrue(game: SportEventRoundMatchStructure, pick: GamePick): boolean {
  const winner = winnerParticipantId(game);
  // A seat pick's null team never equals a winner, so it never comes true here (a bracket scores it by `pickedTeamOf`).
  return winner !== null && winner === pick.sportEventParticipantId;
}

/**
 * How a pool scores its game picks: weighted by its mode, against the spread or straight up
 * (its scoring's pick basis, #2018), and what a correct pick is worth.
 */
export interface GamePickScoring {
  mode: PickEmMode;
  pickBasis: GamePickBasis;
  pointsPerWin: number;
}

/**
 * The team a completed game's result says covered its spread (#720): the winner of a game ended
 * early (#825), else by its scores (`coveringTeamOf`); null for a push.
 * Its one caller asks only of a completed game.
 */
function coverOf(game: SportEventRoundMatchResults): string | null {
  const winner = winnerParticipantId(game);
  return game.ending !== MatchEnding.PLAYED && winner !== null ? winner : coveringTeamOf(game);
}

/**
 * The team a game's scores put over its spread (#720), final or as they stand; null for a push, and
 * for a game without both scores and a spread to measure them by.
 */
function coveringTeamOf(game: SportEventRoundMatchResults): string | null {
  const spread = matchSpread(game);
  const spreadSide = game.sides.find((side) => side.spread !== null);
  if (spread === null || spreadSide === undefined) return null;
  const otherSide = opposingSideOf(game, spreadSide.sideNumber);
  const score = matchScoreOf(game, spreadSide.sideNumber);
  const otherScore = matchScoreOf(game, otherSide.sideNumber);
  if (score === null || otherScore === null) return null;
  const margin = score + spread - otherScore;
  if (margin === 0) return null;
  return margin > 0 ? spreadSide.sportEventParticipantId : otherSide.sportEventParticipantId;
}

/**
 * Whether a pick would come true if its game ended now (#4097): its team is ahead, or covering in a
 * pool against the spread, by the scores that would decide it. Only a game being played is winning;
 * a level game and a push are not.
 */
export function isPickWinningNow(game: SportEventRoundMatchResults, pick: Pick<TeamPick<GamePick>, 'sportEventParticipantId'>, { pickBasis }: Pick<GamePickScoring, 'pickBasis'>): boolean {
  if (game.status !== MatchStatus.IN_PROGRESS) return false;
  const ahead = pickBasis === GamePickBasis.AGAINST_THE_SPREAD ? coveringTeamOf(game) : leadingParticipantId(game);
  return ahead === pick.sportEventParticipantId;
}

/** The completed game with its result, which a pool against the spread is scored by. */
function resultOf(game: SportEventRoundMatchStructure, results: ReadonlyMap<string, SportEventRoundMatchResults>): SportEventRoundMatchResults {
  const result = results.get(game.id);
  if (result === undefined) throw new Error(`Completed game ${game.id} was scored against the spread without its result`);
  return result;
}

/**
 * What a pick is worth when it is correct: the scoring's points per win, times its confidence
 * value in a confidence pool.
 */
function pickValue(pick: GamePick, { mode, pointsPerWin }: GamePickScoring): number {
  return (mode === PickEmMode.CONFIDENCE ? pick.confidence ?? 0 : 1) * pointsPerWin;
}

/**
 * Scores an entry's picks for a week against its games. `games` are the week's games, cancelled
 * ones left out; a pick on a game not among them scores nothing and is not counted. Who won is all
 * a straight-up pick needs, so only a pool against the spread reads a score: `results` holds each
 * of its completed games with its result, by match id, and is empty for any other pool. A completed
 * game missing from it is a broken caller, thrown, never scored as a push.
 */
export function scoreGamePicks(
  games: readonly SportEventRoundMatchStructure[],
  picks: readonly GamePick[],
  scoring: GamePickScoring,
  results: ReadonlyMap<string, SportEventRoundMatchResults>,
): BracketScore {
  const againstTheSpread = scoring.pickBasis === GamePickBasis.AGAINST_THE_SPREAD;
  const gamesById = new Map(games.map((game) => [game.id, game]));
  const scored = new Map<string, ScoredBracketPick>();
  let points = 0;
  let pendingPoints = 0;
  let correctPickCount = 0;
  for (const pick of picks) {
    const game = gamesById.get(pick.sportEventRoundMatchId);
    if (!game) continue;
    const value = pickValue(pick, scoring);
    // A sport with tie picks has no spread pools (contest setup refuses them), so a pick against
    // the spread always names a team.
    const cover = againstTheSpread && game.status === MatchStatus.COMPLETED ? coverOf(resultOf(game, results)) : undefined;
    if (game.status !== MatchStatus.COMPLETED) {
      scored.set(game.id, { outcome: PickOutcome.PENDING, points: null });
      pendingPoints += value;
    } else if (againstTheSpread && cover === null) {
      scored.set(game.id, { outcome: PickOutcome.PUSH, points: 0 });
    } else if (againstTheSpread ? cover === pick.sportEventParticipantId : pickCameTrue(game, pick)) {
      scored.set(game.id, { outcome: PickOutcome.CORRECT, points: value });
      points += value;
      correctPickCount += 1;
    } else {
      scored.set(game.id, { outcome: PickOutcome.BUSTED, points: 0 });
    }
  }
  return {
    points,
    maxPossiblePoints: points + pendingPoints,
    correctPickCount,
    decidedPickCount: [...scored.values()].filter((pick) => pick.outcome !== PickOutcome.PENDING).length,
    picks: scored,
  };
}

/**
 * The tiebreaker game among `games` (#2048): the one game its slot names as the slot's tiebreaker,
 * which `SlotTiebreakerService` chooses by the one rule. Null while no game's slot names it among
 * these, or when games of two slots each name one (a guess per slot is slice 18b's).
 */
export function slotTiebreakerGame<Match extends Pick<SportEventRoundMatchStructure, 'id' | 'slot'>>(games: readonly Match[]): Match | null {
  const named = games.filter((game) => game.slot.tiebreakerMatchId === game.id);
  return soleItem(named) ?? null;
}

/** A played game's combined score, both teams together: what a tiebreaker guesses. Null until it completes. */
export function gameTotalPoints(game: SportEventRoundMatchResults | null | undefined): number | null {
  if (game?.status !== MatchStatus.COMPLETED) return null;
  const scores = game.sides.map((side) => matchScoreOf(game, side.sideNumber));
  const known = scores.filter((score): score is number => score !== null);
  return scores.length === 0 || known.length < scores.length ? null : known.reduce((total, score) => total + score, 0);
}
