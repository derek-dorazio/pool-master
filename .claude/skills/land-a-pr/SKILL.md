---
name: land-a-pr
description: Merging an approved, green PoolMaster pull request safely — trial-merge main, settle generated files and migration timestamps, re-run the gates main's merge could break, squash-merge with the right closing keywords, close out the issue, and restart the branch from main. Use when a PR has its approval and the go to merge.
user-invocable: true
allowed-tools: [Read, Grep, Glob, Edit, Bash]
---

# Landing a pull request

A PR that was green when it was reviewed can still break main: main has moved since, and two
green branches can be red together. Most red main runs here came from a merge, not from a
PR's own diff. This skill is the merge, done so that main stays green. The merge policy itself
is `rules/workflow-rules.md` §6 *Branching, Review, and Merge Cadence*; read *Slice closeout
protocol* and *Slices in a series* there.

A ticket PR into a UI batch branch skips this skill: once approved it squash-merges into the
batch straight away. A batch lands on main as the landing thread's own branch, cut from the
batch and merged with main, and that PR is landed with this skill. Both are in
`rules/workflow-rules.md` §6 *UI batch branches*.

## Step 0 — the go

Merge only with the approval and the go to merge the project's process gives
(`rules/workflow-rules.md` §6: the agent does not merge on its own initiative), and with CI
green on the PR's latest commit. A push after the approval needs CI green again; a push that
changed code needs the reviewer to look again.

## Step 1 — trial-merge main

Fetch main and merge it into the PR's branch locally. Then, before anything is pushed:

- **Generated files** (`packages/contract/generated/`,
  `packages/mock-contest-feed-provider/generated/`) are built, never committed, so they cannot
  conflict. A branch cut before that change meets one modify/delete conflict on them: resolve it
  by deleting them (`git rm -r --cached --ignore-unmatch packages/contract/generated
  packages/mock-contest-feed-provider/generated`), and add nothing back.
- **Migrations**: every migration this branch adds must sort after main's latest, and share no
  timestamp with any other. Rename only the branch's own, unapplied migration, never one main
  has shipped (`npm run rules:check:migration-timestamps`, after fetching main).
- **Retired names and the frozen registry** (`scripts/retired-names.json` and the per-ticket files in
  `scripts/retired-names/`, `scripts/sport-registry-frozen.json`): never hand-merge the counts. A ticket's own
  file rarely conflicts, since no other ticket edits it, and it is the branch's own: keep it as the branch has
  it. For the two shared files (`scripts/retired-names.json` and `scripts/sport-registry-frozen.json`) take main's copy, then run
  `node scripts/check-retired-names.mjs --update` and `node scripts/check-sport-registry-frozen.mjs
  --update` on the merged tree; both only lower or remove entries, so a count still above main's
  means the branch added a reader (`rules/review-triggers.md` §10).
- **Code conflicts**: resolve them for both sides' intent. A resolution that changed code is
  new code nobody reviewed: say so to the reviewer before merging.

## Step 2 — re-run what main's merge can break

On the merged tree, at least `npm run lint`, `npm run typecheck`, `npm run
rules:check`, `npm run api:validate` and `npm run typecheck:tests`; if main brought a migration or
changed code the branch touches, the whole gate set (`rules/workflow-rules.md` §3 *Required
Local Validation Before Push*). Lint reads the whole program, so a rule can fail on the merge
while passing on both sides. If the merge changed anything, push it and wait for CI.

## Step 2b — the season suite on the head that merges

**For now this step is skipped.** No pull request plays the season rows: `season-suite` reports
green on every head by itself, and main plays the rows once for every three backend merges
(`rules/workflow-rules.md` §6 *The season suite before merge*, its first point). Before you
squash, look for an open "Scheduled run failing: Full-season suite" issue. If there is one, main's
season run is red: do not merge API work on top of it unless your PR is the fix. The rest of this
step is how it works when the rows play on pull requests again.

A push to a PR starts no season run, so its head has no `season-suite` check and the merge waits
for it (`rules/workflow-rules.md` §6 *The season suite before merge*). Once the approval is in and
the head is green, do this once:

1. Step 1's local trial merge with current main and its checks. That's the one case where a push
   comes before the toggle: if the trial conflicts, or main has since changed a generated file, a
   migration number or anything else the trial's checks fail on, push main into the branch, let all
   of CI run on the new head, then do step 3. Otherwise don't push, because a push restarts all of
   CI.
2. If a season run is already green on the exact head being merged, skip to step 4. For now the
   rows do not play when a PR opens, so that is a head whose change touches nothing the suite
   covers, or one already toggled. Check
   it by SHA: `season-suite` on the PR's current head SHA came from that run and passed. "Nothing
   meaningful changed since" doesn't count.
3. Otherwise convert the PR to a draft, then mark it ready for review. Marking it ready is the
   pre-merge season run, an ordinary pull_request run. It checks out the PR's test merge, which
   GitHub computed at the head's last push. So it plays the PR merged with main as of that push,
   the same main the head's other required checks ran against, not main as it stands now. GitHub
   doesn't recompute a PR's test merge when main moves. Step 1's trial merge covers the gap, and so
   does the scheduled season run on main:

   ```sh
   gh api -X POST repos/derek-dorazio/pool-master/pulls/<n>/ccr/convert_to_draft
   gh api -X POST repos/derek-dorazio/pool-master/pulls/<n>/ccr/ready_for_review
   ```

   Wait for `season-suite` on that head. Check that every `season / season-rows (i/N)` job ran
   and passed, because a run whose plan listed no shard would prove nothing. If rows fail, look
   first for an open "Scheduled run failing: Full-season suite" issue: main's own season run may
   be red, and then the fault is not this PR's.
4. Squash (Step 3). A push after step 3 leaves the new head with no `season-suite`, so the toggle
   is done again.

Do not dispatch `season-gate.yml` by hand for this. A dispatched run's `season-suite` check does
not clear `protect-main`.

## Step 3 — squash-merge

- **The title** is the PR's title with its number in parentheses, as `git log` on main reads.
- **The body** keeps a closing keyword for each slice issue the PR finishes, and none for an
  epic: a closing keyword in the squash message closes whatever it names, an epic with open
  children included. Name an epic with "Part of" instead.
- **Two merges close together are fine, three are not** (*Slices in a series*): before merging,
  check how many merges main's current run already holds.

## Step 4 — close out

1. Add the closing comment to each issue the merge closed: what shipped, and anything
   deliberately left out with its follow-up issue (`rules/workflow-rules.md` §2 *Slice
   Completion Checklist (Required Before Marking Done)*).
2. Watch main's run that the merge started. A red one is yours until shown otherwise (the
   `fix-broken-ci` skill).
3. The remote branch is deleted on merge. The next piece of work on the same branch name
   starts from main again; never add commits on top of a merged branch's history. A ticket
   for an open UI batch starts from the batch instead: `git checkout -B <branch>
   origin/ui-batch/<n>`.

## Where this goes wrong

- **Merging the green PR without the trial merge.** Two branches each adding a migration with
  the same timestamp, or each changing what a route answers, are green alone and red together.
- **"Closes" for the epic.** The epic closes with work still open under it.
- **Reusing a merged branch.** Its next PR carries history that is already on main.
