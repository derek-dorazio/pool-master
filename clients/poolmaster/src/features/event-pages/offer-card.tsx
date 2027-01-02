import { displayString } from '@poolmaster/contract/display-strings';
import type { EventPageDto, EventPageOfferDto } from '@/lib/api';
import { actionOf, Chip, PanelCard, PlainList, Row, Stack, Text } from '@/features/shared/ui';
import { eventPageOfferCopy, type EventPageCopy } from './event-page-copy';
import { buildStartPath, startRequestOf } from './start-path';

/** One way to play an event: its contest type, how it plays and the setup it starts as. One the API says cannot be set up yet says when it opens. */
export function OfferCard({ copy, offer, page }: { copy: EventPageCopy; offer: EventPageOfferDto; page: EventPageDto }) {
  const { contestTypeName, facts, line, opensWhen } = eventPageOfferCopy(copy, offer);
  const canSetUp = offer.setUpRefusal === null;
  const testId = `event-page-offer-${offer.template.templateKey}`;
  return (
    <PanelCard
      data-testid={testId}
      emphasis={offer.isPrimary ? 'featured' : 'none'}
      foot={actionOf.goes({
        label: canSetUp ? displayString('page.eventPages.eventStartWith', { contestType: contestTypeName }) : displayString('page.eventPages.eventStartYourLeague'),
        testId: `${testId}-start`,
        to: buildStartPath(startRequestOf(page, offer)),
      })}
      title={contestTypeName}
    >
      <Stack>
        <Text as="p" variant="strong" weight="semibold">{displayString('page.eventPages.eventStartsAs', { name: offer.template.name })}</Text>
        <Text as="p" variant="meta">{line}</Text>
        {facts.length > 0 ? <PlainList dense items={facts} /> : null}
        {canSetUp ? null : (
          <Stack gap="tight">
            <Row><Chip data-testid={`${testId}-opens`}>{displayString('page.eventPages.eventOpensWhen', { when: opensWhen })}</Chip></Row>
            <Text as="p" variant="meta">{displayString('page.eventPages.eventEmailYou')}</Text>
          </Stack>
        )}
      </Stack>
    </PanelCard>
  );
}
