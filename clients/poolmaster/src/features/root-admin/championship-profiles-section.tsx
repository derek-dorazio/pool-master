import { createColumnHelper } from '@tanstack/react-table';
import { enumLabel } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import type { PlatformChampionshipProfileDto } from '@/lib/api';
import { DataGrid, DetailEditModal, QueryState, SectionCard } from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { platformChampionshipProfileWords } from './points-profile-format';
import { usePlatformChampionshipProfilesQuery } from './use-profiles';

const columnHelper = createColumnHelper<PlatformChampionshipProfileDto>();

const columns = [
  columnHelper.accessor('code', {
    header: 'Code',
    meta: { info: 'The championship profile\'s key: what migrations and display strings find it by.', type: { kind: 'text' } },
  }),
  columnHelper.accessor((profile) => platformChampionshipProfileWords(profile).name, {
    id: 'shownAs',
    header: 'Shown as',
    meta: { info: 'What commissioners see in Championship settings: the name seeded for its code.', type: { kind: 'text' } },
  }),
  columnHelper.accessor((profile) => enumLabel('ChampionshipCounting', profile.counting), {
    id: 'counting',
    header: 'Counts',
    meta: { info: 'Which finishes the league championship counts: every contest\'s, or only those of contests that count in a sports league cup.', type: { kind: 'text' } },
  }),
];

/**
 * The Profiles page's championship profiles (#2483): one grid, a row opening its view. A migration
 * seeds them and nothing edits one (#2364), so there is no New, Edit or Delete; a commissioner picks
 * one in Championship settings.
 */
export function PlatformChampionshipProfilesSection() {
  const profilesQuery = usePlatformChampionshipProfilesQuery();
  const [viewing, setViewing] = useState<PlatformChampionshipProfileDto | null>(null);
  const testId = 'root-admin-championship-profile-dialog';

  return (
    <SectionCard padded testId="root-admin-championship-profiles" title="Championship profiles">
      <QueryState
        error={extractErrorMessage(profilesQuery.error, { fallback: 'We could not load the championship profiles right now.' })}
        loading="Loading championship profiles..."
        query={profilesQuery}
        testId="root-admin-championship-profiles-state"
      >
        {(profiles) => (
          <DataGrid
            columns={columns}
            data={profiles}
            emptyMessage="No championship profiles yet."
            rowNoun="page.shared.gridRowProfile"
            filterTestIdPrefix="root-admin-championship-profiles-filter"
            getRowId={(profile) => profile.id}
            openRowDialog={(profile) => setViewing(profile)}
            rowTestId={(profile) => `root-admin-championship-profile-${profile.id}`}
            tableTestId="root-admin-championship-profiles-table"
            urlKey="platformChampionshipProfiles"
          />
        )}
      </QueryState>
      {viewing === null ? null : (
        <DetailEditModal
          facts={[
            { id: 'code', label: 'Code', value: viewing.code },
            { id: 'shown-line', label: 'Shown line', value: platformChampionshipProfileWords(viewing).description ?? 'Not written yet.' },
            { id: 'counting', label: 'Counts', value: enumLabel('ChampionshipCounting', viewing.counting), testId: `${testId}-counting` },
          ]}
          mode="view"
          onCancel={() => setViewing(null)}
          // Always open while shown, so the only change it can ask for is to close.
          onOpenChange={() => setViewing(null)}
          open
          testId={testId}
          title={platformChampionshipProfileWords(viewing).name}
        />
      )}
    </SectionCard>
  );
}
