import { useEffect, useMemo, useRef } from 'react';
import { Link } from 'react-router';
import { ContestType, EventPageOfferState } from '@poolmaster/shared/domain';
import type { EventPageDto, EventPageOfferDto } from '@/lib/api';
import { getLogger } from '@/lib/logger';
import { FormatIllustration } from '@/features/contest-types/illustrations';
import { FORMAT_GUIDES } from '@/features/contest-types/format-guides';
import { eventPageCopy } from '@/features/event-pages/event-page-copy';
import { LandingDisclaimer } from '@/features/event-pages/components/landing-disclaimer';
import { LandingSection } from '@/features/event-pages/components/landing-section';
import { StartButton } from '@/features/event-pages/components/start-button';
import type { StartRequest } from '@/features/event-pages/start-path';
import { useEventPagesQuery } from '@/features/event-pages/use-event-pages-query';
import { Chip, Eyebrow, formatDateDisplay, Heading, LinkButton, NumberedSteps, StickyActionBar, Text, Tile, useDisplayPreferences } from '@/features/shared/ui';
import { CLUTCH_CARD_COPY as COPY } from './clutch-card-copy';
import { clutchCardTypes } from './clutch-card-types';

/** A calendar page with one of its Clutch Card offers: the API lists only those offers, and only pages with one. */
interface CalendarEntry {
  page: EventPageDto;
  offer: EventPageOfferDto;
}

function calendarEntries(pages: readonly EventPageDto[]): CalendarEntry[] {
  return pages.flatMap((page) => page.offers.map((offer) => ({ page, offer })));
}

function startRequest({ page, offer }: CalendarEntry): StartRequest {
  return { sportUrlSegment: page.sportUrlSegment, sportLeagueUrlSegment: page.sportLeagueUrlSegment, urlSegment: page.urlSegment, templateId: offer.template.id };
}

function CalendarTile({ entry }: { entry: CalendarEntry }) {
  const displayPreferences = useDisplayPreferences();
  const { page, offer } = entry;
  const isOpen = offer.state === EventPageOfferState.OPEN;
  const testId = `clutch-card-calendar-${page.urlSegment}`;
  return (
    <Link className="block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" data-testid={testId} to={page.path}>
      <Tile className={isOpen ? 'h-full space-y-2 border-primary' : 'h-full space-y-2 border-dashed'} padding="md" variant="interactive">
        <Eyebrow tone="muted">{`${page.sportLeagueName} · ${formatDateDisplay(offer.nextSlot.startDate, displayPreferences)}`}</Eyebrow>
        <Heading level={3} size="xl" variant="card">{eventPageCopy(page).name}</Heading>
        <div className="flex flex-wrap gap-2">
          <Chip data-testid={`${testId}-state`} tone={isOpen ? 'active' : undefined}>{isOpen ? COPY.calendar.open : COPY.calendar.notYet}</Chip>
          <Chip data-testid={`${testId}-closes`}>{`${COPY.calendar.picksClose} ${formatDateDisplay(offer.closesAt, displayPreferences)}`}</Chip>
        </div>
      </Tile>
    </Link>
  );
}

/**
 * The Clutch Card page (`/play/clutch-card`, #2507): a contest-type page, not an event page. Its
 * card types (one per scoring profile, with the formula the API's weights spell) and its calendar
 * come from the event pages read filtered to Clutch Card offers; its words are the approved
 * concept's. With no card on the calendar it still tells the story and points to How to Play.
 */
export function ClutchCardPage() {
  const logger = useMemo(() => getLogger().child({ feature: 'clutch-card-page' }), []);
  const pagesQuery = useEventPagesQuery(undefined, { upcoming: true, contestType: ContestType.CLUTCH_CARD });
  const entries = calendarEntries(pagesQuery.data ?? []);
  const cardTypes = clutchCardTypes(pagesQuery.data ?? []);
  const hero = useRef<HTMLDivElement>(null);
  // The calendar is soonest first, so its first entry is the next card to start.
  const next = entries.at(0);
  const guide = FORMAT_GUIDES[ContestType.CLUTCH_CARD];

  useEffect(() => {
    if (pagesQuery.isError) {
      logger.warn({ action: 'clutchCardPage.list.failed', err: pagesQuery.error }, 'Clutch Card calendar failed to load');
    }
  }, [logger, pagesQuery.error, pagesQuery.isError]);

  // Start the next card to start; with none on the calendar, How to Play lists what's coming.
  const startAction = (testId: string) => (next === undefined
    ? <LinkButton data-testid={testId} to="/how-to-play">{COPY.seeHowToPlay}</LinkButton>
    : <StartButton request={startRequest(next)} testId={testId}>{COPY.start}</StartButton>);

  return (
    <section className="space-y-12 pb-20 md:pb-0" data-testid="clutch-card-page">
      <div className="grid items-center gap-6 md:grid-cols-[1fr_auto]">
        <div className="space-y-4">
          <Eyebrow>{COPY.eyebrow}</Eyebrow>
          <Heading data-testid="clutch-card-tagline" level={1} variant="hero">
            {COPY.tagline}
            <br />
            {COPY.taglineQuestion}
          </Heading>
          <Text as="p" className="max-w-2xl" size="base" variant="meta">{COPY.lede}</Text>
          <div className="flex flex-wrap items-center gap-3" ref={hero}>
            {startAction('clutch-card-start')}
            {cardTypes.length > 0 ? <LinkButton to="#card-types" variant="ghost">{COPY.seeCards}</LinkButton> : null}
          </div>
          <Text as="p" variant="meta">{COPY.heroNote}</Text>
        </div>
        <FormatIllustration className="hidden w-56 md:block" contestType={ContestType.CLUTCH_CARD} />
      </div>

      {cardTypes.length > 0 ? (
        <LandingSection eyebrow={COPY.cardTypes.eyebrow} id="card-types" intro={COPY.cardTypes.intro} testId="clutch-card-types" title={COPY.cardTypes.title}>
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {cardTypes.map((type) => (
              <Tile className="space-y-2" data-testid={`clutch-card-type-${type.code}`} key={type.code} padding="md">
                <Eyebrow tone="muted">{type.leagueNames.join(' · ')}</Eyebrow>
                <Heading level={3} size="xl" variant="card">{type.words.name}</Heading>
                <Text as="p" data-testid={`clutch-card-type-${type.code}-formula`} variant="strong" weight="semibold">{type.formula}</Text>
                {type.words.description ? <Text as="p" variant="meta">{type.words.description}</Text> : null}
              </Tile>
            ))}
          </div>
        </LandingSection>
      ) : null}

      {entries.length > 0 ? (
        <LandingSection eyebrow={COPY.calendar.eyebrow} intro={COPY.calendar.intro} testId="clutch-card-calendar" title={COPY.calendar.title}>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {entries.map((entry) => <CalendarTile entry={entry} key={entry.offer.id} />)}
          </div>
        </LandingSection>
      ) : (
        <Text as="p" data-testid="clutch-card-no-cards" variant="meta">{COPY.noCards}</Text>
      )}

      <LandingSection eyebrow={COPY.why.eyebrow} testId="clutch-card-why" title={COPY.why.title}>
        <div className="grid gap-4 md:grid-cols-2">
          {COPY.why.reasons.map((reason) => (
            <Tile className="space-y-2" key={reason.title} padding="md">
              <Heading level={3} size="lg" variant="card">{reason.title}</Heading>
              <Text as="p" variant="meta">{reason.body}</Text>
            </Tile>
          ))}
        </div>
      </LandingSection>

      <LandingSection eyebrow={COPY.howItPlays.eyebrow} intro={COPY.howItPlays.intro} testId="clutch-card-how-it-plays" title={COPY.howItPlays.title}>
        <NumberedSteps steps={guide.steps.map((step) => ({ title: step }))} />
      </LandingSection>

      <LandingSection eyebrow={COPY.faq.eyebrow} testId="clutch-card-faq" title={COPY.faq.title}>
        <dl className="space-y-4">
          {COPY.faq.items.map((item) => (
            <div key={item.question}>
              <dt className="font-semibold text-foreground">{item.question}</dt>
              <dd className="text-sm text-muted-foreground">{item.answer}</dd>
            </div>
          ))}
        </dl>
      </LandingSection>

      <Tile className="space-y-3 text-center" padding="lg">
        <Heading level={2} variant="display">{COPY.closing.title}</Heading>
        <Text as="p" size="base" variant="meta">{COPY.closing.question}</Text>
        <div className="flex justify-center">{startAction('clutch-card-closing-start')}</div>
      </Tile>

      <LandingDisclaimer testId="clutch-card-disclaimer">{COPY.disclaimer}</LandingDisclaimer>

      <StickyActionBar testId="clutch-card-bar" watch={hero}>
        {startAction('clutch-card-bar-start')}
      </StickyActionBar>
    </section>
  );
}
