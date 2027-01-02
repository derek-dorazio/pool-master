import { useMemo, useState } from 'react';
import { DataGrid, QueryState } from '@/features/shared/ui';
import type { SportLeagueOverviewDto } from '@/lib/api';
import { extractErrorMessage } from '@/lib/errors';
import { buildSportLeaguePath } from './manage-navigation';
import { sportLeagueOverviewColumns } from './sport-league-overview-columns';
import { sportDisplayOrder } from './sport-display-order';
import { sportsCountLine } from './sport-league-overview-text';
import { SportLeagueSettingsDialog } from './sport-league-settings-dialog';
import { SyncRunByIdDialog } from './sync-run-by-id-dialog';
import { useSportLeagueOverviewsQuery } from './use-sport-league-overviews';
import { ManagePageHeader } from './manage-page-header';

/**
 * /manage/sports, the root admin's landing page (#1848): one grid of every sport league, grouped
 * by sport, showing what is healthy, what needs attention
 * and when it plays. A row opens the sport league; its ⚙ opens the league's settings here, and an
 * Issues chip's sync run opens here too.
 */
export function RootAdminSportsPage() {
  const overviewsQuery = useSportLeagueOverviewsQuery();
  const [settingsLeague, setSettingsLeague] = useState<Pick<SportLeagueOverviewDto, 'id' | 'name'> | null>(null);
  const [openSyncRunId, setOpenSyncRunId] = useState<string | null>(null);

  const overviews = overviewsQuery.data?.sportLeagues;
  const columns = useMemo(() => sportLeagueOverviewColumns({
    onOpenSettings: setSettingsLeague,
    onOpenSyncRun: setOpenSyncRunId,
    sportOrder: sportDisplayOrder((overviews ?? []).map(({ sport, sportDisplayOrder: displayOrder }) => ({ sport, displayOrder }))),
  }), [overviews]);

  return (
    <section className="space-y-6" data-testid="root-admin-sports-page">
      <ManagePageHeader
        help="Every sport league, its provider, sync health and what needs a root admin. › opens a league's page; Issues says what to look at first."
        helpLabel="About sports"
        meta={overviewsQuery.data ? <span data-testid="root-admin-sports-counts">{sportsCountLine(overviewsQuery.data)}</span> : undefined}
        testId="root-admin-sports-header"
        title="Sports"
      />
      <QueryState
        error={extractErrorMessage(overviewsQuery.error, { fallback: 'We could not load the sport leagues right now.' })}
        loading="Loading sport leagues..."
        query={overviewsQuery}
        testId="root-admin-sports"
      >
        {(loaded) => (
          <DataGrid
            columns={columns}
            data={loaded.sportLeagues}
            emptyMessage="No sport leagues yet."
            rowNoun="page.shared.gridRowSportLeague"
            filterTestIdPrefix="root-admin-sports-filter"
            getRowId={(overview) => overview.id}
            getRowLink={(overview) => buildSportLeaguePath(overview.sportUrlSegment, overview.id)}
            rowTestId={(overview) => `root-admin-sports-row-${overview.id}`}
            tableTestId="root-admin-sports-table"
          />
        )}
      </QueryState>
      {settingsLeague === null ? null : (
        <SportLeagueSettingsDialog onClose={() => setSettingsLeague(null)} sportLeague={settingsLeague} />
      )}
      {openSyncRunId === null ? null : (
        <SyncRunByIdDialog onClose={() => setOpenSyncRunId(null)} syncRunId={openSyncRunId} />
      )}
    </section>
  );
}
