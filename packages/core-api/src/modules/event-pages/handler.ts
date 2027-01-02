import type { Clock } from '../../core/clock';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { eventPagesChangeAt, type ContestType, type EventPageLookup, type Sport } from '@poolmaster/shared/domain';
import type { EventPageListQuery, EventPageListResponse, EventPageScoringProfilesQuery, EventPageScoringProfilesResponse } from '@poolmaster/shared/dto';
import { keepPublicUntil, publicCheckAgainAt } from '../../core/public-cache';
import { readCurrent, type KeptRead, type ReadCache } from '../../core/read-cache';
import { toCheckTimes } from '../../mappers/contest-board.mapper';
import { toEventPageDto, toEventPageScoringProfileDto } from '../../mappers/event-pages.mapper';
import type { EventPageReadView, EventPageService, EventPageView } from './service';

/** The public reads this container computed lately (#1181): the lists by sport, the next pages, the pages by address. */
export interface EventPageReadCaches {
  next: ReadCache<KeptRead<EventPageView[]>>;
  lists: ReadCache<KeptRead<EventPageView[]>>;
  pages: ReadCache<KeptRead<EventPageReadView>>;
}

/** The event page route handlers; each calls `EventPageService`. */
export function createEventPageHandlers(service: EventPageService, caches: EventPageReadCaches, clock: Clock, publicBrowserMs: number) {
  return { listEventPages, listNextEventPages, getScoringProfiles, getEventPage, getEventPageAtSportAddress };

  async function listEventPages(
    request: FastifyRequest<{ Querystring: EventPageListQuery }>,
    reply: FastifyReply,
  ): Promise<EventPageListResponse> {
    const { pages, checkTimes } = await upcomingPages(request, reply, request.query);
    return { eventPages: pages.map(toEventPageDto), ...checkTimes };
  }

  async function listNextEventPages(request: FastifyRequest, reply: FastifyReply): Promise<EventPageListResponse> {
    const { pages, checkTimes } = await keptPages(request, reply, caches.next, 'every-sport', () => service.listNextPages());
    return { eventPages: pages.map(toEventPageDto), ...checkTimes };
  }

  /** Of the same kept read as the list of that contest type's pages, which the page that asks this shows too. */
  async function getScoringProfiles(
    request: FastifyRequest<{ Querystring: EventPageScoringProfilesQuery }>,
    reply: FastifyReply,
  ): Promise<EventPageScoringProfilesResponse> {
    const { pages, checkTimes } = await upcomingPages(request, reply, request.query);
    return { scoringProfiles: (await service.scoringProfilesOf(pages)).map(toEventPageScoringProfileDto), ...checkTimes };
  }

  function upcomingPages(request: FastifyRequest, reply: FastifyReply, { sport, contestType }: { sport?: Sport; contestType?: ContestType }) {
    // Only a cache key: nothing ever parses it back.
    const key = [sport ?? '', contestType ?? ''].join('/');
    return keptPages(request, reply, caches.lists, key, () => service.listUpcomingPages(sport, contestType));
  }

  /** The pages from this container's kept read, and when what they show is asked for again. */
  async function keptPages(request: FastifyRequest, reply: FastifyReply, cache: ReadCache<KeptRead<EventPageView[]>>, key: string, compute: () => Promise<EventPageView[]>) {
    const now = clock();
    const { value: pages, changeAt } = await readCurrent(cache, { key, changeAtOf: eventPagesChangeAt, compute }, now);
    // One change moment for both: how long a copy is kept, and when a page asks again.
    keepPublicUntil(reply, changeAt);
    return { pages, checkTimes: toCheckTimes({ answeredAt: now, checkAgainAt: publicCheckAgainAt(request, changeAt, now, publicBrowserMs) }) };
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
    // Only a cache key: nothing ever parses it back into segments. JSON keeps no league (null) apart from an empty one.
    const key = JSON.stringify([lookup.sportUrlSegment, lookup.sportLeagueUrlSegment, lookup.urlSegment]);
    const { value: page, changeAt } = await readCurrent(caches.pages, { key, changeAtOf: (view, readAt) => eventPagesChangeAt(shownViews(view), readAt), compute: () => service.getPage(lookup) }, clock());
    keepPublicUntil(reply, changeAt);
    return { eventPage: toEventPageDto(page), nextUp: page.nextUp === null ? null : toEventPageDto(page.nextUp) };
  }
}

/** The pages one page read shows: the page and its next up, whose offers' times both end it. */
function shownViews(read: EventPageReadView): EventPageView[] {
  return read.nextUp === null ? [read] : [read, read.nextUp];
}
