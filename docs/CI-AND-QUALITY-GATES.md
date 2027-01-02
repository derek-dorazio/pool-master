# CI Workflow and Quality Gates

This document describes the GitHub Actions workflow that runs on every push to
`main` and every pull request targeting `main`, and deploys QA when run by hand, and the eight quality gates
that fire inside the early `lint-typecheck` job. It also documents how to run
the same checks locally and how to remediate each failure mode.

The authoritative workflow file is `.github/workflows/ci.yml`.

## Trigger model

The workflow runs on:

- `push` to `main`: every test and build job, the local browser e2e included. No deploy.
- `pull_request` targeting `main`
- `workflow_dispatch` on `main`: the same jobs, then the deploy track. See *Deploying QA*.

The concurrency group is `ci-${{ github.ref }}`, with a `deploy-` prefix for a
`workflow_dispatch` run, so runs of the same kind on the same ref never overlap:
at most one run per group is in progress, and a newer one waits as `pending`
until the in-flight one finishes. A deploy has its own group so a merge pushed
while it is pending cannot replace it.

**Cancellation of the superseded run is asymmetric, and deliberately so** —
`cancel-in-progress` is `${{ github.event_name == 'pull_request' }}`, so it is
on for pull requests and off for `main` (#328). On a pull request a new push
supersedes the old run and nobody is waiting on the old run's artifacts, so
cancelling saves a cycle. On `main` every run is a release: it publishes images,
migrates QA and rolls the release out. Cancelling that chain does not stop the
ECS task it was waiting on — it only stops watching — so what gets destroyed is
the deploy's own record of what happened, and `deploy-qa` cancelled after
`deploy-migrate-qa` is the one window where QA's schema is new and its running
image is old. So `main` runs queue instead, and its deploys serialise in merge
order rather than the newer merge killing the older one's rollout.

One run per group can be `pending`, so a third merge arriving while the first is
still deploying replaces the queued second one rather than lining up behind it.
Nothing in flight is lost and the replaced commit still ships in the run that
does go out — only that commit's own `main` verdict does not happen.

`qa-reset.yml` keeps an unconditional `cancel-in-progress: true`, which is
correct for the opposite reason: there, nothing in flight needs protecting. A
dispatch waiting on its environment approval has done no work yet, and the
hazard is that it stays approvable indefinitely, so a second dispatch must
disarm the first. See *Resetting the QA database* below.

The deploy stages (`deploy-publish-images`, `deploy-migrate-qa`, `deploy-qa`,
`poolmaster-browser-e2e`, `deploy-health-issue`) run only on a `workflow_dispatch`
of `main` — never for a pull request, and never for a push.

### Deploying QA

QA is deployed on demand, not on every merge. A large batch of work merges to
`main` ticket by ticket, and nobody tests QA between those merges; deploying each
one cost an image build, a migration and a rollout per merge, and tied `main`'s
red or green to QA's health rather than to the code. A push to `main` now runs
every test and build job, `poolmaster-browser-e2e-local` included, so two merges
that clash still turn `main` red (with *require branches to be up to date* off,
that red run is how a clash shows). A deploy waits for every required check, the
local browser e2e, the contract gates and the migration drift check included, so
a red `main` never reaches QA.

To deploy: **Actions -> CI -> Run workflow**, branch `main`. The run tests
everything first (`changes` hands the classifier an empty list, which runs every
job) and then publishes, migrates, rolls out and runs the QA deploy gate. A
thread dispatches it through the GitHub tools' workflow trigger with `ci.yml`
on `main`.

ECR tags are immutable, so a second deploy of the same commit reuses the images
the first pushed (found by tag in `deploy-publish-images`) instead of building
and failing to push them again.

A deploy run whose tests fail reports on the "CI is failing on main" issue, as a
push run does: `main-ci-health-issue` runs on both.

### Scheduled runs raise an issue when they fail

Every workflow with a `schedule:` trigger (the full-season suite, known flaky tests, BALLDONTLIE
feed drift, the QA e2e residue sweep, the weekly CodeQL scan) is watched by `.github/workflows/scheduled-run-alarm.yml`
(#3172). GitHub's `workflow_run` event starts it when one of them completes on `main`, scheduled
or by hand, and it runs `scripts/ci-failure-report.mjs` against that run: a failure opens
"Scheduled run failing: <workflow>" (or comments on the open one) with each failed job's redacted
log tail, and the next green run closes it. `scripts/scheduled-run-alarm.test.mjs` fails when a
scheduled workflow is missing from the alarm's list. A run GitHub's scheduler skips never
completes, so it raises nothing.

### The component gallery on GitHub Pages

`.github/workflows/gallery.yml` (#4253) builds Storybook from `main` and publishes it to GitHub
Pages when a push changes `clients/poolmaster` or `packages/contract`, or when it is started by
hand. It is not part of the app's deploy, holds no secret, and **gates nothing**: no ruleset,
check or other workflow reads it, so a failed `gallery` run does not make `main` red and blocks
no merge, and it is not the red main the `fix-broken-ci` skill is for. Whoever merged the change
that broke it fixes it in their next PR; the `poolmaster-build` job already fails a PR whose
stories do not build, so a failure here is almost always Pages itself (the repository's
Settings, Pages, Source must be "GitHub Actions"). The site is public and carries a `noindex`
tag; the hosting is revisited if the repository goes private.

Its address is <https://derek-dorazio.github.io/pool-master/>, and this is the one place it is
written: a rule, a skill or a README that sends a reader to the gallery points here, so a move
changes one line. The gallery's first page is the component inventory, built from the entry
beside each shared piece's stories (`clients/poolmaster/.storybook/inventory.ts`). An agent reads
the same inventory as text with `npm run gallery:inventory`, which needs no browser. The
`poolmaster-build` job's gallery build fails a PR whose shared piece has no entry, or whose entry
points at a piece with none; that is the gallery build refusing, not a check of its own.

### Why the gated jobs carry `!cancelled()`

A path-filter job called `changes` classifies which areas a change touches,
and eight jobs read its outputs. Their conditions all begin with `!cancelled() &&
needs.contract-output.result == 'success'`, which looks redundant and is not
(#350).

GitHub skips a job whose `needs:` did not succeed **unless** its `if` uses a
status check function. `changes` can be cancelled before it starts — twice on
2026-10-05 it waited 15 minutes without being assigned a runner while siblings in
the same run got one immediately — and without a status function that skipped all
eight gated jobs and, transitively, the entire deploy chain. The run reported
`failure` having tested nothing and deployed nothing, which reads like a test
failure rather than a pipeline that did not run.

Each condition reads `needs.changes.outputs.<area> != 'false'`, not `== 'true'`
(#778). A `changes` that never finished leaves its outputs empty, so the job runs
rather than skips: the same fail-toward-running rule the classifier follows. The
explicit `needs.contract-output.result == 'success'` keeps a contract output that did not build
blocking, so this is deliberately **not** `always()`.

### Job timeouts

Every job sets `timeout-minutes`. GitHub's default is six hours, and on 2026-10-06 a
pull request's `all-contract-gates` hung from 23:29 to 05:30, holding that PR's verdict
all night. Each limit is about three times the job's longest run across 80 recent runs,
with a ten-minute floor:

| Job | Usual | Limit |
|---|---|---|
| `service-lint` (the five lint passes, one step each), `service-typecheck` (the service and browser spec typechecks and the three parts of the tests typecheck, one step each) | lint 6 to 10 min, typecheck 7 to 9 min, each plus about 1 min of setup (35 runs read on 2027-01-01) | 30 |
| `changes`, `contract-output`, `all-contract-gates`, `service-lint-typecheck` (the aggregate of the two jobs above), `service-unit-tests`, `schema-migration-drift`, `service-build`, `service-mock-provider-build`, health-issue jobs | under 2 min | 10 |
| `poolmaster-unit-tests` | 2 min | 15 |
| `service-image-smoke` | not yet measured | 15 |
| `service-integration-tests (1/3)`–`(3/3)` shards | about 13 min projected (#4705: two files at a time, three shards; six one-at-a-time shards ran 9.5 to 17.5 min); re-measure after a few runs | 25 |
| `service-functional-api-tests (1/3)`–`(3/3)` shards | about 8 min projected (#2441; the hash split ran 4 / 7.5 / 12 min on 2026-12-03) | 20 |
| `poolmaster-browser-e2e-local` | 4–9 min | 25 |
| `poolmaster-build` | 1–12 min | 30 |
| `deploy-publish-images` | 4–5 min | 20 |
| `deploy-migrate-qa` | 1.5 min (its ECS wait is capped at 10) | 30 |
| `deploy-qa` | 4–11 min (two ECS stability waits, up to 10 each) | 45 |
| `poolmaster-browser-e2e` | 1.5–3.5 min | 20 (its Playwright install may use 12) |

A timed-out job is cancelled, so the jobs that need it skip and the run fails rather than
hanging. The deploy limits are deliberately wide: stopping `deploy-qa` mid-rollout leaves
QA in the state the concurrency section above warns about. When a job's normal time grows,
raise its limit rather than removing it.

The Playwright Chromium install in both browser E2E jobs also has a step limit, because it
depends on Ubuntu's apt mirrors: on 2026-10-07 it hung four times and each hang used the
whole 25-minute job limit (#470). `scripts/ci-install-playwright-chromium.sh` gives apt
network timeouts and bounds each attempt at three minutes, retrying twice, against a usual
time of about 35 seconds, and the whole script stops after 11 minutes so it ends inside the
step's 12. `timeout` stops `npx` but not the `apt-get` it started under `sudo`, which keeps
the dpkg lock; before retrying, the script waits for that `apt-get` to finish (its downloads
still count), and stops it only when time is running out. Every step, including the
`dpkg --configure -a` repair, has its own limit, so the 11 minutes is a hard cap. The browser download is cached per
Playwright version, so only the system packages still come from the mirror.

Most runs never touch the mirror. The browser download is restored from the cache, and the
runner image already has every library Chromium links against, so the script first installs
the browser alone and checks it with `ldd`; it runs the apt install above only when a library
is missing. On 2026-10-23 a slow mirror failed four main runs in one day while apt fetched
fonts and upgrades the tests do not need.

## Repository setup — branch protection

The CI gates only enforce discipline if `main` cannot be reached without going
through them. This section documents the GitHub branch-protection ruleset that
backs the workflow. It is live on `main` (ruleset id 15875428) as configured below,
with no bypass.

Without this configuration, direct pushes to `main` bypass every gate:
the rule-enforcement scanners, the contract output's build, the review triggers marker, and
the test/build/coverage jobs. The `rules:check:pr-review-triggers` check
specifically becomes meaningless without enforced PR flow — though since #284
it is advisory, so it reports rather than blocks even when it does run.

### Where to configure

GitHub UI: `Settings → Rules → Rulesets → New ruleset`. The ruleset replaces
the older "Branch protection rules" UI; either works, but rulesets are the
forward path and the API shape this doc describes.

### Ruleset configuration

```
Ruleset name:       protect-main
Target:             branch
Conditions:         ref_name include = ~DEFAULT_BRANCH
Enforcement:        active

Rules:
  ✓ Restrict deletions
  ✓ Block force pushes (non_fast_forward)
  ✓ Require a pull request before merging
      Required approving review count: 0   (raise per-team policy)
      Dismiss stale pull request approvals when new commits are pushed: on
      Required review thread resolution: on
      Allowed merge methods: squash only
  ✓ Require status checks to pass before merging
      Require branches to be up to date before merging: on
      Required status checks:
        - all-contract-gates
        - changes
        - service-lint-typecheck
        - service-unit-tests
        - service-integration-tests
        - schema-migration-drift
        - service-functional-api-tests
        - poolmaster-unit-tests
        - poolmaster-build
        - poolmaster-browser-e2e-local
        - service-build
        - service-image-smoke
        - service-mock-provider-build
        - season-suite
  ✓ Require code scanning results
      CodeQL: security alerts high or higher, other alerts errors

Bypass list:        (empty — no exceptions)
```

A job that CI skips because the PR does not touch its area (the `changes` filter)
reports as skipped, and GitHub counts a skipped required check as passing. So a
doc-only PR is mergeable once `changes`, `all-contract-gates` and CodeQL pass, in about
two minutes.

The status check names must match the `name:` of each job in
`.github/workflows/ci.yml` exactly (for a sharded job, the aggregate job, e.g.
`service-integration-tests`, not `service-integration-tests (1/4)`). **A PR that renames,
adds or removes a gated job must say so, and the owner updates the ruleset in the same
change** — otherwise the protection silently stops gating the renamed check (it happened
once: the old list named `lint-and-typecheck` and `service-coverage-report`).

### No bypass

The bypass list is empty, on purpose. Agents act through the owner's GitHub account, which
is a repository admin, so an admin bypass would also let an agent merge a red PR through the
API — the exact hole the ruleset exists to close. GitHub rules apply to a whole branch, not
to paths, so there is no way to allow direct pushes for docs only; doc changes take a short
PR instead (`rules/workflow-rules.md` §6 *What skips the PR flow*).

### Verification via the GitHub API

After saving the ruleset, verify the configuration with:

```bash
gh api repos/derek-dorazio/pool-master/rulesets/15875428 --jq '{
  enforcement,
  include: .conditions.ref_name.include,
  bypass_actors,
  current_user_can_bypass,
  strict_status_checks: (.rules[] | select(.type=="required_status_checks") | .parameters.strict_required_status_checks_policy),
  required_status_checks: (.rules[] | select(.type=="required_status_checks") | .parameters.required_status_checks | map(.context)),
  allowed_merge_methods: (.rules[] | select(.type=="pull_request") | .parameters.allowed_merge_methods),
  code_scanning: (.rules[] | select(.type=="code_scanning") | .parameters.code_scanning_tools)
}'
```

Expected output:

```json
{
  "enforcement": "active",
  "include": ["~DEFAULT_BRANCH"],
  "bypass_actors": [],
  "current_user_can_bypass": "never",
  "strict_status_checks": true,
  "required_status_checks": ["changes", "all-contract-gates", "service-lint-typecheck", "service-unit-tests", "service-integration-tests", "service-functional-api-tests", "schema-migration-drift", "poolmaster-unit-tests", "poolmaster-build", "poolmaster-browser-e2e-local", "service-build", "service-image-smoke", "service-mock-provider-build", "season-suite"],
  "allowed_merge_methods": ["squash"],
  "code_scanning": [{"tool": "CodeQL", "security_alerts_threshold": "high_or_higher", "alerts_threshold": "errors"}]
}
```

If `include` is empty the ruleset applies to nothing. If `bypass_actors` is not empty, or
the `required_status_checks` list is missing any of the fourteen job names, the gates are
partially bypassed — fix before treating the configuration as complete.

### Why the marker check matters here

`rules:check:pr-review-triggers` (step 3 below) reads the PR body for a
literal `<!-- review:triggers -->` marker and **warns** if missing (#284 — it
used to fail). Because the ruleset refuses direct pushes, every change reaches
the check; its value now depends on the warning being read.

## CodeQL code scanning

CodeQL is the one security scanner in the gate set. The `protect-main` ruleset refuses a merge
while a PR adds a CodeQL security alert of high severity or worse, and only the repository owner
can dismiss an alert.

It runs as GitHub's advanced setup: `.github/workflows/codeql.yml` scans the JavaScript/TypeScript
source and the workflow files on every PR, every push to `main` and once a week, with CodeQL's
default query suite. It replaced GitHub's default setup (2026-12-14) because only a workflow can
read a config file for a repository on a personal account. **Default setup must stay off** in
Settings → Code security: GitHub refuses the workflow's results while it is on.

`.github/codeql/codeql-config.yml` narrows the scan in two ways, and each carries its reason there:

- **Test code is out of scope** (`tests/`, `*.test.ts`, `*.test.tsx`, `clients/poolmaster/e2e`).
  It is never deployed. Application source, scripts, the generated SDK and workflows stay in scope.
- **One query is excluded, `js/missing-rate-limiting`.** It does not check that a route is
  limited: it looks for a rate-limit plugin registered on the same app variable, or a literal
  `config.rateLimit` in one call form. It flagged routes this app does limit and would pass a
  limiter that limits nothing.

What holds that query's job is the request-limit plugin
(`packages/core-api/src/plugins/request-limit.ts`, #3227): every route has a request limit set by
its role, counted per user for a role that needs a session and per address otherwise, and the
route table integration test fails on a route without one or with one looser than its role's
(`docs/DOMAIN-OPERATIONS.md` A10). Sign-in, sign-up and password reset also keep their own limits
on tries at a credential.

There is no baseline and no list of accepted alerts. An alert is fixed in code, or the owner
dismisses it on GitHub with a reason. Excluding another query, or another path, is a change to a
gate and takes an architecture review (`rules/architecture-principles.md` §6).

## Job DAG

```mermaid
flowchart TD
  T[push to main / PR to main / deploy run] --> CG[contract-output]
  CG --> AG[all-contract-gates]
  T --> CH[changes]

  CH --> LT
  CH --> SU
  CH --> SI
  CH --> SF
  CH --> PU
  CH --> PB
  CH --> EL
  CH --> SD
  CG --> SL[service-lint]
  CG --> ST[service-typecheck]
  SL --> LT[service-lint-typecheck]
  ST --> LT
  CG --> SU[service-unit-tests]
  CG --> SI[service-integration-tests]
  CG --> SF[service-functional-api-tests]
  CG --> SD[schema-migration-drift]
  CG --> PU[poolmaster-unit-tests]
  CG --> PB[poolmaster-build]
  CG --> EL[poolmaster-browser-e2e-local]
  CG --> SB[service-build]
  CG --> MB[service-mock-provider-build]
  CG --> IS[service-image-smoke]

  SU -->|deploy run only| PI[deploy-publish-images]
  SI --> PI
  SF --> PI
  LT --> PI
  PU --> PI
  SB --> PI
  IS --> PI
  MB --> PI
  PB --> PI

  PI --> MQ[deploy-migrate-qa]
  MQ --> DQ[deploy-qa]
  DQ --> E2E[poolmaster-browser-e2e]
  PI --> DH[deploy-health-issue]
  MQ --> DH
  DQ --> DH

  classDef gate fill:#fff4e6,stroke:#d97706,stroke-width:2px
  classDef test fill:#e6f7ff,stroke:#0369a1
  classDef deploy fill:#e6ffed,stroke:#15803d
  classDef report fill:#f3f4f6,stroke:#6b7280

  class CG,LT,CH,SL,ST gate
  class SU,SI,SF,PU,SB,MB,PB,EL test
  class SD gate
  class PI,MQ,DQ,E2E deploy
  class DH report
```

`contract-output` builds the contract output once and every other job depends on it, so if it fails nothing else runs; `all-contract-gates` then
fails in its first step, so the skipped jobs (which a required check counts as passing) cannot let
a merge through. `all-contract-gates` (`rules:check`, `api:validate`, `test:scripts`) runs beside
the test jobs rather than ahead of them: on 2026-12-21 to 12-23, 16 PR runs failed in it while it
still gated everything, skipped every test, and the next push found the test failures. It is
still a required check, so the merge needs it and the tests alike.

`service-lint-typecheck` is the required check over two jobs that run side by side:
`service-lint` and `service-typecheck`. It has been through three shapes. As one job's chain of
lint then typecheck it took 7.7 to 13.1 min on one runner (35 runs on 2026-12-23; lint alone 4.6
to 7.9 min, varying about 1.7x by runner), and PR 3649's run hit the 15-minute limit
mid-typecheck with nothing wrong. #3674 made every lint pass and every typecheck part a job of
its own, nine in all. That was fast on a quiet day and slow on a busy one: the account runs a
fixed number of jobs at once, each of the nine paid about a minute of setup and waited for a
runner of its own, and on 2027-01-01 a job waited 15 to 45 min for a runner at busy hours. Now
`service-lint` runs each pass of `npm run lint:service` (`lint:service:core-api`, `:packages`,
`:tests-unit`, `:tests-integration`, `:tests-rest`) as a step of its own, and `service-typecheck`
runs `typecheck:service`, `typecheck:e2e` and each part of `npm run typecheck:tests`
(`typecheck:tests:integration`, `:unit`, `:rest`) as a step of its own. Each pass is still its
own process, because each needs most of the heap. Each step runs even when an earlier one
failed, so one red pass does not hide another, and the job summary names every result. Both
jobs have a 30-minute limit. `service-lint-typecheck` needs the two jobs and is green only when
both succeeded: a failed, cancelled or skipped job fails it
(`scripts/service-lint-typecheck.test.mjs`). It keeps its name, so it is still the required
check in `protect-main`. Locally, `npm run lint:service` still runs the five passes in turn, and
`npm run typecheck:tests` the three parts.

`service-build`, `service-image-smoke` and `service-mock-provider-build` start with the test
suites, as soon as `contract-output` passes. They used to wait on `service-lint-typecheck`,
which made them a fourth round of waiting for a runner: in two busy runs on 2027-01-01 the tests
were done at minute 60 and 72 and the run ended at minute 85 and 88. A lint failure no longer
stops them, which costs about 7 runner minutes on such a run.

The three service test suites run as separate jobs in parallel, each with its own
Postgres where it needs one, and start as soon as `contract-output` passes —
they do not wait on `service-lint-typecheck` (#294). Lint and typecheck still
block the deploy track, because `deploy-publish-images` needs
`service-lint-typecheck`.

`schema-migration-drift` is a gate rather than a suite, and it is deliberately its
own job (#340). It builds an empty database, applies the committed migration
history to it, and diffs the result against `prisma/schema.prisma`. Folded into one
of the suites, its failure would read as "the integration tests broke" when what it
actually means is that two committed artifacts disagree about the shape of the
database — a different problem with a different fix. It reuses the same
`postgres:16` service the suites use, needs no generated Prisma client, and the
whole history applies in about three seconds.

Drift does not break a deploy: QA is built from the migrations, so it gets the real
schema either way. What drift breaks is anyone who *generates* from `schema.prisma` —
above all a history squash (#1429) — which is why the gate blocks the pull request that
would introduce it. It is also in the `deploy-publish-images` dependency list, since a
deploy is run by hand on `main` and waits for every required check.

Two backend jobs collect coverage in this workflow. `service-unit-tests` has the unit
suite's coverage threshold (#302). The integration shards each collect Babel
coverage, and `service-integration-tests` merges them and checks the per-file
repository floor (#1483, *Repository coverage floor* below). Functional API runs
without coverage. There is no merged report across the suites (#1484).

### Path filtering: jobs a change cannot affect are skipped (#300)

`changes` always runs and classifies the changed files, via
`scripts/ci-changed-areas.mjs`. The code jobs carry a job-level `if:` on its
outputs, so a change that cannot affect a suite does not run it. A
documentation-only PR runs `all-contract-gates` and `changes` and nothing else.

| Output | Gates |
|---|---|
| `code` | `service-lint-typecheck`, `service-unit-tests`, `poolmaster-build`, `poolmaster-browser-e2e-local` |
| `service` | `service-integration-tests`, `service-functional-api-tests`, `schema-migration-drift`, and `service-build` / `service-image-smoke` / `service-mock-provider-build` |
| `client` | `poolmaster-unit-tests` |
| `batch` | `poolmaster-browser-e2e-local` skips when it is `true` |

`service-unit-tests` runs for every code change, a web-app-only one included (about 4 minutes, no
database): some of its tests read web-app files (`tests/unit/poolmaster`), and a web-app-only
change used to skip them.

What a rebuilt page carries beside its web-app files does not turn the service suites on: the web
rule baselines and the record of baseline raises (`scripts/*-baseline.json`,
`scripts/retired-names.json` and the per-ticket files in `scripts/retired-names/`, `scripts/dead-exports.json`, `scripts/baseline-raises.json`), which
only `rules:check` reads, and a test of a script (`scripts/**.test.mjs`), which only
`test:scripts` runs; `all-contract-gates` runs both on every pull request.

**For now (Derek 2027-01-02, #3260), the display strings count as web-app words.** A change to
`packages/contract/display-strings/en-US.ts` or `display-strings-module.ts` (the words and their
type; the folder's other files are functions the API runs, and still run everything) runs the web jobs, the service lint and typecheck and the
service unit tests, and not the integration shards, the functional suite or the season suite.
Nearly every page PR adds its words there. The API's emails read the same strings, so this gives
something up: a test in one of those three suites that asserts a string's exact words is no longer
run before the merge. Main's run after the merge plays the first two, and main's next season run
the third (for now no pull request plays the season suite at all). `WEB_WORDS_FOR_NOW_FILES` in `scripts/ci-changed-areas.mjs` is the one list;
emptying it goes back.

A documentation page a test reads is not documentation: `DOCS_A_TEST_READS` in
`scripts/ci-changed-areas.mjs` names each one, and a change to it runs everything.

The rule-scanner baselines listed in `DOC_ONLY_FILES` count as documentation: only `rules:check`
reads them, and `all-contract-gates` runs that on every PR. A web-app sweep that shrinks one runs
the client jobs only. Every other file under `scripts/` still runs everything.

**UI batch branches.** CI also runs on pull requests into `ui-batch/**`
(`rules/workflow-rules.md` §6 *UI batch branches*). There `changes` runs the classifier with
`--ui-batch`: it sets `batch=true`, which skips the local browser e2e, and it **fails** when
the PR carries anything that is not web app, docs or a rule baseline, because the batch's
quick check never runs the service suites. A batch lands through an ordinary PR into `main`
from the landing thread's branch, which runs every job its files need, browser e2e
included; the push to `main` then runs everything. A push to a batch branch runs nothing.
A ticket branch must start from the batch tip: `changes` diffs from the merge base with
the batch, so a branch cut from `main` drags in `main`'s newer commits.

Three properties hold this together, and each is load-bearing:

**On `main` it is all-or-nothing (#778).** main's run gates
`deploy-publish-images`, so it never runs part of the suites: `changes` runs the
classifier with `--all-or-nothing`, and any push that is not documentation-only
runs every job. A documentation-only push skips the code jobs, and because the
deploy chain needs them, it skips the QA deploy too; it no longer holds main's one
run slot for 23 minutes. The health-issue reporters read that all-skipped run as
inconclusive and leave their issues as they are.

main's file list is the diff from the **last successful main run**, not from the
previous commit. A run that was replaced while pending (see the concurrency
section) or that failed never succeeded, so its commits stay in the next run's
diff, and that run tests and deploys them. If the base can't be found, or isn't an
ancestor of the pushed commit, the list is empty and everything runs.

**It is a job-level `if:`, never `on.pull_request.paths`.** A workflow filtered at
the trigger level produces no check run, and a required check with no check run
reports *Expected — waiting for status to be reported* and can never merge. A job
skipped by `if:` does produce a check run, with conclusion `skipped`, which
branch protection accepts. This matters here specifically because the suites are
in the required-status-checks list above.

**The classifier fails toward running.** An unclassified path, a changed
dependency, a workflow edit, a `scripts/` change, or an unreadable file list all
run everything. Running a suite needlessly costs minutes; skipping one that was
needed puts a defect on `main` with a green check beside it.

`packages/shared/**` sets **both** `service` and `client`, so a shared change runs
every suite. It is in both lists deliberately: the service imports shared directly
and the client consumes it through the generated SDK, so a change there can break
either tier.

**The reason is structural, not incidental.** `packages/shared` is the contract
barrier between the tiers — it is where the DTOs, the domain types and the
generated SDK live, which is the whole point of `architecture-rules.md` §2's
contract-first chain. A change at a boundary both sides depend on is exactly the
case where breadth is worth paying for, so the slower run is the intended
behaviour rather than a reluctant trade. Treat a proposal to narrow this as a
proposal to stop testing one side of the contract.

That was not the original behaviour. Shared was service-only when the filter
landed in #300, recorded at the time as a known narrowing on the grounds that
the freshness check of the committed SDK (`api:check`, since removed) still covered the
contract unconditionally. #303 then changed
`packages/shared/domain` and its run skipped `poolmaster-unit-tests` — the first
PR that could hit the gap did hit it. Widened rather than re-documented, with a
regression test in `scripts/ci-changed-areas.test.mjs`.

`packages/core-api/` is a client area too, since #3632. The SDK the web app imports is built
from the API's route schemas and is not committed, so a route change is a change under
`packages/core-api` alone; while the SDK was committed, the same change also touched
`packages/contract` and ran the client jobs that way.

The deploy track (`deploy-publish-images` → `deploy-migrate-qa` → `deploy-qa`
→ `poolmaster-browser-e2e`) runs only on a manual run of `main` and additionally requires all
the test and build jobs to pass. Migrations gate the rollout: nothing reaches
QA until `deploy-migrate-qa` succeeds, so a failed migration leaves the
previous release running rather than new code on an old schema.
`deploy-health-issue` keeps one open GitHub issue ("QA deploy is failing on
main") while any deploy job fails, and closes it on the next green deploy.

## The lint-typecheck job

This job runs five ordered steps after install. The order matters: cheaper,
broader gates run first so a violation surfaces with the smallest possible
runtime cost.

```mermaid
flowchart LR
  I[npm ci] --> A[npm run api:refresh, uploaded for the other jobs]
  A --> R[npm run rules:check]
  R --> V[npm run api:validate]
  V --> M[Review triggers (PRs only, advisory)]
  M --> L[npm run lint:service]
  L --> TC[npm run typecheck]
```

| Step | Command | Approximate cost | Blocking? |
|---|---|---|---|
| 1 | `npm run api:refresh` | ~20s (Prisma client, OpenAPI export, SDK and types); under a second in every later job, which restores it | Yes |
| 2 | `npm run rules:check` | ~1-2s (regex scan) | Two sub-checks are blocking; four are warn-only |
| 3 | review triggers marker | <1s (single API call to GitHub) | No — warns only (PRs only) |
| 4 | `NODE_OPTIONS=--max-old-space-size=6144 npm run lint:service` | ~17s before `tests/` entered its glob; the webapp's own `lint:webapp` is ~33s in `poolmaster-build` | Yes |
| 5 | `npm run typecheck` | ~9s (`typecheck:service`) + ~1s (`typecheck:e2e`) in CI | Yes |
| 6 | `NODE_OPTIONS=--max-old-space-size=6144 npm run typecheck:tests` | three parts of 75 to 100s each on a container, side by side in CI | Yes |

Costs re-measured 2026-10-05 from CI run 1228 rather than estimated. Lint is
type-aware, so it is dominated by building the TypeScript program, not by the
number of rules: #345 Phase 0 added eleven more type-aware rules, the
`react-refresh` plugin and four more `import-x` rules without a measurable
change in wall clock, because the program was already being built.

Adding **files** is a different matter, and #345 Phase 2 PR 1 added 120 of them.
Measured locally, same machine, back to back: `npm run lint` went from **82.1s**
(mean of 2 runs) to **92.6s** (mean of 3), **+10.5s / +13%**. The whole of that
lands on `lint:service`, which is where `tests/**` was added; `lint:webapp` is
untouched. The cost was on the critical path when this was measured: four jobs declared
`service-lint-typecheck` in `needs:` (`service-build`,
`service-mock-provider-build`, `deploy-publish-images` and
`main-ci-health-issue`). The two build jobs no longer do; the deploy and the health
issue job still do. It is the price of the test
tree being linted at all; #345 Phase 0 records the incremental-program options
considered for clawing it back.

Memory is the other cost. By October 2026 `lint:service` had outgrown Node's default heap of
about 4 GB on the runner and failed with "JavaScript heap out of memory" before reporting
anything, so its CI step sets `NODE_OPTIONS=--max-old-space-size=6144`. In November 2026
typescript-eslint 8.72 (#1184) pushed the single program past 6 GB as well (peak resident
about 6.8 GB, against 6.6 GB on 8.58), so `lint:service` now runs two ESLint processes in
turn: `packages/` with `scripts/`, then `tests/`. Each builds a smaller program; under
ESLint 10 (#1384) they peak at about 5.1 GB and 4.4 GB. In December 2026 the `tests/` process
reached 6.4 GB and ran out (main 968e562, #3323), so `tests/` is now three processes:
`tests/unit/` (about 4.3 GB), `tests/integration/` (about 3.7 GB) and every other `tests/`
folder (about 5.3 GB, most of it the shared `tests/tsconfig.json` program each process builds
again). `packages/core-api/` (about 5.5 GB) runs apart from the other packages and `scripts/`
(about 2.6 GB) too. When one of them nears 6 GB, split it the same way rather than raise the heap.
A local run with a larger default heap does not show this;
reproduce a CI failure with `NODE_OPTIONS=--max-old-space-size=6144 npm run lint:service`.

The type check of `tests/` went the same way. As one program over `tests/tsconfig.json` it used
6.3 GB (main 3dc92a6) and ran out in CI on PR 4051, so `npm run typecheck:tests` now runs three
programs in turn, and CI runs them side by side:

| Part | Config | Checks | Files | Memory | Time |
|---|---|---|---|---|---|
| `integration` | `tests/tsconfig.integration.json` | `tests/integration/` | 3,224 | 5.2 GB | 102s |
| `unit` | `tests/tsconfig.unit.json` | `tests/unit/` | 3,406 | 5.1 GB | 81s |
| `rest` | `tests/tsconfig.rest.json` | every other `tests/` folder, a new one included | 3,064 | 4.9 GB | 76s |

Each part also reads `tests/types/` and all of `packages/`: they add to the types of Fastify, and
without them the check reports errors that are not there. That shared code is most of each
program, so the split wins about 1 GB a part, no more. `tests/tsconfig.json` stays the whole
program for ts-jest, ESLint and the scan scripts. To see that the parts still cover it, compare
`npx tsc --listFilesOnly -p` on it with the union of the three.

Note that `npm run lint` and `npm run typecheck` each build that program, in
separate processes. This is not deduplicable: ESLint's `projectService` builds
its program inside the ESLint process, and there is no way to hand it to a
separate `tsc`. See *What `npm run lint` enforces* below for what was measured
and declined.

## What `npm run lint` enforces, and over what

### Scope

`npm run lint` globs `packages/**/*.ts`, `tests/**/*.{ts,tsx}`,
`clients/poolmaster/src/**/*.{ts,tsx}`, the Playwright suites
`clients/poolmaster/e2e/**/*.ts` (since #616) and the webapp's build-tool configs
`clients/poolmaster/*.config.ts`. It is ESLint alone: the last standalone
scanner became
`poolmaster/no-raw-theme-colors` in #524. `lint:service` (which carries
`packages/` **and** `tests/`) and `lint:webapp` are the two halves, run by
different CI jobs — `npm run lint` itself is a local convenience and is not what
CI invokes, so a glob added to one and not the other is linted locally and not
in CI.

**There is one ESLint config.** `tests/` joined the glob in #345 Phase 2 PR 1,
and `eslint.tests.config.mjs` — a second flat config that ran the single
`poolmaster/no-disabled-tests` rule over `tests/` with a parser but no type
information, wired as `rules:check:test-disable` — was deleted with it. That
rule now reaches `tests/` through `eslint.config.js` like every other rule, with
type information it never had, so the separate `rules:check` entry would have
run a second ESLint over the same files to re-check what `lint` already blocks
on; it was dropped from the chain rather than kept as a duplicate.

The ordering mattered and is worth recording. The same rule set that reports
**0 findings** over the production scope reports **1476** across 64 of the 120
files in `tests/` — the same rules over different file sets. #345 adopted the zero-finding rule set first
(Phases 0 and 1, #348) so the cheapest win in the programme did not arrive
carrying the test tree's backlog, and only then widened the glob.

Widening it on day one is what makes the rest enforceable: the remaining backlog
lives as an **explicit exemption list** in `eslint.config.js`, scoped to
`tests/**`, and each later PR in #345 Phase 2 is defined by the lines it deletes
from that list. CI holds the line in between. The alternative — holding the glob
shut until the backlog cleared, or landing the rules at `warn` — would have
tracked the same debt in a document instead of in the build.

The list is one permanent carve-out and seven scheduled ones:

| Rule | Findings | Status |
|---|---:|---|
| `@typescript-eslint/unbound-method` | 185 | **Permanent.** `expect(obj.method).toHaveBeenCalled()` is an assertion idiom; the rule is about losing `this` in production code, and the method is never invoked unbound |
| `@typescript-eslint/require-await` | 181 | Temporary — #345 Phase 2 PR 2 |
| `@typescript-eslint/no-unsafe-call` | 27 | Temporary — #345 Phase 2 PR 2 |
| `@typescript-eslint/no-unsafe-return` | 43 | Temporary — #345 Phase 2 PR 2 |
| `@typescript-eslint/no-explicit-any` | 171 | Temporary — #345 Phase 2 PR 3 |
| `@typescript-eslint/no-unsafe-assignment` | 323 | Temporary — #345 Phase 2 PR 4 |
| `@typescript-eslint/no-unsafe-member-access` | 279 | Temporary — #345 Phase 2 PR 4 |
| `@typescript-eslint/no-unsafe-argument` | 201 | Temporary — #345 Phase 2 PR 4 |

Each entry in `eslint.config.js` names its owning PR; the reasoning for the
permanent one, and for `require-await` being scheduled rather than fixed in
PR 1, is written at the exemption itself rather than here.

Build-tool configs and the `.ts` scripts that run under `tsx` sit outside their
package's `tsconfig.json` on purpose: the webapp's `{vite,vitest,tailwind}.config.ts`
run in Node, not the browser, and the codegen configs and scripts must stay out of
`dist`. Each has its own program instead — the `tsconfig.node.json` in
`clients/poolmaster`, `packages/shared`, `packages/mock-contest-feed-provider` and
`packages/core-api` (which also takes the repo-root `scripts/*.ts`), with
`playwright.config.ts` and the `e2e/` suites in `tsconfig.e2e.json` — and each package's `typecheck`
script runs it. `projectService` only finds the nearest `tsconfig.json`, so
`eslint.config.js` names those programs with `parserOptions.project` for these
files; without that they are a hard parse error rather than a finding (#524, #539).
Every `.ts` file in the repo is in some program; `.mjs` scripts are not
typechecked or linted.

### Type-aware rules

The parser is wired with `projectService: true` and
`tsconfigRootDir: import.meta.dirname`, which requires Node ≥ 20.11 for
`import.meta.dirname`. CI reads the Node version from `.nvmrc` (26.15.1, the
Active LTS line, since #1385) and the Dockerfiles pin the same version, which
satisfies that requirement.

The base preset is `typescript-eslint`'s `strictTypeChecked` (#525). At its
own options it measured 1,254 findings; `eslint.config.js` records, rule by
rule, the overrides that made it adoptable. Two option changes removed most of
them: arrow shorthand is allowed to return a void call, and numbers are allowed
in template literals. Two rules are off. `return-await` is off because Fastify's
reply is thenable, and `no-dynamic-delete` is off because every finding is a real
dictionary. `no-unnecessary-condition` is on everywhere since #550. The
comment beside each says why. `no-non-null-assertion` is on (#549): production code
narrows with a real check, and tests use `expectDefined` from
`tests/support/expect-defined.ts`. Lint time is
unchanged (117 s against 116 s on `recommendedTypeChecked`).

Five more type-aware rules sit outside every preset and are listed individually,
from #345 Phase 0's survey of rules at 0 findings on default options.

### tsconfig strictness

`tsconfig.base.json` sets `noImplicitReturns`, `noFallthroughCasesInSwitch`,
`noImplicitOverride`, `noUnusedLocals` and `noUnusedParameters` alongside
`strict`. `clients/poolmaster/tsconfig.json` and `tsconfig.e2e.json` do **not**
extend the base, so they repeat the five.

`noUnusedLocals`/`noUnusedParameters` largely duplicate
`@typescript-eslint/no-unused-vars`. Their value is reaching `tests/`, which tsc
sees via `tests/tsconfig.json` and ESLint does not: 14 of the 16
`noUnusedLocals` findings were there.

Two traps worth keeping recorded:

- `noUnusedParameters` does not honour the ESLint rule's `argsIgnorePattern`. It
  keys off a leading underscore as a built-in convention, which happens to agree
  with the configured `^_`.
- That underscore convention does **not** cover an unused constructor *parameter
  property* (`private readonly x`), which is TS6138 under `noUnusedLocals`.
  Dropping the modifier is the fix; renaming is not.

### Prettier is configured but is not a gate

`.prettierrc` and `.prettierignore` exist so that Prettier runs with this repo's
options rather than built-in defaults, and so that generated output is never
hand-formatted. Prettier does **not** run in CI, and `npm run format` has not
been run: it would rewrite 663 files under the committed config (791 with no
config at all, re-measured 2026-10-05 against #163's 1087). Whether to take that
sweep, and whether to add a `format:check` gate, are open decisions in #345
Phase 1 — not side effects of committing the config.

## The 8 gates

`npm run rules:check` is a sequential `&&` chain of seven sub-scripts.
`npm run rules:check:pr-review-triggers`
is run only on PRs. They are the quality
gates added by the rule-enforcement hardening epic (`pool-master-1y8`). Gate 6, the freshness
check of the committed SDK, is gone: the SDK is built, never committed (see *Detail: the
contract output* below).

| # | Gate | Command | Mode | Baseline | What it catches | Source |
|---|---|---|---|---|---|---|
| 1 | ~~No mocked API boundary~~ | **migrated to ESLint** | blocking via `npm run lint` | 0 | `vi.mock` / `jest.mock` of `@/lib/api` or `@/lib/api-client`. Widened past the scanner, which matched `vi` only. | `eslint-rules/no-mocked-api.mjs` |
| 2 | ~~Route discipline~~ | **removed** (#3469) | held elsewhere | 0 | Its patterns are held by the built contract: `api:validate` refuses an operation with no success response, or one whose body or response is not a named component. `SuccessResponse` can carry nothing but `success: true`. Shaping in handlers is a review lens item (`rules/review-triggers.md` §7). Its regex flagged path params and mapper calls, and missed `flatMap`. | `scripts/validate-openapi-spec.mjs`, `scripts/check-openapi-named-schemas.mjs` |
| 3 | ~~Test-disable discipline~~ | **migrated to ESLint** | blocking via `npm run lint` | 0 | `.skip` / `.todo` / `xit` / `it.fails` / `describe.skip` / `pending()`, plus `*.skip.test.ts` files and `skipped/` dirs. The `SKIP: #NN` escape comment was **removed** — see below. | `eslint-rules/no-disabled-tests.mjs` |
| 4 | ~~Shared UI controls~~ | **migrated to ESLint** | blocking via `npm run lint` | 0 | Bare `<button>`, `<input>`, `<textarea>` and `<table>` in `features/**` outside `features/shared/ui/`; in a folder on `CLOSED_PAGE_FOLDERS` (`eslint.config.js`), every raw element outside the feature's `components/` (#4374), and in the whole folder a comparison with a contract enum member, one passed to `refusalOf`, and a `refetchInterval` (#4399). More precise than the scanner, which also flagged controls inside comments. | `eslint-rules/no-bare-ui-controls.mjs` |
| 2a | ~~Route authorization~~ | **replaced by the type** (#3161) | the app does not compile or start | 0 | Every route's required `access` (`plugins/route-access.ts`): a route without it does not compile, and the auth guard refuses to start the app on one that slips past the type. The scanner and its opt-out list are gone. | `packages/core-api/src/plugins/route-access.ts` |
| 2b | Contract verification | `rules:check:contract-verification` | **blocking** | clean | An exported `*ResponseSchema` in `packages/shared/dto` that no test under `tests/` parses (`.safeParse(` / `.parse(` / `expectMatchesSchema(` / `okBody(`). There is no gap list. Added by #745. | `scripts/check-contract-verification.mjs` |
| 2c | Query scaling | `rules:check:query-scaling` | **blocking** | clean | A GET route in `packages/contract/generated/openapi.json` whose 200 response holds an array, at any depth, that no test under `tests/` names as `route: 'GET <path>'` in a file calling `expectConstantQueries(` or `expectFixedQueries(`. There is no exemption list. Added by #1242. | `scripts/check-query-scaling.mjs` |
| 2d | Duplicate code | `rules:check:duplicates` | **blocking** | clean | A near-identical block (jscpd 5, the Rust engine, run as a binary that writes a JSON report; at least 50 tokens and 8 lines) between two files under `clients/poolmaster/src`, tests excluded. There is no list of copies allowed to stay. Under a second on the whole web app. Added by #1287; moved to jscpd 5 by #1409. | `scripts/check-duplicates.mjs` |
| 5 | Form/query mirror | `rules:check:form-query-mirror` | warn-only | 1 | `useEffect` whose deps reference a TanStack Query result and whose body calls a `setState` (the form-overwrite-on-refetch hazard) | `scripts/check-form-query-mirror.mjs` |
| 6 | ~~Generated API freshness~~ | **replaced by the build** (#3632) | a route the output cannot be built from fails the build step | — | `packages/contract/generated/` is built from the route schemas by a cached step and is not in git, so there is no committed copy to be stale. | `packages/contract/scripts/generate.mjs`, `turbo.json` |
| — | Plan references | `rules:check:plan-references` | warn-only | clean | A `plans/NN` citation in `docs/`, `rules/`, `requirements/`, `tech-specs/`, `AGENTS.md`, `CLAUDE.md`, or any `README.md` under `packages/` or `clients/` whose plan is absent from the tree and which has no `git show <sha>^:plans/NN-…` retrieval command within three lines (#147; `workflow-rules.md §0` governing rule 2). Accepted ADRs are exempt. The two source roots are scanned by file name, not walked wholesale, so build output cannot enter scope (#334). The hint's SHA is not verified — CI's shallow checkout cannot. | `scripts/check-plan-references.mjs` |
| (PR-only) | review triggers marker | `rules:check:pr-review-triggers` | advisory (warns; **was blocking** until #284) | clean | The PR body should contain the literal HTML comment `<!-- review:triggers -->`. Documents what the slice touched that warrants a closer read. A missing marker emits a warning annotation and the job still passes. Skipped on `push` events (no PR context). | `scripts/check-pr-review-triggers.mjs` |

> **Baselines rot.** The counts above were re-measured on 2026-09-23 and four of the six
> had drifted — three of them to zero, because backlogs were cleaned without the table
> being updated. Re-measure with `npm run rules:check` before reasoning about any of them;
> do not treat a number here as current.

The six warn-only gates print findings with file:line locations and a `WARN`
prefix. They exit 0 regardless of finding count, so they do not fail the
build today. Their counts are visible in every CI run and are tracked as the
"size of debt" for the parallel cleanup epics.

The blocking gates exit
non-zero on any finding and fail the `all-contract-gates` job, a required check, which
blocks any PR merge; the tests still run beside it and report. The migrated gates block through `npm run lint` in the
same job.

## Detail: the contract output

The OpenAPI spec, the hey-api SDK and types, `api-types.ts` and `api-routes.ts`
(`packages/contract/generated/`), and the mock feed's spec and types
(`packages/mock-contest-feed-provider/generated/`), are built from the route schemas and are
not in git (`rules/architecture-rules.md` §2 *Contract Output Is Built, Never Committed*).
They used to be committed, with a gate (`api:check`) that rebuilt them in a scratch folder and
failed when the committed copy differed. Two pull requests that each changed a route then
conflicted in those files without disagreeing about anything, and each conflict cost a new
commit and a new CI run.

The build is each package's `generate` task in `turbo.json`; `npm run api:refresh` runs both.
For the contract package (`packages/contract/scripts/generate.mjs`):

1. Generate the Prisma client, which the API's modules import.
2. Export OpenAPI from the API's registered routes
   (`packages/core-api/scripts/export-openapi.ts`), running the TypeScript sources of the API
   and the packages it imports (`tsconfig.sources.json`). Nothing has to be built first.
3. Generate the hey-api client with `@hey-api/openapi-ts`'s `createClient`, called
   in-process, and `api-types.ts` with `openapi-typescript`.
4. Write `api-routes.ts` from the spec and the manifest in `packages/contract/scripts/api-routes.mjs`.

Each step has a two-minute limit and the script exits explicitly when it is done. The
hey-api CLI twice printed "Done!" and then never exited (2026-10-18), holding
`all-contract-gates` until its 10-minute job timeout with nothing in the log naming the step.
A step that hangs now fails in two minutes with its name in the error.

**Caching.** The task's inputs are the sources the output is built from, so turbo skips it
when none changed: about 20 seconds to build, under one second on a hit, which also puts the
files back if they are missing. The lockfile is part of the key, so a generator upgrade
rebuilds.

**Who runs it.** `build` and `typecheck` depend on it in `turbo.json`. The root lint, test,
`rules:check` and `api:validate` scripts start with `npm run api:refresh`. `npm install`
and `npm ci` end with it through the root `prepare` (`scripts/prepare.mjs`), outside CI and
image builds.

**In CI.** `contract-output` builds the output once and uploads turbo's cache entry for it
as the `contract-output` artifact. Every other job that compiles, lints or tests runs
`.github/actions/contract-output` after `npm ci`: it downloads the entry and runs
`npm run api:refresh`, which is then a cache hit. A workflow started on its own (`season`,
`load-test-data`, the feed drift check) has no artifact, and the same step builds the output.
A miss is never a stale read: the step rebuilds.

**In images.** `Dockerfile.core-api` and `Dockerfile.mock-contest-feed-provider` run the
`generate` task in their build stage. The API needs the output only to compile; at run time it
serves the spec from its routes.

**Reading a contract change.** The route schema and DTO diff is the contract's source and is
in the pull request. `npm run api:diff [base]` prints the built spec against the base's (by
default, where the branch left `origin/main`). It gates nothing.

## Detail: the test-disable gate

Migrated to `poolmaster/no-disabled-tests` (`eslint-rules/no-disabled-tests.mjs`)
and **changed in policy** at the same time. It blocks through `npm run lint`
over the whole of `tests/`, `packages/` and `clients/poolmaster/src/`. Until
#345 Phase 2 PR 1 the `tests/` third of that reached it only through a separate
config and a separate `rules:check:test-disable` entry, because `tests/` was not
in the lint glob; both are gone and the coverage is unchanged. The old scanner did not ban skipped
tests; it banned undocumented ones, letting any skip through if a `SKIP: #NN`
comment sat within two lines above it.

That exemption was removed. Nothing ever reconciled a marker against the issue it
named, so a skip could outlive its tracking issue and stay green indefinitely —
and writing a comment was cheaper than fixing or deleting the test, which made the
marker the default resolution for anything that went red.

The forms now rejected unconditionally:

```
.skip(  .todo(  .fails(  .failing(  xit(  xtest(  xdescribe(  pending(
```

plus `it.skip.each(...)` chains, files named `*.skip.test.ts`, and anything under
a `skipped/` directory. There is no escape comment. The remediation is to fix the
test or delete it.

Migration cost was zero: the repo had no skipped tests when this landed, so the
ban locked in the existing state rather than demanding a cleanup.

### Known flaky tests (#2798)

A test that fails now and then is not skipped either: it keeps running, and its entry in
[`tests/flaky-tests.json`](../tests/flaky-tests.json) makes it a tracked defect, with the open
ticket that fixes it, the day it was first seen, the day it is to be fixed by and what is known of
its cause (`rules/testing-rules.md` §1C *Known flaky tests are tracked, never skipped*). Nothing in
the test runners reads the list.

- **On PRs:** `npm run rules:check:flaky-tests` (in `rules:check`) checks the list's shape with no
  network: each entry's test file exists and its title is written there, its dates and ticket are
  well formed, and no test is listed twice. A PR that renames or deletes a listed test updates its
  entry.
- **Daily:** the **Known flaky tests** workflow (`.github/workflows/flaky-tests.yml`) runs at
  07:37 UTC and by hand. It also fails on a ticket that is closed or not an issue, and on an entry
  past its fix-by date, naming it OVERDUE. It is not a PR gate, so a date passing never blocks an
  unrelated PR; the daily CI check reads its result.

### Allow markers (#3123, #3124)

An inline `// poolmaster-allow-<rule>: <reason>` comment excuses one finding of the rule or check
that reads that word (`rules/workflow-rules.md` §3 *Allow markers*).
`scripts/check-allow-markers.mjs` holds every marker to two things:

- **It sits where its rule runs.** The check takes each marker word from its owner: an ESLint rule
  of the local plugin declares it as `meta.allowMarker`, and a check script
  (`check-balldontlie-league-names`) exports
  `ALLOW_MARKER` and `readsMarkersIn(path)`. For a rule it asks ESLint's resolved config for the
  file (`calculateConfigForFile`) whether the rule is on there. A marker in a file its rule or check
  does not read, or a word nobody owns, fails with its file and line. So does the word with its
  colon anywhere but the start of its own comment (a doc-block line, or after other words), where
  no rule reads it. This is how the 173
  `query-in-loop`, `position` and `list-lookup` markers in `tests/` were found: those rules run on
  production source only.
- **One that waits names its ticket.** A marker that waits on other work ends its reason with
  `(waits on #<n>)`. Any other wording that says it waits fails.

- **On PRs:** `npm run rules:check:allow-markers` (in `rules:check`, `--structure-only`) checks
  both with no network.
- **Daily:** the **Known flaky tests** workflow (`.github/workflows/flaky-tests.yml`) also runs the
  full check, which asks GitHub for each waited-on ticket and fails on one that is closed or is not
  an issue: the work is done, so the marker and the code it excuses go. Like the flaky list, it is
  not a PR gate, so a ticket closing never blocks an unrelated PR.

## Detail: the review triggers check (advisory)

This check runs only on `pull_request` events. It calls
`gh pr view <PR_NUMBER> --json body --jq .body` and greps for the literal
HTML comment `<!-- review:triggers -->`. If the marker is missing, it emits a
GitHub warning annotation and **exits 0** — the job passes and the PR can
merge. It behaves the same way when it cannot read the PR body at all.

**It blocked until #284.** Two reasons it stopped. First, the check can only
confirm the marker is *present*; it cannot judge whether the disclosure is
accurate or complete, so a failure never meant the section was any good. Second,
and decisively, the step ran inside `all-contract-gates`, which every other job
in `ci.yml` then declared in `needs:` — so a missing prose section did not cost one
check, it withheld all twelve downstream jobs. On #283 an 11-line Terraform
change got no lint, typecheck, or test verdict at all for that reason.

The marker remains presence-reported only: it shows the section exists, not that
its contents are accurate or complete. That is the honest limit of this check,
and the reason everything mechanically detectable stays a scanner instead.

The marker is pre-populated in `.github/pull_request_template.md` so PR
authors don't have to remember it. Removing the marker from a PR body
produces a warning, not a failure — but the section is still expected, and it is
read by the owner and by the review session.

The gate skips silently on `push` events (no `PR_NUMBER` in scope), so `main`'s own
run after a squash merge does not trip it. This is intentional: the marker is meaningful
only in the PR review flow that branch protection enforces.

## Pre-commit hook (#526)

`git commit` runs ESLint on the **staged** files that fall inside `npm run lint`'s
scope, at `--max-warnings 0`. A commit with a lint error is refused before it
reaches CI. A one-file commit takes about 11 s, which is the cost of building
type information for the files it touches. The full type-aware run takes about
two minutes, which is why the hook lints staged files only.

Three things it deliberately does not do:

- **No typecheck.** A type error in a file you didn't touch can't be found from
  staged files alone, and a whole-repo typecheck is too slow for every commit.
  CI's `lint-typecheck` job is where typecheck is enforced.
- **No Prettier.** The formatting sweep has not been taken (see *Prettier is
  configured but is not a gate* above), so formatting staged files would rewrite
  whole files you only touched in one line.
- **No substitute for the push gates.** It catches lint early; the pre-push list
  in `rules/workflow-rules.md` §3 is still the bar before a push. That section also
  covers what to do when the hook fails.

How it is wired: husky points git's `core.hooksPath` at `.husky/`, and
`.husky/pre-commit` first builds the contract output (`npm run api:refresh`, cached), which
the type-aware rules read, then runs `lint-staged --quiet`, which prints errors only and so keeps
agent transcripts short. The globs are in `lint-staged.config.mjs` and must match the `lint` script's scope. `npm install` and `npm ci` install the
hook through the root `prepare` script. That script skips quietly where husky is
not installed (the `--omit=dev` image stage) and where there is no `.git` (a
Docker build). Cloud agent sessions run `npm ci` at start, so their commits run
the hook too.

## Local equivalents

Every CI gate runs locally with the same command CI uses. The common loops:

```bash
# Run every rule scanner (the list is the rules:check script in package.json).
npm run rules:check

# Run a single scanner in isolation.
npm run lint   # poolmaster/no-mocked-api
npm run rules:check:contract-verification
# ...etc.

# Build the contract output (cached; the gates run it themselves).
npm run api:refresh

# Print the built spec against the base's.
npm run api:diff

# Run lint and typecheck (the existing gates).
npm run lint
npm run typecheck

# Check that schema.prisma still describes what the migrations build (#340).
# DATABASE_URL names the server only: the check creates and drops its own
# `poolmaster_schema_drift_check` database and never touches `poolmaster_test`.
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/poolmaster_test \
  npm run db:drift:check
```

Local service tests run against the disposable `poolmaster_test` database. When an
interrupted run leaves residue, recreate it rather than hand-editing rows:

```bash
# Empty the disposable test database and re-apply every migration (no seed).
npm run db:test:reset

# Or recreate it as part of the run.
npm run test:service:functional-api:fresh
npm run test:service:integration:fresh
```

Both work from a human shell and an agent session alike: the reset does not call
`prisma migrate reset`, which Prisma refuses for an AI agent.

Some scanners accept a `--warn-only` flag for local debugging when you want to
see findings without a non-zero exit. Whether a scanner is warn-only in CI is
decided by its `rules:check:*` script in `package.json` — the script passes
`--warn-only` or it does not — so read it there rather than from a count here,
which drifted twice.

The shell wrappers under `scripts/check-*.sh` exist for environments that
cannot call `node` directly. They forward arguments to the corresponding
`.mjs` and are functionally identical.

The review-triggers gate (`rules:check:pr-review-triggers`) skips silently when
no `PR_NUMBER` is provided — it has no useful local invocation outside of
CI. To test it locally against a real PR:

```bash
PR_NUMBER=42 node scripts/check-pr-review-triggers.mjs
```

## Failure remediation

| Gate | Failure means | Fix |
|---|---|---|
| `poolmaster/no-mocked-api` via `npm run lint` (**block**) | A test added a module-level mock of the generated API. | Replace `vi.mock('@/lib/api', ...)` with MSW handlers under a shared test-handler module. See `rules/testing-rules.md §5` and the `pool-master-rop.4` cleanup defect. |
| `rules:check:contract-verification` (**block**) | A response schema is never checked against a live response. | Add a contract-verification case for the endpoint, or call `expectMatchesSchema(Schema, res.data)` in a functional journey that already gets the response. See `rules/testing-rules.md` §4 *Contract Verification Gate*. |
| `rules:check:query-scaling` (**block**) | A GET route answering with a list has no query-scaling test. | Add an `expectConstantQueries` case that reads the route with 2 and 20 child rows. See `rules/testing-rules.md` §9B *Query Scaling Tests*. |
| `rules:check:duplicates` (**block**) | A web app file copies a block from another. | Extract the shared piece and import it in both places (`rules/react-ui-rules.md` §5 *Where Page Code Lives*). |
| `poolmaster/no-unawaited-send-error` via `npm run lint` (**block**) | A backend `sendError(...)` is discarded (`void sendError(...)` or a bare statement), so a hook could let Fastify run the handler behind its refusal. | Write `await sendError(...)` or `return sendError(...)`. See `rules/service-rules.md` §3 *Route Authorization*. |
| `poolmaster/no-disabled-tests` via `npm run lint` (**block**) | A test was disabled. There is no exempting comment. | Either fix the test, or delete it and note the coverage gap in the slice's closing comment. |
| `poolmaster/no-bare-ui-controls` via `npm run lint` (**block**) | A new bare `<button>`, `<input>`, `<textarea>` or `<table>` was introduced outside `features/shared/ui/`, or any raw element in a page folder on `CLOSED_PAGE_FOLDERS`; or a file in such a folder compares with a contract enum member, passes one to `refusalOf`, or sets `refetchInterval`. | Use the shared `Button` / `FormField` / `Input` / `Textarea` components, or build the table from `SimpleTable` (`DataGrid` for search and sorting). Where no piece covers the job, raise the gap. See `rules/react-ui-rules.md` §5 *A Page Is Made Of Shared Pieces; A Gap Is Raised, Never Built In Place*. For a comparison, a refusal or a timer, read the fact from the API's answer: `rules/react-ui-rules.md` §3 *The web never reworks an API answer*. |
| `rules:check:form-query-mirror` (warn) | A `useEffect` reads from a query result and calls `setState`. | Refactor to seed form defaults at modal-open time using React Hook Form `defaultValues` plus a `key`-based reset, or pause the query while the modal is open. See `rules/react-ui-rules.md` §5 *Server Data Form-State Hazard*. |
| `npm run api:refresh`, at the start of a gate or in `all - contract output` (**block**) | The contract output could not be built from the route schemas: a route or DTO the export cannot read, or an operation the `API_ROUTES` manifest names that no route has. | Fix what it reports in the route, the DTO or `packages/contract/scripts/api-routes.mjs`. The output is never committed, so there is nothing to regenerate into a commit. |
| `rules:check:plan-references` (warn) | A permanent doc cites a `plans/NN` file that is no longer in the tree, with no retrieval command near it. | Cite the content's permanent home instead; or, if the plan is cited as history, add `git show <sha>^:plans/NN-name.md` within three lines, finding `<sha>` with full history (`git log --all --diff-filter=D -- 'plans/NN-*'`). See `workflow-rules.md §0` governing rule 2. |
| `rules:check:pr-review-triggers` (warn, PRs only) | The PR body is missing the `<!-- review:triggers -->` marker. | Nothing is blocked (#284) — but edit the PR body to include the marker section anyway. The PR template pre-populates it. See `rules/workflow-rules.md §6` and `rules/review-triggers.md`. |

## Baseline counts and the ramp to fail-on-new

The six warn-only gates were intentionally landed in warn-only mode against
the existing baselines:

| Gate | Baseline at landing |
|---|---|
| No mocked API boundary | 30 |
| Route discipline | 112 |
| Test traceability | 777 |
| Unsafe casts | 38 |
| Shared UI controls | 52 |
| Form/query mirror | 19 |

Each of these baselines is the size of an existing debt class identified by
the 2026-05-02 cross-stack code review (`pool-master-rop`). The cleanup
epics under `pool-master-rop.68–.77` target these counts to zero.

Once a gate's count reaches zero (or near-zero) through cleanup, a follow-up
slice flips it from warn-only to fail-on-new, so new debt cannot land
without explicit acknowledgment. That conversion is tracked under the
rule-enforcement hardening epic (`pool-master-1y8`).

The two blocking gates (test-disable, now `poolmaster/no-disabled-tests`, and
the since-removed `api:check`) had clean baselines at
landing and went straight to blocking, since they protect against debt
classes that should never be allowed to grow at all.

## Downstream jobs (unchanged by the rule-enforcement work)

For completeness, the workflow continues with these jobs after
lint-typecheck. Their behavior was not changed by the rule-enforcement
hardening epic.

- **Test suites** — `service-unit-tests`, `service-integration-tests`,
  `service-functional-api-tests`, `poolmaster-unit-tests`,
  `poolmaster-browser-e2e-local`, and
  `poolmaster-browser-e2e`. See *Test suites*
  below for each suite's purpose, runner, configuration, coverage
  policy, and CI mapping.
- **`service-build`** — backend service Docker build verification.
- **`service-mock-provider-build`** — mock contest feed provider lint,
  typecheck, `tsc` build and its own test suite (see *Test suites* §6).
- **`poolmaster-build`** — webapp lint, typecheck and build, then the component gallery build
  (Storybook, #1615), kept as the run's `component-gallery` artifact.
- **`deploy-publish-images`** (manual run of `main` only) — builds and pushes
  Docker images to ECR and registers ECS task definitions. Deploys nothing.
  Hands each task definition to later jobs as `family:revision`, never as an
  ARN: an ARN contains the masked AWS account id, and Actions silently drops
  any job output containing a masked value (#281).
- **`deploy-migrate-qa`** (manual run of `main` only) — runs the migration ECS task
  on the revision this run registered and prints its CloudWatch logs, pass or
  fail, via `scripts/ecs-task-wait-and-print-logs.mjs`. A missing task
  definition, missing network secrets, or a task ECS would not start fails the
  job; none of them is a skip.
- **`deploy-qa`** (manual run of `main` only) — rolls this run's task definitions out
  to the QA services and fails if either value is missing. It then asserts
  that the core-api service and its PRIMARY deployment are on that revision,
  requires `desiredCount >= 1` before waiting for stabilization (a zero-task
  service is trivially stable), waits (dumping diagnostics on failure), and
  asserts again that the rollout `COMPLETED` on that revision, so a
  circuit-breaker rollback fails the job. Then it syncs the webapp to S3 and
  invalidates CloudFront.
- **`deploy-health-issue`** (manual run of `main` only) — opens, comments on, or
  closes the "QA deploy is failing on main" issue from the deploy jobs'
  results.
- The `all-contract-gates` job also runs `npm run test:scripts`: the
  `node --test` suites for the deploy and migration scripts.

## Dependency updates (Dependabot)

`.github/dependabot.yml` has Dependabot open grouped pull requests into `main` every Monday
at 04:00 Eastern: one for npm minor and patch updates (one lockfile at the root covers every
workspace), one for the Docker base images in `infrastructure/docker/`, and one for GitHub
Actions. Majors of npm packages and Docker images are ignored there and planned as their own
tickets; Actions majors are allowed, since workflows pin actions by major tag. Security
updates arrive whenever an advisory lands, grouped per ecosystem.

Dependabot PRs run the same CI as any other PR. Its jobs need nothing but `GITHUB_TOKEN`,
so no Dependabot secrets are configured; the deploy jobs that use AWS secrets run only on
`main`. Dependabot does not update `.nvmrc`, so a Docker PR that moves Node needs it set by
hand. How the PRs are landed is the `dependency-updates` skill.

## Resetting the QA database

`deploy-migrate-qa` gates the rollout, so a migration that refuses on QA data stops the
release and QA keeps serving the previous image. Prisma also records the failure and then
answers P3009 to every later deploy, so fixing the rows is not enough on its own — which is
how the Season collapse migration (#315) stopped QA deploys until the database was reset.

QA holds no data worth preserving — there is no staging or production database, and the
deployed journey creates and tears down everything it needs on every deploy — so a reset is
usually faster than any targeted repair:

1. **Actions -> Reset QA database -> Run workflow**, and type `reset qa` to confirm.
2. **Approve the deployment** when it pauses on the `qa-reset` environment.
3. The job prints the container's log: the rows destroyed, and a verification that the
   migration history came back clean.
4. **Deploy QA** (*Deploying QA* above), so the current `main` rolls out. If the reset
   followed a deploy run whose migrate step failed, re-running that run's failed jobs does
   the same without testing again.
5. Turn on each synced league's sync, so the real events and fields come back, then optionally
   **Actions -> Load test data -> Run workflow** with mode `send` for the leagues that take test
   data (`docs/PROVIDER-DOCUMENT-LOADING.md` *Loading the committed sets*). A reset leaves neither.

The reset wipes every row, re-applies every migration — which restores the reference data
(sports, sport leagues, contest config templates, event pages). It writes no user: the next
deploy's core-api makes the root admin from its `FIRST_ROOT_ADMIN_*` settings as it starts on
the empty database (#3293). `rules/architecture-rules.md` §6 says which data lives where and why.

A dispatch waiting for approval stays approvable, so the workflow takes
`concurrency: cancel-in-progress` — a second dispatch cancels the older one rather than
leaving a wipe armed behind a stale notification.

A reset is the recovery path for every refused migration; there are no per-migration repair
scripts. `run-migrations.mjs` (the migrate task) also stops before deploying when the database
records applied migrations the image does not carry, as QA does right after a history squash
(#1429), and its error names this workflow. The reset runs the latest registered migrate image,
so after a squash the deploy that registers the new image comes first and the reset second
(`rules/model-change-rules.md` *Squashing The Migration History*). Any other failure of `prisma migrate deploy` fails
the migrate job loudly, and the reset above is the answer.

## Test suites

Seven distinct test suites cover the codebase. Each has its own runner,
configuration, scope, and CI mapping. The suites are layered: unit
tests cover service logic in isolation, integration tests exercise
real database interactions, functional API tests verify the full
backend stack through the generated SDK, webapp unit tests cover React
components and hooks, browser E2E tests verify the deployed
release, the mock contest feed provider has its own suite, and the full-season suite plays a whole season through the API (for now on main, once for every three backend merges).

### 1. Backend unit (`tests/unit/**/*.test.ts`)

- **Runner:** Jest with `ts-jest`.
- **Config:** [`tests/jest.config.js`](../tests/jest.config.js).
- **Environment:** Node (no DB, no Fastify server). Pure function tests against service classes, mappers, helpers, scoring math.
- **Test count today:** ~62 files.
- **Local commands:**
  - `npm run test:service:unit` (or `npm test`) — run the suite
  - `npm run test:coverage:service:unit` — run with coverage
- **CI job:** `service-unit-tests` (no database). Runs `npm run test:coverage:service:unit` with Jest's default Babel coverage provider; the coverage threshold below fails the job. It is one of two coverage gates in CI; the other is the webapp unit suite's (`poolmaster-unit-tests`, §4 below).
- **Required pre-push gate:** `npm run test:coverage:service:unit`, the run CI makes, so the coverage threshold is checked before the push (`rules/workflow-rules.md` §3).
- **Coverage policy:** **Per-file floors, plus a suite-level floor for the rest** (#1477; the rule is `rules/testing-rules.md` §1 *Coverage Floors*). In `tests/jest.config.js`, scoring, calculators, standings and settlement (`modules/scoring-families/**`, the `contests` standings, calculator and settlement files, `events/bracket-reseed.ts`, `notifications/live-standings.ts`) must each reach 100% statements, functions and lines and 96% branches on their own. Every other file under `modules/` except routes, `wiring.ts`, `*-job-requests.ts`, repositories, barrels and ingestion's `adapters/` and `persistence/`, every mapper in `packages/core-api/src/mappers` but its barrel (#1481), and all of `packages/shared/domain` and `packages/shared/dto`, must reach 90% lines and 80% branches on its own. A file matched by several globs must meet every one of them, so a scoring file is held to both floors. Jest leaves every matched file out of `coverageThreshold.global`, which covers the rest: 35% statements, 27% branches, 24.25% functions, 36% lines, about 1 point under the Babel measurement of 2026-11-09 with mappers and handlers out of it (36.19 / 28.07 / 25.21 / 37.2). That rest is mostly routes, wiring and adapters the integration and functional suites prove. These are regression floors: raise them as coverage grows, never lower one to pass. The floors are calibrated to Babel, this job's provider.
- **Database:** none. Pure unit tests must not touch Postgres; if a test needs a DB, it belongs in the integration suite.

### 2. Backend integration (`tests/integration/**/*.integration.ts`)

- **Runner:** Jest with `ts-jest`.
- **Config:** [`tests/integration/jest.config.js`](../tests/integration/jest.config.js).
- **Environment:** Node + a real Postgres test database (`poolmaster_test`). Tests typically use Fastify's `app.inject` to drive routes end-to-end through Prisma into Postgres without an HTTP listener.
- **Test count today:** ~17 files.
- **Concurrency:** two test files at a time (#4705). Each Jest worker has a test database and an index check plan database of its own, `<test database>_w<n>` and `<test database>_index_plan_w<n>`, copied in global setup from the migrated database and the built plan database on every run; a `setupFiles` entry (`tests/integration/worker-database.cjs`) points the worker at its copy before any module loads. The count is in `tests/integration/workers.cjs` with its reason: a worker grows to about 4.4 GB with coverage on and the runner has 16 GB, so three is near the limit and four was killed. Measured on one shard (1,069 tests): one worker 13.0 min, two 6.6, three 5.1. Files in one worker still share its database and run one after another, so the cleanup rules are unchanged.
- **Test timeout:** 30s.
- **Local commands:**
  - `npm run test:service:integration` — run the suite (requires `DATABASE_URL` and a fresh DB)
  - `npm run test:service:integration:fresh` — reset DB then run
  - `npm run test:coverage:service:integration` — coverage variant
- **CI job:** three shards (six until #4705), `service-integration-tests (1/3)` to `(3/3)`, each with its own Postgres service container, run `npm run test:integration -- --shard=k/3 --coverage` with Jest's default Babel provider and upload `coverage-final.json` (#302, #295, #778, #1483, #2441). Shards split by file, so every integration file must pass whichever other files share its shard (§9A isolation). The `service-integration-tests` job turns the shard results into the one verdict branch protection and `deploy-publish-images` depend on, then merges the shards' coverage reports and checks the per-file floors; it skips when the shards skip. How files are split is *Shards split by recorded duration* below.
- **No type-checking at test time:** `tests/tsconfig.json` sets `isolatedModules`, so ts-jest compiles each file on its own without type-checking, which makes the integration and functional suites about a fifth faster (#778). `npm run typecheck:tests`, a required CI step and pre-push gate, type-checks the same files, and with the flag it also refuses the patterns that can't be compiled file by file. Run it alongside a suite locally.
- **Missing-index check (#1243):** the app runs on a Prisma client of its own, and when each file ends `teardownIntegrationTests` asks Postgres to plan every distinct statement that client sent, with `enable_seqscan = off` and a generic plan, on a plan database of its own (#3070): the integration lane's Jest global setup (`tests/integration/global-setup.cjs`) migrates `<test database>_migrated` once (`tests/integration/migrated-database.ts`, #3034: read-only, where `migration-queued-jobs.integration.ts` checks the jobs the migrations leave queued), copies it as `<test database>_index_plan`, fills every growing table to the fixed row count `tests/integration/index-plan-database.ts` sets for it, and analyzes it once. Nothing writes there after, so the plans no longer follow what earlier files in the shard left or when autovacuum ran (which made this check fail main at random on 2026-12-10). Locally the database is kept between runs and rebuilt when a migration, that file or the set of bounded tables changes. A plan that reads a table whole, by a sequential scan, an index walked by a column it does not lead on, or an index walked in order with every row filtered, fails the file, unless another index on the table could serve the read, the table's model declares it bounded (a `/// Bounded:` line, read by `tests/integration/bounded-tables.ts`; the plan database leaves such a table at its migrations' rows), or the statement was sent only while a request of a root admin GET declaring `readsWhole` for that table was open (#2825; a declaring route the file called whose statements never read its table whole fails the file). Rule: `rules/model-change-rules.md` *Indexes Follow The Reads And The Foreign Keys*.
- **Reproduce one shard locally:** `npm run test:integration -- --shard=1/3` (not the `test:service:integration` alias, which drops the flag: npm reads it as its own config).
- **Pre-push gate:** only the integration files the change touches (`npm run test:integration -- <files>`); the full suite and the coverage floor are CI's gate (`rules/workflow-rules.md` §3). An unsharded full run takes about an hour in an agent container.
- **Coverage policy:** **Per-file floors on the merged shard reports**, not in `tests/integration/jest.config.js`: every repository file under `packages/core-api/src/adapters/` reaches 90% lines and 80% branches. See *Repository coverage floor* below.
- **Database setup:** `npm run db:test:reset` recreates the test DB (empty schema, every migration applied); `npm run db:test:migrate` applies pending migrations only.

### 3. Backend functional API / FAPI (`tests/functional/**/*.functional.ts`)

- **Runner:** Jest with `ts-jest` (custom config).
- **Config:** [`tests/functional/jest.config.js`](../tests/functional/jest.config.js).
- **Environment:** Node + real Postgres + real Fastify server bound to a port + the **generated SDK from `@poolmaster/shared`** as the test client. Each test exercises a full user-facing flow through the SDK exactly the way the React app does.
- **Test count today:** ~10 files.
- **Concurrency:** `maxWorkers: 1` (serial); shared DB and shared port.
- **Test timeout:** 30s.
- **Setup hooks:** `globalSetup` (`tests/functional/global-setup.cjs`) starts the Fastify server; `globalTeardown` shuts it down. The custom runner `scripts/run-service-functional-api.mjs` orchestrates this.
- **Why this layer matters:** This is the only suite that runs the **full request → SDK → router → service → mapper → DTO → DB stack** and is therefore the load-bearing test for contract correctness. Routes, mappers, generated SDK, OpenAPI spec, and DTOs all have to be in sync for FAPI tests to pass — making it the de facto contract verification gate.
- **Local commands:**
  - `npm run test:service:functional-api` — run the suite (requires `DATABASE_URL`)
  - `npm run test:service:functional-api:fresh` — reset DB then run
- **CI job:** three shards, `service-functional-api-tests (1/3)`–`(3/3)`, each with its own Postgres service container and its own server, run `npm run test:service:functional-api -- --shard=k/3` with no coverage (#302, #778). Files split by recorded duration, as integration's do (*Shards split by recorded duration* below), so the two slowest files never share a shard. As with integration, every file must pass in any shard, and a `service-functional-api-tests` job turns the shard results into the one required verdict.
- **Required pre-push gate:** `DATABASE_URL=... npm run test:service:functional-api` (per `AGENTS.md` Quality Gates).
- **Coverage policy:** No threshold and no coverage collected. The functional suite proves wiring and contracts; per-file floors belong to the unit and integration suites.

### 4. Webapp unit (`clients/poolmaster/src/**/*.test.{ts,tsx}`)

- **Runner:** Vitest with `@vitejs/plugin-react`.
- **Config:** [`clients/poolmaster/vitest.config.ts`](../clients/poolmaster/vitest.config.ts).
- **Environment:** jsdom. React Testing Library renders components; tests find elements by role and label (see `rules/testing-rules.md` §6 *React Testing Library Selector Rule*).
- **Test count today:** ~92 files / ~283 tests.
- **Setup file:** `src/test-setup.ts` (jsdom polyfills, MSW setup if/when adopted, etc.).
- **Local commands:**
  - `npm run test:poolmaster:unit` — run the suite
  - `npm run test:coverage:poolmaster:unit` — run with coverage (v8 provider, lcov + json-summary reporters)
- **CI job:** `poolmaster-unit-tests` (uploads `coverage-webapp-unit` artifact).
- **Required pre-push gate:** `npm run test:poolmaster:unit` (per `AGENTS.md` Quality Gates).
- **Coverage policy:** **Thresholds per folder and for the whole suite** — `coverage.thresholds` in `vitest.config.ts` (V8). Every `src/features/*` folder, the files directly in `src/lib`, and every `src/lib/*` folder must each keep **90% of lines and 85% of branches** covered on its own (#1478); the folder list is read from disk, so a new feature folder gets the floor automatically. The whole suite must also keep 94% statements, 87.5% branches, 94.5% functions and 94% lines, about 1 point under its 2026-11-09 measurement of 94.97 / 88.77 / 95.55 / 94.94. Coverage `include`s every `src/**/*.{ts,tsx}` file, so a file no test loads counts at 0% against its folder's floor rather than going unreported; `e2e/**` and the MSW harness in `src/test/**` are excluded as test code. `npm run test:coverage:poolmaster:unit` fails below any floor, and the error names the folder.
- **Known anti-pattern this suite has accumulated:** `vi.mock('@/lib/api')` at module level in 30+ tests — see `pool-master-rop.4`. The intent is for this suite to use **MSW** for HTTP boundary mocking instead of replacing the SDK; the migration is tracked in epic `pool-master-rop.71`.

### 5. Webapp browser E2E (`clients/poolmaster/e2e/**/*.e2e.ts`)

- **Runner:** Playwright, three projects on Chromium: `deploy-gate`, `chromium` and `moves-world` (which runs last, after the other two pass).
- **Config:** [`clients/poolmaster/playwright.config.ts`](../clients/poolmaster/playwright.config.ts).
- **The deploy gate is a project, chosen by file name (#3951, `rules/testing-rules.md` §6).** A `*.deploy-gate.e2e.ts` spec is in the `deploy-gate` Playwright project, which has no dependencies; it proves a deployed site boots and its root admin can sign in, creates no domain data and assumes nothing about which leagues the site feeds or which test sets it holds. Every other spec, the journeys included, runs before merge only, on the local stack. Never two copies of a spec.
  - `guards.deploy-gate.e2e.ts` (deploy gate) — the unauthenticated surface: protected member and root-admin routes redirect to sign-in, bad credentials surface `auth-server-error`, an unknown invite code opens `join-league-not-found` with `data-kind="notFound"`, an unknown path renders `not-found-page`. No credentials, no data. Post-deploy, the not-found case also proves CloudFront's SPA rewrite.
  - `smoke.deploy-gate.e2e.ts` (deploy gate) — root admin signs in, reaches `/manage`, logs out. Creates no domain data.
  - `golden-journey.moves-world.e2e.ts` — one `test()` per act in a serial file (`test.describe.configure({ mode: 'serial' })`), so the report names the failing act in the test title and the failing stage in its steps, act 1's ids reach the later acts through module state, and a failure skips the acts after it. Pre-merge only. A retry re-runs the whole file in a fresh worker with a fresh run id.
    - Act 1: the root admin walks the manage list pages, then finds the seeded PGA TOUR by its URL segment, creates six test players in it (#2096) and a tournament (a draft) on a run-labelled test slot of its current Season, made on the New test event page (#2004), loads the six into the field, places one in each default tier through each golfer's Field dialog, prices the field, then releases it for contests through the confirm dialog and checks a golfer's tier is no longer editable (#431).
    - Act 2: a fresh commissioner registers, creates a run-named league, creates a contest on act 1's tournament (roster 6, counted 4, one entry per member), which lands it on the draft's setup page; the draft takes an unchanged configuration write, the commissioner opens it to the league through the confirm dialog, and the same write is then refused with 409 `CONTEST_CONFIGURATION_LOCKED` (#117). It then confirms the contest on the board and the league's contest list, edits the league description, and generates the join URL.
    - Act 3: a fresh member opens the join URL signed out, registers through the invite, names a squad, picks an icon, accepts, builds an entry with one golfer from each of the six tiers plus the tiebreaker, and submits; then renames the entry, changes a preference and opens the league All years page.
    - Act 4 (pre-merge only): the root admin sends round-1 scores through the test event's golf score route by participant id, moves the tournament to `IN_PROGRESS`, checks the member's picks are revealed on the board and scored on the contest leaderboard endpoint, opens the entry's own page and finds the same picks and its place there (#4105), and finds the new league and both new users in `/manage`. The transition activates the contest and sends its members the contest-started email.
    - Act 5 (pre-merge only): round 2 and then round 3 go in through the test event's golf score route by participant id, as the feed sends them (the CSV paste is gone, #2008), and the contest leaderboard is re-read after each round and after two one-golfer corrections. Each read is asserted against the read before it — the entry's total, the order the field is placed in and which of its picks count all move — and the counted/dropped asymmetry of best-4-of-6 is proven both ways: a penalty on a dropped pick moves that golfer alone, the same correction on a counting pick moves the entry's total by exactly its own change.
    - Act 6 (pre-merge only): the root admin loads the round that completes the card — read off the event's own schedule, not assumed — then moves the tournament to `COMPLETED`, which is what settles its contests: there is no settle operation, settlement is a consequence of the event reaching that status. The frozen standing is asserted to be the last live leaderboard read before the transition, field by field; and a late score correction moves the golfer's own event total while the settled entry's total, position and displayed position do not. The settled entry's own page is opened as a pasted link in a new tab and shows its place and picks (#4105).
    - Act 7 (pre-merge only): a contest over two tournaments (#713, #749). The root admin builds and releases two more tournaments on act 1's tour, each on its own test slot, the same day a week out, through the same Manage pages. The commissioner signs back in (acts 2 and 3 keep the commissioner's and member's generated passwords for this), creates a tiered contest on the first, adds the second on the contest's Events page and opens it. The member signs back in, submits a roster for the first tournament, then switches the entry page to the second (its option reads "Not submitted") and submits a roster there. The root admin starts both and loads round 1 of each; the member's leaderboard switches between them, each showing that tournament's picks, while the entry's contest total is the sum of both tournaments' scores.
    - `afterAll` removes every attempt's data through the API with the admin token, in dependency order: the league (with its contest, entry, squads, memberships and invite link), the run's test slots (act 1's and act 7's two, each removed with its tournament, field, rounds, scores and tiers, and the last taking the test players no other field holds, #2075), then any player left, then both users. The seeded tour stays; nothing the run made is left behind.
  - `squad-management.e2e.ts` (pre-merge only) — squad management against the real API (#363). A fresh commissioner creates a run-named league and join URL; a fresh member joins and, on their own page › Edit, renames the squad and changes its icon in one save (checked on their own page and the Members directory), then invites a co-owner from their own page by a brand-new `@e2e.invalid` address, reading the pending invite code from the response. The co-owner registers through `/team-invite/<code>` and lands on the squad as their own. The commissioner then inactivates the squad from Commissioner tools › Members › Manage, and the root admin deletes it from the same Manage page — delete is root-admin only and requires an inactive squad. Each role keeps its own browser context, because a registered user's password is never kept. It is its own file, not a journey act, because deleting a squad deletes its contest entries. `afterAll` removes the league and the three users through the API.
  - `racing-journey.moves-world.e2e.ts` (pre-merge only) — racing end to end on the shared Manage pages (#623), on Formula 1, an active racing league with a feed (#2075: a league with no provider stays off, so no journey switches one on), in the golden journey's serial, one-`test()`-per-act shape. Act 1: the root admin finds the seeded Formula 1 series, creates ten test drivers in it and a race on a test slot under `/manage/sports/auto-racing`, enters the field, sets each driver's seed in their Field dialog, tiers the field from those seeds (two a tier over the series' five tiers), prices it and releases it. Act 2: a fresh commissioner creates a league and, on Create contest, picks auto racing, the race and tiers, and replaces the points table with 10, 6, 4, 2 before creating and opening the contest. Act 3: a fresh member joins by link and submits one driver from each tier, with no tiebreaker offered. Act 4: the root admin starts the race, checks the Results tab offers no paste or upload, sends the official finishing order by driver id through the test race's result route, as the feed would (one driver did not finish, #2008), completes the race, and reads the settled standing: the entry scores 16, which only the edited table gives (Formula 1's own would give 62). Teardown is the golden journey's.
  - `knockout-journey.moves-world.e2e.ts` (pre-merge only) — a knockout contest end to end on the 2025 WNBA playoffs as they were played (#749), in the same serial shape. Act 1: the root admin creates the eight teams in the seeded NCAA Men's Basketball league and a tournament on a quarterfinal test slot a week out, set to three rounds in its settings, sets each team's seed and odds in the field grid, tiers the field from its odds (two a tier), prices it, loads the bracket through the API (Manage has no bracket upload; a bracket arrives from a sport data file) with the 2 seed's opponent left open, completes that pairing on the bracket tab and releases the tournament. Act 2: a fresh commissioner creates a basketball contest on it, one team a tier with all four counting, scored 1, 2, 4 a round with the seed-difference upset bonus. Act 3: a fresh member joins by link and picks the 2, 4, 6 and 7 seeds, each offered with its seed, with no tiebreaker. Act 4: the root admin starts the tournament and names each series' winner on the bracket tab; after the first round the leaderboard shows 6 (the Fever's upset bonus of 3, the Storm eliminated), and after the final and completion the settled entry scores 17 with the Aces as champions (11 without the bonus). The bracket's games carry no times, so nothing depends on the date.
  - `squares-journey.e2e.ts` (pre-merge only) — a Super Bowl squares contest end to end (#774), in the same serial shape. Act 1: the root admin builds and releases an American football event of one game between two teams on a test slot of the seeded NFL, through the API. Act 2: a fresh commissioner creates a Squares contest on that game from the create screen (the game picker offers it as away vs home), opens it and makes a join link. Act 3: a fresh member joins by link, enters, lands back on the contest page (a squares entry has no page of its own, #1766), and claims a box on its board, which the grid shows under their entry with their claimed count. Act 4: the commissioner signs back in, draws the numbers from the leaderboard, and both digit edges fill in with the box still the member's. Nothing depends on today's date: the game kicks off in 2099.
  - `bowl-games-journey.e2e.ts` (pre-merge only) — NCAA men's football's bowl games (#2154), in the same serial shape. Act 1: through the API, the root admin builds an event of two bowl games on a test slot of the seeded league's BOWLS definition and releases it with no seeds, tiers or prices, because no tiered or budget setup covers the bowls. Act 2: a fresh commissioner creates a Pick'em contest on the bowls, which starts on straight up, then a Squares contest on the first bowl game, which the game picker offers as away @ home. Nothing depends on today's date: the bowls are in 2099.
  - `contest-setup-journey.e2e.ts` (pre-merge only) — every contest type the API serves is set up through the commissioner's own screens (move A of the 12-14 architecture review), on the stack's loaded test data (#3224): before the suite, the job sends the committed test data document sets, the NFL playoffs and Premier League weeks among them, through the API with the sender (`npm run test-data:send -- --release --set …`, #3291 S3). Act 1: the root admin's API names the served contest types; the rows are the contest types `ContestDetailDto` declares, and a type with no served template (the Clutch Card on a fresh stack) is annotated, never passed silently. Act 2: a fresh commissioner creates a league and reads its offerings (the read Create contest uses); each type takes an offering on the sport league offering the most served types, or on the next for a type it lacks, and a served type no loaded event offers fails the run. For each, the commissioner picks the event, the format, the template and the slot it starts at, leaves the template's own rules, names it, creates it and opens it. Act 3: a fresh member joins by the league's link, opens each contest page, which must be healthy (as in the screens spec) and offer the way in the API allows, and completes the entry: a lineup to the template's counts, every game a bracket or pick'em asks for, one survivor pick, a squares box. About 40 seconds.
  - `screen-matches-api.moves-world.e2e.ts` (pre-merge only) — the screens show what the API decides (#2819, `rules/testing-rules.md` §6 *Browser E2E Tests*). One test, on the loaded test data (#3587): through the API, for every contest type `ContestDetailDto` declares that the API serves a template for, a league with one contest on the event its offerings name (with its template's own rules), its commissioner and one member. The member's bracket is filled round by round and submitted once Open, and once Live and once Final its page is opened from its leaderboard row (#4105). It then walks the statuses `ContestDetailDto` declares (Set up, Open, Live, Final), one step each, moving every contest on together through the real endpoints (open; each event's first game kicked off, its slot started and its first period scored; then every round played and every slot completed). In each, the commissioner and the member open League Home, the contest page and (the commissioner) the manage page, and each screen must show no `role="alert"`, no raw display key or enum code and no API answer of 4xx or 5xx, and offer exactly the `data-action` names the API's answers allow that viewer (`e2e/helpers/screen-actions.ts`). Open is checked twice, before and after the member enters, for the entry limit. Checks are soft, so one status's failure still lets the later ones run. It plays the loaded events, so it runs in the `moves-world` project, after every other spec and only when they pass (§6 *Two phases over the loaded world*); a second local run needs the test data loaded again. About three minutes.
  - `phone-layout.e2e.ts` (pre-merge only) — the app at iPhone width (#929): Chromium with a 390px viewport, touch and an iPhone user agent, which stands in for both phone browsers because page width is decided by the CSS. A fresh commissioner registers, creates a run-named league and opens Create contest through the Commissioner tools gear. Each page along the way must be no wider than the screen, and the league home and Create contest are also checked at 320px (a wider page makes the phone zoom out or scroll sideways), and every visible form field must be at least 16px (smaller, and iOS Safari zooms in on tap). A second test joins a league from its invite link with the bar at the bottom of the screen, without scrolling. `afterAll` removes the leagues and the users through the API.
- **Credentials:** `POOLMASTER_E2E_ADMIN_PASSWORD` (required, no default — a missing value fails the spec immediately) and `POOLMASTER_E2E_ADMIN_IDENTIFIER` (defaults to the admin username). Users the suite registers get `@e2e.invalid` addresses.
- **Test-name marker (#1401):** every spec names what it creates through `e2e/helpers/test-marker.ts`: a run id (the start time in base 36, then four hex characters), names `E2E <label> <runId>`, users `e2e-<role>-<runId>` at `@e2e.invalid`, league codes `E2E<letter><RUNID>`. The residue sweep finds leftovers by the same module, so a spec that names something any other way is never swept. `e2e/helpers/test-marker.test.ts` (run by the web app's Vitest) pins every shape the specs use and rejects names with no run id.
- **Residue sweep (#1401):** each spec's `afterAll` removes what it made, but a cancelled or timed-out run never reaches it. The **Sweep QA e2e residue** workflow (`.github/workflows/sweep-qa-e2e-residue.yml`, nightly at 08:00 UTC, about 3 AM Eastern, and by hand) runs `npm run e2e:sweep-residue --workspace @poolmaster/poolmaster` against QA with the e2e admin secrets. It removes, through the admin API and the teardown helpers, every run older than two hours (`SWEEP_MIN_AGE_HOURS`, or the dispatch input): leagues, then the run-labelled test slots of every sport league (#2075), each with its event, then any players left, and users (never a root admin). Seeded leagues stay. It refuses any site but QA and localhost, writes what it removed to the step summary, and fails the run when a removal fails. Queued emails to `@e2e.invalid` addresses stay. `residue-sweep.e2e.ts` leaves a run behind on purpose and sweeps it, and the `poolmaster-browser-e2e-local` job runs the sweep over the whole local stack after the suite.
- **Concurrency:** `fullyParallel: true`, except `golden-journey.moves-world.e2e.ts`, `racing-journey.moves-world.e2e.ts`, `knockout-journey.moves-world.e2e.ts`, `squares-journey.e2e.ts`, `bowl-games-journey.e2e.ts` and `contest-setup-journey.e2e.ts`, whose acts run serially in one worker because each consumes the one before it. No spec shares data with another; every name a run creates carries a run id computed inside the test body.
- **Retries:** 1 in CI, 0 locally, except the `moves-world` project, which is never retried (#3813): a retry would start on the world its first attempt moved, which a phase-two spec refuses, so it could only fail again.
- **Artifacts on failure:** trace, screenshot, video, in both jobs. The local-stack job also uploads them, with the server logs and a 14-day retention, when the job passes but a test failed before passing on its retry (#3229): the failed attempt's trace is the evidence for that test's entry in `tests/flaky-tests.json`. A trace records every `fill()` value and request and response body, so the config's `globalTeardown` (`e2e/redact-artifacts.ts`) scrubs usernames, email addresses, passwords and session tokens out of everything in `test-results/` before the HTML reporter copies it. It is a denylist: text is redacted, recognised media is kept, and anything else — or a trace it cannot rewrite — is deleted rather than kept. It cannot scrub pixels: screenshots, video and the trace's filmstrip still show what was typed into the identifier field (password fields render masked).
- **Local commands:**
  - `npm run test:poolmaster:browser-e2e` — run every spec
  - `npm run test:poolmaster:browser-e2e:deploy-gate` — run only the `deploy-gate` project
  - `npm run test:poolmaster:browser-e2e:list` — list tests without running
- **Running against a local stack:** start Postgres, migrate, set `FIRST_ROOT_ADMIN_EMAIL`, `FIRST_ROOT_ADMIN_USERNAME` and `FIRST_ROOT_ADMIN_PASSWORD` for core-api (it makes that root admin as it starts on the empty database), `npm run build:poolmaster`, start core-api on port 3000, then `npx vite preview` in `clients/poolmaster` — it serves the production build on port 4175 and proxies `/api` to core-api. The sports, sport leagues and the contest configuration templates the contest form offers are reference data from the migrations, so they need no seed — and the form can create a contest without one. Set `POOLMASTER_E2E_BASE_URL=http://localhost:4175` plus the two admin variables. The `poolmaster-browser-e2e-local` job in `ci.yml` is the reference sequence.
- **CI jobs:**
  - `poolmaster-browser-e2e-local` — every PR and every main push. All specs against the local stack above on a throwaway Postgres; core-api makes the run's root admin as it starts, with a password generated for the run, so it needs no secrets, no AWS and no deploy.
  - `poolmaster-browser-e2e` — manual deploy runs of `main` only, after `deploy-qa` succeeds. The `deploy-gate` project only (`--project deploy-gate`), against the deployed QA frontend at `qa.primetimecommissioner.com`. Reads the `POOLMASTER_E2E_ADMIN_IDENTIFIER` and `POOLMASTER_E2E_ADMIN_PASSWORD` repository secrets.
- **Required pre-push gate:** none. E2E is a **CI-only** signal; per `AGENTS.md` Quality Gates, browser E2E falls under "CI-only follow-up signals" and isn't required pre-push.
- **Coverage policy:** N/A. E2E doesn't produce coverage artifacts.

### 6. Mock contest feed provider (`packages/mock-contest-feed-provider/src/**/*.test.ts`)

- **Runner:** Node's built-in `node --test`, with `--import tsx` for TypeScript. The glob is quoted in the package script so Node expands it, not the shell; an unquoted `**` in `sh` only matches one directory level.
- **Scope:** the mock provider's live golf simulation, scenario store, sandbox events and tour seed validation. It no longer runs in QA or any deployed environment (#2039); the functional and integration suites read it through a test-code fake provider (`tests/support/mock-contest-feed-provider.ts`), so a regression here breaks those suites. The module is deleted by #1981.
- **Environment:** Node only. No database, no built `@poolmaster/shared`.
- **Local command:** `npm test --workspace @poolmaster/mock-contest-feed-provider`
- **CI job:** `service-mock-provider-build`, after the package's lint, typecheck and build (#392).
- **Coverage policy:** none collected.

### 7. Full season (`tests/season/**/*.season.ts`)

- **Runner:** Jest with `ts-jest`. **Config:** [`tests/season/jest.config.js`](../tests/season/jest.config.js).
- **Environment:** its own fresh database (`SEASON_DATABASE_URL`, default `poolmaster_season_test`; it refuses any but a local `*_test` one), the real app in a child process, a fake provider vendor over TLS that checks every request and reply against the vendored vendor documents, and an SMTP sink. How it works is [`tests/season/README.md`](../tests/season/README.md).
- **Scope:** a whole season per contest type, through the API: league, email invites, contests from setups, picks, results through the sync, settlement, a correction's re-settle and the championship year's close. Wiring only; the cases stay in unit suites (`rules/testing-rules.md` §2).
- **Local command:** `npm run test:season` (builds `@poolmaster/shared` first). Takes several minutes of real time: kickoffs and pick locks run on the clock.
- **CI:** the stability gate (`rules/architecture-principles.md` §5, move A). The **Season suite gate** workflow (`.github/workflows/season-gate.yml`, calling `.github/workflows/season.yml`) for now (Derek 2027-01-02, #3260; the workflow's opening note names the edits that go back) plays no rows on any pull request: it is one short job whose `season-suite` check reports green on every head and says so. Main plays the rows, below. Before that it ran when a pull request into main was opened (not as a draft), again when it is marked ready for review (the pre-merge run: the implementer converts the PR to a draft and marks it ready; like any pull_request run it plays the PR's test merge from the head's last push, so main is pushed in only when a local trial merge with current main conflicts or fails a check), and on each push to main; a push to a pull request starts nothing, so the new head has no `season-suite` check and the ruleset holds the merge until that run (Derek 2026-12-23, #3260; `rules/workflow-rules.md` §6 *The season suite before merge*). It plays the rows when the change touches `packages/core-api/`, `packages/shared/` or `tests/season/` (the classifier's `season` output in `scripts/ci-changed-areas.mjs`; a shared build input or an unclassified path runs it too), and its one summary check, `season-suite`, is required on `main`: green when every row passed or when no row had to run. The row files run in shards (`season-rows (i/N)`), split by each file's measured time in `tests/support/test-file-durations.json` through the same duration sequencer as the integration and functional suites; `scripts/season-shards.mjs` picks the fewest shards whose slowest one holds at most about 12 minutes of rows, so a new row file joins on its own and adds a shard only when the others are full, and a failure names its row in Jest's FAIL line. One job per file, as before, made a PR run about 40 jobs, the account's limit of jobs running at once, so PRs queued behind each other. Rows bring kickoffs forward rather than waiting for them, so the gate takes about as long as its slowest shard, about 12 minutes after `npm ci`. `node scripts/update-test-durations.mjs` measures the season files with the other suites. The **Full-season suite** workflow is for now the only season run: a push to main starts it, and so does a four-hourly schedule (nightly at 07:17 UTC before; GitHub starts this repository's scheduled runs hours late). Its `main-moved` job (`scripts/season-main-due.mjs`) plays the rows once for every three backend merges (merges whose files the suite covers), after four hours when at least one waits, and always when the last run failed; a newer merge never cancels a run that has started. A failed one raises the scheduled-run alarm whether a push or the schedule started it, and its issue lists the merges since the last green run, newest first. It also runs by hand (`workflow_dispatch`). Run one row locally with `npm run test:season -- tests/season/<row>.season.ts`.

**A dispatched gate run does not clear the merge check.** PR 3736 (2026-12-23) proved it. A `workflow_dispatch` run of `season-gate.yml` on the PR's branch passed every row, and its `season-suite` check run was green on the PR's head commit, in a check suite from GitHub Actions linked to the PR. All 14 required contexts read success and no review thread was open, yet `protect-main` still held the PR as blocked. A PR whose `season-suite` came from a pull_request run read clean. The cause is unknown, and GitHub documents none. So don't retry a dispatch, or a commit status written from a dispatched run, as the pre-merge run. The pre-merge run is the draft and ready-for-review toggle, and the dispatch stays only for diagnosis.

**GitHub doesn't recompute a PR's test merge when main moves.** PR 3756 (2026-12-24) showed it. The ready_for_review run on head 5467050 checked out "Merge 5467050 into 121d8da", where 121d8da was main at the head's last push (02:05Z). Main's head at the event was e7c0371, 4 commits later, and the PR's `merge_commit_sha` stayed on the 02:05 merge through repeated reads. So any pull_request run that isn't started by a push (the toggle included) plays main as of the head's last push, the same main as the head's other required checks. Current main is covered by land-a-pr's local trial merge, and by the season run on main after the merge.
- **Coverage:** none.

### Shards split by recorded duration (#2441)

- **How:** both suites' Jest configs name `tests/support/duration-sequencer.cjs` as `testSequencer`. With `--shard=k/n` it packs files into `n` shards slowest first, each into the shard with the least time so far, using the seconds in `tests/support/test-file-durations.json`. Every shard computes the same plan, so each file runs once. A file the list does not name yet counts as the median.
- **Why:** Jest's own `--shard` sorts by a hash of the path and cuts equal counts. On 2026-12-03 that gave the four integration shards 22 / 22 / 14 / 17 min of tests, and put both slow functional scenario files in one shard.
- **Keeping the durations current:** `node scripts/update-test-durations.mjs` reads the shard jobs' logs of the last five green CI runs on main (`gh api`), takes each file's median, rewrites the file and prints each shard job's wall time and the projected slowest shard at the current shard count and its neighbours (`--report-only` prints without writing). The weekly CI timing check (a scheduled Claude task, Mondays) runs it; when shards have drifted it opens a fast-lane PR carrying only the regenerated file (`rules/workflow-rules.md` §6 *What skips the PR flow*), and brings a shard-count or timeout change to the owner first. A stale list still works, only less evenly.
- **Shard count lives in the matrix:** each shard passes `--shard=$(( ${{ strategy.job-index }} + 1 ))/${{ strategy.job-total }}` and the coverage merge globs every shard's report, so changing the count means the matrix, the job name and `main-ci-health-issue`'s job list.
- **First six-shard run (PR #2490, 2026-12-03):** integration shard jobs took 10.3 / 10.4 / 11.3 / 12.5 / 14.1 / 15.8 min against about 12 min projected each; the slowest shard's tests ran about 20% slower file for file, so runner speed, not the plan, set the spread. Judge the first refresh against this.

### Coverage providers: Babel, and why not V8

- **Every gated backend coverage run uses Jest's default provider (Babel).** On a 4-vCPU runner, V8 coverage took unit from 12s (no coverage) to 49s and integration from 168s to 403s; Babel took them to 19s and 174s (#302). Under V8, integration tests also ran past their 30s timeout, which is why the old on-demand merged report (unit + integration + functional API, V8) was retired in #1484: the per-file floors in CI made it redundant.
- **`scripts/merge-service-coverage.mjs`** merges `coverage-final.json` reports and runs no tests. CI uses it to merge the integration shards (*Repository coverage floor* below). Only merge reports made with the same provider: Babel statements and V8 per-line counts share almost no locations, so a mixed merge unions them and double-counts (#296).

### Repository coverage floor (#1483)

- **What it checks:** every file matched by a floor in `scripts/coverage-floors.json` reaches that floor's lines and branches percentage. Today there is one floor, `repositories`: `packages/core-api/src/adapters/**/*.ts` at 90% lines and 80% branches. A file may sit lower only as a named exception in the same file, with its own floor and a reason. A floor whose glob matches nothing, an exception with no reason, or an exception naming a file the floor does not cover fails the check, so the config cannot quietly go stale. Routes can be added as a further entry.
- **Why not Jest's `coverageThreshold`:** `jest --shard k/3` runs a third of the files but measures every source file, so in each shard a repository whose tests ran elsewhere shows a few percent and a per-file threshold would fail every shard. Only the merged report has true per-file numbers.
- **In CI:** each `service-integration-tests (k/3)` shard uploads `coverage-service-integration-shard-k`. `service-integration-tests` downloads them all, merges them with `scripts/merge-service-coverage.mjs` into `coverage/service-integration-merged/`, runs `scripts/check-coverage-floors.mjs`, writes the per-file table (lowest first) to the step summary, and uploads the merged report as `coverage-service-integration`. A file under its floor fails the job with an annotation naming it.
- **Reproduce locally:** an unsharded run gives the same per-file numbers as the merged shards: `npm run test:coverage:service:integration`, then `npm run coverage:floors:check`. To reproduce the sharded path exactly, run each shard into its own directory and merge them:
  ```
  for k in 1 2 3; do
    npm run test:integration -- --shard=$k/3 --coverage --coverageDirectory=coverage/shard-$k --coverageReporters=json
  done
  node scripts/merge-service-coverage.mjs --out coverage/service-integration-merged coverage/shard-{1,2,3}/coverage-final.json
  node scripts/check-coverage-floors.mjs coverage/service-integration-merged/coverage-final.json
  ```
  Use the Babel provider (the default). A V8 run counts per line, so its numbers are not comparable.
- **Before a push, the changed files only:** `--changed[=<ref>]` judges only the files the branch changes against `main` (`scripts/changed-since-main.mjs`). A floor no changed file falls under is skipped. `npm run gates:changed` runs it on the repository floor and the merged unit and integration floor, with the query gate's `--changed` mode, from a run of the unit suite and the touched integration files (`rules/workflow-rules.md` §3, item 6). On Dec 21 to 23, 21 of 95 failed PR runs had every shard green and failed only these two gates after them. CI never passes `--changed`.
- **Fixing a shortfall:** add an integration test for the query or branch the repository misses (`rules/testing-rules.md` *Repository Coverage Floor*).

### Repository query gate

Line coverage cannot see which case of a Prisma `where` ran, or that a query ran from a repository
test rather than only through a route. These two checks hold `rules/testing-rules.md` §9C *Every
Query Runs In A Repository Test*.

- **Every query call runs in a repository test:** `scripts/query-call-sites.mjs` lists every Prisma
  model operation in `packages/core-api/src` with the type checker. The integration config's
  `setupFilesAfterEnv` recorder (`tests/integration/query-call-site-recorder.ts`) wraps
  `PrismaClient._request` and reads the call-site stack Prisma captures, writing per test file the
  query calls whose stack reaches the test's own code. Each shard uploads
  `coverage/query-call-sites` as `query-call-sites-shard-k`; `service-integration-tests` downloads
  all three and runs `scripts/check-query-call-sites.mjs`. It fails on any untested call; there
  is no baseline. The recorder reads `PrismaClient._request`, a Prisma internal: a Prisma upgrade that
  removes it fails the integration run at once with a message naming the recorder.
- **Named cases:** `npm run rules:check:query-cases` (in `rules:check`) fails a query method whose
  selecting arguments fork but whose port method has fewer than two cases in its `Cases:` list, and a case no
  integration test title carries as `[<case>]` under a title naming `<Class or port>.<method>`, or the method nested under one naming the class or port. No baseline.
- **Job run-twice tests:** `npm run rules:check:job-repeat-tests` (in `rules:check`) fails a
  `BackgroundJobType` that no integration test title names with `[run-twice]` (`rules/testing-rules.md`
  §8A). No baseline.
- **Reproduce locally:** one full unsharded run, then the check (a partial run makes everything it
  skipped look untested):
  ```
  rm -rf coverage/query-call-sites
  npm run test:integration
  npm run queries:check
  node scripts/check-query-call-sites.mjs --untested   # the untested calls by folder
  ```
  Before a push, `--changed[=<ref>]` judges only the query calls in files the branch changes against
  `main`, so a run of just the touched integration files is enough (`npm run gates:changed`, under
  *Repository coverage floor*).

### Per-file floors on every file (#2103)

- **Backend and shared, merged report:** `service-unit-tests` uploads its Babel report as `coverage-service-unit`. `service-integration-tests` merges it with the integration shards into `coverage/service-all-merged/` and runs `scripts/check-coverage-floors.mjs --config scripts/coverage-floors-merged.json`: every file under `packages/core-api/src` and `packages/shared` at 80% lines / 80% branches, and job code (bodies, runner, queue, domain events, schedulers, job lock) at 100% / 96%. Both runs are Babel, so the merge is sound.
- **Web:** `poolmaster-unit-tests` writes Vitest's `coverage-final.json` (the `json` reporter) and runs the same script with `--config scripts/coverage-floors-web.json --root clients/poolmaster`: every web file at 80% / 80%.
- **Exceptions:** each file under its floor when the floor came in sits at its number then, rounded down. The check fails when a file improves past its exception (raise it) or reaches the floor (delete it). `rules:check:baseline-ratchet` reads all three floor files and refuses a new exception or a lowered floor unless `scripts/baseline-raises.json` declares it. `--suggest` prints the exceptions a report implies, for introducing a floor.

### Coverage thresholds — current state and roadmap

| Suite | Threshold today | Source of truth |
|---|---|---|
| Backend unit | scoring files 100% / 96% / 100% / 100% each; services, module logic, route handlers, mappers, shared domain and DTOs 90% lines / 80% branches each; the rest 35% / 27% / 24.25% / 36% (stmts / branches / fns / lines) | `tests/jest.config.js` |
| Backend integration | per file, repositories: 90% lines / 80% branches (merged shards) | `scripts/coverage-floors.json` |
| Backend, unit and integration merged | per file, every file 80% lines / 80% branches; job code 100% / 96% (named exceptions only tighten) | `scripts/coverage-floors-merged.json` |
| Backend FAPI | none | — |
| Webapp unit | 94% / 87.5% / 94.5% / 94% (stmts / branches / fns / lines) for the suite, plus 90% lines / 85% branches for each feature folder and `src/lib` folder | `clients/poolmaster/vitest.config.ts` |
| Webapp unit, per file | every file 80% lines / 80% branches (named exceptions only tighten) | `scripts/coverage-floors-web.json` |
| Webapp E2E | N/A | — |

The two suite-level thresholds are intentionally **regression floors**, not targets, and they only ratchet up: when a slice raises measured coverage, the floor may follow to about 3 points under the new measurement, and it is never lowered to let a slice through. The backend one is measured with Babel statement counts, the method it was set against (#302); the web one is V8, the only provider that suite uses. The webapp also has per-folder floors (90% lines, 85% branches for every feature folder and `src/lib` folder, #1478), so one weak feature cannot hide behind strong ones; a change that drops its folder under the floor adds tests, and the floor is never lowered. Vitest's `autoUpdate` stays off: it rewrites the config on every run, which would conflict between parallel PRs. Slice authors should still aim for ≥ 80% statements on touched files.

## File reference

```
.github/workflows/ci.yml             — workflow definition
.github/dependabot.yml               — weekly dependency update PRs
.github/workflows/codeql.yml         — CodeQL code scanning (advanced setup)
.github/codeql/codeql-config.yml     — what CodeQL scans, and the one excluded query
package.json                         — npm script wiring (rules:check chain, api:refresh)
turbo.json                           — the `generate` tasks (the contract output) and what depends on them
.github/actions/contract-output/     — restores the contract output in a CI job, or builds it
scripts/rule-check-utils.mjs         — shared file-walk + reporting helpers
eslint-rules/no-mocked-api.mjs       — gate 1 (migrated from scripts/)
scripts/check-contract-verification.mjs — gate 2b
scripts/check-query-scaling.mjs — gate 2c
eslint-rules/no-disabled-tests.mjs — gate 3 (migrated from scripts/)
eslint-rules/no-bare-ui-controls.mjs — gate 4 (migrated from scripts/)
scripts/check-form-query-mirror.mjs  — gate 5
packages/contract/scripts/generate.mjs — the contract output's build (was gate 6)
scripts/api-diff.mjs                 — `npm run api:diff`, the built spec against the base's
scripts/check-plan-references.mjs    — plan references (warn-only, #147)
scripts/check-flaky-tests.mjs        — known flaky tests list (shape on PRs; tickets and
                                        fix-by dates daily, .github/workflows/flaky-tests.yml)
scripts/check-allow-markers.mjs      — allow markers sit where their rule runs, and waiting ones name
                                        a ticket (shape on PRs; ticket states daily, flaky-tests.yml)
scripts/check-pr-review-triggers.mjs    — review triggers gate (PRs only)
scripts/check-schema-migration-drift.mjs — schema/migration drift gate (#340),
                                          run by the schema-migration-drift job
packages/core-api/scripts/export-openapi.ts — Fastify→OpenAPI export
                                              used by the contract package's generate task
```

Each `.mjs` has a `.sh` shell wrapper alongside it for environments that
cannot invoke `node` directly. The wrappers are interchangeable.

## Related rules

- `rules/architecture-rules.md §2` — contract-first architecture, and *Contract Output Is
  Built, Never Committed*
- `rules/model-change-rules.md` — *Schema And Migration History Must Agree*
  (the basis for the `schema-migration-drift` gate)
- `rules/service-rules.md §10` — pre-commit self-review: what holds each route rule
- `rules/testing-rules.md §1A` — test self-documentation (the basis for the
  traceability gate)
- `rules/testing-rules.md §1B` — forbidden application-code patterns
- `rules/testing-rules.md §1C` — test-disable discipline (the basis for the
  test-disable gate)
- `rules/react-ui-rules.md` §5 *The Shared Layer: Where A Piece Is Described* (the basis for
  the shared-UI-controls gate)
- `rules/react-ui-rules.md` §5 *Server Data Form-State Hazard* (the basis
  for the form/query-mirror gate)
- `rules/react-ui-rules.md §7` — banned test patterns (the basis for the
  no-mocked-API gate)
- `plans/115-rule-enforcement-hardening.md` — full root-cause analysis and
  rationale for the gate rollout. **Deleted in commit `34ce656f`** (PR #3)
  per `workflow-rules.md §0` once epic `pool-master-1y8` closed at 25/25.
  Retrieve via `git show 34ce656f^:plans/115-rule-enforcement-hardening.md`
  if needed.
