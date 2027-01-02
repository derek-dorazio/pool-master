/** A Game's score read by its id through the SDK (`getGameResult`, #4177), as API tests assert it. Test code only. */
import { getGameResult, type Client } from '@poolmaster/contract/sdk';
import { zGameResultResponse } from '@poolmaster/contract/sdk/schemas';
import type { GameResultDto, SportEventRoundMatchDto } from '@poolmaster/shared/dto/bracket.dto';
import { expectDefined } from './expect-defined';
import { expectMatchesSchema } from './expect-matches-schema';
import { readScores, withHomeAwayRead, type HomeAwayRead, type HomeAwayScores } from './match-requests';

type ReadMatch = Pick<SportEventRoundMatchDto, 'sportEventId' | 'games'>;

/** One Game's result. */
export async function gameResultOf(client: Client, eventId: string, gameId: string): Promise<GameResultDto> {
  return expectMatchesSchema(zGameResultResponse, (await getGameResult({ client, path: { eventId, gameId } })).data).result;
}

/** A match's Game 1 scores in the home-and-away fields: a single game's score. */
export async function gameOneScores(client: Client, match: ReadMatch): Promise<HomeAwayScores> {
  return readScores(await gameResultOf(client, match.sportEventId, expectDefined(match.games[0], 'Game 1').id));
}

/** A match read in the home-and-away fields with its Game 1 scores beside them. */
export async function withScoresRead(client: Client, match: SportEventRoundMatchDto): Promise<SportEventRoundMatchDto & HomeAwayRead & HomeAwayScores> {
  return { ...withHomeAwayRead(match), ...(await gameOneScores(client, match)) };
}

/** How many Games of a series each side won, by side number, from each Game's own result. */
export async function gamesWonOf(client: Client, match: ReadMatch): Promise<Map<number, number>> {
  const won = new Map<number, number>();
  for (const game of match.games) {
    const { sideResults } = await gameResultOf(client, match.sportEventId, game.id);
    const winner = sideResults.find((side) => sideResults.every((other) => other === side || (side.score ?? 0) > (other.score ?? 0)));
    if (winner !== undefined) won.set(winner.sideNumber, (won.get(winner.sideNumber) ?? 0) + 1);
  }
  return won;
}

/** The combined score of each Game of the match that was played, in Game order, from each Game's own result. */
export async function playedTotalsOf(client: Client, match: ReadMatch): Promise<number[]> {
  const totals: number[] = [];
  for (const game of [...match.games].sort((left, right) => left.gameNumber - right.gameNumber)) {
    const { sideResults } = await gameResultOf(client, match.sportEventId, game.id);
    const scores = sideResults.flatMap((side) => (side.score === null ? [] : [side.score]));
    if (scores.length === 2) totals.push(scores[0] + scores[1]);
  }
  return totals;
}
