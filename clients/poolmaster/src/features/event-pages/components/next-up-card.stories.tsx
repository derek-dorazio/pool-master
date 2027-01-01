import type { StoryObj } from '@storybook/react-vite';
import { Eyebrow, Heading, HeroTile, LinkButton, LinkTile, PanelCard } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { NextUpCard } from './next-up-card';

const meta = {
  title: 'Event pages/NextUpCard',
  component: NextUpCard,
  args: { actionLabel: 'See ways to play', name: 'Super Bowl', testId: 'next-up', to: '/' },
  parameters: {
    inventory: [
      {
        piece: { NextUpCard },
        kind: 'composite',
        job: 'What comes next on the calendar: its name and a button to its own page.',
        useWhen: 'A landing page points at the one event that follows it.',
        notWhen: [
          { when: 'there are several events to choose from', use: { LinkTile } },
          { when: "it is a contest that matters now on a league's home", use: { HeroTile } },
        ],
        builtFrom: [{ PanelCard }, { Eyebrow }, { Heading }, { LinkButton }],
      },
    ],
  },
} satisfies GalleryMeta<typeof NextUpCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const LongName: Story = { args: { name: "NCAA Division I Women's Basketball Championship" } };
