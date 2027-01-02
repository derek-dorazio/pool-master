import { PlanCap } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import { Navigate, useParams, useSearchParams } from 'react-router';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { buildLeagueAdminContestSetupPath } from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { HelpTip, Page, PlainList, Text, formatNumber, useDisplayPreferences } from '@/features/shared/ui';
import { SportLeagueChooser, useOneSportLeague } from '@/features/sport-leagues/components';
import type { CreateContestMenuResponse, LeagueDto } from '@/lib/api';
import { CreateContestEventsSection } from './create-contest-events-section';
import { createContestMenuQueryOptions } from './use-create-contest-menu-query';

/**
 * Commissioner tools › Contests › Create contest (#3960): a sport league's events a contest can
 * be set up on now, and those coming soon, chosen in the side menu (one grouped picker on a
 * phone). An event opens its Set up page; one of its contest type pictures opens it on that type,
 * or the contest already running it. Most set-ups start from an event email or event page, which
 * link straight to Set up; this page is for browsing.
 *
 * The menu, its marks, "Your leagues" and the league it opens on are the API's
 * (`getCreateContestMenu`); the choice is kept in the link. A contest types link's template
 * (`?template=`) rides on to the Set up an event opens. An older link naming an event (`?event=`)
 * goes straight to that event's Set up.
 */
export function CreateContestListPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const [searchParams] = useSearchParams();
  // `CommissionerRouteGuard` has loaded the league and admitted the viewer before this renders.
  const { league } = useLeagueContext(leagueCode);
  const templateId = searchParams.get('template') ?? undefined;
  const linkedEventId = searchParams.get('event');

  if (!league) return null;
  if (linkedEventId !== null) {
    return <Navigate replace to={buildLeagueAdminContestSetupPath(leagueCode, linkedEventId, { templateId, startingSlotId: searchParams.get('slot') ?? undefined })} />;
  }
  return (
    <Page
      failed={displayString('page.contests.createLoadEventsFailed', { events: displayString('page.contests.createEvents') })}
      header={() => ({
        breadcrumbs: [{ href: pathTo('manageContests', { leagueCode }), label: displayString('page.contests.contestsTitle') }],
        title: displayString('page.contests.createSubmit'),
        titleAside: <HelpTip label={displayString('page.shared.formHowThisForm')} testId="create-contest-list-help">{displayString('page.contests.createListHelp')}</HelpTip>,
      })}
      loading={displayString('page.contests.createLoadingEvents')}
      reads={createContestMenuQueryOptions(league.id)}
      testId="create-contest-list-page"
      wayBack={{ back: { label: displayString('page.contests.manageAllContests'), to: pathTo('manageContests', { leagueCode }) } }}
    >
      {(menu) => <EventsByLeague league={league} menu={menu} templateId={templateId} />}
    </Page>
  );
}

/** The menu beside the events of the one sport league it is on, which the link chooses. */
function EventsByLeague({ league, menu, templateId }: { league: LeagueDto; menu: CreateContestMenuResponse; templateId: string | undefined }) {
  const choice = useOneSportLeague(menu);
  return (
    <SportLeagueChooser
      choice={choice}
      lead={<SportLeaguesUsed cap={league.planEntitlements.caps[PlanCap.SPORTS_LEAGUES_PER_YEAR]} years={menu.years} />}
      pinned={{ title: displayString('page.contests.createListYourLeagues'), leagues: menu.yourLeagues }}
      sports={menu.sports}
      testId="create-contest-leagues"
      withAllSports={false}
    >
      {choice.league === null ? null : <CreateContestEventsSection leagueCode={league.leagueCode} leagueId={league.id} sportLeague={choice.league} templateId={templateId} />}
    </SportLeagueChooser>
  );
}

/** Each open year's sports leagues used, as the Plan page counts them: the ones the menu marks. Nothing on a plan without that cap. */
function SportLeaguesUsed({ cap, years }: { cap: number | null; years: CreateContestMenuResponse['years'] }) {
  const { locale } = useDisplayPreferences();
  if (cap === null) return null;
  return (
    <PlainList
      dense
      items={years.map(({ championshipYear, sportLeagueIds }) => (
        <Text data-testid={`create-contest-sport-leagues-used-${String(championshipYear)}`} key={championshipYear} tone="muted" variant="meta">
          {displayString('page.contests.createSportLeaguesUsed', { year: String(championshipYear), used: formatNumber(sportLeagueIds.length, locale), cap: formatNumber(cap, locale) })}
        </Text>
      ))}
      marker="none"
      testId="create-contest-sport-leagues-used"
    />
  );
}
