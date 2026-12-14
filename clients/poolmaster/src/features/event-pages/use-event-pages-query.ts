import { useQuery } from '@tanstack/react-query';
import type { ContestType, Sport } from '@poolmaster/shared/domain';
import { getEventPage, getEventPageAtSportAddress, listEventPages, type EventPageDto } from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';

/** An event page's address as its web address spells it (#2466): sport, sport league, page. */
export type EventPageSegments = Pick<EventPageDto, 'sportUrlSegment' | 'sportLeagueUrlSegment' | 'urlSegment'>;

/**
 * One event page by its address (#1007, #2466); public: active or retired, with its offers' next
 * slots. An address naming another league than the page's finds nothing.
 */
export function useEventPageQuery(segments: EventPageSegments | undefined) {
  return useQuery({
    queryKey: QueryKeys.eventPages.detail(segments?.sportUrlSegment ?? '', segments?.sportLeagueUrlSegment ?? '', segments?.urlSegment ?? ''),
    queryFn: async (): Promise<EventPageDto> => {
      const response = await getEventPage({ path: segments ?? { sportUrlSegment: '', sportLeagueUrlSegment: '', urlSegment: '' } });
      if (!response.data?.eventPage) {
        throwApiError(response.error, 'Event page response is missing data.');
      }
      return response.data.eventPage;
    },
    enabled: segments !== undefined,
    retry: false,
  });
}

/** An address that may come from before the sport league was in it (#2466): then its league is null. */
export type EventPageAnyAddress = Omit<EventPageSegments, 'sportLeagueUrlSegment'> & { sportLeagueUrlSegment: string | null };

/**
 * One event page by whatever address a link carries: its full address when the link names the
 * sport league, else by sport and page, which is unique site-wide (a `/start` link from before
 * #2466). A `/start` link made now names the league, so it never reads the old shape.
 */
export function useEventPageAtAnyAddressQuery(address: EventPageAnyAddress | undefined) {
  const full = address?.sportLeagueUrlSegment ? { ...address, sportLeagueUrlSegment: address.sportLeagueUrlSegment } : undefined;
  const fullQuery = useEventPageQuery(full);
  const oldQuery = useEventPageAtSportAddressQuery(full ? undefined : address?.sportUrlSegment, full ? undefined : address?.urlSegment);
  return full ? fullQuery : oldQuery;
}

/**
 * One event page by its sport's URL segment and its own, which is unique site-wide: an address
 * from before the league was in it (#2466).
 */
export function useEventPageAtSportAddressQuery(sportUrlSegment: string | undefined, urlSegment: string | undefined) {
  return useQuery({
    queryKey: QueryKeys.eventPages.atSportAddress(sportUrlSegment ?? '', urlSegment ?? ''),
    queryFn: async (): Promise<EventPageDto> => {
      const response = await getEventPageAtSportAddress({ path: { sportUrlSegment: sportUrlSegment ?? '', urlSegment: urlSegment ?? '' } });
      if (!response.data?.eventPage) {
        throwApiError(response.error, 'Event page response is missing data.');
      }
      return response.data.eventPage;
    },
    enabled: sportUrlSegment !== undefined && urlSegment !== undefined,
    retry: false,
  });
}

/**
 * The active event pages with a slot coming, soonest first (#1202), of one sport or every sport:
 * the Coming up rows and an event page's next up. With `contestType`, only that type's offers and
 * the pages with one (#2507): the Clutch Card page.
 */
export function useUpcomingEventPagesQuery(sport: Sport | null, contestType: ContestType | null = null) {
  return useQuery({
    queryKey: QueryKeys.eventPages.upcoming(sport, contestType),
    queryFn: async (): Promise<EventPageDto[]> => {
      const response = await listEventPages({ query: { ...(sport ? { sport } : {}), ...(contestType ? { contestType } : {}) } });
      if (!response.data?.eventPages) {
        throwApiError(response.error, 'Event page list response is missing data.');
      }
      return response.data.eventPages;
    },
    retry: false,
  });
}
