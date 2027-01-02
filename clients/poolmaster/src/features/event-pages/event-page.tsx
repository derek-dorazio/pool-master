import { displayString } from '@poolmaster/contract/display-strings';
import { Navigate, useParams } from 'react-router';
import { sportHeaderImagePath } from '@poolmaster/contract';
import type { EventPageDto, EventPageResponse } from '@/lib/api';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { previewOffer } from '@/features/plans/preview-offer';
import { useLeaguePlansQuery } from '@/features/plans/use-league-plans-query';
import { actionOf, Grid, LandingPage, NumberedSteps, PageByRead, SectionCard, SectionRow, SectionRows, StatusPage, useDisplayPreferences } from '@/features/shared/ui';
import { sportLeagueChoiceSearch } from '@/features/sport-leagues/components';
import { LandingSection } from './components';
import { EVENT_PAGE_ACTIONS, eventPageCopy, SLOT_DATE_TO_BE_SET } from './event-page-copy';
import { primaryOffer } from './event-page-offers';
import { OfferCard } from './offer-card';
import { buildStartPath, startRequestOf } from './start-path';
import { eventPageAtSportAddressRead, eventPageRead } from './use-event-pages-query';

/** The page's three steps to a running pool, as How to Play tells them. */
const readySteps = () => [
  { title: displayString('page.eventPages.readyStartLeagueTitle'), body: displayString('page.eventPages.readyStartLeagueBody') },
  { title: displayString('page.eventPages.readyInviteTitle'), body: displayString('page.eventPages.readyInviteBody') },
  { title: displayString('page.eventPages.readyWatchTitle'), body: displayString('page.eventPages.readyWatchBody') },
];

/** What both addresses of an event page say while the page is read, and when there is none. */
const eventPageWaits = () => ({
  failed: displayString('page.eventPages.eventWeCouldnT'),
  loading: displayString('page.eventPages.eventLoadingTheEvent'),
  testId: 'event-page',
  wayBack: {
    back: { label: EVENT_PAGE_ACTIONS.seeEveryWayToPlay, to: pathTo('howToPlay') },
    notFound: { title: displayString('page.eventPages.eventThisPageHas'), body: displayString('page.eventPages.eventThisEventPage') },
  },
});

/** When the page's event is, and when its entries close; nothing between seasons. */
function eventFacts(page: EventPageDto) {
  const primary = primaryOffer(page);
  if (primary === undefined) return [];
  return [
    { kind: 'date' as const, value: primary.nextSlot.startDate, blank: SLOT_DATE_TO_BE_SET },
    primary.closesAt === null
      ? { kind: 'text' as const, text: displayString('word.opensOnceGameTimeSet') }
      : { kind: 'labelledDate' as const, label: displayString('page.eventPages.eventEntriesClose'), value: primary.closesAt },
  ];
}

/** An active event page: its event, its ways to play, how to get ready, and the event after it. */
function ActiveEventPage({ nextUp, page }: { nextUp: EventPageResponse['nextUp']; page: EventPageDto }) {
  const { locale } = useDisplayPreferences();
  // Only a chip waits on the plans, so the page does not.
  const plansQuery = useLeaguePlansQuery();
  const gift = plansQuery.data ? previewOffer(plansQuery.data, locale) : null;
  const copy = eventPageCopy(page);

  return (
    <LandingPage
      hero={{
        action: actionOf.goes({ label: EVENT_PAGE_ACTIONS.start, testId: 'event-page-start', to: buildStartPath(startRequestOf(page, primaryOffer(page))) }),
        art: { photo: sportHeaderImagePath(page.sportUrlSegment) },
        breadcrumbs: [
          { label: displayString('page.eventPages.eventHowToPlayCrumb'), href: pathTo('howToPlay') },
          { label: page.sportName, href: `${pathTo('howToPlay')}${sportLeagueChoiceSearch(page.sportUrlSegment)}` },
          { label: copy.name },
        ],
        eyebrow: copy.eyebrow,
        facts: eventFacts(page),
        line: copy.hook,
        note: gift === null ? null : { kind: 'offer', text: gift },
        title: copy.name,
      }}
      smallPrint={displayString('page.eventPages.eventNotAffiliated', { league: copy.leagueName })}
      testId="event-page"
    >
      <LandingSection
        intro={page.offers.length === 0 ? displayString('page.eventPages.eventTheNextOne') : displayString('page.eventPages.eventPickOneOr')}
        testId="event-page-offers"
        title={displayString('page.eventPages.eventWaysToPlay', { name: copy.name })}
      >
        <Grid columns={3}>
          {page.offers.map((offer) => <OfferCard copy={copy} key={offer.id} offer={offer} page={page} />)}
        </Grid>
      </LandingSection>

      <LandingSection testId="event-page-steps" title={displayString('page.eventPages.eventReadyBeforeKickoff')}>
        <NumberedSteps steps={readySteps()} />
      </LandingSection>

      {nextUp === null ? null : (
        <SectionCard testId="event-page-next-up" title={displayString('page.eventPages.nextUpNextUp')}>
          <SectionRows>
            <SectionRow facts={displayString('page.eventPages.eventSeeWaysTo')} name={eventPageCopy(nextUp).name} to={nextUp.path} />
          </SectionRows>
        </SectionCard>
      )}
    </LandingPage>
  );
}

/**
 * An event page (#1007, boards 1 and 2), open to every visitor: one event a fan would name and
 * its ways to play, each with when it opens. A retired page goes to its successor, or says it
 * has moved; an address with no page says so too, so an old ad link never dead-ends.
 */
export function EventPage() {
  const { sportUrlSegment = '', sportLeagueUrlSegment = '', urlSegment = '' } = useParams<'sportUrlSegment' | 'sportLeagueUrlSegment' | 'urlSegment'>();
  const waits = eventPageWaits();
  const { back, notFound } = waits.wayBack;
  return (
    <PageByRead {...waits} reads={eventPageRead({ sportUrlSegment, sportLeagueUrlSegment, urlSegment })}>
      {({ eventPage: page, nextUp }) => {
        if (page.isActive) return <ActiveEventPage nextUp={nextUp} page={page} />;
        if (page.redirectTo !== null) return <Navigate replace to={page.redirectTo.path} />;
        return <StatusPage {...notFound} action={actionOf.back(back)} kind="notFound" testId="event-page-not-found" />;
      }}
    </PageByRead>
  );
}

/**
 * An event page's address from before its sport league was in it (#2466), `/play/football/
 * championship-weekend`: shared links and link previews still carry it, so it moves to the
 * page's own path, active or retired. An address with no page has moved, as on the page itself.
 */
export function EventPageAtSportAddress() {
  const { sportUrlSegment = '', urlSegment = '' } = useParams<'sportUrlSegment' | 'urlSegment'>();
  return (
    <PageByRead {...eventPageWaits()} reads={eventPageAtSportAddressRead(sportUrlSegment, urlSegment)}>
      {({ eventPage }) => <Navigate replace to={eventPage.path} />}
    </PageByRead>
  );
}
