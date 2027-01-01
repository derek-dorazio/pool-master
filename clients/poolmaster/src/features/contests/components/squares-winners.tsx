import { displayString } from '@poolmaster/contract/display-strings';
import { Check } from 'lucide-react';
import { Icon, MineMarker, SimpleTable, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, Text } from '@/features/shared/ui';
import type { SquaresBoardResponse } from '@/lib/api';
import { EntryDetailsPeek } from '../entry-details-peek';
import { squaresMomentTag, squaresTeamNames } from './squares-moments';

/**
 * A squares board's winners (#711, a table since #1758), one row per scoring moment: its tag (Q1,
 * Q2, Q3, Final), the score that won it, the winning box's numbers, and the entry holding that
 * box with its team's (i), marked as the viewer's with Yours and a tick. A score the Game no longer
 * shows (a result cleared after the box won) is a dash; the box's numbers are its drawn digits.
 */
export function SquaresWinners({ board, leagueCode, leagueId, myEntryIds }: {
  board: Pick<SquaresBoardResponse, 'columnTeamName' | 'digits' | 'entries' | 'periods' | 'rowTeamName' | 'scoringMoments' | 'winners'>;
  leagueCode: string;
  leagueId: string;
  myEntryIds: readonly string[];
}) {
  const { digits } = board;
  const { columnTeam, rowTeam } = squaresTeamNames(board);
  const winnerOf = new Map(board.winners.map((winner) => [winner.periodNumber, winner]));
  const squadIdOf = new Map(board.entries.map((entry) => [entry.contestEntryId, entry.squadId]));
  return (
    <SimpleTable data-testid="squares-winners" density="compact">
      <caption className="sr-only">{displayString('page.contests.winnersCaption')}</caption>
      <TableHead>
        <tr>
          <TableHeaderCell><span className="sr-only">{displayString('page.contests.winnersPeriod')}</span></TableHeaderCell>
          <TableHeaderCell>{displayString('page.contests.winnersScore')}</TableHeaderCell>
          <TableHeaderCell>{displayString('page.contests.winnersBox')}</TableHeaderCell>
          <TableHeaderCell>{displayString('page.contests.winnersWinner')}</TableHeaderCell>
        </tr>
      </TableHead>
      <TableBody>
        {board.scoringMoments.map((moment) => {
          const { periodNumber } = moment;
          const winner = winnerOf.get(periodNumber);
          const winningEntryId = winner?.contestEntryId ?? null;
          const isMine = winningEntryId !== null && myEntryIds.includes(winningEntryId);
          const squadId = winningEntryId === null ? undefined : squadIdOf.get(winningEntryId);
          return (
            <TableRow data-mine={isMine || undefined} data-testid={`squares-winner-${periodNumber}`} isHighlighted={isMine} key={periodNumber}>
              <TableHeaderCell scope="row"><Text variant="strong" weight="semibold">{squaresMomentTag(moment, board.periods.unit)}</Text></TableHeaderCell>
              {winner ? (
                <>
                  <TableCell>{winner.rowScore === null || winner.columnScore === null ? '–' : displayString('page.contests.winnersScoreLine', { rowTeam, rowScore: winner.rowScore, columnTeam, columnScore: winner.columnScore })}</TableCell>
                  <TableCell>{digits ? displayString('page.contests.winnersBoxLine', { rowTeam, rowDigit: digits.rowDigits[winner.rowIndex], columnTeam, columnDigit: digits.columnDigits[winner.columnIndex] }) : '–'}</TableCell>
                  <TableCell>
                    <span className="flex flex-wrap items-center gap-1">
                      <Text variant="strong" weight="semibold">{winner.entryName ?? displayString('page.contests.winnersNoWinner')}</Text>
                      {winner.entryName !== null && squadId ? (
                        <EntryDetailsPeek entryName={winner.entryName} leagueCode={leagueCode} leagueId={leagueId} squadId={squadId} testId={`squares-winner-${periodNumber}-peek`} />
                      ) : null}
                      {isMine ? (
                        <>
                          <MineMarker />
                          <Icon data-testid={`squares-winner-${periodNumber}-won`} icon={Check} size={16} tone="done" />
                          <span className="sr-only">{displayString('page.contests.winnersWon')}</span>
                        </>
                      ) : null}
                    </span>
                  </TableCell>
                </>
              ) : (
                <TableCell colSpan={3}><Text variant="meta">{displayString('page.contests.winnersNotScored')}</Text></TableCell>
              )}
            </TableRow>
          );
        })}
      </TableBody>
    </SimpleTable>
  );
}
