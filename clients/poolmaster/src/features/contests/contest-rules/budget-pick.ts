import { zBudgetContestRules } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { ContestType, formatDollars } from '@poolmaster/contract';
import { contestFormPart } from '../contest-form-part';
import { bestOf, perEntryLabel, type ContestRulesModule } from './rules-module';

const { countedScores, rosterSize } = zBudgetContestRules.shape;

/** A budget contest (#93): a roster under the event's salary cap, which is the event's and so is said under the roster it limits. */
export const budgetPickRules: ContestRulesModule<typeof ContestType.BUDGET_PICK> = {
  part: (start, { limits, participant, salaryCap }) => contestFormPart({
    shape: { rosterSize, countedScores },
    values: { rosterSize: start.rosterSize, countedScores: start.countedScores },
    fields: (field) => [
      field.number('rosterSize', {
        label: perEntryLabel(participant),
        help: displayString('page.contests.rulesSalaryCapSource'),
        helperText: salaryCap === null
          ? displayString('page.contests.rulesNoPrices', { participants: participant.many })
          : displayString('page.contests.rulesSalaryCap', { amount: formatDollars(salaryCap) }),
        max: limits.rosterSizeMax,
        min: limits.rosterSizeMin,
      }),
      field.number('countedScores', {
        label: displayString('page.contests.rulesScoresThatCount'),
        helperText: (held) => bestOf(held.countedScores, held.rosterSize),
      }),
    ],
    said: (checked) => ({ contestType: ContestType.BUDGET_PICK, ...checked }),
  }),
  preview: (configuration) => ({
    kind: 'roster',
    rules: { contestType: ContestType.BUDGET_PICK, rosterSize: configuration.rosterSize, countedScores: configuration.countedScores },
  }),
  words: (configuration, scoring) => ({ ...configuration, scoring }),
};
