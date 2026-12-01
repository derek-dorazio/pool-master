import { createColumnHelper } from '@tanstack/react-table';
import { useState } from 'react';
import type { PlatformRatingProfileDto } from '@/lib/api';
import { DataGrid, QueryState, SectionCard } from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { RatingProfileDialog } from './rating-profile-dialog';
import { describeRatingWindow, ratingProfileWords } from './rating-profile-format';
import { usePlatformRatingProfilesQuery } from './use-profiles';

const columnHelper = createColumnHelper<PlatformRatingProfileDto>();

const columns = [
  columnHelper.accessor('code', {
    header: 'Code',
    meta: { info: 'The rating profile\'s key: what migrations, display strings and test data find it by.', type: { kind: 'text' } },
  }),
  columnHelper.accessor((profile) => ratingProfileWords(profile).name, {
    id: 'shownAs',
    header: 'Shown as',
    meta: { info: 'What screens call the rating profile: the name seeded for its code.', type: { kind: 'text' } },
  }),
  columnHelper.accessor((profile) => describeRatingWindow(profile), {
    id: 'window',
    header: 'Window',
    meta: { info: 'How many of the team\'s latest completed games a rating averages, and how many of the lowest it drops first.', type: { kind: 'text' } },
  }),
  columnHelper.accessor('baselineFillPercent', {
    header: 'Short history fill',
    meta: { info: 'When a team has played fewer games than the window, each missing game counts as this percent of the position\'s baseline.', type: { kind: 'number' } },
  }),
  columnHelper.accessor('sportLeagueCount', {
    header: 'Used by',
    meta: { info: 'How many sport leagues rate their players by it.', type: { kind: 'number' } },
  }),
];

/**
 * The Profiles page's rating profiles (#2028): one grid, a row opening its view, whose Edit sets
 * the profile's three numbers. A migration seeds them, so there is no New or Delete; a sport league
 * picks one in its settings.
 */
export function PlatformRatingProfilesSection() {
  const profilesQuery = usePlatformRatingProfilesQuery();
  const [viewingId, setViewingId] = useState<string | null>(null);

  return (
    <SectionCard padded testId="root-admin-rating-profiles" title="Rating profiles">
      <QueryState
        error={extractErrorMessage(profilesQuery.error, { fallback: 'We could not load the rating profiles right now.' })}
        loading="Loading rating profiles..."
        query={profilesQuery}
        testId="root-admin-rating-profiles-state"
      >
        {({ platformRatingProfiles, numberRanges }) => {
          // The saved profile is read from the list again, so the view shows the new numbers.
          const viewing = platformRatingProfiles.find((profile) => profile.id === viewingId);
          return (
            <>
              <DataGrid
                columns={columns}
                data={platformRatingProfiles}
                emptyMessage="No rating profiles yet."
                filterTestIdPrefix="root-admin-rating-profiles-filter"
                getRowId={(profile) => profile.id}
                openRowDialog={(profile) => setViewingId(profile.id)}
                rowTestId={(profile) => `root-admin-rating-profile-${profile.id}`}
                tableTestId="root-admin-rating-profiles-table"
                urlKey="platformRatingProfiles"
              />
              {viewing === undefined ? null : (
                <RatingProfileDialog onClose={() => setViewingId(null)} profile={viewing} ranges={numberRanges} />
              )}
            </>
          );
        }}
      </QueryState>
    </SectionCard>
  );
}
