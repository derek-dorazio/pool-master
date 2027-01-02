// #300 — classifies a PR's changed files into the CI areas they can affect, so jobs that cannot
// be affected are skipped. See docs/CI-AND-QUALITY-GATES.md.
//
// The whole design rests on one asymmetry: running a suite needlessly costs a few minutes, while
// skipping one that was needed puts a defect on main with a green check beside it. So every rule
// here fails TOWARD running. A path nobody classified runs everything; an empty or unreadable file
// list runs everything.
//
// Jobs are gated with a job-level `if:` on these outputs, never with `on.pull_request.paths`. A
// workflow filtered at the trigger level creates no check run at all, and a required check with no
// check run reports "Expected - waiting for status to be reported" forever, so the PRs this exists
// to speed up would become the only ones that cannot merge. A job skipped by `if:` does produce a
// check run, with conclusion `skipped`, which branch protection treats as satisfied.
//
// On a push to main the classification is all-or-nothing (#778): a documentation-only push skips
// the code jobs, and with them the QA deploy, and any other push runs every job. main's run is the
// release, so it never runs only part of the suites. The workflow builds main's file list against
// the last successful main run rather than the previous commit, so a commit whose own run was
// replaced or failed is still in the list and still gets tested and deployed.
//
// A pull request into a UI batch branch (`ui-batch/<n>`, rules/workflow-rules.md §6 *UI batch
// branches*) is classified with `--ui-batch`. Its PR run is the quick check only, and the batch's
// landing PR into main runs everything, so a batch may carry web-app changes alone: any change that
// would run the service suites, or that forces every area on, is refused here with a failing
// `changes` job, and belongs in its own PR to main.
//
// `season` gates the full-season suite (tests/season), the stability gate on the API
// (rules/architecture-principles.md §5, move A): it runs when the API, the shared package or the
// suite itself changes, and with everything else when a shared build input or an unclassified path
// changes. A web-app-only or test-only change elsewhere does not run it.
//
// CLI: node scripts/ci-changed-areas.mjs <file-list-path> [--all-or-nothing] [--ui-batch]
// Writes `code=`, `service=`, `client=`, `season=` and `batch=` lines to $GITHUB_OUTPUT, and a human summary
// to stdout. Exits 1 when a UI batch pull request carries a change that is not web-app only.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

// Documentation and narrative only. A change confined to these cannot break a build or a test,
// so it skips every code job. all-contract-gates still runs and still covers what these CAN
// break: the rule scanners, and #147's plan-reference scanner.
const DOC_ONLY_PREFIXES = [
  // The retired names, one file per ticket (scripts/check-retired-names.mjs): read only by
  // `npm run rules:check`, as the single file in DOC_ONLY_FILES below is.
  'scripts/retired-names/',
  'docs/',
  'plans/',
  'rules/',
  'requirements/',
  'tech-specs/',
  '.github/ISSUE_TEMPLATE/',
];

const DOC_ONLY_FILES = [
  // Rule-scanner baselines. Only the scanners in `npm run rules:check` read them, and
  // all-contract-gates runs those on every pull request whatever this script decides; no suite,
  // build or lint reads them. A web-app sweep that shrinks a baseline must not run the service
  // suites because of it. Scripts that are code stay in EVERYTHING_PREFIXES below.
  'scripts/text-style-baseline.json',
  'scripts/titled-tile-baseline.json',
  'scripts/page-sections-baseline.json',
  'scripts/retired-names.json',
  'scripts/dead-exports.json',
  // The record of sanctioned baseline raises: only rules:check:baseline-ratchet acts on it.
  'scripts/baseline-raises.json',
  'AGENTS.md',
  'CLAUDE.md',
  'README.md',
  '.github/pull_request_template.md',
  '.github/PULL_REQUEST_TEMPLATE.md',
];

// Shared build inputs: a dependency bump, a tsconfig or lint change, a workflow edit or a change
// to the scripts the suites execute can break anything, so these force every area on.
const EVERYTHING_PREFIXES = [
  '.github/workflows/',
  '.github/actions/',
  'scripts/',
];

const EVERYTHING_FILES = [
  'package.json',
  'package-lock.json',
  'turbo.json',
  'tsconfig.json',
  'tsconfig.base.json',
  'tsconfig.sources.json',
  'eslint.config.js',
];

const SERVICE_PREFIXES = [
  'packages/core-api/',
  'packages/shared/',
  'packages/contract/',
  'packages/mock-contest-feed-provider/',
  'tests/',
  'eslint-rules/',
];

const CLIENT_PREFIXES = [
  'clients/',
  // The SDK the web app imports is built from the API's route schemas and never committed
  // (#3632), so a route change is a change under packages/core-api alone. Until then it also
  // changed the committed SDK under packages/contract, which is what ran the client jobs.
  'packages/core-api/',
  // packages/shared is in BOTH lists deliberately: the client consumes it through the generated
  // SDK, so a shared change can break client code. It was service-only until #303, whose
  // packages/shared/domain change skipped poolmaster-unit-tests -- the first qualifying PR found
  // the gap, so the gap is widened rather than documented. packages/contract is what the client
  // and the service both name, so it is in both lists for the same reason.
  'packages/shared/',
  'packages/contract/',
];

// What the full-season suite plays through: the API, what it shares with the web app, and the suite.
const SEASON_PREFIXES = [
  'packages/core-api/',
  'packages/shared/',
  'packages/contract/',
  'tests/season/',
];

// FOR NOW (Derek 2027-01-02, #3260), while the rebuilt pages land: the display strings count as
// web-app words. Two files, not their folder: the words themselves and their type (which the
// compiler holds). The folder's other files are functions the API runs (slot-label.ts,
// tier-label.ts, the lookup), and a change to one of those runs everything.
// Nearly every page PR adds its words to en-US.ts, and as a shared file it ran
// the integration shards, the functional suite and the season suite on each of them. The API's
// emails read the same strings, so this gives something up, and what still runs on such a PR is:
// the service typecheck and lint (a removed or renamed string the API uses fails to compile), the
// service unit tests (they run for every code change), and every web job. What no longer runs
// before merge is an integration, functional or season test that asserts a string's exact words;
// main's run after the merge still plays the first two, and main's scheduled season run the
// third. To go back, empty this list (#4650).
const WEB_WORDS_FOR_NOW_FILES = [
  'packages/contract/display-strings/en-US.ts',
  'packages/contract/display-strings/display-strings-module.ts',
];
const isWebWordsForNow = (file) => WEB_WORDS_FOR_NOW_FILES.includes(file);

// A test of a script runs in `npm run test:scripts` alone, which all-contract-gates runs on every
// pull request whatever this script decides; no suite, build or lint reads it.
const isScriptTest = (file) => file.startsWith('scripts/') && file.endsWith('.test.mjs');

function matches(file, prefixes, files) {
  return prefixes.some((p) => file.startsWith(p)) || files.includes(file);
}

// A page under a documentation folder that a test reads is not documentation: a change to it
// must run that test. Left out of the documentation rule, it is an unclassified path, and an
// unclassified path runs everything.
const DOCS_A_TEST_READS = [
  // tests/unit/core-api/provider-document-examples.test.ts checks the page's examples against the schemas.
  'docs/PROVIDER-DOCUMENT-LOADING.md',
];

const isDocOnly = (file) => !DOCS_A_TEST_READS.includes(file)
  && (matches(file, DOC_ONLY_PREFIXES, DOC_ONLY_FILES) || isScriptTest(file));
// A doc-only file under an everything prefix (a rule baseline in scripts/) stays doc-only.
const forcesEverything = (file) => !isDocOnly(file) && matches(file, EVERYTHING_PREFIXES, EVERYTHING_FILES);
// A doc-only file under a service prefix stays doc-only.
const isService = (file) => !isDocOnly(file) && matches(file, SERVICE_PREFIXES, []);
const isClient = (file) => matches(file, CLIENT_PREFIXES, []);
const isSeason = (file) => !isDocOnly(file) && matches(file, SEASON_PREFIXES, []);

/**
 * Returns { code, service, client, season, reason }. `code` gates lint, typecheck, build and the
 * service unit tests; `service` and `client` gate the other test suites.
 *
 * An empty list means we could not determine what changed, which is not the same as "nothing
 * changed" — it runs everything.
 */
export function classifyChanges(files, { allOrNothing = false } = {}) {
  const result = classifyFiles(files);
  if (allOrNothing && result.code) {
    return { ...result, service: true, client: true, season: true };
  }
  return result;
}

function classifyFiles(files) {
  if (!files || files.length === 0) {
    return { code: true, service: true, client: true, season: true, reason: 'no file list; running everything' };
  }

  if (files.every(isDocOnly)) {
    return { code: false, service: false, client: false, season: false, reason: 'documentation and narrative only' };
  }

  if (files.some(forcesEverything)) {
    return { code: true, service: true, client: true, season: true, reason: 'shared build input changed' };
  }

  let service = files.some((f) => isService(f) && !isWebWordsForNow(f));
  let client = files.some(isClient);
  let season = files.some((f) => isSeason(f) && !isWebWordsForNow(f));

  // A path that is neither documentation nor anything we classified is unknown, and unknown runs
  // everything. This is the branch that keeps a new top-level directory from silently skipping
  // the suites.
  const unclassified = files.filter((f) => !isDocOnly(f) && !isService(f) && !isClient(f));
  if (unclassified.length > 0) {
    service = true;
    client = true;
    season = true;
  }

  return {
    code: true,
    service,
    client,
    season,
    reason: unclassified.length > 0
      ? `unclassified path(s), running everything: ${unclassified.slice(0, 3).join(', ')}`
      : `service=${service} client=${client} season=${season}`,
  };
}

/**
 * The files a UI batch pull request may not carry: everything that is neither documentation nor
 * web-app only, and any package.json (a dependency change goes to main). Empty means the change
 * may go into a batch.
 */
export function uiBatchViolations(files) {
  if (!files || files.length === 0) return ['(no file list)'];
  return files.filter((f) => !isDocOnly(f)
    && (!isClient(f) || isService(f) || f.endsWith('/package.json')));
}

function main(argv) {
  const allOrNothing = argv.includes('--all-or-nothing');
  const uiBatch = argv.includes('--ui-batch');
  const listPath = argv.find((a) => !a.startsWith('--'));
  let files = [];
  if (listPath && fs.existsSync(listPath)) {
    files = fs.readFileSync(listPath, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
  }

  const { code, service, client, season, reason } = classifyChanges(files, { allOrNothing });

  console.log(`${files.length} changed file(s); ${reason}`);
  console.log(`  code=${code} service=${service} client=${client} season=${season}`);
  if (files.length > 0 && files.length <= 40) {
    for (const f of files) console.log(`    ${f}`);
  }

  const out = process.env.GITHUB_OUTPUT;
  if (out) {
    fs.appendFileSync(out, `code=${code}\nservice=${service}\nclient=${client}\nseason=${season}\nbatch=${uiBatch}\n`);
  }

  if (uiBatch) {
    const refused = uiBatchViolations(files);
    if (refused.length > 0) {
      console.error('A UI batch pull request carries web-app changes only (rules/workflow-rules.md §6 *UI batch branches*).');
      console.error('These files need the full suites, so open them as their own pull request to main.');
      console.error('If they are main\'s, not yours, the branch was cut from main: restart it with');
      console.error('`git checkout -B <branch> origin/ui-batch/<n>` and cherry-pick your commits.');
      for (const f of refused.slice(0, 20)) console.error(`    ${f}`);
      process.exitCode = 1;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
