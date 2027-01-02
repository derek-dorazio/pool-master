import { displayString } from '@poolmaster/contract/display-strings';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { assertNever, LeagueOfferRefusal, PlanCap } from '@poolmaster/contract';
import type { EventPageDto, EventPageOfferDto, LeagueDto } from '@/lib/api';
import { isAddressLeadingNowhere } from './event-page-address';
import { getLogger } from '@/lib/logger';
import { useAuth } from '@/features/auth/auth-context';
import { useContestOfferingAtSlotQuery } from '@/features/contests/use-contest-offering-at-slot-query';
import { CreateLeagueModal } from '@/features/leagues/create-league-modal';
import { buildLeagueAdminContestPath, buildLeagueAdminPlanPath } from '@/features/leagues/league-routing';
import { useLeaguesQuery } from '@/features/leagues/use-leagues-query';
import {
  Button,
  CopyButton,
  EmptyState,
  ErrorState,
  Eyebrow,
  Heading,
  LeagueIcon,
  LinkButton,
  LoadingState,
  PanelCard,
  refetchFailed,
  Stack,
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
  // The API says whether the league already has the offer's contest, by the slots it covers (#2693).
  const atSlotQuery = useContestOfferingAtSlotQuery(offer ? { leagueId: league.id, templateId: offer.template.id, seasonSlotId: offer.nextSlot.seasonSlotId } : null);
  const cap = league.planEntitlements.caps[PlanCap.SPORTS_LEAGUES_PER_YEAR];
  const isChecking = offer !== null && atSlotQuery.isPending;
  const checkError = offer !== null ? atSlotQuery.error : null;
  const testId = `start-league-${league.leagueCode}`;

  useEffect(() => {
    if (checkError) {
      logger.warn({ action: 'start.picker.check.failed', data: { leagueId: league.id }, err: checkError }, 'Start could not check a league against the offer');
    }
  }, [checkError, league.id, logger]);

  const [description, action] = checkError
    ? [displayString('page.eventPages.startCheckFailed'), null]
    : isChecking
      ? [displayString('page.eventPages.startChecking'), null]
      : startRowContent();

  /** The row's line and action, by the one reason the API gives that the league cannot set the offer up. */
  function startRowContent(): [string | null, ReactNode] {
    const setUp = <LinkButton data-testid={`${testId}-set-up`} key="set-up" size="sm" to={buildStartDestination(league.leagueCode, request, offer)}>{displayString('page.eventPages.startSetUp')}</LinkButton>;
    const atSlot = atSlotQuery.data;
    if (offer === null || atSlot === undefined || atSlot.setUpRefusal === null) return [null, setUp];
    switch (atSlot.setUpRefusal) {
      case LeagueOfferRefusal.ALREADY_RUNNING:
        return [
          displayString('page.eventPages.startAlreadyHas', { contestType: eventPageOfferCopy(copy, offer).contestTypeName, name: copy.name }),
          atSlot.existingContestId === null ? null : <LinkButton data-testid={`${testId}-view`} key="view" size="sm" to={buildLeagueAdminContestPath(league.leagueCode, atSlot.existingContestId)} variant="secondary">{displayString('page.eventPages.startView')}</LinkButton>,
        ];
      case LeagueOfferRefusal.SPORTS_LEAGUE_LIMIT_REACHED:
        return [
          displayString('page.eventPages.startPlanCapUsed', { cap: String(cap), year: String(offer.nextSlot.championshipYear) }),
          <LinkButton data-testid={`${testId}-plans`} key="plans" size="sm" to={buildLeagueAdminPlanPath(league.leagueCode)} variant="secondary">{displayString('page.eventPages.startSeePlans')}</LinkButton>,
        ];
      default:
        return assertNever(atSlot.setUpRefusal);
    }
  }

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
  const { query: leaguesQuery, leagues, runningLeagues, runsOnlyInactiveLeagues: runsOnlyInactive } = useLeaguesQuery();
  const [isCreating, setIsCreating] = useState<boolean | null>(null);

  useEffect(() => {
    if (pageQuery.isError || leaguesQuery.isError) {
      logger.warn({ action: 'start.load.failed', err: pageQuery.error ?? leaguesQuery.error }, 'Start could not load the page or the leagues');
    }
  }, [leaguesQuery.error, leaguesQuery.isError, logger, pageQuery.error, pageQuery.isError]);

  if (isAddressLeadingNowhere(pageQuery.error)) {
    return <IncompleteLink />;
  }
  if (pageQuery.isError || leaguesQuery.isError) {
    return <ErrorState body={displayString('page.eventPages.startWeCouldnT')} onRetry={refetchFailed(pageQuery, leaguesQuery)} testId="start-error" />;
  }
  if (!pageQuery.data || !leagues) {
    return <LoadingState body={displayString('page.eventPages.startGettingYourLeague')} testId="start-loading" />;
  }

  const page = pageQuery.data.eventPage;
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

  // The active leagues the viewer runs, and whether they run only inactive ones, as the API answers (#3169).
  const runs = runningLeagues ?? [];
  if (runs.length === 1) {
    return <Navigate replace to={buildStartDestination(runs[0].leagueCode, request, offer)} />;
  }

  const offerLabel = offer ? `${eventPageOfferCopy(copy, offer).contestTypeName}: ${offer.template.name}` : copy.name;
  // A new visitor goes straight to naming their league; one with leagues chooses first.
  const showCreate = isCreating ?? leagues.length === 0;

  return (
    <section className="mx-auto max-w-2xl space-y-6" data-testid="start-page">
      <PanelCard padding="lg">
        <Stack>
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
        </Stack>
      </PanelCard>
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

