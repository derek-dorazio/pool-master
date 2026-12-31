/**
 * Who a contest of an offering covers (#3453): how many teams, golfers or drivers, which Create
 * contest's Set up shows beside what the contest covers, and their names once someone asks. One
 * answer for both, so the count and the names behind it cannot differ.
 *
 * A contest on an event that plays matches covers the teams of its own Season slots: those in a
 * slot's games, and those entering a slot on a bye (a bracket seat on no match, #2749). A contest
 * starting at a later round so covers the teams still in, never the event's whole field. On an
 * event with no matches (a golf tournament, a race) it covers the event's field, since a contest
 * picks from one event's field.
 */
import type { BracketSeatRepository, SportEventParticipantRepository, SportLeagueParticipantRepository } from '@poolmaster/shared/db';
import { MatchStatus, type BracketSeat, type SportEventRoundMatchStructure } from '@poolmaster/shared/domain';
import { isSlotFieldDecided } from '../contests/entry-window';
import type { EventGamesReads } from '../events/event-games-reader';
import type { ContestOffering, CountedOffering } from './offerings';
import type { ContestCreateSportEventState } from './service';

/** The event a contest is made on, as far as who it covers asks: its Season, whether it plays matches, and its loaded field's size. */
type CoveredEvent = Pick<ContestCreateSportEventState, 'id' | 'sportLeagueSeasonId' | 'playsMatches' | 'participantCount'>;

/** The event's Season slots a contest can cover, and the shapes of its matches in them, as the caller has read them. */
interface EventPlay {
  seasonSlotIds: ReadonlySet<string>;
  shapes: readonly SportEventRoundMatchStructure[];
}

/** A team, golfer or driver a contest covers, named. */
export interface OfferingParticipant {
  participantId: string;
  name: string;
}

export interface OfferingParticipantsReaderDeps {
  games: Pick<EventGamesReads, 'slotParticipants'>;
  seats: Pick<BracketSeatRepository, 'findSlotSeats'>;
  participants: Pick<SportLeagueParticipantRepository, 'findNamesInOrder'>;
  field: Pick<SportEventParticipantRepository, 'findFieldTeams'>;
}

export class OfferingParticipantsReader {
  constructor(private readonly deps: OfferingParticipantsReaderDeps) {}

  /**
   * One event's offerings, each with how many a contest of it covers. Null until everyone it covers
   * is known, so a count never grows as games finish or seats are filled: every team of the
   * offering's starting slot (`slotTeamsKnown`, over the event's own play the caller has read), and
   * everyone who enters a later covered slot of the event (`isEntryOpen`). A covered slot of another
   * event holds nothing up: a full tournament's knockout is an event of its own, whose empty seats
   * are filled out of the groups, already counted. Two reads however many offerings, of
   * ids alone, and none on an event with no matches, whose field the event's own row counts.
   *
   * Use for: Create contest's Set up. Don't use for: the names (`namesOf`, once someone asks for
   * them); an offering nobody shows a count of (an event page's Start, the commissioner notices).
   */
  async counted(event: CoveredEvent, offerings: readonly ContestOffering[], { seasonSlotIds, shapes }: EventPlay): Promise<CountedOffering[]> {
    if (!event.playsMatches) return offerings.map((offering) => ({ ...offering, participantCount: event.participantCount || null }));
    const known = new Set(shapes.map((match) => match.slot.seasonSlotId).filter((id) => slotTeamsKnown(shapes, id)));
    const started = new Set(offerings.filter((offering) => known.has(offering.startingSlotId)));
    const { idsBySlot, seats } = await this.whoIsIn(event.sportLeagueSeasonId, [...new Set([...started].flatMap((offering) => offering.seasonSlotIds))]);
    const open = new Set(seats.filter((seat) => seasonSlotIds.has(seat.slotId) && !known.has(seat.slotId) && isEntryOpen(seat, shapes)).map((seat) => seat.slotId));
    return offerings.map((offering) => ({
      ...offering,
      participantCount: started.has(offering) && !offering.seasonSlotIds.some((id) => open.has(id)) ? coveredIds(offering.seasonSlotIds, idsBySlot).size : null,
    }));
  }

  /**
   * Who a contest on these Season slots of the event covers, by name: the names behind `counted`'s
   * count. Three reads on an event that plays matches, one on any other; empty while nobody is known.
   *
   * Use for: the names behind the count, once someone opens them. Don't use for: how many (`counted`).
   */
  async namesOf(event: CoveredEvent, seasonSlotIds: readonly string[]): Promise<OfferingParticipant[]> {
    const named = event.playsMatches
      ? await this.deps.participants.findNamesInOrder([...coveredIds(seasonSlotIds, (await this.whoIsIn(event.sportLeagueSeasonId, seasonSlotIds)).idsBySlot)])
      : (await this.deps.field.findFieldTeams(event.id) ?? []).map((row) => row.participant);
    return named.map(({ id, name }) => ({ participantId: id, name }));
  }

  /** The participants of each slot (seated in its games, or holding one of its bracket seats), and the slots' seats. */
  private async whoIsIn(sportLeagueSeasonId: string, seasonSlotIds: readonly string[]): Promise<{ idsBySlot: ReadonlyMap<string, ReadonlySet<string>>; seats: readonly BracketSeat[] }> {
    const idsBySlot = new Map(seasonSlotIds.map((id) => [id, new Set<string>()]));
    if (seasonSlotIds.length === 0) return { idsBySlot, seats: [] };
    const [seated, seats] = await Promise.all([this.deps.games.slotParticipants(sportLeagueSeasonId, seasonSlotIds), this.deps.seats.findSlotSeats(seasonSlotIds)]);
    for (const { seasonSlotId, participantId } of seated) idsBySlot.get(seasonSlotId)?.add(participantId);
    for (const { slotId, participantId } of seats) if (participantId !== null) idsBySlot.get(slotId)?.add(participantId);
    return { idsBySlot, seats };
  }
}

/**
 * Whether a slot's own games name every team in it: it has a game, and no side of one waits for a
 * team. `isSlotFieldDecided` alone says yes of a slot with no game yet, which has nothing to count.
 */
function slotTeamsKnown(shapes: readonly SportEventRoundMatchStructure[], seasonSlotId: string): boolean {
  return shapes.some((match) => match.slot.seasonSlotId === seasonSlotId && match.status !== MatchStatus.CANCELLED) && isSlotFieldDecided(shapes, seasonSlotId);
}

/**
 * Whether a seat of the event's own slots still waits for a team no covered game sends it, so who enters its slot is not all
 * known: a bye not set yet, whether it waits out a reseeded round (on no match) or starts on a match.
 * A seat another match advances into (a play-in's, the First Four's) is no new team: whoever fills
 * it is counted in the round that feeds it.
 */
function isEntryOpen(seat: BracketSeat, shapes: readonly SportEventRoundMatchStructure[]): boolean {
  if (seat.participantId !== null) return false;
  const match = shapes.find((each) => each.slot.seasonSlotId === seat.slotId && each.matchNumber === seat.matchNumber);
  return match === undefined || !shapes.some((from) => (from.advancesToMatchId === match.id && from.advancesToSideNumber === seat.startingSideNumber)
    || (from.loserAdvancesToMatchId === match.id && from.loserAdvancesToSideNumber === seat.startingSideNumber));
}

/** The participants of these slots, each once however many of them they play. */
function coveredIds(seasonSlotIds: readonly string[], idsBySlot: ReadonlyMap<string, ReadonlySet<string>>): Set<string> {
  return new Set(seasonSlotIds.flatMap((id) => [...idsBySlot.get(id) ?? []]));
}
