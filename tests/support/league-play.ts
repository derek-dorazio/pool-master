/**
 * Test code only: the reference-data check of each seeded sport league, and the test leagues built
 * the same way.
 */
import { MatchFormat, ParticipantType, ScoringFamily } from '@poolmaster/shared/domain';

/**
 * The match formats and participant types each scoring family plays (#2083): strokes and finishing
 * places score a whole field of individuals, and head to head scores two sides, teams or
 * individuals (tennis). A sport league's scoring family is checked against the match format of
 * each of its slot definitions, the model home of how its games are played. Every sport league is
 * added by a migration, so the reference-data test that checks each seeded league against this
 * table is its check; a league that no row admits fails that test.
 */
export const LEAGUE_PLAY_BY_SCORING_FAMILY = {
  [ScoringFamily.STROKE_PLAY]: { matchFormats: [MatchFormat.FIELD], participantTypes: [ParticipantType.INDIVIDUAL] },
  [ScoringFamily.FINISH_POSITION]: { matchFormats: [MatchFormat.FIELD], participantTypes: [ParticipantType.INDIVIDUAL] },
  [ScoringFamily.HEAD_TO_HEAD]: { matchFormats: [MatchFormat.HEAD_TO_HEAD], participantTypes: [ParticipantType.TEAM, ParticipantType.INDIVIDUAL] },
} as const satisfies Record<ScoringFamily, { matchFormats: readonly MatchFormat[]; participantTypes: readonly ParticipantType[] }>;

