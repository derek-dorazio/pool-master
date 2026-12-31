import type { StoryObj } from '@storybook/react-vite';
import { LinkButton } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { StartButton } from './start-button';

const meta = {
  title: 'Event pages/StartButton',
  component: StartButton,
  args: {
    children: 'Start your league',
    request: { sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'super-bowl', templateId: null },
    testId: 'start',
  },
  parameters: {
    inventory: [
      {
        piece: { StartButton },
        kind: 'primitive',
        job: 'The start button of an event page: it carries the event, and the contest setup when one was chosen, to the start page, which decides where the visitor belongs.',
        useWhen: 'A landing page asks the visitor to start a league or a contest for its event.',
        notWhen: [{ when: 'the button goes anywhere else', use: { LinkButton } }],
        builtFrom: [{ LinkButton }],
      },
    ],
  },
} satisfies GalleryMeta<typeof StartButton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Primary: Story = {};
export const Secondary: Story = { args: { children: "Start with Pick 'Em", variant: 'secondary' } };
export const SmallGhost: Story = { args: { children: 'Start', size: 'sm', variant: 'ghost' } };
