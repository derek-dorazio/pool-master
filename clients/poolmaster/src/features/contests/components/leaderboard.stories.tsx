import { useState, type ComponentProps } from 'react';
import type { StoryObj } from '@storybook/react-vite';
import { LeaderboardKind } from '@poolmaster/contract';
import { DataGrid, SimpleTable, WinnersBanner } from '@/features/shared/ui';
import type { ContestEntryStandingDetailDto, ContestEntryStandingSummaryDto } from '@/lib/api';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { bracketContestFixture, bracketLeaderboardFixture } from '../test/bracket-fixtures';
import { ContestPageScene } from '../test/contest-page-scene';
import { pickEmPicks, survivorPicks } from '../test/entry-standing-fixtures';
import { answeredRead, bothAnswered, compositeLineup, finalBoard, golfLineup, knockoutLineup, raceLineup, rosterContestFixture, rosterLeaderboardFixture } from '../test/leaderboard-fixtures';
import { pickEmBoardContestFixture, pickEmLeaderboardFixture, survivorLeaderboardFixture } from '../test/pick-em-fixtures';
import { EntryRows, Leaderboard, LeaderboardFrame, type LeaderboardRead } from './index';

/** The page's half of a board: what each entry picked, and the search box's text. */
function LeaderboardStory({ contest, picks, read }: ComponentProps<typeof Leaderboard> & { picks?: ContestEntryStandingDetailDto['picks'] }) {
  const [search, setSearch] = useState('');
  const entries: readonly ContestEntryStandingSummaryDto[] = read.whole.data?.entries ?? [];
  // A bracket's grid searches its own rows.
  const shownRead = read.kind === LeaderboardKind.BRACKET ? read : { ...read, search, onSearch: setSearch };
  return (
    <ContestPageScene contest={contest} entries={entries} picks={picks}>
      <Leaderboard contest={contest} read={shownRead} />
    </ContestPageScene>
  );
}

const meta = {
  title: 'Contests/Leaderboard',
  component: LeaderboardStory,
  parameters: {
    inventory: [
      {
        piece: { Leaderboard },
        kind: 'composite',
        job: 'A contest\'s page once it is live or final, for every ranked board the API sends: the contest\'s name and status, the winners once it is final, the rules in a line, and the entries in the order sent. The board kind the read names decides the rows; the page says nothing about them.',
        useWhen: 'Showing how a contest\'s entries are doing: the page makes the board\'s reads and passes them with the contest. It draws loading and refusals too.',
        notWhen: [
          { when: 'the board is not a ranked list, as a squares grid is not', use: { LeaderboardFrame } },
          { when: 'the winners alone are shown', use: { WinnersBanner } },
          { when: 'the rows are not contest entries', use: { SimpleTable } },
        ],
        builtFrom: [{ LeaderboardFrame }, { EntryRows }, { DataGrid }],
      },
    ],
  },
} satisfies GalleryMeta<typeof LeaderboardStory>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The page's search box and event switcher, whose answers the story does not read again. */
const controls = { search: '', onSearch: () => undefined };
const lineupRead = (board = rosterLeaderboardFixture()): LeaderboardRead => ({ kind: LeaderboardKind.ROSTER, ...bothAnswered(board), ...controls, onShowEvent: () => undefined });

/** A golf lineup, two rounds in. Opening a row shows the entry's golfers, one of them out of the count. */
export const Golf: Story = {
  args: { contest: rosterContestFixture(), picks: golfLineup(), read: lineupRead(rosterLeaderboardFixture({ currentRound: { roundNumber: 2, isComplete: false } })) },
};

/** A lineup in a race: its one column is the finish, provisional until official. */
export const Race: Story = { args: { contest: rosterContestFixture({ sport: 'HORSE_RACING' }), picks: raceLineup(), read: lineupRead() } };

/** A lineup of teams in a knockout: wins, the upset bonus and each team's standing. */
export const Knockout: Story = { args: { contest: rosterContestFixture({ sport: 'BASKETBALL' }), picks: knockoutLineup(), read: lineupRead() } };

/** A lineup of players scored on their stats: games played, with the stats under each name. */
export const PlayerStats: Story = { args: { contest: rosterContestFixture({ sport: 'FOOTBALL', picksPlayers: true }), picks: compositeLineup(), read: lineupRead() } };

/** A pick'em season: picks right and winning now. Opening a row shows the week's picks. */
export const PickEm: Story = {
  args: { contest: pickEmBoardContestFixture({ status: 'ACTIVE' }), picks: pickEmPicks(), read: { kind: LeaderboardKind.PICK_EM, ...bothAnswered(pickEmLeaderboardFixture()), ...controls } },
};

/** A survivor contest: who is in, the week each other entry went out, and each pick once it shows. */
export const Survivor: Story = {
  args: { contest: pickEmBoardContestFixture({ status: 'ACTIVE', contestType: 'SURVIVOR' }), picks: survivorPicks(), read: { kind: LeaderboardKind.SURVIVOR, ...bothAnswered(survivorLeaderboardFixture()), ...controls } },
};

/** A bracket contest: each entry's champion and the most it can still score, each opening on its own page. */
export const Bracket: Story = {
  args: { contest: bracketContestFixture({ status: 'ACTIVE' }), read: { kind: LeaderboardKind.BRACKET, ...bothAnswered(bracketLeaderboardFixture()) } },
};

/** Once the contest is final its winners lead the page, and an (i) beside Final says the standings are frozen. */
export const Final: Story = { args: { contest: rosterContestFixture({ status: 'COMPLETED' }), picks: golfLineup(), read: lineupRead(finalBoard(rosterLeaderboardFixture())) } };

/** Nobody entered: one line, with nothing to search. */
export const NoEntries: Story = { args: { contest: rosterContestFixture(), read: lineupRead(rosterLeaderboardFixture({ entries: [] })) } };

const waiting = { ...answeredRead(undefined), isLoading: true };

/** While the board is read. */
export const Loading: Story = { args: { contest: bracketContestFixture({ status: 'ACTIVE' }), read: { kind: LeaderboardKind.BRACKET, whole: waiting, shown: waiting } } };

const failed = { ...answeredRead(undefined), isError: true, error: new Error('The board could not be read.') };

/** The board could not be read: Try again reads it again. */
export const Failed: Story = { args: { contest: bracketContestFixture({ status: 'ACTIVE' }), read: { kind: LeaderboardKind.BRACKET, whole: failed, shown: failed } } };
