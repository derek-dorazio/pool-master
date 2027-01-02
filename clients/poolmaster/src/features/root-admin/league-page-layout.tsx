import { sportLeagueNounOf } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import { Outlet, useParams } from 'react-router';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { actionOf, HelpTip, Page, PageByRead, StatusPage } from '@/features/shared/ui';
import {
  listSportLeagueOverviewsOptions,
  listSportLeaguesOptions,
  type ListSportLeagueOverviewsResponse,
  type ListSportLeaguesResponse,
  type SportLeagueDto,
  type SportLeagueOverviewDto,
} from '@/lib/api';
import { IssuesSection } from './issues-section';
import type { LeaguePageContext } from './league-page-context';
import { buildSportEventPath, SPORTS_PATH } from './manage-navigation';
import { SlotDatesNotice } from './slot-dates-notice';
import { providerText } from './sport-league-overview-columns';
import { SportLeagueSettingsDialog } from './sport-league-settings-dialog';
import { useManagedSport } from './use-managed-sport';

const TO_SPORTS = { back: { label: displayString('page.pageNames.manageSportsInMenu'), to: SPORTS_PATH } };

/**
 * /manage/sports/:sport/leagues/:leagueId, a sport league's own page (#1866): its header with
 * whether it is on, its sync health and its provider, what needs a root admin, then the open view.
 */
export function LeaguePageLayout() {
  const { leagueId = '' } = useParams<{ leagueId: string }>();
  const { sport } = useManagedSport();
  return (
    <PageByRead
      failed={displayString('page.rootAdmin.leagueFailed')}
      loading={displayString('page.rootAdmin.leagueLoading')}
      reads={{
        sportLeague: {
          ...listSportLeaguesOptions({ query: { sport } }),
          select: ({ sportLeagues }: ListSportLeaguesResponse) => sportLeagues.find(({ id }) => id === leagueId) ?? null,
        },
        overview: {
          ...listSportLeagueOverviewsOptions(),
          select: ({ sportLeagues }: ListSportLeagueOverviewsResponse) => sportLeagues.find(({ id }) => id === leagueId) ?? null,
        },
      }}
      testId="root-admin-league-page"
      wayBack={{ sportLeague: TO_SPORTS, overview: TO_SPORTS }}
    >
      {({ overview, sportLeague }) => (sportLeague === null || overview === null ? (
        <StatusPage
          action={actionOf.back(TO_SPORTS.back)}
          body={displayString('page.rootAdmin.leagueNotFoundBody')}
          kind="notFound"
          testId="root-admin-league-page-not-found"
          title={displayString('page.rootAdmin.leagueNotFound')}
        />
      ) : <LeaguePage overview={overview} sportLeague={sportLeague} />)}
    </PageByRead>
  );
}

function LeaguePage({ overview, sportLeague }: { overview: SportLeagueOverviewDto; sportLeague: SportLeagueDto }) {
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  return (
    <Page
      header={{
        title: sportLeague.name,
        titleAside: (
          <HelpTip label={displayString('page.rootAdmin.leagueHelpLabel', { league: sportLeagueNounOf(sportLeague.sport, sportLeague.noun).one })} testId="root-admin-league-help">
            {displayString('page.rootAdmin.leagueHelp')}
          </HelpTip>
        ),
        facts: [
          { kind: 'text', text: displayString(sportLeague.isActive ? 'page.rootAdmin.leagueOn' : 'page.rootAdmin.leagueOff') },
          { kind: 'text', text: displayString('page.rootAdmin.syncHealth', { health: enumLabel('SportLeagueSyncHealth', overview.syncHealth) }) },
          { kind: 'text', text: providerText(overview) },
          ...(overview.issueCount === 0 ? [] : [{ kind: 'text' as const, text: displayString('page.rootAdmin.issueCount', { count: overview.issueCount }) }]),
        ],
        actions: [actionOf.opens({
          label: displayString('page.rootAdmin.leagueSettings'),
          opens: () => setIsSettingsOpen(true),
          testId: 'root-admin-league-settings',
        })],
      }}
      testId="root-admin-league-page"
    >
      <IssuesSection
        issues={overview.issues}
        releasePath={(eventId) => buildSportEventPath(overview.sportUrlSegment, eventId)}
        sportLeagueId={sportLeague.id}
        testId="root-admin-league-issues"
      />
      <SlotDatesNotice seasonPath={pathTo('manageLeagueSeason', { sport: overview.sportUrlSegment, leagueId: sportLeague.id })} sportLeagueId={sportLeague.id} />
      <Outlet context={{ sportLeague } satisfies LeaguePageContext} />
      {isSettingsOpen ? <SportLeagueSettingsDialog onClose={() => setIsSettingsOpen(false)} sportLeagueId={sportLeague.id} /> : null}
    </Page>
  );
}
