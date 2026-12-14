import { zodResolver } from '@hookform/resolvers/zod';
import { enumLabel, slotLabel } from '@poolmaster/shared/display-strings';
import { explicitOrderValues, SlotWindowStatusOrder } from '@poolmaster/shared/domain';
import { useForm } from 'react-hook-form';
import { setSeasonSlotWindow } from '@/lib/api';
import { DateTimeField, DetailEditModal, DisplayPreferencesContext, FormField, formatDateTimeDisplay, Select, useDisplayPreferences, type Fact } from '@/features/shared/ui';
import { throwApiError } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';
import type { SeasonSlotRow } from './league-structure-rows';
import { slotWindowRequestBody, slotWindowSchema, slotWindowValuesOf, type SlotWindowValues } from './season-slot-window-form';
import { useDetailEditDialog } from './use-detail-edit-dialog';

const logger = getLogger().child({ feature: 'root-admin-season-slot' });

/**
 * A Season slot from the Structure tab's Season slots (⤢, #2149): all of it to read. A slot the
 * league's selected provider places by date window (`placedByWindow`) offers Edit for its window:
 * from, to and whether it is the published dates, read off the league's published schedule. The
 * next events sync places by it; Sync now runs it at once. Its times read and are typed in the
 * league's time zone, the one its published schedule is in, and the boxes name it.
 */
export function SeasonSlotDialog({ onClose, slot, sportLeagueId, timeZone }: { onClose: () => void; slot: SeasonSlotRow; sportLeagueId: string; timeZone: string }) {
  const preferences = { ...useDisplayPreferences(), timeZone };
  const current = slotWindowValuesOf(slot, timeZone);
  const form = useForm<SlotWindowValues>({ resolver: zodResolver(slotWindowSchema), defaultValues: current, mode: 'onChange' });
  const dialog = useDetailEditDialog(form, current, onClose);
  const saveMutation = useInvalidatingMutation({
    mutationFn: async (values: SlotWindowValues) => {
      const response = await setSeasonSlotWindow({ path: { seasonSlotId: slot.id }, body: slotWindowRequestBody(values, timeZone) });
      if (!response.data?.window) throwApiError(response.error, 'The slot window response is missing data.');
    },
    invalidates: [QueryKeys.sportLeagues.seasons(sportLeagueId)],
    onSuccess: () => dialog.saved(),
    onError: (error) =>
      logger.warn({ action: 'season.slot.window.set.failed', data: { seasonSlotId: slot.id }, err: error }, 'Setting the slot\'s window was rejected'),
  });

  const testId = 'root-admin-season-slot-dialog';
  const facts: Fact[] = [
    { id: 'slot', label: 'Slot', value: slotLabel(slot), testId: `${testId}-slot` },
    { id: 'season', label: 'Season', value: slot.seasonName, testId: `${testId}-season` },
    { id: 'competition', label: 'Competition', value: `${slot.competitionCode} · ${enumLabel('LeaguePhase', slot.phase)}`, testId: `${testId}-competition` },
    { id: 'status', label: 'Status', value: enumLabel('SeasonSlotStatus', slot.status), testId: `${testId}-status` },
    { id: 'starts', label: 'Starts', value: formatDateTimeDisplay(slot.startsAt, preferences, 'Not known yet'), testId: `${testId}-starts` },
    { id: 'ends', label: 'Ends', value: formatDateTimeDisplay(slot.endsAt, preferences, 'Not known yet'), testId: `${testId}-ends` },
    {
      id: 'window',
      label: 'Window',
      value: slot.window === null
        ? (slot.placedByWindow ? 'Not set yet' : 'None: not placed by date window')
        : `${formatDateTimeDisplay(slot.window.startsAt, preferences)} to ${formatDateTimeDisplay(slot.window.endsAt, preferences)} · ${enumLabel('SlotWindowStatus', slot.window.status)}`,
      testId: `${testId}-window`,
    },
  ];
  const modal = dialog.modalProps(saveMutation);
  // Both read every render, so the form tracks both from the first: a slot with no window starts invalid.
  const { isDirty, isValid } = form.formState;

  return (
    <DisplayPreferencesContext.Provider value={preferences}>
    <DetailEditModal
      editLabel="Change window"
      {...modal}
      canSave={isValid && isDirty}
      errorFallback="We could not save the slot's window."
      facts={facts}
      onEdit={slot.placedByWindow ? modal.onEdit : undefined}
      saveLabel="Save window"
      testId={testId}
      title={dialog.mode === 'view' ? slotLabel(slot) : `${slotLabel(slot)} · Window`}
    >
      <div className="grid gap-4">
        <FormField
          error={form.formState.errors.startsAt?.message}
          help="From the league's published schedule for this Season. The feed's games starting from here, up to the end, are placed on this slot."
          label="From"
        >
          <DateTimeField data-testid={`${testId}-window-starts`} {...form.register('startsAt')} />
        </FormField>
        <FormField error={form.formState.errors.endsAt?.message} help="The window ends just before this moment." label="To">
          <DateTimeField data-testid={`${testId}-window-ends`} {...form.register('endsAt')} />
        </FormField>
        <FormField help="Confirmed for the published dates. Tentative for a best guess, which the sync confirms once it places one of the slot's games in it." label="Dates are">
          <Select data-testid={`${testId}-window-status`} {...form.register('status')}>
            {explicitOrderValues(SlotWindowStatusOrder).map((status) => <option key={status} value={status}>{enumLabel('SlotWindowStatus', status)}</option>)}
          </Select>
        </FormField>
      </div>
    </DetailEditModal>
    </DisplayPreferencesContext.Provider>
  );
}
