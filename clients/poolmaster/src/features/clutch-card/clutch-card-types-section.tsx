import { LandingSection } from '@/features/event-pages/components/landing-section';
import { SectionCard, Text } from '@/features/shared/ui';
import { CLUTCH_CARD_COPY as COPY } from './clutch-card-copy';
import type { ClutchCardType } from './clutch-card-types';

/** One card per scoring profile, with the formula the API's weights spell and the leagues that use it; nothing while none is offered. */
export function ClutchCardTypesSection({ cardTypes }: { cardTypes: readonly ClutchCardType[] }) {
  if (cardTypes.length === 0) return null;
  return (
    <LandingSection eyebrow={COPY.cardTypes.eyebrow} id="card-types" intro={COPY.cardTypes.intro} testId="clutch-card-types" title={COPY.cardTypes.title}>
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {cardTypes.map((type) => (
          <SectionCard headingLevel={3} key={type.code} padded testId={`clutch-card-type-${type.code}`} title={type.words.name}>
            <Text as="p" variant="meta">{type.leagueNames.join(' · ')}</Text>
            <Text as="p" data-testid={`clutch-card-type-${type.code}-formula`} variant="strong" weight="semibold">{type.formula}</Text>
            {type.words.description ? <Text as="p" variant="meta">{type.words.description}</Text> : null}
          </SectionCard>
        ))}
      </div>
    </LandingSection>
  );
}
