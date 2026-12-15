import { formText } from '@/features/shared/ui/form-text';
import { displayString } from '@poolmaster/contract/display-strings';
import { FormField, Input } from '@/features/shared/ui';
import { parseTiebreakerGuess, type TiebreakerRange } from './contest-tiebreaker';

/**
 * A pick'em week's or a bracket's tiebreaker (#1769): one number, the total of a named game's
 * score, typed in the Name and submit card and saved by its button. The label names the game:
 * "Tiebreaker · total points, SEA @ SF".
 *
 * Not `TiebreakerField` (contest-entry-selection.tsx): a roster contest picks its tiebreaker from
 * its range in a select, and saves it with the entry details.
 */
export function TiebreakerNumberField({
  disabled = false,
  label,
  onChange,
  range,
  testId,
  text,
}: {
  disabled?: boolean;
  label: string;
  onChange: (text: string) => void;
  /** The guesses the server takes, from the contest's tiebreaker on the picks read. */
  range: TiebreakerRange;
  /** The input's test id. */
  testId: string;
  text: string;
}) {
  const isInvalid = formText().parse(text) !== '' && parseTiebreakerGuess(text, range) === null;
  return (
    <FormField error={isInvalid ? displayString('page.contests.tiebreakerWholeNumber', { min: range.min, max: range.max }) : undefined} label={label}>
      <Input
        data-testid={testId}
        disabled={disabled}
        inputMode="numeric"
        max={range.max}
        min={range.min}
        onChange={(event) => onChange(event.target.value)}
        type="number"
        value={text}
      />
    </FormField>
  );
}
