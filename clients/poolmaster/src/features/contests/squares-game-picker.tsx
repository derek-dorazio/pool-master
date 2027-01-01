import { displayString } from '@poolmaster/contract/display-strings';
import type { SportEventDto } from '@/lib/api';
import { gameNameLine } from '@/lib/game-names';
import { ErrorState, FormField, LoadingState, Notice, Select, formatDateTimeDisplay, useDisplayPreferences } from '@/features/shared/ui';
import { useEventRoundNames } from './use-bracket-round-label';
import type { useSquaresGameChoices } from './use-squares-game-choices';

/** The game picker of Create contest for a squares contest: one of the event's games still to kick off. */
export function SquaresGamePicker({
  choices,
  event,
  onChange,
  value,
}: {
  choices: ReturnType<typeof useSquaresGameChoices>;
  event: SportEventDto;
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
  return (
    <FormField helperText={displayString('page.contests.squaresGameHelp')} label={displayString('page.contests.squaresGame')}>
      <Select data-testid="contest-squares-game" onChange={(changeEvent) => onChange(changeEvent.target.value)} value={value}>
        {choices.games.map((choice) => (
          <option key={choice.sportEventRoundMatchGameId} value={choice.sportEventRoundMatchGameId}>
            {[
              nameOfRound(choice.roundNumber),
              // A side still to be decided has no field row, so no name.
              gameNameLine(choice, (side) => choices.namesById.get(side.sportEventParticipantId ?? ''), { atSymbol: true }),
              formatDateTimeDisplay(choice.scheduledDate, displayPreferences, displayString('page.contests.squaresKickoffTba')),
            ].join(' · ')}
          </option>
        ))}
      </Select>
    </FormField>
  );
}
