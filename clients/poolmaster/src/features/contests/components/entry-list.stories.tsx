import type { ComponentProps } from 'react';
import type { StoryObj } from '@storybook/react-vite';
import { EnumBadge, ExpandableRow, LoadingState, MineMarker, SectionCard, Tile } from '@/features/shared/ui';
import type { ContestEntrySummaryDto } from '@/lib/api';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { ContestPageScene } from '../test/contest-page-scene';
import { listedEntryFixture, openContestFixture, openEntriesFixture, ownEntryFixture } from '../test/entry-list-fixtures';
import { EntryList, EntryRows, SquaresBoard } from './index';

function EntryListStory({ listed, ...props }: ComponentProps<typeof EntryList> & { listed: readonly ContestEntrySummaryDto[] }) {
  return (
    <ContestPageScene contest={props.contest} listed={listed} ownEntry={ownEntryFixture(props.contest)}>
      <EntryList {...props} />
    </ContestPageScene>
  );
}

const contest = openContestFixture();

const meta = {
  title: 'Contests/EntryList',
  component: EntryListStory,
  args: { contest, leagueCode: 'BIGDAWGS', listed: openEntriesFixture() },
  parameters: {
    inventory: [
      {
        piece: { EntryList },
        kind: 'composite',
        job: 'Who has entered a contest before it locks: each entry\'s name and team, and on the viewer\'s own whether the picks are in, Edit and Withdraw while the API allows them, and the picks themselves when pressed. With nobody in yet it offers the first entry. It reads the entries itself, and one entry\'s picks only when its row is opened.',
        useWhen: 'A contest\'s page while its entries are open.',
        notWhen: [
          { when: 'the contest has locked and has a board', use: { EntryRows } },
          { when: 'it is a squares contest, whose entries are the boxes on its board', use: { SquaresBoard } },
        ],
        builtFrom: [{ SectionCard }, { Tile }, { ExpandableRow }, { MineMarker }, { EnumBadge }, { LoadingState }],
      },
    ],
  },
} satisfies GalleryMeta<typeof EntryListStory>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The viewer's own two open on their picks; another team's picks are hidden until the lock. */
export const Entries: Story = {};

/** One pick a week: the row says it, so nothing opens. */
export const OnePickAWeek: Story = {
  args: {
    contest: openContestFixture({ contestType: 'SURVIVOR', board: 'SURVIVOR', myEntryIds: ['entry-1'] }),
    listed: [
      listedEntryFixture(1, 'Birdie Hunters', 'SUBMITTED', { currentPick: { contestSeasonSlotId: contest.coveredSlots[0].contestSeasonSlotId, team: 'Philadelphia Eagles', teamShortName: 'PHI' } }),
      listedEntryFixture(3, 'Chalk Talk'),
    ],
  },
};

/** Nobody in yet, and the viewer can enter. */
export const NobodyIn: Story = { args: { contest: openContestFixture({ myEntryIds: [], canWithdraw: false }), listed: [] } };
