---
name: wide-scan
description: A suite of whole-codebase scans that find what one-diff reviews let through — model drift (facts derived, copied or recomputed instead of read from their definitive table), redundancy (logic or computation written more than once that belongs in one shared module), feed fit (facts read from the wrong feed, or derived where no feed states them) and data access (repository methods, writes and time reads against the data-access rules) — each reported as a findings document labelled Model, Logic/API, Feed or Timing, with a fix in the same kind, and no tickets filed. Use only when the owner asks for a wide scan.
user-invocable: true
allowed-tools: [Read, Grep, Glob, Bash, Write]
---

# Wide scans

A review reads one diff. A fact worked out in five places, or a helper written three times,
looks fine in each diff that added a copy. These scans read the whole tree to find them. The
policy is `rules/workflow-rules.md` §1 *Wide scans report; they file nothing*: a scan writes
a findings document, changes no code and files no ticket.

Read-only. Change no code during a scan.

## The scans

Each scan is a file in this folder: what it looks for, the searches that start it, and the
traps. Run the one asked for, or all of them in turn.

| Scan | File | Finds |
|---|---|---|
| Model drift | `model-drift.md` | A fact the model holds (or should) that code derives, copies, recomputes or takes from somewhere other than its definitive table |
| Redundancy | `redundancy.md` | The same logic or computation written in more than one place, which belongs in one shared module |
| Feed fit | `feed-fit.md` | A fact read from a feed endpoint meant for another fact, polled for when it happens once a year, or derived because no feed states it; code that bends the feed's shape to fit the model |
| Data access | `data-access.md` | A repository method asking several questions, a dead input or method, a `findFirst` whose row is up to Postgres, writes split or held across an outside call, a time read the checks could not follow, a read that returns more than its callers use, and a data-access rule with no check |
| Hard-coded rules | the `scan-hard-coded-rules` skill | Per-league facts in constants and branches, name and id-string matching, picking by position |

To add a scan, add a file here with the same three parts (what it finds, Step 1 searches,
traps) and a row to this table. A scan that needs its own sequence, not just searches, can be
its own skill instead, listed here as `scan-hard-coded-rules` is. Scans planned but not yet
written: architecture-pattern drift (layer boundaries, the domain event handler map, the
contract chain) and quality and automation gaps (behaviour no test pins, a rule no gate
checks).

## Step 0 — read what is already known

Before searching, read the schema comments (`packages/core-api/prisma/schema.prisma`: every
model says what it is definitive for, every field where its facts come from, and fields with
a filed refactor say PENDING REFACTOR), the domain module index
(`packages/shared/domain/README.md`), the last report of the same scan, and the open issues
for the area. A finding that is already ticketed is listed under "already ticketed" with the
issue, not raised again.

Then search the decisions log for each subject you are about to report, and read `x-no-screen`
in `packages/contract/generated/openapi.json`: a route that carries it is kept on purpose. A finding the owner
has already decided is reported with that decision as its verdict, never as new
(`rules/workflow-rules.md` §1 *Decisions are written once, where the thing lives, and logged*).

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
  why), or already ticketed.
- **Prevention**, when the finding is a pattern that could recur: the earliest step that would
  make it impossible to write (the model, the API contract, structure, a type, a startup
  refusal, a real-path test), and, if the scan proposes lint, why no earlier step can hold it
  (`rules/architecture-principles.md` §3 *How a rule is enforced*).

## Step 3 — write the report

A markdown document in the project's design folder, named for the scan and the date, with:

1. A header: the commit scanned, the scope and the patterns searched.
2. A summary table: number, finding, kind, verdict.
3. One section per finding, in the Step 2 form.
4. **Already ticketed**: findings that match an open issue, with the issue.
5. **Checked and acceptable**: what was read and left, with the reason, so the next scan does
   not raise it again.
6. **Seen, outside this scan**: anything noticed that belongs to another scan.
7. A count per kind against the last report of the same scan, so the trend shows.

Give the owner the report and the summary table. Do not open issues or change code; the
owner decides which findings become tickets.

## Traps

- **Reporting lines instead of facts.** Five readers of one rollover month is one finding
  with five copies.
- **A shared constant is not a fix.** Gathering copies into one code constant still leaves a
  league's fact in code; its home is a model row (`rules/domain-model-conventions-rules.md`
  §17 *Rules Live In The Model, Not In Code*).
- **Trusting the schema comment over the code.** A comment that says "written only by X"
  while a second writer exists is itself a finding (Logic/API, or the comment is wrong).
- **Mixing kinds.** A finding that needs a second kind to explain it is two findings.
