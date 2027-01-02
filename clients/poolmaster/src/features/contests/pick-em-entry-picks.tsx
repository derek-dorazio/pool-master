import { displayString } from '@poolmaster/contract/display-strings';
import type { ContestDetailDto, GamePicksResponse } from '@/lib/api';
import { QueryState, Text, formatDateTimeDisplay, useDisplayPreferences } from '@/features/shared/ui';
import { teamLabel, teamNamesByFieldRow, teamsOnGames } from '@/lib/game-names';
import { pickEmBoardGames, pickLabel, reportMissingTeam, teamNameIn } from './pick-em-board';
import { pickedTeam } from './pick-em-week';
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
  contest: Pick<ContestDetailDto, 'id'>;
  entryId: string;
  slot: { entrySlotId: string; sportEventId: string };
}) {
  return (
    <QueryState error={displayString('page.contests.listLoadOwnEntryFailed')} loading={displayString('page.contests.listLoadingOwnEntry')} query={useGamePicksQuery(contest, entryId, slot.entrySlotId)} testId={`contest-entry-picks-${entryId}`}>
      {({ games }) => <WeekPicks entryId={entryId} sportEventId={slot.sportEventId} weekGames={games} />}
    </QueryState>
  );
}

/** The week's games, one row each, with the team picked in each. */
function WeekPicks({ entryId, sportEventId, weekGames }: { entryId: string; sportEventId: string; weekGames: GamePicksResponse['games'] }) {
  const displayPreferences = useDisplayPreferences();
  // The week's games are its picks read's, each with its teams and result, in its order (#3140).
  const reportMissing = reportMissingTeam(sportEventId);
  const teamName = teamNameIn(teamNamesByFieldRow(teamsOnGames(weekGames), teamLabel), reportMissing);
  const picks = new Map(weekGames.flatMap((game) => {
    const team = pickedTeam(game);
    // A pick the API puts on neither side is a gap in what it sent: said in the log, not drawn as no pick made.
    if (team === null && game.pick !== null && 'sportEventParticipantId' in game.pick.holder) reportMissing(game.pick.holder.sportEventParticipantId);
    return team ? [[game.sportEventRoundMatchId, team.sportEventParticipantId] as const] : [];
  }));
  const games = pickEmBoardGames(weekGames, (startsAt) => formatDateTimeDisplay(startsAt, displayPreferences));
  return (
    <div className="divide-y divide-border" data-testid={`contest-entry-picks-${entryId}`}>
      <div className="grid gap-2 px-4 py-2" style={{ gridTemplateColumns: GRID_COLUMNS }}>
        <Text variant="label">{displayString('page.contests.picksGame')}</Text>
        <Text align="right" variant="label">{displayString('page.contests.picksYourPick')}</Text>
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
            <div className="min-w-0">
              <Text as="div" tone="default" truncate>{game.matchup}</Text>
              <Text as="div" variant="caption">{game.progress}</Text>
            </div>
            <Text align="right" data-testid={`contest-entry-pick-value-${entryId}-${game.id}`} size="sm" tone="default" variant="value">
              {pick ? pickLabel(pick, teamName) : '—'}
            </Text>
          </div>
        );
      })}
    </div>
  );
}
