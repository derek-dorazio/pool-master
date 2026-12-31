import type { Sport } from './enums';

/** Where an event page lives: its sport and the three stored URL segments (#2042, #2466). */
export interface EventPageAddress {
  sport: Sport;
  /** The sport's stored URL segment: `football`. */
  sportUrlSegment: string;
  /** The page's sport league's stored URL segment, How to Play's `league=`: `nfl`. */
  sportLeagueUrlSegment: string;
  /** The page's stored URL segment, unique site-wide (#2414): `championship-weekend`. */
  urlSegment: string;
}

/**
 * An event page's address: `/play/football/nfl/championship-weekend`, from the three stored
 * segments, never from names or codes. The API returns it on each page, and emails link to it.
 */
export function buildEventPagePath(address: Pick<EventPageAddress, 'sportUrlSegment' | 'sportLeagueUrlSegment' | 'urlSegment'>): string {
  return `/play/${address.sportUrlSegment}/${address.sportLeagueUrlSegment}/${address.urlSegment}`;
}
