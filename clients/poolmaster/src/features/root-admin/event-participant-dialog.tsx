import { SportEventParticipantStatus } from '@poolmaster/contract';
import { enumLabel, tierLabel } from '@poolmaster/contract/display-strings';
import { zodResolver } from '@hookform/resolvers/zod';
import { useState, type ReactNode } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import {
  setEventParticipantStatus,
  updateEventParticipants,
  type FieldRowStatusConsequenceDto,
  type SportEventDto,
  type SportEventTierDto,
} from '@/lib/api';
import {
  Button,
  ConfirmDialog,
  DetailEditModal,
  DialogSection,
  FactList,
  formatDateTimeDisplay,
  FormField,
  InlineError,
  Input,
  LoadingState,
  Select,
  Textarea,
  useDisplayPreferences,
  type Fact,
} from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { formText } from '@/features/shared/ui/form-text';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { fieldOutLabel } from './event-field-columns';
import { FIELD_ROW_STATUS_WORDS, fieldRowStatusText } from './field-row-status-text';
import type { EventFieldPatch } from './event-field-patch';
import type { EventFieldRow } from './event-field-rows';
import {
  participantCorrection,
  participantSchema,
  participantValuesOf,
  participantEditLabel,
  type ParticipantEditable,
  setsTierOrPrice,
  type ParticipantValues,
} from './event-participant-form';
import { useDetailEditDialog } from './use-detail-edit-dialog';
import { fieldWriteKeys, useEventParticipantStatusMovesQuery } from './use-sport-event';

const logger = getLogger().child({ feature: 'root-admin-event-participant' });

function shown(value: number | string | null): string {
  return value === null ? 'Not set' : String(value);
}

/**
 * A field participant on the Event page's Field grid (⤢, the Event page spec): its details, then
 * its tier and price, with a button for each status the API says it may move to (#3300: the
 * confirm reads what the move will do and says it first) and Edit. Edit corrects the tier and price
 * until release, and the rank and seed of an event no feed sets them on. Odds are shown but never
 * edited: they come only from the feed. A manual tier or
 * price stops that kind following automatic tiering or pricing for the event.
 */
export function EventParticipantDialog({
  event,
  isSynced,
  onClose,
  row,
  tierAndPriceEditable,
  tiers,
}: {
  event: SportEventDto;
  isSynced: boolean;
  onClose: () => void;
  row: EventFieldRow;
  /** Whether its tier and price may be set by hand (#2044): the event's update writes the tier-set slot's set, so only that set while it is open. */
  tierAndPriceEditable: boolean;
  tiers: readonly SportEventTierDto[];
}) {
  const preferences = useDisplayPreferences();
  const { entry } = row;
  const [statusTarget, setStatusTarget] = useState<MoveStatus | null>(null);
  // On any event but a test event, a status move is a root admin's override and says why (#3286):
  // the API decides which by the event's test flag, and the dialog reads that same flag.
  const noteRequired = !event.isTestData;
  const [statusNote, setStatusNote] = useState('');
  const statusNoteText = formText().parse(statusNote);
  const statusMoves = useEventParticipantStatusMovesQuery(event.id, entry.id);
  // Each move's consequence by the status it sets: the confirm shows the one chosen.
  const consequenceOf = new Map((statusMoves.data ?? []).map((each) => [each.toStatus, each]));
  const consequence = statusTarget === null ? undefined : consequenceOf.get(statusTarget);
  const editable: ParticipantEditable = { tierAndPrice: tierAndPriceEditable, orderValues: event.isTestData };
  const current = participantValuesOf(entry, tiers);
  const form = useForm<ParticipantValues>({ resolver: zodResolver(participantSchema), defaultValues: current, mode: 'onChange' });
  const dialog = useDetailEditDialog(form, current, onClose);
  const editing = useWatch({ control: form.control }) as ParticipantValues;
  // A tier or price set by hand is an admin override (#3287), which says why off a test event.
  const valuationNoteRequired = noteRequired && setsTierOrPrice(editing, current, editable);
  const invalidates = fieldWriteKeys(event.id);

  // The dialog edits the rank and seed only on a test event, which needs no note (#3286); a tier
  // or price set by hand off a test event carries the note typed for it (#3287).
  const patchField = async (patch: EventFieldPatch, note: string | null) => {
    await updateEventParticipants({ path: { eventId: event.id }, body: { participants: [patch], note } });
  };

  const saveMutation = useInvalidatingMutation({
    mutationFn: async (values: ParticipantValues) => {
      const patch = participantCorrection(values, current, entry, editable);
      if (patch !== null) await patchField(patch, noteRequired && setsTierOrPrice(values, current, editable) ? values.note : null);
    },
    invalidates,
    onSuccess: () => dialog.saved(),
    onError: (error) => logger.warn({ action: 'event.participant.save.failed', data: { sportEventParticipantId: entry.id }, err: error }, 'Participant correction was rejected'),
  });

  const statusMutation = useInvalidatingMutation({
    mutationFn: async (toStatus: MoveStatus) => {
      await setEventParticipantStatus({ path: { eventId: event.id, sportEventParticipantId: entry.id }, body: { toStatus, note: noteRequired ? statusNoteText : null } });
    },
    invalidates,
    onSuccess: () => setStatusTarget(null),
    onError: (error) => logger.warn({ action: 'event.participant.status.set.failed', data: { sportEventParticipantId: entry.id }, err: error }, 'Setting the participant\'s status was rejected'),
  });
  const openStatus = (toStatus: MoveStatus) => {
    statusMutation.reset();
    setStatusNote('');
    setStatusTarget(toStatus);
    // The confirm says what the move will do as of now, so it reads again each time it opens.
    void statusMoves.refetch();
  };

  const testId = 'root-admin-event-participant-dialog';
  const facts: Fact[] = [
    { id: 'participant', label: 'Participant', value: entry.affiliatedWithSportLeague ? row.name : `${row.name} (guest)`, testId: `${testId}-participant` },
    { id: 'inField', label: 'In field', value: (entry.status === SportEventParticipantStatus.ACTIVE) ? 'Yes' : fieldOutLabel(entry), testId: `${testId}-in-field` },
    ...(row.abbreviation === null ? [] : [{ id: 'abbreviation', label: 'Abbreviation', value: row.abbreviation }]),
    ...(row.nationality === null ? [] : [{ id: 'country', label: 'Country', value: row.nationality }]),
    { id: 'seed', label: 'Seed', value: shown(row.seedNumber), testId: `${testId}-seed` },
    { id: 'rank', label: 'Rank', value: shown(row.ranking), testId: `${testId}-rank` },
    { id: 'odds', label: 'Odds', value: shown(row.oddsToWin), testId: `${testId}-odds` },
    ...(isSynced
      ? [
        { id: 'feedId', label: 'Feed id', value: row.feedId ?? 'None', testId: `${testId}-feed-id` },
        { id: 'lastInFeed', label: 'Last in feed', value: formatDateTimeDisplay(row.lastInFeedAt, preferences, 'Never'), testId: `${testId}-last-in-feed` },
      ]
      : []),
  ];
  const tierFacts: Fact[] = [
    { id: 'tier', label: 'Tier', value: row.tierLabel ?? 'Untiered', testId: `${testId}-tier` },
    { id: 'price', label: 'Price', value: shown(row.price), testId: `${testId}-price` },
    { id: 'setBy', label: 'Set by', value: row.setBy === null ? 'Not set' : enumLabel('FieldValueSetBy', row.setBy), testId: `${testId}-set-by` },
  ];
  const canEdit = editable.tierAndPrice || editable.orderValues;
  const modal = dialog.modalProps(saveMutation);

  return (
    <>
      <DetailEditModal
        editLabel={participantEditLabel(editable)}
        {...modal}
        canSave={form.formState.isValid && form.formState.isDirty && (!valuationNoteRequired || formText().parse(editing.note) !== '')}
        errorFallback="We could not save these corrections."
        facts={facts}
        factsTitle="Details"
        onEdit={canEdit ? modal.onEdit : undefined}
        open={statusTarget === null}
        saveLabel="Save corrections"
        testId={testId}
        title={dialog.mode === 'view' ? row.name : `${row.name} · Edit`}
        viewActions={statusMoves.data === undefined
          ? statusMovesUnread(statusMoves, `${testId}-status-moves-error`)
          : (
            <>
              {statusMoves.data.map((move) => (
                <Button data-testid={`${testId}-status-${move.toStatus}`} key={move.toStatus} onClick={() => openStatus(move.toStatus)} type="button" variant="secondary">
                  {FIELD_ROW_STATUS_WORDS[move.toStatus].open}
                </Button>
              ))}
            </>
          )}
        viewContent={(
          <DialogSection testId={`${testId}-tier-and-price`} title="Tier and price">
            <FactList facts={tierFacts} />
          </DialogSection>
        )}
      >
        <div className="grid gap-4">
          {editable.tierAndPrice ? (
            <>
              <FormField help="A tier set here holds against automatic tiering until its override is removed." label="Tier">
                <Select data-testid={`${testId}-edit-tier`} {...form.register('tierKey')}>
                  {current.tierKey === '' ? <option value="">Untiered</option> : null}
                  {tiers.map((tier) => <option key={tier.id} value={tier.tierKey}>{tierLabel(tier.tierNumber)}</option>)}
                </Select>
              </FormField>
              <FormField error={form.formState.errors.price?.message} help="A price set here holds against automatic pricing until its override is removed." label="Price">
                <Input data-testid={`${testId}-edit-price`} inputMode="numeric" {...form.register('price')} />
              </FormField>
            </>
          ) : null}
          {valuationNoteRequired ? (
            <FormField label="Why set this by hand">
              <Textarea data-testid={`${testId}-edit-note`} rows={3} {...form.register('note')} />
            </FormField>
          ) : null}
          {editable.orderValues ? (
            <>
              <FormField error={form.formState.errors.seedNumber?.message} label="Seed">
                <Input data-testid={`${testId}-edit-seed`} inputMode="numeric" {...form.register('seedNumber')} />
              </FormField>
              <FormField error={form.formState.errors.ranking?.message} label="Rank">
                <Input data-testid={`${testId}-edit-rank`} inputMode="numeric" {...form.register('ranking')} />
              </FormField>
            </>
          ) : null}
        </div>
      </DetailEditModal>
      <ConfirmDialog
        confirmLabel={statusTarget ? FIELD_ROW_STATUS_WORDS[statusTarget].confirm : 'Confirm'}
        confirmTestId={`${testId}-status-confirm`}
        description={<span data-testid={`${testId}-status-consequence`}>{consequenceText(statusMoves, consequence)}</span>}
        error={statusMutation.isError ? extractErrorMessage(statusMutation.error, { fallback: 'The change was rejected.' }) : undefined}
        isConfirmDisabled={consequence === undefined || statusMoves.isFetching || statusMoves.isError || (noteRequired && statusNoteText === '')}
        isPending={statusMutation.isPending}
        onCancel={() => setStatusTarget(null)}
        onConfirm={() => statusTarget && statusMutation.mutate(statusTarget)}
        onOpenChange={(open) => !open && setStatusTarget(null)}
        open={statusTarget !== null}
        testId={`${testId}-status-modal`}
        title={statusTarget ? FIELD_ROW_STATUS_WORDS[statusTarget].title(row.name) : ''}
      >
        {noteRequired ? (
          <FormField help="This is not a test event, so your change is kept as a correction until the feed agrees or you remove it." label="Why you are changing it">
            <Textarea data-testid={`${testId}-status-note`} onChange={(change) => setStatusNote(change.target.value)} rows={3} value={statusNote} />
          </FormField>
        ) : null}
      </ConfirmDialog>
    </>
  );
}

type MoveStatus = FieldRowStatusConsequenceDto['toStatus'];

/** What the confirm says: the API's answer worded, or why there is none to confirm on. */
function consequenceText(
  moves: { isError: boolean; isFetching: boolean; error: unknown },
  consequence: FieldRowStatusConsequenceDto | undefined,
): ReactNode {
  if (moves.isError) return extractErrorMessage(moves.error, { fallback: 'We could not read what this will do, so it cannot be confirmed.' });
  if (moves.isFetching) return <LoadingState size="plain" />;
  if (consequence !== undefined) return fieldRowStatusText(consequence);
  return 'The participant can no longer take this status. Close and reload to see where it stands.';
}

/**
 * In place of the status buttons until the moves are read: nothing while the read is in flight,
 * and on a failed read why there are none, so the buttons never vanish without a word.
 */
function statusMovesUnread(moves: { isError: boolean; error: unknown }, testId: string): ReactNode {
  if (!moves.isError) return undefined;
  return (
    <InlineError testId={testId}>
      {extractErrorMessage(moves.error, { fallback: 'We could not read which statuses this participant may move to.' })}
    </InlineError>
  );
}
