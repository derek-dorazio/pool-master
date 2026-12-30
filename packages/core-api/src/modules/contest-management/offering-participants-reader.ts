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
import type { SportEventRoundMatchStructure } from '@poolmaster/shared/domain';
import { isSlotFieldDecided } from '../contests/entry-window';
import type { EventGamesReads } from '../events/event-games-reader';
import type { ContestOffering, CountedOffering } from './offerings';
import type { ContestCreateSportEventState } from './service';

/** The event a contest is made on, as far as who it covers asks: its Season, whether it plays matches, and its loaded field's size. */
type CoveredEvent = Pick<ContestCreateSportEventState, 'id' | 'sportLeagueSeasonId' | 'playsMatches' | 'participantCount'>;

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
   * One event's offerings, each with how many a contest of it covers; null until every team of the
   * offering's starting slot is known (`isSlotFieldDecided`, over the event's `shapes` the caller
   * has read), so a count never grows as games finish, and while nobody is known. Two reads however
   * many offerings, of ids alone, and none on an event with no matches, whose field the event's own
   * row counts.
   *
   * Use for: Create contest's Set up. Don't use for: the names (`namesOf`, once someone asks for
   * them); an offering nobody shows a count of (an event page's Start, the commissioner notices).
   */
  async counted(event: CoveredEvent, offerings: readonly ContestOffering[], shapes: readonly SportEventRoundMatchStructure[]): Promise<CountedOffering[]> {
    if (!event.playsMatches) return offerings.map((offering) => ({ ...offering, participantCount: event.participantCount || null }));
    const decided = new Set(offerings.filter((offering) => isSlotFieldDecided(shapes, offering.startingSlotId)));
    const idsBySlot = await this.idsBySlot(event.sportLeagueSeasonId, [...new Set([...decided].flatMap((offering) => offering.seasonSlotIds))]);
    return offerings.map((offering) => ({ ...offering, participantCount: decided.has(offering) ? coveredIds(offering.seasonSlotIds, idsBySlot).size || null : null }));
  }

  /**
   * Who a contest on these Season slots of the event covers, by name: the names behind `counted`'s
   * count. Three reads on an event that plays matches, one on any other; empty while nobody is known.
   *
   * Use for: the names behind the count, once someone opens them. Don't use for: how many (`counted`).
   */
  async namesOf(event: CoveredEvent, seasonSlotIds: readonly string[]): Promise<OfferingParticipant[]> {
    const named = event.playsMatches
      ? await this.deps.participants.findNamesInOrder([...coveredIds(seasonSlotIds, await this.idsBySlot(event.sportLeagueSeasonId, seasonSlotIds))])
      : (await this.deps.field.findFieldTeams(event.id) ?? []).map((row) => row.participant);
    return named.map(({ id, name }) => ({ participantId: id, name }));
  }

  /** The participants of each slot: seated in its games, or holding one of its bracket seats. */
  private async idsBySlot(sportLeagueSeasonId: string, seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
    const idsBySlot = new Map(seasonSlotIds.map((id) => [id, new Set<string>()]));
    if (seasonSlotIds.length === 0) return idsBySlot;
    const [seated, seats] = await Promise.all([this.deps.games.slotParticipants(sportLeagueSeasonId, seasonSlotIds), this.deps.seats.findSlotSeats(seasonSlotIds)]);
    for (const { seasonSlotId, participantId } of seated) idsBySlot.get(seasonSlotId)?.add(participantId);
    for (const { slotId, participantId } of seats) if (participantId !== null) idsBySlot.get(slotId)?.add(participantId);
    return idsBySlot;
  }
}

/** The participants of these slots, each once however many of them they play. */
function coveredIds(seasonSlotIds: readonly string[], idsBySlot: ReadonlyMap<string, ReadonlySet<string>>): Set<string> {
  return new Set(seasonSlotIds.flatMap((id) => [...idsBySlot.get(id) ?? []]));
}
