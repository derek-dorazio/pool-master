import type { EventName } from '../domain';

/** An event as a read of another owner's rows holds it: its id and its stored name, null for a week event. */
export interface EventNameRow {
  readonly id: string;
  readonly name: string | null;
}

/**
 * The events owner's names for events another owner's rows are about (#2314): a week event stores
 * no name, and is named by its league and week (`eventNameOf`).
 */
export interface EventNameReader {
  /**
   * The shown name of each of these events, by event id. An event with a stored name is answered
   * from it; the others' weeks are read in one read however many there are, and none when every
   * event has a name.
   * Called by: the sync findings' adapter, which names the event each finding is about.
   * Don't use for: an event with its league or its sync (`SportEventRepository.findLinks`).
   */
  namesOf(events: readonly EventNameRow[]): Promise<ReadonlyMap<string, EventName>>;
}
