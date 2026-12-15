import { enumLabel } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import { SportLeagueSyncAction } from '@poolmaster/contract';
import {
  Button,
  LinkButton,
  QueryState,
  SectionCard,
  SectionRow,
  SectionRows,
  showToast,
  useDisplayPreferences,
} from '@/features/shared/ui';
import { syncLeagueEvents } from '@/lib/api';
import { extractErrorMessage } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import type { ProviderSyncKind } from '@poolmaster/contract';
import { LeagueSyncDialog } from './league-sync-dialog';
import { lastRunText, syncModeText } from './league-syncs-text';
import { buildLoadDocumentPath } from './manage-navigation';
import { SyncHealthChip } from './sync-health-chip';
import { useSportLeagueSyncsQuery, leagueSyncReads } from './use-sport-league-page';

const logger = getLogger().child({ feature: 'root-admin-league-page' });

/**
 * The Events tab's Syncs card (#1866): one row per sync that feeds the league's events, with its
 * provider, health, last run and what runs it next. Each row shows the one action the API sends
 * for it (#3282): Sync now, a load of a document, or none.
 */
export function LeagueSyncsCard({ sportLeagueId }: { sportLeagueId: string }) {
  const preferences = useDisplayPreferences();
  const syncsQuery = useSportLeagueSyncsQuery(sportLeagueId);
  // The row whose dialog is open, by kind, so the dialog shows the row as the latest read has it.
  const [openKind, setOpenKind] = useState<ProviderSyncKind | null>(null);
  const syncNow = useInvalidatingMutation({
    mutationFn: async () => {
      const response = await syncLeagueEvents({ path: { sportLeagueId }, body: {} });
      return response.data.job;
    },
    invalidates: leagueSyncReads(sportLeagueId),
    onSuccess: () => showToast({ title: 'Event list sync queued', tone: 'success' }),
    onError: (error) => {
      logger.warn({ action: 'leaguePage.syncNow.failed', data: { sportLeagueId }, err: error }, 'Sync now was refused');
      showToast({ title: extractErrorMessage(error, { fallback: 'We could not queue the sync right now.' }), tone: 'danger' });
    },
  });

  return (
    <SectionCard headingLevel={3} testId="root-admin-league-syncs" title="Syncs">
      <QueryState
        error={extractErrorMessage(syncsQuery.error, { fallback: 'We could not load the syncs right now.' })}
        loading="Loading syncs..."
        query={syncsQuery}
        size="inline"
        testId="root-admin-league-syncs-state"
      >
        {({ provider, syncs }) => (
          <SectionRows>
            {syncs.filter((sync) => sync.kind === openKind).map((sync) => (
              <LeagueSyncDialog key={sync.kind} onClose={() => setOpenKind(null)} provider={provider} sportLeagueId={sportLeagueId} sync={sync} />
            ))}
            {syncs.map((sync) => (
              <SectionRow
                actions={(
                  <>
                    <Button data-testid={`root-admin-league-sync-open-${sync.kind}`} onClick={() => setOpenKind(sync.kind)} size="sm" variant="ghost">
                      Details
                    </Button>
                    {sync.action === SportLeagueSyncAction.SYNC_NOW ? (
                      <Button
                        data-testid="root-admin-league-sync-now"
                        disabled={syncNow.isPending}
                        onClick={() => syncNow.mutate()}
                        size="sm"
                        variant="secondary"
                      >
                        {enumLabel('SportLeagueSyncAction', sync.action)}
                      </Button>
                    ) : null}
                    {sync.action === SportLeagueSyncAction.LOAD_DOCUMENT ? (
                      <LinkButton
                        data-testid={`root-admin-league-load-document-${sync.kind}`}
                        size="sm"
                        to={buildLoadDocumentPath({ sportLeagueId, kind: sync.kind })}
                        variant="secondary"
                      >
                        {enumLabel('SportLeagueSyncAction', sync.action)}
                      </LinkButton>
                    ) : null}
                  </>
                )}
                aside={<SyncHealthChip health={sync.health} />}
                facts={lastRunText(sync, preferences)}
                key={sync.kind}
                name={enumLabel('ProviderSyncKind', sync.kind)}
                note={syncModeText(sync)}
                testId={`root-admin-league-sync-${sync.kind}`}
              />
            ))}
          </SectionRows>
        )}
      </QueryState>
    </SectionCard>
  );
}
