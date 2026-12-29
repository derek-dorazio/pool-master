/** The scoring families module's public surface: look a family up with `scoringFamilyForEvent`. */

export type { WholeFieldFacts, FieldScoringEvent, FieldScoringEventRead, ScoringFamilyEvent, LiveScoreCategory, LiveScoreTargetEvent, LiveScoreWriteDeps, LiveScoreWritePorts, LiveScoreWriter, ScoringFamilyModule } from './scoring-family-module';
export { scoringFamilyForEvent } from './registry';
