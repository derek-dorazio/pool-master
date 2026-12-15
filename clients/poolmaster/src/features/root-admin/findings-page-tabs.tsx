import { PageTabs } from '@/features/shared/ui';
import { FINDINGS_COUNT_HINT, FINDINGS_PATH, STARTING_SOON_PATH } from './manage-navigation';
import { useSyncFindingCountsQuery } from './use-sync-findings';

/**
 * Findings' own tabs (#3308): Open, with the API's count of findings that need an action, the
 * same count the Findings menu item shows, and Starting soon.
 */
export function FindingsPageTabs({ active }: { active: 'open' | 'starting-soon' }) {
  const countsQuery = useSyncFindingCountsQuery();
  return (
    <PageTabs
      aria-label="Findings views"
      items={[
        {
          isActive: active === 'open',
          label: 'Open',
          testId: 'root-admin-findings-tab-open',
          to: FINDINGS_PATH,
          ...(countsQuery.data === undefined ? {} : { count: countsQuery.data, countHint: FINDINGS_COUNT_HINT }),
        },
        { isActive: active === 'starting-soon', label: 'Starting soon', testId: 'root-admin-findings-tab-starting-soon', to: STARTING_SOON_PATH },
      ]}
      variant="link"
    />
  );
}
