import type { StoryObj } from '@storybook/react-vite';
import { Button, Chip, Heading, LinkTile, Tile } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { FeatureList } from './feature-list';
import { PlanCards, type PlanCard } from './plan-cards';
import { PlanComparisonTable } from './plan-comparison-table';

const FREE: PlanCard = {
  plan: 'FREE',
  price: { words: '$0' },
  action: { kind: 'goes', label: 'Start free', to: '/', testId: 'story-free' },
  adds: null,
  lines: ['Up to 20 entries per contest', '1 sports league a year', 'Every contest type', '4 emails'],
  biggerContests: { words: 'Bigger contests: 50 entries $10 · 100 entries $20', note: 'Expanding is free for now.' },
};
const PRO: PlanCard = {
  ...FREE,
  plan: 'PRO',
  price: { words: 'Free', note: 'for now' },
  adds: 'FREE',
  lines: ['Up to 50 entries per contest', '3 sports leagues a year', '8 more emails', 'League championship'],
};
const PREMIUM: PlanCard = { ...PRO, plan: 'PREMIUM', adds: 'PRO', lines: ['Up to 100 entries per contest', '10 sports leagues a year', 'All years'] };
const PLATINUM: PlanCard = {
  ...PRO,
  plan: 'PLATINUM',
  adds: 'PREMIUM',
  lines: ['Unlimited entries per contest', 'Every sports league, every year', 'Record book'],
  action: { kind: 'mark', words: 'Coming soon', testId: 'story-platinum' },
};
const opens = (label: string, isMain: boolean, testId: string) => ({ kind: 'opens', label, isMain, isHeld: false, opens: () => undefined, testId }) as const;

const meta = {
  title: 'Plans/PlanCards',
  component: PlanCards,
  args: { cards: [FREE, PRO, PREMIUM, PLATINUM] },
  parameters: {
    inventory: [
      {
        piece: { PlanCards },
        kind: 'composite',
        job: 'One card per plan, side by side: its name, who it is for, its price, one action, and what it adds to the plan below.',
        useWhen: 'A page offers every plan to choose from.',
        notWhen: [
          { when: 'the plans are compared limit by limit and feature by feature', use: { PlanComparisonTable } },
          { when: 'only the features of one plan are listed', use: { FeatureList } },
          { when: 'the tiles are links to pages, not plans', use: { LinkTile } },
        ],
        builtFrom: [{ Tile }, { Heading }, { Chip }, { Button }, { FeatureList }],
      },
    ],
  },
} satisfies GalleryMeta<typeof PlanCards>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The public Plans page: each card goes to the start, and a plan not offered yet says so. */
export const ForVisitors: Story = {};

/** A league's own Plan page: its plan is marked, the move up is the gold button, and no bigger contest prices. */
export const ForALeague: Story = {
  args: {
    cards: [
      { ...FREE, biggerContests: undefined, action: opens('Move to Free', false, 'story-to-free') },
      { ...PRO, biggerContests: undefined, action: { kind: 'mark', words: 'Your plan', isCurrent: true, testId: 'story-current' } },
      { ...PREMIUM, biggerContests: undefined, action: opens('Move up to Premium', true, 'story-to-premium') },
      { ...PLATINUM, biggerContests: undefined },
    ],
  },
};
