import { SectionCard } from '@/features/shared/ui';
import { ActivityGrid } from './activity-grid';
import { activityCountLine, useActivity } from './use-activity';
import { ManagePageHeader } from './manage-page-header';

/**
 * /manage/activity (#1887): every background job, in the same Activity grid a sport league's and
 * an event's Activity tabs show, unscoped. It replaces the old sync run history page. Root admin,
 * desktop only.
 */
export function RootAdminActivityPage() {
  const activity = useActivity(null);
  const countLine = activityCountLine(activity.query.data?.jobs ?? []);
  return (
    <section className="space-y-6" data-testid="root-admin-activity-page">
      <ManagePageHeader
        help="Every background job queued in the time you pick, newest first: syncs, settling and emails. A failed job shows its error in its dialog, and one that can run again has Retry there."
        helpLabel="About activity"
        meta={countLine ? <span data-testid="root-admin-activity-counts">{countLine}</span> : undefined}
        testId="root-admin-activity-header"
        title="Activity"
      />
      <SectionCard padded testId="root-admin-activity-jobs" title="Jobs">
        <ActivityGrid activity={activity} />
      </SectionCard>
    </section>
  );
}
