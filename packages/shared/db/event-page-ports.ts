import type { EventPageLookup, Sport } from '../domain';

/**
 * An event page's own row (#1007). It names its sport league, whose URL segments are part of the
 * page's address, by id: the address is the sport catalog's to answer (`EventPageReader`).
 */
export interface EventPageRow {
  id: string;
  /** The page's own URL segment, unique across every sport. */
  urlSegment: string;
  displayOrder: number;
  /** False: retired; its URL goes to `redirectTo`, or says it has moved. */
  isActive: boolean;
  /** The page a retired page's URL goes to now; null without a successor. */
  redirectTo: { urlSegment: string; sportLeagueId: string } | null;
  sportLeagueId: string;
  /** The slot definition it shows (#2010, #2050). */
  sportLeagueCompetitionSlotId: string;
}

/** One offer's own row: its page and the contest setup it starts as, by id. */
export interface EventPageOfferRow {
  id: string;
  eventPageId: string;
  templateId: string;
  sortOrder: number;
  isPrimary: boolean;
}

/**
 * The event pages (#1007): reference data, seeded by migrations.
 * Called by: `EventPageReader`, which joins each page to its sport league and each offer to its setup.
 */
export interface EventPageRepository {
  /**
   * How many event pages, active or retired, are the sport league's. One count.
   * Called by: `SportLeagueService.deleteSportLeague`, which refuses while there is any.
   * Don't use for: the pages (`findActive`).
   */
  countOfSportLeague(sportLeagueId: string): Promise<number>;
  /**
   * The page at this address, active or retired, or null when there is none.
   * Cases:
   * - with-league: the address names the sport, the sport league and the page; all three match
   * - without-league: an address from before #2466 names the sport and the page only
   *
   * Don't use for: a list of pages (`findActive`).
   */
  findByUrlSegments(lookup: EventPageLookup): Promise<EventPageRow | null>;
  /**
   * The active pages, of one sport or every sport, by sport then display order.
   * Cases:
   * - every-sport: every sport's active pages, a retired page left out
   * - one-sport: only the named sport's active pages
   *
   * Don't use for: one page's address (`findByUrlSegments`), which also finds a retired page, or the
   * pages of events the caller can name (`findActiveOfEvents`).
   */
  findActive(sport?: Sport): Promise<EventPageRow[]>;
  /**
   * The active pages showing a slot definition one of these events' Season slots is of, by sport
   * then display order: the pages an event's own page is one of. None for no events.
   * Don't use for: a list of pages to show (`findActive`).
   */
  findActiveOfEvents(sportEventIds: readonly string[]): Promise<EventPageRow[]>;
  /** The pages' offers whose setup and sport league are switched on, each page's in sort order. One read. */
  findOffers(eventPageIds: readonly string[]): Promise<EventPageOfferRow[]>;
}
