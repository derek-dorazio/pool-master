/**
 * An inactive league is read-only (#2692): the one rule behind "Stops new entries and changes.
 * Members can still see standings and history." Every member and commissioner write in a league
 * (entries, picks, squares boxes, team edits, contest setup) is refused while it is inactive, and
 * every "can I change this?" answer the API gives is false. Settlement, standings and results go
 * on; only activating the league again lifts it.
 */
import { isActiveLeague, LeagueChangeRefusal, type League } from '@poolmaster/shared/domain';

/** What the API answers to a write in an inactive league. */
export const LEAGUE_READ_ONLY = {
  code: 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE',
  message: 'Inactive leagues are read-only outside lifecycle actions',
  statusCode: 400,
} as const;

/**
 * Why the league takes no changes now, or null while it takes them (#4382): the league-context
 * read's `changeRefusal`, and through `isLeagueReadOnly` what the writes `LeagueChangeRefusal` lists
 * refuse by.
 */
export function leagueChangeRefusal(league: Pick<League, 'status'>): LeagueChangeRefusal | null {
  return isActiveLeague(league) ? null : LeagueChangeRefusal.LEAGUE_INACTIVE;
}

/** Whether the league takes no writes now, for whichever reason `leagueChangeRefusal` gives. */
export function isLeagueReadOnly(league: Pick<League, 'status'>): boolean {
  return leagueChangeRefusal(league) !== null;
}
