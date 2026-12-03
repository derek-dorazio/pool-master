import type { Meta, StoryObj } from '@storybook/react-vite';
import { SquaresScoreTable } from './squares-score-table';

const meta = {
  title: 'Contests/SquaresScoreTable',
  component: SquaresScoreTable,
  args: {
    rowTeamName: 'Chiefs',
    columnTeamName: 'Eagles',
    periodNames: ['Q1', 'Q2', 'Q3', 'Q4'],
    score: {
      row: { periods: [7, 7, 3, null], total: 17 },
      column: { periods: [3, 7, 0, null], total: 10 },
      livePeriodNumber: 3,
    },
  },
  decorators: [(Story) => <div className="max-w-sm"><Story /></div>],
} satisfies Meta<typeof SquaresScoreTable>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Live in Q3: Q3 tinted, Q4 not started. */
export const Live: Story = {};

/** Before kickoff: every period and total a dash. */
export const NotStarted: Story = {
  args: {
    score: {
      row: { periods: [null, null, null, null], total: null },
      column: { periods: [null, null, null, null], total: null },
      livePeriodNumber: null,
    },
  },
};
