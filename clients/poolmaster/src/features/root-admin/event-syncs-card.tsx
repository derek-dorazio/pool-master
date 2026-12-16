import { enumLabel } from '@poolmaster/contract/display-strings';
import { ProviderSyncKind, SportLeagueSyncAction } from '@poolmaster/contract';
import type { EventSyncKind, SportEventDto, SportEventOverviewDto } from '@/lib/api';
import { refreshEventParticipants, submitEventSync, getEventOverviewQueryKey } from '@/lib/api';
import {
  Button,
  LinkButton,
  LoadingState,
  SectionCard,
  SectionRow,
  SectionRows,
  showToast,
  useDisplayPreferences,
} from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { lastRunText, syncModeText } from './league-syncs-text';
import { buildLoadDocumentPath } from './manage-navigation';
import { SyncHealthChip } from './sync-health-chip';
import { fieldWriteKeys } from './use-sport-event';
import { readsOf } from '@/lib/api-reads';

const logger = getLogger().child({ feature: 'root-admin-event-page' });

/** Queues one run of the event's field or live scores sync, as its provider's own. */
async function queueEventSync(event: SportEventDto, kind: EventSyncKind): Promise<void> {
  if (kind === ProviderSyncKind.FIELD) {
    await refreshEventParticipants({ path: { eventId: event.id } });
    return;
  }
  await submitEventSync({ path: { eventId: event.id }, body: { kinds: [ProviderSyncKind.SCORES] } });
}

/**
 * One tab's Syncs section on the Event page (#1890): the event's own field or live scores sync,
 * with its health, last and next run, and Sync now while a provider syncs it. Read from the
 * page's overview, which re-reads once a queued run is written.
 */
export function EventSyncsCard({
  event,
  kind,
  overview,
  sportLeagueId,
}: {
  event: SportEventDto;
  kind: EventSyncKind;
  overview: SportEventOverviewDto | undefined;
  /** The event's sport league, which the load screen's download asks by; undefined until it has loaded. */
  sportLeagueId: string | undefined;
}) {
  const preferences = useDisplayPreferences();
  const sync = overview?.syncs.find((candidate) => candidate.kind === kind);
  const syncNow = useInvalidatingMutation({
    mutationFn: () => queueEventSync(event, kind),
    invalidates: [readsOf(getEventOverviewQueryKey, { path: { eventId: event.id } }), ...(kind === ProviderSyncKind.FIELD ? fieldWriteKeys(event.id) : [])],
    onSuccess: () => showToast({ title: `${enumLabel('ProviderSyncKind', kind)} sync queued`, tone: 'success' }),
    onError: (error) => {
      logger.warn({ action: 'eventPage.syncNow.failed', data: { eventId: event.id, kind }, err: error }, 'Sync now was refused');
      showToast({ title: extractErrorMessage(error, { fallback: 'We could not queue the sync right now.' }), tone: 'danger' });
    },
  });

  return (
    <SectionCard headingLevel={3} testId={`root-admin-event-syncs-${kind}`} title="Syncs">
      {sync === undefined ? (
        <LoadingState body="Loading syncs..." size="inline" />
      ) : (
        <SectionRows>
          <SectionRow
            actions={(
              <>
                {sync.action === SportLeagueSyncAction.SYNC_NOW ? (
                  <Button
                    data-testid={`root-admin-event-sync-now-${kind}`}
                    // The API says which syncs the event can run now (#2238): live scores only while in play.
                    disabled={syncNow.isPending || !event.syncKinds.includes(kind)}
                    onClick={() => syncNow.mutate()}
                    size="sm"
                    variant="secondary"
                  >
                    {enumLabel('SportLeagueSyncAction', sync.action)}
                  </Button>
                ) : null}
                {sync.action === SportLeagueSyncAction.LOAD_DOCUMENT && sportLeagueId !== undefined ? (
                  <LinkButton
                    data-testid={`root-admin-event-load-document-${kind}`}
                    size="sm"
                    to={buildLoadDocumentPath(sync, { sportLeagueId, sportEventId: event.id })}
                    variant="secondary"
                  >
                    {enumLabel('SportLeagueSyncAction', sync.action)}
                  </LinkButton>
                ) : null}
              </>
            )}
            aside={<SyncHealthChip health={sync.health} />}
            facts={lastRunText(sync, preferences)}
            name={enumLabel('ProviderSyncKind', kind)}
            note={syncModeText(sync)}
            testId={`root-admin-event-sync-${kind}`}
          />
        </SectionRows>
      )}
    </SectionCard>
  );
}
