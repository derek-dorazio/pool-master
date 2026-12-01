import { PageHeader } from '@/features/shared/ui';
import { PlatformPricingProfilesSection } from './pricing-profiles-section';
import { PlatformRatingProfilesSection } from './rating-profiles-section';
import { PlatformScoringProfilesSection } from './scoring-profiles-section';
import { SportsPageTabs } from './sports-page-tabs';
import { PlatformTierProfilesSection } from './tier-profiles-section';

/**
 * /manage/sports/profiles (#1849): the platform's tier and pricing profiles, each defined once;
 * every sport league names one of each; and its scoring profiles (#2027), seeded by migration, of
 * which a league names one or none, and its rating profiles (#2028), seeded by migration with
 * numbers the root admin edits, of which a league names one or none. Root admin, desktop only.
 */
export function RootAdminProfilesPage() {
  return (
    <section className="space-y-6" data-testid="root-admin-profiles-page">
      <PageHeader tabs={<SportsPageTabs active="profiles" />} testId="root-admin-profiles-header" title="Sports" />
      <PlatformTierProfilesSection />
      <PlatformPricingProfilesSection />
      <PlatformScoringProfilesSection />
      <PlatformRatingProfilesSection />
    </section>
  );
}
