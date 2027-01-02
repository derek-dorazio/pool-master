import { zRandomDrawContestRules } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { ContestType } from '@poolmaster/contract';
import { FormField, Input, requestNumberRange } from '@/features/shared/ui';
import { CountedScoresField } from './counted-scores-field';
import { countOf, outOfRange, parseWholeNumber, perEntryLabel, upTo, withEntryLimit, type ContestRulesModule } from './rules-module';

/** Each field's range, as the random-draw rules request schema states it. */
const RANGES = {
  picksPerEntry: requestNumberRange(zRandomDrawContestRules.shape.picksPerEntry),
  countedScores: requestNumberRange(zRandomDrawContestRules.shape.countedScores),
};

/**
 * A random draw: how many participants the commissioner's draw deals each entry, and how many of
 * their scores count. Nobody picks, so there is nothing else to set and no pick screen to preview.
 */
export const randomDrawRules: ContestRulesModule<typeof ContestType.RANDOM_DRAW> = {
  inputs: ({ bounds, onChange, participant, values }) => (
    <div className="grid gap-4 md:grid-cols-2">
      <FormField
        helperText={displayString('page.contests.rulesDrawDeals', { participants: participant.many })}
        label={perEntryLabel(participant)}
      >
        <Input
          data-testid="contest-draw-picks-per-entry"
          max={bounds.limits?.picksPerEntryMax}
          min={RANGES.picksPerEntry.min}
          onChange={(event) => onChange({ picksPerEntry: event.target.value })}
          type="number"
          value={values.picksPerEntry}
        />
      </FormField>
      <CountedScoresField
        helperText={displayString('page.contests.rulesBestOf', { counted: values.countedScores || '?', total: values.picksPerEntry || '?' })}
        min={RANGES.countedScores.min}
        onChange={onChange}
        testId="contest-draw-counted-scores"
        value={values.countedScores}
      />
    </div>
  ),
  parse: (values, { bounds, participant }) => {
    const picksPerEntryRange = upTo(RANGES.picksPerEntry, bounds.limits?.picksPerEntryMax);
    const picksPerEntry = parseWholeNumber(values.picksPerEntry, picksPerEntryRange);
    if (picksPerEntry === null) {
      return { configuration: null, error: outOfRange(perEntryLabel(participant), picksPerEntryRange) };
    }
    const countedScores = parseWholeNumber(values.countedScores, upTo(RANGES.countedScores, picksPerEntry));
    if (countedScores === null) {
      return { configuration: null, error: displayString('page.contests.rulesCountDealt', { picks: countOf(picksPerEntry, participant) }) };
    }
    return withEntryLimit(values, { contestType: ContestType.RANDOM_DRAW, picksPerEntry, countedScores });
  },
  toValues: (configuration) => ({ countedScores: String(configuration.countedScores), picksPerEntry: String(configuration.picksPerEntry) }),
  preview: () => null,
  words: (configuration, scoring) => ({ ...configuration, scoring }),
};
