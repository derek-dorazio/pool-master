import { listEventSquaresGames, type Client } from '@poolmaster/contract/sdk';
import type { SportEventRoundMatchDto } from '@poolmaster/shared/dto';
import { expectDefined } from '../support/expect-defined';

/**
 * The Game a squares contest on `match` is created on (#2050): its Game 1, once the event's squares
 * Game choices list it, the way Create contest finds it.
 */
export async function squaresGameIdOf(client: Client, eventId: string, match: Pick<SportEventRoundMatchDto, 'id' | 'games'>): Promise<string> {
  const choices = expectDefined((await listEventSquaresGames({ client, path: { eventId } })).data, 'squares game choices').games;
  const gameOneId = expectDefined(match.games.find((game) => game.gameNumber === 1), `Game 1 of match ${match.id}`).id;
  return expectDefined(choices.find((choice) => choice.sportEventRoundMatchGameId === gameOneId), `squares Game 1 of match ${match.id}`).sportEventRoundMatchGameId;
}
