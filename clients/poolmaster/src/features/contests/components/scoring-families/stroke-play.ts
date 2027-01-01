/**
 * Stroke play's leaderboard (golf): THR, then one column per round. Every score is shown as the
 * text the API gives with it (#2122): a pick's total, each round (strokes once complete, to par
 * while in progress) and what an unplayed round counts as (#478), so this module formats nothing.
 */

import { ParticipantStandingStatus, type GameSideStatus } from '@poolmaster/contract';
import { displayString, enumLabel, sportWord, type SportWordSource } from '@poolmaster/contract/display-strings';
import type { LeaderboardDetailCell, LeaderboardDetailColumn, LeaderboardFootnote, LeaderboardPickDetail } from './types';

/**
 * The THR cell (#389): how far the golfer is through their current round. A golfer out of the
 * event reads the sport's short word for it (golf: `CUT`, `WD`) — they have no round in progress
 * — and one who has played every round reads the standing's short form (`F`). Otherwise the
 * current round reads its side status's short form once it has ended (`F`), then the periods
 * (holes) the feed says they have completed. Null (a dash) before they tee off.
 */
export function strokeThru(
  status: ParticipantStandingStatus | null,
  currentRound: { status: GameSideStatus | null; periodsCompleted: number | null } | undefined,
  sport: SportWordSource,
): string | null {
  switch (status) {
    case null:
      return null;
    case ParticipantStandingStatus.ELIMINATED:
      return sportWord(sport, 'eliminated', { form: 'short' });
    case ParticipantStandingStatus.WITHDRAWN:
      return sportWord(sport, 'withdrawn', { form: 'short' });
    case ParticipantStandingStatus.COMPLETE:
      return enumLabel('ParticipantStandingStatus', status, { form: 'short' });
    case ParticipantStandingStatus.ACTIVE:
    case ParticipantStandingStatus.IN_PROGRESS:
      break;
  }
  if (!currentRound) {
    return null;
  }
  if (currentRound.status !== null) {
    return enumLabel('GameSideStatus', currentRound.status, { form: 'short' });
  }
  const thru = currentRound.periodsCompleted;
  return thru === null || thru <= 0 ? null : String(thru);
}

/** THR, then a column for each round the API names. */
export function strokeColumns(roundNumbers: readonly number[]): LeaderboardDetailColumn[] {
  return [
    { key: 'thru', label: displayString('page.contests.strokeThru'), width: 'minmax(40px,0.3fr)' },
    ...roundNumbers.map((roundNumber) => ({
      key: `round-${roundNumber}`,
      label: displayString('word.roundNumber', { n: roundNumber }, undefined, { form: 'short' }),
      testId: `contest-leaderboard-round-header-${roundNumber}`,
      width: 'minmax(44px,0.3fr)',
    })),
  ];
}

/** The note saying what a round nobody played counts as, `score` as the API shows it. */
export function unplayedFootnote(score: string): LeaderboardFootnote {
  return { testId: 'contest-leaderboard-unplayed-note', text: displayString('page.contests.strokeUnplayedNote', { score }) };
}

/** What a golfer's row reads after the name. */
interface GolferScores {
  total: string | null;
  thru: string | null;
  /** The rounds the golfer has a score in, each as the API shows it. */
  rounds: ReadonlyArray<{ roundNumber: number; scoreText: string }>;
  unplayedRoundNumbers: readonly number[];
}

/** One golfer's row: the contest's score, THR and a cell for each round column. */
export function strokePickDetail(entryId: string, pickId: string, scores: GolferScores, { roundNumbers, unplayedRoundToParText }: { roundNumbers: readonly number[]; unplayedRoundToParText: string | null }): LeaderboardPickDetail {
  const textByRound = new Map(scores.rounds.map((round) => [round.roundNumber, round.scoreText]));
  const roundCells = roundNumbers.map((roundNumber): LeaderboardDetailCell => {
    const cell = { key: `round-${roundNumber}`, testId: `contest-leaderboard-pick-round-${entryId}-${pickId}-${roundNumber}` };
    return scores.unplayedRoundNumbers.includes(roundNumber)
      ? {
        ...cell,
        text: unplayedRoundToParText,
        unplayed: {
          ariaLabel: displayString('page.contests.strokeUnplayedRound', { round: displayString('word.roundNumber', { n: roundNumber }), score: unplayedRoundToParText ?? '' }),
        },
      }
      : { ...cell, text: textByRound.get(roundNumber) ?? null };
  });
  return {
    total: scores.total,
    detailCells: [{ key: 'thru', testId: `contest-leaderboard-pick-thru-${entryId}-${pickId}`, text: scores.thru }, ...roundCells],
  };
}
