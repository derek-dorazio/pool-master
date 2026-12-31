import type { Meta, StoryObj } from '@storybook/react-vite';
import { SquaresWinners } from './squares-winners';

const meta = {
  title: 'Contests/SquaresWinners',
  component: SquaresWinners,
  args: {
    rowTeamName: 'Chiefs',
    columnTeamName: 'Eagles',
    digits: { rowDigits: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], columnDigits: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], drawnAt: '2099-02-07T20:00:00.000Z' },
    leagueCode: 'STORY',
    leagueId: 'league-1',
    myEntryIds: ['e1'],
    squadIdOf: (): string | undefined => undefined,
    moments: [
      { periodNumber: 1, tag: 'Q1', winner: { periodNumber: 1, isFinal: false, rowScore: 7, columnScore: 3, rowIndex: 7, columnIndex: 3, contestEntryId: 'e1', entryName: 'Birdie Bandits 1' } },
      { periodNumber: 2, tag: 'Q2', winner: { periodNumber: 2, isFinal: false, rowScore: 14, columnScore: 10, rowIndex: 4, columnIndex: 0, contestEntryId: null, entryName: null } },
      { periodNumber: 3, tag: 'Q3', winner: null },
      { periodNumber: 4, tag: 'Final', winner: null },
    ],
  },
} satisfies Meta<typeof SquaresWinners>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Mid-game: Q1 won by the viewer (Yours and a tick), Q2's box unclaimed ("No winner"), two still to play. */
export const SoFar: Story = {};

/** Every box won by a short-named team: on a phone each (i) still has its own 44px row to be pressed in. */
export const AllWon: Story = {
  args: {
    rowTeamName: 'Jets',
    columnTeamName: 'Rams',
    squadIdOf: () => 'squad-1',
    moments: ['Q1', 'Q2', 'Q3', 'Final'].map((tag, index) => ({
      periodNumber: index + 1,
      tag,
      winner: { periodNumber: index + 1, isFinal: tag === 'Final', rowScore: 7, columnScore: 3, rowIndex: 7, columnIndex: 3, contestEntryId: `e${index}`, entryName: 'Aces' },
    })),
  },
};
