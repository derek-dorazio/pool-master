/**
 * An event's field as readers read it (#1163, #1315): now, from this container's cache, or
 * batched for a fan-out. The field admin service answers its reads through this, and the contest
 * and email readers, which write nothing, are built with it alone.
 */

import type { FieldReadEvent, SportEventParticipantRepository, SportEventParticipantView, SportEventRepository } from '@poolmaster/shared/db';
import { eventPlaysField, type SportEvent } from '@poolmaster/shared/domain';
import { BatchedRead } from '../../core/batched-read';
import { SportEventError } from './errors';
import type { EventFieldCache } from './event-field-cache';

/** The event as a field read takes it (#2227): whether it plays FIELD is read from its slot definitions. */
export function fieldReadEventOf(event: Pick<SportEvent, 'id' | 'sportLeagueId' | 'slotDefinitions'>): FieldReadEvent {
  return { sportEventId: event.id, sportLeagueId: event.sportLeagueId, playsField: eventPlaysField(event) };
}

/**
 * An event's field as readers read it: now, from this container's cache, or batched for a fan-out.
 * Being retired: each answers the whole field view, which is split into one read per question
 * (#3985). None takes a new caller.
 */
export interface EventFieldReads {
  listEventParticipants(sportEventId: string): Promise<SportEventParticipantView[]>;
  /**
   * The event's player rows (#2030), which a contest picking players ranks, valued in the player set
   * of the first of `coveredSeasonSlotIds` holding one; read now, never kept.
   */
  listEventPlayers(sportEventId: string, coveredSeasonSlotIds: readonly string[]): Promise<SportEventParticipantView[]>;
  listCachedEventParticipants(sportEventId: string): Promise<SportEventParticipantView[]>;
  batchedFieldReads(): EventFieldReads;
}

export interface EventFieldReaderDeps {
  sportEvents: Pick<SportEventRepository, 'findById' | 'findByIds' | 'findFieldKey'>;
  field: Pick<SportEventParticipantRepository, 'findFieldForEvent' | 'findFieldsForEvents' | 'findPlayerFieldForEvent'>;
  /** The fields read lately: the app's one cache, which every field write forgets. */
  fieldCache: EventFieldCache;
}

export class EventFieldReader implements EventFieldReads {
  private readonly fieldCache: EventFieldCache;

  constructor(private readonly deps: EventFieldReaderDeps) {
    this.fieldCache = deps.fieldCache;
  }

  /**
   * The field in seed order, unseeded last, read now in one repository call (#1163). What a
   * write answers with, and what settlement and the emails read. 404 EVENT_NOT_FOUND for an
   * unknown event. Each row's valuation is the event's tier-set slot's, or that of the slot played in
   * `seasonSlotId` (#2044).
   */
  async listEventParticipants(sportEventId: string, seasonSlotId?: string): Promise<SportEventParticipantView[]> {
    const event = await this.deps.sportEvents.findById(sportEventId);
    if (!event) {
      throw new SportEventError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
    }
    return this.deps.field.findFieldForEvent(fieldReadEventOf(event), seasonSlotId);
  }

  /** The event's player rows (#2030), read now. 404 EVENT_NOT_FOUND for an unknown event. */
  async listEventPlayers(sportEventId: string, coveredSeasonSlotIds: readonly string[]): Promise<SportEventParticipantView[]> {
    const event = await this.deps.sportEvents.findById(sportEventId);
    if (!event) {
      throw new SportEventError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
    }
    return this.deps.field.findPlayerFieldForEvent(fieldReadEventOf(event), coveredSeasonSlotIds);
  }

  /**
   * The same field, as viewers poll it (#1163): the copy this container keeps at the field's key
   * (#3688: the event's results and field versions and its participants' versions, read in one
   * statement), else read now and kept. Every contest on the event shares it, and a write on any
   * task to a result, a valuation, a hand value or a participant's own fact gives the next poll a
   * new key, so the field never lags what was written. A write through the events routes or
   * ingestion also forgets it on this container at once.
   */
  async listCachedEventParticipants(sportEventId: string): Promise<SportEventParticipantView[]> {
    const key = await this.deps.sportEvents.findFieldKey(sportEventId);
    // An unknown event is refused by the read itself, and nothing is kept for it.
    if (key === null) return this.listEventParticipants(sportEventId);
    const version = `${key.resultsVersion}:${key.fieldVersion}:${key.participantVersions}`;
    return this.fieldCache.get(sportEventId, version, () => this.listEventParticipants(sportEventId));
  }

  /**
   * The same two reads for one fan-out (#1315), batched: the fields asked for together are read
   * together, with their events, in the same few statements however many events, the cached read
   * among them.
   */
  batchedFieldReads(): EventFieldReads {
    const fields = new BatchedRead<string, SportEventParticipantView[]>(async (sportEventIds) => {
      const events = new Map((await this.deps.sportEvents.findByIds([...new Set(sportEventIds)])).map((event) => [event.id, event]));
      const missing = sportEventIds.find((sportEventId) => !events.has(sportEventId));
      if (missing !== undefined) {
        throw new SportEventError(`Sport event ${missing} was not found.`, 'EVENT_NOT_FOUND', 404);
      }
      const rows = await this.deps.field.findFieldsForEvents([...events.values()].map(fieldReadEventOf));
      return sportEventIds.map((sportEventId) => rows.filter((row) => row.entry.sportEventId === sportEventId));
    });
    const reads: EventFieldReads = {
      listEventParticipants: (sportEventId) => fields.load(sportEventId),
      // A contest picks from one event's players, so there is nothing to batch.
      listEventPlayers: (sportEventId, coveredSeasonSlotIds) => this.listEventPlayers(sportEventId, coveredSeasonSlotIds),
      // A fan-out reads its fields now and together: asking each event's version first would split
      // the batch, and what it reads is current anyway.
      listCachedEventParticipants: (sportEventId) => fields.load(sportEventId),
      batchedFieldReads: () => reads,
    };
    return reads;
  }
}

