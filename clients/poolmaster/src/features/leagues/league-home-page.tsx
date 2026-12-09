import { displayString } from '@poolmaster/shared/display-strings';
import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { LeagueRole, PlanFeature } from '@poolmaster/shared/domain';
import { useMyContestEntries } from '@/features/contests/use-contest-entries';
import { useLeagueContestsQuery } from '@/features/contests/use-league-contests-query';
import {
  Notice,
  ErrorState,
  PageHeader,
  LinkButton,
  LoadingState,
  useMinuteClock,
} from '@/features/shared/ui';
import { getLogger } from '@/lib/logger';
import { parseRouteState } from '@/routes/route-state';
import { useLeagueContextGuard } from './league-context-guard';
import { splitHomeContests } from './league-home';
import { useRecentlyFinalContests } from './use-recently-final-contests';
import { useChampionshipCalendarQuery } from '@/features/championships/use-championship-query';
import { CupsCard, MoreContestsCard } from './league-home-cards';
import { ContestHeroes } from './league-home-heroes';
import { LeagueIcon } from './league-icon';
import { buildLeagueTeamPath } from './league-routing';
import { useLeagueContext } from './use-league-context';
import { hasPlanFeature } from '@/features/plans/plan-features';
import { OpensSoonCard } from '@/features/event-pages/opens-soon-card';
import { LeagueSetupGuideCard } from './league-setup-guide-card';
import { useLeagueSetupGuideQuery } from './use-league-setup-guide';

/**
 * League Home: the league's identity once, then its contests (#1763): up to three hero tiles for
 * the contests that matter now (live first, then open by soonest close), then More contests, every
 * other current contest with the viewer's next step on its row and those gone final in the last
 * few days, and the year's cups. Older finished contests are on My team's Past contests.
 * `?focus={contestId}` tints and scrolls to the contest a contest page's breadcrumb came from.
 * A new league's commissioners see its setup guide above the contests until it is done (#2705).
 */
export function LeagueHomePage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const logger = useMemo(() => getLogger().child({ feature: 'league-home-page' }), []);
  const now = useMinuteClock();
  const [searchParams] = useSearchParams();

  // Read once and remembered for this league only, because the effect below drops it from history
  // so Back or a reload does not show the notice again.
  const [teamSetupFailedLeagueCode] = useState(() =>
    parseRouteState(location.state).teamSetupFailed ? leagueCode : null,
  );
  const teamSetupFailed = teamSetupFailedLeagueCode === leagueCode;
  useEffect(() => {
    if (parseRouteState(location.state).teamSetupFailed) {
      void navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
    }
  }, [location.pathname, location.search, location.state, navigate]);

  const { query: leagueQuery, league, viewer } = useLeagueContext(leagueCode);
  const leagueId = league?.id ?? '';
  const contestsQuery = useLeagueContestsQuery(leagueId);

  useEffect(() => {
    if (leagueQuery.isError) {
      logger.warn(
        { action: 'leagueHome.league.failed', data: { leagueCode }, err: leagueQuery.error },
        'League Home failed to load league context',
      );
    }
  }, [leagueCode, leagueQuery.error, leagueQuery.isError, logger]);

  // The setup guide is a commissioner's alone (#2705); a member's Home keeps its own empty state.
  // The setup guide is a commissioner's own onboarding (#2705): it follows the viewer's own
  // membership edge, so a root admin looking in, who manages the league, never reads it.
  const setupGuideShown = useLeagueSetupGuideQuery(leagueId, {
    enabled: viewer.membership?.role === LeagueRole.COMMISSIONER,
  }).data?.isShown === true;
  const myEntries = useMyContestEntries(leagueId, viewer.mySquadId !== null);
  const finals = useRecentlyFinalContests(leagueId, viewer.mySquadId, now);
  // The cups card reads the league's current championship year (#2021), never the clock's.
  const currentYear = useChampionshipCalendarQuery(leagueId).data?.currentYear ?? null;

  const leagueContext = useLeagueContextGuard(leagueQuery, { loadingBody: displayString('page.leagues.homeLoading') });
  if (leagueContext.state === 'blocked' || !league) {
    return leagueContext.element;
  }

  const showDrafts = viewer.managesLeague;
  const { heroes, more } = splitHomeContests(contestsQuery.data ?? [], { showDrafts });
  const focusContestId = searchParams.get('focus');
  const hasTeam = viewer.mySquadId !== null;

  return (
    <section className="space-y-6" data-testid="league-home">
      {teamSetupFailed ? (
        <Notice data-testid="league-team-setup-failed" tone="warning">
          <p>{displayString('page.leagues.homeYouReIn')}</p>
          <LinkButton className="mt-3" size="sm" to={buildLeagueTeamPath(leagueCode)} variant="subtle">
            {displayString('page.leagues.homeSetUpYour')}
          </LinkButton>
        </Notice>
      ) : null}
      {!league.isActive ? (
        <Notice data-testid="league-inactive-banner" title={displayString('page.leagues.homeThisLeagueIs')} tone="warning">
          <p>{displayString('page.leagues.homeYouCanStill')}</p>
        </Notice>
      ) : null}
      {viewer.managesLeague ? <OpensSoonCard leagueCode={leagueCode} /> : null}

      <PageHeader
        description={league.description?.trim() ? (
          <span data-testid="league-home-description">{league.description}</span>
        ) : undefined}
        icon={<LeagueIcon iconKey={league.iconKey} size="lg" />}
        meta={(
          <span data-testid="league-home-counts">
            {displayString('page.leagues.homeMemberCount', { count: league.memberCount })} · {displayString('page.leagues.homeActiveContestCount', { count: league.activeContestCount })}
          </span>
        )}
        testId="league-home-identity"
        title={league.name}
      />

      {contestsQuery.isLoading ? (
        <LoadingState rows={3} body={displayString('page.leagues.homeLoadingContests')} />
      ) : contestsQuery.isError ? (
        <ErrorState body={displayString('page.leagues.homeWeCouldnT')} onRetry={() => void contestsQuery.refetch()} />
      ) : (
        <div className="space-y-5">
          {setupGuideShown ? <LeagueSetupGuideCard leagueCode={leagueCode} leagueId={leagueId} /> : null}
          {heroes.length ? (
            <ContestHeroes
              contests={heroes}
              focusContestId={focusContestId}
              hasTeam={hasTeam}
              leagueCode={leagueCode}
              myEntries={myEntries}
              mySquadId={viewer.mySquadId}
              now={now}
            />
          ) : null}
          <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            {/* The guide replaces the empty contests line while it shows; with contests, both show. */}
            {more.length || finals.length || (!heroes.length && !setupGuideShown) ? (
              <MoreContestsCard
                canExpand={viewer.managesLeague}
                contests={more}
                finals={finals}
                focusContestId={focusContestId}
                hasHeroes={heroes.length > 0}
                hasTeam={hasTeam}
                leagueCode={leagueCode}
                myEntries={myEntries}
              />
            ) : null}
            {hasPlanFeature(league, PlanFeature.CUP_STANDINGS) && currentYear !== null ? (
              <CupsCard
                leagueCode={leagueCode}
                leagueId={leagueId}
                mySquadId={viewer.mySquadId}
                year={currentYear}
              />
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}
