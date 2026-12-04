import { useEffect, useMemo, useRef } from 'react';
import { ContestType } from '@poolmaster/shared/domain';
import { getLogger } from '@/lib/logger';
import { FormatIllustration } from '@/features/contest-types/illustrations';
import { FORMAT_GUIDES } from '@/features/contest-types/format-guides';
import { LandingDisclaimer } from '@/features/event-pages/components/landing-disclaimer';
import { LandingSection } from '@/features/event-pages/components/landing-section';
import { StartButton } from '@/features/event-pages/components/start-button';
import { useEventPagesQuery } from '@/features/event-pages/use-event-pages-query';
import { Eyebrow, FaqList, Heading, LinkButton, NumberedSteps, StickyActionBar, Text } from '@/features/shared/ui';
import { CLUTCH_CARD_COPY as COPY } from './clutch-card-copy';
import { ClutchCardCalendarSection } from './clutch-card-calendar-section';
import { ClutchCardClosingSection } from './clutch-card-closing-section';
import { calendarEntries, clutchCardTypes, startRequest } from './clutch-card-types';
import { ClutchCardTypesSection } from './clutch-card-types-section';
import { ClutchCardWhySection } from './clutch-card-why-section';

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

      <ClutchCardTypesSection cardTypes={cardTypes} />

      <ClutchCardCalendarSection entries={entries} />

      <ClutchCardWhySection />

      <LandingSection eyebrow={COPY.howItPlays.eyebrow} intro={COPY.howItPlays.intro} testId="clutch-card-how-it-plays" title={COPY.howItPlays.title}>
        <NumberedSteps steps={guide.steps.map((step) => ({ title: step }))} />
      </LandingSection>

      <LandingSection eyebrow={COPY.faq.eyebrow} testId="clutch-card-faq" title={COPY.faq.title}>
        <FaqList items={COPY.faq.items} testId="clutch-card-faq-item" />
      </LandingSection>

      <ClutchCardClosingSection action={startAction('clutch-card-closing-start')} />

      <LandingDisclaimer testId="clutch-card-disclaimer">{COPY.disclaimer}</LandingDisclaimer>

      <StickyActionBar testId="clutch-card-bar" watch={hero}>
        {startAction('clutch-card-bar-start')}
      </StickyActionBar>
    </section>
  );
}
