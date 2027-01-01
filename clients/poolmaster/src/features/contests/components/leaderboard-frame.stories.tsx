import type { ComponentProps } from 'react';
import type { StoryObj } from '@storybook/react-vite';
import { Chip, Page, Text, Tile, WinnersBanner } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { ContestPageScene } from '../test/contest-page-scene';
import { finalBoard, rosterContestFixture, rosterLeaderboardFixture } from '../test/leaderboard-fixtures';
import { Leaderboard, LeaderboardFrame } from './index';

function FrameStory(props: ComponentProps<typeof LeaderboardFrame>) {
  return <ContestPageScene contest={props.contest}><LeaderboardFrame {...props} /></ContestPageScene>;
}

const { entries } = finalBoard(rosterLeaderboardFixture());

const meta = {
  title: 'Contests/LeaderboardFrame',
  component: FrameStory,
  args: {
    children: <Tile><Text as="p">The board</Text></Tile>,
    contest: rosterContestFixture(),
    leagueCode: 'BIGDAWGS',
  },
  parameters: {
    inventory: [
      {
        piece: { LeaderboardFrame },
        kind: 'composite',
        job: 'What a live or final contest\'s page says around its board: the contest\'s name and status, the rules in a line, the board\'s notes, when scoring starts while nothing is scored, and once final the winners and an (i) saying the standings are frozen.',
        useWhen: 'A contest\'s board is not a ranked list of entries, as a squares grid is not.',
        notWhen: [
          { when: 'the board ranks entries: it draws this frame itself', use: { Leaderboard } },
          { when: 'the page is not a contest\'s', use: { Page } },
        ],
        builtFrom: [{ WinnersBanner }, { Chip }],
      },
    ],
  },
} satisfies GalleryMeta<typeof FrameStory>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Live, with the rules under the name and a line of the board's own. */
export const Live: Story = {
  args: { summary: 'Best 4 of 6 golfers count', notes: <Text as="p" variant="meta">1 entry still in.</Text> },
};

/** Live with nothing scored yet: a chip says when scoring starts. */
export const NothingScored: Story = { args: { isUnscored: true } };

/** Final, with the winners of the standings it is given. */
export const Final: Story = {
  args: {
    contest: rosterContestFixture({ status: 'COMPLETED' }),
    standings: { entries, isMine: (entry) => entry.id === 'entry-1', scoreOf: (totalText) => totalText },
  },
};
