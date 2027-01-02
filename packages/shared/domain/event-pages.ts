/**
 * Event pages (#1007, the #998 plan): public pages for one event a fan would
 * name, at `/play/<sport URL segment>/<sport league URL segment>/<page URL segment>` (#2466). Each lists offers, a contest setup on one sport league's
 * series, shown with that series' next edition.
 */
import type { ContestConfigTemplate } from './contest-management-types';
import { ContestOpening, EventPageOfferRefusal, EventPageOfferState, type EventPageAddress, type EventWeekName } from '@poolmaster/contract';

/**
 * The segments a page is looked up by. `sportLeagueUrlSegment` is null for an address from
 * before #2466, which named only the sport and the page; the page's URL segment alone is
 * unique, so that address still finds it, and the web app moves to the page's own path.
 */
export interface EventPageLookup {
  sportUrlSegment: string;
  sportLeagueUrlSegment: string | null;
  urlSegment: string;
}

/** An event page's row: its address, its place among its sport's pages, and its lifecycle. */
export interface EventPage extends EventPageAddress {
  id: string;
  displayOrder: number;
  /** False: retired; its URL goes to `redirectTo`, or says it has moved. */
  isActive: boolean;
  /** Where a retired page's URL goes now; null without a successor. */
  redirectTo: EventPageAddress | null;
  /** The sport league whose slot the page shows (#2050). */
  sportLeagueId: string;
  /** The sport league as screens away from its sport's own pages name it. */
  sportLeagueName: string;
  /** The slot definition it shows (#2010, #2050): each offer with the next Season slot of it not yet over. */
  sportLeagueCompetitionSlotId: string;
}

/** One offer of an event page: its page and the setup it starts as, nothing more (#2050). */
export interface EventPageOffer {
  id: string;
  eventPageId: string;
  template: ContestConfigTemplate;
  sortOrder: number;
  isPrimary: boolean;
}

/**
 * A Season slot an offer may be shown with (#2010): one of its slot definition's Season slots not
 * yet over, with the event that owns it.
 */
export interface EventPageNextSlot {
  seasonSlotId: string;
  sportEventId: string;
  /** Its shown name (#2314, `eventNameOf`): its stored name, or a week event's parts. */
  name: string | null;
  weekName: EventWeekName | null;
  /** The year its Season is named for. */
  championshipYear: number;
  /**
   * The slot's own dates (#2623), never its event's: when its games start and end, else its
   * published window; null while neither is known (a later round before the one ahead is played).
   */
  startDate: Date | null;
  endDate: Date | null;
  /** Whether the slot has started, by the one rule (`hasSeasonSlotStarted`). */
  hasStarted: boolean;
}

/**
 * How many pages a visitor of every sport is shown as coming up next: the owner's choice, held here
 * so that the read answers exactly that many and no screen cuts a longer list.
 */
export const NEXT_EVENT_PAGES = 3;

/**
 * The one of a page's shown offers that heads it, or null when it is not among them: its slots are
 * all over, or the read leaves it out. The one rule for a page's main offer: its dates are the
 * page's, and an event page's main action starts it.
 */
export function primaryOfferOf<O extends { offer: Pick<EventPageOffer, 'isPrimary'> }>(shown: readonly O[]): O | null {
  return shown.find(({ offer }) => offer.isPrimary) ?? null;
}

/**
 * Why an offer cannot be set up now on the slot it is shown with, or null when it can: where a
 * contest of its setup stands on the slot's event (`contestOpening`) and the slot's lock. A slot
 * with no lock yet takes no entries (#3078), so its offer waits whatever its event says.
 * Don't use for: why one league cannot set it up. Use `leagueOfferRefusal`.
 */
export function eventPageOfferRefusal({ opening, closesAt }: { opening: Exclude<ContestOpening, typeof ContestOpening.CLOSED>; closesAt: Date | null }): EventPageOfferRefusal | null {
  if (closesAt === null) return EventPageOfferRefusal.GAME_TIME_NOT_SET;
  return opening === ContestOpening.OPEN ? null : EventPageOfferRefusal.NOT_OPEN_YET;
}

/** An offer's state, as its badge says it: open exactly when nothing refuses setting it up. */
export function eventPageOfferStateOf(setUpRefusal: EventPageOfferRefusal | null): EventPageOfferState {
  return setUpRefusal === null ? EventPageOfferState.OPEN : EventPageOfferState.NOT_YET;
}
