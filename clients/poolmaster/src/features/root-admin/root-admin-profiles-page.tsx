import { displayString } from '@poolmaster/contract/display-strings';
import { HelpTip, Page } from '@/features/shared/ui';
import { PlatformChampionshipProfilesSection } from './championship-profiles-section';
import { PlatformPointsProfilesSection } from './points-profiles-section';
import { PlatformRatingProfilesSection } from './rating-profiles-section';
import { PlatformScoringProfilesSection } from './scoring-profiles-section';
import { PlatformTierProfilesSection } from './tier-profiles-section';

/**
 * /manage/sports/profiles (#1849): the platform's tier profiles, each defined once;
 * every sport league names one; and its scoring profiles (#2027), seeded by migration, of
 * which a league names one or none, and its rating profiles (#2028), seeded by migration with
 * numbers the root admin edits, of which a league names one or none; and the points and
 * championship profiles (#2483), seeded by migration, which a league picks for its championship.
 * Pricing profiles are fixed in code (#4427) and not listed; a league's settings pick one.
 * Root admin, desktop only.
 */
export function RootAdminProfilesPage() {
  return (
    <Page
      header={{
        title: displayString('page.rootAdmin.profilesTitle'),
        titleAside: (
          <HelpTip label={displayString('page.rootAdmin.profilesHelpLabel')} testId="root-admin-profiles-help">
            {displayString('page.rootAdmin.profilesHelp')}
          </HelpTip>
        ),
      }}
      testId="root-admin-profiles-page"
    >
      <PlatformTierProfilesSection />
      <PlatformScoringProfilesSection />
      <PlatformRatingProfilesSection />
      <PlatformPointsProfilesSection />
      <PlatformChampionshipProfilesSection />
    </Page>
  );
}
