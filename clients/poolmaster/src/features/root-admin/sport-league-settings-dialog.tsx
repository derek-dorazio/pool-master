import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import type { SportLeagueSettingsDto } from '@/lib/api';
import {
  DetailEditModal,
  ErrorState,
  FormField,
  Input,
  LoadingState,
  ReadOnlyDetailModal,
  Select,
  showToast,
  type Fact,
} from '@/features/shared/ui';
import { errorDetailsOf } from '@poolmaster/contract/error-details';
import { displayString, profileWords } from '@poolmaster/contract/display-strings';
import { extractErrorMessage, hasErrorCode, errorAnswerOf } from '@/lib/errors';
import { ratingProfileWords } from './rating-profile-format';
import { scoringProfileWords } from './scoring-profile-format';
import { usePlatformPricingProfilesQuery, usePlatformRatingProfilesQuery, usePlatformScoringProfilesQuery, usePlatformTierProfilesQuery } from './use-profiles';
import { useSportLeagueSettingsQuery } from './use-sport-league-settings';
import { StrandedClutchCardsRefusal } from './stranded-clutch-cards';
import { useUpdateSportLeague } from './use-update-sport-league';

/** The form's rules; the automatic release window's bounds are the API's (`autoReleaseDaysRange`). */
function settingsSchemaFor({ min, max }: SportLeagueSettingsDto['autoReleaseDaysRange']) {
  return z.object({
    isActive: z.enum(['on', 'off']),
    /** Days before an event's next slot starts its automatic release begins; empty is off. */
    autoReleaseDays: z.string().refine(
      (value) => value === '' || (/^\d+$/.test(value) && Number(value) >= min && Number(value) <= max),
      `Enter ${String(min)} to ${String(max)} days, or leave it empty for no automatic release`,
    ),
    platformTierProfileId: z.string().min(1),
    platformPricingProfileId: z.string().min(1),
    /** The scoring profile its players' games are scored by; empty is none. */
    platformScoringProfileId: z.string(),
    /** The rating profile its players are rated by; empty is none. */
    platformRatingProfileId: z.string(),
  });
}

type SettingsValues = z.infer<ReturnType<typeof settingsSchemaFor>>;

function valuesOf(sportLeague: SportLeagueSettingsDto): SettingsValues {
  return {
    isActive: sportLeague.isActive ? 'on' : 'off',
    autoReleaseDays: sportLeague.autoReleaseDaysBeforeStart === null ? '' : String(sportLeague.autoReleaseDaysBeforeStart),
    platformTierProfileId: sportLeague.platformTierProfileId,
    platformPricingProfileId: sportLeague.platformPricingProfileId,
    platformScoringProfileId: sportLeague.platformScoringProfileId ?? '',
    platformRatingProfileId: sportLeague.platformRatingProfileId ?? '',
  };
}

function autoReleaseText(days: number | null): string {
  if (days === null) return 'Off';
  return days === 1 ? '1 day before start' : `${String(days)} days before start`;
}

/**
 * A sport league's settings (the ⚙ beside its name on the Sports page, and on its own page): what
 * each is now, then Edit for a form of all of them with one Save (rules/ux-rules.md §12 item 14).
 * Only changed values are sent. Its syncs' providers are chosen on its Syncs card (#3288).
 */
export function SportLeagueSettingsDialog({ onClose, sportLeagueId }: { onClose: () => void; sportLeagueId: string }) {
  const sportLeagueQuery = useSportLeagueSettingsQuery(sportLeagueId);
  const testId = 'root-admin-sport-league-settings';

  if (sportLeagueQuery.data) {
    return <LoadedSettingsDialog onClose={onClose} sportLeague={sportLeagueQuery.data} />;
  }
  return (
    <ReadOnlyDetailModal
      detailContent={sportLeagueQuery.isError ? (
        <ErrorState
          body={extractErrorMessage(sportLeagueQuery.error, { fallback: 'We could not load this sport league right now.' })}
          onRetry={() => void sportLeagueQuery.refetch()}
          size="plain"
        />
      ) : <LoadingState body="Loading sport league..." size="plain" />}
      onCancel={onClose}
      onOpenChange={(open) => (open ? undefined : onClose())}
      open
      size="sm"
      testId={testId}
      title="Sport league settings"
    />
  );
}

function LoadedSettingsDialog({ onClose, sportLeague }: { onClose: () => void; sportLeague: SportLeagueSettingsDto }) {
  const [mode, setMode] = useState<'view' | 'edit'>('view');
  const platformTierProfilesQuery = usePlatformTierProfilesQuery();
  const platformPricingProfilesQuery = usePlatformPricingProfilesQuery();
  const platformScoringProfilesQuery = usePlatformScoringProfilesQuery();
  const platformRatingProfilesQuery = usePlatformRatingProfilesQuery();
  const current = valuesOf(sportLeague);

  const form = useForm<SettingsValues>({
    resolver: zodResolver(settingsSchemaFor(sportLeague.autoReleaseDaysRange)),
    defaultValues: current,
    mode: 'onChange',
  });

  const updateMutation = useUpdateSportLeague({
    failedAction: 'sportLeague.settings.failed',
    onSuccess: () => {
      showToast({ title: `Saved ${sportLeague.name}'s settings`, tone: 'success' });
      // The saved values are the new baseline, so Edit again with no change leaves Save off.
      form.reset(form.getValues());
      setMode('view');
    },
    refusedMessage: 'Sport league settings were refused',
    sportLeagueId: sportLeague.id,
    toBody: (values: SettingsValues) => ({
      ...(values.isActive !== current.isActive && { isActive: values.isActive === 'on' }),
      ...(values.autoReleaseDays !== current.autoReleaseDays && {
        autoReleaseDaysBeforeStart: values.autoReleaseDays === '' ? null : Number(values.autoReleaseDays),
      }),
      ...(values.platformTierProfileId !== current.platformTierProfileId && { platformTierProfileId: values.platformTierProfileId }),
      ...(values.platformPricingProfileId !== current.platformPricingProfileId && { platformPricingProfileId: values.platformPricingProfileId }),
      ...(values.platformScoringProfileId !== current.platformScoringProfileId && {
        platformScoringProfileId: values.platformScoringProfileId === '' ? null : values.platformScoringProfileId,
      }),
      ...(values.platformRatingProfileId !== current.platformRatingProfileId && {
        platformRatingProfileId: values.platformRatingProfileId === '' ? null : values.platformRatingProfileId,
      }),
    }),
  });

  // poolmaster-allow-list-lookup: profiles are platform reference data, a handful of rows
  const platformTierProfile = platformTierProfilesQuery.data?.find((profile) => profile.id === sportLeague.platformTierProfileId);
  const platformTierProfileName = platformTierProfile ? profileWords('tierProfile', platformTierProfile).name : '…';
  // poolmaster-allow-list-lookup: profiles are platform reference data, a handful of rows
  const platformPricingProfile = platformPricingProfilesQuery.data?.find((profile) => profile.id === sportLeague.platformPricingProfileId);
  const platformPricingProfileName = platformPricingProfile ? profileWords('pricingProfile', platformPricingProfile).name : '…';
  // poolmaster-allow-list-lookup: profiles are platform reference data, a handful of rows
  const platformScoringProfile = platformScoringProfilesQuery.data?.find((profile) => profile.id === sportLeague.platformScoringProfileId);
  const platformScoringProfileName = sportLeague.platformScoringProfileId === null
    ? 'None'
    : platformScoringProfile ? scoringProfileWords(platformScoringProfile).name : '…';
  const platformRatingProfiles = platformRatingProfilesQuery.data?.platformRatingProfiles ?? [];
  // poolmaster-allow-list-lookup: profiles are platform reference data, a handful of rows
  const platformRatingProfile = platformRatingProfiles.find((profile) => profile.id === sportLeague.platformRatingProfileId);
  const platformRatingProfileName = sportLeague.platformRatingProfileId === null
    ? 'None'
    : platformRatingProfile ? ratingProfileWords(platformRatingProfile).name : '…';

  const facts: Fact[] = [
    { id: 'status', label: 'Status', value: sportLeague.isActive ? 'On' : 'Off', testId: 'root-admin-sport-league-settings-status' },
    { id: 'autoRelease', label: 'Auto release', value: autoReleaseText(sportLeague.autoReleaseDaysBeforeStart), testId: 'root-admin-sport-league-settings-auto-release' },
    { id: 'platformTierProfile', label: 'Tier profile', value: platformTierProfileName, testId: 'root-admin-sport-league-settings-tier-profile' },
    { id: 'platformPricingProfile', label: 'Pricing profile', value: platformPricingProfileName, testId: 'root-admin-sport-league-settings-pricing-profile' },
    { id: 'platformScoringProfile', label: 'Scoring profile', value: platformScoringProfileName, testId: 'root-admin-sport-league-settings-scoring-profile' },
    { id: 'platformRatingProfile', label: 'Rating profile', value: platformRatingProfileName, testId: 'root-admin-sport-league-settings-rating-profile' },
  ];

  // The league's two profiles must start with the same source (#2160): the refusal shows under the
  // pricing profile, the second of the pair, rather than above the form.
  const profilesDisagree = hasErrorCode(updateMutation.error, 'PROFILE_FIRST_SOURCES_DIFFER');
  // A tier profile that leaves a playoff tier short (#4367) is refused under the tier profile, by the tier the API names.
  const smallTier = errorDetailsOf('PLATFORM_TIER_PROFILE_TIER_TOO_SMALL', errorAnswerOf(updateMutation.error));

  const cancelEdit = () => {
    form.reset(current);
    updateMutation.reset();
    setMode('view');
  };

  return (
    <DetailEditModal
      editLabel="Change status and profiles"
      canSave={form.formState.isValid && form.formState.isDirty}
      error={profilesDisagree || smallTier !== undefined ? null : updateMutation.error}
      errorFallback="We could not save these settings."
      facts={facts}
      isPending={updateMutation.isPending}
      mode={mode}
      onCancel={onClose}
      onCancelEdit={cancelEdit}
      onEdit={() => setMode('edit')}
      onOpenChange={(open) => (open ? undefined : onClose())}
      onSave={() => void form.handleSubmit((values) => updateMutation.mutate(values))()}
      open
      pendingLabel="Saving..."
      saveLabel="Save settings"
      testId="root-admin-sport-league-settings"
      title={mode === 'view' ? `${sportLeague.name} settings` : `${sportLeague.name} settings · Edit`}
    >
      <div className="grid gap-4">
        <FormField label="Status">
          <Select data-testid="root-admin-sport-league-settings-status-input" {...form.register('isActive')}>
            <option value="on">On</option>
            <option value="off">Off</option>
          </Select>
        </FormField>
        <FormField error={form.formState.errors.autoReleaseDays?.message} label="Auto release, days before start">
          <Input
            data-testid="root-admin-sport-league-settings-auto-release-input"
            inputMode="numeric"
            placeholder="Off"
            {...form.register('autoReleaseDays')}
          />
        </FormField>
        <FormField
          error={smallTier && displayString('word.playoffTierTooSmall', { tierNumber: smallTier.tierNumber, count: smallTier.teamCount, minTeamCount: smallTier.minTeamCount })}
          label="Tier profile"
        >
          <Select data-testid="root-admin-sport-league-settings-tier-profile-input" {...form.register('platformTierProfileId')}>
            {(platformTierProfilesQuery.data ?? []).length === 0
              ? <option value={current.platformTierProfileId}>{platformTierProfileName}</option>
              : null}
            {(platformTierProfilesQuery.data ?? []).map((profile) => (
              <option key={profile.id} value={profile.id}>{profileWords('tierProfile', profile).name}</option>
            ))}
          </Select>
        </FormField>
        <FormField error={profilesDisagree ? displayString('error.PROFILE_FIRST_SOURCES_DIFFER') : undefined} label="Pricing profile">
          <Select data-testid="root-admin-sport-league-settings-pricing-profile-input" {...form.register('platformPricingProfileId')}>
            {(platformPricingProfilesQuery.data ?? []).length === 0
              ? <option value={current.platformPricingProfileId}>{platformPricingProfileName}</option>
              : null}
            {(platformPricingProfilesQuery.data ?? []).map((profile) => (
              <option key={profile.id} value={profile.id}>{profileWords('pricingProfile', profile).name}</option>
            ))}
          </Select>
        </FormField>
        <FormField label="Scoring profile">
          <Select data-testid="root-admin-sport-league-settings-scoring-profile-input" {...form.register('platformScoringProfileId')}>
            <option value="">None</option>
            {current.platformScoringProfileId !== '' && (platformScoringProfilesQuery.data ?? []).length === 0
              ? <option value={current.platformScoringProfileId}>{platformScoringProfileName}</option>
              : null}
            {(platformScoringProfilesQuery.data ?? []).map((profile) => (
              <option key={profile.id} value={profile.id}>{scoringProfileWords(profile).name}</option>
            ))}
          </Select>
        </FormField>
        <FormField label="Rating profile">
          <Select data-testid="root-admin-sport-league-settings-rating-profile-input" {...form.register('platformRatingProfileId')}>
            <option value="">None</option>
            {current.platformRatingProfileId !== '' && platformRatingProfiles.length === 0
              ? <option value={current.platformRatingProfileId}>{platformRatingProfileName}</option>
              : null}
            {platformRatingProfiles.map((profile) => (
              <option key={profile.id} value={profile.id}>{ratingProfileWords(profile).name}</option>
            ))}
          </Select>
        </FormField>
        <StrandedClutchCardsRefusal error={updateMutation.error} testId="root-admin-sport-league-settings-clutch-cards" />
      </div>
    </DetailEditModal>
  );
}
