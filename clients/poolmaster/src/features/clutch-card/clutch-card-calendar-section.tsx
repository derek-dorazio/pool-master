import { displayString } from '@poolmaster/contract/display-strings';
import { eventPageCopy, SLOT_DATE_TO_BE_SET } from '@/features/event-pages/event-page-copy';
import { LandingSection } from '@/features/event-pages/components';
import { Chip, DateDisplay, EnumBadge, Grid, Heading, LinkTile, Row, Stack, Text } from '@/features/shared/ui';
import { CLUTCH_CARD_COPY as COPY } from './clutch-card-copy';
import type { CalendarEntry } from './clutch-card-types';

/** One coming Clutch Card: its event, when it is, and whether it can be set up yet. */
function CalendarCard({ entry }: { entry: CalendarEntry }) {
  const { page, offer } = entry;
  const testId = `clutch-card-calendar-${page.urlSegment}`;
  return (
    <LinkTile emphasis={offer.setUpRefusal === null ? 'featured' : 'normal'} testId={testId} to={page.path}>
      <Stack gap="tight">
        <Heading level={3} variant="card">{eventPageCopy(page).name}</Heading>
        <Text as="p" variant="meta">{page.sportLeagueName} · <DateDisplay emptyLabel={SLOT_DATE_TO_BE_SET} timeStyle={null} tone="inherit" value={offer.nextSlot.startDate} /></Text>
        <Row>
          <EnumBadge enum="EventPageOfferState" testId={`${testId}-state`} value={offer.state} />
          {/* The words and the date are one line of their own: the chip's row would drop the space between them. */}
          <Chip data-testid={`${testId}-closes`}>{offer.closesAt === null ? displayString('word.opensOnceGameTimeSet') : <Text size="inherit" tone="inherit">{COPY.calendar.picksClose} <DateDisplay tone="inherit" value={offer.closesAt} /></Text>}</Chip>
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
      <Grid columns={3}>
        {entries.map((entry) => <CalendarCard entry={entry} key={entry.offer.id} />)}
      </Grid>
    </LandingSection>
  );
}
