import { useState, type ComponentProps } from 'react';
import type { StoryObj } from '@storybook/react-vite';
import { DataGrid, ExpandableRow, MineMarker, SectionCard, Tile } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { ContestPageScene } from '../test/contest-page-scene';
import { golfLineup, rosterContestFixture, rosterLeaderboardFixture } from '../test/leaderboard-fixtures';
import { EntryList, EntryRows, EntryStandingBody, Leaderboard, SquaresBoard } from './index';

function EntryRowsStory({ search: initial, ...props }: ComponentProps<typeof EntryRows>) {
  const [search, setSearch] = useState(initial);
  return (
    <ContestPageScene contest={props.contest} entries={props.entries} picks={golfLineup()}>
      <EntryRows {...props} onSearch={setSearch} search={search} />
    </ContestPageScene>
  );
}

const contest = rosterContestFixture();
const { entries } = rosterLeaderboardFixture();

const meta = {
  title: 'Contests/EntryRows',
  component: EntryRowsStory,
  args: {
    contest,
    emptyMessage: 'No entries.',
    entries,
    isMine: (entry) => entry.id === 'entry-1',
    leagueCode: 'BIGDAWGS',
    onSearch: () => undefined,
    search: '',
    shownEntries: entries,
    slot: contest.coveredSlots[0],
  },
  parameters: {
    inventory: [
      {
        piece: { EntryRows },
        kind: 'composite',
        job: 'A contest\'s entries in the order sent, each opening in place on its picks in the slot shown, with a search, My entries, and a link on to the entry\'s own page. An entry\'s picks are read when its row is opened and not before.',
        useWhen: 'A ranked board lets the viewer look into an entry without leaving it. The search and My entries are the page\'s read to answer.',
        notWhen: [
          { when: 'entries are still open, so there is no board yet', use: { EntryList } },
          { when: 'it is a squares contest, whose entries are the boxes on its board', use: { SquaresBoard } },
          { when: 'a whole contest page is drawn: it draws these rows itself', use: { Leaderboard } },
          { when: 'the rows need columns to compare, and open on a page of their own', use: { DataGrid } },
        ],
        builtFrom: [{ SectionCard }, { Tile }, { ExpandableRow }, { MineMarker }, { EntryStandingBody }],
      },
    ],
  },
} satisfies GalleryMeta<typeof EntryRowsStory>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every row starts closed, the viewer's own marked. */
export const Rows: Story = {};

/** A board that says something of its own under each name, and what its totals count. */
export const WithNotes: Story = { args: { note: () => '3 right · 1 winning now', totalCaption: 'Weeks' } };

/** The page's read kept no row of the board. */
export const NoMatch: Story = { args: { search: 'nobody', shownEntries: [] } };

/** An empty board says so, with nothing to search. */
export const Empty: Story = { args: { entries: [], shownEntries: [] } };
