import { displayString } from '@poolmaster/contract/display-strings';
import { seasonReads } from '@/features/contests/use-sport-league-seasons';
import { addSportLeagueSeasonProviderIdMutation, createSportLeagueSeasonMutation } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { syncFindingReads } from './sync-finding-reads';

/** Adds the league's next Season (#1995). Its "next Season missing" finding resolves with it. */
export const addNextSeasonWrite = apiWrite(createSportLeagueSeasonMutation, {
  invalidates: (_answer, { path }) => [...seasonReads(path.sportLeagueId), ...syncFindingReads()],
  saved: (_answer, { body }) => ({ title: displayString('page.rootAdmin.nextSeasonAdded', { season: body.name }), tone: 'success' }),
  refused: { fallback: displayString('page.rootAdmin.nextSeasonNotAdded') },
  log: { feature: 'root-admin-league-page', action: 'season.create' },
});

/** Enters a Season's id at one of the league's provider leagues, once (#2596). */
export const addSeasonProviderIdWrite = apiWrite(addSportLeagueSeasonProviderIdMutation, {
  invalidates: (_answer, { path }) => seasonReads(path.sportLeagueId),
  refused: { fallback: displayString('page.rootAdmin.leagueSeasonProviderIdNotAdded') },
  log: { feature: 'root-admin-league-page', action: 'season.providerId' },
});
