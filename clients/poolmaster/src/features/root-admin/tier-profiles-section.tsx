import { TierProfileTypeOrder, type TierProfileType } from '@poolmaster/contract';
import { displayString, enumLabel, profileWords } from '@poolmaster/contract/display-strings';
import { actionOf, ListSection, type DataGridColumns } from '@/features/shared/ui';
import { deletePlatformTierProfileMutation, type PlatformTierProfileDto } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { NewTierProfileDialog } from './new-tier-profile-dialog';
import { TierProfileDialog } from './tier-profile-dialog';
import { describeSources, describeTierLayout } from './tier-profile-format';
import { platformTierProfilesRead, tierProfileReads } from './use-profiles';

// The server refuses a profile any sport league names, and that reason shows in the question.
const deleteTierProfileWrite = apiWrite(deletePlatformTierProfileMutation, {
  invalidates: () => tierProfileReads(),
  saved: (_answer, _request, shown: { name: string }) => ({ title: displayString('page.rootAdmin.profilesDeleted', { name: shown.name }), tone: 'success' }),
  refused: { fallback: displayString('page.rootAdmin.profilesTierNotDeleted') },
  asks: {
    title: (_request, shown) => displayString('page.rootAdmin.profilesDeleteTitle', { name: shown.name }),
    confirmLabel: displayString('page.shared.buttonDelete'),
    tone: 'danger',
  },
  log: { feature: 'root-admin-profiles', action: 'tier-profile.delete' },
});

const COLUMNS: DataGridColumns<PlatformTierProfileDto> = [
  {
    accessorKey: 'code',
    header: displayString('page.rootAdmin.profilesCode'),
    meta: { info: displayString('page.rootAdmin.profilesTierCodeInfo'), type: { kind: 'text' } },
  },
  {
    accessorKey: 'name',
    header: displayString('page.rootAdmin.profilesName'),
    meta: { info: displayString('page.rootAdmin.profilesTierNameInfo'), type: { kind: 'text' } },
  },
  {
    id: 'shownAs',
    accessorFn: (profile) => profileWords('tierProfile', profile).name,
    header: displayString('page.rootAdmin.profilesShownAs'),
    meta: { info: displayString('page.rootAdmin.profilesTierShownAsInfo'), type: { kind: 'text' } },
  },
  {
    id: 'sources',
    accessorFn: (profile) => describeSources(profile.sources),
    header: displayString('page.rootAdmin.profilesOrderBy'),
    meta: { info: displayString('page.rootAdmin.profilesOrderByInfo'), type: { kind: 'text' } },
  },
  {
    accessorKey: 'type',
    header: displayString('page.rootAdmin.profilesTiersBy'),
    meta: {
      info: displayString('page.rootAdmin.profilesTiersByInfo'),
      type: { kind: 'enum', order: TierProfileTypeOrder, label: (type) => enumLabel('TierProfileType', type as TierProfileType) },
    },
  },
  {
    id: 'layout',
    accessorFn: describeTierLayout,
    header: displayString('page.rootAdmin.profilesLayout'),
    meta: { info: displayString('page.rootAdmin.profilesLayoutInfo'), type: { kind: 'text' } },
  },
  {
    accessorKey: 'sportLeagueCount',
    header: displayString('page.rootAdmin.profilesUsedBy'),
    meta: { info: displayString('page.rootAdmin.profilesTierUsedByInfo'), type: { kind: 'number' } },
  },
];

/**
 * The Profiles page's tier profiles (#1849): a row opening its view (a profile is never edited,
 * #2364), Create for another, and Delete in each row's menu.
 */
export function PlatformTierProfilesSection() {
  return (
    <ListSection
      columns={COLUMNS}
      create={{ label: displayString('page.rootAdmin.profilesNewTier'), dialog: (close) => <NewTierProfileDialog onClose={close} /> }}
      empty={displayString('page.rootAdmin.profilesTierNone')}
      failed={displayString('page.rootAdmin.profilesTierFailed')}
      loading={displayString('page.rootAdmin.profilesTierLoading')}
      read={platformTierProfilesRead}
      row={{ dialog: (profileId, close) => <TierProfileDialog key={profileId} onClose={close} profileId={profileId} /> }}
      rowActions={(profile) => [actionOf.delete({
        action: { write: deleteTierProfileWrite, request: { path: { profileId: profile.id } }, shown: { name: profile.name } },
        testId: `root-admin-tier-profiles-delete-${profile.id}`,
      })]}
      rowName={(profile) => profile.name}
      rowNoun="page.shared.gridRowProfile"
      testId="root-admin-tier-profiles"
      title={displayString('page.rootAdmin.profilesTierTitle')}
      urlKey="platformTierProfiles"
    />
  );
}
