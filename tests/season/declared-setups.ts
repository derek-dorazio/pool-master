/**
 * Holds each row to the setups `rows.ts` says it plays (test code, #3864). The guard
 * (`coverage.season.ts`) reads that declaration and nothing else, so the declaration has to be
 * what the row does. Every signed-in client of the harness reports each contest it creates
 * (`noteCreatedContest`). A setup the row's file does not declare fails that create there and
 * then. After the file, every setup it declares must have been created (`expectDeclaredSetupsCreated`,
 * run for every season file by `declared-setups-check.ts`). The names are the setup's league URL
 * segment and template key, as `rows.ts` writes them. The sets a file declares are held the same
 * way: `playCommittedSet` refuses to play a set to its end for a file that does not declare it,
 * and after the file every set it declares must have been played to its end.
 */
import path from 'node:path';
import { getEvent, listContestConfigTemplates, listSportLeagues, type Client } from '@poolmaster/contract/sdk';
import { ROWS, type PlayedSet, type PlayedSetup } from './rows';

/** The row file a test runs in: the key `ROWS` lists it by. */
function rowFile(): string {
  const { testPath } = expect.getState();
  if (testPath === undefined) throw new Error('A contest was created outside a test');
  return path.basename(testPath);
}

const sameSetup = (left: PlayedSetup, right: PlayedSetup) => left.league === right.league && left.templateKey === right.templateKey;

/** The setups this file's rows created, in the order they were first created. */
const created: PlayedSetup[] = [];

/** The setups the file declares; a file `ROWS` does not name declares none. */
function declared(file: string): readonly PlayedSetup[] {
  return Object.hasOwn(ROWS, file) ? ROWS[file].setups : [];
}

/** The sets the file declares it plays to their end. */
function declaredSets(file: string): readonly PlayedSet[] {
  return Object.hasOwn(ROWS, file) ? (ROWS[file].sets ?? []) : [];
}

/** Each sport league's setups by template id, read once per run: templates do not change during one. */
const setupsByLeague = new Map<string, Promise<Map<string, PlayedSetup>>>();

function setupsOf(client: Client, sportLeagueId: string): Promise<Map<string, PlayedSetup>> {
  let setups = setupsByLeague.get(sportLeagueId);
  if (setups === undefined) {
    setups = Promise.all([
      listContestConfigTemplates({ client, query: { sportLeagueId }, throwOnError: true }).then((answer) => answer.data.templates),
      listSportLeagues({ client, throwOnError: true }).then((answer) => answer.data.sportLeagues),
    ]).then(([templates, sportLeagues]) => {
      const league = sportLeagues.find((each) => each.id === sportLeagueId);
      if (league === undefined) throw new Error(`Sport league ${sportLeagueId} is not listed`);
      return new Map(templates.map((template) => [template.id, { league: league.urlSegment, templateKey: template.templateKey }]));
    });
    setupsByLeague.set(sportLeagueId, setups);
  }
  return setups;
}

/** The template a create named, by its league and key, read through the API as the creator sees it. */
async function setupOf(client: Client, templateId: string, sportEventId: string): Promise<PlayedSetup> {
  const { event } = (await getEvent({ client, path: { eventId: sportEventId }, throwOnError: true })).data;
  const setup = (await setupsOf(client, event.sportLeagueId)).get(templateId);
  if (setup === undefined) throw new Error(`A contest was created from template ${templateId}, which its event's league does not list`);
  return setup;
}

/**
 * A contest the client created from a template: refused here unless the row's file declares the
 * setup. A create that names no template (a commissioner's own rules) plays no setup.
 */
export async function noteCreatedContest(client: Client, body: unknown): Promise<void> {
  if (typeof body !== 'object' || body === null) return;
  const { templateId, sportEventIds } = body as { templateId?: unknown; sportEventIds?: unknown };
  if (typeof templateId !== 'string' || !Array.isArray(sportEventIds) || typeof sportEventIds[0] !== 'string') return;
  const setup = await setupOf(client, templateId, sportEventIds[0]);
  const file = rowFile();
  if (!declared(file).some((each) => sameSetup(each, setup))) {
    throw new Error(`${file} created a contest from ${setup.league} ${setup.templateKey}, which rows.ts does not list for it: add it to ROWS['${file}']`);
  }
  if (!created.some((each) => sameSetup(each, setup))) created.push(setup);
}

/** Every setup the file declares was created by its rows. */
export function expectDeclaredSetupsCreated(): void {
  const file = rowFile();
  const missing = declared(file).filter((setup) => !created.some((each) => sameSetup(each, setup)));
  const unplayed = declaredSets(file).filter((set) => !playedSets.includes(set.folder)).map((set) => set.folder);
  expect({ file, declaredButNotCreated: missing, declaredButNotPlayedToTheEnd: unplayed }).toEqual({ file, declaredButNotCreated: [], declaredButNotPlayedToTheEnd: [] });
}

/** The committed sets this file's rows played to their last due moment, by folder under `sets`. */
const playedSets: string[] = [];

/**
 * The finding kind a set the file plays may leave open at its end, as its declaration states;
 * refused for a set the file does not declare, before it is noted as played to its end.
 */
export function leftOpenBy(folder: string): string | undefined {
  const file = rowFile();
  const set = declaredSets(file).find((each) => each.folder === folder);
  if (set === undefined) throw new Error(`${file} played ${folder} to its end, which rows.ts does not list for it: add { folder: '${folder}' } to ROWS['${file}'].sets`);
  return set.leavesOpen?.kind;
}

/** A declared set the row played through its last due moment, with no finding left open but the one it declares. */
export function notePlayedToEnd(folder: string): void {
  if (!playedSets.includes(folder)) playedSets.push(folder);
}
