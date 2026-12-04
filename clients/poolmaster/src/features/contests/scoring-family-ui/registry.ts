import {
  type ParticipantScoringDefinitionId,
  ScoringDefinition,
  ScoringFamily,
  type SportLeagueDefinition,
} from '@poolmaster/shared/domain';
import { compositeTotalUi } from './composite-total';
import { finishPositionUi } from './finish-position';
import { headToHeadUi } from './head-to-head';
import { strokePlayUi } from './stroke-play';
import type { ScoringFamilyUi } from './types';

/**
 * The web's scoring-family registry (#606): how each family's results read on the shared
 * contest screens. Exhaustive over `ScoringFamily`, so a family added to the shared registry
 * fails the web build until it has an entry here. A screen reaches it from the response's
 * sport league's scoring family — never by comparing sports.
 */
export const SCORING_FAMILY_UI: Readonly<Record<ScoringFamily, ScoringFamilyUi>> = {
  [ScoringFamily.STROKE_PLAY]: strokePlayUi,
  [ScoringFamily.FINISH_POSITION]: finishPositionUi,
  [ScoringFamily.HEAD_TO_HEAD]: headToHeadUi,
};


/**
 * The scoring definitions that score something other than the event's own field rows, and so
 * read by their own leaderboard rather than the event's family's: a composite total scores the
 * players a Clutch Card picks, whatever sport the event is (#2054). Every other definition reads
 * by its event's family.
 */
const SCORING_DEFINITION_UI: Readonly<Partial<Record<ParticipantScoringDefinitionId, ScoringFamilyUi>>> = {
  [ScoringDefinition.COMPOSITE_TOTAL]: compositeTotalUi,
};

/** The leaderboard for a contest: its scoring definition's own where it has one, else its event's family's. */
export function getLeaderboardUi(
  scoringDefinitionId: ParticipantScoringDefinitionId,
  definition: Pick<SportLeagueDefinition, 'scoringFamily'>,
): ScoringFamilyUi {
  return SCORING_DEFINITION_UI[scoringDefinitionId] ?? SCORING_FAMILY_UI[definition.scoringFamily];
}
