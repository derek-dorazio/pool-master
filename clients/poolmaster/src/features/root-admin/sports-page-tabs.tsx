import { PageTabs } from '@/features/shared/ui';
import { CHAMPIONSHIP_YEARS_PATH, PROFILES_PATH, SPORTS_PATH, UPCOMING_STARTS_PATH } from './manage-navigation';

/** The Sports page's own tabs (the Sports page spec): Sport leagues · Profiles · Championship years · Upcoming starts. */
export function SportsPageTabs({ active }: { active: 'leagues' | 'profiles' | 'championship-years' | 'upcoming-starts' }) {
  return (
    <PageTabs
      aria-label="Sports views"
      items={[
        { isActive: active === 'leagues', label: 'Sport leagues', testId: 'root-admin-sports-tab-leagues', to: SPORTS_PATH },
        { isActive: active === 'profiles', label: 'Profiles', testId: 'root-admin-sports-tab-profiles', to: PROFILES_PATH },
        { isActive: active === 'championship-years', label: 'Championship years', testId: 'root-admin-sports-tab-championship-years', to: CHAMPIONSHIP_YEARS_PATH },
        { isActive: active === 'upcoming-starts', label: 'Upcoming starts', testId: 'root-admin-sports-tab-upcoming-starts', to: UPCOMING_STARTS_PATH },
      ]}
      variant="link"
    />
  );
}
