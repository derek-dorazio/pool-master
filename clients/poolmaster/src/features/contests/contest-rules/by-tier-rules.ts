import { displayString } from '@poolmaster/contract/display-strings';
import type { SportNoun } from '@poolmaster/contract';
import type { z } from 'zod';
import type { TieredRosterChoiceDto } from '@/lib/api';
import { contestFormPart } from '../contest-form-part';
import { bestOf, type ContestRulesFacts } from './rules-module';

/**
 * What the two variants that pick by tier share: a tiered contest picks from its event's field
 * and a Clutch Card from its player set (#2030), and both state picks per tier and scores that
 * count. Each variant's own file gives its tag, its request schema and its word for what is
 * picked; nothing here names a contest type.
 */

/** The roster a picks-per-tier value makes on the event's tiers, as the API's choices say, or null when it offers none. */
export function tieredRosterSizeFor(picksPerTier: number | string, choices: readonly TieredRosterChoiceDto[]) {
  return choices.find((choice) => choice.picksPerTier === picksPerTier)?.rosterSize ?? null;
}

/** The by-tier fields: picks per tier, with the roster it makes, which proposes the API's count for it until the person sets their own. */
export function byTierPart<Tag extends string>({ contestType, facts, participant, shape, start }: {
  contestType: Tag;
  facts: Pick<ContestRulesFacts, 'tierCount' | 'tieredRosterChoices'>;
  participant: SportNoun;
  shape: { picksPerTier: z.ZodNumber; countedScores: z.ZodNumber };
  start: { picksPerTier: number; countedScores: number };
}) {
  const { tierCount, tieredRosterChoices: choices } = facts;
  return contestFormPart({
    shape: { picksPerTier: shape.picksPerTier, countedScores: shape.countedScores },
    values: { picksPerTier: start.picksPerTier, countedScores: start.countedScores },
    fields: (field) => [
      field.number('picksPerTier', {
        label: displayString('page.contests.rulesPicksPerTier'),
        helperText: ({ picksPerTier }) => (tierCount === 0
          ? displayString('page.contests.rulesNoTiers')
          : displayString('page.contests.rulesTierMath', { tiers: tierCount, perTier: picksPerTier === '' ? '?' : picksPerTier, roster: tieredRosterSizeFor(picksPerTier, choices) ?? '—', participants: participant.many })),
        // The choices are the picks per tier the event's tiers take, in order; the last is the most.
        max: choices.at(-1)?.picksPerTier,
        proposes: { field: 'countedScores', from: choices.map((choice) => ({ when: choice.picksPerTier, value: choice.countedScoresDefault })) },
      }),
      field.number('countedScores', {
        label: displayString('page.contests.rulesScoresThatCount'),
        helperText: ({ countedScores, picksPerTier }) => {
          const rosterSize = tieredRosterSizeFor(picksPerTier, choices);
          return rosterSize === null ? undefined : bestOf(countedScores, rosterSize);
        },
      }),
    ],
    said: ({ countedScores, picksPerTier }) => ({ contestType, picksPerTier, countedScores }),
  });
}
