import { displayString } from '@poolmaster/contract/display-strings';
import { SectionCard } from '@/features/shared/ui';
import { ActivityGrid } from './activity-grid';
import { useEventPage } from './event-page-context';
import { useActivity } from './use-activity';

/**
 * The Event page's Activity view (#1890): the shared Activity grid scoped to the event, so it
 * shows the event's own jobs, without the Sport league and Event columns.
 */
export function EventActivityTab() {
  const { event } = useEventPage();
  const activity = useActivity({ sportEventId: event.id });
  return (
    <SectionCard padded testId="root-admin-event-activity" title={displayString('page.rootAdmin.activityJobs')}>
      <ActivityGrid activity={activity} />
    </SectionCard>
  );
}
