import { zBudgetContestRules } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { ContestType, formatDollars } from '@poolmaster/contract';
import { FormField, Input, Text, requestNumberRange } from '@/features/shared/ui';
import { countOf, outOfRange, parseWholeNumber, perEntryLabel, upTo, withEntryLimit, type ContestRulesModule } from './rules-module';

/** Each field's range, as the budget rules request schema states it. */
const RANGES = {
  rosterSize: requestNumberRange(zBudgetContestRules.shape.rosterSize),
  countedScores: requestNumberRange(zBudgetContestRules.shape.countedScores),
};

/** A budget contest (#93): a roster under the event's salary cap, which is the event's and so shows but does not edit. */
export const budgetPickRules: ContestRulesModule<typeof ContestType.BUDGET_PICK> = {
  inputs: ({ bounds, onChange, participant, salaryCap, values }) => (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2">
        <FormField label={perEntryLabel(participant)}>
          <Input
            data-testid="contest-budget-roster-size"
            max={bounds.limits?.rosterSizeMax}
            min={bounds.limits?.rosterSizeMin}
            onChange={(event) => onChange({ rosterSize: event.target.value })}
            type="number"
            value={values.rosterSize}
          />
        </FormField>
        <FormField
          helperText={displayString('page.contests.rulesBestOf', { counted: values.countedScores || '?', total: values.rosterSize || '?' })}
          label={displayString('page.contests.rulesScoresThatCount')}
        >
          <Input
            data-testid="contest-budget-counted-scores"
            min={RANGES.countedScores.min}
            onChange={(event) => onChange({ countedScores: event.target.value })}
            type="number"
            value={values.countedScores}
          />
        </FormField>
      </div>
      <div className="rounded-xl bg-muted/40 px-4 py-3" data-testid="contest-budget-salary-cap">
        <Text as="p" weight="semibold">
          {salaryCap === null ? displayString('page.contests.rulesSalaryCapNotSet') : displayString('page.contests.rulesSalaryCap', { amount: formatDollars(salaryCap) })}
        </Text>
        <Text as="p" variant="caption">
          {salaryCap === null
            ? displayString('page.contests.rulesNoPrices', { participants: participant.many })
            : displayString('page.contests.rulesSalaryCapSource')}
        </Text>
      </div>
    </div>
  ),
  parse: (values, { bounds, participant }) => {
    const rosterSizeRange = { ...upTo(RANGES.rosterSize, bounds.limits?.rosterSizeMax), min: bounds.limits?.rosterSizeMin ?? RANGES.rosterSize.min };
    const rosterSize = parseWholeNumber(values.rosterSize, rosterSizeRange);
    if (rosterSize === null) {
      return { configuration: null, error: outOfRange(perEntryLabel(participant), rosterSizeRange) };
    }
    const countedScores = parseWholeNumber(values.countedScores, upTo(RANGES.countedScores, rosterSize));
    if (countedScores === null) {
      return { configuration: null, error: displayString('page.contests.rulesCountPicked', { picks: countOf(rosterSize, participant) }) };
    }
    return withEntryLimit(values, { contestType: ContestType.BUDGET_PICK, rosterSize, countedScores });
  },
  toValues: (configuration) => ({ countedScores: String(configuration.countedScores), rosterSize: String(configuration.rosterSize) }),
  preview: (configuration) => ({
    kind: 'roster',
    rules: { contestType: ContestType.BUDGET_PICK, rosterSize: configuration.rosterSize, countedScores: configuration.countedScores },
  }),
  words: (configuration, scoring) => ({ ...configuration, scoring }),
};
