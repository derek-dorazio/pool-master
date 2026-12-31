import type { ContestRulesProblem } from '@poolmaster/shared/domain';
import {
  CONTEST_BUDGET_FIELD_OUT_OF_RANGE,
  CONTEST_DRAW_FIELD_OUT_OF_RANGE,
  CONTEST_ENTRY_LIMIT_FIXED,
} from '@poolmaster/shared/dto';
import type { PlainErrorCode } from '@poolmaster/contract';

/**
 * The error code and words for a problem with a contest's rules (#2626), the same whether a
 * contest or the template it is made from is being saved.
 */
export function contestRulesProblemRefusal(problem: ContestRulesProblem): { code: PlainErrorCode; message: string } {
  switch (problem.kind) {
    case 'ENTRY_LIMIT_NOT_FIXED':
      return { code: CONTEST_ENTRY_LIMIT_FIXED, message: `This contest type takes ${problem.fixedEntryLimit} entry per team (fixedEntryLimit): send that limit.` };
    case 'DRAW_COUNTS_MORE_THAN_IT_DEALS':
      return {
        code: CONTEST_DRAW_FIELD_OUT_OF_RANGE,
        message: `countedScores (${problem.countedScores}) cannot exceed the ${problem.picksPerEntry} the draw deals each entry.`,
      };
    case 'BUDGET_COUNTS_MORE_THAN_ITS_ROSTER':
      return {
        code: CONTEST_BUDGET_FIELD_OUT_OF_RANGE,
        message: `countedScores (${problem.countedScores}) cannot exceed the roster of ${problem.rosterSize}.`,
      };
  }
}
