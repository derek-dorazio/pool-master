import { displayString } from '@poolmaster/contract/display-strings';
import type { UseFormReturn } from 'react-hook-form';
import { FormField, Input } from '@/features/shared/ui';
import type { TeamFormValues } from './team-form-schema';
import { TeamIconField } from './team-icon-field';

/** The name and icon fields shared by Create team and Edit team. */
export function TeamFormFields({
  disabled,
  form,
  idPrefix,
  isViewerOwn,
  nameHelperText,
}: {
  disabled: boolean;
  form: UseFormReturn<TeamFormValues>;
  /** Prefixes the field ids and test ids, e.g. `edit-team`. */
  idPrefix: string;
  /** Whether the viewer is naming their own squad ("Your team name") or a commissioner someone else's. */
  isViewerOwn: boolean;
  /** A line under the name field, such as what a blank name means. */
  nameHelperText?: string;
}) {
  return (
    <>
      <FormField error={form.formState.errors.name?.message} helperText={nameHelperText} id={`${idPrefix}-name`} optional={nameHelperText !== undefined} label={isViewerOwn ? displayString('page.teams.teamFormYourTeamName') : displayString('page.teams.teamFormTeamName')}>
        <Input
          data-testid={`${idPrefix}-name`}
          disabled={disabled}
          id={`${idPrefix}-name`}
          maxLength={100}
          type="text"
          {...form.register('name')}
        />
      </FormField>

      <TeamIconField
        disabled={disabled}
        isViewerOwn={isViewerOwn}
        onChange={(iconKey) => form.setValue('iconKey', iconKey, { shouldDirty: true })}
        value={form.watch('iconKey')}
      />
    </>
  );
}
