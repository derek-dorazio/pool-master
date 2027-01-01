import type { StoryObj } from '@storybook/react-vite';
import { PlanFeatureGroup } from '@poolmaster/contract';
import { DataGrid, HelpTip, SimpleTable } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { buildPlanEntitlements, buildPlanFeatureGroups } from '../test/fixtures';
import { PlanCards } from './plan-cards';
import { PlanComparisonTable } from './plan-comparison-table';

const plans = [
  buildPlanEntitlements({ plan: 'FREE', caps: { ENTRIES_PER_CONTEST: 20, SPORTS_LEAGUES_PER_YEAR: 1 }, features: ['EMAIL_CONTEST_OPENED', 'EMAIL_CONTEST_RESULTS'] }),
  buildPlanEntitlements({ plan: 'PRO', caps: { ENTRIES_PER_CONTEST: 50, SPORTS_LEAGUES_PER_YEAR: 3 }, features: ['EMAIL_CONTEST_OPENED', 'EMAIL_CONTEST_RESULTS', 'CHAMPIONSHIP', 'CUP_STANDINGS'] }),
  buildPlanEntitlements({ plan: 'PREMIUM', caps: { ENTRIES_PER_CONTEST: 100, SPORTS_LEAGUES_PER_YEAR: 10 } }),
  buildPlanEntitlements(),
];

const meta = {
  title: 'Plans/PlanComparisonTable',
  component: PlanComparisonTable,
  args: { plans, featureGroups: buildPlanFeatureGroups(plans), highlightedPlan: 'PREMIUM', initiallyFolded: [PlanFeatureGroup.EMAILS] },
  parameters: {
    inventory: [
      {
        piece: { PlanComparisonTable },
        kind: 'composite',
        job: 'Every plan side by side: its limits, what every plan includes, and each feature with a tick or a dash, a group of features foldable to its counts.',
        useWhen: 'A page lets a person compare the plans in full.',
        notWhen: [
          { when: 'the plans are offered to choose from, with a price and a button each', use: { PlanCards } },
          { when: 'the table compares something other than plans', use: { SimpleTable } },
          { when: 'the rows need search, sort or filters', use: { DataGrid } },
        ],
        builtFrom: [{ SimpleTable }, { HelpTip }],
      },
    ],
  },
} satisfies GalleryMeta<typeof PlanComparisonTable>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The public Plans page: the gifted plan's column is tinted and the emails start folded. */
export const ForVisitors: Story = {};

/** A league's own Plan page: its plan is tinted, and a limit it is over says what it uses. */
export const ForALeague: Story = {
  args: {
    highlightedPlan: 'PRO',
    usage: { capUsage: { ENTRIES_PER_CONTEST: 34, SPORTS_LEAGUES_PER_YEAR: 2 }, plansBelowUse: { ENTRIES_PER_CONTEST: ['FREE'], SPORTS_LEAGUES_PER_YEAR: ['FREE'] } },
  },
};
