---
name: wide-scan
description: A suite of whole-codebase scans that find what one-diff reviews let through — model drift (facts derived, copied or recomputed instead of read from their definitive table), redundancy (logic or computation written more than once that belongs in one shared module), feed fit (facts read from the wrong feed, or derived where no feed states them), data access (repository methods, writes and time reads against the data-access rules, what callers read of each answer, joins into another owner's tables, purpose notes) and final facts (a value an owner should save when it makes a thing final, worked out by readers instead) — each reported as a findings document labelled Model, Logic/API, Feed or Timing, with a fix in the same kind and a ticket for every real defect. Use for the repeating whole-codebase pass, or when the owner asks for a wide scan.
user-invocable: true
allowed-tools: [Read, Grep, Glob, Bash, Write]
---

# Wide scans

A review reads one diff. A fact worked out in five places, or a helper written three times,
looks fine in each diff that added a copy. These scans read the whole tree to find them. The
policy is `rules/workflow-rules.md` §1 *Wide scans report, and ticket every real defect*: a
scan writes a findings document, changes no code, and files a ticket for each real defect
after searching for one that exists.

Read-only. Change no code during a scan.

## The scans

Each scan is a file in this folder: what it looks for, the searches that start it, and the
traps. Run the one asked for, or all of them in turn.

| Scan | File | Finds |
|---|---|---|
| Model drift | `model-drift.md` | A fact the model holds (or should) that code derives, copies, recomputes or takes from somewhere other than its definitive table |
| Redundancy | `redundancy.md` | The same logic or computation written in more than one place, which belongs in one shared module |
| Feed fit | `feed-fit.md` | A fact read from a feed endpoint meant for another fact, polled for when it happens once a year, or derived because no feed states it; code that bends the feed's shape to fit the model |
| Data access | `data-access.md` | A repository method asking several questions, a dead input or method, a `findFirst` whose row is up to Postgres, writes split or held across an outside call, a time read the checks could not follow, a call used for something other than its purpose (a relation nobody reads, a list loaded to pick one row), a join into another owner's tables, a missing or wrong purpose note, and a data-access rule with no check |
| Final facts | `final-facts.md` | A value shown of a finished thing (a settled contest, a crowned cup, a closed year, any status with no move out) that its owner did not save when it made the thing final, so a reader works it out |
| Hard-coded rules | the `scan-hard-coded-rules` skill | Per-league facts in constants and branches, name and id-string matching, picking by position |

To add a scan, add a file here with the same three parts (what it finds, Step 1 searches,
traps) and a row to this table. A scan that needs its own sequence, not just searches, can be
its own skill instead, listed here as `scan-hard-coded-rules` is. Scans planned but not yet
written: architecture-pattern drift (layer boundaries, the domain event handler map, the
contract chain) and quality and automation gaps (behaviour no test pins, a rule no gate
checks).

## The repeating pass

The repeating pass is every scan in the table, in the table's order, over the whole codebase,
on the timing the owner set. Read functional faults first: does each owner save what it owns,
is each fact worked out once, is each call used for its purpose. How much a call loads is a
place to look, never a finding.

When one run cannot hold all of them, run them in this order and start the next run where this
one stopped: final facts, data access, model drift, redundancy, hard-coded rules, feed fit. Say
in the report which scans ran and which wait. Never run a part without saying so.

## Step 0 — read what is already known

Before searching, read the schema comments (`packages/core-api/prisma/schema.prisma`: every
model says what it is definitive for, every field where its facts come from, and fields with
a filed refactor say PENDING REFACTOR), the domain module index
(`packages/shared/domain/README.md`), the last report of the same scan, and the open issues
for the area, the closed issues for the area, and the open PRs. A finding that is already
ticketed is listed under "already ticketed" with the issue, one a PR in review fixes is listed
as "in progress" with the PR, and neither is raised again.

Then search the decisions log for each subject you are about to report, and read `x-no-screen`
in `packages/contract/generated/openapi.json`: a route that carries it is kept on purpose. A finding the owner
has already decided, in the log or by closing an issue as kept or not planned, is reported
with that decision as its verdict, never as new (`rules/workflow-rules.md` §1 *Decisions are
written once, where the thing lives, and logged*).

## Step 1 — run the scan's searches

Search `packages/core-api/src`, `packages/shared` (not its `generated` folder) and
`clients/poolmaster/src`, leaving out tests and test helpers, unless the scan file says
otherwise. That is every module, including the ones no recent work has touched (accounts,
sign-in, memberships, invitations, billing, email): code nobody has changed in a while has also
not been reviewed in a while. A search hit is a place to read, not a finding: read every hit in context, and
follow the value to where it is written and every place it is read.

Then do the step no search does: list the concepts, not the code. For each concept the scan
covers, find every place that handles it. Two places is a finding even when neither line
looks wrong.

## Step 2 — write each finding

One issue per finding, of one kind (`rules/workflow-rules.md` §1 *Name the kind of every
question*):

| Kind | The finding says |
|---|---|
| Model | A table, column, key or enum is wrong or missing |
| Logic/API | The model is right; code or a route does the wrong thing with it, or does it twice |
| Feed | The provider does not send a fact the model holds, and code guesses it |
| Timing | The data exists but is filled too late, or in the wrong order, for its reader |

Each finding has:

- **Where**: files and symbols (a path and a function, never a bare line number).
- **What**: the fact or the logic, and each place that has it.
- **How it goes wrong**: a real case (a league, a season, an event), or two copies that
  already disagree. "Could drift" with no case is a low-verdict finding, not a defect.
- **Fix**, in the same kind (`rules/workflow-rules.md` §1 *Name the kind of every
  question*): the one home it moves to, named specifically (the table and column, the shared
  module and function, the API field), and each copy it replaces. A Feed fix is an entry by a
  root admin or a skill, never an inference (`rules/domain-model-conventions-rules.md` §17
  *Real-world facts are fed or entered, never inferred*). A home is never one sport's or
  league's (`rules/workflow-rules.md` §1 *One global solution, never one sport's*).
- **Verdict**: real defect (with its severity and any date it is due by), acceptable (and
  why), already ticketed, in progress, or decided (with the issue, PR or log line).
- **Prevention**, when the finding is a pattern that could recur: the earliest step that would
  make it impossible to write (the model, the API contract, structure, a type, a startup
  refusal, a real-path test), and, if the scan proposes lint, why no earlier step can hold it
  (`rules/architecture-principles.md` §3 *How a rule is enforced*).

## Step 3 — ticket each real defect

For each finding with the verdict real defect, search before filing, and keep the searches:

```bash
REPO=$(gh api repos/{owner}/{repo} --jq .full_name)
gh api -X GET search/issues -f q="repo:$REPO is:issue <the symbol or the fact, in words>" --jq '.items[] | "\(.number) \(.state) \(.state_reason // "") \(.title)"'
gh api -X GET search/issues -f q="repo:$REPO is:pr is:open <the same words>" --jq '.items[] | "\(.number) \(.title)"'
gh api -X GET search/issues -f q="repo:$REPO label:decisions-log <the same words> in:comments" --jq '.items[].number'
```

Search by the symbol's name and again by the fact in plain words; a ticket written before a
rename names the old symbol.

- **An open issue matches**: already ticketed. Add what this run found to it only when it is new.
- **An open PR fixes it**: in progress.
- **A closed issue or a log line decided it**: decided, with that verdict. Never a new ticket.
- **Nothing matches**: file one ticket for the finding, in the Step 2 form, with the label
  `wide-scan` (if the label is missing, create it first, or section 8 of the report comes back
  empty), the commit scanned, and the Readers and tests lines a ticket carries
  (`rules/workflow-rules.md` §1 *A slice ticket is a checklist*). Findings of one cause are one ticket
  that lists every place.
- **The fix needs the owner to choose** (two homes are possible, or the model must change
  shape): no ticket. Write it as a question in the report, one kind, with a recommendation
  (`rules/workflow-rules.md` §1 *Name the kind of every question*).

File nothing for an acceptable or untraced finding.

## Step 4 — write the report

A markdown document in the project's design folder, named for the scan and the date, with:

1. A header: the commit scanned, the scans that ran and the ones that wait, the scope and the
   patterns searched.
2. A summary table: number, finding, kind, verdict, and the ticket, PR or decision.
3. One section per finding, in the Step 2 form, with the searches of Step 3 for each ticket filed.
4. **Questions for the owner**: findings that need a choice.
5. **Already ticketed, in progress and decided**: findings that matched, with what they matched.
6. **Checked and acceptable**: what was read and left, with the reason, so the next scan does
   not raise it again.
7. **Not covered**: what this run did not read, and why.
8. **Earlier scan tickets still open**: the open issues labelled `wide-scan`, oldest first.
   No count is compared with an earlier run.

Give the owner a short report: the summary table, the questions, and what was not covered.

## Traps

- **Reporting lines instead of facts.** Five readers of one rollover month is one finding
  with five copies.
- **A shared constant is not a fix.** Gathering copies into one code constant still leaves a
  league's fact in code; its home is a model row (`rules/domain-model-conventions-rules.md`
  §17 *Rules Live In The Model, Not In Code*).
- **Trusting the schema comment over the code.** A comment that says "written only by X"
  while a second writer exists is itself a finding (Logic/API, or the comment is wrong).
- **Mixing kinds.** A finding that needs a second kind to explain it is two findings.
- **Filing what was decided.** A finding closed as kept comes back every run until the code
  changes. It is reported as decided each time and never filed again.
- **Reading only the API.** The web app narrowing, joining or re-sorting an answer, and a
  script or workflow writing business data without its owner's service, are in scope of every
  run (`model-drift.md`, `redundancy.md`).
- **Treating a script's list as findings.** The scan scripts print places to read. A place
  becomes a finding only after its callers and its purpose are read.
