/**
 * Composite total's leaderboard (a Clutch Card, #2030, #2054): the picks are players, not the
 * event's teams, so the board reads them by the contest's scoring definition rather than the
 * event's scoring family. After the total, a Games column: how many of the covered Games have
 * scored the player so far. A pick's total is its composite points, rendered through the
 * contest's participant scoring definition (`formatParticipantScore`); null until a covered Game
 * scores the player.
 */

import { formatParticipantScore } from '@poolmaster/shared/domain';
import type { LeaderboardDetailColumn, ScoringFamilyUi } from './types';

export const compositeTotalUi: ScoringFamilyUi = {
  leaderboard(response) {
    const detailColumns: LeaderboardDetailColumn[] = [
      { key: 'games', label: 'Games', testId: 'contest-leaderboard-games-header', width: 'minmax(56px,0.3fr)' },
    ];
    return {
      detailColumns,
      footnote: null,
      pickDetail(entryId, pick) {
        const composite = pick.composite;
        const points = composite?.points ?? null;
        return {
          total: points === null ? null : formatParticipantScore(response.scoringDefinitionId, points),
          detailCells: [{
            key: 'games',
            testId: `contest-leaderboard-pick-games-${entryId}-${pick.pickId}`,
            text: composite ? String(composite.gameCount) : null,
          }],
        };
      },
    };
  },
};
