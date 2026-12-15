/**
 * Event pages (#1007, the #998 plan): public pages for one event a fan would
 * name, at `/play/<sport URL segment>/<sport league URL segment>/<page URL segment>` (#2466). Each lists offers, a contest setup on one sport league's
 * series, shown with that series' next edition.
 */
import type { ContestConfigTemplate } from './contest-management-types';
import type { EventPageAddress, EventWeekName } from '@poolmaster/contract';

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
