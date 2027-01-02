import { pathTo } from '@/features/app-shell/navigation/pages';
import { CLUTCH_CARD_PAGE_TYPE } from '@/features/contests/contest-type-table';
import { FormatIllustration } from '@/features/contest-types/components';
import { FORMAT_GUIDES } from '@/features/contest-types/format-guides';
import { LandingSection } from '@/features/event-pages/components';
import { buildStartPath, startRequestOf } from '@/features/event-pages/start-path';
import { useEventPageScoringProfilesQuery, useUpcomingEventPagesQuery } from '@/features/event-pages/use-event-pages-query';
import { actionOf, FaqList, LandingPage, LinkButton, NumberedSteps, QueryState } from '@/features/shared/ui';
import { CLUTCH_CARD_COPY as COPY } from './clutch-card-copy';
import { ClutchCardCalendarSection } from './clutch-card-calendar-section';
import { calendarEntries, clutchCardTypes } from './clutch-card-types';
import { ClutchCardTypesSection } from './clutch-card-types-section';
import { ClutchCardWhySection } from './clutch-card-why-section';

/**
 * The Clutch Card page (`/play/clutch-card`, #2507): a contest-type page, not an event page. Its
 * card types are the API's scoring profiles of the coming Clutch Cards, each with the formula its
 * weights spell, and its calendar the event pages read filtered to Clutch Card offers; its words are the approved
 * concept's. With no card on the calendar it still tells the story and points to How to Play.
 */
export function ClutchCardPage() {
  const pagesQuery = useUpcomingEventPagesQuery(null, CLUTCH_CARD_PAGE_TYPE);
  const scoringQuery = useEventPageScoringProfilesQuery(CLUTCH_CARD_PAGE_TYPE);
  const entries = calendarEntries(pagesQuery.data?.eventPages ?? []);
  const cardTypes = clutchCardTypes(scoringQuery.data?.scoringProfiles ?? []);
  // The calendar is soonest first, so its first entry is the next card to start.
  const next = entries.at(0);
  const guide = FORMAT_GUIDES[CLUTCH_CARD_PAGE_TYPE];

  // Start the next card to start; while none is known, How to Play lists what's coming.
  const start = next === undefined ? { label: COPY.seeHowToPlay, to: pathTo('howToPlay') } : { label: COPY.start, to: buildStartPath(startRequestOf(next.page, next.offer)) };

  return (
    <LandingPage
      hero={{
        action: actionOf.goes({ ...start, testId: 'clutch-card-start' }),
        art: { picture: <FormatIllustration contestType={CLUTCH_CARD_PAGE_TYPE} size="besideIntro" /> },
        eyebrow: COPY.eyebrow,
        line: COPY.lede,
        note: { kind: 'text', text: COPY.heroNote },
        secondAction: cardTypes.length > 0 ? actionOf.goes({ label: COPY.seeCards, to: '#card-types' }) : null,
        title: [COPY.tagline, COPY.taglineQuestion],
      }}
      smallPrint={COPY.disclaimer}
      testId="clutch-card-page"
    >
      <QueryState query={scoringQuery} size="tile" testId="clutch-card-types-read">
        {() => <ClutchCardTypesSection cardTypes={cardTypes} />}
      </QueryState>

      <QueryState query={pagesQuery} size="tile" testId="clutch-card-calendar-read">
        {() => <ClutchCardCalendarSection entries={entries} />}
      </QueryState>

      <ClutchCardWhySection />

      <LandingSection eyebrow={COPY.howItPlays.eyebrow} intro={COPY.howItPlays.intro} testId="clutch-card-how-it-plays" title={COPY.howItPlays.title}>
        <NumberedSteps steps={guide.steps.map((step) => ({ title: step }))} />
      </LandingSection>

      <LandingSection eyebrow={COPY.faq.eyebrow} testId="clutch-card-faq" title={COPY.faq.title}>
        <FaqList items={COPY.faq.items} testId="clutch-card-faq-item" />
      </LandingSection>

      <LandingSection intro={COPY.closing.question} testId="clutch-card-closing" title={COPY.closing.title}>
        <LinkButton data-testid="clutch-card-closing-start" to={start.to}>{start.label}</LinkButton>
      </LandingSection>
    </LandingPage>
  );
}
