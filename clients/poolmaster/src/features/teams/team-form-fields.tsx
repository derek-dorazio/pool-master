import { displayString } from '@poolmaster/contract/display-strings';
import type { UseFormReturn } from 'react-hook-form';
import { FormField, IconPalette, Input, Text } from '@/features/shared/ui';
import type { TeamFormValues } from './team-form-schema';
import { TEAM_ICON_OPTIONS } from './team-icon-catalog';
import { TeamAvatar } from './team-avatar';

/** The name field and icon palette shared by Create team and Edit team. */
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
  const iconKey = form.watch('iconKey');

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

      <fieldset className="space-y-2">
        <legend><Text variant="strong">{isViewerOwn ? displayString('page.teams.teamFormYourIcon') : displayString('page.teams.teamFormIcon')}</Text></legend>
        <IconPalette
          aria-label={isViewerOwn ? displayString('page.teams.teamFormYourIcon') : displayString('page.teams.teamFormIcon')}
          disabled={disabled}
          onSelect={(key) => form.setValue('iconKey', key, { shouldDirty: true })}
          optionTestIdPrefix="team-icon"
          options={TEAM_ICON_OPTIONS}
          renderOptionIcon={(icon) => <TeamAvatar iconKey={icon.key} />}
          testId="team-icon-palette"
          value={iconKey}
        />
      </fieldset>
    </>
  );
}
