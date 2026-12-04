import type { ReactNode } from 'react';
import { SectionCard, Text } from '@/features/shared/ui';
import { CLUTCH_CARD_COPY as COPY } from './clutch-card-copy';

/** The page's last call to start, with the page's start action. */
export function ClutchCardClosingSection({ action }: { action: ReactNode }) {
  return (
    <SectionCard padded testId="clutch-card-closing" title={COPY.closing.title}>
      <div className="space-y-3 text-center">
        <Text as="p" size="base" variant="meta">{COPY.closing.question}</Text>
        <div className="flex justify-center">{action}</div>
      </div>
    </SectionCard>
  );
}
