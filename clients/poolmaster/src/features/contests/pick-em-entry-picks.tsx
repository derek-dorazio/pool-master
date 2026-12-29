import { displayString } from '@poolmaster/contract/display-strings';
import type { ContestDetailDto } from '@/lib/api';
import { Text, formatDateTimeDisplay, useDisplayPreferences } from '@/features/shared/ui';
import { pickEmBoardGames, pickLabel, reportMissingTeam, teamNameIn, teamNamesOfGames } from './pick-em-board';
import { useGamePicksQuery } from './use-game-picks';

/** The game, then the pick. */
const GRID_COLUMNS = 'minmax(6rem,1fr) minmax(48px,auto)';

/**
 * The viewer's own pick'em entry opened on the entry list (#1751): every game of the week, each
 * with its kickoff and the entry's pick, as the leaderboard will list them once the week is on.
 * The week is its covered slot (18.A0): its games are the ones its picks read gives.
 */
export function PickEmEntryPicks({
  contest,
  entryId,
  slot,
}: {
  contest: Pick<ContestDetailDto, 'id' | 'status'>;
  entryId: string;
  slot: { entrySlotId: string; sportEventId: string };
}) {
  const { sportEventId } = slot;
  const displayPreferences = useDisplayPreferences();
  const picksQuery = useGamePicksQuery(contest, entryId, slot.entrySlotId);
  if (!picksQuery.data) {
    return null;
  }
  // The week's games are its picks read's, each with its teams and result, in its order (#3140).
  const weekGames = picksQuery.data.games;
  const teamName = teamNameIn(teamNamesOfGames(weekGames), reportMissingTeam(sportEventId));
  // A pick'em pick always names a team: only a bracket's names a play-in-fed seat.
  const picks = new Map(weekGames.flatMap((game) => (game.pick?.sportEventParticipantId ? [[game.sportEventRoundMatchId, game.pick.sportEventParticipantId] as const] : [])));
  const games = pickEmBoardGames(weekGames, (startsAt) => formatDateTimeDisplay(startsAt, displayPreferences));
  return (
    <div className="divide-y divide-border" data-testid={`contest-entry-picks-${entryId}`}>
      <div className="grid gap-2 px-4 py-2" style={{ gridTemplateColumns: GRID_COLUMNS }}>
        <Text variant="label">{displayString('page.contests.picksGame')}</Text>
        <Text className="text-right" variant="label">{displayString('page.contests.picksYourPick')}</Text>
      </div>
      {games.map((game) => {
        const pick = picks.get(game.id);
        return (
          <div
            className="grid items-baseline gap-2 px-4 py-2"
            data-testid={`contest-entry-pick-${entryId}-${game.id}`}
            key={game.id}
            style={{ gridTemplateColumns: GRID_COLUMNS }}
          >
            <span className="block min-w-0">
              <Text as="span" className="block truncate" size="sm" tone="default" variant="body">{game.matchup}</Text>
              <Text as="span" className="block" tone="muted" variant="caption">{game.progress}</Text>
            </span>
            <Text className="text-right" data-testid={`contest-entry-pick-value-${entryId}-${game.id}`} size="sm" tone="default" variant="value">
              {pick ? pickLabel(pick, teamName) : '—'}
            </Text>
          </div>
        );
      })}
    </div>
  );
}
