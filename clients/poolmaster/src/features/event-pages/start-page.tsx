import { displayString } from '@poolmaster/contract/display-strings';
import { useMemo, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { listLeaguesOptions, type EventPageDto } from '@/lib/api';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { useAuth } from '@/features/auth/auth-context';
import { CreateLeagueModal } from '@/features/leagues/create-league-modal';
import { useLeaguesQuery } from '@/features/leagues/use-leagues-query';
import { actionOf, copyToClipboard, Page, PageByRead, SectionCard, SectionRow, SectionRows, showToast, StatusPage } from '@/features/shared/ui';
import { EVENT_PAGE_ACTIONS, eventPageCopy, eventPageOfferCopy } from './event-page-copy';
import { StartLeagueRow } from './start-league-row';
import { buildStartDestination, parseStartRequest, type StartRequest } from './start-path';
import { eventPageAtAnyAddressRead } from './use-event-pages-query';

/** Where a start that cannot go on leads: every way to play. */
const everyWayToPlay = () => ({ label: EVENT_PAGE_ACTIONS.seeEveryWayToPlay, to: pathTo('howToPlay') });

/** What a start link that names no event says, whether it is incomplete or its event is not there. */
const noEventWords = () => ({ body: displayString('page.eventPages.startThisStartLink'), title: displayString('page.eventPages.startWeCouldnT2') });

/** Copies the event page's link, for a member to send whoever runs their league, or shows it to copy by hand when the browser refuses. */
async function copyPageLink({ path }: EventPageDto) {
  const link = `${window.location.origin}${path}`;
  if (await copyToClipboard(link)) {
    showToast({ title: displayString('page.eventPages.startLinkCopied'), tone: 'success' });
    return;
  }
  showToast({ description: link, title: displayString('page.eventPages.startCouldnTCopy'), tone: 'danger' });
}

/** Where a signed-in person starts the event: their one league, a choice of the leagues they run, or a new league. */
function StartInLeague({ page, request }: { page: EventPageDto; request: StartRequest }) {
  const navigate = useNavigate();
  // The same read the page waited on, with the API's lists of leagues drawn out of it.
  const { leagues = [], runningLeagues = [], runsOnlyInactiveLeagues } = useLeaguesQuery();
  const hasLeagues = leagues.length > 0;
  // A new visitor goes straight to naming their league; one with leagues chooses first.
  const [isCreating, setIsCreating] = useState(!hasLeagues);
  const copy = eventPageCopy(page);
  const offer = page.offers.find((candidate) => candidate.template.id === request.templateId) ?? null;

  if (request.templateId !== null && offer === null) {
    return (
      <StatusPage
        action={actionOf.goes({ label: displayString('page.eventPages.startSeeWaysToPlay', { name: copy.name }), to: page.path })}
        body={displayString('page.eventPages.startThatWayTo')}
        kind="expired"
        testId="start-offer-gone"
        title={displayString('page.eventPages.startThisOneHas')}
      />
    );
  }
  if (runningLeagues.length === 1) {
    return <Navigate replace to={buildStartDestination(runningLeagues[0].leagueCode, request, offer)} />;
  }

  const contestTypeName = offer === null ? null : eventPageOfferCopy(copy, offer).contestTypeName;
  const isChoosing = runningLeagues.length > 0;
  const newLeague = { opens: () => setIsCreating(true), testId: 'start-new-league' };
  const whyNoLeague = runsOnlyInactiveLeagues
    ? displayString('page.eventPages.startTheLeaguesYou')
    : hasLeagues ? displayString('page.eventPages.startContestsAreStarted') : displayString('page.eventPages.startNameYourLeague');

  return (
    <Page
      header={{
        actions: [
          isChoosing
            ? actionOf.opens({ ...newLeague, label: displayString('page.eventPages.startStartANew') })
            : actionOf.create({ ...newLeague, label: displayString('page.eventPages.startStartYourOwn') }),
          ...(hasLeagues ? [actionOf.opens({ label: displayString('page.eventPages.startShareWithYour'), opens: () => void copyPageLink(page), testId: 'start-share-with-commissioner' })] : []),
        ],
        description: isChoosing ? undefined : whyNoLeague,
        facts: [
          { kind: 'text', text: displayString('page.eventPages.startYoureStarting', { name: copy.name }) },
          ...(offer === null ? [] : [{ kind: 'text' as const, text: offer.template.name }]),
        ],
        title: isChoosing ? displayString('page.eventPages.startWhichLeagueIs') : displayString('page.eventPages.startStartYourOwn'),
      }}
      testId="start-page"
    >
      {isChoosing ? (
        <SectionCard help={displayString('page.eventPages.startOnlyLeaguesWhere')} testId="start-leagues" title={displayString('page.eventPages.startLeaguesYouRun')}>
          <SectionRows>
            {runningLeagues.map((league) => (offer === null
              ? <SectionRow key={league.id} name={league.name} testId={`start-league-${league.leagueCode}`} to={buildStartDestination(league.leagueCode, request, null)} />
              : <StartLeagueRow copy={copy} key={league.id} league={league} offer={offer} request={request} />))}
          </SectionRows>
        </SectionCard>
      ) : null}
      <CreateLeagueModal
        isOpen={isCreating}
        nextStep={contestTypeName === null
          ? displayString('page.eventPages.startNextStepContests', { name: copy.name })
          : displayString('page.eventPages.startNextStepOffer', { contestType: contestTypeName, name: copy.name })}
        onClose={() => setIsCreating(false)}
        onCreated={(leagueCode) => void navigate(buildStartDestination(leagueCode, request, offer), { replace: true })}
      />
    </Page>
  );
}

/**
 * `/start` (#1008, boards 3 and 5): where every event page button goes. It decides where the
 * visitor belongs: sign-up first for a visitor, then their one league's Create contest, a picker
 * of the leagues they run, or a new league. Nothing is created until they press Create.
 */
export function StartPage() {
  const { isAuthenticated, isLoading } = useAuth();
  const location = useLocation();
  const request = useMemo(() => parseStartRequest(location.search), [location.search]);

  if (!request) {
    return <StatusPage {...noEventWords()} action={actionOf.goes(everyWayToPlay())} kind="notFound" testId="start-not-found" />;
  }
  if (!isLoading && !isAuthenticated) {
    // The choice rides in the return path, held in this tab's history: sign-up and a refresh keep
    // it, a second tab does not.
    return <Navigate replace state={{ authMode: 'register', from: `${location.pathname}${location.search}` }} to={pathTo('landing')} />;
  }
  return (
    <PageByRead
      failed={displayString('page.eventPages.startWeCouldnT')}
      loading={displayString('page.eventPages.startGettingYourLeague')}
      // The leagues wait for the sign-in to be known, and the page waits for both.
      reads={{ leagues: { ...listLeaguesOptions(), enabled: isAuthenticated }, event: eventPageAtAnyAddressRead(request) }}
      testId="start"
      wayBack={{ leagues: { back: everyWayToPlay() }, event: { back: everyWayToPlay(), notFound: noEventWords() } }}
    >
      {({ event }) => <StartInLeague page={event.eventPage} request={request} />}
    </PageByRead>
  );
}
