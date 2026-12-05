import { displayString } from '@poolmaster/shared/display-strings';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { PlanCap } from '@poolmaster/shared/domain';
import type { EventPageDto, EventPageOfferDto, LeagueDto } from '@/lib/api';
import { hasErrorCode } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useAuth } from '@/features/auth/auth-context';
import { useLeagueContestsQuery } from '@/features/contests/use-league-contests-query';
import { CreateLeagueModal } from '@/features/leagues/create-league-modal';
import { LeagueIcon } from '@/features/leagues/league-icon';
import { buildLeagueAdminContestPath, buildLeagueAdminPlanPath } from '@/features/leagues/league-routing';
import { useLeaguesQuery } from '@/features/leagues/use-leagues-query';
import { sportLeaguesUsedQuery } from '@/features/plans/use-sport-leagues-used';
import {
  Button,
  CopyButton,
  EmptyState,
  ErrorState,
  Eyebrow,
  Heading,
  LinkButton,
  LoadingState,
  refetchFailed,
  Tile,
} from '@/features/shared/ui';
import { EVENT_PAGE_ACTIONS, eventPageCopy, eventPageOfferCopy } from './event-page-copy';
import { buildStartDestination, parseStartRequest, type StartRequest } from './start-path';
import { useEventPageAtAnyAddressQuery } from './use-event-pages-query';

/**
 * What a league can do with the offer: start it, open the contest it already has, or not this
 * year. No action shows until both checks have answered, so Set up never shows on a guess.
 */
function PickerRow({ league, offer, page, request }: { league: LeagueDto; offer: EventPageOfferDto | null; page: EventPageDto; request: StartRequest }) {
  const copy = eventPageCopy(page);
  const logger = useMemo(() => getLogger().child({ feature: 'start-page' }), []);
  const contestsQuery = useLeagueContestsQuery(offer ? league.id : '');
  const cap = league.planEntitlements.caps[PlanCap.SPORTS_LEAGUES_PER_YEAR];
  const isCapCounted = offer !== null && cap !== null;
  const usedQuery = useQuery({ ...sportLeaguesUsedQuery(league.id, offer?.nextSlot.championshipYear ?? null, offer ? [offer.template.sportLeagueId] : []), enabled: isCapCounted });
  const isChecking = (offer !== null && contestsQuery.isPending) || (isCapCounted && usedQuery.isPending);
  const checkError = offer !== null ? contestsQuery.error ?? (isCapCounted ? usedQuery.error : null) : null;
  const testId = `start-league-${league.leagueCode}`;

  useEffect(() => {
    if (checkError) {
      logger.warn({ action: 'start.picker.check.failed', data: { leagueId: league.id }, err: checkError }, 'Start could not check a league against the offer');
    }
  }, [checkError, league.id, logger]);

  const existing = offer
    // poolmaster-allow-list-lookup: the league's current contests (#1161), checked for one already made
    ? (contestsQuery.data ?? []).find((contest) => contest.contestType === offer.template.contestType
      && contest.sportEvents.some((event) => event.sportEventId === offer.nextSlot.sportEventId))
    : undefined;
  // The API answers whether the offer's sports league would put the year over the plan's cap.
  const isCapped = offer !== null && (usedQuery.data?.overCapSportLeagueIds.includes(offer.template.sportLeagueId) ?? false);

  const [description, action] = checkError
    ? [displayString('page.eventPages.startCheckFailed'), null]
    : isChecking
      ? [displayString('page.eventPages.startChecking'), null]
      : existing && offer
        ? [
          displayString('page.eventPages.startAlreadyHas', { contestType: eventPageOfferCopy(copy, offer).contestTypeName, name: copy.name }),
          <LinkButton data-testid={`${testId}-view`} key="view" size="sm" to={buildLeagueAdminContestPath(league.leagueCode, existing.id)} variant="secondary">{displayString('page.eventPages.startView')}</LinkButton>,
        ]
        : isCapped
          ? [
            displayString('page.eventPages.startPlanCapUsed', { cap: String(cap), year: String(offer.nextSlot.championshipYear) }),
            <LinkButton data-testid={`${testId}-plans`} key="plans" size="sm" to={buildLeagueAdminPlanPath(league.leagueCode)} variant="secondary">{displayString('page.eventPages.startSeePlans')}</LinkButton>,
          ]
          : [
            null,
            <LinkButton data-testid={`${testId}-set-up`} key="set-up" size="sm" to={buildStartDestination(league.leagueCode, request, offer)}>{displayString('page.eventPages.startSetUp')}</LinkButton>,
          ];

  return (
    <li className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-background p-4" data-testid={testId}>
      <LeagueIcon iconKey={league.iconKey} />
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-foreground">{league.name}</p>
        {description ? <p className="text-sm text-muted-foreground" data-testid={`${testId}-status`}>{description}</p> : null}
      </div>
      {action}
    </li>
  );
}

/** Copies the event page's link, for a member to send whoever runs their league. */
function ShareWithCommissionerButton({ page }: { page: EventPageDto }) {
  return (
    <CopyButton
      copiedLabel={displayString('page.eventPages.startLinkCopied')}
      failedMessage={displayString('page.eventPages.startCouldnTCopy')}
      label={displayString('page.eventPages.startShareWithYour')}
      testId="start-share-with-commissioner"
      text={`${window.location.origin}${page.path}`}
    />
  );
}

function StartForUser({ request }: { request: StartRequest }) {
  const navigate = useNavigate();
  const logger = useMemo(() => getLogger().child({ feature: 'start-page' }), []);
  const pageQuery = useEventPageAtAnyAddressQuery(request);
  const { query: leaguesQuery, leagues, commissionerLeagueIds } = useLeaguesQuery();
  const [isCreating, setIsCreating] = useState<boolean | null>(null);

  useEffect(() => {
    if (pageQuery.isError || leaguesQuery.isError) {
      logger.warn({ action: 'start.load.failed', err: pageQuery.error ?? leaguesQuery.error }, 'Start could not load the page or the leagues');
    }
  }, [leaguesQuery.error, leaguesQuery.isError, logger, pageQuery.error, pageQuery.isError]);

  if (hasErrorCode(pageQuery.error, 'EVENT_PAGE_NOT_FOUND')) {
    return <IncompleteLink />;
  }
  if (pageQuery.isError || leaguesQuery.isError) {
    return <ErrorState body={displayString('page.eventPages.startWeCouldnT')} onRetry={refetchFailed(pageQuery, leaguesQuery)} testId="start-error" />;
  }
  if (!pageQuery.data || !leagues) {
    return <LoadingState body={displayString('page.eventPages.startGettingYourLeague')} testId="start-loading" />;
  }

  const page = pageQuery.data;
  const copy = eventPageCopy(page);
  const offer = request.templateId
    ? page.offers.find((candidate) => candidate.template.id === request.templateId) ?? null
    : null;
  if (request.templateId && !offer) {
    return (
      <EmptyState
        action={<LinkButton to={page.path}>{displayString('page.eventPages.startSeeWaysToPlay', { name: copy.name })}</LinkButton>}
        body={displayString('page.eventPages.startThatWayTo')}
        testId="start-offer-gone"
        title={displayString('page.eventPages.startThisOneHas')}
      />
    );
  }

  const runs = leagues.filter((league) => league.isActive && commissionerLeagueIds.has(league.id));
  const runsOnlyInactive = !runs.length && leagues.some((league) => commissionerLeagueIds.has(league.id));
  if (runs.length === 1) {
    return <Navigate replace to={buildStartDestination(runs[0].leagueCode, request, offer)} />;
  }

  const offerLabel = offer ? `${eventPageOfferCopy(copy, offer).contestTypeName}: ${offer.template.name}` : copy.name;
  // A new visitor goes straight to naming their league; one with leagues chooses first.
  const showCreate = isCreating ?? leagues.length === 0;

  return (
    <section className="mx-auto max-w-2xl space-y-6" data-testid="start-page">
      <Tile className="space-y-4" padding="lg" radius="panel">
        <Eyebrow>{displayString('page.eventPages.startYoureStarting', { name: copy.name })}</Eyebrow>
        <Heading level={1} variant="display">
          {runs.length ? displayString('page.eventPages.startWhichLeagueIs') : displayString('page.eventPages.startStartYourOwn')}
        </Heading>
        <p className="text-sm text-muted-foreground" data-testid="start-offer">{offerLabel}</p>
        {runs.length ? (
          <ul className="space-y-3" data-testid="start-league-picker">
            {runs.map((league) => <PickerRow key={league.id} league={league} offer={offer} page={page} request={request} />)}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">
            {runsOnlyInactive
              ? displayString('page.eventPages.startTheLeaguesYou')
              : leagues.length
                ? displayString('page.eventPages.startContestsAreStarted')
                : displayString('page.eventPages.startNameYourLeague')}
          </p>
        )}
        <div className="flex flex-wrap gap-3">
          <Button data-testid="start-new-league" onClick={() => setIsCreating(true)} type="button" variant={runs.length ? 'secondary' : 'primary'}>
            {runs.length ? displayString('page.eventPages.startStartANew') : displayString('page.eventPages.startStartYourOwn')}
          </Button>
          {leagues.length > 0 ? <ShareWithCommissionerButton page={page} /> : null}
        </div>
        {runs.length ? (
          <p className="text-xs text-muted-foreground">{displayString('page.eventPages.startOnlyLeaguesWhere')}</p>
        ) : null}
      </Tile>
      <CreateLeagueModal
        isOpen={showCreate}
        nextStep={offer ? displayString('page.eventPages.startNextStepOffer', { contestType: eventPageOfferCopy(copy, offer).contestTypeName, name: copy.name }) : displayString('page.eventPages.startNextStepContests', { name: copy.name })}
        onClose={() => setIsCreating(false)}
        onCreated={(leagueCode) => void navigate(buildStartDestination(leagueCode, request, offer), { replace: true })}
      />
    </section>
  );
}

function IncompleteLink() {
  return (
    <EmptyState
      action={<LinkButton to="/how-to-play">{EVENT_PAGE_ACTIONS.seeEveryWayToPlay}</LinkButton>}
      body={displayString('page.eventPages.startThisStartLink')}
      testId="start-incomplete"
      title={displayString('page.eventPages.startWeCouldnT2')}
    />
  );
}

/**
 * `/start` (#1008, boards 3 and 5): where every event page button goes. It decides where the
 * visitor belongs: sign-up first for a visitor, then their one league's Create contest, a picker
 * of the leagues they run, or a new league. Nothing is created until they press Create.
 */
export function StartPage() {
  const auth = useAuth();
  const location = useLocation();
  const request = useMemo(() => parseStartRequest(location.search), [location.search]);

  if (!request) {
    return <IncompleteLink />;
  }
  if (auth.isLoading) {
    return <LoadingState body={displayString('page.eventPages.startGettingYourLeague')} testId="start-loading" />;
  }
  if (!auth.isAuthenticated) {
    // The choice rides in the return path, held in this tab's history: sign-up and a refresh keep
    // it, a second tab does not.
    return <Navigate replace state={{ authMode: 'register', from: `${location.pathname}${location.search}` }} to="/" />;
  }
  return <StartForUser request={request} />;
}

