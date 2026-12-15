import { displayString } from '@poolmaster/contract/display-strings';
import { cn, SimpleTable, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, Text } from '@/features/shared/ui';
import type { SquaresScoreLineDto, SquaresScoreLinesDto } from '@/lib/api';

/** A point count, or a dash for a period not started. */
function points(value: number | null) {
  return value === null ? '–' : String(value);
}

/**
 * The squares Game's score by period (#1758), as the board's score lines give it (#2019): one row
 * per team, the row side first as on the board, with each period's points and the total. The
 * period being played is tinted.
 */
export function SquaresScoreTable({
  rowTeamName,
  columnTeamName,
  periodNames,
  score,
}: {
  rowTeamName: string;
  columnTeamName: string;
  /** Each period's short name, first to last. */
  periodNames: readonly string[];
  score: SquaresScoreLinesDto;
}) {
  const liveIndex = score.livePeriodNumber === null ? null : score.livePeriodNumber - 1;
  const tint = (index: number) => (index === liveIndex ? 'bg-done/10' : null);
  const line = (name: string, side: SquaresScoreLineDto, testId: string) => (
    <TableRow data-testid={testId}>
      <TableHeaderCell className="truncate" scope="row"><Text variant="strong" weight="semibold">{name}</Text></TableHeaderCell>
      {side.periods.map((value, index) => (
        <TableCell className={cn(tint(index))} data-testid={`${testId}-period-${index + 1}`} key={periodNames[index]} numeric>
          {points(value)}
        </TableCell>
      ))}
      <TableCell data-testid={`${testId}-total`} numeric><Text variant="strong" weight="bold">{points(side.total)}</Text></TableCell>
    </TableRow>
  );

  return (
    <SimpleTable className="table-fixed" data-testid="squares-score-table" density="compact">
      <caption className="sr-only">{displayString('page.contests.scoreCaption')}</caption>
      <TableHead>
        <tr>
          <TableHeaderCell className="w-2/5"><span className="sr-only">{displayString('page.contests.scoreTeam')}</span></TableHeaderCell>
          {periodNames.map((name, index) => (
            <TableHeaderCell className={cn(tint(index))} data-live={index === liveIndex || undefined} data-testid={`squares-score-head-${index + 1}`} key={name} numeric>
              {name}
            </TableHeaderCell>
          ))}
          <TableHeaderCell numeric>{displayString('page.contests.scoreTotal')}</TableHeaderCell>
        </tr>
      </TableHead>
      <TableBody>
        {line(rowTeamName, score.row, 'squares-score-away')}
        {line(columnTeamName, score.column, 'squares-score-home')}
      </TableBody>
    </SimpleTable>
  );
}
