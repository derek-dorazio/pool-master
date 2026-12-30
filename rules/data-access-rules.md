# PoolMaster — Data-Access Rules

How core-api reads and writes the database: one line per decision, where it is stated, and what
holds it. This page is an index. It restates nothing: each rule is stated once, in the section the
**Stated in** column cites, and that text wins if this summary ever disagrees.

Why the page exists: every data-access defect the 12-09 repository scan found broke a rule that was
already written down in prose with no check, slipped past a check with a blind spot, or took
Prisma's easy default (`undefined` means "no filter", `findFirst` on a key). A rule nobody checks
drifts. So every row names what fails when the rule is broken.

## 1. The rules and their checks

The **Check** column names at least one of:

- a script or test file (`scripts/…`, `tests/…`) that fails when the rule is broken;
- an ESLint rule (`poolmaster/<name>`, registered in `eslint-rules/index.mjs`);
- an npm script (`npm run <script>`);
- `Review holds it, because <reason>`, where no check can see the rule;
- `Pending: #<issue> <what>`, a check a ticket is building. The row stays until the ticket lands
  and the check takes its place.

`npm run rules:check:data-access-rules` (`scripts/check-data-access-rules.mjs`) fails a row with
none of these, a file, lint rule or npm script that does not exist, and a **Stated in** citation
whose file, `§` number or section name does not resolve. It lists the pending rows.

### Queries

| Rule | Stated in | Check |
|---|---|---|
| One repository method answers one question; a method that serves different callers' questions splits into named methods | `rules/architecture-rules.md` §5 *One function per question* | `npm run rules:check:query-cases`; Review holds it, because whether two cases are one question or two is a judgement the check cannot make |
| A data call states its purpose, and carries `Don't use for:` where another call could be confused with it | `rules/architecture-rules.md` §5 *Every data call says what it is for* | Review holds it, because whether a sentence states a purpose, and which call is a near neighbour, are judgements; the lens asks it of every data call a diff adds or changes (`rules/review-triggers.md` §11) |
| A caller uses a call for its stated purpose and reads everything it returns; a "no" to either blocks the merge | `rules/architecture-rules.md` §5 *Every data call says what it is for* | Review holds it, because no check can see what a caller needed; the return type holds it wherever a read's depth has its own type (a caller cannot read what its type does not carry) |
| A game's score is read only by what shows or settles a score, for one event, match, round, slot or the Games a row names; every other question about an event's games is asked of a read that carries none (#3964) | `rules/architecture-rules.md` §5 *One function per question* | The type: a score helper compiles only for `SportEventRoundMatchResults`, which only the results reads answer with (`tests/unit/core-api/event-games-reader.test.ts`) |
| A list answers Summary rows and a by-id read the Detail that extends them; a Summary holds no undeclared child list, optional field or nested object, and an envelope one list | `rules/architecture-rules.md` §2 *A list answers summaries; an id answers the detail* | `npm run typecheck` in a route file on the typed route declaration: the schema builders (`packages/shared/dto/summary-detail.ts`) refuse each, and a `list…` route takes only a `listResponse` envelope (`tests/unit/shared/summary-detail.test.ts`, `tests/unit/core-api/typed-routes.test.ts`). A route file not yet on that declaration, and a field put in the wrong member: Review holds it, because the older declaration still compiles until its last file moves and no type can tell which member a field belongs in (`rules/review-triggers.md` §11) |
| A list's read loads the row and its 1:1 names; a child join has a written reason; an aggregate, a grandchild or a second branch has the owner's decision | `rules/architecture-rules.md` §2 *A list answers summaries; an id answers the detail* | Review holds it, because no type can tell an approved entry from an unapproved one, or see a join the schema does not declare; the reviewer reads each against the query and the decisions log (`rules/review-triggers.md` §11) |
| A list page reads its list once, and a row's detail when the row is opened | `rules/react-ui-rules.md` §4 *A list page reads its list once* | Review holds it, because a detail read inside a row component looks like any other read (`rules/review-triggers.md` §11) |
| The count of a list is printed by the page that lists it: none saved for display, no list loaded only to be counted, no count route | `rules/architecture-rules.md` §5 *Every data call says what it is for* | Review holds it, because whether a number is for a screen, a rule or a saved result is a judgement (`rules/review-triggers.md` §11) |
| A replaced catch-all is deleted with its last caller and gains none meanwhile | `rules/architecture-rules.md` §5 *Every data call says what it is for* | `npm run rules:check:query-callers` (a public class method with no production caller fails) and `npm run rules:check:dead-exports` (an exported function nothing uses fails) once it has no caller; Review holds the "gains none" until then, because a new caller compiles |
| If every call site passes the selector as a fixed value, the selector is choosing between features, and the method is two methods; a write with a scope option splits by the same test | `rules/architecture-rules.md` §5 *One function per question* | Review holds it, because it asks what each caller passes; `node scripts/check-query-cases.mjs --list` prints the forked methods to ask it of |
| At most two optional selectors per query method (R1) | `rules/architecture-rules.md` §5 *One function per question* | `npm run rules:check:query-cases` |
| Forks are visible: no fork inside a where-builder helper | `rules/architecture-rules.md` §5 *One function per question* | `npm run rules:check:query-cases` |
| No value that may be undefined in a query | `rules/architecture-rules.md` §5 *One function per question* | `npm run rules:check:query-cases`; `tests/unit/core-api/prisma-strict-undefined.test.ts` (Prisma's `strictUndefinedChecks` stays on) |
| A read by a unique key is a `findUnique` | `rules/architecture-rules.md` §5 *One function per question* | `poolmaster/no-find-first-by-unique-key` |
| A forked query names each case, and a repository test names each case | `rules/testing-rules.md` §9C *Name each case of a query.* | `npm run rules:check:query-cases` |
| Every query call runs in a repository test | `rules/testing-rules.md` §9C *Every query call runs in a repository test.* | `scripts/check-query-call-sites.mjs` (CI `service-integration-tests`; locally `npm run queries:check`) |
| Every case and every route query parameter has a production caller (R2) | `rules/testing-rules.md` §9C *Every case has a production caller.* | `npm run rules:check:query-callers` |
| Every job payload case and enum value is queued by production code | `rules/testing-rules.md` §9C *Every case has a production caller.* | `npm run rules:check:job-cases` |
| Every public method of a core-api class has a production caller | `rules/testing-rules.md` §9C *Every case has a production caller.* | `npm run rules:check:query-callers` |
| A query compares a time only in a `Due:` read, and never compares a computed event date (R3) | `rules/domain-model-conventions-rules.md` §17 *The model, not the clock, says what happened* | `npm run rules:check:due-reads` |
| Entries and picks close at the lock time Poolmaster owns, never at the feed's start or status | `rules/domain-model-concepts.md` §4 *lock a contest* | `tests/integration/core-api/contest-cutoff-agreement.integration.ts`; Review holds it, because code that reads a Game's start in place of its `locksAt` looks like any other read |
| A list GET's statement count does not grow with its rows | `rules/testing-rules.md` §9B *Query Scaling Tests* | `npm run rules:check:query-scaling` |
| No query per loop row where one batched read would do | `rules/review-triggers.md` §5 *Reviewing for performance cost* | `poolmaster/no-query-in-loop` |
| An index serves every read and every foreign key | `rules/model-change-rules.md` *Indexes Follow The Reads And The Foreign Keys* | `tests/integration/index-check.ts` |
| No raw SQL outside the lock code | `rules/service-rules.md` §5 *Prisma and Persistence* | The adapter's client type (`RepositoryClient`): a raw statement in an adapter does not compile; `tests/unit/core-api/repository-client.test.ts` |

### Writes

| Rule | Stated in | Check |
|---|---|---|
| One named port method per change; no `Partial<Entity>` update and no method named `update` or `patch` | `rules/architecture-rules.md` §5 *One function per question* | `poolmaster/no-catch-all-updates` |
| A lifecycle status has one transition table, one `moveStatus` port method and one adapter file that writes the model (#3223: every write of it, other columns and nested writes included) | `rules/architecture-rules.md` §5 *One function per question* | The move type derived from the table (compile error); `poolmaster/guarded-status-writes` for the owner file |
| A status with no table yet moves only through a write guarded by the status it moves from | `rules/architecture-rules.md` §5 *One function per question* | `poolmaster/guarded-status-writes` |
| A filtered write has a `[leaves-others]` test | `rules/testing-rules.md` §9C *A filtered write leaves other rows alone.* | `npm run rules:check:query-cases` |
| Every write route and every job is one unit of work; a write outside one throws | `rules/architecture-rules.md` §5 *What shares a transaction* | The app's client refuses a write with no unit open (`WriteOutsideUnitOfWorkError`, code `WRITE_OUTSIDE_UNIT_OF_WORK`); `tests/integration/core-api/unit-of-work.integration.ts`, and `tests/integration/core-api/route-table.integration.ts`, whose holder cases call every GET and fail one that answers that code |
| Nothing leaves the process inside a unit of work | `rules/architecture-rules.md` §5 *What shares a transaction* | Each adapter that leaves the process wraps its one transport call in `leavingTheProcess` (`core/outbound.ts`), which throws `OUTBOUND_CALL_IN_UNIT_OF_WORK` inside a unit; each adapter's unit test, `tests/integration/core-api/unit-of-work.integration.ts` (jobs, `afterCommit`), and the season suite over the real BALLDONTLIE adapter. Review holds that a new outbound adapter wraps its call (`rules/review-triggers.md` §11) |
| A value with more than one writer is written under a row lock taken before the read, a guarded write, or one owner writer | `rules/architecture-rules.md` §5 *What shares a transaction* | Review holds it, because no check can see that two code paths write one value; the two-connection test of `rules/testing-rules.md` §3 *Two writers of one value* proves each case |
| Row locks are taken in the one order `rules/architecture-rules.md` §5 *What shares a transaction* gives (two of one kind in id order), a team's seats and its status take the team's row lock in the adapter that writes them, and a league membership's writers take the league's membership lock in theirs | `rules/architecture-rules.md` §5 *What shares a transaction* | `tests/integration/core-api/squad-delete.integration.ts` (a team delete takes the team's row before any contest row) the seat writer wait tests in `tests/integration/core-api/prisma-squad-membership-repository.integration.ts`, and the membership writer wait tests in `tests/integration/core-api/prisma-league-membership-repository.integration.ts`; Review holds the rest, because no check can see the order two code paths take their locks in |
| A delete takes nothing a person entered and no history: such relations are `Restrict`, never `Cascade` or `SetNull`, and a writer that deletes and re-inserts keeps the rows something is keyed to | `rules/model-change-rules.md` *What A Delete Takes With It* | Review holds it, because whether a row is a person's entry or history is a judgement; the database refuses the delete where the relation is `Restrict` |
| A job a migration queues parses with its type's payload schema, and its type is one the runner has | `rules/model-change-rules.md` *Migration Rules For Backend Model Cleanup* | `tests/integration/core-api/migration-queued-jobs.integration.ts`, for the rows a migration queues on a fresh database; rows queued from data only a lived-in database holds, review (the PR says how they are handled) |
| "Now" comes from the injected clock, read once per job | `rules/architecture-rules.md` §5 *One clock* | `poolmaster/one-clock` |

### Layers and doubles

| Rule | Stated in | Check |
|---|---|---|
| Prisma is used only in repository adapters | `rules/architecture-rules.md` §5 *The service, layer by layer* | `npm run lint`: the `eslint.config.js` block for `modules/` and `plugins/` refuses `@prisma/client` (types included), the adapters and the composition root (`no-restricted-imports`, `import-x/no-restricted-paths`), with no exceptions |
| One owner loads each kind of data: an adapter queries only its owner's tables, and nothing outside the owner's builder holds its adapters | `rules/architecture-rules.md` §5 *The service, layer by layer* | `npm run typecheck`: the adapter's client type (`ClientFor`, `packages/core-api/src/composition/model-owners.ts`) has no delegate for another owner's model and refuses a nested write into one (`tests/unit/core-api/repository-client.test.ts`), `ModelOwners` does not compile with a model missing, and `buildOwners` (`packages/core-api/src/composition/owners.ts`) is the one place that builds an adapter. A nested `select`, `include` or `_count` or a relation call (`findUnique(…).relation()`) into another owner's table: Review holds it, because Prisma's argument and result types allow each from an owned model |
| A service is handed only the part of an owner's reader or writer its question needs (usually a `Pick` of the methods it calls), never a port wider than that | `rules/architecture-rules.md` §5 *The service, layer by layer* | Review holds it, because TypeScript's types are structural: a dependency declared as the whole port compiles. The reviewer reads each dependency a diff adds or widens against the calls the file makes (`rules/review-triggers.md` §11) |
| Contest code never writes a template's rows, and template code never writes a contest's | `rules/architecture-rules.md` §5 *The service, layer by layer* | `npm run typecheck`: `ContestClient` and `TemplateClient` (`packages/core-api/src/composition/model-owners.ts`) have no delegate for the other's tables or for the shared rules and scoring tables (`tests/unit/core-api/repository-client.test.ts`). The database: a key that includes the row's kind refuses a shared row (`tests/integration/core-api/contest-rules-tables.integration.ts`) |
| An in-memory fake passes the contract suite its Prisma adapter passes | `rules/testing-rules.md` §2 *In-memory fakes* | `npm run rules:check:fake-contracts` |

## 2. Adding a decision

A new data-access decision gets its statement in the section that owns its layer, a row here
citing it, and its check in the same PR. A rule that no check can hold says why in its row
(`Review holds it, because …`); the review lens (`rules/review-triggers.md` §11 *Reviewing data
access*) reads those rows. A ticket that will build the check is a `Pending:` row until it lands.
