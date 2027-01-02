# PoolMaster — Review Triggers

Every PR body carries a **Review triggers** section under `<!-- review:triggers -->`. It
names what this slice touched that warrants a closer read than a file list gives.

This file covers both halves of that: **§1–§4 are what an author discloses**, and **§5–§11
are what a reviewer looks for** on the axes where a repo-specific checklist beats general
judgement. None of them is a separate pass with its own vote — each is a lens applied during
the ordinary review, used when the diff has that surface and skipped when it does not.
Skipping is the common case and is not a gap — except for §9, which applies to every diff
that touches production source, §10, which applies to every PR that implements a ticket, and
§11 item 1, which applies to every diff that adds or changes a data call.

This exists because the repo owner reviews at file-list-and-changeset resolution. That
altitude reliably catches scope creep, unexpected files, and structurally wrong changes. It
is less likely to catch a subtle problem *inside* a hunk that reads plausibly. Triggers
point at those.

The implementer declares them. It knows *why* it made each change; a reviewer has to infer
intent from the diff.

---

## 1. The dividing line: mechanical stays a scanner

**Do not list anything a scanner already catches.** Self-reporting it is strictly weaker —
an agent attesting "I added no fake data" is the same context that would have added it.

Already enforced mechanically, and therefore **not** triggers:

| Concern | Enforced by |
|---|---|
| Fake/mock data in application code | `poolmaster/no-mocked-api` (ESLint) |
| Skipped or disabled tests | `poolmaster/no-disabled-tests` (ESLint) |
| Env-var fallbacks | `poolmaster/no-env-fallbacks` (ESLint) |
| A gate sending its refusal without awaiting it | `poolmaster/no-unawaited-send-error` (ESLint) |
| A repository or Prisma call per loop iteration or `.map` row in the backend | `poolmaster/no-query-in-loop` (ESLint) |
| A follow-up job or board rebuild queued by the writer instead of a domain event handler | the type: a service is given `JobRequests` at most (builds, never queues); only the composition root hands `JobStarter` to sweeps, admin and webhook routes and the runner (#3152) |
| A background job request with no dedupe key | the type: `BackgroundJobOptions.dedupeKey` is required, and `null` (each request runs) carries its reason at the call |
| A job payload with an optional field, a flag, a copied fact or feed data | the type: `PayloadShapesHeld` in `background-job-payloads.ts` (#3416) |
| A screen keeping one row, a count or an id/status/year slice of a list query | `poolmaster/no-list-lookup` (ESLint) |
| Direct `fetch`/`axios` in the webapp | `no-restricted-globals` / `no-restricted-imports` in `eslint.config.js` |
| Frontend types duplicating generated ones | `poolmaster/no-parallel-api-types` (ESLint) |
| Inline theme styles, bare controls | the corresponding `poolmaster/*` ESLint rules |
| A list route with no query-scaling test (statements counted for 2 rows and 20) | `rules:check:query-scaling` |
| An app query on a growing table that no index can serve | the integration run's index check (`rules/model-change-rules.md` *Indexes Follow The Reads And The Foreign Keys*) |
| A route running more than 26 queries per request | the functional suite's query budget check (`rules/testing-rules.md` §6 *Backend Functional API Tests*) |
| A new use of a name a plan retired (the registry's round labels, `eventSeries`, `IngestionFeedType`…) | `rules:check:retired-names` (`scripts/retired-names/`, and the old `scripts/retired-names.json`) |
| A new field or export in the frozen sport registry | `rules:check:sport-registry-frozen` |
| A year worked out from a date (`getFullYear`, `getUTCFullYear`), or a `Record`/`Map` keyed by sport, league or Season holding facts (a whole `Record<Sport, …>` passes: the compiler asks it for every sport) | `poolmaster/no-clock-year-or-league-tables` (ESLint, no list; a marker never excuses a table) |
| A web import of anything but the contract (`@poolmaster/shared*`, `@poolmaster/core-api*`, an undeclared package, or a relative path into another package), or a contract import of the shared package, the API or a path outside the contract | `no-restricted-imports`, `import-x/no-extraneous-dependencies` and `import-x/no-relative-packages` (ESLint, no list, no exception) |
| A contract enum value written as a string in a web comparison, `case` label or literal type | `poolmaster/no-enum-string-literals` (ESLint, no list) |
| A web interface or object type copying a generated hey-api type under another name | `poolmaster/no-dto-shaped-local-types` (ESLint; its list only shrinks and takes no new entry) |
| An enum of the web app's own, declared or as a `const` object of codes | `poolmaster/no-local-enums` (ESLint; its list only shrinks and takes no new entry) |
| An export nothing else uses, or one only tests, stories or fixtures use (a test-only path in production source) | `rules:check:dead-exports` (`scripts/dead-exports.json`; no allow marker: a test reaches module state through a fresh module per case) |
| A round, slot, phase, event, game, match, side, season, region or field row picked by a literal index, `.at(n)` or `length - 1` | `poolmaster/no-positional-pick` (ESLint, no list) |
| A `Json` column, or a feed key (`externalId`, `provider…Id`, `providerCode`) outside a `…ProviderMapping` table, in the Prisma schema | `rules:check:schema-shapes` (its list takes a new entry only by an architecture ruling, for a provider's own payload or an envelope read through one codec: `model-change-rules.md` §1 *Persistence and Domain*) |
| A model with no `Definitive for:` line, a field with no `Source: … Write: ….` line, or a field changed while its comment was not | `rules:check:schema-docs` (no list: every missing line fails) |
| A repository port taking `Partial<Entity>` (or `Partial<Omit<Entity, …>>`), or a port method named `update` or `patch`, instead of a named method per change | `poolmaster/no-catch-all-updates` (ESLint, no baseline) |
| A write of a model whose status has a transition table (any column, a create or a nested write), outside its owner's adapter file; a status column with no table | `poolmaster/guarded-status-writes` (ESLint, no baseline, no marker). It does not read the data: any write call on a tabled delegate outside the owner's file is refused, and the owner's column writers take `WithoutStatus<…>` data (or, for an any-to-any status, the status with the other columns). The lint run stops when a status column of the schema has no table and owner |
| A data-access rule on `rules/data-access-rules.md` that names no check, or a check that no longer exists | `rules:check:data-access-rules` |
| A Prisma `where` on `name` (plain or `equals`), or a `find`/`filter`/`some` callback or `a.name === b.name` comparing names or labels, without a `poolmaster-allow-name-match` reason | `poolmaster/no-name-match` (ESLint, no list) |

Triggers cover only what needs **judgement** — things no scanner can infer and a file list
does not reveal.

---

## 2. The trigger list

State the trigger and one line of context. If none apply, write `None.`

### Authorization and data exposure

- A new or changed **mutating route** whose authority guard is not obvious from the diff —
  or that deliberately has none.
- A change to **auth or session middleware**, token issuance, or validation.
- A change to a **role or permission boundary**, including anything that widens what a
  commissioner or member can reach.
- A change that could cross the **league-isolation boundary** — a query, filter, or route
  where one league's data could become reachable from another.
- A response shape that newly exposes a field which was previously internal.

### Data safety

- A **migration that cannot be rolled back** without data loss. Also requires the
  blast-radius disclosure in `workflow-rules.md` §6.
- A **backfill or one-time data operation** against production-shaped data.
- A change to the **provider registry** or to how a provider is selected or configured — a
  misconfiguration here can silently leave an environment syncing nothing, or from the wrong
  feed.
- A **status write inside an owner file**, whose data the status-write lint does not read. The
  reviewer checks it is a declared move of the table, guarded on the statuses it moves from
  (`architecture-rules.md` §5 *One function per question*), that no port input but `moveStatus`
  carries the column (an any-to-any status's column writers aside), and that no file but the
  owner's writes the model, a nested write under another model's `create` included.

### Performance

- A query that runs **per row** where a batch or `include` was available.
- A **new query shape** whose index support is unverified.
- A list or detail **payload that grew** materially, or a list endpoint with no upper bound
  on what it returns.
- **Blocking work on a request path** — file, network, or crypto operations in a handler.
- A change to **polling or refetch intervals**, or to cache invalidation behavior.
- A **new runtime dependency**, with a line on why an existing primitive did not suffice.
- A **new or raised `queryCeiling`** on a write route (`testing-rules.md` §6, the query budget),
  with what the queries over the budget buy and its 2-against-20 scaling case.

### Process

- A **defect-fix slice** where the failing test was not written and observed to fail first.
  That is a question the implementer knows the answer to and a reviewer can only infer.
- A slice that **deviates from its plan** or widens beyond its stated scope.
- Something the implementer **considered and deliberately did not fix**, with why.
- A **name match, id-string parse, positional lookup or per-league constant** the slice adds
  or keeps, with why the model could not carry it (usually: a provider gives nothing better,
  and the string is mapped as data). See `domain-model-conventions-rules.md` §17 *Rules
  Live In The Model, Not In Code*.

---

## 3. Calibration is the whole design

**A trigger that fires on most PRs is noise, and noise is worse than nothing** — it trains
the reader to skim a section that looks like coverage.

So triggers are phrased as **conditions, not surfaces**:

- ❌ "Adds a mutating route" — a surface. Fires constantly.
- ✅ "Adds a mutating route whose authority guard is not obvious from the diff" — a
  condition. Should be rare.

**Maintenance rule:** any trigger observed firing on a majority of PRs gets narrowed or
removed. This is standing, not a one-time calibration pass. A trigger list that only grows
is one that stops being read.

---

## 4. What this check actually guarantees

`check-pr-review-triggers` verifies the section **exists**, and since #284 it is **advisory**:
a missing marker produces a warning annotation on `all-contract-gates`, and the build goes
green. It cannot verify the triggers are accurate or complete — no scanner can read a diff and
know what the author was uncertain about.

So the honest guarantee is: the implementer was prompted to think about it, and wrote down
what it thought. That is weaker than a second reader, and it is why the mechanical half
stays mechanical and why `/code-review` before opening a PR is worth the one command.

Self-disclosure catches the case where the agent knows it did something notable. It does
not catch the case where the agent did not recognise the significance.

### Why this is reported at CI only, and why it stopped blocking

A second gate was once specified: a PreToolUse hook on PR creation that would block a PR
whose body lacked the section, catching it *before* the PR exists rather than after. It was
never built, and in September 2026 it was dropped deliberately rather than left outstanding.

The argument for it was that a creation-time prompt produces disclosure while a CI failure
produces compliance. That does not survive contact with what either gate can actually
check: **both verify presence, not quality.** A blocking hook is satisfied by typing
`None.` exactly as easily as CI is. It buys the same check earlier, not a better one.

Against that, the hook would have had to match every surface a PR can be created from —
`gh pr create` with `--body`, `--body-file`, or a heredoc; the GitHub MCP tool's `body`
field; a raw `curl` POST. **A matcher that silently fails to match is worse than no gate**,
because it manufactures confidence in a check that never ran. That exact failure had
already happened here once, to the tracker reconciliation `Stop` hook, which was keyed to
the `gh` CLI and was therefore inert in every cloud session.

So reporting is CI-only, by decision rather than by omission.

**And in October 2026 the CI half stopped blocking (#284).** The sentence that used to close
this section read "the cost is one CI cycle on the occasions the section is forgotten" — which
undercounted. The step runs inside `all-contract-gates`, and every other job in `ci.yml`
then declared that job in `needs:`. So a missing marker did not cost one cycle; it withheld all
twelve downstream jobs. On #283, an 11-line Terraform change received no lint, typecheck, or
test verdict at all because a prose section was absent.

That is the wrong price for a check that, by the paragraph above, can only confirm a string is
present. The same argument that sank the blocking hook applies to blocking in CI: a gate
satisfied by typing `None.` buys compliance, not disclosure. So the check now warns, and the
section's authority rests where it always actually rested — on being read.

What this costs: a PR can now reach `main` with no Review triggers section. That is accepted.
The section is worth writing because the owner and the review session read it, not because CI
would otherwise stop the merge; a disclosure that needs a gate to exist was not going to be a
good disclosure.

---

## 5. Reviewing for performance cost

The triggers in §2 say what an author should *disclose*. This says what a reviewer should
*look for* when the diff touches Prisma queries, list or detail endpoints, ingestion /
scoring / sync hot paths, frontend list rendering, or new runtime dependencies.

**Skip it when the diff has no performance surface.** A performance read of a copy-only or
tracker-only change produces speculative findings, and speculative findings are worse than
no findings — they train the reader to skim.

### The eight questions

Ordered roughly by how often they bite here.

| Category | The question to ask the diff |
|---|---|
| **N+1** | Does anything run a query per row where a batch or `include` was available? `poolmaster/no-query-in-loop` catches the direct shape; look past it for a helper that queries, called per row (see below). New or changed code that takes a list or returns one has its scaling case, and a raised statement ceiling is disclosed with its reason (`testing-rules.md` §9B *Query Scaling Tests*). |
| **INDEX** | Does a new `where` / `orderBy` shape have index support? A new filter column, sort, or composite ordering is the common miss. |
| **BLOCKING** | Synchronous or slow work on a request path — file, network, crypto, or a large in-memory transform inside a handler. |
| **PAYLOAD** | Did a list or detail response grow materially? Does a list endpoint have an upper bound on what it returns? |
| **RENDER** | Avoidable rerenders, unstable keys, expensive derived work computed inline rather than memoized. |
| **BUNDLE** | Does a new dependency increase shipped JS where a local primitive already exists? |
| **CACHE** | Polling and refetch intervals, cache invalidation breadth. A mutation invalidating far more than it changed is load, not incorrectness. |
| **HOTPATH** | Repeated work inside ingestion, scoring, sync, or event-bus loops, where the multiplier is data volume rather than request count. |

**A fan-out is an N+1 that also drains the pool.** A repository or Prisma call per row inside
`Promise.all(rows.map(...))`, or in a loop over a customer-sized list (entries, squads,
members, picks, contests), is a finding. Running the queries at once does not make them one
query: each takes a connection from a pool of about ten per task, so a few hundred rows queue
every other request behind them until `pool_timeout` fails them. The fix is one `IN` query
(`findMany` with `where: { id: { in: ids } }`, then a map), a set-based write (`createMany`,
`updateMany`, one `UPDATE ... FROM`), or, where per-row calls are unavoidable, a bounded
concurrency cap with the reason stated beside it. A fan-out over a list with a small fixed
bound (a sport's handful of scoring periods) is not a finding.

**A generic list reused and post-processed is a finding.** A screen that calls a list
endpoint and then, in the browser, keeps one row by id (`.find`), filters most rows away by
status, year, team or user, or counts the rows; or a service that does the same in JS after
a repository list read. The cost grows with every league's history while the answer stays
one row or one number. The fix is the single-item endpoint, a filter parameter pushed into
SQL, or a count returned by the server. `poolmaster/no-list-lookup` catches the screen shape;
the service shape is still a reviewer's catch.

**A read deeper than its question is a finding.** A caller that asks for a thing's results to
read its shape or its schedule, a shared read that loads every depth for every caller, or a
list answer that carries detail a viewer has not opened: each caller pays for rows no one
reads. The fix is the read named for the question, with its own return type
(`architecture-rules.md` §5 *One function per question*), and the detail behind its own by-id
route (`architecture-rules.md` §2 *A list answers summaries; an id answers the detail*). A statement count does
not show this: the count stays flat while the rows and bytes grow.

**Shared data read again is a finding.** Reading the same contest, league, membership,
sport event, field, configuration or sport league more than once in one request, job or
fan-out, or re-reading event-wide data once per contest inside a loop over contests. The
multiplier is the number of callers, not the data size. The fix is to pass the loaded object
down, memoise it for the length of the fan-out, or rely on a request-scoped memo.
This is about reading the same answer twice. It is never a reason to load one wide object so
that several different questions can share it (`architecture-rules.md` §5 *Every data call says
what it is for*).

**A reused helper is counted, not trusted.** When a diff calls an existing helper inside a
loop, `.map` or `Promise.all`, open the helper and count its queries. A helper that loads one
DTO in four queries is four queries per row once it sits in a loop, and the diff does not
show them.

Backend shapes are governed by `service-rules.md` §5 *Prisma and Persistence*; frontend
shapes by `react-ui-rules.md` §4 *TanStack Query Rules* and §5 *State, Effect, Form, And
Component Rules*.

### Calibration

The temptation is to rate everything high because it is a performance finding. Resist it —
a review where everything is urgent is one where nothing gets fixed.

- **Critical** — will take down or effectively disable a primary workflow at realistic data
  volume.
- **High** — a likely material regression on a hot path: an N+1 in a list endpoint, a
  missing index for a new common query, blocking I/O in a handler, a heavy dependency with a
  clear lightweight alternative.
- **Medium** — measurable but localized; can ride with a follow-up.
- **Low** — polish, or an optimization worth doing later.

**Prefer evidence over intuition**, and name the multiplier: per row, per request, per poll
interval, per event. "This looks slow" without a mechanism is not a finding. When evidence
is unavailable, say so and calibrate *down* — unless the cost is obvious from the code path,
in which case say that rather than implying a measurement that did not happen.

### Where it stops

- Do not block on speculative micro-optimizations: a few saved milliseconds on a cold path
  are not a finding.
- **Rate by growth over years, not by today's volume.** Ask how many rows the read touches
  for a five-year-old league, and whether that number grows with history (past seasons,
  settled contests, old entries) rather than with what is current. A read that grows with
  history on a page everyone opens is High, however small today's test data makes it look.
- Do not demand a benchmark for every change. Ask when the disagreement is genuinely about
  magnitude and the path is hot.
- **Never propose optimizing by weakening correctness, authorization, validation, or
  generated-contract discipline.** A faster wrong answer is not a tradeoff, and those rules
  exist for reasons a performance read cannot see.

---

## 6. Reviewing for security

Apply when the diff touches auth, session handling, input validation, secret handling, or
anything that changes what data a caller can reach. `/security-review` covers the general
classes; this is what is specific to *this* codebase.

### Auth and permission boundaries

- Does every new route declare the right `access` roles and scope — `ROOT_ADMIN`;
  `COMMISSIONER` or `LEAGUE_MEMBER` with the right league resolver (for the caller's own squad
  too, which the service reads from the active membership); `SQUAD_ACTOR` with the team scope for
  an action on a team's behalf; `[ACCOUNT_OWNER, ROOT_ADMIN]` or `[ACCOUNT_OWNER]` on an account?
  Reads count too: `SIGNED_IN` on a read of league data leaks it to every signed-in user.
- Does the diff declare a route `PUBLIC`, `INVITE_HOLDER`, `WEBHOOK_SIGNED` or `SIGNED_IN`? Each
  one says who may call it with no league, team or account check; check that it is true: public
  only when what the request carries is its whole authority or the answer is identical for every
  viewer, any signed-in user only for a global object owned by no league (`service-rules.md` §3
  *Route Authorization*).
- Does a route add an access check of its own, in a hook or the handler? Access is the route's
  `access` and nothing else; the route's own `preHandler` holds only what is not access.
- Are the checks at the **route boundary**, not scattered as inline
  `if (request.authUser?.isRootAdmin)` inside handlers? Inline checks are how a route ends
  up with none.
- Are role-elevation paths — admin, root-admin, impersonation — gated and audit-logged?
- Does the JWT secret come from a single bootstrap read, with no per-site `??` fallback
  (`service-rules.md` §1 *Banned Backend Patterns*)?

### Input validation

- Does every new request schema validate body, params, **and** querystring?
- Are `where` clauses, regex inputs and path inputs parameterized rather than concatenated?
- Are uploads validated for type, size and content?
- Are date and numeric ranges bounded, so a caller cannot force an unbounded scan?

### Secrets

- Any secret committed in this diff — `.env`, API keys, JWTs, private keys?
- Are secret env vars read from real config sources with no hardcoded fallback?
- Are keys, tokens or passwords logged, or interpolated into error messages?
- Does new logging emit raw bodies, headers or query strings without redaction?

### Data exposure

- Do responses carry only intended DTO fields? Watch for raw Prisma rows reaching the wire,
  a missing mapper, or a passthrough JSON schema.
- Do error envelopes leak stack traces, internal IDs, file paths or SQL fragments?
- Are user IDs or session IDs placed in URLs or query strings, where a referer header can
  carry them off-site?
- **Do list endpoints respect league isolation?** Could a member of one league reach
  another's rows through a filter that omits the scope? This is the highest-value question
  on this list for this product.

### Injection, CSRF, SSRF

- Do cookie-session mutations validate a CSRF token?
- Are URLs, hostnames or file paths built from user input before an outbound HTTP, DNS or
  filesystem call?
- Is user input interpolated into SQL, shell, or rendered HTML without escaping?

### Provider discipline

- Per `architecture-rules.md` §3 *Provider and Adapter Registry Discipline*: does the diff
  add any mock, simulated or replayed provider to production source, or let configuration
  select one? Feed replays belong in test code. Fabricated data in a real environment looks
  like working software.
- Per `architecture-rules.md` §3 *Provider calls are rate limited and resilient*: does every
  new provider call go through the governed client, with no retry loop or sleep of its own?

---

## 7. Reviewing for architectural fit

Apply when the diff touches shared contracts, crosses a module boundary, changes
infrastructure, builds web app UI, names a sport or league, adds or changes a repository
method, adds a parameter that is a boolean, an optional field or a union, or departs from an
active plan. Skip it otherwise — most slices sit inside one module and need none of this.

- **Plan alignment** — does the slice implement the decision its plan records, or has it
  quietly broadened? Scope creep is easiest to see against the plan, not the diff.
- **Claimed gaps** — does the plan, the PR or a review comment claim the settled plan or
  model cannot handle a case, and propose a change for it? Check the claim first: the named
  real-world case, traced through the current model to the element that fails. Run the trace
  yourself when a few searches will do; otherwise the claim is traced or withdrawn before
  its fix is judged. See `workflow-rules.md` §1 *Raising a gap in
  a settled plan or model*.
- **Kind of question** — does each question the plan or PR raises to the owner name its kind
  (Model, Logic/API, Feed, Timing) and hold one issue? Is a timing or feed issue being fixed
  by a model change that no Model issue has shown is needed? Ask for it to be split, or fixed
  within its kind (`workflow-rules.md` §1 *Name the kind of every question*).
- **One way in** — does the diff add a tool, screen, upload, skill, workflow, script or loader
  that enters or changes data? It must call an existing route, or add a route whose handler
  calls the service method the existing route calls. A database connection opened outside the
  API, or a second parse, check or write of data a route already takes, is a shadow
  implementation: request changes (`architecture-principles.md` §2 principles 15 and 16).
- **Contract integrity** — do DTO, SDK and OpenAPI changes preserve the contract-first chain
  (`architecture-rules.md` §2)? Is a mapper applied at every route boundary
  (`service-rules.md` §4 *Mapper File Requirement*)? Does a route or handler build a DTO, or a
  service input from a request body, as an object literal? It belongs in a mapper, and no
  check catches it (`service-rules.md` §10).
- **Dependency direction** — does the slice respect one-way package direction, and introduce
  no cycle? See `architecture-rules.md` §4 *Architectural Rules*.
- **Rollout sequencing** — did prerequisites land first: schema → service → DTO → mapper →
  route → SDK → frontend? A skipped layer usually means the contract was not regenerated.
- **Cross-cutting consistency** — error envelope shape, lifecycle naming, list-envelope
  policy, timezone handling. A slice that invents a local variant of an established pattern
  costs more later than it saved.
- **One function per question** — does a new or changed function, above all a repository
  method, serve different callers' questions through a mode parameter (a boolean, an optional
  field or a union that switches which rows, rules or side effects apply)? Ask for it to be
  split into named functions, each with its own tests (`architecture-rules.md` §5 *One
  function per question*).
- **Second copies** — does this diff build a second copy of an existing component (a card,
  row, table, leaderboard or section with the same shape)? Name the original. See
  `react-ui-rules.md` §5 *Where Page Code Lives*.
- **One sport or league only** — does the plan or diff add a path, flag, column, screen or
  ticket that serves one sport or league, or a check on a sport or league by name? Reject
  it and ask for the global version. See `workflow-rules.md` §1 *One global solution, never
  one sport's*.
- **Deferred-work hygiene** — does the slice land `TODO` markers or partial implementations
  that should be tracked issues? See `architecture-rules.md` §4.

The failure mode worth naming: an architectural finding is usually not *wrong code*, it is
code that is right locally and inconsistent globally. That makes it easy to wave through in
a diff review and expensive to unpick later — which is the whole reason for reading at this
altitude at all.

## 8. Reviewing for UI conformance

Apply when the diff adds or changes web app UI. Skip it for a diff with no screen in it.

- **Read the PR's file list first. A page PR that touches the shared layer is changes requested**,
  whatever the diff does: a file under `features/shared/ui/` or a feature's `components/` folder,
  or one holding a page template (`ContestPageFrame` and `ContestEntryFrame` are in
  `features/contests/contest-header.tsx`), other than a forced import line in a story or test. The fix is to split it
  (`react-ui-rules.md` §5 *A Page Is Made Of Shared Pieces; A Gap Is Raised, Never Built In
  Place*).
- **For a component PR, look for a look it did not declare.** Open the gallery build of the branch
  and compare the stories of the changed piece, and of every piece that imports it, against the
  published gallery. A look that changed and is not on the PR's list, or a listed one with no
  before and after pictures, is **changes requested**.
- **Patterns, not look-alikes** — every section, row, header, dialog, notice and state on the
  changed screens is a shared component from `features/shared/ui` (or the feature folder that
  owns the concept), used as its inventory entry and the comments on it say. A hand-built card, row or dialog that
  matches one is a finding; name the component.
- **No local styles** — space, rows and columns come from `Stack`, `Row`, `Grid` and
  `InlinePair`, so a hand-typed layout wrapper (`<div className="space-y-4">`, a flex or grid
  `div`) that a diff adds to a feature file is a finding: name the piece, or the gap in it. A
  text style, radius, colour or size override on a shared part, including through
  `className`, is a finding, even where no scanner caught it: a look no variant covers is a
  gap, raised as an enhancement. See `react-ui-rules.md` §5 *Theme And Styling Discipline*.
- **Pieces first** — the rule is `react-ui-rules.md` §5 *A Page Is Made Of Shared Pieces; A
  Gap Is Raised, Never Built In Place*. For every PR that adds or changes a screen, answer
  these of what the diff adds or changes, and of the whole page when the ticket rebuilds it;
  a "no" blocks the merge:
  1. Does the page stand on the template the ticket's **Pieces** table names, and is every
     element drawn by a piece in that table, with nothing outside it?
  2. Does the diff add no form, dialog, button row, message, read state, table or layout of
     the page's own, and no `className` or drawn slot used to get around a piece?
  3. Was every gap in the diff raised and approved before it was built, with the link?
  4. Does the page show at most one Save?
  5. Are a new or changed shared piece's story, tests and entry in the same PR as the piece,
     and did that PR merge before the page that uses it?
- **A page works out no status, rule or time** — put every line the diff adds to a page, a hook
  or a helper, and the whole page when the ticket rebuilds it, to the five-part test in
  `react-ui-rules.md` §3 *The web never reworks an API answer*. Lint sees only a named enum member
  being compared, and only in a finished folder, so read for what it cannot see: a `Record` or a
  `switch` whose result turns something on or off, two variables compared, a list's `includes`, a
  cast that makes a refusal. A breach is **changes requested**; name the field the API should send.
- **A finished page group closes its folder** — the last PR of a page group adds its folder to
  `CLOSED_PAGE_FOLDERS` in `eslint.config.js`, with no finding left. Is this the group's last
  PR, and is the folder there? A component the diff adds in a `components/` folder is a real
  product piece, one that knows a product concept, and not a page's markup moved out of the
  page. See `react-ui-rules.md` §5 *A Page Is Made Of Shared Pieces; A Gap Is Raised, Never
  Built In Place*.
- **Compared with the gallery** — the PR's screenshots are checked against the component's
  gallery story, not only against the page's own before, so a page cannot drift by staying
  close to how it already looked. A changed shared component changes its story in the same
  diff. See `react-ui-rules.md` §5 *Component Gallery*.
- **Tests of behaviour, not pixels** — a new assertion on a class name, a computed style or a
  picture is refused, and so is a screen test that repeats a shared piece's own behaviour. See
  `react-ui-rules.md` §7 *Banned Test Patterns*.
- **Old patterns retire** — a diff that brings in a new pattern either converts every call
  site of the one it replaces or names the follow-up tickets that do. A diff that adds a new
  use of a component marked retiring is a finding.
- **No explainer text** — a sentence that says how something works sits behind the (?) help
  icon, not in the page body or in a `description` prop.
- **Cups, trophies and championships in their place** — does the diff show one, or read one, on a
  page outside the places `ux-rules.md` §12 item 20 lists? Without the owner's yes for that page,
  it blocks the merge.
- **One place to change a setting** — does another page already write this setting? Then the new
  control is a link to that page (`ux-rules.md` §12 item 5).
- **Greyed, not hidden** — is a section, setting, row or choice left out of the page when the
  plan lacks it? It stays, greyed with the plan note (`ux-rules.md` §12 item 13).

## 9. Reviewing for hard-coded rules

Apply to **every** diff that touches production source (`packages/**/src`,
`packages/shared`, `clients/poolmaster/src`), backend and web alike. These patterns pass an ordinary read
because each hunk is plausible on its own; the cost shows only when the copies are seen
together, so the lens reads for the pattern rather than the hunk. The rule is `domain-model-conventions-rules.md`
§17 *Rules Live In The Model, Not In Code*; this is how to see it in a diff.

Read every added or changed line for these, and report each one found:

1. **Name matching** — a comparison, `includes`, `startsWith`, regex or keyword list applied
   to a `name`, `title`, `label` or display string; two records joined because their names
   agree. Only a provider adapter may match a provider's string, and only through an
   inclusion-only mapping table whose miss raises the one deduplicated finding `domain-model-conventions-rules.md` §17 *Provider
   keys live only in ProviderMapping tables* describes.
   `poolmaster/no-name-match` catches a Prisma `where` on `name` (plain, `equals`, or in a
   relation filter) and a lookup callback or two-record comparison on `.name` / `.label`; a
   `for` loop that compares names, `includes`, `startsWith`, regexes, keyword lists and a name
   under another property still need this reading.
2. **Id strings built or parsed** — a template literal or `join` producing an id or scope
   key; `split`, `match`, `replace`, `startsWith` or a regex on an id, slug or provider ref; a
   regex that chooses an adapter, reader or handler.
3. **Position as identity** — `[0]`, `[n]`, `.at(-1)`, `length - 1`, `indexOf(...) + 1` or a
   counter used to say *which* round, phase, slot, match or event something is, rather than to
   iterate. The rule and when position is allowed are `domain-model-conventions-rules.md` §17
   *Identify by key, never by position*. `poolmaster/no-positional-pick` catches the literal
   forms on the domain list names; look for the rest (`indexOf`, counters, other names), and
   check that each list pick (`firstAndLastBy`, `onlyOne`, `atMostOne`, `itemAt`) states an order
   or count that really holds, and that a read the database can answer is fixed in the query.
4. **Per-league or per-sport facts in code** — a constant, `Record`, `Map` or `switch` keyed by
   a league, sport, provider league code or season that holds numbers, names, months, dates
   or seed counts; a date window that finds one league's event; a new per-league mapping
   file, or a function copied per league with different literals. Ask: would the next league
   need this file edited? (`workflow-rules.md` §1 *One global solution, never one sport's*
   rejects the path; this item rejects the data.) `poolmaster/no-clock-year-or-league-tables`
   lints only a `Record<K, V>` or `new Map<K, V>` whose key type names a league or sport; an
   object literal keyed by enum values with no annotation (`{ [Sport.GOLF]: 3 }`) and a
   `switch` pass it, so read for them.
5. **A second computation of a fact** — the current year or season from today's date (the
   `getFullYear` form is linted, §1; read for the other forms, such as a year sliced from an
   ISO string); a status set spelt inline; a web helper restating a server rule or a value the API could
   return; a function that matches another under a different name; a "keep in sync with"
   comment. Search for the existing computation before accepting a new one, and name it in
   the finding.
6. **A provider key outside a mapping table** — a new or newly read column holding a
   provider's id or code (`externalId`, `…Ref`, `providerEventId`, a provider id prefix) on
   a table whose name does not end in `…ProviderMapping`; a provider code in a constant; a
   sync that falls back to a default for an unknown provider value instead of raising the
   finding (`domain-model-conventions-rules.md` §17 *Provider keys live only in
   ProviderMapping tables*).
7. **An either/or parent pair** — two or more nullable foreign keys on one row of which
   exactly one is meant to be set, or a check constraint saying so
   (`domain-model-conventions-rules.md` §9 *No nullable either/or parents*). Name the shared parent they should point at instead.
8. **A generic word stored as data** — a `label`, `displayName`, `…Names` or `name` column
   (or migration rows) holding words every league shares ("Week 3", "Semifinal", "Final"),
   or a proper name hard-coded in code (`domain-model-conventions-rules.md` §17 *Proper
   names are data, generic words are strings*).
9. **Recomputing a fact the feed supplies** — a total, position, tie marker, score to par,
   status or cut worked out from stored rows when the provider sends it, or kept beside the
   feed's value (`domain-model-conventions-rules.md` §17 *One computation per fact*: the
   provider is the source of truth).
10. **A domain value in the web app** — an option list, range, limit, default, threshold,
    penalty or scoring number in `clients/poolmaster/src`, written there or imported from a
    shared constant, rather than read from the API. Blocking whenever the diff adds one; the
    web app owns only display strings and pure layout constants
    (`domain-model-conventions-rules.md` §17 *The web app holds no domain values*).
    The web contract gates (§1) catch an imported rule, an enum value spelt as a string,
    a copied DTO and a local enum; they do not see a status set written as a literal array
    (`['OPEN', 'DRAFT'].includes(status)`) or a value passed as a bare string, so the reviewer
    still reads for those. Passing those gates says only that the value is named, not that the
    page may compare it: naming the enum member does not make a comparison allowed
    (`react-ui-rules.md` §3 *The web never reworks an API answer*).
11. **A reference past its scope or its key** — a Season-scoped table (its name holds
    `Season`) whose foreign key names a thing through the league-wide row (`SportLeagueParticipant`, a
    definition row other than the one it copies, an event row) when the Season has its own
    row for it; a relation whose referenced columns do not include the target's `id` (a
    natural key such as (season, team)); a plain column copying a fact from the referenced
    row with no composite key enforcing it; a pair of columns carried past a table that
    already holds that pair (a seat naming (season, team) instead of the Season's team row).
    A scoped key (the target's `id` plus a shared scope column) is fine only where no such
    table exists. For each new composite unique constraint, index (not a speed-only index) or
    foreign key, check the plan or PR says whether the combination is a missing level, and
    whether it holds data of its own (`domain-model-conventions-rules.md` §9 *A foreign key points at one table's own
    id*, *A composite key may be a missing level* and *Season-scoped rows point at
    Season-scoped rows*).
12. **An admin choice list drawn from what the feed or the entry creates** — a root admin
    route, picker or skill that enters a fact the feed does not send, keyed by or listing
    rows only the feed creates (an event's field, matches, sides) or the rows the entry is
    meant to fill. Name the scope that owns the fact and its definitive rows
    (`domain-model-conventions-rules.md` §17 *An admin entry draws its choices from data that
    exists before it*).
13. **The web reworking an API answer** — in `clients/poolmaster/src`, a `sort`, `toSorted`,
    `filter`, `reduce`, or a grouping, count or derived value that states a fact, applied to data a query returned,
    or a request that sends the API a status list or other choice so the browser picks the
    question. Blocking whenever the diff adds one. The one exception is rows handed, in the
    API's order, to `DataGrid` for the user to sort and filter (`react-ui-rules.md` §3 *The
    web never reworks an API answer*). The model home is a DTO field, a list the API sends in
    display order, or a named read.
14. **A new or widened lint rule, check, guard or allow marker** — a diff that adds one to
    `eslint-rules/` or `scripts/`, or widens one's reach. Blocking unless its ticket carries the
    architecture review's go (`workflow-rules.md` §2 *Architecture review before a cross-cutting
    change*) and the step it uses is the first that can hold the rule
    (`architecture-principles.md` §3 *How a rule is enforced*).
15. **A rule outside the domain, or static content outside the model** — the owner's rule
    (`architecture-principles.md` §2 *The principles*): no business logic in the front end or
    the API layer, and no data, metadata, enum, list or other static content outside the
    domain model, except display strings. Ask two questions of every added line. Does a page,
    a route, a handler or a mapper decide something (a check, a refusal, a status move, a
    derived fact, a limit), or does a service decide what a pure domain function could? Does
    the diff add a `Record`, `Map`, list or constant of facts that is neither a table nor a
    definition read through a port, and is neither in the model in another form (a
    status move table, an enum's order) nor on the list of what is outside the model
    (`domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition, read
    through a port*, **In the model, in another form** and **What is outside the domain
    model**)? Either is blocking in new code. A
    rule already inline that the slice touches moves in that slice; one it does not touch is a
    ticket.

For each finding, state **the model home it belongs in** (a column on a definition, a
reference row, a mapping table, a field the API returns, one shared predicate) — "hard-coded"
alone is not actionable. A finding the slice can fix by touching code it already changes is
fixed before merge; one that needs a model change becomes a linked follow-up ticket, and the
slice must not add a further copy of it (`domain-model-conventions-rules.md` §15 *Residue*).

**Calibration.** A literal is not automatically a finding: a scoring family's arithmetic on
the server, a provider's wire format parsed inside its adapter, a UI label map from a code to
its words, and test fixtures are all fine. In the web app, every value of a shared enum in its
declared order (a filter of every status) and a display cap (rows shown before "and N more")
are fine; a hand-written subset or range is not. The finding is a fact about a *particular*
sport, league, season or event, or a fact derived a second time. When in doubt, report it with
the question; a wrong-but-asked finding costs a reply, a missed one costs a redesign later.


## 10. Reviewing against the ticket: omissions and leftovers

Every lens above reads the diff, and a diff cannot show a file that should have changed and
didn't. Slice 1 of the league model merged with three web id→name lookups its ticket had
retired, because the line sat in a ticket comment and the review read only what changed. So
every review of a ticketed slice also reads the ticket against the whole branch:

1. **Each checklist line is done or deferred.** The ticket body is a checklist
   (`workflow-rules.md` §1 *A slice ticket is a checklist*), and the PR body ticks each line
   with the file or commit that does it. A line with no matching change and no linked
   deferral ticket is a blocking finding, however good the diff is. A ticket that still
   carries review comments not folded into its body is read with them, and the finding is
   also that the body is stale. The *Readers* lines that name what the slice reads are ticked
   the same way: each data call the diff adds is the one its ticket names, and a call the
   ticket does not name is a finding against the ticket as well as the diff.
2. **Each named test layer exists.** For each *Tests* line, a test at that layer covers the
   behaviour (`testing-rules.md` §2 *Each slice names its layers*). A list GET the slice adds
   or changes has its query scaling case (`testing-rules.md` §9B *Query Scaling Tests*),
   and a defect fix shows its failing test first (`testing-rules.md` §3 *Defect Verification
   Protocol*). A missing layer is blocking. Coverage floors are CI's job, not the reviewer's.
3. **Nothing retired is left.** For each name in the ticket's *Retires* section, search the
   merged branch, not the diff (`git grep -nw <name>` over production source, tests, e2e,
   scripts and docs). A hit that is not a migration or a deliberate historical note is a
   leftover: blocking when the slice owns it, a linked ticket when a later slice does. The
   name's entry in its retired names file is lowered or deleted in the same PR, which
   `rules:check:retired-names` enforces once the count drops.
4. **The fact is not now held twice.** When the slice moves a fact into the model, search for
   the old computation by what it computes, not by its name (§9 item 5), so a copy under
   another name does not survive beside the new column.
5. **Both sides changed together.** When the slice adds or changes a fact a screen shows or
   decides, the web reads the new answer and no web copy of the computation is left (§9
   items 5 and 13 over the screens that show it), in this PR (`architecture-principles.md`
   §2 principle 3, *One computation per fact*). A one-sided ticket's *Facts* line
   (`workflow-rules.md` §1 *A slice ticket is a checklist*) is checked against the code: a
   web-only diff that shows or decides a fact with no API source is blocking.

## 11. Reviewing data access

Apply to every diff that adds or changes a data call: a call to a repository port method, to a
reader or service function of another module, or from the web app to a route; and to every diff
that touches a repository adapter (`packages/core-api/src/adapters`), a port
(`packages/shared/db/*ports.ts`), or a service or job that writes. Each data-access
decision is listed once in `rules/data-access-rules.md` §1 *The rules and their checks*, beside
the check that holds it; do not repeat what those checks already fail. Read for what they cannot
see:

1. **Two questions for every data call, and a "no" blocks the merge.** List each data call the
   diff adds or changes, and each caller it adds to an existing one. For each, answer in the
   review:
   - **Is this the function meant for this purpose?** Open the callee and read its stated
     purpose and its `Don't use for:` line. The caller's need must be that purpose. A callee
     that states no purpose, a call chosen because the data happens to be in its answer, and a
     new caller of a call marked as being retired are each a "no".
   - **Does the caller use everything it returns?** Follow the answer through the caller. Every
     relation, joined table and row list the call loads must be read. An unread one is a "no",
     and so is a call whose purpose this diff widened, or to whose `select` or return type it
     added a relation, joined table or row list, to serve the new caller. Unused columns of a
     row the caller reads are not a "no": same row, same read. Two things are always a "no":
     the caller loads rows it does not need (a call that returns a list, a whole season or a whole event, then a `find`, `filter`,
     `some` or index on the answer in code, where a call asking the database for exactly those
     rows is the right one), and the caller loads levels it does not read (the call joins down
     to child records the caller never uses, where a call that stops at the lowest level read is
     the right one).

   A new or changed call is also read from its own side: it states its purpose, carries
   `Don't use for:` where it has a near neighbour, and a catch-all it replaces is deleted or
   marked as retiring. The review posts the list with both answers (the `review-a-pr` skill
   gives the table). A "no" is blocking, never a nit and never a follow-up ticket: the fix is the
   right named call, in this PR. The rule is `rules/architecture-rules.md` §5 *Every data call
   says what it is for*.
2. **The rows a review holds.** Every row whose Check says `Review holds it, because …` or
   `Pending: …` is this lens's to read: one question or two behind a method's cases; a reader of
   whether entries or picks are closed that reads a start in place of the lock; and a new adapter
   that leaves the process (item 8).
3. **The checks' blind spots.** A `where` passed in from another file, or a write's `data` built
   elsewhere, is read as given by the query-case, due-read and guarded-status checks; a call that
   passes an object it did not write out counts as sending every input to the caller check; a
   query a test helper runs while seeding counts as tested. Where the diff does one of these, read
   the shape the check could not.
4. **A new decision lands with its check.** A diff, plan or review that settles a new way to read
   or write adds its row to the page in the same PR, with a check or a stated reason why review
   holds it (`rules/data-access-rules.md` §2 *Adding a decision*). A rule written only in prose is
   a finding.
5. **A new repository method lists its cases, or splits.** Its purpose is item 1's to read. Here,
   read its forks: a forked method lists its `Cases:`, and a method whose name or cases would let
   a second caller's question in is split before it merges (`rules/architecture-rules.md` §5
   *One function per question*).
6. **Two writers of one value.** Does anything else write this row or value (a feed sync, a job,
   another route), or the status this write checked before writing? Name what holds them apart,
   per `rules/architecture-rules.md` §5 *What shares a transaction*, and the two-connection test
   that proves it (`rules/testing-rules.md` §3 *Two writers of one value*).
7. **What a delete takes with it.** Does this diff delete rows, delete and re-insert them, or add
   a relation? List what points at them and each relation's `onDelete`, and for a new relation
   every writer that deletes its parent, against `rules/model-change-rules.md` *What A Delete
   Takes With It*.
8. **A new way out of the process.** A new adapter that leaves the process (a vendor's API, a mail
   or storage service) wraps its one transport call in `leavingTheProcess`, which refuses it inside
   a unit of work (`rules/architecture-rules.md` §5 *What shares a transaction*); one that calls out
   unwrapped is a finding.
9. **History that reads the season.** Does a read behind a past year's standings, results,
   trophies, records, crowned cup or team history touch a contest, an entry, a pick, a
   `ContestSquadFinish`, a setup, a Season, a slot, an event or a game? That is a finding: it
   reads the closed year's and the crowned cup's own rows only, and the one way back is the
   click that opens one old contest by id (`rules/domain-model-concepts.md` §1 *A closed year is
   read from its own record*). So is a function that answers for an open and a closed year
   through a parameter.
10. **A list that carries more than its rows.** For every list route, list schema or list read the
    diff adds or changes, every list page, and every screen's answer that carries rows
    (`rules/architecture-rules.md` §2 *A list answers summaries; an id answers the detail*). Each
    "no" blocks the merge. On a list that waits in the *In transition* table
    (`rules/architecture-principles.md` §5), it blocks what the diff adds, not the shape the list
    already had:
    - **Does the list answer Summary rows** (or a one-shape entity's), one list to the envelope,
      with no optional field, no undeclared child list and no parameter that changes the shape?
      Does the Detail extend the Summary, and its mapper call the Summary's?
    - **In a screen's answer, is each further list allowed?** On a screen that lists rows it needs
      the owner's decision. On a screen about one thing it needs a written reason and a bound
      other than league or season size; without one it is its own route.
    - **Does each child join have its written reason**, on the schema and on the port method, and
      does the reason hold: would the list be unusable without it, or would a click do?
    - **Does each aggregate, grandchild or second branch have the owner's decision?** Open the
      entry its `decision` names in the decisions log and check it approves this fact on this
      list. No entry, or one about something else, is a "no", however good the reason. The
      compiler sees that an entry was named, never that it exists.
    - **Is a list's count only where the list is?** A count of a list on a page that does not show
      it, a count saved for display, a list loaded only to be counted and a count route are each
      a "no" (`rules/architecture-rules.md` §5 *Every data call says what it is for*). A rule's
      number is checked by the server, which sends the answer.
    - **Is a new route file on the typed route declaration**, and did a module that moved onto it
      move whole? The older form still compiles. And does the operation id of a route that answers
      a list start with `list`? The types know a list route only by that name.
    - **Does a contest over several weeks load one of them?** The answer carries totals and the slot
      asked for, no array of weeks on each entry, and a board's read loads no other settled slot's
      picks or games (`rules/ux-rules.md` §15 *Showing More* item 9). A slot still being played, and
      what a pick screen's rules need, are fine.
    - **Is every load declared?** Read the query itself against the declarations: a join the
      schema does not declare is invisible to the types.
    - **Does the list page read the list once?** The web diff calls no detail read per row, in a
      loop, a `useQueries` or a row component that reads on mount. A row's detail is read when
      the row is opened.
    - **Do the descriptions carry their lines** (`rules/service-rules.md` §4 *Contract
      Documentation Requirement*), so the next agent can tell the list call from the detail call?
11. **A page that repeats a read.** Does the time to ask again come from the answer, with no
    interval, threshold or status test in the web? Is it worked out for each request and not kept in
    a cache? Does the page repeat only a read about its own subject, and a second one only for what
    the first cannot carry? Each "no" blocks the merge (`rules/architecture-rules.md` §2 *The server
    says when to check again*).
