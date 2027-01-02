import { zSurvivorContestRules } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { ContestType } from '@poolmaster/contract';
import { requestNumberRange } from '@/features/shared/ui';
import { contestFormPart } from '../contest-form-part';
import type { ContestRulesModule } from './rules-module';

const { lives, reuseTeamsOnceAllUsed } = zSurvivorContestRules.shape;

/** A survivor contest (#719): the lives (#1754), and whether teams can be picked again once all are used (#787). */
export const survivorRules: ContestRulesModule<typeof ContestType.SURVIVOR> = {
  part: (start, { limits }) => contestFormPart({
    shape: { lives, reuseTeamsOnceAllUsed },
    values: { lives: start.lives, reuseTeamsOnceAllUsed: start.reuseTeamsOnceAllUsed },
    fields: (field) => [
      // Every whole number up to the most the API allows is a valid number of lives.
      field.choice('lives', { label: displayString('page.contests.rulesLives'), labelOf: String, max: limits.livesMax, min: requestNumberRange(lives).min }),
      field.yesNo('reuseTeamsOnceAllUsed', { label: displayString('page.contests.rulesSurvivorReuse'), helperText: displayString('page.contests.rulesSurvivorReuseHint') }),
    ],
    said: (checked) => ({ contestType: ContestType.SURVIVOR, ...checked }),
  }),
  preview: (configuration, pickBasis) => ({
    kind: 'games',
    rules: { contestType: ContestType.SURVIVOR, lives: configuration.lives, reuseTeamsOnceAllUsed: configuration.reuseTeamsOnceAllUsed },
    pickBasis,
  }),
  words: (configuration) => configuration,
};
