import { displayString } from '@poolmaster/contract/display-strings';
import { SimpleTable, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, Text } from '@/features/shared/ui';
import type { SquaresBoardResponse, SquaresScoreLineDto } from '@/lib/api';
import { periodShortName, squaresTeamNames } from './squares-moments';

/** A point count, or a dash for a period not started. */
function points(value: number | null) {
  return value === null ? '–' : String(value);
}

/**
 * The squares Game's score by period (#1758), as the board's score lines give it (#2019): one row
 * per team, the row side first as on the board, with each period's points and the total. The
 * period being played is tinted.
 */
export function SquaresScoreTable({ board }: {
  board: Pick<SquaresBoardResponse, 'columnTeamName' | 'periods' | 'rowTeamName' | 'scoreLines' | 'scoringMoments'>;
}) {
  const { columnTeam, rowTeam } = squaresTeamNames(board);
  const { column, livePeriodNumber, row } = board.scoreLines;
  const periods = board.scoringMoments.map(({ periodNumber }) => ({
    periodNumber,
    name: periodShortName(periodNumber, board.periods.unit),
    isLive: periodNumber === livePeriodNumber,
  }));
  const line = (name: string, side: SquaresScoreLineDto, testId: string) => (
    <TableRow data-testid={testId}>
      <TableHeaderCell scope="row"><Text variant="strong" weight="semibold">{name}</Text></TableHeaderCell>
      {periods.map(({ isLive, periodNumber }, index) => (
        <TableCell data-testid={`${testId}-period-${periodNumber}`} isLive={isLive} key={periodNumber} numeric>
          {points(side.periods[index] ?? null)}
        </TableCell>
      ))}
      <TableCell data-testid={`${testId}-total`} numeric><Text variant="strong" weight="bold">{points(side.total)}</Text></TableCell>
    </TableRow>
  );

  return (
    <SimpleTable columns="labelThenEven" data-testid="squares-score-table" density="compact">
      <caption className="sr-only">{displayString('page.contests.scoreCaption')}</caption>
      <TableHead>
        <tr>
          <TableHeaderCell><span className="sr-only">{displayString('page.contests.scoreTeam')}</span></TableHeaderCell>
          {periods.map(({ isLive, name, periodNumber }) => (
            <TableHeaderCell data-testid={`squares-score-head-${periodNumber}`} isLive={isLive} key={periodNumber} numeric>
              {name}
            </TableHeaderCell>
          ))}
          <TableHeaderCell numeric>{displayString('page.contests.scoreTotal')}</TableHeaderCell>
        </tr>
      </TableHead>
      <TableBody>
        {line(rowTeam, row, 'squares-score-away')}
        {line(columnTeam, column, 'squares-score-home')}
      </TableBody>
    </SimpleTable>
  );
}
