/**
 * Stroke play (golf): a golfer's contest score is their event total against par, read off the
 * standing, with every round they did not play scored as the contest's `unplayedRoundToPar`
 * (#478). Results are each golfer's side result in the round's FIELD Game. It accepts GOLF live
 * scores.
 */
import { BoardLayout, ScoringFamily } from '@poolmaster/shared/domain';
import { createStrokePlayResultService } from '../../events/wiring';
import type { ScoringFamilyModule } from '../scoring-family-module';
import { buildUnplayedRoundContext, scoreGolferForContest, unplayedRoundContextOf, unplayedRoundToParOf } from './unplayed-rounds';

export const strokePlayScoringFamily: ScoringFamilyModule = {
  boardLayout: BoardLayout.FIELD,
  scoresFromMatches: false,
  scoreField(field, event, scoring) {
    const unplayedRoundToPar = unplayedRoundToParOf(scoring);
    const context = unplayedRoundToPar === null ? null : buildUnplayedRoundContext(field, event, unplayedRoundToPar);
    return field.map((row) => {
      const { score, unplayedRoundNumbers } = context
        ? scoreGolferForContest(row, context)
        : { score: null, unplayedRoundNumbers: [] };
      return {
        sportEventParticipantId: row.entry.id,
        name: row.participant.name,
        score,
        detail: { scoringFamily: ScoringFamily.STROKE_PLAY, unplayedRoundNumbers },
        asOf: row.standing?.asOf ?? null,
      };
    });
  },

  detailOfRows(rows, wholeField, event, scoring) {
    const unplayedRoundToPar = unplayedRoundToParOf(scoring);
    const context = unplayedRoundToPar === null ? null : unplayedRoundContextOf(wholeField.highestStartedRound, event, unplayedRoundToPar);
    return rows.map((row) => ({
      scoringFamily: ScoringFamily.STROKE_PLAY,
      unplayedRoundNumbers: context === null ? [] : scoreGolferForContest(row, context).unplayedRoundNumbers,
    }));
  },

  liveScores: {
    category: 'GOLF',
    persist(deps, event, result) {
      return createStrokePlayResultService(deps.ports, deps.findings, deps.derivations, deps.logger).persistRoundUpdatesForSportEvent(
        event.id,
        result.rounds,
        deps.providerCode,
        { final: result.final ?? false, cancelled: result.cancelled ?? false },
      );
    },
    differsFromStored(deps, event, result) {
      return createStrokePlayResultService(deps.ports, deps.findings, deps.derivations, deps.logger).countRoundsDiffering(event.id, result.rounds, deps.providerCode);
    },
  },
};
