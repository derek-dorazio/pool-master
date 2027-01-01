import type { ComponentProps } from 'react';
import type { StoryObj } from '@storybook/react-vite';
import { SimpleTable, WinnersBanner } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { ContestPageScene } from '../test/contest-page-scene';
import { DRAWN_DIGITS, squaresBoardFixture, squaresContestFixture } from '../test/squares-fixtures';
import { SquaresBoard, SquaresWinners } from './index';

function WinnersStory(props: ComponentProps<typeof SquaresWinners>) {
  return <ContestPageScene contest={squaresContestFixture()}><SquaresWinners {...props} /></ContestPageScene>;
}

const DRAWN = squaresBoardFixture({ claimsOpen: false, digits: DRAWN_DIGITS });

const meta = {
  title: 'Contests/SquaresWinners',
  component: WinnersStory,
  args: {
    board: {
      ...DRAWN,
      winners: [
        { periodNumber: 1, isFinal: false, rowScore: 7, columnScore: 3, rowIndex: 7, columnIndex: 0, contestEntryId: 'entry-1', entryName: 'Morgan’s Madness' },
        { periodNumber: 2, isFinal: false, rowScore: 14, columnScore: 10, rowIndex: 4, columnIndex: 1, contestEntryId: null, entryName: null },
      ],
    },
    leagueCode: 'BIGDAWGS',
    leagueId: 'league-1',
    myEntryIds: ['entry-1'],
  },
  parameters: {
    inventory: [
      {
        piece: { SquaresWinners },
        kind: 'composite',
        job: "Who won each period of a squares contest, from the board's answer: the score, the winning box's numbers, and the entry that held it with its team's (i).",
        useWhen: "A squares contest's numbers are drawn, so each period has or will have a winning box.",
        notWhen: [
          { when: 'the boxes themselves are wanted', use: { SquaresBoard } },
          { when: 'the contest ranks its entries and has one set of winners', use: { WinnersBanner } },
        ],
        builtFrom: [{ SimpleTable }],
      },
    ],
  },
} satisfies GalleryMeta<typeof WinnersStory>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Mid-game: Q1 won by the viewer (Yours and a tick), Q2's box unclaimed ("No winner"), two still to play. */
export const SoFar: Story = {};

/** Every box won by a short-named team: on a phone each (i) still has its own 44px row to be pressed in. */
export const AllWon: Story = {
  args: {
    board: {
      ...DRAWN,
      rowTeamName: 'Jets',
      columnTeamName: 'Rams',
      winners: DRAWN.scoringMoments.map((moment) => ({ ...moment, rowScore: 7, columnScore: 3, rowIndex: 7, columnIndex: 0, contestEntryId: 'entry-2', entryName: 'Aces' })),
    },
  },
};
