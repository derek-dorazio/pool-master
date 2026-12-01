import type { QueryKey } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { setSeasonSlotBracketSeats, type SeasonSlotBracketSeatsDto } from '@/lib/api';
import { FormField, FormModal, Select, Text } from '@/features/shared/ui';
import { throwApiError } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';
import { seatChanges, seatLabel, seatValuesOf, type SeatValues } from './season-slot-seats-form';

const logger = getLogger().child({ feature: 'root-admin-season-slot-seats' });

/**
 * A Season slot's bracket seats (#2182, #2053), set from the published bracket where the feed sends
 * no seed: each seat takes one of the Season's teams, or stays empty. Once the slot's event is
 * released the seats are read-only. Set before the postseason's event exists, they let the sync place its first round; once
 * the event exists, its bracket follows on its next field sync.
 */
export function SeasonSlotSeatsDialog({
  invalidates = [],
  onClose,
  seats,
  slotName,
}: {
  /** What else the seats change: the event playing the slot, where one does. */
  invalidates?: readonly QueryKey[];
  onClose: () => void;
  seats: SeasonSlotBracketSeatsDto;
  slotName: string;
}) {
  const testId = 'root-admin-season-slot-seats-dialog';
  const current = seatValuesOf(seats);
  const form = useForm<SeatValues>({ values: current });
  const groupOf = new Map(seats.groups.map((group) => [group.id, group]));

  const saveMutation = useInvalidatingMutation({
    mutationFn: async (values: SeatValues) => {
      const response = await setSeasonSlotBracketSeats({ path: { seasonSlotId: seats.seasonSlotId }, body: { seats: seatChanges(values, current) } });
      if (!response.data?.slot) throwApiError(response.error, 'The bracket seats response is missing data.');
    },
    invalidates: [QueryKeys.rootAdmin.manageSport.seasonSlotBracketSeats(seats.seasonSlotId), ...invalidates],
    onSuccess: onClose,
    onError: (error) =>
      logger.warn({ action: 'season.slot.seats.set.failed', data: { seasonSlotId: seats.seasonSlotId }, err: error }, 'Setting the slot\'s bracket seats was rejected'),
  });

  return (
    <FormModal
      canSave={seats.editable && form.formState.isDirty && seatChanges(form.getValues(), current).length > 0}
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
          Set each seed the feed does not send from the league&apos;s published bracket. The sync places the playoffs&apos; games by these seeds, and an event&apos;s bracket follows on its next field sync; Sync now runs it at once.
        </Text>
        {seats.seats.map((seat) => (
          <FormField key={seat.id} label={seatLabel(seat, groupOf.get(seat.seedGroupId))}>
            <Select data-testid={`${testId}-seat-${seat.id}`} disabled={!seats.editable} {...form.register(seat.id)}>
              <option value="">Empty</option>
              {seats.teams.map((team) => <option key={team.participantId} value={team.participantId}>{team.name}</option>)}
            </Select>
          </FormField>
        ))}
      </div>
    </FormModal>
  );
}
