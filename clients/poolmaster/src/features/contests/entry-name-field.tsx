import { zUpdateContestEntryRequest } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { FormField, Input, Notice } from '@/features/shared/ui';

/** The longest entry name the API takes (#2629): its request schema's. */
const ENTRY_NAME_MAX_LENGTH = zUpdateContestEntryRequest.shape.name.unwrap().maxLength ?? undefined;

/**
 * The one rename-entry form (#1579): the name field on an entry's pick screen, where an entry's
 * name changes (#1739). The card's one button saves it. A game pick screen's name is a field of
 * its form instead (`GamePicksFinishSection`).
 */
export function EntryNameField({
  disabled = false,
  error = null,
  onChange,
  testId,
  value,
}: {
  disabled?: boolean;
  /** Why the last save was refused, shown under the field. */
  error?: string | null;
  onChange: (value: string) => void;
  /** The input's test id. */
  testId: string;
  value: string;
}) {
  return (
    <div className="space-y-3">
      <FormField label={displayString('page.contests.nameLabel')}>
        <Input
          data-testid={testId}
          disabled={disabled}
          maxLength={ENTRY_NAME_MAX_LENGTH}
          onChange={(event) => onChange(event.target.value)}
          value={value}
        />
      </FormField>
      {error ? <Notice tone="danger">{error}</Notice> : null}
    </div>
  );
}
