/**
 * How an event is fed (#1997, #3288, #3290): the syncs of its league it takes, from the league's own
 * (`EventSeasonReader.findSyncs`) and the event's row. The one place an event read asks which of its
 * league's syncs reach it; the database form of the same rule is `syncMayWrite`.
 */
import type { EventSeasonReader, LeagueKindSync } from '@poolmaster/shared/db';
import { eventTakesSync, type EventKindSyncProvider, isTestEvent, type ProviderSyncKind } from '@poolmaster/shared/domain';
import { nameableAtOurKeys } from './prisma-sync-provider';

/** An event read with what the rule asks of it: its league, its slots' test flags and `NAMED_AT_OUR_KEYS_COUNT`. */
export interface FedEventRow {
  sportLeagueId: string;
  slots: ReadonlyArray<{ seasonSlot: { isTestData: boolean } }>;
  _count: Parameters<typeof nameableAtOurKeys>[0];
}

/** The league's syncs each of these events takes, asked for all of them at once: a test event only those loaded as documents, and none when made by hand. */
export async function eventSyncsOf(seasons: Pick<EventSeasonReader, 'findSyncs'>, events: readonly FedEventRow[]): Promise<(event: FedEventRow) => LeagueKindSync[]> {
  const syncs = await seasons.findSyncs(events.map((event) => event.sportLeagueId));
  return (event) => syncsTaken(syncs.get(event.sportLeagueId) ?? [], isTestEvent(event.slots.map(({ seasonSlot }) => seasonSlot)), event._count);
}

/** The syncs an event takes, when it is known whether it is a test event. */
export function syncsTaken(syncs: readonly LeagueKindSync[], testEvent: boolean, count: FedEventRow['_count']): LeagueKindSync[] {
  const event = { isTestData: testEvent, namedAtOurKeys: nameableAtOurKeys(count) };
  return syncs.filter((sync) => eventTakesSync(sync, event));
}

/** The sync of one kind; null when that kind is not synced. */
export function syncOfKind(syncs: readonly LeagueKindSync[], kind: ProviderSyncKind): LeagueKindSync | null {
  return syncs.find((sync) => sync.syncKind === kind) ?? null;
}

/** The provider each synced kind reads, by its code: an event's `kindSyncProviders`. */
export function kindSyncProvidersOf(syncs: readonly LeagueKindSync[]): EventKindSyncProvider[] {
  return syncs.map(({ syncKind, providerCode, syncStart }) => ({ syncKind, providerCode, syncStart }));
}
