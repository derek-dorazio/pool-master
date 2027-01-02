import { displayString } from '@poolmaster/contract/display-strings';
import type { ContestDetailDto, GamePicksResponse } from '@/lib/api';
import { QueryState, SectionBody, SimpleTable, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, formatDateTimeDisplay, useDisplayPreferences } from '@/features/shared/ui';
import { teamLabel, teamNamesByFieldRow, teamsOnGames } from '@/lib/game-names';
import { pickEmBoardGames, pickLabel, reportMissingTeam, teamNameIn } from './pick-em-board';
import { useGamePicksQuery } from './use-game-picks';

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
  const teamName = teamNameIn(teamNamesByFieldRow(teamsOnGames(weekGames), teamLabel), reportMissingTeam(sportEventId));
  // A pick'em pick always names a team: only a bracket's names a play-in-fed seat.
  const picks = new Map(weekGames.flatMap((game) => (game.pick?.sportEventParticipantId ? [[game.sportEventRoundMatchId, game.pick.sportEventParticipantId] as const] : [])));
  const games = pickEmBoardGames(weekGames, (startsAt) => formatDateTimeDisplay(startsAt, displayPreferences));
  return (
    <SectionBody>
    <SimpleTable aria-label={displayString('page.contests.picksYourPick')} data-testid={`contest-entry-picks-${entryId}`} density="compact">
      <TableHead>
        <TableRow>
          <TableHeaderCell>{displayString('page.contests.picksGame')}</TableHeaderCell>
          <TableHeaderCell align="right">{displayString('page.contests.picksYourPick')}</TableHeaderCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {games.map((game) => {
          const pick = picks.get(game.id);
          return (
            <TableRow data-testid={`contest-entry-pick-${entryId}-${game.id}`} key={game.id}>
              {/* The game by its teams, with its result or kickoff as the line under it. */}
              <TableCell note={{ text: game.progress, tone: 'muted' }}>{game.matchup}</TableCell>
              <TableCell align="right" data-testid={`contest-entry-pick-value-${entryId}-${game.id}`}>{pick ? pickLabel(pick, teamName) : '—'}</TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </SimpleTable>
    </SectionBody>
  );
}
