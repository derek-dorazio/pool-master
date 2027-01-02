import { zPickEmContestRules } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { ContestType, PickEmMode, describePickEmMode, describeRankedTopN, formatPickEmModeName } from '@poolmaster/contract';
import { contestFormPart } from '../contest-form-part';
import { isPickEmScoring } from '../contest-scoring-settings';
import type { ContestRulesModule } from './rules-module';

const { mode, rankedTopN } = zPickEmContestRules.shape;

/**
 * A pick'em (#716): straight up or ranked by confidence, and on a league whose feed sends a weekly
 * poll, how many of the poll's teams make a game count (#2165), empty for every game. Against the
 * spread is the scoring's pick basis (#2018), its template's.
 */
export const pickEmRules: ContestRulesModule<typeof ContestType.PICK_EM> = {
  part: (start, { limits: { rankedTopNMax } }) => contestFormPart({
    shape: { mode, rankedTopN },
    values: { mode: start.mode, rankedTopN: rankedTopNMax === null ? null : start.rankedTopN ?? '' },
    fields: (field) => [
      field.choice('mode', {
        label: displayString('page.contests.rulesMode'),
        helperText: (held) => (held.mode === '' ? undefined : describePickEmMode(held.mode)),
        options: Object.values(PickEmMode).map((each) => ({ value: each, label: formatPickEmModeName(each) })),
      }),
      // A league whose feed sends no poll has no ranked games, so there is nothing to set.
      ...(rankedTopNMax === null ? [] : [
        field.number('rankedTopN', {
          label: displayString('page.contests.rankedInTheTop'),
          helperText: (held) => (typeof held.rankedTopN === 'number' ? describeRankedTopN(held.rankedTopN) : displayString('page.contests.rankedBlank')),
          max: rankedTopNMax,
        }),
      ]),
    ],
    said: (checked) => ({ contestType: ContestType.PICK_EM, ...checked }),
  }),
  preview: (configuration, pickBasis) => ({
    kind: 'games',
    rules: { contestType: ContestType.PICK_EM, mode: configuration.mode, rankedTopN: configuration.rankedTopN },
    pickBasis,
  }),
  // A pick'em's sentence words the scoring it will have (#3379). Both come from one setup, whose
  // answer pairs its contest type with its scoring, so a pick'em's draft always carries settings:
  // one that does not is a defect, refused rather than worded as a shorter preview.
  words: (configuration, scoring) => {
    if (!isPickEmScoring(scoring)) {
      throw new Error(`A pick'em's rules came with ${scoring.scoringDefinition} scoring and no pick'em settings`);
    }
    return { ...configuration, scoring };
  },
};
