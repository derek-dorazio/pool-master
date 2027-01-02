import { ProviderSyncKind, type SportLeagueSyncAction } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { actionOf, EnumBadge, SectionCard, SectionRow, SectionRows, type ActionData } from '@/features/shared/ui';
import { getEventOverviewOptions, type EventSyncKind, type SportEventDto, type SportLeagueSyncDto } from '@/lib/api';
import { syncEventFieldWrite, syncEventScoresWrite } from './event-sync-writes';
import { syncRowWords } from './league-syncs-text';
import { buildLoadDocumentPath } from './manage-navigation';

/**
 * One tab's Syncs section on the Event page (#1890): the event's own field or live scores sync,
 * with its health, last run and what runs it, and the one thing the API offers for it.
 */
export function EventSyncsCard({ event, kind, sportLeagueId }: {
  event: SportEventDto;
  kind: EventSyncKind;
  /** The event's sport league, which the load screen's download asks by; undefined until it has loaded. */
  sportLeagueId: string | undefined;
}) {
  return (
    <SectionCard
      failed={displayString('page.rootAdmin.syncsFailed')}
      headingLevel={3}
      loading={displayString('page.rootAdmin.syncsLoading')}
      reads={getEventOverviewOptions({ path: { eventId: event.id } })}
      rows={1}
      testId={`root-admin-event-syncs-${kind}`}
      title={displayString('page.rootAdmin.syncsTitle')}
    >
      {({ overview }) => (
        <SectionRows>
          {overview.syncs.filter((sync) => sync.kind === kind).map((sync) => (
            <SectionRow
              actions={offeredActions(sync, { event, kind, sportLeagueId })}
              aside={<EnumBadge enum="SportLeagueSyncHealth" value={sync.health} />}
              key={sync.kind}
              testId={`root-admin-event-sync-${kind}`}
              {...syncRowWords(sync)}
            />
          ))}
        </SectionRows>
      )}
    </SectionCard>
  );
}

/** What the API offers for the sync: Sync now only while the event can run it (#2238), or a load of a document. */
function offeredActions(sync: SportLeagueSyncDto, { event, kind, sportLeagueId }: { event: SportEventDto; kind: EventSyncKind; sportLeagueId: string | undefined }): ActionData[] {
  const syncNow = { label: enumLabel('SportLeagueSyncAction', 'SYNC_NOW'), testId: `root-admin-event-sync-now-${kind}` };
  const path = { eventId: event.id };
  const syncNowOf: Record<EventSyncKind, () => ActionData> = {
    FIELD: () => actionOf.runs({ ...syncNow, action: { write: syncEventFieldWrite, request: { path } } }),
    SCORES: () => actionOf.runs({ ...syncNow, action: { write: syncEventScoresWrite, request: { path, body: { kinds: [ProviderSyncKind.SCORES] } } } }),
  };
  const offered: Record<SportLeagueSyncAction, () => ActionData[]> = {
    SYNC_NOW: () => (event.syncKinds.includes(kind) ? [syncNowOf[kind]()] : []),
    LOAD_DOCUMENT: () => (sportLeagueId === undefined ? [] : [
      actionOf.goes({
        label: enumLabel('SportLeagueSyncAction', 'LOAD_DOCUMENT'),
        to: buildLoadDocumentPath(sync, { sportLeagueId, sportEventId: event.id }),
        testId: `root-admin-event-load-document-${kind}`,
      }),
    ]),
  };
  return sync.action === null ? [] : offered[sync.action]();
}
