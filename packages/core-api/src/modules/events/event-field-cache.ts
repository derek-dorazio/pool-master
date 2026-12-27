/**
 * The root admin's event fields this container read lately (#1163), keyed by sport event and kept at the
 * versions of everything the field shows (#3688): the event's results version (scores, standings,
 * rows joining or leaving), its field version (valuations and hand values) and its participants'
 * own versions (names, nationalities, statuses), all read in one statement before each poll. A write
 * on any container moves one of them, so every container's next poll reads the field afresh; no
 * value is kept for a time, so none is ever answered stale. A write this container makes to an
 * event's field also forgets it at once (the events routes and ingestion do).
 */
import type { SportEventParticipantView } from '@poolmaster/shared/db';
import { VersionedReadCache } from '../../core/read-cache';

export type EventFieldCache = VersionedReadCache<SportEventParticipantView[]>;

/**
 * The most event fields one container keeps: the least recently read is dropped first. A
 * container serves the events being played and opened; an evicted field is read again on its
 * next poll.
 */
const EVENT_FIELD_CACHE_MAX_FIELDS = 500;

/**
 * The fields this container reads (#1163), one cache for every field service: index.ts builds it
 * once and hands it to each, so every contest on an event shares its field. The events routes and
 * ingestion forget an event's field when they write to it.
 */
export function createEventFieldCache(): EventFieldCache {
  return new VersionedReadCache(EVENT_FIELD_CACHE_MAX_FIELDS);
}
