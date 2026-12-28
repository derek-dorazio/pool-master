import type { EventName } from '../domain';

/** An event as a read of another owner's rows holds it: its id and its stored name, null for a week event. */
export interface EventNameRow {
  readonly id: string;
  readonly name: string | null;
}

/** An event as a list of another owner's rows shows it: its shown name, and the sport league it is in. */
export interface NamedLeagueEvent {
  readonly name: EventName;
  readonly sportLeagueId: string;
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
   * Don't use for: events held by id only (`findNamed`), or an event with its sync
   * (`SportEventRepository.findLinks`).
   */
  namesOf(events: readonly EventNameRow[]): Promise<ReadonlyMap<string, EventName>>;
  /**
   * The shown name and the sport league of each of these events, by event id: one read of the
   * events, and one of the weeks of those with no stored name. An id with no event is left out,
   * and no ids read nothing.
   * Called by: `AdminOverridePlaces`, which names the event each standing override is in.
   * Don't use for: events whose stored name the caller already holds (`namesOf`).
   */
  findNamed(sportEventIds: readonly string[]): Promise<ReadonlyMap<string, NamedLeagueEvent>>;
}
