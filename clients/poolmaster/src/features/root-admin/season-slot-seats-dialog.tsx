import { displayString } from '@poolmaster/contract/display-strings';
import type { QueryKey } from '@tanstack/react-query';
import type { ComponentProps } from 'react';
import { useForm } from 'react-hook-form';
import { ProviderPlayoffSeeds } from '@poolmaster/contract';
import { loadSeasonSlotProviderSeeds, setSeasonSlotBracketSeats, type SeasonSlotBracketSeatsDto } from '@/lib/api';
import { Button, FormField, FormModal, Input, QueryState, Select, Text } from '@/features/shared/ui';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { groupNameChanges, groupNameValuesOf, namedGroupsOf, seatChanges, seatGroupValuesOf, seatLabel, seatValuesOf, type GroupNameValues, type SeatGroupValues, type SeatValues } from './season-slot-seats-form';
import { getSeasonSlotBracketSeatsQueryKey } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { syncFindingReads } from './sync-finding-reads';

const logger = getLogger().child({ feature: 'root-admin-season-slot-seats' });

/**
 * A Season slot's bracket seats (#2182, #2053), always set by a root admin and shown here for
 * review: each seat takes one of the Season's teams, or stays empty. Where the league's provider
 * sends seeds, one press loads them into the seats (10h.2c.4); otherwise each is keyed in from the
 * published bracket. Once the slot's event is released the seats are read-only. Set before the
 * postseason's event exists, they let the sync place its first round; once the event exists, its
 * bracket follows on its next field sync. A region named afresh each Season (March Madness's) takes
 * its name here too, for as long as the API answers names can change (`namesEditable`): even after
 * release, never once the championship year closes (10h.2f). A seat whose group the
 * Season sets (a World Cup third's) takes its group beside its team (10h.3a). Each seat offers the
 * teams the API answers it can take (#3295): its group's, less those placed on another seat.
 */
export function SeasonSlotSeatsDialog({
  invalidates,
  onClose,
  query,
  seasonSlotId,
  slotName,
}: {
  /** What else the seats change: the event playing the slot, where one does. */
  invalidates: readonly QueryKey[];
  onClose: () => void;
  /** The slot's seats, read by whoever opened this: the dialog says inside that they are loading or did not load. */
  query: ComponentProps<typeof QueryState<SeasonSlotBracketSeatsDto>>['query'];
  seasonSlotId: string;
  slotName: string;
}) {
  const seats = query.data;
  const testId = 'root-admin-season-slot-seats-dialog';
  const current = seats === undefined ? {} : seatValuesOf(seats);
  const form = useForm<SeatValues>({ values: current });
  const currentNames = seats === undefined ? {} : groupNameValuesOf(seats);
  const namesForm = useForm<GroupNameValues>({ values: currentNames });
  const nameValues = namesForm.watch();
  const currentGroups = seats === undefined ? {} : seatGroupValuesOf(seats);
  const groupsForm = useForm<SeatGroupValues>({ values: currentGroups });
  const groupValues = groupsForm.watch();

  const saveMutation = useInvalidatingMutation({
    // One request (#3132): the region names and the seats are saved together or not at all.
    mutationFn: async ({ values, names, groups }: { values: SeatValues; names: GroupNameValues; groups: SeatGroupValues }) => {
      const nameWrites = seats?.namesEditable === true ? groupNameChanges(names, currentNames) : [];
      const seatWrites = seats?.editable === true ? seatChanges(values, current, groups, currentGroups) : [];
      await setSeasonSlotBracketSeats({
        path: { seasonSlotId },
        body: {
          ...(nameWrites.length > 0 ? { seedGroupNames: nameWrites } : {}),
          ...(seatWrites.length > 0 ? { seats: seatWrites } : {}),
        },
      });
    },
    invalidates: [readsOf(getSeasonSlotBracketSeatsQueryKey, { path: { seasonSlotId } }), ...syncFindingReads(), ...invalidates],
    onSuccess: onClose,
    onError: (error) =>
      logger.warn({ action: 'season.slot.seats.set.failed', data: { seasonSlotId }, err: error }, 'Setting the slot\'s bracket seats was rejected'),
  });

  const loadMutation = useInvalidatingMutation({
    mutationFn: async () => {
      await loadSeasonSlotProviderSeeds({ path: { seasonSlotId } });
    },
    invalidates: [readsOf(getSeasonSlotBracketSeatsQueryKey, { path: { seasonSlotId } }), ...syncFindingReads(), ...invalidates],
    onError: (error) =>
      logger.warn({ action: 'season.slot.seats.load.failed', data: { seasonSlotId }, err: error }, 'Loading the slot\'s seeds from the provider was rejected'),
  });
  const canLoad = seats?.editable === true && seats.providerSeeds === ProviderPlayoffSeeds.SENT;

  return (
    <FormModal
      canSave={(seats?.editable === true && seatChanges(form.watch(), current, groupValues, currentGroups).length > 0)
        || (seats?.namesEditable === true && groupNameChanges(nameValues, currentNames).length > 0)}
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
      <QueryState
        error={displayString('page.rootAdmin.seasonSlotSeedsFailed')}
        loading={displayString('page.rootAdmin.seasonSlotSeedsLoading')}
        query={query}
        size="plain"
        testId="root-admin-season-slot-seeds"
      >
        {(read) => (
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
            {namedGroupsOf(read).map((group) => (
              <FormField key={group.id} label={`${group.name} name this season`}>
                <Input data-testid={`${testId}-group-name-${group.id}`} disabled={!read.namesEditable} maxLength={100} placeholder="As the published bracket names it" {...namesForm.register(group.id)} />
              </FormField>
            ))}
            {read.seats.map((seat) => (
              <FormField key={seat.id} label={seatLabel(seat, seat.seedGroupId === null ? undefined : read.groups.find(({ id }) => id === seat.seedGroupId))}>
                <div className="grid gap-2">
                  {seat.groupSetPerSeason && (
                    <Select aria-label="Group" data-testid={`${testId}-seat-group-${seat.id}`} disabled={!read.editable} {...groupsForm.register(seat.id)}>
                      <option value="">No group</option>
                      {read.groups.map((group) => <option key={group.id} value={group.id}>{group.shownName}</option>)}
                    </Select>
                  )}
                  <Select data-testid={`${testId}-seat-${seat.id}`} disabled={!read.editable} {...form.register(seat.id)}>
                    <option value="">Empty</option>
                    {seat.choices.map((team) => <option key={team.participantId} value={team.participantId}>{team.name}</option>)}
                  </Select>
                </div>
              </FormField>
            ))}
          </div>
        )}
      </QueryState>
    </FormModal>
  );
}
