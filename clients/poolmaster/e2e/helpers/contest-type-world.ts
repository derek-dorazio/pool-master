import type { APIRequestContext } from '@playwright/test';
import type {
  ContestConfigTemplateDto,
  ContestConfigTemplateListResponse,
  ContestResponse,
  ContestTypesCatalogResponse,
  CreateContestSetUpResponse,
  SportEventScheduleResponse,
} from '@poolmaster/contract/sdk';
import { expectOk, type AuthHeaders } from './admin-api';
import type { AdminCredentials } from './admin-session';
import { loadedFieldOf, playLoadedSet, refusedRows, scoresDueOf, setOf, type LoadedEventName } from './loaded-world';

/**
 * #2819, #3587 — the world the screen-matches-API spec plays in: for each contest type the API
 * serves, a contest in its own league on the stack's loaded test data, the event its league's
 * offerings name. The spec is not testing this setup (`rules/testing-rules.md` §6 *Browser E2E
 * Tests*, data strategy), so none of it goes through the UI. It moves the loaded events forward,
 * so it is a world-moving spec, run after every other (§6 *Two phases over the loaded world*).
 */

export type Call = <T>(method: 'get' | 'post' | 'put' | 'patch', path: string, data?: unknown) => Promise<T>;

type SetUpType = CreateContestSetUpResponse['contestTypes'][number];
type SetUpPreset = SetUpType['presets'][number];

/** A start a contest can be made from: what Create contest's Set up offers on one event, one start of one preset. */
export type Offering = SetUpPreset['starts'][number]
  & Pick<SetUpPreset, 'templateId' | 'templateKey'>
  & Pick<SetUpType, 'contestType' | 'existingContestId'>
  & { sportEventId: string; sportLeagueId: string };

type Match = SportEventScheduleResponse['matches'][number];

/** API calls signed with one account's bearer token; a non-2xx answer throws with its body. */
export function signedCalls(api: APIRequestContext, headers: AuthHeaders): Call {
  return async <T>(method: 'get' | 'post' | 'put' | 'patch', path: string, data?: unknown): Promise<T> => {
    const response = await expectOk(api[method](path, data === undefined ? { headers } : { headers, data }), `${method.toUpperCase()} ${path}`);
    const text = await response.text();
    return (text ? JSON.parse(text) : {}) as T;
  };
}

/** Every start Set up offers on the event it answers for, one of the sport league's, in the API's order: a contest type that waits has none. */
export function offeringsOf({ contestTypes, event }: CreateContestSetUpResponse, sportLeagueId: string): Offering[] {
  return contestTypes.flatMap(({ contestType, existingContestId, presets }) => presets.flatMap(({ starts, templateId, templateKey }) => (
    starts.map((start) => ({ ...start, contestType, existingContestId, sportEventId: event.sportEventId, sportLeagueId, templateId, templateKey }))
  )));
}

/** Signs in through the API and answers the bearer headers, as `adminApiHeaders` does for the root admin. */
export async function bearerHeaders(api: APIRequestContext, identifier: string, password: string): Promise<AuthHeaders> {
  const login = await expectOk(api.post('/api/v1/auth/login', { data: { identifier, password } }), `sign in ${identifier}`);
  const { tokens } = (await login.json()) as { tokens: { accessToken: string } };
  return { Authorization: `Bearer ${tokens.accessToken}` };
}

/**
 * Every setup the API serves, whole, the Clutch Card's only where a league offers it (#2030): the
 * Contest types page's answer names them (#3977), and each of its leagues' own list gives them whole.
 */
export async function servedTemplates(admin: Call): Promise<ContestConfigTemplateDto[]> {
  const { sports } = await admin<ContestTypesCatalogResponse>('get', '/api/v1/contest-config-templates/contest-types');
  const leagues = sports.flatMap((sport) => sport.leagues);
  const served = new Set(leagues.flatMap((league) => league.tiles.flatMap((tile) => [tile.featured.id, ...tile.variations.map((setup) => setup.id)])));
  const lists = await Promise.all(leagues.map((league) => admin<ContestConfigTemplateListResponse>('get', `/api/v1/contest-config-templates/?sportLeagueId=${league.sportLeagueId}`)));
  return lists.flatMap((list) => list.templates).filter((template) => served.has(template.id));
}

/**
 * Each served type's offering, from what a league's Set up offers, in the API's order: on the sport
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

/**
 * A loaded event the world plays: its name in the set, and the Game its Live step starts, the one
 * that starts first (a squares contest is played on it), with that start as the set states it.
 */
export type WorldEvent = { eventId: string; name: LoadedEventName; liveGameId: string; liveStartsAt: string };

/** The event's bracket, every match in round order. */
async function bracketOf(admin: Call, eventId: string): Promise<Match[]> {
  return (await admin<SportEventScheduleResponse>('get', `/api/v1/events/${eventId}/schedule`)).matches;
}

/** The earliest of these instants, or undefined when there is none. */
function earliest(instants: Readonly<Array<string | null | undefined>>): string | undefined {
  return instants.filter((instant): instant is string => typeof instant === 'string').sort((left, right) => Date.parse(left) - Date.parse(right)).at(0);
}

/**
 * The loaded event as the spec needs it at its start: no match played and no slot started. A world
 * already moved (an earlier run of this spec) fails the run, saying to load the test data again;
 * the spec never skips and never puts data back itself (`rules/testing-rules.md` §6).
 */
export async function unplayedEvent(admin: Call, name: LoadedEventName, eventId: string): Promise<WorldEvent> {
  const matches = await bracketOf(admin, eventId);
  const played = matches.filter((match) => !match.isUnplayed);
  if (played.length > 0) {
    throw new Error(`loaded event ${eventId} has ${played.length} match(es) already played, so an earlier run moved it: load the test data again (run-local-stack, step 3)`);
  }
  const games = matches.flatMap((match) => match.games);
  const firstStart = earliest(games.map((game) => game.scheduledDate));
  const liveGame = games.find((game) => game.scheduledDate === firstStart);
  const liveStartsAt = earliest((loadedFieldOf(name).games ?? []).map((match) => match.scheduledAt?.at));
  if (!liveGame || liveStartsAt === undefined) throw new Error(`loaded event ${eventId} has no game with a start: load the test data again`);
  return { eventId, name, liveGameId: liveGame.id, liveStartsAt };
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

/** Sends the event's set through `through`, as the feed sent it, and fails on any document that did not load. */
async function playThrough(baseURL: string, credentials: AdminCredentials, event: WorldEvent, through: string): Promise<void> {
  const refused = refusedRows(await playLoadedSet(baseURL, credentials, event.name, through));
  if (refused.length > 0) throw new Error(`the set's documents through ${through} did not all load: ${JSON.stringify(refused)}`);
}

/**
 * The feed reports the first Game kicked off, which takes the contests on the event live (a
 * squares contest's cutoff is its Game's kickoff, #711): the set played through that Game's start
 * (`playLoadedSet`).
 */
export async function startEvent(baseURL: string, credentials: AdminCredentials, event: WorldEvent): Promise<void> {
  await playThrough(baseURL, credentials, event, event.liveStartsAt);
}

/**
 * The feed reports the whole event, as it did: through each moment it restated the field (a
 * round's games, placed once the round before is scored), then through its last report of scores,
 * which completes the event and settles every contest on it. Sent at once, a later field would
 * name games whose sides the earlier rounds' scores have not placed yet. Nothing here writes a
 * result by hand.
 */
export async function playEvent(baseURL: string, credentials: AdminCredentials, event: WorldEvent): Promise<void> {
  const last = scoresDueOf(event.name).at(-1);
  if (last === undefined) throw new Error(`the set ${event.name.set} has no scores for "${event.name.eventExternalId}"`);
  const fieldsDue = setOf(event.name).documents.flatMap(({ document, dueAt }) => (
    document.kind === 'FIELD' && document.eventReadId === event.name.eventExternalId && dueAt !== null ? [dueAt] : []
  ));
  const moments = [...new Set([...fieldsDue, last])].sort((left, right) => Date.parse(left) - Date.parse(right));
  for (const through of moments) await playThrough(baseURL, credentials, event, through);
}
