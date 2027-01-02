---
name: fix-broken-ci
description: Diagnosing a red CI run on PoolMaster — find the run that matters, read the failing step, match it against the causes seen before (browser install, the QA deploy gate, migration timestamps, a route the contract output cannot be built from, lint memory, coverage floors, a QA deploy that never stabilized) and fix the cause. Use when someone says CI is broken, main is red, or a PR's checks fail for no obvious reason.
user-invocable: true
allowed-tools: [Read, Grep, Glob, Edit, Write, Bash]
---

# Fixing broken CI

The `release-check` skill says what a failing gate means for the code and why "flake" is a
diagnosis, not a default; read it first. This skill is the triage: which run to look at, the
failures this repository has seen more than once, and the fix for each. The job graph and
every gate are in `docs/CI-AND-QUALITY-GATES.md`.

Never skip, disable or quarantine a test to get green (`rules/testing-rules.md` §1C
*Test-Disable Discipline*), and never change application code to make a test pass
(`rules/testing-rules.md` §1B *Forbidden Application-Code Patterns*).

## Step 1 — find the run that matters

- **"CI is broken" usually means main.** Look at main's newest run and every open PR's latest
  run before touching anything. A failure on main and on every PR is main's; a failure on one
  PR is that PR's (`rules/workflow-rules.md` §2 *Know The CI Baseline Before You Start*).
- **Only the newest main run counts.** A push to main tests and does not deploy; QA deploys on a
  manual run. Re-running an older deploy run after a newer one has deployed fails "Verify
  deployed PoolMaster frontend release" every time, because QA now serves the newer commit.
  Never re-run a superseded deploy run.
- **The tracking issues have the log.** A red main build is reported, with the failing step's
  tail, on the open issue "CI is failing on main"; a red deploy or QA deploy gate on "QA deploy is
  failing on main". Read the latest comment before opening logs.
- **Name the job and the step.** "service-integration-tests (3/4), step Run integration tests"
  is a diagnosis's start; "CI failed" is not.

## Step 2 — match the known causes

| What fails | Cause | Fix |
|---|---|---|
| The Full-season suite is red on main ("Scheduled run failing: Full-season suite" is open) | For now no pull request plays the season rows, and main plays them once for every three backend merges (`rules/workflow-rules.md` §6 *The season suite before merge*), so the fault came in with one of the merges since the last green run | The issue lists those merges, newest first. Play the failing row locally at each (`npm run test:season -- tests/season/<row>.season.ts`) to find the one, then fix it or revert it; the next push to main plays the rows again, because a red run is always followed by a played one |
| "Install Playwright Chromium" runs past its timeout, no test ran | The runner's apt mirror is slow; the install script only reaches apt when a browser library is missing | A re-run is justified (no test ran). If it repeats, read the script's `ldd` output for the missing library |
| Browser journey, a save whose new row never appears in the list it returns to (seen as golden journey act 1 "create a golf tour"): the tour saves (teardown inactivates it) but its row never appears in the searched tours list, on both tries | The list page's read was still in flight when the save landed (the step leaves for New before the list answers, and QA answers slowly right after a deploy). Invalidating did not cancel it, so the page that opened after the save joined that read and kept its pre-save answer | Fixed in `useInvalidatingMutation`, which cancels a read in flight before invalidating it. A save whose new row does not show after it is this class of bug: look for a write that invalidates without that hook, not at the test's timeout |
| `rules:check:migration-timestamps`, or a deploy's migrate step after two PRs merged | Two branches stamped migrations alike, or a branch's migration sorts before one main already applied | Rename the branch's own, unapplied migration to a timestamp after main's latest. Never rename a migration main has shipped: Prisma records applied migrations by name |
| `all - contract output` in `contract-output` (then `all-contract-gates` fails its first step) | The contract output is built from the routes at this step and never committed. A route or DTO the export cannot read, an operation the `API_ROUTES` manifest names that no route has, or application start-up that now needs a value the export does not set | Run `npm run api:refresh` locally and fix what it reports in the route, the DTO or the manifest (`packages/contract/scripts/api-routes.mjs`). There is no generated file to commit |
| A later job spends about 20 seconds in `Contract output` instead of under one | Its restore missed: the cache entry `contract-output` uploaded does not match the job's checkout, so the job built the output itself. The result is still right | Nothing for one run. If every run does it, an input of the `generate` task in `turbo.json` differs between jobs (a file a step writes before the restore); move the restore before that step |
| `service - lint <pass>` dies with exit 134, "JavaScript heap out of memory" | Lint outgrew CI's heap; local containers have more memory, so it passes locally | Reproduce with `npm run lint:service:<pass>` and the CI step's `NODE_OPTIONS` (see `ci.yml`), then split that pass into smaller programs as `lint:service` already is, a new pass being a new `lint:service:` script and matrix entry, rather than raise the heap. Not a flake |
| Backend unit coverage below its floor | A Jest unit floor in `tests/jest.config.js` (scoring, logic) is measured on the unit run alone | Read the numbers from the unit job and add tests for the slice's code. A floor is never lowered to let a slice through (`docs/CI-AND-QUALITY-GATES.md` *Coverage thresholds*) |
| "Under coverage floor" or a coverage-floor configuration problem | A file is under its per-file floor (merged unit and integration report in `service-integration-tests`; web in `poolmaster-unit-tests`), or a file improved past its exception and the check asks to raise or delete it | For a file under its floor, add tests. For an exception the file outgrew, run `node scripts/check-coverage-floors.mjs --config <that job's config> --root <root> <report> --suggest` on CI's report (the job's coverage artifact), not a local run, and copy only the rows that changed. An exception only rises (`rules/testing-rules.md` §1 *Coverage Floors*) |
| `deploy-qa`: "QA ECS service failed to stabilize" | The new task was stopped before passing its health checks: usually a boot slower than the grace period (exit 137, failed ELB health checks), or a crash on start | Read the "Dump ECS stabilization diagnostics" step: it prints the stopped task's last log lines. A crash is a code fix. A slow boot is measured locally by timing the app's `ready()` with auto start disabled; a larger task or grace period is a Terraform change, the user's call, made with the `apply-terraform` skill |
| A red deploy run whose build jobs are green | Not every red deploy run is a failed rollout: the QA deploy gate runs after it | Check `deploy-qa` itself before calling the deploy broken |
| A functional test fails "Exceeded timeout of 30000 ms", then its suite's `afterAll` cleanup hits a foreign key error | The test's work, running on after the timeout, still holds the rows cleanup deletes; the cleanup error is a symptom. A test that loads a whole sport data file over HTTP sits near the 30 s default | Time the test locally (`--json` gives each test's duration). One that needs more than about half the default gets its own budget as the third argument to `it`, as the heavy suites do; a test that got slower than before is a performance defect to find, not a budget to raise |
| `service-functional-api-tests` (the aggregate job) fails "Declared query ceilings no request of their route went over the budget" with every shard green | A route's `queryCeiling` is no longer needed anywhere in the run: no shard's request of it went over the budget, often because a change made the route cheaper or took away its biggest caller | Take the ceiling off the route or lower it to what the route now runs, as an unsharded local run's teardown says. If the route still costs more on real data, add the functional case that does what an admin does at that size, and declare its measured number (`rules/testing-rules.md`, the query budget) |
| The same job fails "The query ceiling check has no answer from every functional shard" | A shard's teardown wrote no answer (it was filtered, or its upload step failed) | Read that shard's log. Never pass the check on fewer shards |
| A job ends `cancelled` at its time limit plus five minutes, with no log, and its running step still reads `in_progress` | GitHub lost the runner: it told the machine to stop, got no answer and closed the job itself. The missing log is the deciding sign: a live runner closes its steps and uploads the log even when the job is cancelled, whatever a test was doing. (A test that waits on a promise forever is also failed by name at Jest's `testTimeout`; a synchronous endless loop is not.) Read the job with `gh api repos/{owner}/{repo}/actions/jobs/{id}` and its annotations; "Canceling since a higher priority waiting request" with no steps and no runner name is a job still queued when a newer push replaced it, not a hang | Nothing can be read from the lost machine, so a re-run of that job is justified once. If the same job is lost again, suspect the work itself: run its shard locally and watch the memory of Jest and Postgres |
| DB-backed suites fail locally but not in CI | Two lanes ran against one database at once, or the database is dirty | Run them one at a time and reset with `npm run db:test:reset` (`rules/workflow-rules.md` §3 *Required Local Validation Before Push*) |

Anything else is a real failure until shown otherwise: reproduce it locally on the same commit
before changing anything.

**A test that fails and then passes on the same commit** is a known flaky test, not a closed
case. Read `tests/flaky-tests.json` first: a listed test gets the run's id added to its ticket.
An unlisted one gets a ticket (the test, the run, what the failure said, what is known of the
cause) and an entry, in the same turn, per `rules/testing-rules.md` §1C *Known flaky tests are
tracked, never skipped*. Never write "flake" as the closing note, and never skip, retry or
quarantine the test. A PR that fixes one removes its entry.

## Step 3 — fix it

1. Branch from main. A failure that is a defect gets a failing test first
   (`rules/testing-rules.md` §3 *Defect Verification Protocol*); a CI-configuration fix gets a
   test where its script has one (`scripts/*.test.mjs`).
2. Run the gate set (`rules/workflow-rules.md` §3 *Required Local Validation Before Push*),
   then open the PR. Say in its body which run failed, why, and how the fix was checked.
3. A failure that is not yours to fix (another PR's, or a provider outage) is reported to the
   user with the run, the step and the cause, not left for the next session to rediscover.
4. If the cause was new, add its row to the table above in the same PR.

## Where this goes wrong

- **Re-running until green.** A re-run is justified only when the job died before a test ran,
  the same commit passed before, or GitHub lost the runner (no log, the step still
  `in_progress`), and then once.
- **Fixing the newest symptom.** When several runs are red, find the first red one: later
  failures are often the same cause.
- **Calling the deploy broken from a red deploy gate**, or the gate broken from a red deploy.
- **Merging over red.** A PR merges green, and main's red is fixed before more merges stack on
  it.
