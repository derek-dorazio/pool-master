import { displayString } from '@poolmaster/contract/display-strings';
import { FormField, Input } from '@/features/shared/ui';
import type { ContestRulesValues } from './rules-module';

/** "Scores that count", the field a by-tier and a random-draw contest share (#1409). */
export function CountedScoresField({
  helperText,
  min,
  onChange,
  testId,
  value,
}: {
  helperText: string | undefined;
  /** The field's lowest value, as its rules request schema states it. */
  min: number;
  onChange: (next: Partial<ContestRulesValues>) => void;
  testId: string;
  value: string;
}) {
  return (
    <FormField helperText={helperText} label={displayString('page.contests.rulesScoresThatCount')}>
      <Input
        data-testid={testId}
        min={min}
        onChange={(event) => onChange({ countedScores: event.target.value })}
        type="number"
        value={value}
      />
    </FormField>
  );
}
