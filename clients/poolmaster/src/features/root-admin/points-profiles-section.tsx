import { createColumnHelper } from '@tanstack/react-table';
import { enumLabel } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import type { PlatformPointsProfileDto } from '@/lib/api';
import { DataGrid, QueryState, SectionCard } from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { PointsProfileDialog } from './points-profile-dialog';
import { platformPointsProfileWords } from './points-profile-format';
import { usePlatformPointsProfilesQuery } from './use-profiles';

const columnHelper = createColumnHelper<PlatformPointsProfileDto>();

const columns = [
  columnHelper.accessor('code', {
    header: 'Code',
    meta: { info: 'The points profile\'s key: what migrations and display strings find it by.', type: { kind: 'text' } },
  }),
  columnHelper.accessor((profile) => platformPointsProfileWords(profile).name, {
    id: 'shownAs',
    header: 'Shown as',
    meta: { info: 'What commissioners see in Championship settings: the name seeded for its code.', type: { kind: 'text' } },
  }),
  columnHelper.accessor((profile) => enumLabel('PointsProfileKind', profile.kind), {
    id: 'kind',
    header: 'Kind',
    meta: { info: 'Points by place: each place earns what the table says. Field beaten: one point for every entry finished behind, plus one.', type: { kind: 'text' } },
  }),
  columnHelper.accessor((profile) => platformPointsProfileWords(profile).description ?? 'Not written yet.', {
    id: 'shownLine',
    header: 'Shown line',
    meta: { info: 'What commissioners read under its name: the line seeded for its code.', type: { kind: 'text' } },
  }),
];

/**
 * The Profiles page's points profiles (#2483): one grid, a row opening its view. A migration seeds
 * them and nothing edits one (#2364), so there is no New, Edit or Delete; a commissioner picks one
 * for the league's cups and championship in Championship settings. A league's own custom points are
 * not platform profiles, so the API leaves them out.
 */
export function PlatformPointsProfilesSection() {
  const profilesQuery = usePlatformPointsProfilesQuery();
  const [viewingId, setViewingId] = useState<string | null>(null);

  return (
    <SectionCard padded testId="root-admin-points-profiles" title="Points profiles">
      <QueryState
        error={extractErrorMessage(profilesQuery.error, { fallback: 'We could not load the points profiles right now.' })}
        loading="Loading points profiles..."
        query={profilesQuery}
        testId="root-admin-points-profiles-state"
      >
        {(profiles) => {
          const viewing = profiles.find((profile) => profile.id === viewingId);
          return (
            <>
              <DataGrid
                columns={columns}
                data={profiles}
                emptyMessage="No points profiles yet."
                rowNoun="page.shared.gridRowProfile"
                filterTestIdPrefix="root-admin-points-profiles-filter"
                getRowId={(profile) => profile.id}
                openRowDialog={(profile) => setViewingId(profile.id)}
                rowTestId={(profile) => `root-admin-points-profile-${profile.id}`}
                tableTestId="root-admin-points-profiles-table"
                urlKey="platformPointsProfiles"
              />
              {viewing === undefined ? null : <PointsProfileDialog onClose={() => setViewingId(null)} profile={viewing} />}
            </>
          );
        }}
      </QueryState>
    </SectionCard>
  );
}
