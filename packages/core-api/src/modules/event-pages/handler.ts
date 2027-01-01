import type { Clock } from '../../core/clock';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { eventPagesChangeAt, type EventPageLookup } from '@poolmaster/shared/domain';
import type { EventPageListQuery, EventPageListResponse } from '@poolmaster/shared/dto';
import { sendError } from '../../core/error-handler';
import { keepPublicUntil, publicCheckAgainAt } from '../../core/public-cache';
import { readCurrent, type KeptRead, type ReadCache } from '../../core/read-cache';
import { toCheckTimes } from '../../mappers/contest-board.mapper';
import { toEventPageDto } from '../../mappers/event-pages.mapper';
import { EventPageNotFoundError, type EventPageReadView, type EventPageService, type EventPageView } from './service';

/** The public reads this container computed lately (#1181): the lists by sport, the pages by address. */
export interface EventPageReadCaches {
  lists: ReadCache<KeptRead<EventPageView[]>>;
  pages: ReadCache<KeptRead<EventPageReadView>>;
}

/** The event page route handlers; each calls `EventPageService`. */
export function createEventPageHandlers(service: EventPageService, caches: EventPageReadCaches, clock: Clock, publicBrowserMs: number) {
  return { listEventPages, getEventPage, getEventPageAtSportAddress };

  async function listEventPages(
    request: FastifyRequest<{ Querystring: EventPageListQuery }>,
    reply: FastifyReply,
  ): Promise<EventPageListResponse> {
    const { sport, contestType } = request.query;
    // Only a cache key: nothing ever parses it back.
    const key = [sport ?? '', contestType ?? ''].join('/');
    const now = clock();
    const { value: pages, changeAt } = await readCurrent(caches.lists, { key, changeAtOf: eventPagesChangeAt, compute: () => service.listUpcomingPages(sport, contestType) }, now);
    // One change moment for both: how long a copy is kept, and when a page asks again.
    keepPublicUntil(reply, changeAt);
    return { eventPages: pages.map(toEventPageDto), ...toCheckTimes({ answeredAt: now, checkAgainAt: publicCheckAgainAt(request, changeAt, now, publicBrowserMs) }) };
  }

  function getEventPage(
    request: FastifyRequest<{ Params: { sportUrlSegment: string; sportLeagueUrlSegment: string; urlSegment: string } }>,
    reply: FastifyReply,
  ) {
    return sendPage(reply, { ...request.params });
  }

  /** The address before #2466, sport then page: the page answers with its own path to move to. */
  function getEventPageAtSportAddress(
    request: FastifyRequest<{ Params: { sportUrlSegment: string; urlSegment: string } }>,
    reply: FastifyReply,
  ) {
    return sendPage(reply, { ...request.params, sportLeagueUrlSegment: null });
  }

  async function sendPage(reply: FastifyReply, lookup: EventPageLookup) {
    try {
      // Only a cache key: nothing ever parses it back into segments.
      const key = [lookup.sportUrlSegment, lookup.sportLeagueUrlSegment ?? '', lookup.urlSegment].join('/');
      const { value: page, changeAt } = await readCurrent(caches.pages, { key, changeAtOf: (view, readAt) => eventPagesChangeAt(shownViews(view), readAt), compute: () => service.getPage(lookup) }, clock());
      keepPublicUntil(reply, changeAt);
      return { eventPage: toEventPageDto(page), nextUp: page.nextUp === null ? null : toEventPageDto(page.nextUp) };
    } catch (error) {
      if (error instanceof EventPageNotFoundError) {
        return sendError(reply, 404, error.code, error.message);
      }
      throw error;
    }
  }
}

/** The pages one page read shows: the page and its next up, whose offers' times both end it. */
function shownViews(read: EventPageReadView): EventPageView[] {
  return read.nextUp === null ? [read] : [read, read.nextUp];
}
