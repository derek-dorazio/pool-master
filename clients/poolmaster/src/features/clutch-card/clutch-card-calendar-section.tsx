import { displayString } from '@poolmaster/contract/display-strings';
import { Link } from 'react-router';
import { EventPageOfferState } from '@poolmaster/contract';
import { eventPageCopy, SLOT_DATE_TO_BE_SET } from '@/features/event-pages/event-page-copy';
import { LandingSection } from '@/features/event-pages/components/landing-section';
import { Chip, formatDateDisplay, SectionCard, Text, useDisplayPreferences } from '@/features/shared/ui';
import { CLUTCH_CARD_COPY as COPY } from './clutch-card-copy';
import type { CalendarEntry } from './clutch-card-types';

function CalendarCard({ entry }: { entry: CalendarEntry }) {
  const displayPreferences = useDisplayPreferences();
  const { page, offer } = entry;
  const isOpen = offer.state === EventPageOfferState.OPEN;
  const testId = `clutch-card-calendar-${page.urlSegment}`;
  return (
    <Link className="block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" data-testid={testId} to={page.path}>
      <SectionCard className={isOpen ? 'h-full border-primary' : 'h-full border-dashed'} headingLevel={3} padded title={eventPageCopy(page).name}>
        <Text as="p" variant="meta">{`${page.sportLeagueName} · ${formatDateDisplay(offer.nextSlot.startDate, displayPreferences, SLOT_DATE_TO_BE_SET)}`}</Text>
        <div className="mt-2 flex flex-wrap gap-2">
          <Chip data-testid={`${testId}-state`} tone={isOpen ? 'active' : undefined}>{isOpen ? COPY.calendar.open : COPY.calendar.notYet}</Chip>
          <Chip data-testid={`${testId}-closes`}>{offer.closesAt === null ? displayString('word.opensOnceGameTimeSet') : `${COPY.calendar.picksClose} ${formatDateDisplay(offer.closesAt, displayPreferences)}`}</Chip>
        </div>
      </SectionCard>
    </Link>
  );
}

/** The upcoming pages that offer a Clutch Card, soonest first; with none, a line that more are coming. */
export function ClutchCardCalendarSection({ entries }: { entries: readonly CalendarEntry[] }) {
  if (entries.length === 0) return <Text as="p" data-testid="clutch-card-no-cards" variant="meta">{COPY.noCards}</Text>;
  return (
    <LandingSection eyebrow={COPY.calendar.eyebrow} intro={COPY.calendar.intro} testId="clutch-card-calendar" title={COPY.calendar.title}>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {entries.map((entry) => <CalendarCard entry={entry} key={entry.offer.id} />)}
      </div>
    </LandingSection>
  );
}
