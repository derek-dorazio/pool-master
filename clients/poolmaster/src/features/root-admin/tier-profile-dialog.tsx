import { assertNever, TierProfileType } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { useQuery } from '@tanstack/react-query';
import type { PlatformTierProfileDto } from '@/lib/api';
import { profileWordsFacts } from './profile-words';
import { describeLastTier, describeRanges, describeSources } from './tier-profile-format';
import { platformTierProfilesRead } from './use-profiles';
import { LeagueProfileModal } from './league-profile-modal';

/** What the profile's layout says: its ranges, or its tier count, size and last tier. */
function layoutFacts(profile: PlatformTierProfileDto) {
  switch (profile.type) {
    case TierProfileType.RANGES:
      return [{ id: 'ranges', label: displayString('page.rootAdmin.profilesRanges'), value: describeRanges(profile.ranges) }];
    case TierProfileType.EQUAL_GROUPS:
      return [
        { id: 'tiers', label: displayString('page.rootAdmin.profilesTiers'), value: profile.tierCount },
        { id: 'per-tier', label: displayString('page.rootAdmin.profilesPerTier'), value: profile.tierSize },
        { id: 'last-tier', label: displayString('page.rootAdmin.profilesLastTier'), value: describeLastTier(profile) },
      ];
    default:
      return assertNever(profile);
  }
}

/**
 * One tier profile, look only: a profile once made is never edited (#2364). The list's own read
 * answers every profile with all this shows; a link to a profile that is gone opens nothing.
 */
export function TierProfileDialog({ profileId, onClose }: { profileId: string; onClose: () => void }) {
  const { data: profile } = useQuery({
    ...platformTierProfilesRead,
    select: ({ platformTierProfiles }) => platformTierProfiles.find(({ id }) => id === profileId),
  });
  if (profile === undefined) return null;
  const testId = 'root-admin-tier-profile-dialog';
  return (
    <LeagueProfileModal
      details={[
        ...profileWordsFacts('tierProfile', profile),
        { id: 'sources', label: displayString('page.rootAdmin.profilesOrderBy'), value: describeSources(profile.sources) },
        { id: 'type', label: displayString('page.rootAdmin.profilesTiersBy'), value: enumLabel('TierProfileType', profile.type) },
        ...layoutFacts(profile),
        { id: 'used-by', label: displayString('page.rootAdmin.profilesUsedBy'), value: profile.sportLeagueCount },
      ]}
      names={(league) => league.platformTierProfileId === profile.id}
      onClose={onClose}
      testId={testId}
      title={profile.name}
    />
  );
}
