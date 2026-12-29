import { createColumnHelper } from '@tanstack/react-table';
import { useState } from 'react';
import type { PlatformScoringProfileDto } from '@/lib/api';
import { DataGrid, QueryState, ReadOnlyDetailModal, SectionCard } from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { ProfileLeagues } from './profile-leagues';
import { describeWeights, scoringProfileWords } from './scoring-profile-format';
import { usePlatformScoringProfilesQuery } from './use-profiles';

const columnHelper = createColumnHelper<PlatformScoringProfileDto>();

const columns = [
  columnHelper.accessor('code', {
    header: 'Code',
    meta: { info: 'The scoring profile\'s key: what migrations, display strings and test data find it by.', type: { kind: 'text' } },
  }),
  columnHelper.accessor((profile) => scoringProfileWords(profile).name, {
    id: 'shownAs',
    header: 'Shown as',
    meta: { info: 'What screens call the scoring profile: the name seeded for its code.', type: { kind: 'text' } },
  }),
  columnHelper.accessor((profile) => describeWeights(profile.weights), {
    id: 'weights',
    header: 'Scores',
    meta: { info: 'What a player earns in a game for each stat, in box score order. A game\'s total is rounded down to a whole number.', type: { kind: 'text' } },
  }),
  columnHelper.accessor('sportLeagueCount', {
    header: 'Used by',
    meta: { info: 'How many sport leagues score their players by it.', type: { kind: 'number' } },
  }),
];

/**
 * The Profiles page's scoring profiles (#2027): one grid, a row opening its view. A migration
 * seeds them and nothing here edits them, so there is no New, Edit or Delete; a sport league
 * picks one in its settings.
 */
export function PlatformScoringProfilesSection() {
  const profilesQuery = usePlatformScoringProfilesQuery();
  const [viewing, setViewing] = useState<PlatformScoringProfileDto | null>(null);
  const testId = 'root-admin-scoring-profile-dialog';

  return (
    <SectionCard padded testId="root-admin-scoring-profiles" title="Scoring profiles">
      <QueryState
        error={extractErrorMessage(profilesQuery.error, { fallback: 'We could not load the scoring profiles right now.' })}
        loading="Loading scoring profiles..."
        query={profilesQuery}
        testId="root-admin-scoring-profiles-state"
      >
        {(profiles) => (
          <DataGrid
            columns={columns}
            data={profiles}
            emptyMessage="No scoring profiles yet."
            rowNoun="page.shared.gridRowProfile"
            filterTestIdPrefix="root-admin-scoring-profiles-filter"
            getRowId={(profile) => profile.id}
            openRowDialog={(profile) => setViewing(profile)}
            rowTestId={(profile) => `root-admin-scoring-profile-${profile.id}`}
            tableTestId="root-admin-scoring-profiles-table"
            urlKey="platformScoringProfiles"
          />
        )}
      </QueryState>
      {viewing ? (
        <ReadOnlyDetailModal
          detailContent={<ProfileLeagues names={(league) => league.platformScoringProfileId === viewing.id} testId={`${testId}-leagues`} />}
          details={[
            { id: 'code', label: 'Code', value: viewing.code },
            { id: 'description', label: 'Description', value: viewing.description },
            { id: 'shown-as', label: 'Shown as', value: scoringProfileWords(viewing).name },
            { id: 'shown-line', label: 'Shown line', value: scoringProfileWords(viewing).description ?? 'Not written yet.' },
            { id: 'weights', label: 'Scores', value: describeWeights(viewing.weights) },
            { id: 'used-by', label: 'Used by', value: viewing.sportLeagueCount },
          ]}
          onCancel={() => setViewing(null)}
          onOpenChange={(open) => (open ? undefined : setViewing(null))}
          open
          testId={testId}
          title={scoringProfileWords(viewing).name}
        />
      ) : null}
    </SectionCard>
  );
}
