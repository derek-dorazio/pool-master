import { useSportLeagueSeasonsQuery } from '@/features/contests/use-sport-league-seasons';
import { QueryState, Stack } from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { useLeaguePage } from './league-page-context';
import { LeagueSeasonsSection } from './league-seasons-section';
import { LeagueStructureSeasonSlotsSection } from './league-structure-seasons-section';

/**
 * The League page's Season tab: what changes every year, its Seasons and their slots (#2003).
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
        <Stack gap="section" testId="root-admin-league-seasons">
          <LeagueSeasonsSection hasProvider={sportLeague.syncProviders.length > 0} sportLeagueId={sportLeague.id} timeZone={sportLeague.timeZone} />
          <LeagueStructureSeasonSlotsSection seasons={seasons} sportLeagueId={sportLeague.id} timeZone={sportLeague.timeZone} />
        </Stack>
      )}
    </QueryState>
  );
}
