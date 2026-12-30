import { formText } from '@/features/shared/ui/form-text';
import { zUpdateLeagueDetailsRequest } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { LeagueIconKey } from '@poolmaster/contract';
import { requestMaxLength } from '@/features/shared/ui/request-bounds';
import { getLeagueQueryKey, listLeaguesQueryKey, updateLeagueDetailsMutation, type LeagueDto, type LeagueResponse, type UpdateLeagueDetailsData } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { apiWrite, useWrite, type WriteAction } from '@/lib/api-writes';
import {
  FormField,
  FormModal,
  IconPalette,
  Input,
  Text,
  Textarea,
} from '@/features/shared/ui';
import { leagueContextReads } from './league-cache';
import { LEAGUE_ICON_OPTIONS } from './league-icon-catalog';
import { LeagueIcon } from './league-icon';

// The lengths the API takes (#2629): its request schema's, never the form's own.
const LEAGUE_NAME_MAX = requestMaxLength(zUpdateLeagueDetailsRequest.shape.name);
const LEAGUE_DESCRIPTION_MAX = requestMaxLength(zUpdateLeagueDetailsRequest.shape.description.unwrap());

const editLeagueFormSchema = z.object({
  name: formText().min(1, displayString('page.leagues.nameRequired')).max(LEAGUE_NAME_MAX, displayString('page.leagues.nameTooLong', { max: LEAGUE_NAME_MAX })),
  description: formText().max(LEAGUE_DESCRIPTION_MAX, displayString('page.leagues.descriptionTooLong', { max: LEAGUE_DESCRIPTION_MAX })),
  iconKey: z.enum(LeagueIconKey),
});

type EditLeagueFormValues = z.infer<typeof editLeagueFormSchema>;

const editLeagueWrite = apiWrite(updateLeagueDetailsMutation, {
  // The answer is the league alone, which is neither read's whole answer, so each is read again.
  invalidates: (answer, request) => [
    ...leagueContextReads(answer.league.leagueCode),
    readsOf(getLeagueQueryKey, { path: { id: request.path.id } }),
    listLeaguesQueryKey(),
  ],
  saved: () => ({ title: displayString('page.leagues.editLeagueSaved'), tone: 'success' }),
  log: { feature: 'edit-league-dialog', action: 'league.details.save' },
});

/**
 * League settings › General's Edit: name, description and icon in one dialog with one Save
 * (rules/ux-rules.md §12 item 4: three simple fields, so a dialog, not a page). A save closes it
 * and confirms with a toast.
 */
export function EditLeagueDialog({ league, onClose, open }: { league: LeagueDto; onClose: () => void; open: boolean }) {
  // The save lives here, not in the form, so a failed attempt's reason survives a re-render of the form.
  const save = useWrite(editLeagueWrite);
  const cancel = () => {
    // A failed save's reason belongs to that attempt; the next opening starts clean.
    save.reset();
    onClose();
  };

  // Mounted only while open, so each opening starts from the league as it is, and a background
  // refetch never overwrites what the commissioner has typed (rules/react-ui-rules.md §5 Server
  // Data Form-State Hazard).
  return open ? <EditLeagueForm league={league} onCancel={cancel} onSaved={onClose} save={save} /> : null;
}

type LeagueSave = WriteAction<LeagueResponse, { path: UpdateLeagueDetailsData['path']; body: UpdateLeagueDetailsData['body'] }>;

function EditLeagueForm({ league, onCancel, onSaved, save }: { league: LeagueDto; onCancel: () => void; onSaved: () => void; save: LeagueSave }) {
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
    if (save.error !== null) {
      save.reset();
    }
  };
  const saveLeague = async (values: EditLeagueFormValues) => {
    // One request carries all three fields, so a save never lands half-applied. An empty
    // description is left out, which the contract reads as clearing it.
    const outcome = await save.run({
      path: { id: league.id },
      body: {
        name: values.name,
        ...(values.description ? { description: values.description } : {}),
        iconKey: values.iconKey,
      },
    });
    if (outcome.saved) onSaved();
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
      onSave={() => void form.handleSubmit(saveLeague)()}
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
