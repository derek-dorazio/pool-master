/**
 * Stroke play's leaderboard (golf): THR, then one column per round, with every score rendered
 * through the contest's participant scoring definition, the response's `scoringDefinitionId`.
 * The shared formatters own how a score reads (`formatParticipantScore` for a total,
 * `formatParticipantRoundScore` for the strokes-once-complete / to-par-while-in-progress round
 * rule, #248), and this module calls those; it never reimplements them. What an unplayed round scores (#478) is the contest's setting, read off the
 * leaderboard response.
 */

import {
  formatParticipantRoundScore,
  formatParticipantScore,
  ParticipantStandingStatus,
} from '@poolmaster/shared/domain';
import { displayString, enumLabel, sportWord, type SportWordSource } from '@poolmaster/shared/display-strings';
import type { SportEventParticipantDto } from '@/lib/api';
import { resolveRoundNumbers } from '../contest-leaderboard-rounds';
import type { LeaderboardDetailCell, ScoringFamilyUi } from './types';

/**
 * The THR cell (#389): how far the golfer is through their current round. A golfer out of the
 * event reads the sport's short word for it (golf: `CUT`, `WD`) — they have no round in progress
 * — and one who has played every round reads the standing's short form (`F`). Otherwise the
 * current round reads its side status's short form once it has ended (`F`), then the periods
 * (holes) the feed says they have completed. Null (a dash) before they tee off.
 */
export function formatThru(participant: SportEventParticipantDto, sport: SportWordSource): string | null {
  const standing = participant.standing;
  if (!standing) {
    return null;
  }
  switch (standing.status) {
    case ParticipantStandingStatus.ELIMINATED:
      return sportWord(sport, 'eliminated', { form: 'short' });
    case ParticipantStandingStatus.WITHDRAWN:
      return sportWord(sport, 'withdrawn', { form: 'short' });
    case ParticipantStandingStatus.COMPLETE:
      return enumLabel('ParticipantStandingStatus', standing.status, { form: 'short' });
    case ParticipantStandingStatus.ACTIVE:
    case ParticipantStandingStatus.IN_PROGRESS:
      break;
  }
  const currentRound = participant.rounds.find(
    (round) => round.roundNumber === standing.currentRound,
  );
  if (!currentRound) {
    return null;
  }
  if (currentRound.status !== null) {
    return enumLabel('GameSideStatus', currentRound.status, { form: 'short' });
  }
  const thru = currentRound.periodsCompleted;
  return thru === null || thru <= 0 ? null : String(thru);
}

export const strokePlayUi: ScoringFamilyUi = {
  leaderboard(response, sport) {
    // The contest's scoring definition, as the API names it.
    const { scoringDefinitionId } = response;
    // A withdrawn golfer's unplayed rounds can fall on rounds nobody has played yet, so those get
    // columns too.
    const unplayedRoundNumbers = response.entries.flatMap((entry) =>
      entry.picks.flatMap((pick) => pick.golf?.unplayedRoundNumbers ?? []),
    );
    const fieldRoundNumbers = resolveRoundNumbers(response.participants);
    const roundNumbers = [...new Set([
      ...fieldRoundNumbers,
      ...unplayedRoundNumbers,
    ])].sort((left, right) => left - right);
    // What each unplayed round counts as, against par: the contest's setting (#478).
    const unplayedCell = response.unplayedRoundToPar === null ? null : formatParticipantScore(scoringDefinitionId, response.unplayedRoundToPar);

    return {
      detailColumns: [
        { key: 'thru', label: 'Thr', width: 'minmax(40px,0.3fr)' },
        ...roundNumbers.map((roundNumber) => ({
          key: `round-${roundNumber}`,
          label: displayString('word.roundNumber', { n: roundNumber }, undefined, { form: 'short' }),
          testId: `contest-leaderboard-round-header-${roundNumber}`,
          width: 'minmax(44px,0.3fr)',
        })),
      ],
      footnote: unplayedRoundNumbers.length > 0 && unplayedCell !== null
        ? {
          testId: 'contest-leaderboard-unplayed-note',
          text: `Rounds in italics were not played (missed cut, withdrawal, or no score) and count as ${unplayedCell} against par.`,
        }
        : null,
      pickDetail(entryId, pick, participant) {
        const roundsByNumber = new Map(
          participant.rounds.map((round) => [round.roundNumber, round]),
        );
        // The contest score, not the event's: a cut or withdrawn golfer's unplayed rounds count
        // as the contest's unplayed-round score here (#478), while the event standing keeps their
        // real to-par.
        const contestScore = pick.golf?.scoreToPar ?? null;
        const pickUnplayedRounds = pick.golf?.unplayedRoundNumbers ?? [];
        const roundCells = roundNumbers.map((roundNumber): LeaderboardDetailCell => {
          const cell = {
            key: `round-${roundNumber}`,
            testId: `contest-leaderboard-pick-round-${entryId}-${pick.pickId}-${roundNumber}`,
          };
          if (pickUnplayedRounds.includes(roundNumber)) {
            return {
              ...cell,
              text: unplayedCell,
              unplayed: {
                ariaLabel: `${displayString('word.roundNumber', { n: roundNumber })} not played, counts as ${unplayedCell ?? ''} against par`,
              },
            };
          }
          const round = roundsByNumber.get(roundNumber);
          return {
            ...cell,
            text: round?.golf
              ? formatParticipantRoundScore(scoringDefinitionId, {
                status: round.status,
                strokes: round.golf.strokes,
                scoreToPar: round.golf.scoreToPar,
              })
              : null,
          };
        });
        return {
          total: contestScore === null ? null : formatParticipantScore(scoringDefinitionId, contestScore),
          detailCells: [
            {
              key: 'thru',
              testId: `contest-leaderboard-pick-thru-${entryId}-${pick.pickId}`,
              text: formatThru(participant, sport),
            },
            ...roundCells,
          ],
        };
      },
    };
  },
};
