import { Stack } from '@/features/shared/ui';
import { useLeaguePage } from './league-page-context';
import { LeagueSeasonSlotsSection } from './league-season-slots-section';
import { LeagueSeasonsSection } from './league-seasons-section';

/**
 * The League page's Season tab: what changes every year, its Seasons, with the dialog that adds the
 * next one for a league with a feed, and the dated list of a Season's slots and events.
 */
export function LeagueSeasonTab() {
  const { sportLeague } = useLeaguePage();
  return (
    <Stack gap="section" testId="root-admin-league-seasons">
      <LeagueSeasonsSection hasProvider={sportLeague.syncProviders.length > 0} sportLeagueId={sportLeague.id} timeZone={sportLeague.timeZone} />
      <LeagueSeasonSlotsSection sportLeague={sportLeague} />
    </Stack>
  );
}
