# Data-access scan

Part of the `wide-scan` suite: run it through that skill, which gives Step 0, the finding
form and the report. This file is what the scan looks for and where to start.

## What it finds

How core-api reads and writes the database, against the decisions listed in
`rules/data-access-rules.md` §1 *The rules and their checks*. The checks there fail the clear
cases at zero on every PR; this scan reads the rest, which only a person reading the whole tree
can judge:

1. **One method, several questions.** A repository method whose production callers send many
   different argument shapes, or whose cases are not refinements of one question
   (`rules/architecture-rules.md` §5 *One function per question*).
2. **Dead inputs and methods.** An optional input, a case or a whole port method that only tests
   send, which the caller check counted as sent because a call passed an object it did not write
   out (`rules/testing-rules.md` §9C *Every case has a production caller.*).
3. **A `findFirst` that uses the row it gets.** With no `orderBy`, which of several matching rows
   answers is up to Postgres. A read by a unique key is already a lint error; an "is there any"
   read is fine.
4. **Writes split or held too long.** A function that writes through several repository methods
   and commits them one by one (`writesCommitOneByOne`, `afterCommit`,
   `keepWhateverTheOutcome`), or that calls out of the process between its writes
   (`rules/architecture-rules.md` §5 *What shares a transaction*).
5. **Time and computed dates.** A `Due:` read whose comparison is not a due moment or a window, or
   a where handed in from another file that compares a time or an event date the due-read check
   could not follow (`rules/domain-model-conventions-rules.md` §17 *The model, not the clock,
   says what happened*).
6. **A call used for something other than its purpose.** Every check on the rules page measures
   what a method takes in. None measures what it returns, so a read with one fixed query that
   loads everything passes them all. For every call, read its callers and what each one uses
   (`rules/architecture-rules.md` §5 *Every data call says what it is for*): callers of one
   call that read different parts of its answer, a relation, joined table or row list that a
   caller loads and never reads, a list loaded to pick or filter one row in code, an answer
   only counted or tested for, and a service loader or screen answer that other code calls.
   Unread columns of the same row are not a finding.
7. **A join into another owner's tables.** An adapter whose `include` or `select` reaches a
   model another module owns, so the owner's named functions are gone around. The types stop a
   caller holding another owner's port; they do not stop this. A `where` on a column of another
   owner's table is allowed. The fix asks the owner by ids and joins in the service.
8. **A missing or wrong purpose note.** A port method, reader, public service method or route
   with no stated purpose, a group of look-alike reads with no `Don't use for:`, and a note
   that names one purpose over callers that use the call for several.
9. **A second way in.** Anything that writes business data without going through its owner's
   service: a script, a job or another module writing the owner's rows
   (`rules/architecture-principles.md` §4 *The target shape*).
10. **A list that carries more than its rows.** A list answering a by-id shape, a list read that
   joins what its schema does not declare, a page that reads a detail per row, and every declared
   load beyond the row: list each `loadedFromElsewhere` entry with its reason or its decision,
   and check each decision is in the decisions log (`rules/architecture-rules.md` §2 *A list
   answers summaries; an id answers the detail*). The lists the *In transition* table of
   `rules/architecture-principles.md` §5 leaves for later are reported as known, not as new.
11. **A rule with no check.** A data-access decision written in a rule, a plan or a review that
   has no row on the rules page, or a row whose `Review holds it` reason a check could now hold.

A finding is a **Logic/API** question unless it shows the model itself is wrong (a missing key
or status a query works around). The fix names the named method, the check or the row it adds.

## Step 1 — searches

Generate the report, then read it top to bottom:

```bash
node scripts/data-access-scan/index.mjs > /tmp/data-access-scan.md
```

It holds, in order: every port method only tests call, and every method with optional inputs
ranked by how many distinct argument shapes production sends (`port-calls.mjs`); every call
whose callers read different parts of its answer, every list a caller picks one row from, and
every answer a caller only counts or tests for (`answer-uses.mjs`; `--show <Name>` prints each
caller of one call and what it reads); port and public service methods with no doc comment, and
look-alike reads with no `Don't use for:` (`purpose-notes.mjs`); every adapter class whose
queries start on more than one owner's tables, and every query whose `include`, `select` or
`_count` follows a relation into another owner's model, with the owners read from the
composition root's owner table (`foreign-joins.mjs`); each
`findFirst` with no `orderBy` (`find-first.mjs`); each service or job function with two or more
repository writes, marked when they commit outside the request's or job's unit of work
(`multi-writes.mjs`); and the `--list` output of the query-case, query-caller and due-read checks.
Each part runs alone too (`node scripts/data-access-scan/<part>.mjs`; `port-calls.mjs --json`
gives every call with its file, caller and argument shape).

Then:

- For each method with three or more distinct production shapes, read its callers and decide
  whether they ask one question.
- For each call near the top of the answer-uses section, run `--show` and read each caller: is
  the call's stated purpose the caller's need, and does the caller use every relation and row
  list it returns? Read the call's doc comment beside its callers; a comment that names one
  purpose over callers with three is item 8.
- Read the foreign-joins section owner by owner. For each relation followed into another
  owner's model, ask what the caller reads of it: a fact the owner has a named function for is
  item 7, and the fix asks the owner by ids. A model the owner table does not name shows as
  "(no owner)"; report it once. Read the queries it could not follow by hand.
- For item 9, list what holds a database client or a writing port outside its owner:
  `rg -n "PrismaClient|\$transaction|\$executeRaw" packages scripts .github -g '!*.test.*' -g '!**/adapters/**'`.
- For item 10, list the declared loads: `rg -n "loadedFromElsewhere|kind: '?(CHILD_JOIN|AGGREGATE|BRANCH)" packages/shared/dto`.
- Read each `Review holds it` and `Pending:` row of the rules page against the code it covers.
- Search for wheres built in one file and passed to a query in another, which the checks read as
  given: `rg -n "where: \w+[,}]" packages/core-api/src/adapters`.

## Step 2 — what reads return

The answer-uses section follows a value five functions deep and stops where it is put in an
object, an array or a return (marked as handed on). Where it stops, two more ways, cheapest
first:

1. **Rename a property and compile.** For a read near the top, rename one relation or row list
   on its return type in `packages/shared`, then run `npx tsc -p packages/shared` and
   `npx tsc --noEmit` in `packages/core-api`. Each error is a caller that reads it; a caller
   with no error loads it unread. Restore the name and rebuild shared. Change the entity's
   type, not the port's return type: helpers that take the whole entity then over-report.
2. **Data loaded against data answered, as a clue only.** On a local stack with the test data loaded
   (the `run-local-stack` skill), record for each request the size of what its statements
   returned beside the size of its answer, and rank routes and jobs by the gap. The recording
   is a local edit to the request's query counter that is thrown away after the scan and
   never committed (`rules/testing-rules.md` §1B *Forbidden Application-Code Patterns*). Say
   in the report which routes and jobs the run did not reach. A large gap is a place to read
   callers; the size is never the finding.

## Traps

- **A many-shaped method is not a defect by itself.** Distinct shapes are a place to read; the
  finding is two questions behind one name, shown by two callers who need different rows.
- **The scan reads production callers through the port.** A call through a concrete class that
  implements no port is not counted; a method with no port shows in the check lists instead.
- **A real defect gets a ticket, after the searches** (`rules/workflow-rules.md` §1 *Wide scans
  report, and ticket every real defect*). The ticket names the new call's question, who it is
  for and its cases, as any new repository method's does.
- **The scripts are tools, not checks.** None is in a gate and none fails on what it finds; do
  not add one to a gate to hold a finding. A rule that can be held is held by a type or
  structure first (`rules/architecture-principles.md` §3 *How a rule is enforced*).
- **An empty owner section is the goal.** Once an owner's tables are behind its named
  functions, no adapter of another owner should reach them; one that does is a finding against
  that hold, not a new allowed place.
