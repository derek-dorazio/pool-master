/**
 * The event pages and their offers as the public pages show them (#1007): each page with its
 * address and its sport league's name, and each offer with the contest setup it starts as.
 *
 * A page's address is made of its sport league's and sport's URL segments, which are the sport
 * catalog's, and an offer's setup is the contest setups'. So this reader asks each owner its own
 * question and joins the answers by id (#3975): one call to each however many pages or offers, and
 * no adapter reads another owner's table.
 *
 * Don't use for: the Season slot an offer is shown with (`SportEventRepository.findSlotsNotOver`).
 */
import type { ContestSetupRepository, EventPageRepository, EventPageRow, SportLeagueAddress, SportLeagueRepository } from '@poolmaster/shared/db';
import type { EventPage, EventPageAddress, EventPageLookup, EventPageOffer, Sport } from '@poolmaster/shared/domain';

export interface EventPageReaderDeps {
  pages: Pick<EventPageRepository, 'findActive' | 'findActiveOfEvents' | 'findByUrlSegments' | 'findOffers'>;
  sportLeagues: Pick<SportLeagueRepository, 'findAddresses'>;
  templates: Pick<ContestSetupRepository, 'findSetupsByIds'>;
}

export class EventPageReader {
  constructor(private readonly deps: EventPageReaderDeps) {}

  /**
   * The page at this address (its sport's URL segment, its sport league's, then its own; or,
   * for an address from before #2466, its sport's then its own), active or retired, or null
   * when there is none.
   * Called by: `EventPageService.getPage`.
   * Don't use for: a list of pages (`findActive`).
   */
  async findByUrlSegments(lookup: EventPageLookup): Promise<EventPage | null> {
    const page = await this.deps.pages.findByUrlSegments(lookup);
    if (page === null) return null;
    const [addressed] = await this.addressed([page]);
    return addressed ?? null;
  }

  /**
   * The active pages, of one sport or every sport, by sport then display order.
   * Called by: `EventPageService`, for the coming pages and a page's next up.
   * Don't use for: one page's address (`findByUrlSegments`), which also finds a retired page.
   */
  async findActive(sport?: Sport): Promise<EventPage[]> {
    return this.addressed(await this.deps.pages.findActive(sport));
  }

  /**
   * The active pages showing a slot definition one of these events' Season slots is of, by sport
   * then display order. None for no events.
   * Called by: `EventPageService.pagesByEvent`, for the pages emails link to; `SportLeaguePageReader`,
   * for the address the root admin's Event page shows.
   * Don't use for: a list of pages to show (`findActive`).
   */
  async findActiveOfEvents(sportEventIds: readonly string[]): Promise<EventPage[]> {
    return this.addressed(await this.deps.pages.findActiveOfEvents(sportEventIds));
  }

  /**
   * The pages' offers whose setup and sport league are switched on, each with its setup, each
   * page's in sort order.
   * Called by: `EventPageService`, for the offers a page shows.
   */
  async findOffers(eventPageIds: readonly string[]): Promise<EventPageOffer[]> {
    const offers = await this.deps.pages.findOffers(eventPageIds);
    const templates = new Map((await this.deps.templates.findSetupsByIds(offers.map((offer) => offer.templateId))).map((template) => [template.id, template]));
    return offers.map(({ templateId, ...offer }) => ({ ...offer, template: byId(templates, templateId, 'contest setup') }));
  }

  /** The pages with their addresses and league names, in the order given: one read of their leagues. */
  private async addressed(pages: readonly EventPageRow[]): Promise<EventPage[]> {
    const leagues = await this.deps.sportLeagues.findAddresses(pages.flatMap((page) => [page.sportLeagueId, ...(page.redirectTo === null ? [] : [page.redirectTo.sportLeagueId])]));
    return pages.map(({ urlSegment, redirectTo, ...page }) => {
      const league = byId(leagues, page.sportLeagueId, 'sport league');
      return {
        ...page,
        ...addressOf(league, urlSegment),
        sportLeagueName: league.name,
        redirectTo: redirectTo === null ? null : addressOf(byId(leagues, redirectTo.sportLeagueId, 'sport league'), redirectTo.urlSegment),
      };
    });
  }
}

/** The row an event page or offer names by a foreign key, so it is always among those its owner answered. */
function byId<Row>(rows: ReadonlyMap<string, Row>, id: string, what: string): Row {
  const row = rows.get(id);
  if (row === undefined) throw new Error(`The ${what} ${id} an event page names was not found.`);
  return row;
}

function addressOf(league: SportLeagueAddress, urlSegment: string): EventPageAddress {
  return { sport: league.sport, sportUrlSegment: league.sportUrlSegment, sportLeagueUrlSegment: league.sportLeagueUrlSegment, urlSegment };
}
