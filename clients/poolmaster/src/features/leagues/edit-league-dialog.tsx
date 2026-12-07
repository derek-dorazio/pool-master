import { displayString } from '@poolmaster/shared/display-strings';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { LeagueIconKey } from '@poolmaster/shared/domain';
import { UpdateLeagueDetailsRequestSchema } from '@poolmaster/shared/dto';
import { requestMaxLength } from '@/features/shared/ui/request-bounds';
import { updateLeagueDetails, type LeagueDto } from '@/lib/api';
import {
  FormField,
  FormModal,
  IconPalette,
  Input,
  type MutationActionWorkflowResult,
  Text,
  Textarea,
  useMutationActionWorkflow,
} from '@/features/shared/ui';
import { throwApiError } from '@/lib/errors';
import { syncLeagueCaches } from './league-cache';
import { LEAGUE_ICON_OPTIONS } from './league-icon-catalog';
import { LeagueIcon } from './league-icon';

// The lengths the API takes (#2629): its request schema's, never the form's own.
const LEAGUE_NAME_MAX = requestMaxLength(UpdateLeagueDetailsRequestSchema.shape.name);
const LEAGUE_DESCRIPTION_MAX = requestMaxLength(UpdateLeagueDetailsRequestSchema.shape.description.unwrap());

const editLeagueFormSchema = z.object({
  name: z.string().trim().min(1, displayString('page.leagues.nameRequired')).max(LEAGUE_NAME_MAX, displayString('page.leagues.nameTooLong', { max: LEAGUE_NAME_MAX })),
  description: z.string().trim().max(LEAGUE_DESCRIPTION_MAX, displayString('page.leagues.descriptionTooLong', { max: LEAGUE_DESCRIPTION_MAX })),
  iconKey: z.enum(LeagueIconKey),
});

type EditLeagueFormValues = z.infer<typeof editLeagueFormSchema>;

/**
 * League settings › General's Edit: name, description and icon in one dialog with one Save
 * (rules/ux-rules.md §12 item 4: three simple fields, so a dialog, not a page). A save closes it
 * and confirms with a toast.
 */
export function EditLeagueDialog({ league, onClose, open }: { league: LeagueDto; onClose: () => void; open: boolean }) {
  const queryClient = useQueryClient();
  // The save lives here, not in the form, so a failed attempt's reason survives a re-render of the form.
  const save = useMutationActionWorkflow({
    action: async (values: EditLeagueFormValues) => {
      // One request carries all three fields, so a save never lands half-applied. An empty
      // description is left out, which the contract reads as clearing it.
      const response = await updateLeagueDetails({
        path: { id: league.id },
        body: {
          name: values.name,
          ...(values.description ? { description: values.description } : {}),
          iconKey: values.iconKey,
        },
      });
      if (!response.data?.league) {
        throwApiError(response.error, 'League update response is missing data.');
      }
      return response.data.league;
    },
    onSuccess: (updated) => {
      syncLeagueCaches(queryClient, updated);
    },
    onClose,
    successToast: { title: displayString('page.leagues.editLeagueSaved'), tone: 'success' },
  });
  const cancel = () => {
    // A failed save's reason belongs to that attempt; the next opening starts clean.
    save.reset();
    onClose();
  };

  // Mounted only while open, so each opening starts from the league as it is, and a background
  // refetch never overwrites what the commissioner has typed (rules/react-ui-rules.md §5 Server
  // Data Form-State Hazard).
  return open ? <EditLeagueForm league={league} onCancel={cancel} save={save} /> : null;
}

type LeagueSave = MutationActionWorkflowResult<LeagueDto, EditLeagueFormValues>;

function EditLeagueForm({ league, onCancel, save }: { league: LeagueDto; onCancel: () => void; save: LeagueSave }) {
  const form = useForm<EditLeagueFormValues>({
    resolver: zodResolver(editLeagueFormSchema),
    defaultValues: {
      name: league.name,
      description: league.description ?? '',
      iconKey: league.iconKey,
    },
  });
  const iconKey = form.watch('iconKey');
  // Typing again clears a failed save's reason, but never a toast already showing.
  const clearError = () => {
    if (save.isError) {
      save.reset();
    }
  };

  return (
    <FormModal
      error={save.error}
      errorFallback={displayString('page.leagues.editLeagueWeCouldNot')}
      isPending={save.isPending}
      onCancel={onCancel}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          onCancel();
        }
      }}
      // A failed save shows its reason in the dialog, so the rejection is already handled.
      onSave={() => void form.handleSubmit((values) => save.run(values).catch(() => undefined))()}
      open
      pendingLabel={displayString('page.leagues.editEventSaving')}
      saveLabel={displayString('page.leagues.editLeagueSaveLeague')}
      saveTestId="edit-league-save"
      size="lg"
      testId="edit-league-dialog"
      title={displayString('page.leagues.editLeagueEditLeague')}
    >
      <div className="space-y-4">
        <FormField error={form.formState.errors.name?.message} id="edit-league-name" label={displayString('page.leagues.createLeagueLeagueName')}>
          <Input
            data-testid="edit-league-name"
            disabled={save.isPending}
            id="edit-league-name"
            type="text"
            {...form.register('name', { onChange: clearError })}
          />
        </FormField>

        <FormField
          error={form.formState.errors.description?.message}
          id="edit-league-description"
          label={displayString('page.leagues.createLeagueDescription')}
          optional
        >
          <Textarea
            data-testid="edit-league-description"
            disabled={save.isPending}
            id="edit-league-description"
            {...form.register('description', { onChange: clearError })}
          />
        </FormField>

        <fieldset className="space-y-2">
          <legend><Text variant="strong">{displayString('page.leagues.editLeagueIcon')}</Text></legend>
          <IconPalette
            aria-label={displayString('page.leagues.editLeagueLeagueIcon')}
            disabled={save.isPending}
            iconTone="primary"
            onSelect={(key) => form.setValue('iconKey', key, { shouldDirty: true })}
            optionTestIdPrefix="league-icon"
            options={LEAGUE_ICON_OPTIONS}
            renderOptionIcon={(icon) => <LeagueIcon iconKey={icon.key} size="md" />}
            testId="league-icon-palette"
            value={iconKey}
          />
        </fieldset>
      </div>
    </FormModal>
  );
}
