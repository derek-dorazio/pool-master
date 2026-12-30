/**
 * A seated event's playoff seeds, read from its Season seats (#2182, 10h.2c.5): the one read every
 * field read gives a field row its seed by. The sport catalog owner answers the seats
 * (`EventSeasonReader.findSeatTeams`); which event plays each slot is the events owner's.
 */
import type { EventSeasonReader } from '@poolmaster/shared/db';
import { soleItem } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { memoizedReadMany, ReadMemoKey } from '../core/request-read-memo';

type EventSlots = Pick<ClientFor<'events'>, 'sportEventSlot'>;
type SeatTeams = Pick<EventSeasonReader, 'findSeatTeams'>;

/**
 * Each seated event's seeds, by team (#2182, 10h.2c.5): a seated event's seed lives only on its
 * Season seats, so its field rows read it from there. An event none of whose slots has a seat is
 * not in the map and keeps its field rows' own seeds (a feed that seeds an unseated bracket). A
 * team on a play-in seat with no seed line (the NCAA's First Four, 10h.2f.2) takes the seed of the
 * seat its match's winner is linked to (`playInSeedOf`), read with one more read of the links.
 * One joined read of the seats with their teams (at most one team a seat), so a seated field costs
 * no read more than an unseated one; a read of more than one event reads which event plays each
 * slot with a second. Remembered per event for the
 * request, so a route that reads a field more than once reads its seats once; a seat write forgets it.
 */
export async function readSeatSeeds(db: EventSlots, seasons: SeatTeams, sportEventIds: readonly string[]): Promise<Map<string, Map<string, number>>> {
  return new Map([...(await readEventSeats(db, seasons, sportEventIds))].map(([id, seats]) => [id, seats.seeds]));
}

/**
 * Each seated event's seated teams (#2971): the participant of every team a Season seat of the
 * event's slots holds, seeded, unseeded or on a play-in seat; an empty seat adds none. An event
 * none of whose slots has a seat is not in the map. The same remembered read as `readSeatSeeds`.
 */
export async function readSeatedTeams(db: EventSlots, seasons: SeatTeams, sportEventIds: readonly string[]): Promise<Map<string, ReadonlySet<string>>> {
  return new Map([...(await readEventSeats(db, seasons, sportEventIds))].map(([id, seats]) => [id, seats.seated]));
}

/** A seated event's seeds by team, and the teams its seats hold. */
export interface EventSeatTeams {
  readonly seeds: Map<string, number>;
  readonly seated: Set<string>;
}

/**
 * Each seated event's seeds and seated teams from the one read, remembered per event for the
 * request: what a field read takes both from, so it reads the seats once.
 */
export async function readEventSeats(db: EventSlots, seasons: SeatTeams, sportEventIds: readonly string[]): Promise<Map<string, EventSeatTeams>> {
  if (sportEventIds.length === 0) return new Map();
  const seated = await memoizedReadMany(db, ReadMemoKey.sportEventSeatSeeds, [...new Set(sportEventIds)], async (missing) => {
    const loaded = await loadSeatSeeds(db, seasons, missing);
    return [...loaded].map(([id, seats]) => ({ id, seats }));
  });
  return new Map(seated.map((event) => [event.id, event.seats]));
}

/** `readEventSeats` unremembered: each seated event's seeds and seated teams, an unseated event left out. */
async function loadSeatSeeds(db: EventSlots, seasons: SeatTeams, sportEventIds: readonly string[]): Promise<Map<string, EventSeatTeams>> {
  const byEvent = new Map<string, EventSeatTeams>();
  const seats = await seasons.findSeatTeams(sportEventIds);
  if (seats.length === 0) return byEvent;
  const onlyId = soleItem(sportEventIds);
  const eventSlots = onlyId !== undefined
    ? []
    : await db.sportEventSlot.findMany({ where: { sportEventId: { in: [...sportEventIds] } }, select: { sportEventId: true, sportLeagueSeasonCompetitionSlotId: true } });
  const eventOf = new Map(eventSlots.map((slot) => [slot.sportLeagueSeasonCompetitionSlotId, slot.sportEventId]));
  for (const { seasonSlotId, participantId, seed } of seats) {
    const sportEventId = onlyId ?? eventOf.get(seasonSlotId);
    if (sportEventId === undefined) continue;
    const teams = byEvent.get(sportEventId) ?? { seeds: new Map<string, number>(), seated: new Set<string>() };
    byEvent.set(sportEventId, teams);
    if (participantId === null) continue;
    teams.seated.add(participantId);
    if (seed !== null) teams.seeds.set(participantId, seed);
  }
  return byEvent;
}

/** A field row with its seat's seed when its event is seated (`readSeatSeeds`); an unseated event's row as it is. */
export function seededBySeat<T extends { sportEventId: string; participantId: string; seedNumber: number | null }>(row: T, seatSeeds: ReadonlyMap<string, ReadonlyMap<string, number>>): T {
  const seeds = seatSeeds.get(row.sportEventId);
  return seeds === undefined ? row : { ...row, seedNumber: seeds.get(row.participantId) ?? null };
}
