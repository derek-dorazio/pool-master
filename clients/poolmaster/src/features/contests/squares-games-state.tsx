import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { displayString, enumLabel, roundLabels } from '@poolmaster/contract/display-strings';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { Notice, QueryState, SectionCard, SectionRow, SectionRows, formatDateTimeDisplay, useDisplayPreferences } from '@/features/shared/ui';
import { getChosenGameChoicesOptions, type ChosenGameChoicesResponse } from '@/lib/api';
import { gameNameLine, teamNamesByFieldRow } from '@/lib/game-names';
import { eventFieldTeamsQueryOptions } from './use-event-games';
import { sportEventRoundsQueryOptions } from './use-bracket-round-label';

/** The games a squares contest can be made on, as its form offers them. */
export type SquaresGames = {
  /** The game the API starts the choice on. */
  defaultGameId: string;
  /** Each with the contest name the API suggests on it. */
  options: readonly { value: string; label: string; suggestedName: string }[];
};

/**
 * The Games of an event a contest of a preset can be played on (#711, #2050, #4655): the API's free
 * ones, in its order, and its default, each named by its round, its teams and its kickoff. Those
 * the league already has the contest on are listed above, each a link to its contest. With none
 * free, it says why and draws no form. The games wait for their round and team names, so none ever
 * shows as "Round N" first (#2200).
 */
export function SquaresGamesState({ children, leagueCode, leagueId, sportEventId, templateId }: {
  children: (games: SquaresGames) => ReactNode;
  leagueCode: string;
  leagueId: string;
  sportEventId: string;
  templateId: string;
}) {
  const displayPreferences = useDisplayPreferences();
  const gamesQuery = useQuery({
    ...getChosenGameChoicesOptions({ path: { id: leagueId }, query: { sportEventId, templateId } }),
    retry: false,
  });
  const teamsQuery = useQuery(eventFieldTeamsQueryOptions(sportEventId));
  const roundsQuery = useQuery(sportEventRoundsQueryOptions(sportEventId));
  const words = { error: displayString('page.contests.squaresGamesFailed'), loading: displayString('page.contests.squaresGamesLoading'), size: 'tile', testId: 'contest-squares-games' } as const;
  return (
    <QueryState {...words} query={roundsQuery}>
      {(rounds) => (
        <QueryState {...words} query={teamsQuery}>
          {(teams) => (
            // No game at all: every one has kicked off.
            <QueryState {...words} empty={displayString('page.contests.squaresNoGames')} isEmpty={({ games, usedGames }) => games.length + usedGames.length === 0} query={gamesQuery}>
              {({ defaultSportEventRoundMatchGameId: defaultGameId, games, setUpRefusal, usedGames }) => {
                const nameOfRound = roundLabels(rounds);
                const names = teamNamesByFieldRow(teams, (team) => team.name);
                // A side still to be decided has no field row, so no name.
                const nameOf = (game: ChosenGameChoicesResponse['usedGames'][number]['game']) => [nameOfRound(game.roundNumber), gameNameLine(game, (side) => names.get(side.sportEventParticipantId ?? ''), { atSymbol: true })].join(' · ');
                const kickoffOf = (game: { scheduledDate: string | null }) => formatDateTimeDisplay(game.scheduledDate, displayPreferences, displayString('page.contests.squaresKickoffTba'));
                return (
                  <>
                    {usedGames.length === 0 ? null : (
                      <SectionCard testId="contest-squares-games-running" title={displayString('page.contests.createSetupRunning')}>
                        <SectionRows>
                          {usedGames.map(({ existingContestId, game }) => (
                            <SectionRow
                              facts={kickoffOf(game)}
                              key={game.sportEventRoundMatchGameId}
                              name={nameOf(game)}
                              testId={`contest-squares-game-${game.sportEventRoundMatchGameId}-running`}
                              to={pathTo('manageContest', { leagueCode, contestId: existingContestId })}
                            />
                          ))}
                        </SectionRows>
                      </SectionCard>
                    )}
                    {setUpRefusal === null ? null : <Notice data-testid="contest-squares-games-refused">{enumLabel('LeagueOfferRefusal', setUpRefusal)}</Notice>}
                    {defaultGameId === null ? null : children({
                      defaultGameId,
                      options: games.map(({ game, suggestedName }) => ({
                        value: game.sportEventRoundMatchGameId,
                        label: [nameOf(game), kickoffOf(game)].join(' · '),
                        suggestedName,
                      })),
                    })}
                  </>
                );
              }}
            </QueryState>
          )}
        </QueryState>
      )}
    </QueryState>
  );
}
