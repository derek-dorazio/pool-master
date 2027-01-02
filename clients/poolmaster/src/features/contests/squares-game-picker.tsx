import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { SportEventDto } from '@/lib/api';
import { gameNameLine } from '@/lib/game-names';
import { buildLeagueAdminContestPath } from '@/features/leagues/league-routing';
import { ErrorState, FormField, LoadingState, Notice, Row, Select, Stack, TextLink, formatDateTimeDisplay, useDisplayPreferences } from '@/features/shared/ui';
import { useEventRoundNames } from './use-bracket-round-label';
import type { useChosenGameChoices } from './use-chosen-game-choices';

/** The game picker of Create contest for a squares contest: one of the event's games still to kick off. One the league already has the contest on is marked, links to that contest and cannot be chosen; with none left, it says why. */
export function SquaresGamePicker({
  choices,
  event,
  leagueCode,
  onChange,
  value,
}: {
  choices: ReturnType<typeof useChosenGameChoices>;
  event: SportEventDto;
  leagueCode: string;
  onChange: (sportEventRoundMatchGameId: string) => void;
  value: string;
}) {
  const displayPreferences = useDisplayPreferences();
  const rounds = useEventRoundNames(event.id);
  const nameOfRound = rounds.nameOfRound;
  // The games wait for their round names, so a game never shows as "Round N" first (#2200).
  if (choices.isLoading || rounds.isLoading) {
    return <LoadingState body={displayString('page.contests.squaresGamesLoading')} testId="contest-squares-games-loading" />;
  }
  if (choices.isError) {
    return <ErrorState body={displayString('page.contests.squaresGamesFailed')} onRetry={choices.retry} testId="contest-squares-games-error" />;
  }
  if (!choices.games.length) {
    return (
      <Notice data-testid="contest-squares-no-games">
        {displayString('page.contests.squaresNoGames')}
      </Notice>
    );
  }
  const gameLineOf = (choice: (typeof choices.games)[number]) => [
    nameOfRound(choice.roundNumber),
    // A side still to be decided has no field row, so no name.
    gameNameLine(choice, (side) => choices.namesById.get(side.sportEventParticipantId ?? ''), { atSymbol: true }),
  ];
  return (
    <Stack>
      {choices.setUpRefusal !== null ? <Notice data-testid="contest-squares-games-refused">{enumLabel('LeagueOfferRefusal', choices.setUpRefusal)}</Notice> : null}
      <FormField helperText={displayString('page.contests.squaresGameHelp')} label={displayString('page.contests.squaresGame')}>
        <Select data-testid="contest-squares-game" onChange={(changeEvent) => onChange(changeEvent.target.value)} value={value}>
          {choices.games.map((choice) => (
            <option disabled={choice.existingContestId !== null} key={choice.sportEventRoundMatchGameId} value={choice.sportEventRoundMatchGameId}>
              {[
                ...gameLineOf(choice),
                formatDateTimeDisplay(choice.scheduledDate, displayPreferences, displayString('page.contests.squaresKickoffTba')),
                ...(choice.existingContestId === null ? [] : [displayString('page.contests.createSetupRunning')]),
              ].join(' · ')}
            </option>
          ))}
        </Select>
      </FormField>
      {/* An option of a dropdown cannot hold a link, so the contests already running sit under it. */}
      {choices.games.map((choice) => (
        choice.existingContestId === null ? null : (
          <Row key={choice.sportEventRoundMatchGameId}>
            <TextLink size="sm" testId={`contest-squares-game-${choice.sportEventRoundMatchGameId}-running`} to={buildLeagueAdminContestPath(leagueCode, choice.existingContestId)} underline="always">
              {[...gameLineOf(choice), displayString('page.contests.createSetupRunning')].join(' · ')}
            </TextLink>
          </Row>
        )
      ))}
    </Stack>
  );
}
