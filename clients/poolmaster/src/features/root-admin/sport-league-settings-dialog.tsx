import { displayString, enumLabel, profileWords } from '@poolmaster/contract/display-strings';
import { zUpdateSportLeagueRequest } from '@poolmaster/contract/sdk/schemas';
import { FormDialog } from '@/features/shared/ui';
import {
  getSportLeagueSettingsOptions,
  listPlatformRatingProfilesOptions,
  listPlatformScoringProfilesOptions,
  listPlatformTierProfilesOptions,
  listPricingProfilesOptions,
} from '@/lib/api';
import { ratingProfileWords } from './rating-profile-format';
import { scoringProfileWords } from './scoring-profile-format';
import { saveSportLeagueSettingsWrite } from './sport-league-writes';

// The API reads an absent value as "leave it as it is"; a league always has these three, so the form requires them.
const settingsSchema = zUpdateSportLeagueRequest
  .pick({ isActive: true, autoReleaseDaysBeforeStart: true, platformTierProfileId: true, pricingProfile: true, platformScoringProfileId: true, platformRatingProfileId: true })
  .required({ isActive: true, platformTierProfileId: true, pricingProfile: true });

/**
 * A sport league's settings (the ⚙ beside its name on the Sports page, and on its own page), in
 * one form. Only changed values are sent, so a save is never refused for a profile it leaves
 * alone. Its syncs' providers are chosen on its Syncs card (#3288).
 */
export function SportLeagueSettingsDialog({ onClose, sportLeague: { id, name } }: { onClose: () => void; sportLeague: { id: string; name: string } }) {
  const path = { sportLeagueId: id };
  return (
    <FormDialog
      failed={displayString('page.rootAdmin.leagueSettingsFailed')}
      fields={(field, { pricing, rating, scoring, settings: { sportLeague }, tier }) => [
        field.yesNo('isActive', { label: displayString('page.rootAdmin.leagueSettingsOn') }),
        field.number('autoReleaseDaysBeforeStart', {
          label: displayString('page.rootAdmin.leagueSettingsAutoRelease'),
          helperText: displayString('page.rootAdmin.leagueSettingsAutoReleaseBlank'),
          min: sportLeague.autoReleaseDaysRange.min,
          max: sportLeague.autoReleaseDaysRange.max,
        }),
        field.select('platformTierProfileId', {
          label: displayString('page.rootAdmin.leagueSettingsTierProfile'),
          options: tier.platformTierProfiles.map((profile) => ({ value: profile.id, label: profileWords('tierProfile', profile).name })),
        }),
        field.select('pricingProfile', {
          label: displayString('page.rootAdmin.leagueSettingsPricingProfile'),
          options: pricing.pricingProfiles.map(({ code }) => ({ value: code, label: enumLabel('PricingProfile', code) })),
        }),
        field.select('platformScoringProfileId', {
          label: displayString('page.rootAdmin.leagueSettingsScoringProfile'),
          options: scoring.platformScoringProfiles.map((profile) => ({ value: profile.id, label: scoringProfileWords(profile).name })),
        }),
        field.select('platformRatingProfileId', {
          label: displayString('page.rootAdmin.leagueSettingsRatingProfile'),
          options: rating.platformRatingProfiles.map((profile) => ({ value: profile.id, label: ratingProfileWords(profile).name })),
        }),
      ]}
      onClose={onClose}
      open
      reads={{
        settings: getSportLeagueSettingsOptions({ path }),
        tier: listPlatformTierProfilesOptions(),
        pricing: listPricingProfilesOptions(),
        scoring: listPlatformScoringProfilesOptions(),
        rating: listPlatformRatingProfilesOptions(),
      }}
      // A box or choice left empty comes through as absent or null: either is "none".
      request={({ autoReleaseDaysBeforeStart = null, isActive, platformRatingProfileId = null, platformScoringProfileId = null, platformTierProfileId, pricingProfile }, { settings: { sportLeague } }) => ({
        path,
        body: {
          ...(isActive !== sportLeague.isActive && { isActive }),
          ...(autoReleaseDaysBeforeStart !== sportLeague.autoReleaseDaysBeforeStart && { autoReleaseDaysBeforeStart }),
          ...(platformTierProfileId !== sportLeague.platformTierProfileId && { platformTierProfileId }),
          ...(pricingProfile !== sportLeague.pricingProfile && { pricingProfile }),
          ...(platformScoringProfileId !== sportLeague.platformScoringProfileId && { platformScoringProfileId }),
          ...(platformRatingProfileId !== sportLeague.platformRatingProfileId && { platformRatingProfileId }),
        },
      })}
      schema={settingsSchema}
      testId="root-admin-sport-league-settings"
      title={displayString('page.rootAdmin.leagueSettingsTitle', { league: name })}
      values={({ settings: { sportLeague } }) => ({
        isActive: sportLeague.isActive,
        autoReleaseDaysBeforeStart: sportLeague.autoReleaseDaysBeforeStart ?? '',
        platformTierProfileId: sportLeague.platformTierProfileId,
        pricingProfile: sportLeague.pricingProfile,
        platformScoringProfileId: sportLeague.platformScoringProfileId ?? '',
        platformRatingProfileId: sportLeague.platformRatingProfileId ?? '',
      })}
      write={saveSportLeagueSettingsWrite}
    />
  );
}
