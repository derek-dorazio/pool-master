/**
 * The coverage guard (test code, #3864): every situation and every variant that the active setups
 * of the switched-on leagues offer is played by a row. The setups are read through the API from a
 * fresh environment and sorted by the facts in `situations.ts`; the rows' setups are the ones
 * `rows.ts` declares, which each row is held to as it plays (`declared-setups.ts`). A situation or
 * variant no declared setup has fails the run, unless a setup of it is in `PENDING` against the
 * open GitHub issue that blocks it. So does a pending entry whose issue is closed, that a row now
 * plays, that nothing offers or that a row's setup already stands for, and a declared setup
 * nothing offers. The counts and the unplayed ones are written to the CI job's summary. The issues
 * are read with `GITHUB_TOKEN` and `GITHUB_REPOSITORY`: a local run without them skips that check
 * and says so, and a CI run without them fails.
 *
 * Each fed league's sync is turned on first, to the provider league its slots are mapped to,
 * since a Clutch Card setup is offered only by a league synced from a feed that scores players. So
 * the guard writes to the environment it reads: harmless, since `SeasonRun.start` makes a fresh one
 * for this file alone and no other row shares it. The vendor here serves nothing: the syncs the
 * tick starts in the guard's few seconds read nothing, and nothing here reads what they did.
 */
import { appendFileSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { getSportLeagueStructure, listContestConfigTemplates, listPlatformTierProfiles, listSportLeagues, selectSyncProviders, type Client } from '@poolmaster/contract/sdk';
import { SetProvider } from '@poolmaster/test-data-documents/document-set';
import { COMMITTED_SETS, readCommittedSet } from '@poolmaster/test-data-documents/read-set';
import { must } from './harness';
import { PENDING, PENDING_SETS, ROWS, type PlayedSetup } from './rows';
import { SeasonRun } from './run';
import { situationOf, tierCountOf, variantOf, type CoveredSlot, type Setup, type SportLeague } from './situations';

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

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
  for (const ticket of [...new Set([...PENDING, ...PENDING_SETS].map((each) => each.ticket))].sort((a, b) => a - b)) {
    const state = await issueState(token, repository, ticket);
    if (state !== 'open') problems.push(`#${String(ticket)} is ${state ?? 'not an issue'}: add its row, or take its entries off PENDING`);
  }
  return problems;
}

/**
 * Every committed test-data set, by its folder under `sets` (a set family's league folder holding a
 * manifest), with the league it feeds. A set of real events as played (one naming the PoolMaster
 * provider) is left out: it is never moved in time, so its started events cannot be played again,
 * and its later rounds are added only as they are played.
 */
function committedSets(): Array<{ folder: string; league: string }> {
  return readdirSync(COMMITTED_SETS)
    .flatMap((family) => readdirSync(path.join(COMMITTED_SETS, family)).map((league) => `${family}/${league}`))
    .filter((folder) => existsSync(path.join(COMMITTED_SETS, folder, 'manifest.json')))
    .map((folder) => ({ folder, set: readCommittedSet(folder) }))
    .filter(({ set }) => set.provider === SetProvider.TEST_DATA)
    .map(({ folder, set }) => ({ folder, league: set.manifest.sportLeagueUrlSegment }))
    .sort((a, b) => a.folder.localeCompare(b.folder));
}

/** An offered setup with the situation and variant it stands for. */
interface OfferedSetup extends PlayedSetup {
  situation: string;
  variant: string;
}

const sameSetup = (left: PlayedSetup, right: PlayedSetup) => left.league === right.league && left.templateKey === right.templateKey;
const named = ({ league, templateKey }: PlayedSetup) => `${league} ${templateKey}`;

/** Turns on the league's sync to the provider league its slots are mapped to; a league whose slots name none is not fed. */
async function switchOnSync(admin: Client, league: SportLeague, structure: Awaited<ReturnType<typeof structureOf>>, providerLeagueIds: ReadonlyMap<string, string>) {
  const codes = new Set(structure.phases.flatMap((phase) => phase.competitions.flatMap((competition) => competition.slots.flatMap((slot) => slot.providerMappings.map((mapping) => mapping.providerLeagueCode)))));
  if (codes.size === 0) return;
  if (codes.size > 1) throw new Error(`${league.name}'s slots are mapped to several provider leagues (${[...codes].join(', ')}); the guard turns on one`);
  const [code] = codes;
  const providerLeagueId = providerLeagueIds.get(code);
  if (providerLeagueId === undefined) throw new Error(`${league.name}'s slots are mapped to ${code}, which the provider does not list`);
  await must(selectSyncProviders({ client: admin, path: { sportLeagueId: league.id }, body: { providerLeagueId } }), `Turn on ${league.name}'s sync`);
}

const structureOf = (admin: Client, league: SportLeague) => must(getSportLeagueStructure({ client: admin, path: { sportLeagueId: league.id } }), `Read ${league.name}'s structure`);

/** The slots a setup covers, each with its phase and competition, from the league's structure. */
function coveredSlotsOf(setup: Setup, structure: Awaited<ReturnType<typeof structureOf>>): CoveredSlot[] {
  const byId = new Map(structure.phases.flatMap((phase) => phase.competitions.flatMap((competition) => competition.slots.map((slot) => [slot.id, { phase: phase.phase, competition, slot }] as const))));
  return setup.slots.map((each) => {
    const covered = byId.get(each.id);
    if (covered === undefined) throw new Error(`${setup.templateKey} covers slot ${each.key}, which its league's structure does not list`);
    return covered;
  });
}

test('every situation and variant the switched-on leagues offer is played by a row or held by an open ticket, every pending setup is still needed, offered and blocked by an open issue, and every row plays setups on offer from a file that is there', async () => {
  run = await SeasonRun.start([], () => ({}));
  const admin = run.admin;
  const { platformTierProfiles } = await must(listPlatformTierProfiles({ client: admin }), 'List the tier profiles');
  const tiersOf = new Map(platformTierProfiles.map((profile) => [profile.id, tierCountOf(profile)]));
  const offered: OfferedSetup[] = [];
  const switchedOn: string[] = [];
  // Every league's setups, switched on or not: a row may play a league that is not on yet.
  const onOffer: PlayedSetup[] = [];
  for (const league of (await must(listSportLeagues({ client: admin }), 'List the sport leagues')).sportLeagues) {
    const structure = await structureOf(admin, league);
    await switchOnSync(admin, league, structure, run.providerLeagueIds);
    const { templates } = await must(listContestConfigTemplates({ client: admin, query: { sportLeagueId: league.id } }), `List ${league.name}'s setups`);
    const active = templates.filter((each) => each.active);
    onOffer.push(...active.map((setup) => ({ league: league.urlSegment, templateKey: setup.templateKey })));
    if (!league.isActive) continue;
    switchedOn.push(league.urlSegment);
    for (const setup of active) {
      // A Clutch Card tiers players; every other tiered type tiers the league's teams or field.
      const profileId = setup.contestType === 'CLUTCH_CARD' ? league.playerPlatformTierProfileId : league.platformTierProfileId;
      const tiers = profileId === null ? null : (tiersOf.get(profileId) ?? null);
      offered.push({ league: league.urlSegment, templateKey: setup.templateKey, situation: situationOf(league, setup, coveredSlotsOf(setup, structure)), variant: variantOf(setup, tiers) });
    }
  }

  const declared = Object.values(ROWS).flatMap((plays) => plays.setups);
  const played = offered.filter((setup) => declared.some((each) => sameSetup(each, setup)));
  const pending = new Map(PENDING.map((entry) => [entry, offered.find((setup) => sameSetup(setup, entry))]));
  const unplayed = (key: 'situation' | 'variant') => {
    const all = [...new Set(offered.map((setup) => setup[key]))];
    const unheld = all.filter((value) => !played.some((setup) => setup[key] === value));
    return { all, unheld, unpended: unheld.filter((value) => ![...pending.values()].some((setup) => setup?.[key] === value)) };
  };
  const situations = unplayed('situation');
  const variants = unplayed('variant');
  const example = (key: 'situation' | 'variant', value: string) => offered.filter((setup) => setup[key] === value).map(named).join(', ');
  // Every switched-on league's committed sets are played to their end by a row that declares them.
  const declaredSets = new Set(Object.values(ROWS).flatMap((plays) => (plays.sets ?? []).map((set) => set.folder)));
  const pendingSets = new Set(PENDING_SETS.map((each) => each.folder));
  const sets = committedSets();
  const unplayedSets = sets.filter((set) => switchedOn.includes(set.league) && !declaredSets.has(set.folder)).map((set) => set.folder);
  const report = [
    `Full-season suite coverage: ${String(sets.filter((set) => switchedOn.includes(set.league)).length - unplayedSets.length)} of ${String(sets.filter((set) => switchedOn.includes(set.league)).length)} switched-on leagues' sets are played to their end; ${String(situations.all.length - situations.unheld.length)} of ${String(situations.all.length)} situations and ${String(variants.all.length - variants.unheld.length)} of ${String(variants.all.length)} variants of ${String(offered.length)} active setups have a row.`,
    ...unplayedSets.map((folder) => `- no row plays to its end: ${folder}`),
    ...situations.unheld.map((value) => `- no row plays the situation of: ${example('situation', value)}`),
    ...variants.unheld.map((value) => `- no row plays the variant of: ${example('variant', value)}`),
  ].join('\n');
  process.stdout.write(`${report}\n`);
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  if (summary) appendFileSync(summary, `${report}\n`);

  expect(await closedTickets()).toEqual([]);
  expect({ setsNoRowPlaysToTheEnd: unplayedSets.filter((folder) => !pendingSets.has(folder)) }).toEqual({ setsNoRowPlaysToTheEnd: [] });
  expect({ pendingSetsPlayedOrGone: [...pendingSets].filter((folder) => declaredSets.has(folder) || !sets.some((set) => set.folder === folder)) }).toEqual({ pendingSetsPlayedOrGone: [] });
  expect({ declaredSetsNotCommitted: [...declaredSets].filter((folder) => !sets.some((set) => set.folder === folder)) }).toEqual({ declaredSetsNotCommitted: [] });
  expect({ situations: situations.unpended.map((value) => example('situation', value)), variants: variants.unpended.map((value) => example('variant', value)) }).toEqual({ situations: [], variants: [] });
  // A pending setup comes off once a row plays it, nothing offers it, or a played setup stands for both its situation and its variant.
  expect(
    [...pending].filter(([entry, setup]) => setup === undefined || declared.some((each) => sameSetup(each, entry)) || (!situations.unheld.includes(setup.situation) && !variants.unheld.includes(setup.variant))).map(([entry]) => named(entry)),
  ).toEqual([]);
  expect(declared.filter((each) => !onOffer.some((setup) => sameSetup(setup, each))).map(named)).toEqual([]);
  expect(Object.keys(ROWS).filter((file) => !existsSync(path.join(__dirname, file)))).toEqual([]);
});
