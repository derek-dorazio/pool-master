import type { APIRequestContext } from '@playwright/test';
import type {
  ContestConfigTemplateDto,
  ContestConfigTemplateListResponse,
  ContestOfferingListResponse,
  ContestResponse,
} from '@poolmaster/contract/sdk';
import { expectOk, type AuthHeaders } from './admin-api';
import { bracketLoadMatch } from './match-sides';
import { squaresGameIdsThroughApi } from './squares-games';
import { standardPricingRequest } from './standard-pricing';
import { tierSetSlotUrl } from './tier-set-slot';

/**
 * #2819 — the world the screen-matches-API spec plays in, built through the API: for each contest
 * type the API serves, a contest in its own league, on a released event of one game between two
 * teams (`rosteredTeams`, else new test teams). The spec is not testing this setup (`rules/testing-rules.md` §6 *Browser E2E Tests*,
 * data strategy), so none of it goes through the UI.
 */

/** The two teams every event's one game is played between: the smallest field a game has. */
export const FIELD_SIZE = 2;

/** Each event's one game, which the Live step starts and the Final step finishes. */
const GAME = { roundNumber: 1, matchNumber: 1 } as const;

export type Call = <T>(method: 'get' | 'post' | 'put' | 'patch', path: string, data?: unknown) => Promise<T>;

/** API calls signed with one account's bearer token; a non-2xx answer throws with its body. */
export function signedCalls(api: APIRequestContext, headers: AuthHeaders): Call {
  return async <T>(method: 'get' | 'post' | 'put' | 'patch', path: string, data?: unknown): Promise<T> => {
    const response = await expectOk(api[method](path, data === undefined ? { headers } : { headers, data }), `${method.toUpperCase()} ${path}`);
    const text = await response.text();
    return (text ? JSON.parse(text) : {}) as T;
  };
}

/** Signs in through the API and answers the bearer headers, as `adminApiHeaders` does for the root admin. */
export async function bearerHeaders(api: APIRequestContext, identifier: string, password: string): Promise<AuthHeaders> {
  const login = await expectOk(api.post('/api/v1/auth/login', { data: { identifier, password } }), `sign in ${identifier}`);
  const { tokens } = (await login.json()) as { tokens: { accessToken: string } };
  return { Authorization: `Bearer ${tokens.accessToken}` };
}

/** Every active template the API serves, the Clutch Card's only where a league offers it (#2030). */
export async function servedTemplates(admin: Call): Promise<ContestConfigTemplateDto[]> {
  return (await admin<ContestConfigTemplateListResponse>('get', '/api/v1/contest-config-templates/?active=true')).templates;
}

/**
 * The sport leagues the world may play in: those whose templates cover the most of the contest
 * types the API serves, so one kind of event (a game between two teams) holds every row, in the
 * order the API lists them. A league is chosen by what it offers, never by its name; the spec takes
 * the first whose rows' slots each release one game (`NotOneGameError` moves it to the next).
 */
export function widestSportLeagues(templates: readonly ContestConfigTemplateDto[]): string[] {
  const typesByLeague = new Map<string, Set<string>>();
  for (const template of templates) {
    typesByLeague.set(template.sportLeagueId, (typesByLeague.get(template.sportLeagueId) ?? new Set()).add(template.contestType));
  }
  const most = Math.max(0, ...[...typesByLeague.values()].map((types) => types.size));
  if (most === 0) throw new Error('the API serves no active contest template');
  return [...typesByLeague].filter(([, types]) => types.size === most).map(([sportLeagueId]) => sportLeagueId);
}

/** A slot definition whose released test event holds other than one game: its row needs another league's slot. */
export class NotOneGameError extends Error {
  constructor(readonly seasonSlotId: string, message: string) {
    super(message);
  }
}

/** The template a commissioner starts from for a contest type in the league: its default, else its first. */
export function templateFor(templates: readonly ContestConfigTemplateDto[], sportLeagueId: string, contestType: string): ContestConfigTemplateDto | undefined {
  const ofType = templates.filter((template) => template.sportLeagueId === sportLeagueId && template.contestType === contestType);
  return ofType.find((template) => template.isDefault) ?? ofType[0];
}

/**
 * The slot definition a row's event plays: its template's last listed slot. The model states no
 * game count on a slot definition, so this is a choice, not a fact: `buildGameEvent` asserts the
 * event it releases there holds exactly one game, and fails naming the definition when it does not.
 */
export function eventDefinitionOf(template: ContestConfigTemplateDto): string {
  const last = template.slots.at(-1);
  if (!last) throw new Error(`template ${template.templateKey} lists no slot`);
  return last.id;
}

/** A released event, its slot, and the one Game it is played in. */
export type WorldEvent = { eventId: string; seasonSlotId: string; gameId: string };

/**
 * A released event of one game between two test teams, on a new test slot of `slotDefinitionId`:
 * its field seeded, two tiers of one team each and priced, so every contest type can open on it.
 */
export async function buildGameEvent(
  admin: Call,
  api: APIRequestContext,
  adminHeaders: AuthHeaders,
  input: { sportLeagueId: string; slotDefinitionId: string; label: string; teamNamePrefix: string; startsAt: string; teamIds: readonly string[] | null },
): Promise<WorldEvent> {
  const { slot } = await admin<{ slot: { id: string } }>('post', `/api/v1/sport-leagues/${input.sportLeagueId}/test-slots`, {
    slotDefinitionId: input.slotDefinitionId,
    label: input.label,
    startsAt: input.startsAt,
  });
  // The spec moves the event's slot itself, so no scheduled start moves it first (#2013).
  const { event } = await admin<{ event: { id: string } }>('post', '/api/v1/events/', { seasonSlotIds: [slot.id], name: input.label, autoLifecycleEnabled: false });
  const teamIds: string[] = input.teamIds ? [...input.teamIds] : [];
  for (const side of input.teamIds ? [] : ['Home', 'Away']) {
    const { participant } = await admin<{ participant: { id: string } }>('post', '/api/v1/participants/', {
      isTestData: true,
      sportLeagueId: input.sportLeagueId,
      participantType: 'TEAM',
      name: `${input.teamNamePrefix} ${side}`,
    });
    teamIds.push(participant.id);
  }
  await admin('post', `/api/v1/events/${event.id}/participants`, { participantIds: teamIds });
  const { participants } = await admin<{ participants: Array<{ id: string; participantId: string }> }>('get', `/api/v1/events/${event.id}/participants`);
  const rowIds = teamIds.map((teamId) => {
    const row = participants.find((candidate) => candidate.participantId === teamId);
    if (!row) throw new Error(`team ${teamId} is not in the field`);
    return row.id;
  });
  // Release asks for the roster setup too: seeds, a tier for every team, and prices.
  await admin('patch', `/api/v1/events/${event.id}/participants`, { note: null, participants: rowIds.map((id, index) => ({ sportEventParticipantId: id, seedNumber: index + 1 })) });
  const slotUrl = await tierSetSlotUrl(api, event.id, adminHeaders);
  await admin('put', `${slotUrl}/tiers`, { tiers: rowIds.map((_, index) => ({ tierKey: `tier-${index + 1}`, label: `Tier ${index + 1}`, tierNumber: index + 1 })) });
  await admin('patch', `/api/v1/events/${event.id}/participants`, { note: null, participants: rowIds.map((id, index) => ({ sportEventParticipantId: id, tierKey: `tier-${index + 1}` })) });
  await admin('post', `${slotUrl}/prices/auto-assign`, await standardPricingRequest(api, adminHeaders));
  await admin('put', `/api/v1/events/${event.id}/bracket`, {
    matches: [bracketLoadMatch({ ...GAME, home: rowIds[0], away: rowIds[1], isNeutralSite: true, scheduledDate: input.startsAt, advancesTo: null })],
  });
  await admin('post', `/api/v1/events/${event.id}/release`);
  const games = await releasedGames(admin, event.id);
  if (games.length !== 1) {
    throw new NotOneGameError(slot.id, `slot definition ${input.slotDefinitionId} released with ${games.length} games, not one: pick a single-game definition for its row`);
  }
  return { eventId: event.id, seasonSlotId: slot.id, gameId: games[0].id };
}

/**
 * Two teams of the league whose players its roster holds, read from the first of its events whose
 * field holds a player: an event's player rows follow its teams' roster, so a contest that picks
 * players (the Clutch Card) has a field only on teams with players (#3225). Null for a league none
 * of whose events holds a player; its games are then played between new test teams.
 */
export async function rosteredTeams(admin: Call, sportLeagueId: string): Promise<string[] | null> {
  const { events } = await admin<{ events: { id: string }[] }>('get', `/api/v1/events/?sportLeagueId=${sportLeagueId}`);
  for (const event of events) {
    const { players } = await admin<{ players: { status: string; teamSportEventParticipantId: string }[] }>('get', `/api/v1/events/${event.id}/player-field`);
    const teamRows = [...new Set(players.filter((player) => player.status === 'ACTIVE').map((player) => player.teamSportEventParticipantId))];
    if (teamRows.length < FIELD_SIZE) continue;
    const { participants } = await admin<{ participants: { id: string; participantId: string }[] }>('get', `/api/v1/events/${event.id}/participants`);
    return teamRows.slice(0, FIELD_SIZE).map((rowId) => {
      const row = participants.find((candidate) => candidate.id === rowId);
      if (!row) throw new Error(`team row ${rowId} is not on event ${event.id}'s field`);
      return row.participantId;
    });
  }
  return null;
}

/**
 * The Games of the released event's bracket, every match's in match order. Read from the bracket,
 * not from the squares choices: a slot that takes no squares (a regular-season week) offers none,
 * however many Games it holds. A squares row waits for its choice itself (`squaresGameIdsThroughApi`).
 */
async function releasedGames(admin: Call, eventId: string): Promise<{ id: string }[]> {
  const { matches } = await admin<{ matches: { games: { id: string }[] }[] }>('get', `/api/v1/events/${eventId}/bracket`);
  return matches.flatMap((match) => match.games);
}

/**
 * Creates a contest of the template's type on the event, as Create contest does: from the offering
 * the API makes on the event's slot. Its rules are the template's, each pick count capped at the
 * field's two teams, as a commissioner sizes a contest to a small field.
 */
export async function createContestOn(
  commissioner: Call,
  api: APIRequestContext,
  adminHeaders: AuthHeaders,
  input: { leagueId: string; template: ContestConfigTemplateDto; event: WorldEvent; name: string },
): Promise<string> {
  const { offerings } = await commissioner<ContestOfferingListResponse>('get', `/api/v1/leagues/${input.leagueId}/contest-management/offerings`);
  const offering = offerings.find((candidate) => candidate.templateId === input.template.id && candidate.sportEventId === input.event.eventId);
  if (!offering) throw new Error(`the API makes no ${input.template.contestType} offering on event ${input.event.eventId}`);
  const squaresGameId = input.template.contestType === 'SQUARES'
    ? [...(await squaresGameIdsThroughApi(api, adminHeaders, input.event.eventId)).values()][0]
    : undefined;
  // The template's scoring is left out: a create that sends none takes the template's settings, and
  // a survivor's or squares' scoring answers with no settings, which a request never sends (#3379).
  const rules = Object.entries(input.template.configuration).filter(([key]) => key !== 'scoring');
  const configuration = Object.fromEntries(rules.map(([key, value]) => [
    key,
    PICK_COUNT_KEYS.has(key) && typeof value === 'number' ? Math.min(value, FIELD_SIZE) : value,
  ]));
  const { contest } = await commissioner<ContestResponse>('post', `/api/v1/leagues/${input.leagueId}/contests/`, {
    name: input.name,
    sportEventIds: [input.event.eventId],
    contestType: input.template.contestType,
    templateId: input.template.id,
    startingSlotId: offering.startingSlotId,
    configuration,
    ...(squaresGameId ? { sportEventRoundMatchGameId: squaresGameId } : {}),
  });
  return contest.id;
}

/**
 * The rules keys that count members of the field per entry, capped at the field's size. The rules
 * bounds (`rulesLimits`) carry no field size, so the list is the spec's: a rules key that counts
 * picks from the field is added here, or its row fails with the API's field-out-of-range refusal.
 */
const PICK_COUNT_KEYS = new Set(['rosterSize', 'countedScores', 'picksPerEntry']);

/** Starts the event's slot and scores the game's first period, side by side, which takes a squares grid live at kickoff too. */
export async function startGame(admin: Call, event: WorldEvent): Promise<void> {
  await admin('post', `/api/v1/events/${event.eventId}/slots/${event.seasonSlotId}/status`, { toStatus: 'IN_PROGRESS' });
  for (const [sideNumber, score] of [[1, 3], [2, 7]] as const) {
    await admin('put', `/api/v1/events/${event.eventId}/games/${event.gameId}/sides/${sideNumber}/line`, {
      periodScores: [{ kind: 'REGULAR', periodNumber: 1, score }],
      note: null,
    });
  }
}

/** Names the game's winner and completes the event's slot, which settles its contests. */
export async function finishGame(admin: Call, event: WorldEvent): Promise<void> {
  await admin('put', `/api/v1/events/${event.eventId}/bracket/rounds/${GAME.roundNumber}/matches/${GAME.matchNumber}/result`, {
    winnerSideNumber: 2,
    sides: [{ sideNumber: 1, score: 10 }, { sideNumber: 2, score: 17 }],
  });
  await admin('post', `/api/v1/events/${event.eventId}/slots/${event.seasonSlotId}/status`, { toStatus: 'COMPLETED' });
}
