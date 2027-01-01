import type { StoryObj } from '@storybook/react-vite';
import { NumberedSteps, StepStrip } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { HowItWorksSteps, HowItWorksStrip } from './how-it-works';

const meta = {
  title: 'Contest types/HowItWorks',
  component: HowItWorksStrip,
  args: { shownOn: 'phone', testId: 'story-how-it-works' },
  parameters: {
    inventory: [
      {
        piece: { HowItWorksStrip },
        kind: 'composite',
        job: 'How a pool runs, in three steps with their pictures, as a slim strip. A page places it once for a computer and once for a phone (`shownOn`), since it stands in a different place on each.',
        useWhen: 'The steps are a reminder on a page about something else, such as How to Play.',
        notWhen: [
          { when: "the steps are what the page's side column is for, such as beside sign in", use: { HowItWorksSteps } },
          { when: 'the steps are not how a pool runs', use: { StepStrip } },
        ],
        builtFrom: [{ StepStrip }],
      },
      {
        piece: { HowItWorksSteps },
        kind: 'composite',
        job: 'The same three steps with their pictures, three across in compact tiles.',
        useWhen: 'A page introduces the product to someone new to it, such as the sign-in page.',
        notWhen: [
          { when: 'they are a slim reminder', use: { HowItWorksStrip } },
          { when: 'the steps are not how a pool runs', use: { NumberedSteps } },
        ],
        builtFrom: [{ NumberedSteps }],
      },
    ],
  },
} satisfies GalleryMeta<typeof HowItWorksStrip>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Seen at the phone width; the next one at the computer's. */
export const StripOnAPhone: Story = {};
export const StripOnAComputer: Story = { args: { shownOn: 'computer' }, globals: { viewport: { value: 'desktop', isRotated: false } } };
export const BesideSignIn: Story = { render: () => <HowItWorksSteps testId="story-steps" /> };
