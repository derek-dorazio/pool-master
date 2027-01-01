import { zSquaresContestRules } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { ContestType } from '@poolmaster/contract';
import type { SquaresContestRules } from '@/lib/api';
import { FormField, Input, requestNumberRange } from '@/features/shared/ui';
import { outOfRange, parseWholeNumber, upTo, withEntryLimit, type ContestRulesDraft, type ContestRulesModule } from './rules-module';

/** The box limit's range, as the squares rules request schema states it. */
const MAX_SQUARES_PER_ENTRY_RANGE = requestNumberRange(zSquaresContestRules.shape.maxSquaresPerEntry);

/**
 * A squares contest (#711): how many boxes an entry may claim. Its entry limit is the one the
 * contest type fixes (#2629), as the API answers it, and it has no pick screen to preview.
 */
export const squaresRules: ContestRulesModule<typeof ContestType.SQUARES> = {
  inputs: ({ bounds, onChange, values }) => (
    <FormField helperText={displayString('page.contests.rulesSquaresEmptyBoxes')} label={displayString('page.contests.rulesBoxesPerEntry')}>
      <Input
        data-testid="contest-squares-boxes-per-entry"
        max={bounds.limits?.maxSquaresPerEntryMax}
        min={MAX_SQUARES_PER_ENTRY_RANGE.min}
        onChange={(event) => onChange({ maxSquaresPerEntry: event.target.value })}
        type="number"
        value={values.maxSquaresPerEntry}
      />
    </FormField>
  ),
  parse: (values, { bounds }) => {
    const range = upTo(MAX_SQUARES_PER_ENTRY_RANGE, bounds.limits?.maxSquaresPerEntryMax);
    const maxSquaresPerEntry = parseWholeNumber(values.maxSquaresPerEntry, range);
    if (maxSquaresPerEntry === null) {
      return { configuration: null, error: outOfRange(displayString('page.contests.rulesBoxesPerEntry'), range) };
    }
    return withEntryLimit(values, { contestType: ContestType.SQUARES, maxSquaresPerEntry });
  },
  toValues: (configuration) => ({ maxSquaresPerEntry: String(configuration.maxSquaresPerEntry) }),
  preview: () => null,
  words: (configuration) => configuration,
};

/**
 * A contest's squares rules as "Change boxes per team" sends them back (#711, #2695), or null for
 * a contest that is not squares. For Manage contest's box limit row and dialog, which only a
 * squares contest has.
 */
export function squaresBoxLimitRulesOf(configuration: ContestRulesDraft): SquaresContestRules | null {
  return configuration.contestType === ContestType.SQUARES
    ? { contestType: ContestType.SQUARES, maxSquaresPerEntry: configuration.maxSquaresPerEntry }
    : null;
}
