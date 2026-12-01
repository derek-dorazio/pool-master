/**
 * The port for a postseason event's bracket seats (#2182): what the bracket is built from, and
 * what setting a seat's team writes. Seats belong to the event's Season slots.
 */
import type { BracketSeat, SlotKind, SlotPairing } from '../domain';

/** One round of the event, the Season slot it is played in, and how that slot's winners pair next. */
export interface EventBracketRound {
  roundNumber: number;
  seasonSlotId: string;
  slotKind: SlotKind;
  pairing: SlotPairing;
}

/** A seed group of the event's competition, and the conference whose teams it seeds (null: the whole league). */
export interface EventSeedGroup {
  id: string;
  name: string;
  conferenceId: string | null;
}

/** What the event's bracket is built from: its rounds, their Season seats, and its seed groups. */
export interface EventBracketSeats {
  rounds: EventBracketRound[];
  /** Each seat with `slotId` the Season slot it is on. */
  seats: BracketSeat[];
  seedGroups: EventSeedGroup[];
  /** Each field team's conference in the event's Season, for the teams that have one. */
  teamConferences: { participantId: string; conferenceId: string }[];
}

/** One seat's team: a participant, or null to clear it. */
export interface BracketSeatTeam {
  seatId: string;
  participantId: string | null;
}

export interface BracketSeatRepository {
  /** The event's rounds, seats and groups; null for an event none of whose slots has a seat. */
  findForEvent(sportEventId: string): Promise<EventBracketSeats | null>;
  /** Sets each seat's team, all or none. */
  setTeams(teams: readonly BracketSeatTeam[]): Promise<void>;
}
