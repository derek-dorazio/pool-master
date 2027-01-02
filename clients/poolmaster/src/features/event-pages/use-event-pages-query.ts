import { useQuery } from '@tanstack/react-query';
import type { ContestType, Sport } from '@poolmaster/contract';
import { getEventPageAtSportAddressOptions, getEventPageOptions, getEventPageScoringProfilesOptions, listEventPagesOptions, type EventPageDto } from '@/lib/api';
import { readWhenKnown } from '@/lib/api-reads';
import { timedRead } from '@/lib/timed-read';

/** An event page's address as its web address spells it (#2466): sport, sport league, page. */
export type EventPageSegments = Pick<EventPageDto, 'sportUrlSegment' | 'sportLeagueUrlSegment' | 'urlSegment'>;

/**
 * One event page by its address (#1007, #2466); public: active or retired, with its offers' next
 * slots and the page the API names as next up (#3140). An address naming another league than the
 * page's finds nothing.
 */
export function useEventPageQuery(segments: EventPageSegments | undefined) {
  return useQuery({
    ...readWhenKnown(getEventPageOptions, segments ? {
      path: { sportUrlSegment: segments.sportUrlSegment, sportLeagueUrlSegment: segments.sportLeagueUrlSegment, urlSegment: segments.urlSegment },
    } : null),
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
    ...readWhenKnown(getEventPageAtSportAddressOptions, sportUrlSegment !== undefined && urlSegment !== undefined ? { path: { sportUrlSegment, urlSegment } } : null),
    retry: false,
  });
}

/**
 * The active event pages with a slot coming, soonest first (#1202), of one sport or every sport:
 * the Coming up rows. With `contestType`, only that type's offers and
 * the pages with one (#2507): the Clutch Card page. Read again when the API says to, as an offer
 * closes or a slot starts or ends.
 */
export function useUpcomingEventPagesQuery(sport: Sport | null, contestType: ContestType | null = null) {
  return useQuery(timedRead(listEventPagesOptions({ query: { ...(sport ? { sport } : {}), ...(contestType ? { contestType } : {}) } })));
}

/**
 * How a contest type's coming offers score players: each scoring profile with the sport leagues
 * that use it, for that type's own page. Read again when the API says to.
 */
export function useEventPageScoringProfilesQuery(contestType: ContestType) {
  return useQuery(timedRead(getEventPageScoringProfilesOptions({ query: { contestType } })));
}
