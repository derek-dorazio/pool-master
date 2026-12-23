import { enumLabel, eventNameLabel } from '@poolmaster/contract/display-strings';
import { AdminOverrideSubject, ProviderSyncFindingSeverity, SyncProviderChangeState, type ProviderSyncKind } from '@poolmaster/contract';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import {
  Button,
  DialogSection,
  FormField,
  LinkButton,
  Notice,
  Select,
  SimpleTable,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Text,
  showToast,
} from '@/features/shared/ui';
import { previewSyncProviderChangeOptions, queueProviderRemap, selectSyncProviders, type SyncProviderChangeDto } from '@/lib/api';
import { extractErrorMessage } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { StrandedClutchCardItems, StrandedClutchCardsRefusal } from './stranded-clutch-cards';
import { buildLeagueOpenFindingsPath } from './sync-findings-links';
import { activityReads } from './use-activity';
import { providerReads } from './use-providers-query';
import { useSyncableProviderLeaguesQuery } from './use-syncable-provider-leagues-query';
import { sportLeagueWriteReads } from './use-update-sport-league';

const logger = getLogger().child({ feature: 'root-admin-league-page' });

/** The Select's value for turning the sync off: no provider league. */
const OFF = 'off';

/**
 * Choosing the provider league one sync of a league reads, or every sync the provider league offers
 * when `syncKind` is left out (#3288). The API's preview of the change shows before it is taken:
 * still checking (the re-map onto the new provider league is running), blocked (each blocker with
 * its fix, and Run re-mapping when the re-map is what is missing), or ready (what the change
 * covers and leaves uncovered, and the standing admin overrides it reaches, each with what the
 * first sync from the new provider does to it). The change itself is refused unless ready.
 */
export function SyncProviderChangeSection({ isSynced, onChanged, sportLeagueId, syncKind, testId }: {
  /** Whether the sync reads a provider now, so it can be turned off. */
  isSynced: boolean;
  onChanged?: () => void;
  sportLeagueId: string;
  /** The one sync to change; undefined: every sync the provider league offers. */
  syncKind?: ProviderSyncKind;
  testId: string;
}) {
  const providerLeaguesQuery = useSyncableProviderLeaguesQuery(sportLeagueId);
  const [chosen, setChosen] = useState('');
  const providerLeagueId = chosen === OFF || chosen === '' ? undefined : chosen;
  const previewQuery = useQuery({
    ...previewSyncProviderChangeOptions({ path: { sportLeagueId }, query: { ...(providerLeagueId !== undefined && { providerLeagueId }), ...(syncKind !== undefined && { syncKinds: [syncKind] }) } }),
    enabled: chosen !== '',
    retry: false,
  });
  const change = useInvalidatingMutation({
    mutationFn: async () => {
      const response = await selectSyncProviders({
        path: { sportLeagueId },
        body: { ...(syncKind !== undefined && { syncKinds: [syncKind] }), providerLeagueId: providerLeagueId ?? null },
      });
      return response.data;
    },
    invalidates: [...sportLeagueWriteReads(sportLeagueId), ...providerReads()],
    onSuccess: () => {
      showToast({ title: chosen === OFF ? 'Sync turned off' : 'Provider changed', tone: 'success' });
      setChosen('');
      onChanged?.();
    },
    onError: (error) => {
      logger.warn({ action: 'leaguePage.syncProviders.failed', data: { sportLeagueId, syncKind }, err: error }, 'A provider change was refused');
    },
  });
  const remap = useInvalidatingMutation({
    mutationFn: async ({ syncProviderLeagueId, syncKinds }: { syncProviderLeagueId: string; syncKinds: ProviderSyncKind[] }) => {
      // The syncs the change moves, all reading one provider league now, as the preview offers it.
      const response = await queueProviderRemap({ path: { sportLeagueId }, body: { syncProviderLeagueId, syncKinds } });
      return response.data.job;
    },
    invalidates: activityReads(),
    onError: (error) => {
      logger.warn({ action: 'leaguePage.remap.failed', data: { sportLeagueId, syncKind }, err: error }, 'Run re-mapping was refused');
    },
  });

  const providerLeagues = providerLeaguesQuery.data ?? [];
  const preview = previewQuery.data;

  return (
    <DialogSection testId={testId} title={isSynced ? 'Change provider' : 'Choose a provider'}>
      <FormField label="Provider league">
        <Select
          data-testid={`${testId}-input`}
          onChange={(event) => {
            setChosen(event.target.value);
            change.reset();
            remap.reset();
          }}
          value={chosen}
        >
          <option disabled value="">Choose a provider league</option>
          {providerLeagues.map((league) => (
            <option key={league.providerLeagueId} value={league.providerLeagueId}>{`${league.providerName} · ${league.providerLeagueName}`}</option>
          ))}
          {isSynced ? <option value={OFF}>Off</option> : null}
        </Select>
      </FormField>
      {previewQuery.isError ? (
        <Notice data-testid={`${testId}-refused`} tone="danger" title="This change is not possible">
          {extractErrorMessage(previewQuery.error, { fallback: 'We could not check this change right now.' })}
        </Notice>
      ) : null}
      {preview !== undefined && chosen !== '' ? (
        <ChangePreview
          onRemap={() => { if (providerLeagueId !== undefined) remap.mutate({ syncProviderLeagueId: providerLeagueId, syncKinds: preview.switching }); }}
          preview={preview}
          remapPending={remap.isPending}
          sportLeagueId={sportLeagueId}
          testId={testId}
        />
      ) : null}
      {remap.isSuccess ? <Text as="p" data-testid={`${testId}-remap-result`} role="status" size="sm" tone="muted">Re-mapping queued. What it cannot match shows in Findings.</Text> : null}
      {remap.isError ? <Text as="p" data-testid={`${testId}-remap-result`} role="alert" size="sm" tone="danger">{extractErrorMessage(remap.error, { fallback: 'We could not queue the re-mapping right now.' })}</Text> : null}
      {change.isError ? <Text as="p" data-testid={`${testId}-error`} role="alert" size="sm" tone="danger">{extractErrorMessage(change.error, { fallback: 'We could not change the provider.' })}</Text> : null}
      {change.isError ? <StrandedClutchCardsRefusal error={change.error} testId={`${testId}-error-clutch-cards`} /> : null}
      <Button
        data-testid={`${testId}-save`}
        disabled={change.isPending || preview?.state !== SyncProviderChangeState.READY || chosen === ''}
        onClick={() => change.mutate()}
        size="sm"
        variant="secondary"
      >
        {change.isPending ? 'Saving...' : chosen === OFF ? 'Turn off' : 'Use this provider'}
      </Button>
    </DialogSection>
  );
}

/** The API's preview of a change, in one of its three states. */
/** Where a standing override is, by its place's shown name: its event, its Season, its Season slot or its participant. */
function overridePlaceLabel(where: SyncProviderChangeDto['overrides'][number]['where']): string {
  switch (where.subject) {
    case AdminOverrideSubject.SEASON:
      return where.sportLeagueSeason.name;
    case AdminOverrideSubject.PARTICIPANT:
      return where.participant.name;
    case AdminOverrideSubject.SEASON_SLOT:
      return `${where.sportLeagueSeason.name}, ${where.seasonSlot.name ?? enumLabel('SlotKind', where.seasonSlot.slotKind)}${where.seasonSlot.weekNumber === null ? '' : ` ${String(where.seasonSlot.weekNumber)}`}`;
    case AdminOverrideSubject.GAME:
    case AdminOverrideSubject.GAME_SIDE:
    case AdminOverrideSubject.GAME_PLAYER_STAT:
    case AdminOverrideSubject.FIELD_ROW:
    case AdminOverrideSubject.SLOT_VALUATION:
    case AdminOverrideSubject.EVENT:
      return eventNameLabel(where.sportEvent);
  }
}

function ChangePreview({ onRemap, preview, remapPending, sportLeagueId, testId }: {
  onRemap: () => void;
  preview: SyncProviderChangeDto;
  remapPending: boolean;
  sportLeagueId: string;
  testId: string;
}) {
  if (preview.state === SyncProviderChangeState.CHECKING) {
    return (
      <Notice data-testid={`${testId}-checking`} title={enumLabel('SyncProviderChangeState', preview.state)} tone="info">
        The re-map onto this provider league is still running. Open this again once it finishes.
      </Notice>
    );
  }
  if (preview.state === SyncProviderChangeState.BLOCKED) {
    return (
      <Notice
        action={(
          <div className="flex flex-wrap gap-2">
            {preview.remapOffered ? (
              <Button data-testid={`${testId}-remap`} disabled={remapPending} onClick={onRemap} size="sm" variant="secondary">
                {remapPending ? 'Queuing…' : 'Run re-mapping'}
              </Button>
            ) : null}
            {preview.openErrorFindings > 0 ? (
              <LinkButton data-testid={`${testId}-open-findings`} size="sm" to={buildLeagueOpenFindingsPath(sportLeagueId, ProviderSyncFindingSeverity.ERROR)} variant="secondary">
                Open Findings
              </LinkButton>
            ) : null}
          </div>
        )}
        data-testid={`${testId}-blocked`}
        title={enumLabel('SyncProviderChangeState', preview.state)}
        tone="warning"
      >
        <ul className="list-disc pl-5">
          {preview.blockers.map((blocker) => <li key={blocker}>{enumLabel('SyncProviderChangeBlocker', blocker)}</li>)}
          {preview.strandedRankedContests.map((contest) => <li key={contest.contestId}>{`${contest.name} (top ${String(contest.rankedTopN)})`}</li>)}
          <StrandedClutchCardItems stranded={preview} />
        </ul>
      </Notice>
    );
  }
  return (
    <div className="grid gap-3" data-testid={`${testId}-ready`}>
      <Text as="p" size="sm">
        {`Covered: ${preview.covered.map((kind) => enumLabel('ProviderSyncKind', kind)).join(', ') || 'none'}. Not synced: ${preview.uncovered.map((kind) => enumLabel('ProviderSyncKind', kind)).join(', ') || 'none'}.`}
      </Text>
      {preview.overrides.length > 0 ? (
        <SimpleTable data-testid={`${testId}-overrides`} density="compact">
          <TableHead>
            <TableRow>
              <TableHeaderCell>Event, Season or participant</TableHeaderCell>
              <TableHeaderCell>Your entry</TableHeaderCell>
              <TableHeaderCell>At the first sync from the new provider</TableHeaderCell>
              <TableHeaderCell>The new provider sends</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {preview.overrides.map((override) => (
              <TableRow key={override.adminOverrideId}>
                <TableCell>{overridePlaceLabel(override.where)}</TableCell>
                <TableCell>{override.where.subject === AdminOverrideSubject.GAME_SIDE ? `${enumLabel('AdminOverrideFact', override.fact)}, side ${String(override.where.sideNumber)}` : enumLabel('AdminOverrideFact', override.fact)}</TableCell>
                <TableCell>{enumLabel('SyncSwitchOverrideOutcome', override.outcome)}</TableCell>
                <TableCell>{enumLabel('SyncSwitchNewProviderValue', override.newProviderValue)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </SimpleTable>
      ) : null}
    </div>
  );
}
