import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { LineupValue, SportNoun } from '@poolmaster/contract';
import type { ContestEntryParticipantDetailDto } from '@/lib/api';
import { SectionBody, SimpleTable, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, Text } from '@/features/shared/ui';
import { upperFirst } from '@/lib/upper-first';
import { pickValue } from './pick-value';

/**
 * A lineup entry's picks, opened under the viewer's own row on the contest page before it goes
 * live (#1740): one row per pick on the leaderboard's pick-row grid, with its tier in a tiered
 * contest, its price in a budget one, and nothing beside it in a random draw. No scores yet.
 */
export function EntryLineupPicks({
  entryId,
  lineupValue,
  noun,
  picks,
}: {
  entryId: string;
  /** The value the API says each pick shows (`ContestEntryDetailDto.lineupValue`). */
  lineupValue: LineupValue | null;
  noun: SportNoun;
  /** The entry's picks in the event shown, in the API's lineup order, each with its tier or price (#3140). */
  picks: readonly ContestEntryParticipantDetailDto[];
}) {
  if (picks.length === 0) {
    return <SectionBody><Text as="p" variant="meta">{displayString('page.contests.lineupNoPicks')}</Text></SectionBody>;
  }
  const participant = upperFirst(noun.one);
  return (
    <SectionBody>
    <SimpleTable aria-label={participant} data-testid={`contest-entry-picks-${entryId}`} density="compact">
      <TableHead>
        <TableRow data-testid={`contest-entry-picks-head-${entryId}`}>
          <TableHeaderCell>{participant}</TableHeaderCell>
          {lineupValue === null ? null : <TableHeaderCell align="right">{enumLabel('LineupValue', lineupValue)}</TableHeaderCell>}
        </TableRow>
      </TableHead>
      <TableBody>
        {picks.map((pick) => (
          <TableRow data-testid={`contest-entry-pick-${entryId}-${pick.participantId}`} key={pick.pickId}>
            <TableCell>{pick.participantName}</TableCell>
            {lineupValue === null ? null : <TableCell align="right" data-testid={`contest-entry-pick-value-${entryId}-${pick.participantId}`}>{pickValue(pick)}</TableCell>}
          </TableRow>
        ))}
      </TableBody>
    </SimpleTable>
    </SectionBody>
  );
}
