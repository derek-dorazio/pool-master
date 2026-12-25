/**
 * Holds each row to the setups `rows.ts` says it plays (test code, #3864). The guard
 * (`coverage.season.ts`) reads that declaration and nothing else, so the declaration has to be
 * what the row does. Every signed-in client of the harness reports each contest it creates
 * (`noteCreatedContest`). A setup the row's file does not declare fails that create there and
 * then. After the file, every setup it declares must have been created (`expectDeclaredSetupsCreated`,
 * run for every season file by `declared-setups-check.ts`). The names are the setup's league URL
 * segment and template key, as `rows.ts` writes them.
 */
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { getEvent, listContestConfigTemplates, listSportLeagues, type Client } from '@poolmaster/contract/sdk';
import { ROWS, type PlayedSetup } from './rows';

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
  return Object.hasOwn(ROWS, file) ? ROWS[file] : [];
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
  if (process.env['LEARN_SETUPS'] || process.env['CI']) { process.stdout.write(`DECLARE-SETUP ${file} ${setup.league} ${setup.templateKey}\n`); appendFileSync('/tmp/learned-setups.txt', `${file} ${setup.league} ${setup.templateKey}\n`); return; }
  if (!declared(file).some((each) => sameSetup(each, setup))) {
    throw new Error(`${file} created a contest from ${setup.league} ${setup.templateKey}, which rows.ts does not list for it: add it to ROWS['${file}']`);
  }
  if (!created.some((each) => sameSetup(each, setup))) created.push(setup);
}

/** Every setup the file declares was created by its rows. */
export function expectDeclaredSetupsCreated(): void {
  if (process.env['LEARN_SETUPS'] || process.env['CI']) return;
  const file = rowFile();
  const missing = declared(file).filter((setup) => !created.some((each) => sameSetup(each, setup)));
  expect({ file, declaredButNotCreated: missing }).toEqual({ file, declaredButNotCreated: [] });
}

/** The committed sets this file's rows played to their last due moment, by folder under `sets`. */
const playedSets: string[] = [];

/** A committed set the row played through its last due moment. */
export function notePlayedToEnd(folder: string): void {
  const file = rowFile();
  if (process.env['LEARN_SETUPS'] || process.env['CI']) process.stdout.write(`DECLARE-SET ${file} ${folder}\n`);
  if (!playedSets.includes(folder)) playedSets.push(folder);
}
