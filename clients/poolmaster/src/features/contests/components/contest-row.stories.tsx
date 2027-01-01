import type { StoryObj } from '@storybook/react-vite';
import { CupContestCount } from '@poolmaster/contract';
import { DataGrid, EnumBadge, SectionCard, SectionRows } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { ContestRow, CurrentContestList } from './index';

const meta = {
  title: 'Contests/ContestRow',
  component: ContestRow,
  decorators: [(Story) => <SectionCard title="Contests"><SectionRows><Story /></SectionRows></SectionCard>],
  args: {
    name: 'Masters Pick 6',
    startsAt: '2027-04-08T12:00:00.000Z',
    testId: 'contest-row',
    to: '/league/BIGDAWGS/contests/contest-1',
  },
  parameters: {
    inventory: [
      {
        piece: { ContestRow },
        kind: 'composite',
        job: 'One contest in a list: its name, when it starts or finished, what kind it is, a note, the status the API sent as its badge, and one figure of the list\'s own. The whole row opens the contest, or nothing where the contest no longer exists.',
        useWhen: 'A cup, a championship year or a team lists the contests in it.',
        notWhen: [
          { when: 'the row offers the viewer their next step in a current contest', use: { CurrentContestList } },
          { when: 'the list needs search, sort or filters', use: { DataGrid } },
          { when: 'the row is about something other than a contest', use: { SectionCard } },
        ],
        builtFrom: [{ SectionCard }, { EnumBadge }],
      },
    ],
  },
} satisfies GalleryMeta<typeof ContestRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A contest to come: when it starts and what kind it is. */
export const Starts: Story = { args: { details: 'PGA Tour' } };

/** A finished contest with its status, who won it and the list's own figure. */
export const Finished: Story = {
  args: {
    completedAt: '2027-04-11T23:00:00.000Z',
    note: 'Won by Birdie Bandits',
    status: { kind: 'status', enumName: 'CupContestCount', value: CupContestCount.COUNTED },
    trailing: '1st · 100 points',
  },
};

/** The contest the viewer came from. */
export const CameFrom: Story = { args: { isHighlighted: true } };

/** A contest that no longer exists opens nothing: a crowned cup keeps its own record of it. */
export const NoLongerExists: Story = { args: { completedAt: '2027-04-11T23:00:00.000Z', to: null } };
