import type { StoryObj } from '@storybook/react-vite';
import { FaqList, PlainList, SectionCard } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { FeatureList } from './feature-list';
import { PlanComparisonTable } from './plan-comparison-table';

const meta = {
  title: 'Plans/FeatureList',
  component: FeatureList,
  args: {
    features: ['Championships with custom points', 'Up to 10 sports leagues a year'],
    label: 'Everything in Pro, plus',
  },
  parameters: {
    inventory: [
      {
        piece: { FeatureList },
        kind: 'primitive',
        job: 'What a plan has, or what a lower plan takes away: a small label, then one feature to a line behind a tick or a dash.',
        useWhen: 'A page lists the features of one plan in words, such as on its card or in the question before moving to it.',
        notWhen: [
          { when: 'the plans are compared side by side', use: { PlanComparisonTable } },
          { when: 'the lines are not plan features', use: { PlainList } },
          { when: 'each line is a row of data', use: { SectionCard } },
          { when: 'each line is a question with its answer', use: { FaqList } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof FeatureList>;

export default meta;
type Story = StoryObj<typeof meta>;

/** What a plan adds, on its plan card: primary ticks. */
export const Included: Story = {};

/** What a lower plan hides, on the move-down check: muted dashes and muted names, and what that means behind the (?). */
export const Removed: Story = {
  args: {
    features: ['Championships', 'Custom entry limits'],
    label: 'Locked on Free',
    labelHelp: { about: 'About Locked on Free', text: 'Nothing is deleted. They come back when the league moves up again.' },
    removed: true,
  },
};
