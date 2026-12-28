import { expect, type APIRequestContext } from '@playwright/test';
import type { SquaresGameChoicesResponse } from '@poolmaster/contract/sdk';
import { expectOk, type AuthHeaders } from './admin-api';

type SquaresGameChoice = SquaresGameChoicesResponse['games'][number];

/**
 * The first Game a squares contest can be played on (#2050), which the picker starts on. A Game is
 * offered once it has a lock (#3078), which a background job works out after its kickoff is
 * written, so the read is polled until the event's Games are offered.
 */
async function firstChoiceThroughApi(api: APIRequestContext, headers: AuthHeaders, eventId: string): Promise<SquaresGameChoice> {
  const path = `/api/v1/events/${eventId}/squares-games`;
  let games: SquaresGameChoice[] = [];
  await expect.poll(async () => {
    const response = await expectOk(api.get(path, { headers }), `GET ${path}`);
    ({ games } = (await response.json()) as SquaresGameChoicesResponse);
    return games.length;
  }, { message: `GET ${path} offers the event's Games once their locks are worked out`, timeout: 30_000 }).toBeGreaterThan(0);
  return games[0];
}

/** The first Game a loaded event offers squares on, which the picker starts on, and how the picker bills its teams. */
export type FirstSquaresGame = { gameId: string; teams: string };

/**
 * The first Game the event offers squares on (#2050), and its teams as the picker bills them, named
 * from the field: the away team at the home team, or, at a neutral site, where neither side is home
 * or away, side 1 against side 2.
 */
export async function firstSquaresGameThroughApi(api: APIRequestContext, headers: AuthHeaders, eventId: string): Promise<FirstSquaresGame> {
  const { sportEventRoundMatchGameId: gameId, sides } = await firstChoiceThroughApi(api, headers, eventId);
  const { teams: fieldTeams } = (await (await expectOk(api.get(`/api/v1/events/${eventId}/field-teams`, { headers }), 'read the field\'s teams')).json()) as {
    teams: Array<{ id: string; participant: { name: string } }>;
  };
  const teamOf = (side: SquaresGameChoice['sides'][number] | undefined) => {
    const name = fieldTeams.find((row) => row.id === side?.sportEventParticipantId)?.participant.name;
    if (!name) throw new Error(`the first squares game has no team on side ${String(side?.sideNumber)} in the field`);
    return name;
  };
  const away = sides.find((side) => side.homeAway === 'AWAY');
  const home = sides.find((side) => side.homeAway === 'HOME');
  const teams = away !== undefined && home !== undefined
    ? `${teamOf(away)} @ ${teamOf(home)}`
    : `${teamOf(sides.find((side) => side.sideNumber === 1))} vs ${teamOf(sides.find((side) => side.sideNumber === 2))}`;
  return { gameId, teams };
}
