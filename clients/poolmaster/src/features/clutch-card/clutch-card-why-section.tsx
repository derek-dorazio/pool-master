import { LandingSection } from '@/features/event-pages/components/landing-section';
import { SectionCard, Text } from '@/features/shared/ui';
import { CLUTCH_CARD_COPY as COPY } from './clutch-card-copy';

/** Why play a Clutch Card: one card per reason. */
export function ClutchCardWhySection() {
  return (
    <LandingSection eyebrow={COPY.why.eyebrow} testId="clutch-card-why" title={COPY.why.title}>
      <div className="grid gap-4 md:grid-cols-2">
        {COPY.why.reasons.map((reason) => (
          <SectionCard headingLevel={3} key={reason.title} padded title={reason.title}>
            <Text as="p" variant="meta">{reason.body}</Text>
          </SectionCard>
        ))}
      </div>
    </LandingSection>
  );
}
