import type { StoryObj } from '@storybook/react-vite';
import { Notice, Text } from '@/features/shared/ui';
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
        useWhen: 'The last line of a public landing page about a league or an event.',
        notWhen: [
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
