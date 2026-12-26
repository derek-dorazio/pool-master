/**
 * The seats a document set states (#3290), read from its `seats.json`: each seated event's teams
 * by seed or play-in side, its seed groups' names and its play-in links. Kept apart from the
 * seating itself, which calls the API, so a set can be read without it.
 */
import { z } from 'zod';

const Code = z.string().regex(/^[A-Z][A-Z0-9_]*$/);

/**
 * One team's seat as the set states it: by its seed in a seed group, by the play-in match and side
 * it starts on, by the main-round slot, match and side of the unseeded place it starts on (#3695),
 * or by the slot, match and side of a seat whose group the Season sets, with that group (#3693).
 */
const SeatEntrySchema = z.object({
  /** The provider's id for the team, as the set's documents name it. */
  teamExternalId: z.string().min(1),
  /** The seed group's code where the seed is in a named group (a region); null for the team's conference's group, or a league-wide one. */
  seedGroupCode: Code.nullable(),
  /** The team's conference code, which picks its seat's group where `seedGroupCode` is null; null for a league with none. */
  conferenceCode: z.string().min(1).nullable(),
  /** Null for a play-in seat or an unseeded place, which have no seed line. */
  seed: z.number().int().positive().nullable(),
  playIn: z.object({ matchNumber: z.number().int().min(1), sideNumber: z.number().int().min(1).max(2) }).nullable(),
  /** An unseeded main-round place (#3695): its slot by the definition's key, and the match and side it starts on. Absent for every other seat. */
  unseeded: z.object({ slotKey: Code, matchNumber: z.number().int().min(1), sideNumber: z.number().int().min(1).max(2) }).nullable().default(null),
  /**
   * A seat whose group the Season sets (#3693, a Euro third-placed team's): its slot by the
   * definition's key, and the match and side it starts on; `seedGroupCode` and `seed` are then the
   * group and seed it takes this Season. Absent for every other seat.
   */
  groupSetSeat: z.object({ slotKey: Code, matchNumber: z.number().int().min(1), sideNumber: z.number().int().min(1).max(2) }).nullable().default(null),
});

export const EventSeatsSchema = z.object({
  /** The event, by the provider's id the set's documents give it. */
  eventExternalId: z.string().min(1),
  seats: z.array(SeatEntrySchema).min(1),
  /** The names this Season gives the seed groups that take one each Season (a region's name). */
  seedGroupNames: z.array(z.object({ seedGroupCode: Code, name: z.string().min(1) })),
  /**
   * When the bracket was announced, in the set's own dates: each seat it writes takes it, moved
   * with the documents for test data. A game links to its match only if it kicks off after both
   * sides were set, so a set whose first round was played before it is loaded states it; left
   * out, a seat takes the time of the write. A test-data set leaves it out: it is moved with the
   * set's dates, and moved past now the seat route refuses it (BRACKET_SEATS_SET_IN_FUTURE).
   */
  teamsSetAt: z.iso.datetime().optional(),
  /** Where each play-in match's winner goes: the main-round seat of a seed in a group. */
  playInLinks: z.array(z.object({ matchNumber: z.number().int().min(1), toSeedGroupCode: Code, toSeed: z.number().int().positive() })),
});
export type EventSeats = z.output<typeof EventSeatsSchema>;
