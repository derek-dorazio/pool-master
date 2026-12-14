import { displayString } from '@poolmaster/shared/display-strings';
import { ContestType, formatDollars, type SportNoun } from '@poolmaster/shared/domain';
import type { ContestEntryParticipantDetailDto } from '@/lib/api';
import { Text } from '@/features/shared/ui';
import { upperFirst } from '@/lib/upper-first';

/** The name track takes the slack; the value track is the leaderboard's total track. */
const GRID_COLUMNS = 'minmax(6rem,1fr) minmax(48px,auto)';

/** The value column's heading: a tiered lineup's tiers, a budget lineup's prices, and none for any other. */
function valueHeading(contestType: ContestType) {
  switch (contestType) {
    case ContestType.TIERED:
      return displayString('page.contests.lineupTier');
    case ContestType.BUDGET_PICK:
      return displayString('page.contests.lineupPrice');
    case ContestType.RANDOM_DRAW:
    case ContestType.CLUTCH_CARD:
    case ContestType.PICK_EM:
    case ContestType.BRACKET:
    case ContestType.SQUARES:
    case ContestType.SURVIVOR:
      return null;
  }
}

/** A pick's value as the API gives it: its tier in a tiered contest, its price in a budget one, else nothing. */
function pickValue(pick: ContestEntryParticipantDetailDto) {
  if (pick.tierNumber !== null) return String(pick.tierNumber);
  if (pick.price !== null) return formatDollars(pick.price);
  return null;
}

/**
 * A lineup entry's picks, opened under the viewer's own row on the contest page before it goes
 * live (#1740): one row per pick on the leaderboard's pick-row grid, with its tier in a tiered
 * contest, its price in a budget one, and nothing beside it in a random draw. No scores yet.
 */
export function EntryLineupPicks({
  contestType,
  entryId,
  noun,
  picks,
}: {
  contestType: ContestType;
  entryId: string;
  noun: SportNoun;
  /** The entry's picks in the event shown, in the API's lineup order, each with its tier or price (#3140). */
  picks: readonly ContestEntryParticipantDetailDto[];
}) {
  if (picks.length === 0) {
    return <Text as="p" className="px-4 py-3" tone="muted" variant="meta">{displayString('page.contests.lineupNoPicks')}</Text>;
  }
  const heading = valueHeading(contestType);
  return (
    <div className="divide-y divide-border" data-testid={`contest-entry-picks-${entryId}`}>
      <div
        className="grid gap-2 px-4 py-2"
        data-testid={`contest-entry-picks-head-${entryId}`}
        style={{ gridTemplateColumns: GRID_COLUMNS }}
      >
        <Text variant="label">{upperFirst(noun.one)}</Text>
        <Text className="text-right" variant="label">{heading}</Text>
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
            <Text className="min-w-0 truncate" size="sm" tone="default" variant="body">
              {pick.participantName}
            </Text>
            <Text className="text-right" data-testid={`contest-entry-pick-value-${entryId}-${pick.participantId}`} size="sm" tone="default" variant="value">
              {value}
            </Text>
          </div>
        );
      })}
    </div>
  );
}
