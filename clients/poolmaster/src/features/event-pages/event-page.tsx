import { displayString } from '@poolmaster/shared/display-strings';
import { useEffect, useMemo, useRef, type ReactElement } from 'react';
import { Navigate, useParams } from 'react-router';
import { EventPageOfferState, isUrlSegment } from '@poolmaster/shared/domain';
import type { EventPageDto, EventPageOfferDto } from '@/lib/api';
import { hasErrorCode } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { previewOffer } from '@/features/plans/preview-offer';
import { useLeaguePlansQuery } from '@/features/plans/use-league-plans-query';
import { Breadcrumbs, Chip, cn, EmptyState, ErrorState, Eyebrow, formatDateDisplay, Heading, LinkButton, LoadingState, NumberedSteps, StickyActionBar, Tile, useDisplayPreferences } from '@/features/shared/ui';
import { LandingDisclaimer } from './components/landing-disclaimer';
import { LandingSection } from './components/landing-section';
import { NextUpCard } from './components/next-up-card';
import { PhotoHero } from './components/photo-hero';
import { StartButton } from './components/start-button';
import { withPrimaryOffer } from './event-page-offers';
import { EVENT_PAGE_ACTIONS, eventPageCopy, eventPageOfferCopy, SLOT_DATE_TO_BE_SET, type EventPageCopy } from './event-page-copy';
import { buildHowToPlaySportPath } from './event-page-paths';
import type { StartRequest } from './start-path';
import { useEventPageAtSportAddressQuery, useEventPageQuery, useEventPagesQuery } from './use-event-pages-query';

/** The page's three steps to a running pool, as How to Play tells them. */
function readySteps(): readonly { title: string; body: string }[] {
  return [
    { title: displayString('page.eventPages.readyStartLeagueTitle'), body: displayString('page.eventPages.readyStartLeagueBody') },
    { title: displayString('page.eventPages.readyInviteTitle'), body: displayString('page.eventPages.readyInviteBody') },
    { title: displayString('page.eventPages.readyWatchTitle'), body: displayString('page.eventPages.readyWatchBody') },
  ];
}

function OfferCard({ copy, offer, page, testId }: { copy: EventPageCopy; offer: EventPageOfferDto; page: EventPageDto; testId: string }) {
  const request: StartRequest = { sportUrlSegment: page.sportUrlSegment, sportLeagueUrlSegment: page.sportLeagueUrlSegment, urlSegment: page.urlSegment, templateId: offer.template.id };
  const offerCopy = eventPageOfferCopy(copy, offer);
  const isOpen = offer.state === EventPageOfferState.OPEN;
  return (
    <Tile className={cn('flex flex-col gap-3', offer.isPrimary ? 'border-primary' : null)} data-testid={testId} padding="md" radius="panel">
      <Heading level={3} variant="card" size="xl">{offerCopy.contestTypeName}</Heading>
      <p className="text-sm font-semibold text-foreground">{displayString('page.eventPages.eventStartsAs', { name: offer.template.name })}</p>
      <p className="text-sm text-muted-foreground">{offerCopy.line}</p>
      {offerCopy.facts.length > 0 ? (
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          {offerCopy.facts.map((fact) => <li key={fact}>{fact}</li>)}
        </ul>
      ) : null}
      <div className="mt-auto flex flex-col items-start gap-2 pt-2">
        {isOpen ? (
          <StartButton request={request} testId={`${testId}-start`} variant="secondary">{displayString('page.eventPages.eventStartWith', { contestType: offerCopy.contestTypeName })}</StartButton>
        ) : (
          <>
            <Chip data-testid={`${testId}-opens`}>{displayString('page.eventPages.eventOpensWhen', { when: offerCopy.opensWhen })}</Chip>
            <StartButton request={request} size="sm" testId={`${testId}-start`} variant="ghost">
              {displayString('page.eventPages.eventStartYourLeague')}
            </StartButton>
          </>
        )}
      </div>
    </Tile>
  );
}

function EventPageContent({ page }: { page: EventPageDto }) {
  const displayPreferences = useDisplayPreferences();
  const copy = eventPageCopy(page);
  const sportName = page.sportName;
  const primary = page.offers.find((offer) => offer.isPrimary);
  const plansQuery = useLeaguePlansQuery();
  const gift = plansQuery.data ? previewOffer(plansQuery.data, displayPreferences.locale) : null;
  const sportPagesQuery = useEventPagesQuery(page.sport, { upcoming: true });
  // poolmaster-allow-list-lookup: the sport's few upcoming event pages, shown as what comes next
  const nextUp = withPrimaryOffer((sportPagesQuery.data ?? []).filter((other) => other.id !== page.id))
    .find(({ primary: other }) => primary === undefined || primary.nextSlot.startDate === null
      || (other.nextSlot.startDate !== null && other.nextSlot.startDate > primary.nextSlot.startDate));
  const startRequest: StartRequest = { sportUrlSegment: page.sportUrlSegment, sportLeagueUrlSegment: page.sportLeagueUrlSegment, urlSegment: page.urlSegment, templateId: primary?.template.id ?? null };
  const hero = useRef<HTMLDivElement>(null);

  return (
    <section className="space-y-10 pb-20 md:pb-0" data-testid="event-page">
      <PhotoHero sportUrlSegment={page.sportUrlSegment}>
        <Breadcrumbs items={[{ label: displayString('page.eventPages.eventHowToPlayCrumb'), href: '/how-to-play' }, { label: sportName, href: buildHowToPlaySportPath(page.sportUrlSegment) }, { label: copy.name }]} />
        {copy.eyebrow ? <Eyebrow>{copy.eyebrow}</Eyebrow> : null}
        <Heading data-testid="event-page-name" level={1} variant="hero">{copy.name}</Heading>
        <p className="max-w-2xl text-base text-muted-foreground" data-testid="event-page-hook">{copy.hook}</p>
        {primary ? (
          <div className="flex flex-wrap gap-2" data-testid="event-page-when">
            <Chip>{formatDateDisplay(primary.nextSlot.startDate, displayPreferences, SLOT_DATE_TO_BE_SET)}</Chip>
            <Chip>{copy.picksClose}</Chip>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground" data-testid="event-page-between-seasons">
            {displayString('page.eventPages.eventTheNextOne')}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3" ref={hero}>
          <StartButton request={startRequest} testId="event-page-start">{EVENT_PAGE_ACTIONS.start}</StartButton>
        </div>
        {gift ? <Chip data-testid="event-page-gift" tone="active">{gift}</Chip> : null}
      </PhotoHero>

      {page.offers.length > 0 ? (
        <LandingSection
          intro={displayString('page.eventPages.eventPickOneOr')}
          testId="event-page-offers"
          title={displayString('page.eventPages.eventWaysToPlay', { name: copy.name })}
        >
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {page.offers.map((offer) => (
              <OfferCard copy={copy} key={offer.id} offer={offer} page={page} testId={`event-page-offer-${offer.template.templateKey}`} />
            ))}
          </div>
        </LandingSection>
      ) : null}

      <LandingSection testId="event-page-steps" title={displayString('page.eventPages.eventReadyBeforeKickoff')}>
        <NumberedSteps steps={readySteps()} />
      </LandingSection>

      {nextUp ? (
        <NextUpCard
          actionLabel={displayString('page.eventPages.eventSeeWaysTo')}
          name={eventPageCopy(nextUp.page).name}
          testId="event-page-next-up"
          to={nextUp.page.path}
        />
      ) : null}

      <LandingDisclaimer testId="event-page-disclaimer">{displayString('page.eventPages.eventNotAffiliated', { league: copy.leagueName })}</LandingDisclaimer>

      <StickyActionBar testId="event-page-bar" watch={hero}>
        <StartButton request={startRequest} testId="event-page-bar-start">{EVENT_PAGE_ACTIONS.start}</StartButton>
      </StickyActionBar>
    </section>
  );
}

/** A page that ended, or an address with no page. */
function MovedPage() {
  return (
    <EmptyState
      action={<LinkButton to="/how-to-play">{EVENT_PAGE_ACTIONS.seeEveryWayToPlay}</LinkButton>}
      body={displayString('page.eventPages.eventThisEventPage')}
      testId="event-page-moved"
      title={displayString('page.eventPages.eventThisPageHas')}
    />
  );
}

/**
 * An event page (#1007, boards 1 and 2), open to every visitor: one event a fan would name and
 * its ways to play, each with when it opens. A retired page goes to its successor, or says it
 * has moved; an address with no page says so too, so an old ad link never dead-ends.
 */
export function EventPage() {
  const logger = useMemo(() => getLogger().child({ feature: 'event-page' }), []);
  const { sportUrlSegment = '', sportLeagueUrlSegment = '', urlSegment = '' } = useParams<'sportUrlSegment' | 'sportLeagueUrlSegment' | 'urlSegment'>();
  // An address no page could have is not asked for: it has moved, as a missing page has.
  const isAddress = isUrlSegment(sportUrlSegment) && isUrlSegment(sportLeagueUrlSegment) && isUrlSegment(urlSegment);
  const pageQuery = useEventPageQuery(isAddress ? { sportUrlSegment, sportLeagueUrlSegment, urlSegment } : undefined);
  const isNotFound = !isAddress || hasErrorCode(pageQuery.error, 'EVENT_PAGE_NOT_FOUND');

  useEffect(() => {
    if (pageQuery.isError && !isNotFound) {
      logger.warn({ action: 'eventPage.get.failed', err: pageQuery.error }, 'Event page failed to load');
    }
  }, [isNotFound, logger, pageQuery.error, pageQuery.isError]);

  if (isNotFound) {
    return <MovedPage />;
  }
  const pending = unansweredPageRead(pageQuery);
  if (pending !== null || !pageQuery.data) {
    return pending;
  }
  const page = pageQuery.data;
  if (!page.isActive) {
    return page.redirectTo ? <Navigate replace to={page.redirectTo.path} /> : <MovedPage />;
  }
  return <EventPageContent page={page} />;
}

/**
 * An event page's address from before its sport league was in it (#2466), `/play/football/
 * championship-weekend`: shared links and link previews still carry it, so it moves to the
 * page's own path, active or retired. An address with no page has moved, as on the page itself.
 */
export function EventPageAtSportAddress() {
  const { sportUrlSegment = '', urlSegment = '' } = useParams<'sportUrlSegment' | 'urlSegment'>();
  const isAddress = isUrlSegment(sportUrlSegment) && isUrlSegment(urlSegment);
  const pageQuery = useEventPageAtSportAddressQuery(isAddress ? sportUrlSegment : undefined, urlSegment);

  if (!isAddress || hasErrorCode(pageQuery.error, 'EVENT_PAGE_NOT_FOUND')) {
    return <MovedPage />;
  }
  const pending = unansweredPageRead(pageQuery);
  if (pending !== null || !pageQuery.data) {
    return pending;
  }
  return <Navigate replace to={pageQuery.data.path} />;
}

/** The loading line or the error while a page read has no answer yet; null once it has one. */
function unansweredPageRead(query: { isLoading: boolean; isError: boolean; data?: unknown; refetch: () => unknown }): ReactElement | null {
  if (query.isLoading) {
    return <LoadingState body={displayString('page.eventPages.eventLoadingTheEvent')} />;
  }
  if (query.isError || !query.data) {
    return <ErrorState body={displayString('page.eventPages.eventWeCouldnT')} onRetry={() => void query.refetch()} testId="event-page-error" />;
  }
  return null;
}
