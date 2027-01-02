import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { LineupValue, SportNoun } from '@poolmaster/contract';
import type { ContestEntryParticipantDetailDto } from '@/lib/api';
import { Text } from '@/features/shared/ui';
import { upperFirst } from '@/lib/upper-first';
import { pickValue } from './pick-value';

/** The name track takes the slack; the value track is the leaderboard's total track. */
const GRID_COLUMNS = 'minmax(6rem,1fr) minmax(48px,auto)';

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
    return <div className="px-4 py-3"><Text as="p" variant="meta">{displayString('page.contests.lineupNoPicks')}</Text></div>;
  }
  const heading = lineupValue === null ? null : enumLabel('LineupValue', lineupValue);
  return (
    <div className="divide-y divide-border" data-testid={`contest-entry-picks-${entryId}`}>
      <div
        className="grid gap-2 px-4 py-2"
        data-testid={`contest-entry-picks-head-${entryId}`}
        style={{ gridTemplateColumns: GRID_COLUMNS }}
      >
        <Text variant="label">{upperFirst(noun.one)}</Text>
        <Text align="right" variant="label">{heading}</Text>
      </div>
      {picks.map((pick) => {
        const value = pickValue(pick);
        return (
          <div
            className="grid items-baseline gap-2 px-4 py-2"
            data-testid={`contest-entry-pick-${entryId}-${pick.participantId}`}
            key={pick.pickId}
            style={{ gridTemplateColumns: GRID_COLUMNS }}
          >
            <Text size="sm" tone="default" truncate variant="body">
              {pick.participantName}
            </Text>
            <Text align="right" data-testid={`contest-entry-pick-value-${entryId}-${pick.participantId}`} size="sm" tone="default" variant="value">
              {value}
            </Text>
          </div>
        );
      })}
    </div>
  );
}
