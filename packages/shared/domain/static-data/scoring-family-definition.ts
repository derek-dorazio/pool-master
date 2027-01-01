/**
 * Static data: the scoring family definitions (#4420). What each scoring family IS, one entry per
 * `ScoringFamily`, loaded by the static adapter (`staticDefinitionReader`) and read through
 * `ScoringFamilyDefinitionReader`. Read `README.md` beside this file before changing it.
 *
 * - Belongs here: a fact that is true of a scoring family itself and changes only with a
 *   deployment (which results it stores, whether its feed states places).
 * - Does not belong here: anything that can change while the app runs, or a fact about one sport,
 *   sport league or event. Those are table rows. Nor what a family does, which is code: the module
 *   that scores it, or its rule for when a slot's play is complete.
 * - To add a family: add the member to `ScoringFamily`, and the compiler asks for its entry here
 *   with every fact. To add a fact: add the field to `ScoringFamilyDefinition`, and the compiler
 *   asks for it on every entry. No migration for a fact.
 *
 * Do not import this list's value. Only the composition root does, to hand it to the adapter
 * (`packages/core-api/src/composition/definitions.ts`); everything else asks the reader, and may
 * `import type` this file to derive a compile-time type from the list with `typeof`.
 */
import { ScoringFamily, TiebreakerKind } from '@poolmaster/contract';
import type { ScoringFamilyDefinition } from '../scoring-family-definition';

export const SCORING_FAMILY_DEFINITIONS = {
  [ScoringFamily.STROKE_PLAY]: {
    code: ScoringFamily.STROKE_PLAY,
    description: 'Golf: a field plays Rounds, and the lowest total of strokes wins. The feed states each golfer\'s place on the leaderboard, ties and playoffs included.',
    feedStatesPlace: true,
    storesGolfRoundScores: true,
    storesRaceResults: false,
    tiebreakerKind: TiebreakerKind.WINNING_SCORE_TO_PAR,
  },
  [ScoringFamily.FINISH_POSITION]: {
    code: ScoringFamily.FINISH_POSITION,
    description: 'Racing: a field finishes in an order, and points come from the finishing place. Places are worked out from the finish positions.',
    feedStatesPlace: false,
    storesGolfRoundScores: false,
    storesRaceResults: true,
    tiebreakerKind: null,
  },
  [ScoringFamily.HEAD_TO_HEAD]: {
    code: ScoringFamily.HEAD_TO_HEAD,
    description: 'Games between two sides, kept as who beat whom. Places are worked out from the results.',
    feedStatesPlace: false,
    storesGolfRoundScores: false,
    storesRaceResults: false,
    tiebreakerKind: TiebreakerKind.GAME_TOTAL_POINTS,
  },
} as const satisfies Record<ScoringFamily, ScoringFamilyDefinition>;
