/**
 * Head to head (#698, #699, the #599 knockout plan §3.4): results are matches, who beat
 * whom, stored in the event's bracket rather than in a per-participant extension row, and handed
 * to scoring with the event. A team's contest score is its knockout round points
 * (`KNOCKOUT_ROUND_POINTS`; score-team.ts holds every rule). Results are the admin's (the match
 * result service beside this file), or a provider's final for a match linked to its game (#1496),
 * written through that same service: it takes GAME live scores.
 */
import { BoardLayout, ScoringDefinition, ScoringFamily, itemAt, type ContestScoringSettings, type KnockoutRoundPointsSettings } from '@poolmaster/shared/domain';
import type { ScoringFamilyModule } from '../scoring-family-module';
import { createGameScoreWriterDeps } from '../../events/wiring';
import { countGameResultsDiffering, writeGameScores } from './game-score-writer';
import { scoreKnockoutField, scoreKnockoutTeams } from './score-team';

/** The rules a record is read under for a contest ranked by another family's definition: no win or upset is worth anything. */
const NOT_ITS_SETTINGS: KnockoutRoundPointsSettings = { pointsPerWin: 0, roundMultiplier: 1, upsetBonusPerSeed: 0 };

/** The contest's knockout settings; null for a contest ranked by another family's definition. */
function ownSettingsOf(scoring: ContestScoringSettings): KnockoutRoundPointsSettings | null {
  return scoring.scoringDefinition === ScoringDefinition.KNOCKOUT_ROUND_POINTS ? scoring.settings : null;
}

export const headToHeadScoringFamily: ScoringFamilyModule = {
  boardLayout: BoardLayout.MATCHUPS,
  scoresFromMatches: true,
  scoreField(field, event, scoring, coverage) {
    // Head to head scores only its own definition. A contest ranked by another family's definition
    // cannot be set up (contest management refuses a definition the sport does not offer); if one
    // were read, its record is read with no upset bonus and the team is left unscored rather than
    // scored under rules it lacks.
    const ownSettings = ownSettingsOf(scoring);
    const scores = scoreKnockoutField(field, event.matches, ownSettings ?? NOT_ITS_SETTINGS, coverage);
    return field.map((row, index) => {
      const { score, record } = itemAt(scores, index, 'knockout score');
      return {
        sportEventParticipantId: row.entry.id,
        name: row.participant.name,
        score: ownSettings ? score : null,
        detail: { scoringFamily: ScoringFamily.HEAD_TO_HEAD, ...record },
        asOf: row.standing?.asOf ?? null,
      };
    });
  },

  detailOfRows(rows, wholeField, event, scoring, coverage) {
    return scoreKnockoutTeams(rows, wholeField.seedById, event.matches, ownSettingsOf(scoring) ?? NOT_ITS_SETTINGS, coverage)
      .map(({ record }) => ({ scoringFamily: ScoringFamily.HEAD_TO_HEAD, ...record }));
  },

  liveScores: {
    category: 'GAME',
    persist(deps, event, result) {
      return writeGameScores(
        createGameScoreWriterDeps(deps.ports, deps.providerCode, deps.domainEvents, deps.findings, deps.derivations, deps.logger),
        event,
        result.games,
      );
    },
    differsFromStored(deps, event, result) {
      return countGameResultsDiffering(
        createGameScoreWriterDeps(deps.ports, deps.providerCode, deps.domainEvents, deps.findings, deps.derivations, deps.logger),
        event,
        result.games,
      );
    },
  },
};
