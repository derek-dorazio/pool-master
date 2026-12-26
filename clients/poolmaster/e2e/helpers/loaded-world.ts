import type { APIRequestContext } from '@playwright/test';
import { createClient, createConfig, loginUser, type Client } from '@poolmaster/contract/sdk';
import type { DocumentSet } from '@poolmaster/test-data-documents';
// By module: the browser suite loads the package as ES modules, which see no re-exported names.
import { playedThrough, type PlayStep } from '@poolmaster/test-data-documents/play';
import { readCommittedSet } from '@poolmaster/test-data-documents/read-set';
import { loadedOffsetOf, sendDocumentSet, type SendRow } from '@poolmaster/test-data-documents/sender';
import { WEEK_MS } from '@poolmaster/test-data-documents/shift';
import { expectOk, type AuthHeaders } from './admin-api';
import type { AdminCredentials } from './admin-session';

/**
 * #3291 — the world the browser suite plays in: each league's committed test data set, loaded by
 * the sender through the API and released as it loads (the CI job's load step;
 * `rules/testing-rules.md` §6 *Two phases over the loaded world*). A spec names the loaded event it
 * plays by the id its documents give it, never another spec's, and adds only rows of its own. A spec
 * that plays its event sends the set's later documents, as the feed would send them, through the
 * same sender: a world-moving spec (`*.moves-world.e2e.ts`).
 */

/** A loaded event, by the set it comes from and the id its documents name it by. */
export type LoadedEventName = {
  /** The set's folder under the committed sets, such as `golf-2026/pga`. */
  readonly set: string;
  readonly eventExternalId: string;
};

/** A loaded event as the root admin's read of it gives it: a week has no name of its own, only its league's week number. */
export type LoadedEvent = { id: string; name: string | null; weekNumber: number | null; sportLeagueId: string; status: string };

const RELOAD = 'load the browser suite\'s test data first (the CI job\'s load step; run-local-stack, step 3)';

/** The committed set of a loaded event. */
export function setOf(name: Pick<LoadedEventName, 'set'>): DocumentSet {
  return readCommittedSet(name.set);
}

/** The loaded event the set's documents name `eventExternalId`, found by that id (`findSportLeagueEventsAtProviderId`) and read whole (`getEvent`). */
export async function loadedEvent(api: APIRequestContext, headers: AuthHeaders, name: LoadedEventName): Promise<LoadedEvent> {
  const { sportLeagueUrlSegment } = setOf(name).manifest;
  const leagues = await expectOk(api.get('/api/v1/sport-leagues', { headers }), 'list the sport leagues');
  const { sportLeagues } = (await leagues.json()) as { sportLeagues: Array<{ id: string; urlSegment: string }> };
  const league = sportLeagues.find((each) => each.urlSegment === sportLeagueUrlSegment);
  if (!league) throw new Error(`no sport league has the URL segment "${sportLeagueUrlSegment}"`);
  // The root admin's read of a sport league's events a provider names by one id (#3974), then the event itself.
  const found = await expectOk(
    api.get('/api/v1/events/at-provider-id', { headers, params: { sportLeagueId: league.id, providerCode: 'TEST_DATA', externalId: name.eventExternalId } }),
    `find ${sportLeagueUrlSegment}'s event "${name.eventExternalId}"`,
  );
  const { events: atId } = (await found.json()) as { events: Array<{ id: string }> };
  const first = atId.at(0);
  if (!first) throw new Error(`no event of ${sportLeagueUrlSegment} is loaded as "${name.eventExternalId}": ${RELOAD}`);
  const read = await expectOk(api.get(`/api/v1/events/${first.id}`, { headers }), `read ${sportLeagueUrlSegment}'s event "${name.eventExternalId}"`);
  const { event } = (await read.json()) as { event: { id: string; name: string | null; weekName: { weekNumber: number } | null; status: string } };
  return { id: event.id, name: event.name, weekNumber: event.weekName?.weekNumber ?? null, sportLeagueId: league.id, status: event.status };
}

/** A generated-SDK client signed in as the root admin, for the sender. */
async function senderClient(baseURL: string, credentials: AdminCredentials): Promise<Client> {
  const login = await loginUser({ client: createClient(createConfig({ baseUrl: baseURL, throwOnError: true })), body: credentials });
  const { accessToken } = login.data.tokens;
  const client = createClient(createConfig({ baseUrl: baseURL }));
  client.interceptors.request.use((request: Request) => {
    request.headers.set('Authorization', `Bearer ${accessToken}`);
    return request;
  });
  return client;
}

/**
 * The steps this run has played each set through, by set (`playedThrough`'s steps, #3755): a play
 * adds a step taken after the load before it, so a game never kicks off before the load that set
 * its teams (#3734), and a game an earlier play started keeps its start. The specs play a set from
 * several helpers and test steps, so the run keeps the steps here rather than threading them through
 * each caller, as `playCommittedSet` answers them; a play that adds nothing new adds no step. The
 * map lives in the worker: the moves-world project runs one worker with no retries, so one process
 * holds it for the whole phase. Giving that project retries or more workers would restart a set's
 * steps and restate games that had already started.
 */
const playedSteps = new Map<string, PlayStep[]>();

/**
 * Plays the loaded set through `through`, one of the set's own instants (a document's `dueAt`, say):
 * every game that starts by then and that no earlier play started is restated to have kicked off a
 * moment ago (`playedThrough`), and the set is sent again with the sender's due checks at the
 * instant `through` was loaded at, so every document due by then loads, as the feed would have sent
 * it. Answers the sender's rows.
 */
export async function playLoadedSet(baseURL: string, credentials: AdminCredentials, name: Pick<LoadedEventName, 'set'>, through: string): Promise<SendRow[]> {
  const client = await senderClient(baseURL, credentials);
  const committed = setOf(name);
  const offset = await loadedOffsetOf(client, committed);
  const steps = playedSteps.get(name.set) ?? [];
  const last = steps.at(-1);
  if (last === undefined || Date.parse(through) > Date.parse(last.through)) steps.push({ through, startedAt: new Date() });
  playedSteps.set(name.set, steps);
  const set = playedThrough(committed, { offset, steps });
  const dueBy = new Date(Date.parse(through) + offset.weeks * WEEK_MS);
  return sendDocumentSet(set, { client, now: () => dueBy, firstStartAfterMs: 0, release: true });
}

/** The `dueAt` of the set's document `file`: the moment the feed sent it. */
export function dueAtOf(set: DocumentSet, file: string): string {
  const dueAt = set.documents.find((each) => each.file === file)?.dueAt;
  if (dueAt === undefined || dueAt === null) throw new Error(`the set has no document ${file} with a moment it is due`);
  return dueAt;
}

/** The event as the set's last FIELD document for it states it: its teams, participants and games. */
export function loadedFieldOf(name: LoadedEventName) {
  const fields = setOf(name).documents.flatMap(({ document }) => (document.kind === 'FIELD' && document.eventReadId === name.eventExternalId ? [document.event] : []));
  const field = fields.at(-1);
  if (field === undefined) throw new Error(`the set ${name.set} has no FIELD document for "${name.eventExternalId}"`);
  return field;
}

/** The moment each of the set's SCORES documents for the event was sent, in the set's order: the feed's reports as play went on. */
export function scoresDueOf(name: LoadedEventName): string[] {
  return setOf(name).documents.flatMap(({ document, file }) => (
    document.kind === 'SCORES' && document.eventReadId === name.eventExternalId ? [dueAtOf(setOf(name), file)] : []
  ));
}

/** The setting that names the golf tournament the golden journey plays: `<set folder>#<event id>`, such as `golf-2026/pga#pga-tour-2026-biltmore-championship-asheville`. */
export const GOLDEN_EVENT_SETTING = 'POOLMASTER_E2E_GOLDEN_EVENT';

/**
 * The loaded tournament the golden journey plays: named by one setting, with no default, since a
 * stack plays the league it loaded (`docs/PROVIDER-DOCUMENT-LOADING.md`, *The golden journey's
 * tournament*). Throws when the setting is missing or malformed.
 */
export function goldenEventName(): LoadedEventName {
  const value = process.env[GOLDEN_EVENT_SETTING];
  const [set, eventExternalId, ...rest] = (value ?? '').split('#');
  if (value === undefined || !set || !eventExternalId || rest.length > 0) {
    throw new Error(`${GOLDEN_EVENT_SETTING} must name the golf tournament the golden journey plays, as "<set folder>#<event id>" (it is ${value === undefined ? 'unset' : `"${value}"`}): ${RELOAD}`);
  }
  return { set, eventExternalId };
}

/** The rows of a play whose documents did not load: anything but loaded, unchanged, not yet due, stated again by a later document that is due too, or released. */
export function refusedRows(rows: readonly SendRow[]): SendRow[] {
  return rows.filter((row) => row.outcome !== 'LOADED' && row.outcome !== 'UNCHANGED' && row.outcome !== 'NOT_DUE' && row.outcome !== 'SUPERSEDED' && row.outcome !== 'RELEASED');
}
