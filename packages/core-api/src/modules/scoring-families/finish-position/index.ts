/**
 * Finish position (racing, #622): a runner's contest score is the points its finishing place
 * earns from the contest's points table (`FINISH_POSITION_POINTS`); a non-finisher scores the
 * table's "did not finish" value (score-runner.ts holds every rule). Results are the admin's
 * finishing order on a test slot, or the feed's race sessions (#2045), stored as each runner's side
 * result in the session's FIELD Game (#2008). It accepts RACE live scores.
 */
import { BoardLayout, ScoringDefinition, ScoringFamily } from '@poolmaster/shared/domain';
import { createRaceResultService } from '../../events/wiring';
import type { ScoringFamilyModule } from '../scoring-family-module';
import { isRaceResultOfficial, raceResultOf, scoreRunner } from './score-runner';

export const finishPositionScoringFamily: ScoringFamilyModule = {
  boardLayout: BoardLayout.FIELD,
  scoresFromMatches: false,
  scoreField(field, _event, scoring) {
    // Finish position scores only its own definition. A contest ranked by another family's
    // definition cannot be set up (contest management refuses a definition the sport does not
    // offer), and if one were read it is left unscored rather than scored under rules it lacks.
    const settings = scoring.scoringDefinition === ScoringDefinition.FINISH_POSITION_POINTS ? scoring.settings : null;
    const raceOfficial = isRaceResultOfficial(field);
    return field.map((row) => ({
      sportEventParticipantId: row.entry.id,
      name: row.participant.name,
      score: settings ? scoreRunner(row, settings, raceOfficial) : null,
      detail: { scoringFamily: ScoringFamily.FINISH_POSITION },
      asOf: row.standing?.asOf ?? raceResultOf(row)?.updatedAt ?? null,
    }));
  },

  detailOfRows(rows) {
    return rows.map(() => ({ scoringFamily: ScoringFamily.FINISH_POSITION }));
  },

  liveScores: {
    category: 'RACE',
    persist(deps, event, result) {
      return createRaceResultService(deps.ports, deps.findings, deps.derivations, deps.logger).persistSessionUpdatesForSportEvent(
        event.id,
        result.sessions,
        deps.providerCode,
      );
    },
    differsFromStored(deps, event, result) {
      return createRaceResultService(deps.ports, deps.findings, deps.derivations, deps.logger).countFinishesDiffering(event.id, result.sessions, deps.providerCode);
    },
  },
};
