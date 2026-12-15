import { formText } from '@/features/shared/ui/form-text';
import { zUpdateContestEntryRequest } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { Button, FormField, Input, Notice } from '@/features/shared/ui';

/** The longest entry name the API takes (#2629): its request schema's. */
const ENTRY_NAME_MAX_LENGTH = zUpdateContestEntryRequest.shape.name.unwrap().maxLength ?? undefined;

/**
 * The one rename-entry form (#1579): the name field on an entry's pick screen, where an entry's
 * name changes (#1739). With `save` it carries its own Save name and Cancel; without, the page's
 * Submit saves it.
 */
export function EntryNameField({
  disabled = false,
  error = null,
  onChange,
  save,
  testId,
  value,
}: {
  disabled?: boolean;
  /** Why the last save was refused, shown under the field. */
  error?: string | null;
  onChange: (value: string) => void;
  save?: {
    cancelTestId: string;
    isSaving: boolean;
    onCancel: () => void;
    onSave: (name: string) => void;
    saveTestId: string;
  };
  /** The input's test id. */
  testId: string;
  value: string;
}) {
  const isSaving = save?.isSaving ?? false;
  return (
    <div className="space-y-3">
      <FormField label={displayString('page.contests.nameLabel')}>
        <Input
          data-testid={testId}
          disabled={disabled || isSaving}
          maxLength={ENTRY_NAME_MAX_LENGTH}
          onChange={(event) => onChange(event.target.value)}
          value={value}
        />
      </FormField>
      {save ? (
        <div className="flex flex-wrap gap-3">
          <Button
            data-testid={save.saveTestId}
            disabled={!formText().parse(value) || isSaving}
            isLoading={isSaving}
            onClick={() => save.onSave(formText().parse(value))}
          >
            {isSaving ? displayString('page.contests.nameSaving') : displayString('page.contests.nameSave')}
          </Button>
          <Button data-testid={save.cancelTestId} disabled={isSaving} onClick={save.onCancel} variant="secondary">
            {displayString('page.contests.nameCancel')}
          </Button>
        </div>
      ) : null}
      {error ? <Notice tone="danger">{error}</Notice> : null}
    </div>
  );
}
