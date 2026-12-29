/**
 * Test support: a sport league with everything any league read answers, and the named league reads
 * (`SportLeagueRepository` and `SportLeagueSyncReader`, #3981) answered from a list of such leagues, as the adapter answers them
 * from its rows. A test whose service asks for a league holds the league once and hands over
 * `sportLeagueReadsOf`, so it need not know which of the reads the service uses.
 */
import type { SportLeagueRepository } from '@poolmaster/shared/db';
import type { SportLeague, SportLeagueSyncProviders } from '@poolmaster/shared/domain';
import type { SportLeagueSyncReads } from '../../packages/core-api/src/modules/sport-catalog/sport-league-sync-reader';

/** A league's settings with the provider each of its syncs reads: what the reads below are cut from. */
export type WholeSportLeague = SportLeague & Pick<SportLeagueSyncProviders, 'syncProviders'>;

/** The reads of sport leagues by their ids: the sport catalog's, and which provider each league's syncs read. */
export type SportLeagueReads = Pick<
  SportLeagueRepository,
  | 'existsById' | 'findExistingIds' | 'findSettings' | 'findNames'
  | 'findReleaseSettings' | 'findEventDefaults' | 'findCurrentSeason' | 'findPlayerTierProfileId'
> & Pick<SportLeagueSyncReads, 'findSyncProviders' | 'findSyncProvidersOf'>;

/** The league as its settings: without the providers, which are a read of their own. */
export function sportLeagueSettingsOf({ syncProviders: _syncProviders, ...settings }: WholeSportLeague): SportLeague {
  return settings;
}

/** The league as its syncs read it: what it reads each kind from, and what a sync needs of it. */
export function sportLeagueSyncProvidersOf({ id, sportId, name, currentSeasonId, timeZone, isActive, syncProviders }: WholeSportLeague): SportLeagueSyncProviders {
  return { id, sportId, name, currentSeasonId, timeZone, isActive, syncProviders };
}

/** Every named league read over the leagues `held` gives when it is asked, in the order it gives them. */
export function sportLeagueReadsOf(held: readonly WholeSportLeague[] | (() => readonly WholeSportLeague[])): SportLeagueReads {
  const all = () => (typeof held === 'function' ? held() : held);
  const one = <Read>(read: (league: WholeSportLeague) => Read) => async (id: string): Promise<Read | null> => {
    const league = all().find((row) => row.id === id);
    return league === undefined ? null : read(league);
  };
  const among = (ids: readonly string[]) => all().filter((row) => ids.includes(row.id));
  return {
    existsById: async (id) => among([id]).length > 0,
    findExistingIds: async (ids) => among(ids).map((league) => league.id),
    findSettings: one(sportLeagueSettingsOf),
    findSyncProviders: async (ids) => among(ids).map(sportLeagueSyncProvidersOf),
    findSyncProvidersOf: one(sportLeagueSyncProvidersOf),
    findNames: async (ids) => new Map(among(ids).map((league) => [league.id, league.name])),
    findReleaseSettings: one(({ isActive, autoReleaseDaysBeforeStart, timeZone }) => ({ isActive, autoReleaseDaysBeforeStart, timeZone })),
    findEventDefaults: one(({ id, timeZone, platformTierProfileId }) => ({ id, timeZone, platformTierProfileId })),
    findCurrentSeason: one(({ name, currentSeasonId }) => ({ name, currentSeasonId })),
    findPlayerTierProfileId: one((league) => league.playerPlatformTierProfileId),
  };
}
