import { displayString } from '@poolmaster/contract/display-strings';
import { useQuery } from '@tanstack/react-query';
import { ListSection, type DataGridColumns } from '@/features/shared/ui';
import type { PlatformScoringProfileDto } from '@/lib/api';
import { describeWeights, scoringProfileWords } from './scoring-profile-format';
import { platformScoringProfilesRead } from './use-profiles';
import { LeagueProfileModal } from './league-profile-modal';

const COLUMNS: DataGridColumns<PlatformScoringProfileDto> = [
  {
    accessorKey: 'code',
    header: displayString('page.rootAdmin.profilesCode'),
    meta: { info: displayString('page.rootAdmin.profilesScoringCodeInfo'), type: { kind: 'text' } },
  },
  {
    id: 'shownAs',
    accessorFn: (profile) => scoringProfileWords(profile).name,
    header: displayString('page.rootAdmin.profilesShownAs'),
    meta: { info: displayString('page.rootAdmin.profilesScoringShownAsInfo'), type: { kind: 'text' } },
  },
  {
    id: 'weights',
    accessorFn: (profile) => describeWeights(profile.weights),
    header: displayString('page.rootAdmin.profilesScores'),
    meta: { info: displayString('page.rootAdmin.profilesScoresInfo'), type: { kind: 'text' } },
  },
  {
    accessorKey: 'sportLeagueCount',
    header: displayString('page.rootAdmin.profilesUsedBy'),
    meta: { info: displayString('page.rootAdmin.profilesScoringUsedByInfo'), type: { kind: 'number' } },
  },
];

/** One scoring profile, look only. A link to a profile that is gone opens nothing. */
function ScoringProfileDialog({ profileId, onClose }: { profileId: string; onClose: () => void }) {
  const { data: profile } = useQuery({
    ...platformScoringProfilesRead,
    select: ({ platformScoringProfiles }) => platformScoringProfiles.find(({ id }) => id === profileId),
  });
  if (profile === undefined) return null;
  const testId = 'root-admin-scoring-profile-dialog';
  const words = scoringProfileWords(profile);
  return (
    <LeagueProfileModal
      details={[
        { id: 'code', label: displayString('page.rootAdmin.profilesCode'), value: profile.code },
        { id: 'description', label: displayString('page.rootAdmin.profilesDescription'), value: profile.description },
        { id: 'shown-as', label: displayString('page.rootAdmin.profilesShownAs'), value: words.name },
        { id: 'shown-line', label: displayString('page.rootAdmin.profilesShownLine'), value: words.description ?? displayString('page.rootAdmin.profilesNotWritten') },
        { id: 'weights', label: displayString('page.rootAdmin.profilesScores'), value: describeWeights(profile.weights) },
        { id: 'used-by', label: displayString('page.rootAdmin.profilesUsedBy'), value: profile.sportLeagueCount },
      ]}
      names={(league) => league.platformScoringProfileId === profile.id}
      onClose={onClose}
      testId={testId}
      title={words.name}
    />
  );
}

/**
 * The Profiles page's scoring profiles (#2027): a row opening its view. A migration seeds them and
 * nothing here edits them; a sport league picks one in its settings.
 */
export function PlatformScoringProfilesSection() {
  return (
    <ListSection
      columns={COLUMNS}
      empty={displayString('page.rootAdmin.profilesScoringNone')}
      failed={displayString('page.rootAdmin.profilesScoringFailed')}
      loading={displayString('page.rootAdmin.profilesScoringLoading')}
      read={platformScoringProfilesRead}
      row={{ dialog: (profileId, close) => <ScoringProfileDialog key={profileId} onClose={close} profileId={profileId} /> }}
      rowNoun="page.shared.gridRowProfile"
      testId="root-admin-scoring-profiles"
      title={displayString('page.rootAdmin.profilesScoringTitle')}
      urlKey="platformScoringProfiles"
    />
  );
}
