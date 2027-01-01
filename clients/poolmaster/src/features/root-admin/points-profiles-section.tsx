import { PointsProfileKindOrder, type PointsProfileKind } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { useQuery } from '@tanstack/react-query';
import { previewRows } from '@/features/championships/cup-settings-view';
import { FactList, ListSection, ReadOnlyDetailModal, type DataGridColumns } from '@/features/shared/ui';
import type { PlatformPointsProfileDto } from '@/lib/api';
import { platformPointsProfileWords } from './points-profile-format';
import { platformPointsProfilesRead } from './use-profiles';

const COLUMNS: DataGridColumns<PlatformPointsProfileDto> = [
  {
    accessorKey: 'code',
    header: displayString('page.rootAdmin.profilesCode'),
    meta: { info: displayString('page.rootAdmin.profilesPointsCodeInfo'), type: { kind: 'text' } },
  },
  {
    id: 'shownAs',
    accessorFn: (profile) => platformPointsProfileWords(profile).name,
    header: displayString('page.rootAdmin.profilesShownAs'),
    meta: { info: displayString('page.rootAdmin.profilesChampionshipShownAsInfo'), type: { kind: 'text' } },
  },
  {
    accessorKey: 'kind',
    header: displayString('page.rootAdmin.profilesKind'),
    meta: {
      info: displayString('page.rootAdmin.profilesKindInfo'),
      type: { kind: 'enum', order: PointsProfileKindOrder, label: (kind) => enumLabel('PointsProfileKind', kind as PointsProfileKind) },
    },
  },
  {
    id: 'shownLine',
    accessorFn: (profile) => platformPointsProfileWords(profile).description ?? displayString('page.rootAdmin.profilesNotWritten'),
    header: displayString('page.rootAdmin.profilesShownLine'),
    meta: { info: displayString('page.rootAdmin.profilesShownLineInfo'), type: { kind: 'text' } },
  },
];

/** One points profile, look only: its kind, each place's points and what every place after them earns. */
function PointsProfileDialog({ profileId, onClose }: { profileId: string; onClose: () => void }) {
  const { data: profile } = useQuery({
    ...platformPointsProfilesRead,
    select: ({ platformPointsProfiles }) => platformPointsProfiles.find(({ id }) => id === profileId),
  });
  if (profile === undefined) return null;
  const testId = 'root-admin-points-profile-dialog';
  const words = platformPointsProfileWords(profile);
  // A FIELD_BEATEN profile has no table: its points come from the field.
  const hasTable = profile.places.length > 0;
  return (
    <ReadOnlyDetailModal
      detailContent={hasTable ? (
        <FactList
          facts={previewRows(profile.places).map((row) => ({ id: row.place, label: row.place, value: row.points, testId: `${testId}-place-${row.place}` }))}
          layout="columns"
          testId={`${testId}-places`}
        />
      ) : undefined}
      details={[
        { id: 'code', label: displayString('page.rootAdmin.profilesCode'), value: profile.code },
        { id: 'shown-line', label: displayString('page.rootAdmin.profilesShownLine'), value: words.description ?? displayString('page.rootAdmin.profilesNotWritten') },
        { id: 'kind', label: displayString('page.rootAdmin.profilesKind'), value: enumLabel('PointsProfileKind', profile.kind) },
        ...(hasTable ? [{ id: 'after', label: displayString('page.rootAdmin.profilesAfter'), value: profile.pointsAfterTable }] : []),
      ]}
      onCancel={onClose}
      onOpenChange={onClose}
      open
      testId={testId}
      title={words.name}
    />
  );
}

/**
 * The Profiles page's points profiles (#2483): a row opening its view. A migration seeds them and
 * nothing edits one (#2364); a commissioner picks one in Championship settings. A league's own
 * custom points are not platform profiles, so the API leaves them out.
 */
export function PlatformPointsProfilesSection() {
  return (
    <ListSection
      columns={COLUMNS}
      empty={displayString('page.rootAdmin.profilesPointsNone')}
      failed={displayString('page.rootAdmin.profilesPointsFailed')}
      loading={displayString('page.rootAdmin.profilesPointsLoading')}
      read={platformPointsProfilesRead}
      row={{ dialog: (profileId, close) => <PointsProfileDialog key={profileId} onClose={close} profileId={profileId} /> }}
      rowNoun="page.shared.gridRowProfile"
      testId="root-admin-points-profiles"
      title={displayString('page.rootAdmin.profilesPointsTitle')}
      urlKey="platformPointsProfiles"
    />
  );
}
