import { Stack } from '@/features/shared/ui';
import { useLeaguePage } from './league-page-context';
import { LeagueStructureConferencesSection } from './league-structure-conferences-section';
import { LeagueStructurePhasesSection } from './league-structure-phases-section';
import { LeagueStructurePositionsSection } from './league-structure-positions-section';
import { LeagueStructureSlotsSection } from './league-structure-slots-section';

/**
 * The League page's Definitions tab: what is set up once for a league, its phases and slot
 * definitions with their provider mappings, its playing positions and its conferences.
 */
export function LeagueDefinitionsTab() {
  const { sportLeague } = useLeaguePage();
  return (
    <Stack gap="section" testId="root-admin-league-definitions">
      <LeagueStructurePhasesSection sportLeagueId={sportLeague.id} />
      <LeagueStructureSlotsSection sportLeagueId={sportLeague.id} />
      <LeagueStructurePositionsSection sportLeagueId={sportLeague.id} />
      <LeagueStructureConferencesSection sportLeagueId={sportLeague.id} />
    </Stack>
  );
}
