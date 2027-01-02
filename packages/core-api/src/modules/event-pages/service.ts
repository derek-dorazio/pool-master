/**
 * Event pages (#1007, the #998 plan): public pages for one event a fan would
 * name, each a curated list of offers. An offer is shown with its slot definition's next Season
 * slot that can still take the contest (#2010), and whether it takes it now; an offer with no such
 * slot is left out.
 */
import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { ContestTypeDefinitionReader, PlatformScoringProfileRepository, SportEventRepository, SportLeagueScoringProfile } from '@poolmaster/shared/db';
import type { ClutchCardOfferingReader } from '../sport-catalog/clutch-card-offering-reader';
import {
  CodedError, ContestOpening,
  coveredSlotDefinitionsFrom,
  contestRulesLimits,
  type ContestRulesLimits,
  type ContestType,
  offeredTemplates,
  playerPickLeagueIds,
  eventPageOfferRefusal,
  eventPageOfferStateOf,
  NEXT_EVENT_PAGES,
  primaryOfferOf,
  ScoringDefinition,
  type EventPageOfferRefusal,
  type EventPageOfferState,
  type EventPage,
  type EventPageLookup,
  type EventPageNextSlot,
  type EventPageOffer,
  isUrlSegment,
  type Sport,
} from '@poolmaster/shared/domain';
import type { EventPageReader } from './event-page-reader';
import type { LeaguePollSizes } from '../sport-catalog/league-poll-sizes';
import type { ContestOpeningSetup, ContestOpeningWindow } from '../contest-management/contest-opening';

type EventPageLogger = Pick<FastifyBaseLogger, 'debug' | 'info' | 'warn'>;

/** An offer as the page shows it: with its next Season slot and whether it opens now. */
export interface EventPageOfferView {
  offer: EventPageOffer;
  /** What its badge says, from `setUpRefusal`. */
  state: EventPageOfferState;
  /** Why it cannot be set up now (`eventPageOfferRefusal`); null when it can. */
  setUpRefusal: EventPageOfferRefusal | null;
  nextSlot: EventPageNextSlot;
  /** The setup's lock on the slot's event, after which this offer no longer shows as it does now; null while the slot has no lock yet (#3079). */
  closesAt: Date | null;
  /** What the setup's rules are limited to in its league (`contestRulesLimits`), its weekly poll's size among them (#2165). */
  rulesLimits: ContestRulesLimits;
}

/** An offer with its next Season slot, before what its page shows of its rules is read. */
type PlacedOffer = Omit<EventPageOfferView, 'rulesLimits'>;

/** A page with its placed offers: all that its place among the upcoming pages is worked out from. */
interface PlacedPage {
  page: EventPage;
  offers: PlacedOffer[];
}

export interface EventPageView {
  page: EventPage;
  /** The offer of `offers` that heads the page (`primaryOfferOf`); null when it is not among them. */
  primaryOfferId: string | null;
  /** The offers that have a Season slot left, in order; none for a retired page. */
  offers: EventPageOfferView[];
}

/** One event page as its own address shows it: with the page that comes after it (#3140). */
export interface EventPageReadView extends EventPageView {
  /**
   * The sport's next upcoming page after this one: the first, soonest first, whose primary offer's
   * slot starts after this page's; with no dated primary offer here, the soonest other page. Null
   * for a retired page, or when nothing comes after it.
   */
  nextUp: EventPageView | null;
}

/** A scoring profile the coming offers of a contest type score by, with the sport leagues that use it. */
export interface EventPageScoringProfileView {
  profile: SportLeagueScoringProfile;
  /** Each once, in the order their pages come up. */
  sportLeagueNames: string[];
}

/** Whether Create contest would take the setup on the event now, and its cutoff (`contestOpening`). */
export type ContestOpeningAsk = (sportEventId: string, setup: ContestOpeningSetup) => Promise<ContestOpeningWindow>;

/** Where a contest of `setup` stands on the event as of `now`. */
export type ContestOpeningAskAt = (sportEventId: string, setup: ContestOpeningSetup, now: Date) => Promise<ContestOpeningWindow>;

export interface EventPageServiceDeps {
  pages: Pick<EventPageReader, 'findByUrlSegments' | 'findActive' | 'findActiveOfEvents' | 'findOffers'>;
  /** Each page's slot definition's Season slots not yet over, which its offers are shown with. */
  sportEvents: Pick<SportEventRepository, 'findSlotsNotOver'>;
  /**
   * The opening question for one page read (#1316): the events it is asked about together are
   * read together, so a page costs the same statements for 2 offers as for 20.
   */
  openings: () => ContestOpeningAskAt;
  /** Which leagues offer the Clutch Card (#2030): a player-pick offer of any other is not shown (#2507). */
  clutchCardOffering: Pick<ClutchCardOfferingReader, 'findOfferingLeagueIds'>;
  /** Each league's scoring profile, for how the offers that score players by it do so (#2507). */
  scoringProfiles: Pick<PlatformScoringProfileRepository, 'findBySportLeague'>;
  /** How many teams each league's weekly poll ranks (#2165), for the offers' rules bounds. */
  pollSizes: Pick<LeaguePollSizes, 'ofLeagues'>;
  /** Every contest type's definition, for the limits the rules of each are held to (#4419). */
  contestTypeDefinitions: Pick<ContestTypeDefinitionReader, 'allDefinitions'>;
  /** The clock a slot is started or not by (#2623). */
  now: Clock;
  logger?: EventPageLogger;
}

/** Reads event pages and their offers, each with the next Season slot that can take it. */
export class EventPageService {
  private readonly pages: EventPageServiceDeps['pages'];
  private readonly sportEvents: EventPageServiceDeps['sportEvents'];
  private readonly openings: EventPageServiceDeps['openings'];
  private readonly clutchCardOffering: Pick<ClutchCardOfferingReader, 'findOfferingLeagueIds'>;
  private readonly scoringProfiles: EventPageServiceDeps['scoringProfiles'];
  private readonly pollSizes: EventPageServiceDeps['pollSizes'];
  private readonly contestTypeDefinitions: EventPageServiceDeps['contestTypeDefinitions'];
  private readonly now: Clock;
  private readonly logger: EventPageLogger | undefined;

  constructor(deps: EventPageServiceDeps) {
    this.pages = deps.pages;
    this.sportEvents = deps.sportEvents;
    this.openings = deps.openings;
    this.clutchCardOffering = deps.clutchCardOffering;
    this.scoringProfiles = deps.scoringProfiles;
    this.pollSizes = deps.pollSizes;
    this.contestTypeDefinitions = deps.contestTypeDefinitions;
    this.now = deps.now;
    this.logger = deps.logger;
  }

  /**
   * One event page by its web address, with its offers and the page that comes next, for that
   * landing page. A retired page answers with no offers. 404 EVENT_PAGE_NOT_FOUND when no page has
   * it, for any text the route takes.
   * Don't use for: the rows of coming pages. Use `listUpcomingPages`.
   */
  async getPage(lookup: EventPageLookup): Promise<EventPageReadView> {
    this.logger?.debug({ action: 'eventPages.get.enter', ...lookup }, 'Getting event page');
    const page = couldBeAnAddress(lookup) ? await this.pages.findByUrlSegments(lookup) : null;
    if (page === null) {
      this.logger?.info({ action: 'eventPages.get.notFound', ...lookup }, 'Event page not found');
      throw new CodedError('EVENT_PAGE_NOT_FOUND', 'There is no event page at that address.');
    }
    if (!page.isActive) {
      return { ...pageView(page, []), nextUp: null };
    }
    // The page and its sport's other active pages are read together, so its next up costs no more statements.
    const others = (await this.pages.findActive(page.sport)).filter((other) => other.id !== page.id);
    const views = await this.pageViews([page, ...others]);
    const view = pageView(page, views.offersOf(page));
    return { ...view, nextUp: nextUpAfter(view, upcomingOf(others.map((other) => pageView(other, views.offersOf(other))))) };
  }

  /**
   * The active pages whose primary offer shows a slot coming, soonest first: what a Coming up row
   * and an event page's next up show (#1202). With `contestType`, only that type's offers, and only
   * the pages left with one, each dated by its soonest such offer: the Clutch Card page's calendar
   * (#2507). The route's one question (#3136).
   * Don't use for: one page by its address. Use `getPage`. The few to show a visitor of every sport
   * as coming up next. Use `listNextPages`.
   */
  async listUpcomingPages(sport?: Sport, contestType?: ContestType): Promise<EventPageView[]> {
    this.logger?.debug({ action: 'eventPages.listUpcoming.enter', sport, contestType }, 'Listing upcoming event pages');
    return upcomingOf(await this.activePageViews(sport, contestType), contestType);
  }

  /**
   * The next pages to show a visitor of every sport as coming up: the first `NEXT_EVENT_PAGES` that
   * `listUpcomingPages` would answer, by the same order, fewer when fewer are coming (#4674). Every
   * active page's offers are placed, since which slot an offer shows decides its page's place; what
   * the offers show beyond that is read for these pages only.
   * Don't use for: every coming page, of one sport or a contest type. Use `listUpcomingPages`.
   */
  async listNextPages(): Promise<EventPageView[]> {
    this.logger?.debug({ action: 'eventPages.listNext.enter' }, 'Listing the next event pages');
    const pages = await this.pages.findActive();
    const placed = await this.placeOffers(pages, await this.offeredOffers(pages.map((page) => page.id)));
    const next = upcomingOf(pages.map((page): PlacedPage => ({ page, offers: placed.filter(({ offer }) => offer.eventPageId === page.id) }))).slice(0, NEXT_EVENT_PAGES);
    const offers = next.flatMap((each) => each.offers);
    const shown = this.withRulesLimits(offers, await this.pollRankCountsOf(offers.map(({ offer }) => offer)));
    return next.map(({ page }) => pageView(page, shown.filter(({ offer }) => offer.eventPageId === page.id)));
  }

  /**
   * How the offers of these upcoming pages (`listUpcomingPages`) score players, for the Clutch Card
   * page's card types (#2507): each scoring profile once, with the sport leagues whose offers use
   * it, in the order the pages first name them, so two leagues on one profile share it. An offer
   * whose setup scores no players by a profile adds nothing. One read, for every league at once.
   * Don't use for: how a contest already created scores. It keeps its own.
   */
  async scoringProfilesOf(views: readonly EventPageView[]): Promise<EventPageScoringProfileView[]> {
    const scoring = views.filter(({ offers }) => offers.some(({ offer }) => offer.template.scoring.scoringDefinition === ScoringDefinition.COMPOSITE_TOTAL)).map(({ page }) => page);
    const profiles = await this.scoringProfiles.findBySportLeague(scoring.map((page) => page.sportLeagueId));
    const byCode = new Map<string, { profile: SportLeagueScoringProfile; leagues: Map<string, string> }>();
    for (const { sportLeagueId, sportLeagueName } of scoring) {
      const profile = profiles.get(sportLeagueId);
      if (profile === undefined) continue;
      const used = byCode.get(profile.code) ?? { profile, leagues: new Map<string, string>() };
      used.leagues.set(sportLeagueId, sportLeagueName);
      byCode.set(profile.code, used);
    }
    return [...byCode.values()].map(({ profile, leagues }) => ({ profile, sportLeagueNames: [...leagues.values()] }));
  }

  /** The active pages, by sport then display order, each with its shown offers (of `contestType` only, when named). */
  private async activePageViews(sport?: Sport, contestType?: ContestType): Promise<EventPageView[]> {
    const pages = await this.pages.findActive(sport);
    const views = await this.pageViews(pages, contestType);
    return pages
      .map((page) => pageView(page, views.offersOf(page)))
      .filter((view) => contestType === undefined || view.offers.length > 0);
  }

  /** The pages' shown offers (of `contestType` only, when named), read together, each page's asked by `offersOf`. */
  private async pageViews(pages: readonly EventPage[], contestType?: ContestType): Promise<{ offersOf: (page: EventPage) => EventPageOfferView[] }> {
    const offers = (await this.offeredOffers(pages.map((page) => page.id)))
      .filter((offer) => contestType === undefined || offer.template.contestType === contestType);
    const shown = await this.showOffers(pages, offers);
    return { offersOf: (page) => shown.filter(({ offer }) => offer.eventPageId === page.id) };
  }

  /**
   * The active page each of these events is offered on, by sport event id: the event an offer shows
   * now (its next Season slot's, still taking the contest); an event no page shows is left out.
   * Where two pages offer one event, the first in display order wins. Emails about an event link to
   * its page. Reads only the pages showing one of the events' slots.
   */
  async pagesByEvent(sportEventIds: readonly string[]): Promise<Map<string, EventPage>> {
    const asked = new Set(sportEventIds);
    const pages = await this.pages.findActiveOfEvents([...asked]);
    if (pages.length === 0) return new Map();
    const placed = await this.placeOffers(pages, await this.offeredOffers(pages.map((page) => page.id)));
    const byEvent = new Map<string, EventPage>();
    for (const page of pages) {
      for (const { offer, nextSlot } of placed) {
        if (offer.eventPageId === page.id && asked.has(nextSlot.sportEventId) && !byEvent.has(nextSlot.sportEventId)) byEvent.set(nextSlot.sportEventId, page);
      }
    }
    return byEvent;
  }

  /**
   * The pages' offers whose setup their league offers (#2507): a player-pick setup only where the
   * league offers the Clutch Card (`offeredTemplates`), so a page never shows a card that Create
   * contest refuses. One read for the offers and one for the leagues, however many.
   */
  private async offeredOffers(eventPageIds: readonly string[]): Promise<EventPageOffer[]> {
    const offers = await this.pages.findOffers(eventPageIds);
    const templates = offers.map((offer) => offer.template);
    const offered = new Set(offeredTemplates(templates, await this.clutchCardOffering.findOfferingLeagueIds(playerPickLeagueIds(templates))).map((template) => template.id));
    return offers.filter((offer) => offered.has(offer.template.id));
  }

  /**
   * The offers that have a Season slot left, in order, each with it and with what its page shows of
   * its rules: how many teams its league's poll ranks.
   * Don't use for: only the event each offer is on. Use `placeOffers`.
   */
  private async showOffers(pages: readonly EventPage[], offers: readonly EventPageOffer[]): Promise<EventPageOfferView[]> {
    const [placed, pollRankCounts] = await Promise.all([this.placeOffers(pages, offers), this.pollRankCountsOf(offers)]);
    return this.withRulesLimits(placed, pollRankCounts);
  }

  /** How many teams the weekly poll of each offer's league ranks, by sport league id. One read for every league. */
  private pollRankCountsOf(offers: readonly EventPageOffer[]) {
    return this.pollSizes.ofLeagues([...new Set(offers.map((offer) => offer.template.sportLeagueId))]);
  }

  /** The placed offers, each with what its league's poll limits its rules to. */
  private withRulesLimits(placed: readonly PlacedOffer[], pollRankCounts: Awaited<ReturnType<LeaguePollSizes['ofLeagues']>>): EventPageOfferView[] {
    return placed.map((view) => ({
      ...view,
      rulesLimits: contestRulesLimits(this.contestTypeDefinitions.allDefinitions(), pollRankCounts.get(view.offer.template.sportLeagueId) ?? null),
    }));
  }

  /**
   * The offers that have a Season slot left, in order, each with it. Every offer's slots are read
   * at once and every slot's opening asked side by side, so the reads are the same for any
   * number of offers (#1316).
   */
  private async placeOffers(pages: readonly EventPage[], offers: readonly EventPageOffer[]): Promise<PlacedOffer[]> {
    // Each offer is shown with its page's slot definition (#2050).
    const now = this.now();
    const slots = await this.sportEvents.findSlotsNotOver(pages.map((page) => page.sportLeagueCompetitionSlotId), now);
    const slotsByPage = new Map(pages.map((page, index) => [page.id, slots[index] ?? []]));
    const openingAt = this.openings();
    const askOpening: ContestOpeningAsk = (sportEventId, setup) => openingAt(sportEventId, setup, now);
    const definitionByPage = new Map(pages.map((page) => [page.id, page.sportLeagueCompetitionSlotId]));
    const placed = await Promise.all(offers.flatMap((offer) => {
      const slotDefinitionId = definitionByPage.get(offer.eventPageId);
      return slotDefinitionId === undefined ? [] : [placeOffer(offer, slotDefinitionId, slotsByPage.get(offer.eventPageId) ?? [], askOpening)];
    }));
    return placed.filter((offer): offer is PlacedOffer => offer !== null);
  }
}

/**
 * The offer with its slot definition's first Season slot not past the contest's cutoff, or null when
 * none is left, or when its setup does not list the page's slot, so Create contest would refuse it.
 */
async function placeOffer(
  offer: EventPageOffer,
  slotDefinitionId: string,
  slots: readonly EventPageNextSlot[],
  askOpening: ContestOpeningAsk,
): Promise<PlacedOffer | null> {
  // Create contest checks a new contest against the slots it covers from its start (#4416).
  const coverage = { slotDefinitionIds: coveredSlotDefinitionsFrom(offer.template, slotDefinitionId) };
  if (coverage.slotDefinitionIds.length === 0) return null;
  for (const nextSlot of slots) {
    const setup: ContestOpeningSetup = {
      contestType: offer.template.contestType,
      typeDefinition: offer.template.typeDefinition,
      scoring: offer.template.scoring,
      coverage,
      startSlot: { seasonSlotId: nextSlot.seasonSlotId, slotDefinitionId },
    };
    const { opening, closesAt } = await askOpening(nextSlot.sportEventId, setup);
    if (opening !== ContestOpening.CLOSED) {
      const setUpRefusal = eventPageOfferRefusal({ opening, closesAt });
      return { offer, state: eventPageOfferStateOf(setUpRefusal), setUpRefusal, nextSlot, closesAt };
    }
  }
  return null;
}

/** Whether every segment typed has the shape of a stored one. Any other names no page. */
function couldBeAnAddress({ sportUrlSegment, sportLeagueUrlSegment, urlSegment }: EventPageLookup): boolean {
  return [sportUrlSegment, ...(sportLeagueUrlSegment === null ? [] : [sportLeagueUrlSegment]), urlSegment].every(isUrlSegment);
}

/** A page with its shown offers and the one of them that heads it. */
function pageView(page: EventPage, offers: EventPageOfferView[]): EventPageView {
  return { page, primaryOfferId: primaryOfferOf(offers)?.offer.id ?? null, offers };
}

/**
 * The pages whose primary offer shows a slot coming (with `contestType`, any offer of it), soonest
 * first; an offer whose slot has no date yet sorts after every dated one (#2623).
 */
function upcomingOf<P extends PlacedPage>(views: readonly P[], contestType?: ContestType): P[] {
  return views
    .flatMap((view) => {
      const startDate = upcomingStartOf(view, contestType);
      return startDate === null ? [] : [{ view, startDate }];
    })
    .sort((left, right) => (left.startDate === right.startDate ? 0 : left.startDate - right.startDate))
    .map(({ view }) => view);
}

/**
 * When a page starts, as the upcoming pages are ordered by it: the next slot of its primary offer
 * (the soonest of every offer's when listing by contest type), Infinity while none has a date (#2623), so
 * it sorts after every dated page; null for a page with no such offer, which is never upcoming.
 */
function upcomingStartOf(view: PlacedPage, contestType?: ContestType): number | null {
  const primary = primaryOfferOf(view.offers);
  const dated = contestType !== undefined ? view.offers : primary === null ? [] : [primary];
  return dated.length === 0 ? null : Math.min(...dated.map(({ nextSlot }) => nextSlot.startDate?.getTime() ?? Infinity));
}

/** The page after `view` among the sport's other `upcoming` pages (soonest first), as `EventPageReadView.nextUp` says (#3140). */
function nextUpAfter(view: EventPageView, upcoming: readonly EventPageView[]): EventPageView | null {
  // The same start the upcoming pages are ordered by: one computation of a page's start.
  const start = upcomingStartOf(view) ?? Infinity;
  return upcoming.find((other) => {
    if (start === Infinity) return true;
    const otherStart = upcomingStartOf(other) ?? Infinity;
    return otherStart !== Infinity && otherStart > start;
  }) ?? null;
}
