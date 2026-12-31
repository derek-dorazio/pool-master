import { displayString } from '@poolmaster/contract/display-strings';
import { EventPageOfferState } from '@poolmaster/contract';
import { eventPageCopy, SLOT_DATE_TO_BE_SET } from '@/features/event-pages/event-page-copy';
import { LandingSection } from '@/features/event-pages/components/landing-section';
import { Chip, formatDateDisplay, Heading, LinkTile, Row, Stack, Text, useDisplayPreferences } from '@/features/shared/ui';
import { CLUTCH_CARD_COPY as COPY } from './clutch-card-copy';
import type { CalendarEntry } from './clutch-card-types';

function CalendarCard({ entry }: { entry: CalendarEntry }) {
  const displayPreferences = useDisplayPreferences();
  const { page, offer } = entry;
  const isOpen = offer.state === EventPageOfferState.OPEN;
  const testId = `clutch-card-calendar-${page.urlSegment}`;
  return (
    <LinkTile emphasis={isOpen ? 'featured' : 'normal'} testId={testId} to={page.path}>
      <Stack gap="tight">
        <Heading level={3} variant="card">{eventPageCopy(page).name}</Heading>
        <Text as="p" variant="meta">{`${page.sportLeagueName} · ${formatDateDisplay(offer.nextSlot.startDate, displayPreferences, SLOT_DATE_TO_BE_SET)}`}</Text>
        <Row>
          <Chip data-testid={`${testId}-state`} tone={isOpen ? 'active' : undefined}>{isOpen ? COPY.calendar.open : COPY.calendar.notYet}</Chip>
          <Chip data-testid={`${testId}-closes`}>{offer.closesAt === null ? displayString('word.opensOnceGameTimeSet') : `${COPY.calendar.picksClose} ${formatDateDisplay(offer.closesAt, displayPreferences)}`}</Chip>
        </Row>
      </Stack>
    </LinkTile>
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
