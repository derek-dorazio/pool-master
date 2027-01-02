import { zRandomDrawContestRules } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { ContestType } from '@poolmaster/contract';
import { contestFormPart } from '../contest-form-part';
import { bestOf, perEntryLabel, type ContestRulesModule } from './rules-module';

const { countedScores, picksPerEntry } = zRandomDrawContestRules.shape;

/**
 * A random draw: how many participants the commissioner's draw deals each entry, and how many of
 * their scores count. Nobody picks, so there is nothing else to set and no pick screen to preview.
 */
export const randomDrawRules: ContestRulesModule<typeof ContestType.RANDOM_DRAW> = {
  part: (start, { limits, participant }) => contestFormPart({
    shape: { picksPerEntry, countedScores },
    values: { picksPerEntry: start.picksPerEntry, countedScores: start.countedScores },
    fields: (field) => [
      field.number('picksPerEntry', {
        label: perEntryLabel(participant),
        helperText: displayString('page.contests.rulesDrawDeals', { participants: participant.many }),
        max: limits.picksPerEntryMax,
      }),
      field.number('countedScores', {
        label: displayString('page.contests.rulesScoresThatCount'),
        helperText: (held) => bestOf(held.countedScores, held.picksPerEntry),
      }),
    ],
    said: (checked) => ({ contestType: ContestType.RANDOM_DRAW, ...checked }),
  }),
  preview: () => null,
  words: (configuration, scoring) => ({ ...configuration, scoring }),
};
