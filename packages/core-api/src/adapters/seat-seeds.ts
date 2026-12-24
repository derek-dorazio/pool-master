/**
 * A seated event's playoff seeds, read from its Season seats (#2182, 10h.2c.5): the one read every
 * field read and the League page's event facts give a field row its seed by.
 */
import { playInSeedOf } from '@poolmaster/shared/domain';
import { memoizedReadMany, ReadMemoKey } from '../core/request-read-memo';
import { PLAY_IN_LINK_SELECT, toPlayInLink } from './prisma-bracket-seat-repository';
import type { RepositoryClient } from '../core/repository-client';

/**
 * Each seated event's seeds, by team (#2182, 10h.2c.5): a seated event's seed lives only on its
 * Season seats, so its field rows read it from there. An event none of whose slots has a seat is
 * not in the map and keeps its field rows' own seeds (a feed that seeds an unseated bracket). A
 * team on a play-in seat with no seed line (the NCAA's First Four, 10h.2f.2) takes the seed of the
 * seat its match's winner is linked to (`playInSeedOf`), read with one more read of the links.
 * One read of the seats; a seated field reads its seats' teams with a second, and a read of more
 * than one event reads which event plays each slot with a third. Remembered per event for the
 * request, so a route that reads a field more than once reads its seats once; a seat write forgets it.
 */
export async function readSeatSeeds(db: RepositoryClient, sportEventIds: readonly string[]): Promise<Map<string, Map<string, number>>> {
  return new Map([...(await readEventSeats(db, sportEventIds))].map(([id, seats]) => [id, seats.seeds]));
}

/**
 * Each seated event's seated teams (#2971): the participant of every team a Season seat of the
 * event's slots holds, seeded, unseeded or on a play-in seat; an empty seat adds none. An event
 * none of whose slots has a seat is not in the map. The same remembered read as `readSeatSeeds`.
 */
export async function readSeatedTeams(db: RepositoryClient, sportEventIds: readonly string[]): Promise<Map<string, ReadonlySet<string>>> {
  return new Map([...(await readEventSeats(db, sportEventIds))].map(([id, seats]) => [id, seats.seated]));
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
export async function readEventSeats(db: RepositoryClient, sportEventIds: readonly string[]): Promise<Map<string, EventSeatTeams>> {
  if (sportEventIds.length === 0) return new Map();
  const seated = await memoizedReadMany(db, ReadMemoKey.sportEventSeatSeeds, [...new Set(sportEventIds)], async (missing) => {
    const loaded = await loadSeatSeeds(db, missing);
    return [...loaded].map(([id, seats]) => ({ id, seats }));
  });
  return new Map(seated.map((event) => [event.id, event.seats]));
}

/** `readEventSeats` unremembered: each seated event's seeds and seated teams, an unseated event left out. */
async function loadSeatSeeds(db: RepositoryClient, sportEventIds: readonly string[]): Promise<Map<string, EventSeatTeams>> {
  const byEvent = new Map<string, EventSeatTeams>();
  const seats = await db.sportLeagueSeasonCompetitionSlotBracketSeat.findMany({
    where: { seasonSlot: { eventSlot: { sportEventId: { in: [...sportEventIds] } } } },
    select: { id: true, seed: true, matchNumber: true, seasonTeamId: true, sportLeagueSeasonCompetitionSlotId: true },
  });
  if (seats.length === 0) return byEvent;
  const unlined = seats.filter((seat) => seat.seed === null && seat.seasonTeamId !== null);
  const links = unlined.length === 0 ? [] : (await db.sportLeagueSeasonCompetitionPlayInLink.findMany({
    where: { seasonSlotId: { in: [...new Set(unlined.map((seat) => seat.sportLeagueSeasonCompetitionSlotId))] } },
    select: PLAY_IN_LINK_SELECT,
  })).map(toPlayInLink);
  const lineSeats = seats.map((seat) => ({ seatId: seat.id, seed: seat.seed }));
  const teamIds = [...new Set(seats.flatMap((seat) => (seat.seasonTeamId === null ? [] : [seat.seasonTeamId])))];
  const [teams, eventSlots] = await Promise.all([
    teamIds.length === 0 ? Promise.resolve([]) : db.sportLeagueSeasonTeam.findMany({ where: { id: { in: teamIds } }, select: { id: true, participantId: true } }),
    sportEventIds.length === 1
      ? Promise.resolve([])
      : db.sportEventSlot.findMany({ where: { sportEventId: { in: [...sportEventIds] } }, select: { sportEventId: true, sportLeagueSeasonCompetitionSlotId: true } }),
  ]);
  const participantOf = new Map(teams.map((team) => [team.id, team.participantId]));
  const eventOf = new Map(eventSlots.map((slot) => [slot.sportLeagueSeasonCompetitionSlotId, slot.sportEventId]));
  for (const seat of seats) {
    const sportEventId = sportEventIds.length === 1 ? sportEventIds[0] : eventOf.get(seat.sportLeagueSeasonCompetitionSlotId);
    if (sportEventId === undefined) continue;
    const teams = byEvent.get(sportEventId) ?? { seeds: new Map<string, number>(), seated: new Set<string>() };
    byEvent.set(sportEventId, teams);
    const participantId = seat.seasonTeamId === null ? undefined : participantOf.get(seat.seasonTeamId);
    if (participantId === undefined) continue;
    teams.seated.add(participantId);
    const seed = playInSeedOf({ slotId: seat.sportLeagueSeasonCompetitionSlotId, seed: seat.seed, matchNumber: seat.matchNumber }, lineSeats, links);
    if (seed !== null) teams.seeds.set(participantId, seed);
  }
  return byEvent;
}

/** A field row with its seat's seed when its event is seated (`readSeatSeeds`); an unseated event's row as it is. */
export function seededBySeat<T extends { sportEventId: string; participantId: string; seedNumber: number | null }>(row: T, seatSeeds: ReadonlyMap<string, ReadonlyMap<string, number>>): T {
  const seeds = seatSeeds.get(row.sportEventId);
  return seeds === undefined ? row : { ...row, seedNumber: seeds.get(row.participantId) ?? null };
}
