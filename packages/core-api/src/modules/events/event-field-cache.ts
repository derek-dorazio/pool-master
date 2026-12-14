/**
 * The event fields this container read in the last 30 seconds (#1163), keyed by sport event:
 * every contest on an event, and every viewer of its field, share one read of it. A write this
 * container makes to an event's field forgets it at once (the events routes and ingestion do);
 * other containers catch up within the TTL.
 */
import type { SportEventParticipantView } from '@poolmaster/shared/db';
import { ReadCache, readCacheTtlMs } from '../../core/read-cache';

export type EventFieldCache = ReadCache<SportEventParticipantView[]>;

/** The TTL from `EVENT_FIELD_CACHE_TTL_MS`, in milliseconds, else 30 seconds; see `readCacheTtlMs`. */
function readEventFieldCacheTtlMs(env: NodeJS.ProcessEnv): number {
  return readCacheTtlMs(env, 'EVENT_FIELD_CACHE_TTL_MS');
}

/**
 * The fields this container reads (#1163), one cache for every field service: index.ts builds it
 * once and hands it to each, so every contest on an event shares its field. The events routes and
 * ingestion forget an event's field when they write to it.
 */
export function createEventFieldCache(env: NodeJS.ProcessEnv): EventFieldCache {
  return new ReadCache(readEventFieldCacheTtlMs(env));
}
