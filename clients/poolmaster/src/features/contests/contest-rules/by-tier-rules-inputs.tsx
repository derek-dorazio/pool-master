import { displayString } from '@poolmaster/contract/display-strings';
import { FormField, Input } from '@/features/shared/ui';
import { defaultCountedScoresFor, tieredRosterSizeFor, type ByTierRanges } from './by-tier-rules';
import { CountedScoresField } from './counted-scores-field';
import type { RulesInputsProps } from './rules-module';

/** Picks per tier, with the roster it makes on the event's tiers, then scores that count. */
export function ByTierRulesInputs({
  bounds,
  onChange,
  participant,
  ranges,
  tierCount,
  values,
}: Pick<RulesInputsProps, 'bounds' | 'onChange' | 'participant' | 'tierCount' | 'values'> & { ranges: ByTierRanges }) {
  // The event's picks-per-tier choices (#2107), empty until its tiers are filled.
  const choices = bounds.tieredRosterChoices;
  const rosterSize = tieredRosterSizeFor(values.picksPerTier, choices);

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <FormField
        helperText={tierCount > 0
          ? displayString('page.contests.rulesTierMath', { tiers: tierCount, perTier: values.picksPerTier || '?', roster: rosterSize ?? '—', participants: participant.many })
          : displayString('page.contests.rulesNoTiers')}
        label={displayString('page.contests.rulesPicksPerTier')}
      >
        <Input
          data-testid="contest-tiered-picks-per-tier"
          max={choices.at(-1)?.picksPerTier}
          min={ranges.picksPerTier.min}
          onChange={(event) => {
            const next = event.target.value;
            const countedScores = defaultCountedScoresFor(next, choices);
            onChange(countedScores === null ? { picksPerTier: next } : { countedScores, picksPerTier: next });
          }}
          type="number"
          value={values.picksPerTier}
        />
      </FormField>
      <CountedScoresField
        helperText={rosterSize !== null ? displayString('page.contests.rulesBestOf', { counted: values.countedScores || '?', total: rosterSize }) : undefined}
        min={ranges.countedScores.min}
        onChange={onChange}
        testId="contest-tiered-counted-scores"
        value={values.countedScores}
      />
    </div>
  );
}
