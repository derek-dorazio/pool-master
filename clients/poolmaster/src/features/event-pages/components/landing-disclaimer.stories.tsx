import type { StoryObj } from '@storybook/react-vite';
import { LandingPage, Notice, Text } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { LandingDisclaimer } from './landing-disclaimer';

const meta = {
  title: 'Event pages/LandingDisclaimer',
  component: LandingDisclaimer,
  args: { children: 'Not affiliated with the NFL or any sports league.', testId: 'disclaimer' },
  parameters: {
    inventory: [
      {
        piece: { LandingDisclaimer },
        kind: 'primitive',
        job: 'The small print closing a landing page: whom it is not affiliated with.',
        useWhen: 'Nothing new: the event page holds it until it stands on the landing page frame, and it goes then.',
        notWhen: [
          { when: 'the page is a landing page, whose frame draws its small print', use: { LandingPage } },
          { when: 'the reader must act on it', use: { Notice } },
          { when: 'it is a quiet line anywhere else', use: { Text } },
        ],
        builtFrom: [{ Text }],
      },
    ],
  },
} satisfies GalleryMeta<typeof LandingDisclaimer>;

export default meta;

export const Default: StoryObj<typeof meta> = {};
