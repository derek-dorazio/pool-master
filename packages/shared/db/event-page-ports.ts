import type { EventPage, EventPageLookup, EventPageNextSlot, EventPageOffer, Sport } from '../domain';

/** The event pages (#1007): reference data, seeded by migrations, read by the public pages. */
export interface EventPageRepository {
  /**
   * The page at this address (its sport's URL segment, its sport league's, then its own; or,
   * for an address from before #2466, its sport's then its own), active or retired, or null
   * when there is none.
   * Don't use for: a list of pages (`findActive`).
   */
  findByUrlSegments(lookup: EventPageLookup): Promise<EventPage | null>;
  /**
   * The active pages, of one sport or every sport, by sport then display order.
   * Cases:
   * - every-sport: every sport's active pages, a retired page left out
   * - one-sport: only the named sport's active pages
   *
   * Don't use for: one page's address (`findByUrlSegments`), which also finds a retired page, or the
   * pages of events the caller can name (`findActiveOfEvents`).
   */
  findActive(sport?: Sport): Promise<EventPage[]>;
  /**
   * The active pages showing a slot definition one of these events' Season slots is of, by sport
   * then display order: the pages an event's own page is one of. None for no events.
   * Don't use for: a list of pages to show (`findActive`).
   */
  findActiveOfEvents(sportEventIds: readonly string[]): Promise<EventPage[]>;
  /** The pages' offers whose setup is active, each page's in sort order. */
  findOffers(eventPageIds: readonly string[]): Promise<EventPageOffer[]>;
  /**
   * Each slot definition's Season slots whose event is not over, in one read however many
   * definitions (#1316, #2010): the owning event DRAFT, SCHEDULED or IN_PROGRESS, the
   * one under way first, then the soonest to start. One list per definition asked for, in the
   * order asked; a Season slot no event owns yet is left out.
   */
  findSlotsNotOver(sportLeagueCompetitionSlotIds: readonly string[], now: Date): Promise<EventPageNextSlot[][]>;
}
