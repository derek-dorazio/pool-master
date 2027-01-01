import type { StoryObj } from '@storybook/react-vite';
import { SimpleTable } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { squaresBoardFixture } from '../test/squares-fixtures';
import { SquaresScoreTable, SquaresWinners } from './index';

const meta = {
  title: 'Contests/SquaresScoreTable',
  component: SquaresScoreTable,
  args: {
    board: squaresBoardFixture({
      scoreLines: {
        row: { periods: [7, 7, 3, null], total: 17 },
        column: { periods: [3, 7, 0, null], total: 10 },
        livePeriodNumber: 3,
      },
    }),
  },
  decorators: [(Story) => <div className="max-w-sm"><Story /></div>],
  parameters: {
    inventory: [
      {
        piece: { SquaresScoreTable },
        kind: 'composite',
        job: "The score by period of the game a squares contest is played on, from the board's answer: a row per team with each period's points and the total, the period being played tinted.",
        useWhen: "A squares contest's page shows its game's score.",
        notWhen: [
          { when: 'who won each period is wanted', use: { SquaresWinners } },
          { when: 'the rows are not the two teams of a squares board', use: { SimpleTable } },
        ],
        builtFrom: [{ SimpleTable }],
      },
    ],
  },
} satisfies GalleryMeta<typeof SquaresScoreTable>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Live in Q3: Q3 tinted, Q4 not started. */
export const Live: Story = {};

/** Before kickoff: every period and total a dash. */
export const NotStarted: Story = { args: { board: squaresBoardFixture() } };
