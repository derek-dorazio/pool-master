import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import { Navigate, useParams, useSearchParams } from 'react-router';
import { ContestEventGroup, PlanCap } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { listContestEventsOptions, type CreateContestMenuLeagueDto, type CreateContestMenuResponse } from '@/lib/api';
import { readWhenKnown } from '@/lib/api-reads';
import { getLogger } from '@/lib/logger';
import { SportChipRow } from '@/features/contest-types/sport-chip-row';
import { sportLeagueChoiceSearch, useSportLeagueChoice, type FilterableSport } from '@/features/contest-types/sport-league-choice';
import { SportLeagueColumn } from '@/features/contest-types/sport-league-column';
import { buildLeagueAdminContestSetupPath, buildLeagueAdminContestsPath } from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { formatDateDisplay, formatNumber, Heading, HelpTip, Notice, PageHeader, PageTabs, QueryState, Text, useDisplayPreferences } from '@/features/shared/ui';
import { ContestEventTile } from './contest-event-tile';
import { useCreateContestMenuQuery } from './use-create-contest-menu-query';

/** A sport league as the side menu offers it: its id, which the event list is read by, with its name, link segment and used mark. */
type MenuLeague = Pick<CreateContestMenuLeagueDto, 'sportLeagueId' | 'urlSegment' | 'name'> & { mark?: string };

type MenuSport = Omit<FilterableSport, 'leagues'> & { leagues: readonly MenuLeague[] };

/** The menu's "used" mark, as the API marks a sport or league; none when it is not used. */
function usedMark(isUsed: boolean): string | undefined {
  return isUsed ? displayString('page.contests.createListUsedMark') : undefined;
}

/**
 * The API's menu as the side column and chips take it, in its order: every sport and active
 * sport league, each with its used mark. Every league sees every sport and league (owner,
 * 2026-12-26): its plan is checked when it creates a contest, never here.
 */
function sportLeagueMenuOf(menu: CreateContestMenuResponse | undefined): MenuSport[] {
  return (menu?.sports ?? []).map((sport) => ({
    sport: sport.sport,
    urlSegment: sport.urlSegment,
    name: sport.name,
    mark: usedMark(sport.isUsed),
    leagues: sport.leagues.map((league) => ({ sportLeagueId: league.sportLeagueId, urlSegment: league.urlSegment, name: league.name, mark: usedMark(league.isUsed) })),
  }));
}

/**
 * Commissioner tools › Contests › Create contest (#3960): a sport league's events a contest can
 * be set up on now, and those coming soon, chosen in the How to Play side menu (sport chips and a
 * league row on a phone). An event opens its Set up page; one of its contest type pictures opens
 * it on that type, or the contest already running it. Most set-ups start from an event email or
 * event page, which link straight to Set up; this page is for browsing.
 *
 * The menu's choice is kept in the link (`?sport=&league=`). With none it opens on the league a
 * contest types link names (`?sportLeague=`), else the one the API opens it on
 * (`openingSportLeagueId`: the first of "Your leagues"), else the first. The menu, its marks and
 * "Your leagues" are the API's (`getCreateContestMenu`), shown as given.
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
  const linkedSportLeagueId = searchParams.get('sportLeague');

  const menuQuery = useCreateContestMenuQuery(league?.id);
  const menu = useMemo(() => sportLeagueMenuOf(menuQuery.data), [menuQuery.data]);
  const pinned = useMemo(() => ({
    title: displayString('page.contests.createListYourLeagues'),
    leagues: (menuQuery.data?.yourLeagues ?? []).map((each) => ({ sportUrlSegment: each.sportUrlSegment, urlSegment: each.urlSegment, name: each.name, mark: usedMark(each.isUsed) })),
  }), [menuQuery.data]);
  const choice = useSportLeagueChoice(menu);
  // The league shown: the link's, else its sport's first, else the contest types link's, else the
  // one the API opens on, else the first. The menu read gives all of them at once, so the page
  // reads one event list, not a first guess and then the opening league's.
  const sportOf = (sportLeagueId: string | null | undefined) => menu.find((sport) => sport.leagues.some((each) => each.sportLeagueId === sportLeagueId));
  const linkedSport = sportOf(linkedSportLeagueId);
  const openingLeagueId = linkedSport ? linkedSportLeagueId : menuQuery.data?.openingSportLeagueId;
  const openingSport = sportOf(openingLeagueId);
  const shownSport = choice.sport ?? openingSport ?? menu.at(0) ?? null;
  const shownLeague = choice.league
    ?? (choice.sport === null ? openingSport?.leagues.find((each) => each.sportLeagueId === openingLeagueId) : undefined)
    ?? shownSport?.leagues.at(0)
    ?? null;
  const shownChoice = { sport: shownSport, league: shownLeague };

  // An older link naming an event goes straight to its Set up, so it reads no list.
  const eventsQuery = useQuery({
    ...readWhenKnown(listContestEventsOptions, league && shownLeague && linkedEventId === null ? { path: { id: league.id, sportLeagueId: shownLeague.sportLeagueId } } : null),
    retry: false,
  });

  useEffect(() => {
    if (eventsQuery.isError) {
      logger.warn({ action: 'contestCreate.events.failed', data: { leagueCode, sportLeagueId: shownLeague?.sportLeagueId }, err: eventsQuery.error }, 'Create contest failed to load the event list');
    }
  }, [eventsQuery.error, eventsQuery.isError, leagueCode, logger, shownLeague?.sportLeagueId]);

  if (!league) {
    return null;
  }
  if (linkedEventId !== null) {
    return <Navigate replace to={buildLeagueAdminContestSetupPath(league.leagueCode, linkedEventId, { templateId, startingSlotId: searchParams.get('slot') ?? undefined })} />;
  }

  const leagueName = shownLeague?.name ?? '';
  const sportLeagueCap = league.planEntitlements.caps[PlanCap.SPORTS_LEAGUES_PER_YEAR];
  return (
    <section className="space-y-6" data-testid="create-contest-list-page">
      <PageHeader
        breadcrumbs={[{ href: buildLeagueAdminContestsPath(league.leagueCode), label: displayString('page.contests.contestsTitle') }]}
        testId="create-contest-list-header"
        title={displayString('page.contests.createSubmit')}
        titleAside={<HelpTip className="-my-2" label={displayString('page.shared.formHowThisForm')} testId="create-contest-list-help">{displayString('page.contests.createListHelp')}</HelpTip>}
      />
      <QueryState
        error={displayString('page.contests.createLoadEventsFailed', { events: displayString('page.contests.createEvents') })}
        loading={displayString('page.contests.createLoadingEvents')}
        query={menuQuery}
        size="tile"
        testId="create-contest-leagues"
      >
        {({ years }) => (
          <div className="md:grid md:grid-cols-[200px_minmax(0,1fr)] md:items-start md:gap-6">
            <SportLeagueColumn choice={shownChoice} className="sticky top-4 max-md:hidden" pinned={pinned} sports={menu} testId="create-contest-leagues-column" withAllSports={false} />
            <div className="min-w-0 space-y-5">
              {sportLeagueCap !== null && years.length > 0 ? (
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
              <div className="space-y-2 md:hidden">
                <SportChipRow choice={shownChoice} pinned={pinned} sports={menu} testId="create-contest-sport-chips" withAllSports={false} withLeagueChip={false} />
                {shownSport && shownSport.leagues.length > 1 ? (
                  <PageTabs
                    aria-label={displayString('page.contests.createListEvents', { league: shownSport.name })}
                    items={shownSport.leagues.map((each) => ({
                      isActive: each.sportLeagueId === shownLeague?.sportLeagueId,
                      label: each.name,
                      mark: each.mark,
                      testId: `create-contest-league-tab-${each.urlSegment}`,
                      to: sportLeagueChoiceSearch(shownSport.urlSegment, each.urlSegment),
                    }))}
                    variant="link"
                  />
                ) : null}
              </div>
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
                            <ContestEventTile event={event} isComingSoon={group.group === ContestEventGroup.COMING_SOON} key={event.sportEventId} leagueCode={league.leagueCode} templateId={templateId} />
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                ))}
              </QueryState>
            </div>
          </div>
        )}
      </QueryState>
    </section>
  );
}
