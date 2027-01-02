import { ProviderSyncKind } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { getEventOverviewQueryKey, refreshEventParticipantsMutation, submitEventSyncMutation } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { apiWrite } from '@/lib/api-writes';
import { fieldWriteKeys } from './use-sport-event';

const FEATURE = 'root-admin-event-page';

const queued = (kind: ProviderSyncKind) => () => ({ title: displayString('page.rootAdmin.syncQueued', { sync: enumLabel('ProviderSyncKind', kind) }), tone: 'success' as const });

/** Runs an event's field sync now. */
export const syncEventFieldWrite = apiWrite(refreshEventParticipantsMutation, {
  invalidates: (_answer, { path }) => [readsOf(getEventOverviewQueryKey, { path }), ...fieldWriteKeys(path.eventId)],
  saved: queued(ProviderSyncKind.FIELD),
  refused: { fallback: displayString('page.rootAdmin.syncNotQueued') },
  log: { feature: FEATURE, action: 'eventPage.syncField' },
});

/** Runs an event's live scores sync now. */
export const syncEventScoresWrite = apiWrite(submitEventSyncMutation, {
  invalidates: (_answer, { path }) => [readsOf(getEventOverviewQueryKey, { path })],
  saved: queued(ProviderSyncKind.SCORES),
  refused: { fallback: displayString('page.rootAdmin.syncNotQueued') },
  log: { feature: FEATURE, action: 'eventPage.syncScores' },
});
