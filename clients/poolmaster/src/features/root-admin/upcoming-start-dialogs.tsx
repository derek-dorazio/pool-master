import { formText } from '@/features/shared/ui/form-text';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { enumLabel } from '@poolmaster/shared/display-strings';
import { ProviderSyncFindingAction } from '@poolmaster/shared/domain';
import { useSportLeagueSeasonsQuery } from '@/features/contests/use-sport-league-seasons';
import {
  ConfirmDialog,
  DateTimeField,
  FormField,
  Notice,
  QueryState,
  Select,
  Textarea,
  dateTimeLocalValueToIso,
  showToast,
  toDateTimeLocalValue,
  useDisplayPreferences,
} from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';
import { seasonSlotRowsOf } from './league-structure-rows';
import { SeasonSlotDialog } from './season-slot-dialog';
import { SeasonSlotGamesDialog } from './season-slot-games-dialog';
import { upcomingStartName, type UpcomingStartGame, type UpcomingStartRow, type UpcomingStartSlot } from './upcoming-starts-rows';
import { useSportLeagueQuery } from './use-sport-league-overviews';
import { useChangeSyncFindingStatus } from './use-sync-findings';
import { useEnterGameKickoff } from './use-upcoming-starts';

/** A dialog shown while its line asks for it: any request to shut it closes it. */
function closeOnShut(onClose: () => void) {
  return (open: boolean) => {
    if (!open) onClose();
  };
}

/**
 * Enter kickoff (#3066) for a Game the feed sent no kickoff for, or its day only: typed in the
 * viewer's time zone, and held until the feed sends a kickoff with its time, which replaces it.
 */
export function EnterKickoffDialog({ eventId, game, name, onClose }: { eventId: string; game: UpcomingStartGame; name: string; onClose: () => void }) {
  const preferences = useDisplayPreferences();
  const [value, setValue] = useState(() => toDateTimeLocalValue(game.kickoff, preferences.timeZone));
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
      isConfirmDisabled={kickoff === undefined}
      isPending={mutation.isPending}
      onCancel={onClose}
      onConfirm={() => {
        if (kickoff !== undefined) mutation.mutate({ eventId, gameId: game.id, kickoff });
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
    </ConfirmDialog>
  );
}

/** Waive one of the line's open start findings, with a note saying why; it stays waived when the check sees it again. */
export function WaiveStartFindingDialog({ row, onClose }: { row: UpcomingStartRow; onClose: () => void }) {
  const [findingId, setFindingId] = useState(row.openFindings[0]?.id ?? '');
  const [note, setNote] = useState('');
  const testId = 'root-admin-upcoming-start-waive';
  const mutation = useChangeSyncFindingStatus(findingId, {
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
      onConfirm={() => mutation.mutate({ action: ProviderSyncFindingAction.WAIVE, waiveNote: note })}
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
    void queryClient.invalidateQueries({ queryKey: QueryKeys.rootAdmin.upcomingStarts });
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
