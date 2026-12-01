import { useForm } from 'react-hook-form';
import { setEventSlotBracketSeats, type SlotBracketSeatsDto, type SportEventParticipantDto } from '@/lib/api';
import { FormField, FormModal, Select, Text } from '@/features/shared/ui';
import { throwApiError } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';
import { seatChanges, seatLabel, seatValuesOf, type SeatValues } from './event-slot-seats-form';

const logger = getLogger().child({ feature: 'root-admin-event-slot-seats' });

/**
 * A slot's bracket seats (#2182), set from the published bracket where the feed sends no seed: each
 * seat takes one of the teams the API says its seed group allows, or stays empty. The bracket is
 * built from the seats on the event's next field sync.
 */
export function EventSlotSeatsDialog({
  eventId,
  field,
  onClose,
  seats,
  slotName,
}: {
  eventId: string;
  field: readonly SportEventParticipantDto[];
  onClose: () => void;
  seats: SlotBracketSeatsDto;
  slotName: string;
}) {
  const testId = 'root-admin-event-slot-seats-dialog';
  const current = seatValuesOf(seats);
  const form = useForm<SeatValues>({ values: current });
  const nameOf = new Map(field.map((row) => [row.id, row.participant.name]));
  const groupOf = new Map(seats.groups.map((group) => [group.id, group]));

  const saveMutation = useInvalidatingMutation({
    mutationFn: async (values: SeatValues) => {
      const response = await setEventSlotBracketSeats({ path: { eventId, seasonSlotId: seats.seasonSlotId }, body: { seats: seatChanges(values, current) } });
      if (!response.data?.slot) throwApiError(response.error, 'The bracket seats response is missing data.');
    },
    invalidates: [
      QueryKeys.rootAdmin.manageSport.slotBracketSeats(eventId, seats.seasonSlotId),
      QueryKeys.rootAdmin.manageSport.event(eventId),
    ],
    onSuccess: onClose,
    onError: (error) =>
      logger.warn({ action: 'event.slot.seats.set.failed', data: { eventId, seasonSlotId: seats.seasonSlotId }, err: error }, 'Setting the slot\'s bracket seats was rejected'),
  });

  return (
    <FormModal
      canSave={form.formState.isDirty && seatChanges(form.getValues(), current).length > 0}
      error={saveMutation.error}
      errorFallback="We could not save the seeds."
      isPending={saveMutation.isPending}
      onCancel={onClose}
      onOpenChange={(open) => !open && onClose()}
      onSave={() => void form.handleSubmit((values) => saveMutation.mutate(values))()}
      open
      pendingLabel="Saving..."
      saveLabel="Save seeds"
      testId={testId}
      title={`${slotName} · Seeds`}
    >
      <div className="grid gap-4">
        <Text tone="muted">
          Set each seed the feed does not send from the league&apos;s published bracket. The bracket follows on the event&apos;s next field sync; Sync now runs it at once.
        </Text>
        {seats.seats.map((seat) => (
          <FormField key={seat.id} label={seatLabel(seat, groupOf.get(seat.seedGroupId))}>
            <Select data-testid={`${testId}-seat-${seat.id}`} {...form.register(seat.id)}>
              <option value="">Empty</option>
              {(groupOf.get(seat.seedGroupId)?.choices ?? []).map((rowId) => <option key={rowId} value={rowId}>{nameOf.get(rowId) ?? rowId}</option>)}
            </Select>
          </FormField>
        ))}
      </div>
    </FormModal>
  );
}
