/**
 * The event fields this container read lately (#1163), keyed by sport event and kept at the
 * event's results version (#3114): every contest on an event, and every viewer of its field, share
 * one read of it. A results write on any container moves the version, so the next poll reads
 * afresh, as the leaderboards do. A write this container makes to an event's field also forgets
 * it at once (the events routes and ingestion do). Scores are never governed by the TTL. It is
 * now only the ceiling on staleness, on another container, for the three parts no version moves:
 * participant facts (a name, nationality or status), the valuation (tier, price, rating) and the
 * hand values (a root admin's tier or price). #3688 gives those versions and retires it.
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
