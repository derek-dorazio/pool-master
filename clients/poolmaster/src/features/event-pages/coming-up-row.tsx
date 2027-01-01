import { displayString } from '@poolmaster/contract/display-strings';
import type { Sport } from '@poolmaster/contract';
import { Eyebrow, Grid, Heading, LinkTile, SectionCard, Stack, Text, TimeUntil, formatDateDisplay, useDisplayPreferences } from '@/features/shared/ui';
import { asOfRead } from '@/lib/timed-read';
import { eventPageCopy, eventPageOfferCopy, SLOT_DATE_TO_BE_SET } from './event-page-copy';
import { withPrimaryOffer } from './event-page-offers';
import { useUpcomingEventPagesQuery } from './use-event-pages-query';

/** Where a sport's or every sport's Coming up row stops: with every sport, the next three. */
const ALL_SPORTS_LIMIT = 3;

/**
 * How to Play's and the welcome page's Coming up row (#1007, board 4): a card per event page with
 * a slot coming, saying its date and how far off it is, its contest types, and linking to the page. Nothing while the
 * pages load, fail or have nothing coming: the row is a way in, never in the way.
 */
export function ComingUpRow({ sport, testId = 'coming-up' }: { sport?: Sport; testId?: string }) {
  const pagesQuery = useUpcomingEventPagesQuery(sport ?? null);
  const displayPreferences = useDisplayPreferences();
  const asOf = asOfRead(pagesQuery);
  const upcoming = withPrimaryOffer(pagesQuery.data?.eventPages ?? []).slice(0, sport ? undefined : ALL_SPORTS_LIMIT);
  if (upcoming.length === 0) {
    return null;
  }
  return (
    <SectionCard bare testId={testId} title={displayString('page.eventPages.comingUpComingUp')}>
      <Grid columns={3}>
        {upcoming.map(({ page, primary }, index) => {
          const copy = eventPageCopy(page);
          const { hasStarted, startDate } = primary.nextSlot;
          return (
            <LinkTile emphasis={index === 0 ? 'featured' : 'normal'} key={page.id} testId={`${testId}-${page.urlSegment}`} to={page.path}>
              <Stack gap="tight">
                <Eyebrow tone="muted">
                  {hasStarted ? displayString('page.eventPages.startsUnderWay') : formatDateDisplay(startDate, displayPreferences, SLOT_DATE_TO_BE_SET)}
                  {hasStarted || startDate === null ? null : <TimeUntil around={(time) => <> · {time}</>} asOf={asOf} form="days" until={startDate} />}
                </Eyebrow>
                <Heading level={3} variant="card" size="xl">{copy.name}</Heading>
                <Text as="p" variant="meta">{page.offers.map((offer) => eventPageOfferCopy(copy, offer).contestTypeName).join(' · ')}</Text>
                <Text as="p" variant="strong" weight="semibold">{displayString('page.eventPages.comingUpSeeWaysTo')}</Text>
              </Stack>
            </LinkTile>
          );
        })}
      </Grid>
    </SectionCard>
  );
}
