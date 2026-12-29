/**
 * A row's sport, read through its sport league (#2042). Contest templates and sync
 * runs no longer copy their league's sport onto themselves; each read selects these instead. An
 * event's sport is read with its league (`eventLeagueOf`).
 */
import type { Sport } from '@poolmaster/shared/domain';

/** Select it on a row with a `sportLeague` relation: a contest template, a sync run. */
export const SPORT_LEAGUE_SPORT_SELECT = { sport: { select: { sport: true, urlSegment: true } } } as const;

export interface SportLeagueSportRow {
  sport: { sport: Sport; urlSegment: string };
}

/** The sport where a sport event is filtered by it: `where: { ...sportEventSportWhere(sport) }`. */
export function sportEventSportWhere(sport: Sport) {
  return { sportLeagueSeason: { sportLeague: { sport: { sport } } } } as const;
}
