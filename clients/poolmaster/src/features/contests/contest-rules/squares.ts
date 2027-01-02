import { zSquaresContestRules } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { ContestType, assertNever } from '@poolmaster/contract';
import type { SquaresContestRules } from '@/lib/api';
import { contestFormPart } from '../contest-form-part';
import type { ContestRulesDraft, ContestRulesModule } from './rules-module';

const { maxSquaresPerEntry } = zSquaresContestRules.shape;

/**
 * A squares contest (#711): how many boxes an entry may claim. Its entry limit is the one the
 * contest type fixes (#2629), as the API answers it, and it has no pick screen to preview.
 */
export const squaresRules: ContestRulesModule<typeof ContestType.SQUARES> = {
  part: (start, { limits }) => contestFormPart({
    shape: { maxSquaresPerEntry },
    values: { maxSquaresPerEntry: start.maxSquaresPerEntry },
    fields: (field) => [
      field.number('maxSquaresPerEntry', {
        label: displayString('page.contests.rulesBoxesPerEntry'),
        helperText: displayString('page.contests.rulesSquaresEmptyBoxes'),
        max: limits.maxSquaresPerEntryMax,
      }),
    ],
    said: (checked) => ({ contestType: ContestType.SQUARES, ...checked }),
  }),
  preview: () => null,
  words: (configuration) => configuration,
};

/**
 * A contest's squares rules as "Change boxes per team" sends them back (#711, #2695), or null for
 * a contest that is not squares. For Manage contest's box limit row and dialog, which only a
 * squares contest has.
 */
export function squaresBoxLimitRulesOf(configuration: ContestRulesDraft): SquaresContestRules | null {
  switch (configuration.contestType) {
    case ContestType.SQUARES:
      return { contestType: ContestType.SQUARES, maxSquaresPerEntry: configuration.maxSquaresPerEntry };
    case ContestType.TIERED:
    case ContestType.BUDGET_PICK:
    case ContestType.RANDOM_DRAW:
    case ContestType.PICK_EM:
    case ContestType.BRACKET:
    case ContestType.SURVIVOR:
    case ContestType.CLUTCH_CARD:
      return null;
    default:
      return assertNever(configuration);
  }
}
