import { expect, type APIRequestContext } from '@playwright/test';
import type { SportEventBracketResponse } from '@poolmaster/contract/sdk';
import { expectOk, type AuthHeaders } from './admin-api';

/**
 * The Game 1 of each match a squares contest can be played on, by match id (#2050): what the
 * squares game picker's options are valued by, read from the event's squares Game choices. A Game
 * is offered once it has a lock (#3078), which a background job works out after its kickoff is
 * written, so the read is polled until the event's Games are offered.
 */
export async function squaresGameIdsThroughApi(api: APIRequestContext, headers: AuthHeaders, eventId: string): Promise<Map<string, string>> {
  const path = `/api/v1/events/${eventId}/squares-games`;
  let gameIds = new Map<string, string>();
  await expect.poll(async () => {
    const response = await expectOk(api.get(path, { headers }), `GET ${path}`);
    const { games } = (await response.json()) as { games: { sportEventRoundMatchGameId: string; gameNumber: number; match: { id: string } }[] };
    gameIds = new Map(games.filter((choice) => choice.gameNumber === 1).map((choice) => [choice.match.id, choice.sportEventRoundMatchGameId]));
    return gameIds.size;
  }, { message: `GET ${path} offers the event's Games once their locks are worked out`, timeout: 30_000 }).toBeGreaterThan(0);
  return gameIds;
}

/** The first Game a loaded event offers squares on, which the picker starts on, and how the picker bills its teams. */
export type FirstSquaresGame = { gameId: string; teams: string };

/**
 * The first Game 1 the event offers squares on (#2050), and its teams as the picker bills them, read
 * from the bracket and the field: the away team at the home team, or, at a neutral site, where
 * neither side is home or away, side 1 against side 2.
 */
export async function firstSquaresGameThroughApi(api: APIRequestContext, headers: AuthHeaders, eventId: string): Promise<FirstSquaresGame> {
  const [first] = [...(await squaresGameIdsThroughApi(api, headers, eventId))];
  const [matchId, gameId] = first;
  const { matches } = (await (await expectOk(api.get(`/api/v1/events/${eventId}/bracket`, { headers }), 'read the bracket')).json()) as SportEventBracketResponse;
  const match = matches.find((candidate) => candidate.id === matchId);
  if (!match) throw new Error(`the bracket has no match ${matchId}`);
  const { teams: fieldTeams } = (await (await expectOk(api.get(`/api/v1/events/${eventId}/field-teams`, { headers }), 'read the field\'s teams')).json()) as {
    teams: Array<{ id: string; participant: { name: string } }>;
  };
  const sides = match.games[0].sideResults;
  const teamOf = (sideNumber: number | undefined) => {
    const rowId = match.sides.find((side) => side.sideNumber === sideNumber)?.sportEventParticipantId;
    const name = fieldTeams.find((row) => row.id === rowId)?.participant.name;
    if (!name) throw new Error(`the first squares match has no team on side ${String(sideNumber)} in the field`);
    return name;
  };
  const away = sides.find((side) => side.homeAway === 'AWAY')?.sideNumber;
  const home = sides.find((side) => side.homeAway === 'HOME')?.sideNumber;
  const teams = away !== undefined && home !== undefined ? `${teamOf(away)} @ ${teamOf(home)}` : `${teamOf(1)} vs ${teamOf(2)}`;
  return { gameId, teams };
}
