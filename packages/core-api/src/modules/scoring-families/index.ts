/** The scoring families module's public surface: look a family up with `getScoringFamilyModule`. */

export type { FieldScoringEvent, FieldScoringEventRead, ScoringFamilyEvent, LiveScoreCategory, LiveScoreTargetEvent, LiveScoreWriteDeps, LiveScoreWritePorts, LiveScoreWriter, ScoringFamilyModule } from './scoring-family-module';
export { getScoringFamilyModule, scoringFamilyForEvent } from './registry';
