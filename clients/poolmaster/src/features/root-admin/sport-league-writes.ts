import { displayString } from '@poolmaster/contract/display-strings';
import { seasonReads } from '@/features/contests/use-sport-league-seasons';
import { getSportLeagueSettingsQueryKey, updateSportLeagueMutation } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { syncFindingReads } from './sync-finding-reads';
import { tierProfileReads } from './use-profiles';
import { sportLeagueAdminReads } from './use-sport-league-page';

/**
 * What a write to one sport league makes stale: the sport's league lists, that league's
 * settings and its Seasons (a new current year moves the next Season proposed), the list of every
 * sport league the Profiles dialogs read, and each tier profile's "Used by" count, which a league
 * naming another one changes (#1849), and the findings, some of which resolve when a league
 * leaves a provider.
 */
export function sportLeagueWriteReads(sportLeagueId: string) {
  return [
    getSportLeagueSettingsQueryKey({ path: { sportLeagueId } }),
    ...seasonReads(sportLeagueId),
    ...sportLeagueAdminReads(sportLeagueId),
    ...tierProfileReads(),
    ...syncFindingReads(),
  ];
}

/** Saves a sport league's settings: whether it is on, its automatic release and its profiles. */
export const saveSportLeagueSettingsWrite = apiWrite(updateSportLeagueMutation, {
  invalidates: (_answer, { path }) => sportLeagueWriteReads(path.sportLeagueId),
  saved: ({ sportLeague }) => ({ title: displayString('page.rootAdmin.leagueSettingsSaved', { league: sportLeague.name }), tone: 'success' }),
  refused: { fallback: displayString('page.rootAdmin.leagueSettingsNotSaved') },
  log: { feature: 'root-admin-sport-league', action: 'sportLeague.settings' },
});
