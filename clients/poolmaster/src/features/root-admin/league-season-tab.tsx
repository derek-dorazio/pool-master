import { useSportLeagueSeasonsQuery } from '@/features/contests/use-sport-league-seasons';
import { QueryState } from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { useLeaguePage } from './league-page-context';
import { LeagueStructureSeasonSlotsSection, LeagueStructureSeasonsSection } from './league-structure-seasons-section';
import { NextSeasonCreateForm } from './next-season-create-form';

/**
 * The League page's Season tab: what changes every year, its Seasons and their slots (#2003), read
 * only, with the form that adds the next Season (#1995) for a league with a feed.
 */
export function LeagueSeasonTab() {
  const { sportLeague } = useLeaguePage();
  const seasonsQuery = useSportLeagueSeasonsQuery(sportLeague.id);
  return (
    <QueryState
      error={extractErrorMessage(seasonsQuery.error, { fallback: 'We could not load the league\'s Seasons right now.' })}
      loading="Loading the league's Seasons..."
      query={seasonsQuery}
      testId="root-admin-league-structure-seasons-state"
    >
      {(seasons) => (
        <div className="space-y-6" data-testid="root-admin-league-seasons">
          <LeagueStructureSeasonsSection seasons={seasons} sportLeagueId={sportLeague.id} timeZone={sportLeague.timeZone} />
          {sportLeague.syncProviders.length === 0 ? null : <NextSeasonCreateForm sportLeagueId={sportLeague.id} timeZone={sportLeague.timeZone} />}
          <LeagueStructureSeasonSlotsSection seasons={seasons} sportLeagueId={sportLeague.id} timeZone={sportLeague.timeZone} />
        </div>
      )}
    </QueryState>
  );
}
