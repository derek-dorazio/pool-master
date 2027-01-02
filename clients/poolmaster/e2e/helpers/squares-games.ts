import { expect, type APIRequestContext } from '@playwright/test';
import type { ChosenGameChoicesResponse, CreateContestSetUpResponse } from '@poolmaster/contract/sdk';
import { expectOk } from './admin-api';

type SquaresGameChoice = ChosenGameChoicesResponse['games'][number]['game'];

/** The league and event a squares contest is set up in, read as the page's signed-in commissioner. */
export type SquaresSetUp = { leagueId: string; eventId: string };

/**
 * The Game the picker starts on (#2050, #4655): the API's default for the event's default squares
 * preset. A Game is offered once it has a lock (#3078), which a background job works out after its
 * kickoff is written, so Set up is polled until it offers squares.
 */
async function firstChoiceThroughApi(api: APIRequestContext, { leagueId, eventId }: SquaresSetUp): Promise<SquaresGameChoice> {
  const base = `/api/v1/leagues/${leagueId}/contest-management`;
  const setUpPath = `${base}/set-up?sportEventId=${eventId}`;
  let templateId: string | undefined;
  await expect.poll(async () => {
    const { contestTypes } = (await (await expectOk(api.get(setUpPath), `GET ${setUpPath}`)).json()) as CreateContestSetUpResponse;
    templateId = contestTypes.find((type) => type.contestType === 'SQUARES')?.presets.find((preset) => preset.isDefault)?.templateId;
    return templateId;
  }, { message: `GET ${setUpPath} offers squares once the event's games have locks`, timeout: 30_000 }).toBeDefined();
  const choicesPath = `${base}/offerings/chosen-game-choices?sportEventId=${eventId}&templateId=${String(templateId)}`;
  const { games, defaultSportEventRoundMatchGameId } = (await (await expectOk(api.get(choicesPath), `GET ${choicesPath}`)).json()) as ChosenGameChoicesResponse;
  const first = games.find(({ game }) => game.sportEventRoundMatchGameId === defaultSportEventRoundMatchGameId);
  if (!first) throw new Error(`GET ${choicesPath} names no game to start on`);
  return first.game;
}

/** The first Game a loaded event offers squares on, which the picker starts on, and how the picker bills its teams. */
export type FirstSquaresGame = { gameId: string; teams: string };

/**
 * The first Game the event offers squares on (#2050), and its teams as the picker bills them, named
 * from the field: the away team at the home team, or, at a neutral site, where neither side is home
 * or away, side 1 against side 2.
 */
export async function firstSquaresGameThroughApi(api: APIRequestContext, setUp: SquaresSetUp): Promise<FirstSquaresGame> {
  const { sportEventRoundMatchGameId: gameId, sides } = await firstChoiceThroughApi(api, setUp);
  const { teams: fieldTeams } = (await (await expectOk(api.get(`/api/v1/events/${setUp.eventId}/field-teams`), 'read the field\'s teams')).json()) as {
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
