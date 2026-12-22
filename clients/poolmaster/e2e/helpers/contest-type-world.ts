import type { APIRequestContext } from '@playwright/test';
import type {
  ContestConfigTemplateDto,
  ContestConfigTemplateListResponse,
  ContestOfferingListResponse,
  ContestResponse,
  SportEventBracketResponse,
} from '@poolmaster/contract/sdk';
import { expectOk, type AuthHeaders } from './admin-api';

/**
 * #2819, #3587 — the world the screen-matches-API spec plays in: for each contest type the API
 * serves, a contest in its own league on the stack's loaded test data, the event its league's
 * offerings name. The spec is not testing this setup (`rules/testing-rules.md` §6 *Browser E2E
 * Tests*, data strategy), so none of it goes through the UI. It moves the loaded events forward,
 * so it is a world-moving spec, run after every other (§6 *Two phases over the loaded world*).
 */

export type Call = <T>(method: 'get' | 'post' | 'put' | 'patch', path: string, data?: unknown) => Promise<T>;

export type Offering = ContestOfferingListResponse['offerings'][number];

type Match = SportEventBracketResponse['matches'][number];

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
 * Each served type's offering, from a league's offerings read, in the API's order: on the sport
 * league offering the most served types, or failing that on the next. A served type no loaded
 * event offers fails the run, naming the test data it needs.
 */
export function offeringsByType(servedTypes: readonly string[], offerings: readonly Offering[]): Map<string, Offering> {
  const open = offerings.filter((offering) => offering.existingContestId == null && offering.sameFormatRunning.length === 0);
  const typesBySportLeague = new Map<string, Set<string>>();
  for (const offering of open) {
    typesBySportLeague.set(offering.sportLeagueId, (typesBySportLeague.get(offering.sportLeagueId) ?? new Set<string>()).add(offering.contestType));
  }
  // The widest first; a stable sort keeps the API's order between leagues offering as many.
  const sportLeagues = [...typesBySportLeague.keys()].sort((a, b) => (typesBySportLeague.get(b)?.size ?? 0) - (typesBySportLeague.get(a)?.size ?? 0));
  return new Map(servedTypes.map((contestType) => {
    const sportLeagueId = sportLeagues.find((candidate) => typesBySportLeague.get(candidate)?.has(contestType));
    const offering = open.find((candidate) => candidate.sportLeagueId === sportLeagueId && candidate.contestType === contestType);
    if (!offering) throw new Error(`${contestType} is served, but no loaded test event offers it: load the test data files the e2e job loads, again after a world-moving spec has played them`);
    return [contestType, offering];
  }));
}

/** A loaded event the world plays, with the match whose game 1 its Live step starts: its first round's first. */
export type WorldEvent = { eventId: string; firstSeasonSlotId: string; liveMatch: { roundNumber: number; matchNumber: number }; liveGameId: string };

/** The event's bracket, every match in round order. */
async function bracketOf(admin: Call, eventId: string): Promise<Match[]> {
  return (await admin<SportEventBracketResponse>('get', `/api/v1/events/${eventId}/bracket`)).matches;
}

/**
 * The loaded event as the spec needs it at its start: no match played and no slot started. A world
 * already moved (an earlier run of this spec) fails the run, saying to load the test data again;
 * the spec never skips and never puts data back itself (`rules/testing-rules.md` §6).
 */
export async function unplayedEvent(admin: Call, eventId: string): Promise<WorldEvent> {
  const matches = await bracketOf(admin, eventId);
  const first = matches.at(0);
  const liveGame = first?.games.at(0);
  if (!first || !liveGame) throw new Error(`loaded event ${eventId} has no game: load the test data again`);
  const played = matches.filter((match) => !match.isUnplayed);
  if (played.length > 0) {
    throw new Error(`loaded event ${eventId} has ${played.length} match(es) already played, so an earlier run moved it: load the test data again (run-local-stack, step 3)`);
  }
  return { eventId, firstSeasonSlotId: first.slot.seasonSlotId, liveMatch: { roundNumber: first.roundNumber, matchNumber: first.matchNumber }, liveGameId: liveGame.id };
}

/**
 * Creates a contest of the offering on its event, as Create contest does, with its template's own
 * rules. A squares contest is played on the Game the Live step starts.
 */
export async function createContestOn(
  commissioner: Call,
  input: { leagueId: string; template: ContestConfigTemplateDto; offering: Offering; event: WorldEvent; name: string },
): Promise<string> {
  // The template's scoring is left out: a create that sends none takes the template's settings, and
  // a survivor's or squares' scoring answers with no settings, which a request never sends (#3379).
  const configuration = Object.fromEntries(Object.entries(input.template.configuration).filter(([key]) => key !== 'scoring'));
  const { contest } = await commissioner<ContestResponse>('post', `/api/v1/leagues/${input.leagueId}/contests/`, {
    name: input.name,
    sportEventIds: [input.offering.sportEventId],
    contestType: input.offering.contestType,
    templateId: input.template.id,
    startingSlotId: input.offering.startingSlotId,
    configuration,
    ...(input.offering.contestType === 'SQUARES' ? { sportEventRoundMatchGameId: input.event.liveGameId } : {}),
  });
  return contest.id;
}

/**
 * Kicks the live Game off now, which takes a squares contest on it live (its cutoff is the Game's
 * kickoff, #711), starts the event's first slot, and scores the Game's first period, side by side.
 */
export async function startEvent(admin: Call, event: WorldEvent): Promise<void> {
  const { roundNumber, matchNumber } = event.liveMatch;
  await admin('patch', `/api/v1/events/${event.eventId}/bracket/rounds/${roundNumber}/matches/${matchNumber}`, { scheduledDate: new Date().toISOString() });
  await admin('post', `/api/v1/events/${event.eventId}/slots/${event.firstSeasonSlotId}/status`, { toStatus: 'IN_PROGRESS' });
  for (const [sideNumber, score] of [[1, 3], [2, 7]] as const) {
    await admin('put', `/api/v1/events/${event.eventId}/games/${event.liveGameId}/sides/${sideNumber}/line`, {
      periodScores: [{ kind: 'REGULAR', periodNumber: 1, score }],
      note: null,
    });
  }
}

/** Every match's result: side 2 wins, above the live Game's first-period scores. */
const RESULT = { winnerSideNumber: 2, sides: [{ sideNumber: 1, score: 10 }, { sideNumber: 2, score: 17 }] } as const;

/**
 * Plays the whole event, round by round, which settles every contest on it: a round whose sides
 * are not all known is placed as the server proposes (a reseeding league), its slot is started,
 * each match takes `RESULT`, and its slot is completed.
 */
export async function playEvent(admin: Call, event: WorldEvent): Promise<void> {
  const rounds = [...new Set((await bracketOf(admin, event.eventId)).map((match) => match.roundNumber))];
  const completed = new Set<string>();
  for (const roundNumber of rounds) {
    let round = (await bracketOf(admin, event.eventId)).filter((match) => match.roundNumber === roundNumber);
    if (round.some((match) => match.sides.some((side) => side.sportEventParticipantId === null))) {
      const proposal = await admin<{ matches: unknown[] }>('get', `/api/v1/events/${event.eventId}/bracket/rounds/${roundNumber}/reseed`);
      await admin('put', `/api/v1/events/${event.eventId}/bracket/rounds/${roundNumber}/matchups`, { matches: proposal.matches });
      round = (await bracketOf(admin, event.eventId)).filter((match) => match.roundNumber === roundNumber);
    }
    const seasonSlotIds = [...new Set(round.map((match) => match.slot.seasonSlotId))];
    for (const seasonSlotId of seasonSlotIds) {
      if (seasonSlotId !== event.firstSeasonSlotId) await admin('post', `/api/v1/events/${event.eventId}/slots/${seasonSlotId}/status`, { toStatus: 'IN_PROGRESS' });
    }
    for (const match of round) {
      await admin('put', `/api/v1/events/${event.eventId}/bracket/rounds/${roundNumber}/matches/${match.matchNumber}/result`, RESULT);
    }
    for (const seasonSlotId of seasonSlotIds) {
      if (completed.has(seasonSlotId)) continue;
      await admin('post', `/api/v1/events/${event.eventId}/slots/${seasonSlotId}/status`, { toStatus: 'COMPLETED' });
      completed.add(seasonSlotId);
    }
  }
}
