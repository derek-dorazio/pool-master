/**
 * Finish position's leaderboard (racing, #622): one Finish column after the total, showing each
 * runner's place ("T2" for a dead heat) or how its race ended, and the points from the contest's
 * points table as the total, shown as the API's text for them. Until the race is official no
 * runner has points, and a footnote says the places shown are provisional.
 */

import { enumLabel, displayString } from '@poolmaster/shared/display-strings';
import {
  GameSideStatus,
  type Sport,
  sportVocabulary,
  SportEventParticipantStatus,
} from '@poolmaster/shared/domain';
import type { SportEventParticipantDto } from '@/lib/api';
import type { ScoringFamilyUi } from './types';

/**
 * The Finish cell: the runner's place (with the event standing's "T" for a dead heat), how its
 * race ended when it did not finish, the sport's word for a runner withdrawn before the start
 * ("Scratched"), or null (a dash) before a result is entered.
 */
export function formatFinish(participant: SportEventParticipantDto, sport: Sport): string | null {
  const { race } = participant;
  if (!race) {
    return participant.status === SportEventParticipantStatus.ACTIVE ? null : sportVocabulary(sport).withdrawn;
  }
  if (race.resultStatus === GameSideStatus.FINISHED) {
    if (race.finishPosition === null) {
      return null;
    }
    return participant.standing?.displayPosition ?? String(race.finishPosition);
  }
  return enumLabel('GameSideStatus', race.resultStatus, { form: 'short' });
}

export const finishPositionUi: ScoringFamilyUi = {
  // A race's points table breaks no ties with a prediction: entries submit without one.
  leaderboard(response, sport) {
    const provisional = response.participants.some((participant) => participant.race !== null && !participant.race.isOfficial);
    return {
      detailColumns: [
        { key: 'finish', label: displayString('page.contests.finishColumn'), testId: 'contest-leaderboard-finish-header', width: 'minmax(56px,0.4fr)' },
      ],
      footnote: provisional
        ? {
          testId: 'contest-leaderboard-provisional-note',
          text: displayString('page.contests.finishProvisional', { round: sportVocabulary(sport).round.one }),
        }
        : null,
      pickDetail(entryId, pick, participant) {
        return {
          total: pick.race?.pointsText ?? null,
          detailCells: [
            {
              key: 'finish',
              testId: `contest-leaderboard-pick-finish-${entryId}-${pick.pickId}`,
              text: formatFinish(participant, sport),
            },
          ],
        };
      },
    };
  },
};
