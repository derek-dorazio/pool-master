/**
 * The coverage guard (test code): every contest type a feed league's setups offer, read through
 * the API from a fresh environment, against the rows that play them (`rows.ts`). A row naming a
 * setup nothing offers fails the run. A setup no row plays is listed, and written to the CI job's
 * summary, but does not fail it yet: the guard turns strict once every feed league has its row
 * (#2744). Each feed league's sync is turned on first, since a Clutch Card setup is offered only by
 * a league synced from a feed that scores players. The vendor here serves nothing: the syncs the
 * tick starts in the guard's few seconds read nothing, and nothing here reads what they did.
 */
import { appendFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { getSportLeagueStructure, listContestConfigTemplates, listSportLeagues, listSyncableProviderLeagues, updateSportLeague } from '@poolmaster/shared/generated/hey-api';
import { must } from './harness';
import { COVERED } from './rows';
import { SeasonRun } from './run';

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

const pairKey = (league: string, contestType: string) => `${league} ${contestType}`;

test('every feed league\'s contest types are listed against the rows that play them, and every row plays one on offer from a file that is there', async () => {
  run = await SeasonRun.start([], () => ({}));
  const admin = run.admin;
  const offered = new Set<string>();
  for (const league of (await must(listSportLeagues({ client: admin }), 'List the sport leagues')).sportLeagues) {
    const structure = await must(getSportLeagueStructure({ client: admin, path: { sportLeagueId: league.id } }), `Read ${league.name}'s structure`);
    const fed = structure.phases.some((phase) => phase.competitions.some((competition) => competition.slots.some((slot) => slot.providerMappings.length > 0)));
    if (!fed) continue;
    const providerLeague = (await must(listSyncableProviderLeagues({ client: admin, path: { sportLeagueId: league.id } }), `List ${league.name}'s provider leagues`)).providerLeagues.at(0);
    if (providerLeague !== undefined) await must(updateSportLeague({ client: admin, path: { sportLeagueId: league.id }, body: { syncProviderLeagueId: providerLeague.providerLeagueId } }), `Turn on ${league.name}'s sync`);
    const { templates } = await must(listContestConfigTemplates({ client: admin, query: { sportLeagueId: league.id, active: true } }), `List ${league.name}'s setups`);
    for (const template of templates) offered.add(pairKey(league.urlSegment, template.contestType));
  }

  const covered = new Set(COVERED.map((each) => pairKey(each.league, each.contestType)));
  const uncovered = [...offered].filter((pair) => !covered.has(pair)).sort();
  const report = [`Full-season suite coverage: ${String(offered.size - uncovered.length)} of ${String(offered.size)} feed league contest types have a row.`, ...uncovered.map((pair) => `- no row: ${pair}`)].join('\n');
  process.stdout.write(`${report}\n`);
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  if (summary) appendFileSync(summary, `${report}\n`);

  expect(COVERED.filter((each) => !offered.has(pairKey(each.league, each.contestType)))).toEqual([]);
  expect(COVERED.filter((each) => !existsSync(path.join(__dirname, each.row)))).toEqual([]);
});
