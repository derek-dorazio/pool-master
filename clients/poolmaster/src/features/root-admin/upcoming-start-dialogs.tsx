import { formText } from '@/features/shared/ui/form-text';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { enumLabel } from '@poolmaster/contract/display-strings';
import { ProviderSyncFindingAction, type Sport, type StartPrecision } from '@poolmaster/contract';
import { useSportLeagueSeasonsQuery } from '@/features/contests/use-sport-league-seasons';
import {
  Button,
  ConfirmDialog,
  DateDisplay,
  DateTimeField,
  FormField,
  Notice,
  QueryState,
  Select,
  Text,
  Textarea,
  dateTimeLocalValueToIso,
  showToast,
  startToDateTimeLocalValue,
  useDisplayPreferences,
} from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { AdminOverrideBadges, AdminOverrideConfirm } from './admin-override-confirm';
import { seasonSlotRowsOf } from './league-structure-rows';
import { SeasonSlotDialog } from './season-slot-dialog';
import { SeasonSlotGamesDialog } from './season-slot-games-dialog';
import { upcomingStartName, type UpcomingStartGame, type UpcomingStartRow, type UpcomingStartSlot } from './upcoming-starts-rows';
import { useSportLeagueQuery } from './use-sport-league-overviews';
import { useChangeSyncFindingStatus } from './use-sync-findings';
import { useAdminOverrideQuery } from './use-admin-overrides';
import { upcomingStartReads, useEnterGameKickoff, useEnterSeasonSlotStart, useSeasonSlotStartPreviewQuery } from './use-upcoming-starts';

/** A dialog shown while its line asks for it: any request to shut it closes it. */
function closeOnShut(onClose: () => void) {
  return (open: boolean) => {
    if (!open) onClose();
  };
}

/** The kickoff a root admin already entered for the Game: who entered it and why, and its removal with what that would do. */
function EnteredKickoff({ overrideId, sport, testId }: { overrideId: string; sport: Sport; testId: string }) {
  const [isRemoving, setIsRemoving] = useState(false);
  const entered = useAdminOverrideQuery(overrideId, true);
  return (
    <QueryState
      error={extractErrorMessage(entered.error, { fallback: 'We could not load the kickoff entered.' })}
      loading="Loading the kickoff entered..."
      query={entered}
      testId={`${testId}-entered`}
    >
      {(override) => (
        <div className="space-y-2 rounded-lg border border-border p-3" data-testid={`${testId}-override`}>
          <AdminOverrideBadges override={override} testId={`${testId}-override`} />
          <Text data-testid={`${testId}-override-who`} tone="muted">
            {override.enteredBy === null ? '' : `${override.enteredBy.displayName} · `}<DateDisplay value={override.enteredAt} />{` · “${override.note}”`}
          </Text>
          {override.actions.some((each) => each.action === ProviderSyncFindingAction.REMOVE_OVERRIDE) ? (
            <Button data-testid={`${testId}-override-remove`} onClick={() => setIsRemoving(true)} size="sm" type="button" variant="secondary">
              {enumLabel('ProviderSyncFindingAction', ProviderSyncFindingAction.REMOVE_OVERRIDE)}
            </Button>
          ) : null}
          <AdminOverrideConfirm
            action={ProviderSyncFindingAction.REMOVE_OVERRIDE}
            onClose={() => setIsRemoving(false)}
            open={isRemoving}
            overrideId={override.id}
            sport={sport}
            testId={`${testId}-override-removal`}
          />
        </div>
      )}
    </QueryState>
  );
}

/** The Game a kickoff is entered for, as Starting soon's Game row and a start finding's `kickoffGame` (#3497) both name it. */
export type KickoffEntryGame = Pick<UpcomingStartGame, 'id' | 'kickoff' | 'kickoffPrecision' | 'kickoffOverrideId'>;

/**
 * Enter kickoff (#3066) for a Game the feed sent no kickoff for, or its day only: typed in the
 * viewer's time zone, and held until the feed sends a kickoff with its time, which replaces it.
 * Starting soon's Game rows and a start finding's row (#3497) open it.
 */
export function EnterKickoffDialog({ eventId, game, name, onClose, sport }: { eventId: string; game: KickoffEntryGame; name: string; onClose: () => void; sport: Sport }) {
  const preferences = useDisplayPreferences();
  const [value, setValue] = useState(() => startToDateTimeLocalValue(game.kickoff, game.kickoffPrecision, preferences.timeZone));
  const [note, setNote] = useState('');
  const kickoff = dateTimeLocalValueToIso(value, preferences.timeZone);
  const testId = 'root-admin-upcoming-start-kickoff';
  const mutation = useEnterGameKickoff({
    onSuccess: () => {
      showToast({ title: `Kickoff entered: ${name}`, tone: 'success' });
      onClose();
    },
  });
  return (
    <ConfirmDialog
      confirmLabel={enumLabel('StartWatchAction', 'ENTER_KICKOFF')}
      error={mutation.isError ? extractErrorMessage(mutation.error, { fallback: 'We could not enter the kickoff.' }) : null}
      isConfirmDisabled={kickoff === undefined || formText().parse(note) === ''}
      isPending={mutation.isPending}
      onCancel={onClose}
      onConfirm={() => {
        if (kickoff !== undefined) mutation.mutate({ eventId, gameId: game.id, kickoff, note: formText().parse(note) });
      }}
      onOpenChange={closeOnShut(onClose)}
      open
      pendingLabel="Entering..."
      testId={testId}
      title={`Enter kickoff · ${name}`}
    >
      <FormField
        help="The league's published start, with its time. It is held until the feed sends a kickoff with its time, which replaces it."
        label="Kickoff"
      >
        <DateTimeField data-testid={`${testId}-value`} onChange={(event) => setValue(event.target.value)} value={value} />
      </FormField>
      <FormField help="Kept with the entry, so anyone can see why it is not the feed's." label="Why you are entering it">
        <Textarea data-testid={`${testId}-note`} onChange={(event) => setNote(event.target.value)} rows={2} value={note} />
      </FormField>
      {game.kickoffOverrideId === null ? null : <EnteredKickoff overrideId={game.kickoffOverrideId} sport={sport} testId={testId} />}
    </ConfirmDialog>
  );
}

/** What entering the start does, as the API answers it (#3498): how many contests lock, and when. */
function SlotStartConsequence({ seasonSlotId, startsAt, testId }: { seasonSlotId: string; startsAt: string; testId: string }) {
  const preview = useSeasonSlotStartPreviewQuery(seasonSlotId, startsAt);
  return (
    <QueryState
      error={extractErrorMessage(preview.error, { fallback: 'We could not work out what entering this start does.' })}
      loading="Working out what it does..."
      query={preview}
      testId={`${testId}-consequence`}
    >
      {(consequence) => (
        <Notice data-testid={`${testId}-consequence-text`} tone={consequence.locksAtOnce ? 'warning' : 'info'}>
          {consequence.locksAt === null
            ? 'No event plays this slot yet, so no contest locks by it.'
            : (
              <>
                {`${String(consequence.contestCount)} ${consequence.contestCount === 1 ? 'contest locks' : 'contests lock'} `}
                {consequence.locksAtOnce ? 'at once.' : <>at <DateDisplay value={consequence.locksAt} />.</>}
              </>
            )}
        </Notice>
      )}
    </QueryState>
  );
}

/** The Season slot a start is entered for, as a start finding's `slotStart` names it (#3498). */
export interface SlotStartEntrySlot {
  seasonSlotId: string;
  startsAt: string | null;
  startsAtPrecision: StartPrecision | null;
}

/**
 * Enter start (#3498) for a Season slot whose feed sent no start, or its day only, and which has no
 * Game placed to carry a kickoff: typed in the viewer's time zone, with what it does stated before
 * it is entered, and held until the feed sends a timed start, which replaces it.
 */
export function EnterSlotStartDialog({ slot, name, onClose }: { slot: SlotStartEntrySlot; name: string; onClose: () => void }) {
  const preferences = useDisplayPreferences();
  const [value, setValue] = useState(() => startToDateTimeLocalValue(slot.startsAt, slot.startsAtPrecision, preferences.timeZone));
  const [note, setNote] = useState('');
  const startsAt = dateTimeLocalValueToIso(value, preferences.timeZone);
  const testId = 'root-admin-slot-start';
  const mutation = useEnterSeasonSlotStart({
    onSuccess: () => {
      showToast({ title: `Start entered: ${name}`, tone: 'success' });
      onClose();
    },
  });
  return (
    <ConfirmDialog
      confirmLabel={enumLabel('ProviderSyncFindingAction', ProviderSyncFindingAction.ENTER_SLOT_START)}
      error={mutation.isError ? extractErrorMessage(mutation.error, { fallback: 'We could not enter the start.' }) : null}
      isConfirmDisabled={startsAt === undefined || formText().parse(note) === ''}
      isPending={mutation.isPending}
      onCancel={onClose}
      onConfirm={() => {
        if (startsAt !== undefined) mutation.mutate({ seasonSlotId: slot.seasonSlotId, startsAt, note: formText().parse(note) });
      }}
      onOpenChange={closeOnShut(onClose)}
      open
      pendingLabel="Entering..."
      testId={testId}
      title={`Enter start · ${name}`}
    >
      <FormField
        help="The league's published start, with its time, such as the first tee time. It is held until the feed sends a start with its time, which replaces it."
        label="Start"
      >
        <DateTimeField data-testid={`${testId}-value`} onChange={(event) => setValue(event.target.value)} value={value} />
      </FormField>
      <FormField help="Kept with the entry, so anyone can see why it is not the feed's." label="Why you are entering it">
        <Textarea data-testid={`${testId}-note`} onChange={(event) => setNote(event.target.value)} rows={2} value={note} />
      </FormField>
      {startsAt === undefined ? null : <SlotStartConsequence seasonSlotId={slot.seasonSlotId} startsAt={startsAt} testId={testId} />}
    </ConfirmDialog>
  );
}

/** Waive one of the line's open start findings, with a note saying why; it stays waived when the check sees it again. */
export function WaiveStartFindingDialog({ row, onClose }: { row: UpcomingStartRow; onClose: () => void }) {
  const first = row.openFindings.at(0);
  return first === undefined ? null : <WaiveChosenFindingDialog first={first} onClose={onClose} row={row} />;
}

function WaiveChosenFindingDialog({ row, first, onClose }: { row: UpcomingStartRow; first: UpcomingStartRow['openFindings'][number]; onClose: () => void }) {
  const [findingId, setFindingId] = useState(first.id);
  const [note, setNote] = useState('');
  const testId = 'root-admin-upcoming-start-waive';
  // The waive is made from the status the row shows (#3022).
  const mutation = useChangeSyncFindingStatus(row.openFindings.find((finding) => finding.id === findingId) ?? first, {
    onSuccess: (saved) => {
      showToast({ title: `${enumLabel('ProviderSyncFindingStatus', saved.status)}: ${enumLabel('ProviderSyncFindingKind', saved.kind)}`, tone: 'success' });
      onClose();
    },
  });
  return (
    <ConfirmDialog
      confirmLabel={enumLabel('ProviderSyncFindingAction', ProviderSyncFindingAction.WAIVE)}
      error={mutation.isError ? extractErrorMessage(mutation.error, { fallback: 'We could not waive the finding.' }) : null}
      isConfirmDisabled={formText().parse(note) === ''}
      isPending={mutation.isPending}
      onCancel={onClose}
      onConfirm={() => mutation.mutate({ action: ProviderSyncFindingAction.WAIVE, waiveNote: formText().parse(note) })}
      onOpenChange={closeOnShut(onClose)}
      open
      pendingLabel="Waiving..."
      testId={testId}
      title={`Waive a finding on ${upcomingStartName(row)}?`}
    >
      {row.openFindings.length > 1 ? (
        <FormField label="Finding">
          <Select data-testid={`${testId}-finding`} onChange={(event) => setFindingId(event.target.value)} value={findingId}>
            {row.openFindings.map((finding) => <option key={finding.id} value={finding.id}>{enumLabel('ProviderSyncFindingKind', finding.kind)}</option>)}
          </Select>
        </FormField>
      ) : null}
      <FormField label="Why it is waived">
        <Textarea data-testid={`${testId}-note`} onChange={(event) => setNote(event.target.value)} rows={3} value={note} />
      </FormField>
    </ConfirmDialog>
  );
}

/**
 * The Structure tab's own slot dialogs, opened from a slot's line: Set window opens the slot to
 * read with Edit for its window, Confirm games its feed games to tick. Each reads the league's
 * Seasons for the slot as the Structure tab shows it, and the league for its time zone. Closing
 * reads the watch again.
 */
export function UpcomingSlotDialog({ kind, onClose, slot }: { kind: 'window' | 'games'; onClose: () => void; slot: UpcomingStartSlot }) {
  const queryClient = useQueryClient();
  const sportLeagueId = slot.sportLeague.id;
  const seasons = useSportLeagueSeasonsQuery(sportLeagueId);
  const league = useSportLeagueQuery(sportLeagueId);
  const close = () => {
    for (const queryKey of upcomingStartReads()) void queryClient.invalidateQueries({ queryKey });
    onClose();
  };
  return (
    <QueryState
      error={extractErrorMessage(seasons.error, { fallback: 'We could not load the slot.' })}
      loading="Loading the slot..."
      query={seasons}
      testId="root-admin-upcoming-start-slot"
    >
      {(loaded) => {
        const row = seasonSlotRowsOf(loaded).find((candidate) => candidate.id === slot.seasonSlotId);
        if (row === undefined) {
          return <Notice data-testid="root-admin-upcoming-start-slot-missing" tone="danger">The slot is not among its league&apos;s Seasons.</Notice>;
        }
        if (kind === 'games') return <SeasonSlotGamesDialog onClose={close} slot={row} sportLeagueId={sportLeagueId} />;
        // Set window reads and types its times in the league's zone, so it waits on the league too.
        return (
          <QueryState
            error={extractErrorMessage(league.error, { fallback: 'We could not load the slot\'s league.' })}
            loading="Loading the slot..."
            query={league}
            testId="root-admin-upcoming-start-slot-league"
          >
            {(sportLeague) => <SeasonSlotDialog onClose={close} slot={row} sportLeagueId={sportLeagueId} timeZone={sportLeague.timeZone} />}
          </QueryState>
        );
      }}
    </QueryState>
  );
}
