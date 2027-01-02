---
name: release-check
description: The gate set before a push or PR, and what to do when a gate fails. Use before pushing, when CI is red, or when deciding whether a slice is actually done.
user-invocable: true
allowed-tools: [Read, Grep, Glob, Bash]
---

# Gates, and what a failure means

`rules/workflow-rules.md` §3 *Required Local Validation Before Push* is the one gate list.
Run every command on it locally before pushing — CI is a backstop, not the first run, except
for the full integration suite, which only CI runs. The season rows the change can reach run
locally on every push, because for now no pull request plays the season suite in CI: it plays
on `main` after merges (`rules/workflow-rules.md` §6 *The season suite before merge*). After the push, watch CI and fix a red job
yourself (same section, *The thread that pushed owns its PR's CI*). Read
the list there each time rather than from memory or from a copy: this skill used to carry
its own six-command version, and it had silently dropped four of them.

Use `npm run lint` rather than a hand-written `eslint` glob. The glob has changed twice and
a copied one goes stale silently — which is exactly how a rule ends up enforced over fewer
files than anyone believes.

A dirty test database is reset with `npm run db:test:reset` or a `:fresh` script, from an
agent session too. `rules/testing-rules.md` §3 *Required Local Quality Gates* has the rest of what a
DB-backed failure means.

## When a gate fails

**The order matters.** Fix the production behavior first; only then adjust tests.

- **A test fails** → the default assumption is that the code is wrong, not the test. The
  three legitimate conclusions are: the production code has a real defect (fix it), the test
  asserts something the contract does not require (fix the test), or the behavior is not
  exercisable at this layer (move the test). *"Modify production code to make the test
  pass"* is never one of them — `rules/testing-rules.md` §1B *Forbidden Application-Code Patterns*.
- **A rule scanner fails** → read the section it names. The scanner output *is* the routing
  hint.
- **A gate stops in `api:refresh` before its own work starts** → the contract output could not
  be built from the routes. It is built, never committed, and each gate that reads it runs the
  cached build first (`rules/architecture-rules.md` §2 *Contract Output Is Built, Never
  Committed*). Fix the route, DTO or start-up error it reports; there is no generated file to
  commit or to merge.
- **A query-scaling case fails** → the statement count grew between 2 rows and 20: a read
  runs once per row. The failure lists the statements whose count changed; batch that read.
  It is a defect in the route, never a reason to shrink the seed (`rules/testing-rules.md` §9B
  *Query Scaling Tests*).
- **An integration file fails with "queries read a growing table whole, with no index for their filter"** → a
  read the app sends filters or sorts by columns no index leads on. Add the index in a
  migration; an allowance is only for a scan that is right on purpose
  (`rules/model-change-rules.md` *Indexes Follow The Reads And The Foreign Keys*).
- **A functional test fails on the query budget** → the route it names made more queries
  than its limit. Batch the reads the route makes per row. A write route's `queryCeiling` is
  its measured honest cost with a scaling case, never a way past the check —
  `rules/testing-rules.md` §6 *Backend Functional API Tests*.
- **Lint fails** → no warn tier exists, so there is no "I'll fix it later" state. A rule at
  0 findings stays at 0.
- **`poolmaster/no-query-in-loop` fails** → a repository or Prisma call runs once per row.
  Batch it (one `IN` read and a map, `createMany` / `updateMany`, or pass the loaded row
  down) per `rules/review-triggers.md` §5 *Reviewing for performance cost*. Fix
  it: new code adds no allow marker of any word (`rules/workflow-rules.md` §3 *Allow markers*).
  A fix deletes the marker that named its ticket: a marker that covers nothing is an error too.
- **`poolmaster/no-list-lookup` fails** → a screen keeps one row, a count or an id/status/year
  slice of a list query. Use the single-item endpoint, a filter parameter, or a count from the
  server per `rules/react-ui-rules.md` §4 *TanStack Query Rules*. No
  new `poolmaster-allow-list-lookup` marker is added; a read the API cannot answer yet is an API
  change in the same PR.
- **Typecheck passes but ts-jest fails** → the package tsconfigs and the ts-jest config
  resolve types differently, so `turbo typecheck` passing is not proof that the backend
  suite compiles. A cast that looks redundant under one can be load-bearing under the
  other, failing with `TS2589` (excessively deep type instantiation). `packages/shared/dto/`
  carries one such cast with the reason written above it — when a cast has a comment
  explaining why it exists, verify by running the suite before removing it, not by
  re-reading the types.

## "Flake" is a diagnosis, not a default

A re-run is justified when a job died before any test body ran, when it passed on this exact
commit earlier, or, once, when GitHub lost the runner (no log, the step still `in_progress`;
the `fix-broken-ci` skill has the signs). Otherwise a failure is real. Never skip, disable, or quarantine a test
to get green — `rules/testing-rules.md` §1C *Test-Disable Discipline*, which permits no skip at all.

A test that failed and then passed on a re-run of the same commit goes on the known flaky
tests list with its own ticket, in the same turn (`rules/testing-rules.md` §1C *Known flaky
tests are tracked, never skipped*); a test already on it gets the run added to its ticket.

## Done is more than green

A slice is not done because CI passed:

- The GitHub issue is reconciled — closed, deferred with a label, or left open with a
  blocker stated (`rules/workflow-rules.md` §1 *Plans and the Issue Tracker* → Slice Completion Checklist).
- Docs that the change invalidated are updated **in the same PR**, not a follow-up.
- The PR discloses what `rules/review-triggers.md` requires: judgement calls, deviations
  from plan, blast radius, and anything you considered and deliberately did not fix.
