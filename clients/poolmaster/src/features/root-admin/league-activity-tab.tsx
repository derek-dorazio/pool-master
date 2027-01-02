import { displayString } from '@poolmaster/contract/display-strings';
import { SectionCard } from '@/features/shared/ui';
import { ActivityGrid } from './activity-grid';
import { useLeaguePage } from './league-page-context';
import { useActivity } from './use-activity';

/**
 * The League page's Activity view (#1866): the shared Activity grid scoped to the league, so it
 * shows the league's own jobs and the jobs on its events, without the Sport league column.
 */
export function LeagueActivityTab() {
  const { sportLeague } = useLeaguePage();
  const activity = useActivity({ sportLeagueId: sportLeague.id });
  return (
    <SectionCard padded testId="root-admin-league-activity" title={displayString('page.rootAdmin.activityJobs')}>
      <ActivityGrid activity={activity} />
    </SectionCard>
  );
}
