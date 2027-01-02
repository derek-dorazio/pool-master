import { getChosenGameChoices, type Client } from '@poolmaster/contract/sdk';
import type { SportEventRoundMatchDto } from '@poolmaster/shared/dto';
import { expectDefined } from '../support/expect-defined';

/**
 * The Game a squares contest on `match` is created on (#2050): its Game 1, once the event's squares
 * Game choices list it for a league and preset, the way Create contest finds it.
 */
export async function squaresGameIdOf(client: Client, setUp: { leagueId: string; sportEventId: string; templateId: string }, match: Pick<SportEventRoundMatchDto, 'id' | 'games'>): Promise<string> {
  const choices = expectDefined((await getChosenGameChoices({ client, path: { id: setUp.leagueId }, query: { sportEventId: setUp.sportEventId, templateId: setUp.templateId } })).data, 'squares game choices').games;
  const gameOneId = expectDefined(match.games.find((game) => game.gameNumber === 1), `Game 1 of match ${match.id}`).id;
  return expectDefined(choices.find((choice) => choice.game.sportEventRoundMatchGameId === gameOneId), `squares Game 1 of match ${match.id}`).game.sportEventRoundMatchGameId;
}
