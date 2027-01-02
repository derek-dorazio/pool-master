---
name: plan-an-epic
description: Planning an epic that moves facts into the model — settle each fact's model home, generate the list of code that reads it, write each slice ticket as a checklist (scope, retires, readers, tests), register the retired names, then have the plan reviewed against the code, and re-map owners after every split. Use when writing or revising a plan and its slice tickets, before any review round of the plan.
user-invocable: true
allowed-tools: [Read, Grep, Glob, Bash, Write]
---

# Planning an epic

A plan that moves facts into the model is two lists: each fact with its model home, and every
place in the code that reads the fact today. Plans here have been good at the first and have
skipped the second. Review rounds that read only the plan cannot find a missing reader, so the
second list is built before anyone reviews (`rules/workflow-rules.md` §1 *Grounding a plan in
code before it is reviewed*). The design rules are `rules/domain-model-conventions-rules.md`
§17 *Rules Live In The Model, Not In Code* and `rules/workflow-rules.md` §1 *One global
solution, never one sport's*. The plan is drafted in its issue's working folder (`designs/<issue#>-<short-name>/`) and, once
approved, posted on the epic issue, which is its home (`rules/workflow-rules.md` §1 *Plans live
on the epic issue*); mockups it relies on go in the epic as screenshots.

## Step 1 — the facts and their homes

For each fact the epic touches, write one line: the fact, where it lives today (constant,
registry field, column, helper, web map) and its model home (a column on a definition,
reference rows set by migration, a provider mapping table, a field the API returns). Run the
`scan-hard-coded-rules` skill over the area first, so the list starts from the code rather
than from memory.

## Step 2 — generate the readers

For every name the plan retires, search; do not recall:

```bash
git grep -nw "<name>" -- packages clients/poolmaster tests scripts docs rules .claude \
  ':!**/migrations/**' ':!packages/contract/generated/**'
```

For a fact held under no single name (a year from the clock, a round found by position, a
web helper restating a server rule), use the matching search from `rules/review-triggers.md`
§9 *Reviewing for hard-coded rules*, and read the hits. Do the same for every fact a slice
adds or changes, not only those it retires, on both sides: a new API answer retires no name,
and the web's copy goes by another one (`rules/workflow-rules.md` §1 *Grounding a plan in
code before it is reviewed*). Group the hits by the slice that will
own them. Every hit has exactly one owner, including tests, test builders, the test-data
loader, the browser journeys and docs.

## Step 3 — write each slice ticket as a checklist

Use the sections in `rules/workflow-rules.md` §1 *A slice ticket is a checklist*: Scope (with
the model home for each fact), Retires and Readers (the hits from step 2, pasted, not
summarised, web and server), Facts on a one-sided ticket, Pieces on a ticket that adds or changes a
screen (its four parts for each page: the template; the piece that draws each element, starting
from what `npm run gallery:inventory` prints; the generated operation behind each read and write;
and what is built first, each approved, with its own ticket and merged PR, before the ticket is
ready), Tests (the test types each scope line needs, from the table in `rules/testing-rules.md` §2
*Which tests a change needs*, plus query-count cases and failing tests first for defects), Blocked
by and Done when. A ticket that says only "see the plan, section N" is not written yet.

A scope line that adds or changes a repository method names its question (the method's name),
its cases if its query forks, and which production code sends each case. A method no caller
needs yet is not planned, and a case only a test would send is not a case
(`rules/data-access-rules.md` §1 *The rules and their checks*).

Readers also lists what the slice itself reads: for each piece of data a scope line needs, the
data call it uses and its owner, or the new named call the owner adds, with its question. Open
the call before naming it and check its stated purpose is this need; a call that only happens
to hold the data is not the one (`rules/workflow-rules.md` §1 *A slice ticket is a checklist*).

For a list or a by-id read, that line also names the Summary or Detail the call returns and every
child join behind a list, with the reason the list needs it. Work down the order first: can the
fact wait for a click; if not, can its owner save it on the row when it is written; only then
declare it. **A total or progress over child rows, a grandchild, or a second branch of the
graph goes to the owner, with its justification, before step 5**; a plan that reaches its
reviewers with one undecided is not ready (`rules/architecture-rules.md` §2 *A list answers
summaries; an id answers the detail*). The count of a list is not one to ask for: the page that
lists the rows prints it (same file, §5 *Every data call says what it is for*).

A scope line that adds a lint rule, a check script or a guard first takes the earliest step
that can hold the rule instead (the model, the API contract, structure, a type, a startup
refusal, a real-path test), and says why each earlier one cannot; it is cross-cutting, so it
waits for the architecture review's go (`rules/architecture-principles.md` §3 *How a rule is
enforced*; `rules/workflow-rules.md` §2 *Architecture review before a cross-cutting change*).

## Step 4 — register the retired names

Add each retired name to its owner ticket's own file, `scripts/retired-names/<ticket number>.json`
(make the file if the ticket has none), with its epic and owner ticket under
`$owners` (`"epic #E: #T: <its model home>"`) and `null` for its count, then run `node scripts/check-retired-names.mjs --update`,
which measures the count and writes it. Check it against the count from step 2. Do not add to the old single file,
`scripts/retired-names.json`, and do not declare the new name in `scripts/baseline-raises.json`: the ticket's file in the
diff is the declaration the reviewer sees. The registry is a countdown of work an open
ticket owns, deleted when the epic closes, not an exception list
(`rules/workflow-rules.md` §1 *Grounding a plan in code before it is reviewed*). From then on `rules:check:retired-names` stops new
readers appearing while the slices are built; closing the epic removes its entries
(`rules/workflow-rules.md` §1 *When an epic closes*). A new field or export in the sport registry is
never part of a plan: the registry is frozen (`rules/architecture-rules.md` §4 *Sport
extension*).

## Step 5 — review the plan against the code

Brief each reviewer with the plan, the tickets and the reader lists, and ask them to check the
lists against the code: a reader the list missed, a fact with no home, a hit with no owner or
two. A review that cites no code has not done the job; send it back. A missed reader, an unowned line or a
fact with no home is shown by its code reference. A claim that a settled decision cannot
express a real case is traced first (`rules/workflow-rules.md` §1 *Raising
a gap in a settled plan or model*); an untraced one is
traced or withdrawn before anyone weighs its fix. Every question for the owner names its
kind (Model, Logic/API, Feed or Timing), holds one issue, and is fixed within its kind
(`rules/workflow-rules.md` §1 *Name the kind of every question*). Before any question goes
to the owner, the plan's author and each reviewer search the decision record and say what
they searched; one the record already answers goes into the plan with its source instead
(same section, *Search the decision record before asking*). Check each new
Season-scoped table's references, each new composite key's missing-level line, and each
admin entry's choice list against
`rules/review-triggers.md` §9 items 11 and 12. Reviewers write their
findings as proposed edits to the ticket bodies.

## Step 6 — fold, then re-map

Fold every agreed review finding into the ticket body. A comment that overrides the body is
the line an implementer misses. After any split or merge of tickets, run one pass that maps
every plan line and every reader hit to exactly one ticket, and fix the ones with none or
two.

## Traps

- **Naming the symbol, not its readers.** "The round-name arrays go in slice 9" leaves the six
  files that index them for the implementer to find. Paste the hits.
- **"Slices 7 and 8 delete X."** Two owners is no owner. Name one.
- **"The list returns the contest."** That names no shape, so the builder returns the whole
  object and every list page loads the graph behind it. Write `ContestSummaryDto`, and what it
  leaves out.
- **Splitting after review.** A split moves lines; the re-map in step 6 is what proves none
  fell out.
- **Tests as an afterthought.** A scope line with no named layer ships proven only by
  coverage floors, which cannot tell a query count or a journey from a covered line.
