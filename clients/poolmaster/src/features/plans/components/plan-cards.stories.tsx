import type { StoryObj } from '@storybook/react-vite';
import { PlanFeatureGroup } from '@poolmaster/contract';
import { Button, Chip, Heading, LinkTile, Tile } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { buildPlanFeatureGroups } from '../test/fixtures';
import { FeatureList } from './feature-list';
import { PlanCards, type PlanCard } from './plan-cards';
import { PlanComparisonTable } from './plan-comparison-table';

const groups = buildPlanFeatureGroups();
const EMAILS = groups.flatMap(({ group, features }) => (group === PlanFeatureGroup.EMAILS ? features : []));
const FREE: PlanCard = {
  plan: {
    plan: 'FREE',
    pricing: 'FREE',
    adds: { comparedWith: null, caps: [{ cap: 'ENTRIES_PER_CONTEST', limit: 20 }, { cap: 'SPORTS_LEAGUES_PER_YEAR', limit: 1 }], features: EMAILS.slice(0, 4) },
  },
  action: { kind: 'goes', label: 'Start free', to: '/', testId: 'story-free' },
  biggerContests: { words: 'Bigger contests: 50 entries $10 · 100 entries $20', note: 'Expanding is free for now.' },
};
const PRO: PlanCard = {
  ...FREE,
  plan: {
    plan: 'PRO',
    pricing: 'FREE_FOR_NOW',
    adds: { comparedWith: 'FREE', caps: [{ cap: 'ENTRIES_PER_CONTEST', limit: 50 }, { cap: 'SPORTS_LEAGUES_PER_YEAR', limit: 3 }], features: [...EMAILS.slice(4), 'CHAMPIONSHIP'] },
  },
};
const PREMIUM: PlanCard = {
  ...FREE,
  plan: {
    plan: 'PREMIUM',
    pricing: 'FREE_FOR_NOW',
    adds: { comparedWith: 'PRO', caps: [{ cap: 'ENTRIES_PER_CONTEST', limit: 100 }, { cap: 'SPORTS_LEAGUES_PER_YEAR', limit: 10 }], features: ['ALL_TIME_SUMMARY'] },
  },
};
const PLATINUM: PlanCard = {
  ...FREE,
  plan: {
    plan: 'PLATINUM',
    pricing: 'FREE_FOR_NOW',
    adds: { comparedWith: 'PREMIUM', caps: [{ cap: 'ENTRIES_PER_CONTEST', limit: null }, { cap: 'SPORTS_LEAGUES_PER_YEAR', limit: null }], features: ['RECORD_BOOK'] },
  },
  action: { kind: 'mark', words: 'Coming soon', testId: 'story-platinum' },
};
const opens = (label: string, isMain: boolean, testId: string) => ({ kind: 'opens', label, isMain, isHeld: false, opens: () => undefined, testId }) as const;

const meta = {
  title: 'Plans/PlanCards',
  component: PlanCards,
  args: { cards: [FREE, PRO, PREMIUM, PLATINUM], featureGroups: groups },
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

/** Three or more features of one group fold into one counted line ("8 more emails"); fewer are named. */
export const FoldedAndNamedFeatures: Story = {
  args: { cards: [PRO, { ...PREMIUM, plan: { ...PREMIUM.plan, adds: { ...PREMIUM.plan.adds, features: EMAILS.slice(0, 2) } } }] },
};
