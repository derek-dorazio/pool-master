import { PlatformChampionshipProfilesSection } from './championship-profiles-section';
import { PlatformPointsProfilesSection } from './points-profiles-section';
import { PlatformPricingProfilesSection } from './pricing-profiles-section';
import { PlatformRatingProfilesSection } from './rating-profiles-section';
import { PlatformScoringProfilesSection } from './scoring-profiles-section';
import { SportsPageTabs } from './sports-page-tabs';
import { PlatformTierProfilesSection } from './tier-profiles-section';
import { ManagePageHeader } from './manage-page-header';

/**
 * /manage/sports/profiles (#1849): the platform's tier and pricing profiles, each defined once;
 * every sport league names one of each; and its scoring profiles (#2027), seeded by migration, of
 * which a league names one or none, and its rating profiles (#2028), seeded by migration with
 * numbers the root admin edits, of which a league names one or none; and the points and
 * championship profiles (#2483), seeded by migration, which a league picks for its championship.
 * Root admin, desktop only.
 */
export function RootAdminProfilesPage() {
  return (
    <section className="space-y-6" data-testid="root-admin-profiles-page">
      <ManagePageHeader
        help="Platform profiles: each settings family is defined once here, and every sport league picks one. A change to a profile reaches every league that names it."
        helpLabel="About profiles"
        tabs={<SportsPageTabs active="profiles" />}
        testId="root-admin-profiles-header"
        title="Profiles"
      />
      <PlatformTierProfilesSection />
      <PlatformPricingProfilesSection />
      <PlatformScoringProfilesSection />
      <PlatformRatingProfilesSection />
      <PlatformPointsProfilesSection />
      <PlatformChampionshipProfilesSection />
    </section>
  );
}
