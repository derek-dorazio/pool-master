import type { StoryObj } from '@storybook/react-vite';
import { ContestStatus } from '@poolmaster/contract';
import { Button, CheckList, EnumBadge, HeroTile, LinkButton, StageTrack, TimeUntil } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { LifecyclePanel } from './index';

const ANSWERED_AT = '2026-04-03T12:00:00Z';
const AS_OF = { answeredAt: ANSWERED_AT, receivedAt: Date.now() };

const VIEW_IN_LEAGUE = <LinkButton to="/league/BIGDAWGS/contests/contest-1" variant="inverse">View in league</LinkButton>;

const meta = {
  title: 'Contests/LifecyclePanel',
  component: LifecyclePanel,
  args: { status: ContestStatus.OPEN, title: 'Members can enter' },
  parameters: {
    inventory: [
      {
        piece: { LifecyclePanel },
        kind: 'composite',
        job: "Manage contest's navy panel: the contest's lifecycle with its stage marked, one line on where it stands with the rule behind its (?), its numbers or its setup checks, then the stage's actions.",
        useWhen: "The top of a contest's own page in Commissioner tools, at every stage from Set up to Final.",
        notWhen: [
          { when: "a member's home leads with a contest", use: { HeroTile } },
          { when: 'only the stages are wanted, on a card', use: { StageTrack } },
          { when: "a contest's status is one fact among others", use: { EnumBadge } },
        ],
        builtFrom: [{ StageTrack }, { TimeUntil }],
      },
    ],
  },
} satisfies GalleryMeta<typeof LifecyclePanel>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Set up: what is still missing before it can open, in place of numbers. */
export const SetUp: Story = {
  args: {
    actions: <><Button>Open to league</Button><Button variant="inverse">Preview contest entry</Button></>,
    children: (
      <CheckList
        items={[
          { id: 'field', isMet: true, label: '156 golfers in 6 tiers' },
          { id: 'can-open', isMet: false, label: 'The event is not released yet' },
        ]}
        surface="inverse"
      />
    ),
    help: 'Members see nothing until you open it.',
    status: ContestStatus.DRAFT,
    title: 'Not ready to open yet',
  },
};

/** Open: who is still to enter, and the time left, which goes with its label once it has passed. */
export const Open: Story = {
  args: {
    actions: VIEW_IN_LEAGUE,
    help: 'Entries close when the first game starts.',
    stats: [
      { label: 'Yet to enter', testId: 'yet-to-enter', value: '3' },
      { label: 'Until close', testId: 'until-close', until: { at: '2026-04-05T14:00:00Z', asOf: AS_OF } },
    ],
  },
};

/** Live: the play has begun, so there is only the way to the leaderboard. */
export const Live: Story = { args: { actions: VIEW_IN_LEAGUE, status: ContestStatus.ACTIVE, title: 'Under way' } };

/** Final: every stage done but the last, which is where it stays. */
export const Final: Story = { args: { actions: VIEW_IN_LEAGUE, status: ContestStatus.COMPLETED, title: 'Final' } };
