import { zodResolver } from '@hookform/resolvers/zod';
import { enumLabel, slotLabel } from '@poolmaster/contract/display-strings';
import { useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import {
  chooseEventSlotTiebreakerGame,
  setEventSlotStatus,
  type SlotStatusMoveConsequenceDto,
  type SlotTiebreakerGameDto,
  type SportEventSlotTiebreakerDto,
  type SportLeagueSeasonSlotDto,
} from '@/lib/api';
import {
  Button,
  ConfirmDialog,
  DetailEditModal,
  formatDateTimeDisplay,
  FormField,
  LoadingState,
  Select,
  useDisplayPreferences,
  type DetailAction,
  type DisplayPreferences,
  type Fact,
} from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { eventMatchRows } from './event-match-rows';
import { SeasonSlotSeatsDialog } from './season-slot-seats-dialog';
import { seatsFilledText } from './season-slot-seats-form';
import { SLOT_STATUS_MOVE_WORDS, slotStatusMoveText } from './slot-status-move-text';
import { useDetailEditDialog } from './use-detail-edit-dialog';
import {
  eventWriteKeys,
  fieldWriteKeys,
  useEventSlotStatusMovesQuery,
  useSeasonSlotBracketSeatsQuery,
  useSportEventScheduleQuery,
  useSportEventBracketTeamsQuery,
  useSportEventSlotTiebreakersQuery,
} from './use-sport-event';
import { listEventSlotTiebreakersQueryKey } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';

const logger = getLogger().child({ feature: 'root-admin-event-slot' });

const tiebreakerSchema = z.object({ gameId: z.string().min(1, 'Choose a game.') });
type TiebreakerValues = z.infer<typeof tiebreakerSchema>;

/**
 * A slot on the Event page's Slots tab (⤢, #2004): all of it to read, with its tiebreaker game
 * (#2048), the one game whose combined score every contest covering the slot guesses. Edit chooses
 * another of the slot's games until the chosen one starts; the API says which can be chosen. Its
 * Actions set the slot's status by hand (#2013), to each status the API allows now: start it,
 * complete it, or cancel it. Each confirm says what the move will do, in the API's own counts
 * (#3300), and cannot be confirmed until that answer is in. A postseason slot with bracket
 * seats (#2182) shows how many are set, and Set seeds fills those the feed sends no seed for.
 */
export function EventSlotDialog({ eventId, onClose, slot }: { eventId: string; onClose: () => void; slot: SportLeagueSeasonSlotDto }) {
  const preferences = useDisplayPreferences();
  const tiebreakers = useSportEventSlotTiebreakersQuery(eventId);
  const bracket = useSportEventScheduleQuery(eventId);
  const teams = useSportEventBracketTeamsQuery(eventId);
  const seats = useSeasonSlotBracketSeatsQuery(slot.id);
  const [seatsOpen, setSeatsOpen] = useState(false);
  // poolmaster-allow-list-lookup: the event's slots' tiebreaker games come in one read, with no read of one slot's
  const tiebreaker = tiebreakers.data?.find((each) => each.seasonSlotId === slot.id);
  const matchLabel = new Map(eventMatchRows(bracket.data ?? [], teams.data ?? []).map((row) => [row.id, row.pairingLabel]));
  const gameText = (game: SlotTiebreakerGameDto) => {
    const pairing = matchLabel.get(game.sportEventRoundMatchId) ?? '';
    const numbered = slot.seriesGames > 1 ? `${pairing} · Game ${String(game.gameNumber)}` : pairing;
    return `${numbered} · ${formatDateTimeDisplay(game.scheduledDate, preferences, 'No start yet')}`;
  };

  const current = { gameId: tiebreaker?.tiebreakerGameId ?? '' };
  const form = useForm<TiebreakerValues>({ resolver: zodResolver(tiebreakerSchema), values: current, mode: 'onChange' });
  const dialog = useDetailEditDialog(form, current, onClose);
  const saveMutation = useInvalidatingMutation({
    mutationFn: async (values: TiebreakerValues) => {
      await chooseEventSlotTiebreakerGame({ path: { eventId, seasonSlotId: slot.id }, body: { gameId: values.gameId } });
    },
    invalidates: [readsOf(listEventSlotTiebreakersQueryKey, { path: { eventId } })],
    onSuccess: () => dialog.saved(),
    onError: (error) =>
      logger.warn({ action: 'event.slot.tiebreaker.choose.failed', data: { eventId, seasonSlotId: slot.id }, err: error }, 'Choosing the slot\'s tiebreaker game was rejected'),
  });

  const [statusTarget, setStatusTarget] = useState<MoveStatus | null>(null);
  const statusMoves = useEventSlotStatusMovesQuery(eventId, slot.id, statusTarget !== null);
  // Each move's consequence by the status it sets: the confirm shows the one chosen.
  const consequenceOf = new Map((statusMoves.data ?? []).map((each) => [each.toStatus, each]));
  const consequence = statusTarget === null ? undefined : consequenceOf.get(statusTarget);
  const statusMutation = useInvalidatingMutation({
    mutationFn: async (toStatus: MoveStatus) => {
      await setEventSlotStatus({ path: { eventId, seasonSlotId: slot.id }, body: { toStatus } });
    },
    invalidates: fieldWriteKeys(eventId),
    onSuccess: () => setStatusTarget(null),
    onError: (error) =>
      logger.warn({ action: 'event.slot.status.set.failed', data: { eventId, seasonSlotId: slot.id }, err: error }, 'Setting the slot\'s status was rejected'),
  });

  const testId = 'root-admin-event-slot-dialog';
  const facts: Fact[] = [
    { id: 'slot', label: 'Slot', value: slotLabel(slot), testId: `${testId}-slot` },
    { id: 'kind', label: 'Kind', value: enumLabel('SlotKind', slot.slotKind), testId: `${testId}-kind` },
    { id: 'starts', label: 'Starts', value: formatDateTimeDisplay(slot.startsAt, preferences, 'Not known yet'), testId: `${testId}-starts` },
    { id: 'ends', label: 'Ends', value: formatDateTimeDisplay(slot.endsAt, preferences, 'Not known yet'), testId: `${testId}-ends` },
    { id: 'status', label: 'Status', value: enumLabel('SeasonSlotStatus', slot.status), testId: `${testId}-status` },
    { id: 'statusSet', label: 'Status set', value: slot.statusSetAt === null ? 'By its games' : `By a root admin, ${formatDateTimeDisplay(slot.statusSetAt, preferences)}`, testId: `${testId}-status-set` },
    { id: 'series', label: 'Series', value: `${enumLabel('SeriesFormat', slot.seriesFormat)} · ${String(slot.seriesGames)}`, testId: `${testId}-series` },
    { id: 'pairing', label: 'Pairing', value: enumLabel('SlotPairing', slot.pairing), testId: `${testId}-pairing` },
    { id: 'test', label: 'Test label', value: slot.label ?? 'Synced slot', testId: `${testId}-label` },
    { id: 'tiebreaker', label: 'Tiebreaker game', value: tiebreakerText(tiebreaker, gameText), testId: `${testId}-tiebreaker` },
    { id: 'chosen', label: 'Chosen', value: chosenText(tiebreaker, preferences), testId: `${testId}-tiebreaker-chosen` },
    ...(seats.data !== undefined && seats.data.seats.length > 0
      ? [{ id: 'seeds', label: 'Seeds', value: seatsFilledText(seats.data), testId: `${testId}-seeds` }]
      : []),
  ];
  const choosable = tiebreaker?.games.filter((game) => game.choosable || game.id === tiebreaker.tiebreakerGameId) ?? [];
  const canChoose = tiebreaker !== undefined && tiebreaker.editable && tiebreaker.games.some((game) => game.choosable);
  const modal = dialog.modalProps(saveMutation);
  const seatsAction: DetailAction[] = seats.data?.editable === true && seats.data.seats.length > 0 ? [{
    id: 'seeds',
    name: 'Set seeds',
    description: 'Fill the seeds the feed does not send from the league\'s published bracket. Seeds are never worked out.',
    control: (
      <Button data-testid={`${testId}-seeds-edit`} onClick={() => setSeatsOpen(true)} size="sm" variant="secondary">
        Set
      </Button>
    ),
  }] : [];
  const actions: DetailAction[] = [...seatsAction, ...slot.allowedStatusMoves.map((toStatus) => ({
    id: `status-${toStatus}`,
    name: SLOT_STATUS_MOVE_WORDS[toStatus].name,
    description: 'Sets the slot\'s status by hand. The confirm says what it will do first.',
    control: (
      <Button data-testid={`${testId}-status-${toStatus}`} onClick={() => { statusMutation.reset(); setStatusTarget(toStatus); }} size="sm" variant="secondary">
        {SLOT_STATUS_MOVE_WORDS[toStatus].open}
      </Button>
    ),
  }))];

  return (
    <>
    <DetailEditModal
      editLabel="Change tiebreaker game"
      {...modal}
      actions={actions}
      canSave={form.formState.isValid && form.formState.isDirty}
      errorFallback="We could not save the tiebreaker game."
      facts={facts}
      onEdit={canChoose ? modal.onEdit : undefined}
      open={statusTarget === null && !seatsOpen}
      saveLabel="Save tiebreaker game"
      testId={testId}
      title={dialog.mode === 'view' ? slotLabel(slot) : `${slotLabel(slot)} · Edit`}
    >
      <FormField
        error={form.formState.errors.gameId?.message}
        help="Every contest covering the slot guesses this game's combined score. It can change until the game starts."
        label="Tiebreaker game"
      >
        <Select data-testid={`${testId}-tiebreaker-input`} {...form.register('gameId')}>
          {tiebreaker?.tiebreakerGameId === null ? <option value="">Not chosen yet</option> : null}
          {choosable.map((game) => <option key={game.id} value={game.id}>{gameText(game)}</option>)}
        </Select>
      </FormField>
    </DetailEditModal>
    {seatsOpen && seats.data !== undefined ? (
      <SeasonSlotSeatsDialog invalidates={eventWriteKeys(eventId)} onClose={() => setSeatsOpen(false)} seats={seats.data} slotName={slotLabel(slot)} />
    ) : null}
    <ConfirmDialog
      cancelLabel={statusTarget ? SLOT_STATUS_MOVE_WORDS[statusTarget].dismiss : undefined}
      confirmLabel={statusTarget ? SLOT_STATUS_MOVE_WORDS[statusTarget].confirm : 'Confirm'}
      confirmTestId={`${testId}-status-confirm`}
      description={<span data-testid={`${testId}-status-consequence`}>{consequenceText(statusMoves, consequence)}</span>}
      error={statusMutation.isError ? extractErrorMessage(statusMutation.error, { fallback: 'The slot status was not changed.' }) : undefined}
      isConfirmDisabled={consequence === undefined}
      isPending={statusMutation.isPending}
      onCancel={() => setStatusTarget(null)}
      onConfirm={() => statusTarget && statusMutation.mutate(statusTarget)}
      onOpenChange={(open) => !open && setStatusTarget(null)}
      open={statusTarget !== null}
      testId={`${testId}-status-modal`}
      title={statusTarget ? SLOT_STATUS_MOVE_WORDS[statusTarget].title(slotLabel(slot)) : ''}
      tone="danger"
    />
    </>
  );
}

type MoveStatus = SlotStatusMoveConsequenceDto['toStatus'];

/** What the confirm says: the API's answer worded, or why there is none to confirm on. */
function consequenceText(
  moves: { isError: boolean; isPending: boolean; error: unknown },
  consequence: SlotStatusMoveConsequenceDto | undefined,
): ReactNode {
  if (consequence !== undefined) return slotStatusMoveText(consequence);
  if (moves.isError) return extractErrorMessage(moves.error, { fallback: 'We could not read what this will do, so it cannot be confirmed.' });
  if (moves.isPending) return <LoadingState size="plain" />;
  return 'The slot can no longer take this status. Close and reload to see where it stands.';
}

function tiebreakerText(tiebreaker: SportEventSlotTiebreakerDto | undefined, gameText: (game: SlotTiebreakerGameDto) => string): ReactNode {
  if (tiebreaker === undefined) return <LoadingState size="plain" />;
  const game = tiebreaker.games.find((each) => each.id === tiebreaker.tiebreakerGameId);
  return game === undefined ? 'Not chosen yet: no game of the slot is scheduled' : gameText(game);
}

function chosenText(tiebreaker: SportEventSlotTiebreakerDto | undefined, preferences: DisplayPreferences): string {
  if (tiebreaker?.tiebreakerGameId == null) return '';
  return tiebreaker.chosenAt === null
    ? 'By the rule: the latest start'
    : `By a root admin, ${formatDateTimeDisplay(tiebreaker.chosenAt, preferences)}`;
}
