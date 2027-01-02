import { displayString } from '@poolmaster/contract/display-strings';
import { seasonReads } from '@/features/contests/use-sport-league-seasons';
import { addSportLeagueSeasonProviderIdMutation } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';

/** Enters a Season's id at one of the league's provider leagues, once (#2596). */
export const addSeasonProviderIdWrite = apiWrite(addSportLeagueSeasonProviderIdMutation, {
  invalidates: (_answer, { path }) => seasonReads(path.sportLeagueId),
  refused: { fallback: displayString('page.rootAdmin.leagueSeasonProviderIdNotAdded') },
  log: { feature: 'root-admin-league-page', action: 'season.providerId' },
});
