/**
 * A row's sport, read through its sport league (#2042). Contest templates and sync
 * runs no longer copy their league's sport onto themselves; each read selects these instead. An
 * event's sport is read with its league (`eventLeagueOf`).
 */
import type { Prisma } from '@prisma/client';
import type { Sport } from '@poolmaster/shared/domain';

/** Select it on a row with a `sportLeague` relation: a contest template, a sync run. */
export const SPORT_LEAGUE_SPORT_SELECT = { sport: { select: { sport: true, urlSegment: true } } } as const;

/**
 * A Season's name with its sport league's name and sport, for a contest shown with them: joined
 * up from the contest to the Season it belongs to (#3995).
 */
export const SEASON_WITH_SPORT_SELECT = { name: true, sportLeague: { select: { name: true, ...SPORT_LEAGUE_SPORT_SELECT } } } as const;

/** A sport league's name and place in the site's addresses, with its sport's: what the contest types pages list a setup under (#3977). */
export const SPORT_LEAGUE_URL_SELECT = { name: true, urlSegment: true, sport: { select: { sport: true, urlSegment: true } } } as const;

/**
 * A sport league that is switched on (#1812), for a reader that leaves out what belongs to one that
 * is off: the catalog of contest setups.
 * Don't use for: a league that syncs from a provider (`SYNCED_LEAGUE`).
 */
export const SPORT_LEAGUE_ON_WHERE = { isActive: true } as const satisfies Prisma.SportLeagueWhereInput;

/** Which sport league a Season is of. */
export const SPORT_LEAGUE_OF_SEASON_SELECT = { sportLeagueId: true } as const;

export interface SportLeagueSportRow {
  sport: { sport: Sport; urlSegment: string };
}

/** The sport where a sport event is filtered by it: `where: { ...sportEventSportWhere(sport) }`. */
export function sportEventSportWhere(sport: Sport) {
  return { sportLeagueSeason: { sportLeague: { sport: { sport } } } } as const;
}
