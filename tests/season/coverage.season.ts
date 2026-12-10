/**
 * The coverage guard (test code): every contest type a feed league's setups offer, read through
 * the API from a fresh environment, against the rows that play them (`rows.ts`). A setup no row
 * plays fails the run, unless `PENDING` holds it against the open GitHub issue that blocks it; so
 * does a pending entry whose issue is closed, that a row now plays or that nothing offers, and a
 * row naming a setup nothing offers. The pending pairs are listed and written to the CI job's
 * summary. The issues are read with `GITHUB_TOKEN` and `GITHUB_REPOSITORY`: a local run without
 * them skips that check and says so, and a CI run without them fails.
 *
 * Each feed league's sync is turned on first, to the provider league its slots are mapped to,
 * since a Clutch Card setup is offered only by a league synced from a feed that scores players. So
 * the guard writes to the environment it reads: harmless, since `SeasonRun.start` makes a fresh one
 * for this file alone and no other row shares it. The vendor here serves nothing: the syncs the
 * tick starts in the guard's few seconds read nothing, and nothing here reads what they did.
 */
import { appendFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { getSportLeagueStructure, listContestConfigTemplates, listSportLeagues, updateSportLeague } from '@poolmaster/shared/generated/hey-api';
import { must } from './harness';
import { COVERED, PENDING } from './rows';
import { SeasonRun } from './run';

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

const pairKey = (league: string, contestType: string) => `${league} ${contestType}`;

/**
 * An issue's state, or null where the number names a pull request or nothing: the same read as
 * `githubIssueState` in `scripts/check-flaky-tests.mjs`, which this CommonJS test runner can't
 * load (an ES module).
 */
const issueSchema = z.object({ state: z.string(), pull_request: z.unknown().optional() });

async function issueState(token: string, repository: string, ticket: number): Promise<string | null> {
  const response = await fetch(`https://api.github.com/repos/${repository}/issues/${String(ticket)}`, {
    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub answered ${String(response.status)} for issue #${String(ticket)}`);
  const issue = issueSchema.parse(await response.json());
  return issue.pull_request === undefined ? issue.state : null;
}

/** Each pending entry's ticket that is not an open issue, as the problem to fix; skipped, and said, on a local run with no token. */
async function closedTickets(): Promise<string[]> {
  const token = process.env['GITHUB_TOKEN'];
  const repository = process.env['GITHUB_REPOSITORY'];
  if (!token || !repository) {
    if (process.env['CI']) return ['GITHUB_TOKEN and GITHUB_REPOSITORY are not both set: CI must check that every pending entry\'s ticket is open'];
    process.stdout.write('GITHUB_TOKEN or GITHUB_REPOSITORY is not set: the check that each pending entry\'s ticket is still open was skipped.\n');
    return [];
  }
  const problems: string[] = [];
  for (const ticket of [...new Set(PENDING.map((each) => each.ticket))].sort((a, b) => a - b)) {
    const state = await issueState(token, repository, ticket);
    if (state !== 'open') problems.push(`#${String(ticket)} is ${state ?? 'not an issue'}: add its row, or take its entries off PENDING`);
  }
  return problems;
}

test('every contest type a feed league offers is played by a row or held by an open ticket, every pending one is still offered, unplayed and blocked by an open issue, and every row plays one on offer from a file that is there', async () => {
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
    const { templates } = await must(listContestConfigTemplates({ client: admin, query: { sportLeagueId: league.id } }), `List ${league.name}'s setups`);
    for (const template of templates.filter((each) => each.active)) offered.add(pairKey(league.urlSegment, template.contestType));
  }

  const covered = new Set(COVERED.map((each) => pairKey(each.league, each.contestType)));
  const pending = new Map(PENDING.map((each) => [pairKey(each.league, each.contestType), each.ticket]));
  const uncovered = [...offered].filter((pair) => !covered.has(pair)).sort();
  const report = [
    `Full-season suite coverage: ${String(offered.size - uncovered.length)} of ${String(offered.size)} feed league contest types have a row.`,
    ...uncovered.map((pair) => `- no row: ${pair}${pending.has(pair) ? ` (pending #${String(pending.get(pair))})` : ''}`),
  ].join('\n');
  process.stdout.write(`${report}\n`);
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  if (summary) appendFileSync(summary, `${report}\n`);

  // Every offered type no row plays is held by its ticket while that ticket is open; a pending
  // entry a row plays, or that is no longer offered, comes off the list.
  expect(await closedTickets()).toEqual([]);
  expect(uncovered.filter((pair) => !pending.has(pair))).toEqual([]);
  expect([...pending.keys()].filter((pair) => covered.has(pair) || !offered.has(pair))).toEqual([]);
  expect(COVERED.filter((each) => !offered.has(pairKey(each.league, each.contestType)))).toEqual([]);
  expect(COVERED.filter((each) => !existsSync(path.join(__dirname, each.row)))).toEqual([]);
});
