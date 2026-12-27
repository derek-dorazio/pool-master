import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import { Navigate, useParams, useSearchParams } from 'react-router';
import { ContestEventGroup } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { listContestEventsOptions, type SportLeagueDto } from '@/lib/api';
import { readWhenKnown } from '@/lib/api-reads';
import { getLogger } from '@/lib/logger';
import { SportChipRow } from '@/features/contest-types/sport-chip-row';
import { sportLeagueChoiceSearch, useSportLeagueChoice, type FilterableSport } from '@/features/contest-types/sport-league-choice';
import { SportLeagueColumn } from '@/features/contest-types/sport-league-column';
import { useSportLeaguesQuery } from '@/features/contest-types/use-sport-leagues-query';
import { buildLeagueAdminContestSetupPath, buildLeagueAdminContestsPath } from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { useLeagueFavoriteSportLeaguesQuery } from '@/features/leagues/use-league-favorite-sport-leagues-query';
import { Heading, HelpTip, Notice, PageHeader, PageTabs, QueryState } from '@/features/shared/ui';
import { ContestEventTile } from './contest-event-tile';

/** A sport league as the side menu offers it: its id, which the event list is read by, with its name and link segment. */
interface MenuLeague {
  sportLeagueId: string;
  urlSegment: string;
  name: string;
}

type MenuSport = Omit<FilterableSport, 'leagues'> & { leagues: readonly MenuLeague[] };

/**
 * Every active sport league, under its sport, both in the platform's order (the API's): the side
 * menu. Every league sees every sport and league (owner, 2026-12-26): its plan is checked when it
 * creates a contest, never here.
 */
function sportLeagueMenuOf(sportLeagues: readonly SportLeagueDto[]): MenuSport[] {
  const sports = new Map<string, MenuSport>();
  for (const sportLeague of sportLeagues) {
    if (!sportLeague.isActive) continue;
    const sport = sports.get(sportLeague.sport) ?? { sport: sportLeague.sport, urlSegment: sportLeague.sportUrlSegment, name: sportLeague.sportName, leagues: [] };
    sports.set(sportLeague.sport, { ...sport, leagues: [...sport.leagues, { sportLeagueId: sportLeague.id, urlSegment: sportLeague.urlSegment, name: sportLeague.name }] });
  }
  return [...sports.values()];
}

/**
 * Commissioner tools › Contests › Create contest (#3960): a sport league's events a contest can
 * be set up on now, and those coming soon, chosen in the How to Play side menu (sport chips and a
 * league row on a phone). An event opens its Set up page; one of its contest type pictures opens
 * it on that type, or the contest already running it. Most set-ups start from an event email or
 * event page, which link straight to Set up; this page is for browsing.
 *
 * The menu's choice is kept in the link (`?sport=&league=`). With none it opens on the league a
 * contest types link names (`?sportLeague=`), else the favorite the API opens it on
 * (`preferredSportLeagueId`), else the first; with neither in the link it waits for the favorites,
 * so it reads one list.
 * A contest types link's template (`?template=`) rides on to the Set up an event opens. An older
 * link naming an event (`?event=`) goes straight to that event's Set up.
 */
export function CreateContestListPage() {
  const logger = useMemo(() => getLogger().child({ feature: 'create-contest-list-page' }), []);
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const [searchParams] = useSearchParams();
  // `CommissionerRouteGuard` has loaded the league and admitted the viewer before this renders.
  const { league } = useLeagueContext(leagueCode);
  const templateId = searchParams.get('template') ?? undefined;
  const linkedEventId = searchParams.get('event');
  const linkedSportLeagueId = searchParams.get('sportLeague');

  const sportLeaguesQuery = useSportLeaguesQuery();
  const favoritesQuery = useLeagueFavoriteSportLeaguesQuery(league?.id ?? '');
  const menu = useMemo(() => sportLeagueMenuOf(sportLeaguesQuery.data ?? []), [sportLeaguesQuery.data]);
  const choice = useSportLeagueChoice(menu);
  // The league shown: the link's, else its sport's first, else the contest types link's, else the
  // favorite the API opens on, else the first. With no league in the link, nothing is shown until
  // the favorites answer (or fail), so the page reads one list, not a first guess and then the favorite.
  const sportOf = (sportLeagueId: string | null | undefined) => menu.find((sport) => sport.leagues.some((each) => each.sportLeagueId === sportLeagueId));
  const linkedSport = sportOf(linkedSportLeagueId);
  const openingLeagueId = linkedSport ? linkedSportLeagueId : favoritesQuery.data?.preferredSportLeagueId;
  const openingSport = sportOf(openingLeagueId);
  const awaitsFavorites = choice.sport === null && linkedSport === undefined && favoritesQuery.isPending;
  const shownSport = awaitsFavorites ? null : choice.sport ?? openingSport ?? menu.at(0) ?? null;
  const shownLeague = awaitsFavorites ? null : choice.league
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
        query={sportLeaguesQuery}
        size="tile"
        testId="create-contest-leagues"
      >
        {() => (
          <div className="md:grid md:grid-cols-[200px_minmax(0,1fr)] md:items-start md:gap-6">
            <SportLeagueColumn choice={shownChoice} className="sticky top-4 max-md:hidden" sports={menu} testId="create-contest-leagues-column" withAllSports={false} />
            <div className="min-w-0 space-y-5">
              <div className="space-y-2 md:hidden">
                <SportChipRow choice={{ sport: shownSport, league: null }} sports={menu} testId="create-contest-sport-chips" withAllSports={false} />
                {shownSport && shownSport.leagues.length > 1 ? (
                  <PageTabs
                    aria-label={displayString('page.contests.createListEvents', { league: shownSport.name })}
                    items={shownSport.leagues.map((each) => ({
                      isActive: each.sportLeagueId === shownLeague?.sportLeagueId,
                      label: each.name,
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
                {({ groups }) => (groups.length === 0 ? (
                  <Notice data-testid="create-contest-no-events" title={displayString('page.contests.createListEmpty', { league: leagueName })} tone="info">
                    {displayString('page.contests.createListEmptyHelp')}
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
