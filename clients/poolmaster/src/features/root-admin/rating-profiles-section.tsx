import { displayString } from '@poolmaster/contract/display-strings';
import { useQuery } from '@tanstack/react-query';
import { ListSection, type DataGridColumns } from '@/features/shared/ui';
import type { PlatformRatingProfileDto } from '@/lib/api';
import { describeRatingWindow, ratingProfileWords } from './rating-profile-format';
import { platformRatingProfilesRead } from './use-profiles';
import { LeagueProfileModal } from './league-profile-modal';

const COLUMNS: DataGridColumns<PlatformRatingProfileDto> = [
  {
    accessorKey: 'code',
    header: displayString('page.rootAdmin.profilesCode'),
    meta: { info: displayString('page.rootAdmin.profilesRatingCodeInfo'), type: { kind: 'text' } },
  },
  {
    id: 'shownAs',
    accessorFn: (profile) => ratingProfileWords(profile).name,
    header: displayString('page.rootAdmin.profilesShownAs'),
    meta: { info: displayString('page.rootAdmin.profilesRatingShownAsInfo'), type: { kind: 'text' } },
  },
  {
    id: 'window',
    accessorFn: describeRatingWindow,
    header: displayString('page.rootAdmin.profilesWindow'),
    meta: { info: displayString('page.rootAdmin.profilesWindowInfo'), type: { kind: 'text' } },
  },
  {
    accessorKey: 'baselineFillPercent',
    header: displayString('page.rootAdmin.profilesFill'),
    meta: { info: displayString('page.rootAdmin.profilesFillInfo'), type: { kind: 'number' } },
  },
  {
    accessorKey: 'sportLeagueCount',
    header: displayString('page.rootAdmin.profilesUsedBy'),
    meta: { info: displayString('page.rootAdmin.profilesRatingUsedByInfo'), type: { kind: 'number' } },
  },
];

/** One rating profile, look only: its numbers and the leagues naming it. */
function RatingProfileDialog({ profileId, onClose }: { profileId: string; onClose: () => void }) {
  const { data: profile } = useQuery({
    ...platformRatingProfilesRead,
    select: ({ platformRatingProfiles }) => platformRatingProfiles.find(({ id }) => id === profileId),
  });
  if (profile === undefined) return null;
  const testId = 'root-admin-rating-profile-dialog';
  const words = ratingProfileWords(profile);
  return (
    <LeagueProfileModal
      details={[
        { id: 'code', label: displayString('page.rootAdmin.profilesCode'), value: profile.code },
        { id: 'description', label: displayString('page.rootAdmin.profilesDescription'), value: profile.description },
        { id: 'shown-as', label: displayString('page.rootAdmin.profilesShownAs'), value: words.name },
        { id: 'window', label: displayString('page.rootAdmin.profilesWindow'), value: describeRatingWindow(profile) },
        { id: 'fill', label: displayString('page.rootAdmin.profilesShortHistory'), value: displayString('page.rootAdmin.profilesShortHistoryValue', { percent: profile.baselineFillPercent }) },
        { id: 'used-by', label: displayString('page.rootAdmin.profilesUsedBy'), value: profile.sportLeagueCount },
      ]}
      names={(league) => league.platformRatingProfileId === profile.id}
      onClose={onClose}
      testId={testId}
      title={words.name}
    />
  );
}

/**
 * The Profiles page's rating profiles (#2028): a row opening its view. A migration seeds them and
 * nothing edits one (#2364); a sport league picks one in its settings.
 */
export function PlatformRatingProfilesSection() {
  return (
    <ListSection
      columns={COLUMNS}
      empty={displayString('page.rootAdmin.profilesRatingNone')}
      failed={displayString('page.rootAdmin.profilesRatingFailed')}
      loading={displayString('page.rootAdmin.profilesRatingLoading')}
      read={platformRatingProfilesRead}
      row={{ dialog: (profileId, close) => <RatingProfileDialog key={profileId} onClose={close} profileId={profileId} /> }}
      rowNoun="page.shared.gridRowProfile"
      testId="root-admin-rating-profiles"
      title={displayString('page.rootAdmin.profilesRatingTitle')}
      urlKey="platformRatingProfiles"
    />
  );
}
