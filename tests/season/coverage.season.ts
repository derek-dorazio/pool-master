/**
 * The coverage guard (test code): every contest type a feed league's setups offer, read through
 * the API from a fresh environment, against the rows that play them (`rows.ts`). A setup no row
 * plays fails the run, unless `PENDING` holds it against the open ticket that blocks it; so does a
 * pending entry a row now plays or nothing offers, and a row naming a setup nothing offers. The
 * pending pairs are listed and written to the CI job's summary. Each feed league's sync is turned on first, to the provider league its slots are mapped
 * to, since a Clutch Card setup is offered only by a league synced from a feed that scores players.
 * So the guard writes to the environment it reads: harmless, since `SeasonRun.start` makes a fresh
 * one for this file alone and no other row shares it. The vendor here serves nothing: the syncs the
 * tick starts in the guard's few seconds read nothing, and nothing here reads what they did.
 */
import { appendFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { getSportLeagueStructure, listContestConfigTemplates, listSportLeagues, updateSportLeague } from '@poolmaster/shared/generated/hey-api';
import { must } from './harness';
import { COVERED, PENDING } from './rows';
import { SeasonRun } from './run';

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

const pairKey = (league: string, contestType: string) => `${league} ${contestType}`;

test('every contest type a feed league offers is played by a row or held by an open ticket, every pending one is still offered and unplayed, and every row plays one on offer from a file that is there', async () => {
  run = await SeasonRun.start([], () => ({}));
  const admin = run.admin;
  const offered = new Set<string>();
  for (const league of (await must(listSportLeagues({ client: admin }), 'List the sport leagues')).sportLeagues) {
    const structure = await must(getSportLeagueStructure({ client: admin, path: { sportLeagueId: league.id } }), `Read ${league.name}'s structure`);
    // The provider leagues the league's slots are mapped to: a fed league syncs from one of them.
    const codes = new Set(structure.phases.flatMap((phase) => phase.competitions.flatMap((competition) => competition.slots.flatMap((slot) => slot.providerMappings.map((mapping) => mapping.providerLeagueCode)))));
    if (codes.size === 0) continue;
    if (codes.size > 1) throw new Error(`${league.name}'s slots are mapped to several provider leagues (${[...codes].join(', ')}); the guard turns on one`);
    const [code] = codes;
    const providerLeagueId = run.providerLeagueIds.get(code);
    if (providerLeagueId === undefined) throw new Error(`${league.name}'s slots are mapped to ${code}, which the provider does not list`);
    await must(updateSportLeague({ client: admin, path: { sportLeagueId: league.id }, body: { syncProviderLeagueId: providerLeagueId } }), `Turn on ${league.name}'s sync`);
    const { templates } = await must(listContestConfigTemplates({ client: admin, query: { sportLeagueId: league.id, active: true } }), `List ${league.name}'s setups`);
    for (const template of templates) offered.add(pairKey(league.urlSegment, template.contestType));
  }

  const covered = new Set(COVERED.map((each) => pairKey(each.league, each.contestType)));
  const pending = new Map(PENDING.map((each) => [pairKey(each.league, each.contestType), each.blockedBy]));
  const uncovered = [...offered].filter((pair) => !covered.has(pair)).sort();
  const report = [
    `Full-season suite coverage: ${String(offered.size - uncovered.length)} of ${String(offered.size)} feed league contest types have a row.`,
    ...uncovered.map((pair) => `- no row: ${pair}${pending.has(pair) ? ` (pending ${pending.get(pair) ?? ''})` : ''}`),
  ].join('\n');
  process.stdout.write(`${report}\n`);
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  if (summary) appendFileSync(summary, `${report}\n`);

  // Every offered type no row plays is held by its ticket; a pending entry a row plays, or that is
  // no longer offered, comes off the list.
  expect(uncovered.filter((pair) => !pending.has(pair))).toEqual([]);
  expect([...pending.keys()].filter((pair) => covered.has(pair) || !offered.has(pair))).toEqual([]);
  expect(COVERED.filter((each) => !offered.has(pairKey(each.league, each.contestType)))).toEqual([]);
  expect(COVERED.filter((each) => !existsSync(path.join(__dirname, each.row)))).toEqual([]);
});
