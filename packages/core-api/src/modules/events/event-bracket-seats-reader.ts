/**
 * What an event's bracket is built from (#2182): its rounds, which are the events owner's, and the
 * seats of the Season slots they are played in, which are the sport catalog's. The one join of the
 * two, so every reader of a seeded bracket reads the same one.
 */

import type { BracketSeatRepository, EventSeedGroup, EventSlotRound, SlotPlayReader, SlotSeats } from '@poolmaster/shared/db';
import { CompetitionFieldSource, type BracketSeat, type PlayInLink, type SlotKind, type SlotPairing } from '@poolmaster/shared/domain';

/** One round of the event, the Season slot it is played in, and how that slot's winners pair next. */
export interface EventBracketRound {
  roundNumber: number;
  seasonSlotId: string;
  slotKind: SlotKind;
  pairing: SlotPairing;
}

/** What the event's bracket is built from: its rounds, their Season seats, and its seed groups. */
export interface EventBracketSeats {
  rounds: EventBracketRound[];
  /** Each seat with `slotId` the Season slot it is on. */
  seats: BracketSeat[];
  seedGroups: EventSeedGroup[];
  /** Where its competition's field comes from (10h.2d): SEATS, the seated teams are the field. */
  fieldSource: CompetitionFieldSource;
  /** Its PLAY_IN slots' links this Season (10h.2f.2), `slotId` the play-in Season slot. */
  playInLinks: PlayInLink[];
}

/** What a reader of an event's bracket seats takes. */
export type EventBracketSeatsReads = Pick<EventBracketSeatsReader, 'findForEvent' | 'findForEvents' | 'findSeatsForEvent'>;

export interface EventBracketSeatsReaderDeps {
  slotPlays: Pick<SlotPlayReader, 'findRounds'>;
  bracketSeats: Pick<BracketSeatRepository, 'findSlotSeats' | 'findSlotBrackets'>;
}

export class EventBracketSeatsReader {
  constructor(private readonly deps: EventBracketSeatsReaderDeps) {}

  /**
   * What the event's bracket is built from; null for an event none of whose slots has a seat (a
   * regular-season one). Called by: the bracket's build and seat findings (`BracketSeatService`),
   * and a bracket contest's picks and standings.
   * Don't use for: the rounds and seats alone (`findSeatsForEvent`); whether its seats give its
   * field (`BracketSeatRepository.isEventSeatsFed`).
   */
  async findForEvent(sportEventId: string): Promise<EventBracketSeats | null> {
    return (await this.findForEvents([sportEventId])).get(sportEventId) ?? null;
  }

  /**
   * The same for each of these events, in four statements at most however many; an event none of
   * whose slots has a seat has none. Called by: the create-contest offerings, which list events.
   * Don't use for: one event (`findForEvent`).
   */
  async findForEvents(sportEventIds: readonly string[]): Promise<ReadonlyMap<string, EventBracketSeats>> {
    const roundsByEvent = byEvent(await this.deps.slotPlays.findRounds(sportEventIds));
    const { slots, seedGroups, playInLinks } = await this.deps.bracketSeats.findSlotBrackets([...roundsByEvent.values()].flat().map((round) => round.seasonSlotId));
    const slotById = new Map(slots.map((slot) => [slot.seasonSlotId, slot]));
    return new Map([...roundsByEvent].flatMap(([sportEventId, eventRounds]) => {
      const joined = roundsAndSeats(eventRounds, slotById);
      if (joined === null) return [];
      const slotIds = new Set(eventRounds.map((round) => round.seasonSlotId));
      const eventSlots = slots.filter((slot) => slotIds.has(slot.seasonSlotId));
      const competitions = new Set(eventSlots.map((slot) => slot.sportLeagueCompetitionId));
      return [[sportEventId, {
        ...joined,
        seedGroups: seedGroups.filter((group) => competitions.has(group.sportLeagueCompetitionId)).map(({ id, name, conferenceId }) => ({ id, name, conferenceId })),
        // An event never crosses competitions (#2154), so its slots' competitions agree.
        fieldSource: eventSlots.some((slot) => slot.fieldSource === CompetitionFieldSource.SEATS) ? CompetitionFieldSource.SEATS : CompetitionFieldSource.FEED,
        playInLinks: playInLinks.filter((link) => slotIds.has(link.slotId)),
      }] as const];
    }));
  }

  /**
   * The event's rounds and its slots' seats; null when none of its slots has a seat. Called by: the
   * bracket's reseeded rounds (`SportEventBracketService`), whose byes the seats give (#2749).
   * Don't use for: the seed groups, the play-in links or the field source (`findForEvent`).
   */
  async findSeatsForEvent(sportEventId: string): Promise<Pick<EventBracketSeats, 'rounds' | 'seats'> | null> {
    const rounds = await this.deps.slotPlays.findRounds([sportEventId]);
    const slots = await this.deps.bracketSeats.findSlotSeats(rounds.map((round) => round.seasonSlotId));
    return roundsAndSeats(rounds, new Map(slots.map((slot) => [slot.seasonSlotId, slot])));
  }
}

function byEvent(rounds: readonly EventSlotRound[]): Map<string, EventSlotRound[]> {
  const roundsByEvent = new Map<string, EventSlotRound[]>();
  for (const round of rounds) {
    const of = roundsByEvent.get(round.sportEventId);
    if (of === undefined) roundsByEvent.set(round.sportEventId, [round]);
    else of.push(round);
  }
  return roundsByEvent;
}

/** An event's rounds beside their slots' seats, or null when no slot has one; a slot played over several rounds gives its seats once. */
function roundsAndSeats(rounds: readonly EventSlotRound[], slotById: ReadonlyMap<string, SlotSeats>): Pick<EventBracketSeats, 'rounds' | 'seats'> | null {
  const held = [...new Set(rounds.map((round) => round.seasonSlotId))].flatMap((id) => slotById.get(id) ?? []);
  if (!held.some((slot) => slot.seats.length > 0)) return null;
  return {
    rounds: rounds.flatMap(({ roundNumber, seasonSlotId }) => {
      const slot = slotById.get(seasonSlotId);
      return slot === undefined ? [] : [{ roundNumber, seasonSlotId, slotKind: slot.slotKind, pairing: slot.pairing }];
    }),
    seats: held.flatMap((slot) => slot.seats),
  };
}
