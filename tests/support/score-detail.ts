import type { ScoringFamily } from '@poolmaster/shared/domain';
import type { ParticipantScoreDetail } from '../../packages/core-api/src/modules/contests/contest-leaderboard-calculator';

type DetailOf<Family extends ScoringFamily> = Extract<ParticipantScoreDetail, { scoringFamily: Family }>;
const isOf = <Family extends ScoringFamily>(family: Family, detail: ParticipantScoreDetail): detail is DetailOf<Family> => 'scoringFamily' in detail && detail.scoringFamily === family;

/** A participant score's detail as the arm of the family a test scored it by; any other arm fails the test. */
export function scoreDetailOf<Family extends ScoringFamily>(family: Family, detail: ParticipantScoreDetail): DetailOf<Family> {
  if (!isOf(family, detail)) throw new Error(`Expected ${family} score detail, got ${JSON.stringify(detail)}`);
  return detail;
}
