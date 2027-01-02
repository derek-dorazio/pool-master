import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import { Navigate, useParams, useSearchParams } from 'react-router';
import { PlanCap } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { listContestEventsOptions, type CreateContestMenuResponse } from '@/lib/api';
import { readWhenKnown } from '@/lib/api-reads';
import { getLogger } from '@/lib/logger';
import { asOfRead, timedRead } from '@/lib/timed-read';
import { SportLeagueChooser, useOneSportLeague } from '@/features/sport-leagues/components';
import { buildLeagueAdminContestSetupPath, buildLeagueAdminContestsPath } from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { formatDateDisplay, formatNumber, Heading, HelpTip, Notice, PageHeader, QueryState, Text, useDisplayPreferences } from '@/features/shared/ui';
import { ContestEventTile } from '../components';
import { useCreateContestMenuQuery } from './use-create-contest-menu-query';

/** Until the menu's read answers: nothing to choose, so no league is shown. */
const NO_MENU: Pick<CreateContestMenuResponse, 'openingSportLeagueId' | 'sports'> = { openingSportLeagueId: null, sports: [] };

/**
 * Commissioner tools › Contests › Create contest (#3960): a sport league's events a contest can
 * be set up on now, and those coming soon, chosen in the How to Play side menu (one grouped
 * picker on a phone). An event opens its Set up page; one of its contest type pictures opens
 * it on that type, or the contest already running it. Most set-ups start from an event email or
 * event page, which link straight to Set up; this page is for browsing.
 *
 * The menu's choice is kept in the link (`useOneSportLeague`); with none it opens on the league
 * the API opens it on (`openingSportLeagueId`). The menu, its marks and "Your leagues" are the
 * API's (`getCreateContestMenu`), shown as given.
 * A contest types link's template (`?template=`) rides on to the Set up an event opens. An older
 * link naming an event (`?event=`) goes straight to that event's Set up.
 */
export function CreateContestListPage() {
  const logger = useMemo(() => getLogger().child({ feature: 'create-contest-list-page' }), []);
  const displayPreferences = useDisplayPreferences();
  const { locale } = displayPreferences;
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const [searchParams] = useSearchParams();
  // `CommissionerRouteGuard` has loaded the league and admitted the viewer before this renders.
  const { league } = useLeagueContext(leagueCode);
  const templateId = searchParams.get('template') ?? undefined;
  const linkedEventId = searchParams.get('event');
  const menuQuery = useCreateContestMenuQuery(league?.id);
  const choice = useOneSportLeague(menuQuery.data ?? NO_MENU);

  // An older link naming an event goes straight to its Set up, so it reads no list.
  const eventsQuery = useQuery(timedRead(readWhenKnown(listContestEventsOptions, league && choice.league && linkedEventId === null ? { path: { id: league.id, sportLeagueId: choice.league.sportLeagueId } } : null)));

  useEffect(() => {
    if (eventsQuery.isError) {
      logger.warn({ action: 'contestCreate.events.failed', data: { leagueCode, sportLeagueId: choice.league?.sportLeagueId }, err: eventsQuery.error }, 'Create contest failed to load the event list');
    }
  }, [eventsQuery.error, eventsQuery.isError, leagueCode, logger, choice.league?.sportLeagueId]);

  if (!league) {
    return null;
  }
  if (linkedEventId !== null) {
    return <Navigate replace to={buildLeagueAdminContestSetupPath(league.leagueCode, linkedEventId, { templateId, startingSlotId: searchParams.get('slot') ?? undefined })} />;
  }

  const leagueName = choice.league?.name ?? '';
  const sportLeagueCap = league.planEntitlements.caps[PlanCap.SPORTS_LEAGUES_PER_YEAR];
  return (
    <section className="space-y-6" data-testid="create-contest-list-page">
      <PageHeader
        breadcrumbs={[{ href: buildLeagueAdminContestsPath(league.leagueCode), label: displayString('page.contests.contestsTitle') }]}
        testId="create-contest-list-header"
        title={displayString('page.contests.createSubmit')}
        titleAside={<HelpTip label={displayString('page.shared.formHowThisForm')} testId="create-contest-list-help">{displayString('page.contests.createListHelp')}</HelpTip>}
      />
      <QueryState
        error={displayString('page.contests.createLoadEventsFailed', { events: displayString('page.contests.createEvents') })}
        loading={displayString('page.contests.createLoadingEvents')}
        query={menuQuery}
        size="tile"
        testId="create-contest-leagues"
      >
        {({ sports, yourLeagues, years }) => (
          <SportLeagueChooser
            choice={choice}
            lead={sportLeagueCap !== null && years.length > 0 ? (
              // Each open year's sports leagues used, as the Plan page counts them: the leagues marked used.
              <ul className="space-y-0.5" data-testid="create-contest-sport-leagues-used">
                {years.map((year) => (
                  <li key={year.championshipYear}>
                    <Text data-testid={`create-contest-sport-leagues-used-${String(year.championshipYear)}`} tone="muted" variant="meta">
                      {displayString('page.contests.createSportLeaguesUsed', { year: String(year.championshipYear), used: formatNumber(year.sportLeagueIds.length, locale), cap: formatNumber(sportLeagueCap, locale) })}
                    </Text>
                  </li>
                ))}
              </ul>
            ) : null}
            pinned={{ title: displayString('page.contests.createListYourLeagues'), leagues: yourLeagues }}
            sports={sports}
            testId="create-contest-leagues"
            withAllSports={false}
          >
            <QueryState
              error={displayString('page.contests.createLoadEventsFailed', { events: displayString('page.contests.createListEvents', { league: leagueName }) })}
              loading={displayString('page.contests.createLoadingEvents')}
              query={eventsQuery}
              size="tile"
              testId="create-contest-events"
            >
              {({ groups, comingSoonWithinWeeks, nextLaterStartDate }) => (groups.length === 0 ? (
                // The window and the next date are the list's own answer (#3977): nothing more is read.
                <Notice data-testid="create-contest-no-events" title={displayString('page.contests.createListEmpty', { league: leagueName, weeks: formatNumber(comingSoonWithinWeeks, locale) })} tone="info">
                  {nextLaterStartDate === null ? null : (
                    <Text as="p" data-testid="create-contest-next-event">
                      {displayString('page.contests.createListEmptyNext', { league: leagueName, date: formatDateDisplay(nextLaterStartDate, displayPreferences) })}
                    </Text>
                  )}
                  <Text as="p">{displayString('page.contests.createListEmptyHelp', { weeks: formatNumber(comingSoonWithinWeeks, locale) })}</Text>
                </Notice>
              ) : (
                <div className="space-y-6">
                  {groups.map((group) => (
                    <div className="space-y-3" data-testid={`create-contest-group-${group.group}`} key={group.group}>
                      <Heading level={3} variant="eyebrow">{enumLabel('ContestEventGroup', group.group)}</Heading>
                      <div className="grid gap-2">
                        {group.events.map((event) => (
                          <ContestEventTile asOf={asOfRead(eventsQuery)} event={event} group={group.group} key={event.sportEventId} leagueCode={league.leagueCode} templateId={templateId} />
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ))}
            </QueryState>
          </SportLeagueChooser>
        )}
      </QueryState>
    </section>
  );
}
