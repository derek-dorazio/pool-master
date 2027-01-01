import { ChampionshipCountingOrder, type ChampionshipCounting } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { useQuery } from '@tanstack/react-query';
import { ListSection, ReadOnlyDetailModal, type DataGridColumns } from '@/features/shared/ui';
import type { PlatformChampionshipProfileDto } from '@/lib/api';
import { platformChampionshipProfileWords } from './points-profile-format';
import { platformChampionshipProfilesRead } from './use-profiles';

const COLUMNS: DataGridColumns<PlatformChampionshipProfileDto> = [
  {
    accessorKey: 'code',
    header: displayString('page.rootAdmin.profilesCode'),
    meta: { info: displayString('page.rootAdmin.profilesChampionshipCodeInfo'), type: { kind: 'text' } },
  },
  {
    id: 'shownAs',
    accessorFn: (profile) => platformChampionshipProfileWords(profile).name,
    header: displayString('page.rootAdmin.profilesShownAs'),
    meta: { info: displayString('page.rootAdmin.profilesChampionshipShownAsInfo'), type: { kind: 'text' } },
  },
  {
    accessorKey: 'counting',
    header: displayString('page.rootAdmin.profilesCounts'),
    meta: {
      info: displayString('page.rootAdmin.profilesCountsInfo'),
      type: { kind: 'enum', order: ChampionshipCountingOrder, label: (counting) => enumLabel('ChampionshipCounting', counting as ChampionshipCounting) },
    },
  },
];

/** One championship profile, look only. */
function ChampionshipProfileDialog({ profileId, onClose }: { profileId: string; onClose: () => void }) {
  const { data: profile } = useQuery({
    ...platformChampionshipProfilesRead,
    select: ({ platformChampionshipProfiles }) => platformChampionshipProfiles.find(({ id }) => id === profileId),
  });
  if (profile === undefined) return null;
  const words = platformChampionshipProfileWords(profile);
  return (
    <ReadOnlyDetailModal
      details={[
        { id: 'code', label: displayString('page.rootAdmin.profilesCode'), value: profile.code },
        { id: 'shown-line', label: displayString('page.rootAdmin.profilesShownLine'), value: words.description ?? displayString('page.rootAdmin.profilesNotWritten') },
        { id: 'counting', label: displayString('page.rootAdmin.profilesCounts'), value: enumLabel('ChampionshipCounting', profile.counting) },
      ]}
      onCancel={onClose}
      onOpenChange={onClose}
      open
      testId="root-admin-championship-profile-dialog"
      title={words.name}
    />
  );
}

/**
 * The Profiles page's championship profiles (#2483): a row opening its view. A migration seeds them
 * and nothing edits one (#2364); a commissioner picks one in Championship settings.
 */
export function PlatformChampionshipProfilesSection() {
  return (
    <ListSection
      columns={COLUMNS}
      empty={displayString('page.rootAdmin.profilesChampionshipNone')}
      failed={displayString('page.rootAdmin.profilesChampionshipFailed')}
      loading={displayString('page.rootAdmin.profilesChampionshipLoading')}
      read={platformChampionshipProfilesRead}
      row={{ dialog: (profileId, close) => <ChampionshipProfileDialog key={profileId} onClose={close} profileId={profileId} /> }}
      rowNoun="page.shared.gridRowProfile"
      testId="root-admin-championship-profiles"
      title={displayString('page.rootAdmin.profilesChampionshipTitle')}
      urlKey="platformChampionshipProfiles"
    />
  );
}
