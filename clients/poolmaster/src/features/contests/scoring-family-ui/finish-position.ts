/**
 * Finish position's leaderboard (racing, #622): one Finish column after the total, showing each
 * runner's place ("T2" for a dead heat) or how its race ended, and the points from the contest's
 * points table as the total, shown as the API's text for them. Until the race is official no
 * runner has points, and a footnote says the places shown are provisional.
 */

import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import { GameSideStatus, type Sport, sportVocabulary, SportEventParticipantStatus } from '@poolmaster/contract';
import type { SportEventParticipantDto } from '@/lib/api';
import type { LeaderboardDetailColumn, LeaderboardFootnote, LeaderboardPickDetail, ScoringFamilyUi } from './types';

/** What the Finish cell reads of a runner. */
interface RunnerFinish {
  /** Its place in the event's standing as shown ("T2"). */
  displayPosition: string | null;
  fieldStatus: SportEventParticipantStatus;
  /** Its race; null, or with no result status, before a result is entered. */
  race: { resultStatus: GameSideStatus | null; finishPosition: number | null } | null;
}

/**
 * The Finish cell: the runner's place (with the event standing's "T" for a dead heat), how its
 * race ended when it did not finish, the sport's word for a runner withdrawn before the start
 * ("Scratched"), or null (a dash) before a result is entered.
 */
export function finishText({ displayPosition, fieldStatus, race }: RunnerFinish, sport: Sport): string | null {
  if (!race?.resultStatus) {
    return fieldStatus === SportEventParticipantStatus.ACTIVE ? null : sportVocabulary(sport).withdrawn;
  }
  if (race.resultStatus === GameSideStatus.FINISHED) {
    if (race.finishPosition === null) {
      return null;
    }
    return displayPosition ?? String(race.finishPosition);
  }
  return enumLabel('GameSideStatus', race.resultStatus, { form: 'short' });
}

/** `finishText` of a runner on a board's field. */
export function formatFinish(participant: SportEventParticipantDto, sport: Sport): string | null {
  return finishText({ displayPosition: participant.standing?.displayPosition ?? null, fieldStatus: participant.status, race: participant.race }, sport);
}

export function finishColumns(): LeaderboardDetailColumn[] {
  return [{ key: 'finish', label: displayString('page.contests.finishColumn'), testId: 'contest-leaderboard-finish-header', width: 'minmax(56px,0.4fr)' }];
}

/** The note under a race's results while they are not official. */
export function provisionalFootnote(sport: Sport): LeaderboardFootnote {
  return { testId: 'contest-leaderboard-provisional-note', text: displayString('page.contests.finishProvisional', { round: sportVocabulary(sport).round.one }) };
}

/** One runner's row after its name: its points as the API shows them and the Finish column. */
export function finishPickDetail(entryId: string, pickId: string, total: string | null, finish: string | null): LeaderboardPickDetail {
  return { total, detailCells: [{ key: 'finish', testId: `contest-leaderboard-pick-finish-${entryId}-${pickId}`, text: finish }] };
}

export const finishPositionUi: ScoringFamilyUi = {
  // A race's points table breaks no ties with a prediction: entries submit without one.
  leaderboard(response, sport) {
    const provisional = response.participants.some((participant) => participant.race !== null && !participant.race.isOfficial);
    return {
      detailColumns: finishColumns(),
      footnote: provisional ? provisionalFootnote(sport) : null,
      pickDetail: (entryId, pick, participant) => finishPickDetail(entryId, pick.pickId, pick.race?.pointsText ?? null, formatFinish(participant, sport)),
    };
  },
};
