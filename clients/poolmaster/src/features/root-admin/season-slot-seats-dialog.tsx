import type { QueryKey } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { ProviderPlayoffSeeds } from '@poolmaster/shared/domain';
import { loadSeasonSlotProviderSeeds, setSeasonSeedGroupNames, setSeasonSlotBracketSeats, type SeasonSlotBracketSeatsDto } from '@/lib/api';
import { Button, FormField, FormModal, Input, Select, Text } from '@/features/shared/ui';
import { throwApiError } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';
import { groupNameChanges, groupNameValuesOf, namedGroupsOf, seatChanges, seatGroupValuesOf, seatLabel, seatValuesOf, type GroupNameValues, type SeatGroupValues, type SeatValues } from './season-slot-seats-form';

const logger = getLogger().child({ feature: 'root-admin-season-slot-seats' });

/**
 * A Season slot's bracket seats (#2182, #2053), always set by a root admin and shown here for
 * review: each seat takes one of the Season's teams, or stays empty. Where the league's provider
 * sends seeds, one press loads them into the seats (10h.2c.4); otherwise each is keyed in from the
 * published bracket. Once the slot's event is released the seats are read-only. Set before the
 * postseason's event exists, they let the sync place its first round; once the event exists, its
 * bracket follows on its next field sync. A region named afresh each Season (March Madness's) takes
 * its name here too, and can be corrected even after release (10h.2f). A seat whose group the
 * Season sets (a World Cup third's) takes its group beside its team (10h.3a).
 */
export function SeasonSlotSeatsDialog({
  invalidates,
  onClose,
  seats,
  slotName,
}: {
  /** What else the seats change: the event playing the slot, where one does. */
  invalidates: readonly QueryKey[];
  onClose: () => void;
  seats: SeasonSlotBracketSeatsDto;
  slotName: string;
}) {
  const testId = 'root-admin-season-slot-seats-dialog';
  const current = seatValuesOf(seats);
  const form = useForm<SeatValues>({ values: current });
  const groupOf = new Map(seats.groups.map((group) => [group.id, group]));
  const namedGroups = namedGroupsOf(seats);
  const currentNames = groupNameValuesOf(seats);
  const namesForm = useForm<GroupNameValues>({ values: currentNames });
  const nameValues = namesForm.watch();
  const currentGroups = seatGroupValuesOf(seats);
  const groupsForm = useForm<SeatGroupValues>({ values: currentGroups });
  const groupValues = groupsForm.watch();

  const saveMutation = useInvalidatingMutation({
    mutationFn: async ({ values, names, groups }: { values: SeatValues; names: GroupNameValues; groups: SeatGroupValues }) => {
      const nameWrites = groupNameChanges(names, currentNames);
      if (nameWrites.length > 0) {
        const response = await setSeasonSeedGroupNames({ path: { seasonSlotId: seats.seasonSlotId }, body: { names: nameWrites } });
        if (!response.data?.groups) throwApiError(response.error, 'The region names response is missing data.');
      }
      const seatWrites = seats.editable ? seatChanges(values, current, groups, currentGroups) : [];
      if (seatWrites.length > 0) {
        const response = await setSeasonSlotBracketSeats({ path: { seasonSlotId: seats.seasonSlotId }, body: { seats: seatWrites } });
        if (!response.data?.slot) throwApiError(response.error, 'The bracket seats response is missing data.');
      }
    },
    invalidates: [QueryKeys.rootAdmin.manageSport.seasonSlotBracketSeats(seats.seasonSlotId), ...invalidates],
    onSuccess: onClose,
    onError: (error) =>
      logger.warn({ action: 'season.slot.seats.set.failed', data: { seasonSlotId: seats.seasonSlotId }, err: error }, 'Setting the slot\'s bracket seats was rejected'),
  });

  const loadMutation = useInvalidatingMutation({
    mutationFn: async () => {
      const response = await loadSeasonSlotProviderSeeds({ path: { seasonSlotId: seats.seasonSlotId } });
      if (!response.data?.slot) throwApiError(response.error, 'The bracket seats response is missing data.');
    },
    invalidates: [QueryKeys.rootAdmin.manageSport.seasonSlotBracketSeats(seats.seasonSlotId), ...invalidates],
    onError: (error) =>
      logger.warn({ action: 'season.slot.seats.load.failed', data: { seasonSlotId: seats.seasonSlotId }, err: error }, 'Loading the slot\'s seeds from the provider was rejected'),
  });
  const canLoad = seats.editable && seats.providerSeeds === ProviderPlayoffSeeds.SENT;

  return (
    <FormModal
      canSave={(seats.editable && seatChanges(form.watch(), current, groupValues, currentGroups).length > 0)
        || groupNameChanges(nameValues, currentNames).length > 0}
      error={saveMutation.error ?? loadMutation.error}
      errorFallback="We could not save the seeds."
      isPending={saveMutation.isPending || loadMutation.isPending}
      onCancel={onClose}
      onOpenChange={(open) => !open && onClose()}
      onSave={() => void form.handleSubmit((values) => saveMutation.mutate({ values, names: namesForm.getValues(), groups: groupsForm.getValues() }))()}
      open
      pendingLabel="Saving..."
      saveLabel="Save seeds"
      testId={testId}
      title={`${slotName} · Seeds`}
    >
      <div className="grid gap-4">
        <Text tone="muted">
          {canLoad
            ? 'Load the seeds the league\'s provider sends, then check each against the league\'s published bracket and correct any here.'
            : 'Set each seed from the league\'s published bracket.'}
          {' '}The sync places the playoffs&apos; games by these seeds, and an event&apos;s bracket follows on its next field sync; Sync now runs it at once.
        </Text>
        {canLoad && (
          <div>
            <Button
              data-testid={`${testId}-load-provider-seeds`}
              disabled={loadMutation.isPending || saveMutation.isPending}
              onClick={() => loadMutation.mutate()}
              size="sm"
              variant="secondary"
            >
              {loadMutation.isPending ? 'Loading seeds...' : 'Load seeds from provider'}
            </Button>
          </div>
        )}
        {namedGroups.map((group) => (
          <FormField key={group.id} label={`${group.name} name this season`}>
            <Input data-testid={`${testId}-group-name-${group.id}`} maxLength={100} placeholder="As the published bracket names it" {...namesForm.register(group.id)} />
          </FormField>
        ))}
        {seats.seats.map((seat) => (
          <FormField key={seat.id} label={seatLabel(seat, seat.seedGroupId === null ? undefined : groupOf.get(seat.seedGroupId))}>
            <div className="grid gap-2">
              {seat.groupSetPerSeason && (
                <Select aria-label="Group" data-testid={`${testId}-seat-group-${seat.id}`} disabled={!seats.editable} {...groupsForm.register(seat.id)}>
                  <option value="">No group</option>
                  {seats.groups.map((group) => <option key={group.id} value={group.id}>{group.shownName}</option>)}
                </Select>
              )}
              <Select data-testid={`${testId}-seat-${seat.id}`} disabled={!seats.editable} {...form.register(seat.id)}>
                <option value="">Empty</option>
                {seats.teams.map((team) => <option key={team.participantId} value={team.participantId}>{team.name}</option>)}
              </Select>
            </div>
          </FormField>
        ))}
      </div>
    </FormModal>
  );
}
