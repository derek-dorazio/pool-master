import type { StoryObj } from '@storybook/react-vite';
import { Eyebrow, Heading, NumberedSteps, SectionCard, Text } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { LandingSection } from './landing-section';

const meta = {
  title: 'Event pages/LandingSection',
  component: LandingSection,
  args: {
    children: <NumberedSteps steps={[{ title: 'Create a league' }, { title: 'Invite friends' }, { title: 'Start a contest' }]} />,
    testId: 'section',
    title: 'Ready before kickoff',
  },
  parameters: {
    inventory: [
      {
        piece: { LandingSection },
        kind: 'composite',
        job: 'A section of a landing page: an eyebrow, a display title and an intro over its content, at the address a menu link jumps to.',
        useWhen: 'Each part of a public landing page, such as an event page, Clutch Card, How to Play or Plans.',
        notWhen: [{ when: 'it is a section of a page inside the app', use: { SectionCard } }],
        builtFrom: [{ Eyebrow }, { Heading }, { Text }],
      },
    ],
  },
} satisfies GalleryMeta<typeof LandingSection>;

export default meta;
type Story = StoryObj<typeof meta>;

export const TitleOnly: Story = {};
export const EyebrowAndIntro: Story = {
  args: { eyebrow: 'How it plays', id: 'how-it-plays', intro: 'Pick your team, watch the games, and see who comes out on top.' },
};
