import type { StoryObj } from '@storybook/react-vite';
import { ContestEventGroup, ContestType } from '@poolmaster/contract';
import { LinkTile, SectionCard } from '@/features/shared/ui';
import { FormatIllustration } from '@/features/contest-types/components';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { ContestEventTile, ContestRow } from './index';

const ANSWERED_AT = '2026-04-01T12:00:00Z';

const meta = {
  title: 'Contests/ContestEventTile',
  component: ContestEventTile,
  args: {
    asOf: { answeredAt: ANSWERED_AT, receivedAt: Date.now() },
    event: {
      sportEventId: 'event-1',
      name: 'Masters Tournament',
      weekName: null,
      startDate: '2026-04-09T12:00:00Z',
      contestTypes: [
        { contestType: ContestType.TIERED, runningContestIds: [] },
        { contestType: ContestType.BUDGET_PICK, runningContestIds: [] },
        { contestType: ContestType.RANDOM_DRAW, runningContestIds: [] },
      ],
    },
    group: ContestEventGroup.READY,
    leagueCode: 'BIGDAWGS',
  },
  parameters: {
    inventory: [
      {
        piece: { ContestEventTile },
        kind: 'composite',
        job: 'One event a league can set up a contest on: its name, when it starts, and its contest types as small pictures. The name opens Set up; a picture opens it on that type, or, checked, the contest the league already runs of it.',
        useWhen: 'A commissioner chooses the event for a new contest.',
        notWhen: [
          { when: 'it is a contest the league has', use: { ContestRow } },
          { when: 'the event is a fact among others, with nothing to set up', use: { SectionCard } },
        ],
        builtFrom: [{ LinkTile }, { FormatIllustration }],
      },
    ],
  },
} satisfies GalleryMeta<typeof ContestEventTile>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Ready to set up on, with every contest type free. */
export const Ready: Story = {};

/** Coming soon: the paler tile. */
export const ComingSoon: Story = { args: { group: ContestEventGroup.COMING_SOON } };

/** The league already runs a Budget contest on it: its picture is checked and opens that contest. */
export const AlreadyRunning: Story = {
  args: {
    event: {
      ...meta.args.event,
      contestTypes: [
        { contestType: ContestType.TIERED, runningContestIds: [] },
        { contestType: ContestType.BUDGET_PICK, runningContestIds: ['contest-1'] },
      ],
    },
  },
};

/** On a phone the pictures wrap under the name. */
export const OnAPhone: Story = { globals: { viewport: { value: 'phone', isRotated: false } } };
