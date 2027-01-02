# PoolMaster — Architecture Rules

All plan documents and implementation work must conform to these rules. This is the single source of truth for system-level architecture, infrastructure, and cross-cutting decisions.

**For implementation-level rules, see:**
- **[Product Definition Rules](product-requirements-rules.md)** — discovery, requirements and tech-spec artifacts, and when to skip all three *(rarely needed)*
- **[Service Rules](service-rules.md)** — backend TypeScript, Fastify, Prisma, OpenAPI, DTO, and mapper rules
- **[PoolMaster Webapp Rules](poolmaster-webapp-rules.md)** — single-webapp product behavior, role-based access expectations, and archived-app policy
- **[React UI Rules](react-ui-rules.md)** — PoolMaster React app technology, generated API client usage, TanStack Query, and frontend testing patterns
- **[Mobile Rules](mobile-rules.md)** — the future iPhone and Android app: one React Native app with Expo
- **[Testing Rules](testing-rules.md)** — unit, integration, contract, smoke, and browser E2E rules
- **[Workflow Rules](workflow-rules.md)** — action-plan tracking and rule/documentation update requirements
- **[Domain Model Concepts](domain-model-concepts.md)** — what the domain is: the entity chain, per-entity vocabulary and on-screen names, and what common phrases mean in the model
- **[Domain Model Conventions Rules](domain-model-conventions-rules.md)** — lifecycle, enums, the two contract shapes an entity may have, schema design, league/squad invariants, and operation access roles

---

## 1. Stack Decisions

**The stack itself is not documented here.** What the repo uses is what `package.json`,
`tsconfig.base.json` and `schema.prisma` say; a table restating them is a second source of
truth that drifts silently and is always the less reliable one. Read the manifests.

What belongs here is the subset a manifest cannot express: choices made deliberately, and
things deliberately *not* adopted. Those exist nowhere else.

### Deliberate absences

- **No external queue.** Async work runs in-process: service-local scheduling and work
  submitted after a request is accepted. Add external queueing only when the architecture genuinely requires it —
  not because a task is asynchronous.
- **No Redis.** Caching and coordination use in-process state plus persistent services
  where needed. The active MVP runtime has no Redis dependency and should not acquire one
  incidentally.
- **No `exactOptionalPropertyTypes`.** Declined in #523: it separates an omitted property
  from one set to `undefined`, and this codebase hands `x | undefined` to optional
  properties by design, in partial updates, form defaults, DTO mappers and the generated
  client. A sample of its findings turned up no bug, only that pattern.

### One web application

The go-forward web frontend is a single role-based application: `clients/poolmaster`.

- Root-admin capability lives in the backend API, not in a separate admin web app.
- New web work targets the single PoolMaster app. **Do not split functionality across
  multiple React apps.**

### Unbuilt mobile app

The iPhone and Android app will be one React Native app built with Expo, in
`clients/mobile` (ADR-0010), not separate Swift and Kotlin apps. `rules/mobile-rules.md`
describes it; nothing is built yet, and nothing in this file should be read as asserting
it is.

---

## 2. Contract-First API Architecture

PoolMaster is now explicitly **contract-first at the API boundary**.

The source-of-truth chain is:

`Zod DTO schema -> Fastify route schema.response/request schema -> exported OpenAPI spec -> generated hey-api client -> PoolMaster app usage`

Required implications:

- Backend routes must describe real request and response payloads.
- OpenAPI generation must be treated as part of the build contract, not optional documentation.
- Frontend application code must consume the generated SDK/types instead of recreating API contracts locally.
- If the generated client is wrong, fix the backend route schema or DTO first. Do not patch around it in app code.
- A list route answers rows and a by-id route answers the detail of one: *A list answers
  summaries; an id answers the detail*, next. A field no screen shows is in neither.

### A list answers summaries; an id answers the detail

Decided by the repo owner, 2026-12-28. Loading a list must not load the object graph behind its
rows. Avoiding a query per row is not enough: one statement that joins every child of every row
is itself the cost. The default is a click, hover, detail page or dialog that makes one call for
one item. This holds for every new list and for everything a change adds. The existing lists that
do not follow it yet are a row in `architecture-principles.md` §5 *In transition*: a change to one
of them adds nothing this section refuses, and does not have to convert it.

1. **An entity has at most two contract shapes.** `FooSummaryDto` is the row of every list of
   foos. `FooDetailDto` is the answer of the by-id read. A write keeps the answer it has: where
   it returns the entity, that is the Detail; a root admin action still answers its consequence
   (`service-rules.md` §4 *A root admin action answers its consequence before it is taken*). The
   Detail holds every Summary field with the same meaning. Its schema extends the Summary's and
   its mapper calls the Summary's, so each fact is computed once and the two cannot drift. There
   is no third shape for a page, a role or a caller: the API decides what a viewer may see inside
   the one shape.
2. **Names.**

   | | Path | Operation | Envelope | Mapper |
   |---|---|---|---|---|
   | List | `GET /foos` or `GET /parents/{id}/foos` | `listFoos` | `FooListResponse { foos: FooSummaryDto[] }` | `toFooSummary` |
   | Detail | `GET /foos/{id}` | `getFoo` | `FooDetailResponse { foo: FooDetailDto }` | `toFooDetail` |

   "Summary" and "detail" never appear in a path. A list envelope carries one list. Two lists of
   the same thing for two questions are two routes with two names (`listCurrentContests`,
   `listFinishedContests`), and both answer the same `FooSummaryDto`. A page that needs a
   different row gets a screen answer (item 8), named for the screen, never a second
   `Foo…Summary`. The one exception is a list about a different subject: one team's entries
   across a league's contests, with the viewer's own facts, answers `MyContestEntrySummaryDto`
   (#3980). Such a second Summary is named for its subject and never for a page, its detail is
   still the entity's one Detail (`ContestEntryDetailDto`; there is never a second Detail), and
   each one is named in its ticket and checked at architecture review.
3. **What a Summary holds.** The row's own simple fields, and the names of the things it points
   at (a team's name beside its id). Never a list of other objects. Never a field that is filled
   for some callers or routes and absent for others: nullable is allowed, optional is not. A list
   of plain values is still a list: it comes from somewhere, so it is declared (item 4).
4. **What the read behind a list may load.** The row itself, and then by level:

   | The read adds | Allowed |
   |---|---|
   | A 1:1 join the row needs (the name of its team) | Yes, with nothing to declare |
   | A join to child rows | Only with a written reason why the list needs it, in the plan and on the read |
   | A grandchild, an aggregate over child rows (a count, a total, "is full", progress), or data from a second branch of the graph | Only as an exception the repo owner approved before it was built: the plan names it and justifies it, and the route's description records it with the decision's date |

   A decided fact the API owes the page (a status, what this viewer may do) is declared the same
   way when working it out reads child rows. A `total` on the envelope is an aggregate like any
   other. **The order to try:** drop it to a click; save it on the row when it is written; only
   then declare it and ask. A value saved on the row is the row's own field when its owner writes
   it in the same transaction as the change that moves it. Adding that column is a model change
   with its own review, and a value that needs a refresh job to stay right is not stored. The
   count of a list has its own answer, and it is neither saved nor declared: §5 *Every data call
   says what it is for*, **A list's count belongs to the page that lists it**.
5. **Detail on demand, and children are another list.** What a row leaves out goes into the
   Detail, read on the click, hover, expand or navigation. A list page never calls the detail read
   for every row. A set of children is another list: its own route under the parent, with its own
   Summary rows (`GET /contests/{id}/entries` answers `ContestEntrySummaryDto` rows), and these
   rules apply again at that level. A child list may sit on a Detail only when something other
   than league or season size bounds it (a contest's covered slots, a team's owners). Entries,
   picks across a season and board rows are always their own list route.
6. **No option changes the shape.** No `include`, `expand`, `view`, `detail` or `fields`
   parameter. A filter narrows which rows come back, never what a row holds.
7. **A thing with one shape keeps the plain name.** When `FooDetailDto` would add nothing (a
   sport, a position, a conference, a plan), there is only `FooDto`, which may be both the list
   row and the by-id answer. As a list row it is held to items 3 and 4 like a Summary.
8. **Not every answer is an entity.** A board, a pick room, a menu, a preview or a consequence
   answers one screen's question. It is named `get<Screen>` (`getContestLeaderboard`), has one
   purpose and one screen, and is never named Summary or Detail. An answer that carries several
   lists is one of these, never a `list…` route. Items 3 to 5 apply inside it: its rows load no
   more than a Summary's may, and what a row opens is a by-id read. On a board or another screen
   that lists rows, a list beyond the first is a second branch and needs the owner's decision. On
   a screen about one thing opened by id (a pick room), a further list needs a written reason and
   must be bounded as item 5 says; otherwise it is its own route. Either way the route's `Loads:`
   line records it.

How the shapes are documented is `service-rules.md` §4 *Contract Documentation Requirement*.

**What the types hold, and what they do not.** The entity answers are built by four builders in
`packages/shared/dto/summary-detail.ts`: `summarySchema`, `detailSchema`, `oneShapeSchema` for
one-shape entities, and `listResponse`. In the terms of `architecture-principles.md` §3 *How a
rule is enforced* this is step 4, a type, over step 2, the contract. Each builder registers the
schema under its name (`FooSummaryDto`, `FooDetailDto`, `FooDto`, `FooListResponse`: any other
ending does not compile) and writes its description from a typed `doc`, and `listResponse` writes
the list route's `Purpose:`, `Returns:`, `Detail:`, `Don't use for:` and `Loads:` lines, so the
route gives as its own `description` only the order, the filters and who may call it. A named
reference (`namedRef`: another row's id and name, a 1:1 read) is the one nested object a row's
own fields may hold. The contest entry list is the first use (`ContestEntrySummaryDto`,
`ContestEntryDetailDto`, `listContestEntries`); `tests/unit/shared/summary-detail.test.ts` and
`tests/unit/core-api/typed-routes.test.ts` hold a case for each refusal.

- **Held by the types.** A Summary refuses every array, every optional field and every nested
  object other than a named reference, unless it is declared in the schema's
  `loadedFromElsewhere` member: `{ kind: CHILD_JOIN, from, why }`, or
  `{ kind: AGGREGATE | BRANCH, from, why, decision }`, where `from` is a model name and
  `decision` names the entry in the decisions log. So each one is visible in the diff and found
  by one search. `from` is typed to the keys of the model owner table
  (`packages/shared/db/model-owners.ts`). `listResponse` takes only a Summary or a one-shape row,
  so an envelope it builds cannot carry Details, and it carries the one list. Beside the list it
  takes only declared members, each a plain value and never a second list or an object:
  `fromRows`, worked out from the rows of the same answer, with why; or `loadedFromElsewhere`,
  declared as a Summary's is (#4108; `ContestEntryListResponse` is the first use). A Detail is built by extending its Summary: it holds no optional field either, and a
  field its Summary already holds is refused, so a Detail cannot replace one. A route file on
  the typed route declaration (`typedRoutes`, `packages/core-api/src/core/typed-routes.ts`) takes
  only the reference `listResponseRef` makes from such an envelope as the 200 of a `list…` route.
  To see which routes are lists, the typed declaration takes only a literal operation id: a
  schema held in a plain constant, or a route given an explicit type argument, does not compile,
  and request types go on the handler's own parameter.
  A field both a row's own and declared as loaded, and a declaration with a blank reason or
  decision, are refused when the module loads.
- **Not held by the types.** The compiler cannot tell a field put in the wrong member, nor an
  approved entry from one nobody approved, nor what a declared field's own schema holds inside:
  a list declared under one `CHILD_JOIN` may itself carry a grandchild list or an optional field,
  so review opens each declared schema. Review reads each `decision` against the decisions log
  (`review-triggers.md` §11 *Reviewing data access*), and the repeating whole-code scan lists
  every entry. Nor do the types see what the query loads: the read's return type and its purpose
  comment say that (§5 *Every data call says what it is for*), and the query scaling test
  measures the statements (`testing-rules.md` §9B *Query Scaling Tests*).
- **Held by review for now: which route files are on the typed declaration.** A new route file
  starts on it. An existing module moves onto it as a whole, every list in the file with it, and
  no route in a moved file opts out. The older declaration still compiles, so only review sees a
  new file that uses it, until #4094's closing step deletes it and the typed form is the only one.

There is no lint rule, check script or list of excused routes for this, and none is added.

### The server says when to check again

Most reads have no timer: a page reads on load, after the viewer's own write, when something is
opened, and at most once when the viewer comes back to the tab. Where an open page must notice a change by itself, the API decides when it asks again
(the owner, 2026-12-28).

- **The answer carries the time.** A read that is repeated answers `checkAgainAt`, and null when
  there is nothing left to watch for. The page sets one timer from it and stops on null. It holds
  no interval, no threshold and no test of a status or a date to decide
  (`domain-model-conventions-rules.md` §17 *The web app holds no domain values*). The answer also
  carries the server's own time, so the wait does not depend on the device's clock.
- **The time is worked out for each request, never cached.** A cache shared between viewers keeps
  facts (the status, the lock time). `checkAgainAt`, the access check and anything about the viewer
  are worked out after it: a kept "30 seconds from now" reaches the next reader already due.
- **The repeated question is a small one about the page's own subject.** A contest page asks for the
  contest's status (`getContestStatus`), not for the whole contest, and reads the contest again only
  when that answer shows a change. Whether a page repeats its own answer or has a `/status` route is
  settled by `service-rules.md` §4 *An answer says what the viewer may do, and when to ask again*.
- **A page never polls something else to learn about its subject.** A contest page does not re-read
  an event, its field or its games to find out how the contest stands. A fact the page needs while
  it repeats is a field of the read it repeats; a change that read does not carry shows at the next
  load (telling open pages is #4083).
- **One repeating read does the work.** Before a contest is live that is its status; once live, its
  board, which also says when the contest is final. A page repeats a second read only for something
  it shows that the first cannot carry, such as the boxes other members claim on an open squares
  board.

The fixed intervals still in the web app are not a pattern to copy, and no new one is added: the
contest page's goes with #4095, the live boards' with #4097. The root
admin pages (the Findings count, Starting soon, Activity) have none: they read by the first sentence
of this section.

### OpenAPI Rules

- The live Fastify app is the source for exported OpenAPI, not a hand-written YAML file.
- `npm run api:validate` must stay green. Missing JSON response content is a defect, and so is a request body or response that is not a named component. It reads the built spec.

### Contract Output Is Built, Never Committed

- **The generated contract output is a build product.** `packages/contract/generated/` (the
  OpenAPI spec, the `hey-api` SDK, types, form schemas and query options, `api-types.ts`,
  `api-routes.ts`) and `packages/mock-contest-feed-provider/generated/` are built from the route
  schemas and are not in git. A committed copy of a derived fact is a second copy that drifts
  (`architecture-principles.md` principle 3), and two pull requests that each touched a route
  conflicted in it without disagreeing about anything. Do not commit these folders and do not
  hand-edit what is in them.
- **One cached step builds it**: each package's `generate` task in `turbo.json`, run for both
  by `npm run api:refresh`. Its inputs are the sources the output is built from (the API's
  routes and DTOs, the Prisma schema, the shared and contract packages), so the cache skips it
  when none changed, and it rebuilds whenever one did. There is nothing to keep fresh by hand
  and no freshness gate.
- **The step runs sources, and depends on no build.** The API's own code is typed against the
  output (an error's typed details, `API_ROUTES`), so the output cannot wait for the API to
  compile. The export runs the TypeScript sources of the API and the packages it imports
  (`tsconfig.sources.json`), which strips types without checking them. A new step that feeds
  the output must do the same; it may not import a package's `dist`.
- **Everything that reads the output runs the step first.** `build` and `typecheck` depend on
  it in `turbo.json`; the root lint, test, `rules:check` and `api:validate` scripts start with
  `npm run api:refresh`; `npm install` ends with it (the root `prepare`). A new root script
  that compiles, lints or tests does the same. CI builds it once, in the `contract-output` job, and
  every other job restores it (`.github/actions/contract-output`); an image build runs the
  step in its build stage.
- **What a reviewer reads** is the route schema and DTO diff, which is the contract's source
  and is in every pull request. `npm run api:diff` prints the built spec against the base's
  for a reviewer who wants the spec's own diff. It is a tool, not a gate.

### Route Source of Truth

- **The generated SDK is the route source of truth**, for frontend runtime code and for tests alike. Do not add manual path-building code when a generated operation exists.
- `packages/contract/generated/api-routes.ts` (`API_ROUTES`, exported from `@poolmaster/contract/sdk`) is **generated** from `packages/contract/generated/openapi.json` by `packages/contract/scripts/api-routes.mjs` (#212), as one step of the package's `generate` task. It is not hand-edited, and it is not "the source of truth" — it was described that way while it was hand-written, and it drifted into ten wrong paths and four dead routes. An operation the manifest names and the spec does not contain fails the step.
- **Do not add entries to it without the repo owner's explicit approval.** An entry is for a caller that genuinely cannot use the SDK — today the client-log transport, which needs `fetch` with `keepalive` and a `sendBeacon` fallback, and integration suites building `inject()` URLs. Entries are added to the manifest in the generator, never to the generated file.
- `clients/poolmaster/src/test/msw-api.ts` likewise derives its map from the built spec; it is not a hand-maintained table either.

### Validity / Compatibility Matrices Source of Truth

Small enumerated compatibility matrices — `(plays matches × contestFormat) → valid?`,
provider × sport, selection-mode-per-contest-format — **live in code, not in the database.**
The criteria for that choice, its tradeoffs, and the rejected alternatives are in
[ADR-0007](../docs/adr/0007-small-validity-matrices-live-in-code.md). A matrix is not a bare
const map: it is a field on the definition of the enum it is keyed by, read through that
definition's port (`domain-model-conventions-rules.md` §17 *A fixed set of facts is a
definition, read through a port*).

The one prohibition, stated here because it is a rule rather than a decision:

- **A validity matrix is a domain catalog, not a write permission.** It says which
  combinations are coherent, not which are implemented. Creation and mutation paths must
  gate against both — the matrix, *and* what the current configuration, scoring and UI
  contracts actually support.

---

## 3. No Mock Data in Application Code

This is a non-negotiable architecture rule.

- Application code must never ship mock data, fake data, seeded sample responses, or development-only fallback payloads.
- If an endpoint is missing or broken, surface loading/error/empty UI states. Do not hide the defect with fake data.
- This applies across backend services, web/admin hooks, pages, stores, mobile view models, and shared runtime modules.

Where test doubles are allowed to live is stated once, in
[`testing-rules.md §1B`](testing-rules.md) — it names the exact paths, which this file
previously restated in looser terms. That section covers the *other* route into mock data
in production: bending application code to make a test pass. This section covers shipping
fake data to users. They overlap on one case and are otherwise different rules; read both.

Related anti-patterns that are banned:

- `if (process.env.NODE_ENV === 'development') return mockData`
- `initialData: mockData` in TanStack Query
- `queryFn: async () => mockData`
- `catch { return mockData }`
- hand-built success envelopes that do not reflect the real domain payload

### Provider and Adapter Registry Discipline

Provider, adapter, and integration factories are production architecture.

Rules:

- **A provider supplies real data, and nothing simulates one.** Production source holds no
  mock or simulated provider in any environment: no adapter that makes data up, no branch that
  reads a provider's kind or state, and no admin tool that simulates a live feed (Derek,
  2026-11-23).
- **A provider is a licensed feed or the push provider** (Derek, 2026-12-14). The push provider
  is an ordinary adapter behind `SportDataProvider` whose reads return documents a root admin
  loaded through one route of the API, in the normalized shape every adapter already returns.
  The same sync jobs read it, so a loaded league gets the same writers, findings, runs, events
  and audit as a fed one, and no code may tell the two apart. It is chosen only by a
  model row, with no default and no fallback. It is never all or nothing: a later provider may
  take some leagues or some kinds of data, so a league selects one provider per sync kind
  (events, field, scores, roster, box scores; one `sport_league_sync_providers` row each), with
  no priority order and no merging of two providers' values. A root admin chooses it per sync,
  or one provider for every sync it offers, through `PUT /sport-leagues/{id}/sync-providers`
  (#3288); every other sync needs an events provider, and code asks a kind's provider only
  through `syncProviderOf(league, kind)`. Its provider rows are named
  for who stands behind the data (data we curate from published sources; test data), never for
  a sport or a kind of data. **Production holds no test data of any kind** (Derek,
  2026-12-14): test data lives only on QA and test environments. The test data provider's row
  is not seeded in production, and the API refuses there the making of its row, a load for it
  and the creation of a test slot (403 `TEST_DATA_NOT_ALLOWED`; which environments allow test
  data is `allowsTestData`, one answer per named environment). A start-up refusal when
  production holds such a row is decided and not yet built. The provider for data we curate is built
  (#3282): its rows, documents and load route are described in `docs/LIVE-SPORTS-DATA-SYNC.md`
  §1 *A provider of loaded documents*. This is what the mock provider was not: it
  takes real data from a person, generates nothing, and the core knows nothing about it.
- **Replays of a feed live in test code.** Recorded provider payloads, fake provider servers
  and fixture catalogs are test infrastructure under `tests/` (`rules/testing-rules.md` §1B
  *Forbidden Application-Code Patterns*), injected by the test, never selected through
  production configuration.
- The provider registry is driven by explicit runtime configuration, not by a hardcoded
  single provider id.
- Adding a new provider means updating the registry, configuration, validation, startup
  logging, and tests together.
- Missing provider configuration surfaces as disabled ingestion or a typed
  startup/configuration error, never as a fallback to another provider or to fabricated data.
- **Tests inject their fake provider through the app.** `buildApp` takes a provider factory
  (`buildSportDataProviders`); production passes none and builds from the Provider rows, and a
  functional or integration test passes one that adds its fake. No environment variable selects
  a provider.
- *Status:* `packages/mock-contest-feed-provider` predates this rule. It is test infrastructure
  only: production source never imports it (ESLint `no-restricted-imports` on
  `packages/core-api/src`), the QA deploy no longer ships it (#2039), and the module itself is
  removed by #1981. Add nothing new that uses it.

### Provider calls are rate limited and resilient

Every call to a provider goes through one governed client per provider, so no sync path can
spend the provider's rate on its own or hammer it when it pushes back.

- **Each sync process limits itself locally.** Its share of the rate is the provider's
  `requestsPerMinute` divided by the job pool's maximum task count, held in configuration
  and process memory. No database call is made per request to check a shared budget.
- **One resilience library governs retries** (cockatiel). A 429, a 5xx response and a
  timeout are retried; on a 429 or 503 the client waits for the provider's `Retry-After` when
  it is sent, and otherwise backs off exponentially with jitter up to a cap. Any other 4xx is
  not retried. Code never writes its own retry loop or sleep around a provider call.
- **A circuit breaker per provider** opens during a storm of 429s or failures and pauses every call to
  that provider for a short time, so the sync stops spending rate it cannot use; the jobs
  waiting on it retry once it closes.
- The rate, the cap and the breaker's thresholds are settings on the provider, never
  constants per sport or league (`rules/domain-model-conventions-rules.md` §17 *Rules Live
  In The Model, Not In Code*).

---

## 4. Service Topology

All backend services are TypeScript services with explicit module boundaries.

| Module / Surface | Responsibility |
|---|---|
| Core API | Auth, leagues, invitations, contests, squads, participants, events, scoring, standings, history, config, and root-admin operations |
| Draft module | Draft session lifecycle and draft engines inside the monolith |
| Scoring module | Scoring computation, standings rollups, and event-consumption logic inside the monolith |
| Ingestion module | Sports-data provider ingestion and provider/status operations inside the monolith |

### Architectural Rules

- The principles, the order a rule is enforced in and the target shape are
  `architecture-principles.md`. It wins where this file disagrees.
- Keep domain modules isolated behind services and mappers.
- Route handlers do not return raw Prisma models.
- Database access is an adapter's alone: a service calls a port, a route calls a service
  (`architecture-principles.md` §4 *The target shape*).
- Cross-module communication is a typed service call. The composition root hands the calling
  module the other module's service. Work that follows a change goes through the domain event
  handler map — see *Follow-up work is a domain event handler* below.
- League isolation must remain explicit in request context and persistence boundaries.
- **Dependency direction is one-way: `packages/contract` imports no other package of this
  repository, and `packages/shared` must never import from `packages/core-api`.** The contract
  is what the service and the web app both depend on, and shared is what the service's modules
  share; an import in the other direction makes one depend on its own consumer, and the
  package stops being shareable. Circular dependencies between any two
  packages are a defect, not a style preference — they break incremental builds and make
  module initialisation order load-bearing. `import-x/no-cycle` is the mechanical check for
  the circular half; the direction rule needs a reader.
- **Do not land `TODO` markers or half-implementations for work you intend to do later.**
  A `TODO` in merged code is untracked work with no owner and no deadline, and it is
  invisible to the tracker. If the work is in scope, finish it; if it is not, open an issue
  and let the issue carry it.
- **One code path per piece of business logic, however many callers reach it.**
  When the same behavior must be triggered from more than one caller — two
  route lanes (admin vs. sync), an admin-initiated action and a
  system/scheduler-initiated one, a manual trigger and a scheduled one — the
  behavior lives in one shared function/service, and every caller invokes
  that same function. Do not give each caller its own copy of the logic,
  even a thin one; copies drift silently, and a fix or a new branch applied
  to only one copy is a defect the moment a second path exists. This is the
  backend mirror of the rule of two (`react-ui-rules.md` §5 *Where Page Code
  Lives*) — apply it the first time a second caller needs
  behavior a first caller already has, not after it has drifted twice.
  Example: `EventLifecycleService.applySportEventStatusTransition` is the
  one place `SportEvent.status` is ever written, called identically by
  provider-driven ingestion, a root admin's slot action, and the automatic
  lifecycle scheduler — each caller supplies a different `actor`, not a
  different implementation. `ContestLifecycle` is the same for
  `Contest.status`: the event lifecycle, settlement and contest management
  each move a contest through it, never through the repository's
  `moveStatus` directly.

### Follow-up work is a domain event handler

A write that sets off work beyond itself describes what changed as a typed `DomainEvent` and
takes its follow-up jobs from the one handler map, `DOMAIN_EVENT_HANDLERS` in
`modules/domain-events` (#1946). The map is exhaustive over `DomainEventType`, so every change
says what follows it, even if that is nothing. A handler only collects background jobs: it may
read, but it never writes, sends email or calls another module's write. The writer collects
before its write (`DomainEvents.collect`, or `collectEach` for a guarded batch write that learns
inside its transaction which rows moved), writes the jobs in its own transaction and calls
`queued()` once it has committed, so a change that commits always has its follow-ups and one
that fails or loses a guarded race has none. A job handler that changes state describes its own
change the same way, so a chain of follow-ups reads in the map, not in handlers. Each handler
lives beside its job's builder in the module that owns the job; the map only imports them, and
`DomainEvents` is built once in the composition root (`composition/app.ts`) and passed as a required dependency.

An event's derivations (`modules/events/event-derivations.ts`) may raise a domain event for a
kind of write the writer reported (an `EventWrite`), in that writer's unit of work and once per
event; they never decide the change themselves, so the writer's report is the one statement of
it (#3913: `MATCH_SIDES_CHANGED`, `GAME_CANCELLATIONS_CHANGED`).

A module that needs another module's result now (a read, a validation, a write in the same unit
of work) still calls that module's service directly. A handler is for work that can happen after
the write.

**A service is never handed the job queue** (`architecture-principles.md` §4 *The target shape*).
A job starts three ways only: a domain event's handler; a sweep on a timer, or an admin or
webhook route, that the composition root handed a job starter; or a running job's own return
value, its next run and its fan-out, which the runner queues. A job that splits into one job per
contest or league raises a domain event or returns the fan-out; it does not call the queue.

The types hold it (#3152): a service is given `JobRequests` at most, which builds a job and
queues nothing, and answers the job to the route or runner that starts it; only the composition
root hands `JobStarter` (`enqueueAll`, `enqueueRequestReturning`, `requeueFailed`, `requeueFailedItem`), to the sweeps,
the admin and webhook routes and the runner. No lint rule or marker stands in for this. The one
service still handed a queue, the contest service's stale-board rebuild, waits on #3114.

**A sweep finds and queues; it writes nothing else** (#3415). Each clock-driven kind is two parts
the composition root builds apart: the sweep, given only its due reads and `JobRequests &
Pick<JobStarter, 'enqueueAll'>`, which works out what is due and queues one job for each; and the
job's handler, given the writers and the email sender, which goes only into the runner's handler
table. A sweep's types hold no writer and no sender, and where a sweep and its job ask the same
question (who is due) they share one read-only finder rather than one class with both parts
(`CommissionerNoticesDue`). A write that comes due on the clock is a job of its own the sweep
queues (`MOVE_ENDED_PLANS_TO_FREE`). A sweep that must reach every row of a growing table reads
it a page at a time on the primary key, never at an offset (#2825): the timer's pass reads the first
page, and a full page queues the next page as a job of its own, carrying the pass's moment and the
last id, so no unit grows with the table and a failed page fails alone (`COMMISSIONER_NOTICES_PAGE`).
The one named exception is the nightly cleanup: each
`NightlyCleanupStep.purge` deletes what its retention no longer keeps, its delete port handed to the
step explicitly by the root.

The map is static and typed. There is no runtime subscription, no string topic and no handler
that a reader of the map cannot see. A domain event type names a model entity and its change,
never a sport or league, and a handler filters only on the event's model fields
(`domain-model-conventions-rules.md` §17 *Rules Live In The Model, Not In Code*). The delivery
is the `background_jobs` table, the transactional outbox; moving it out of process changes the
delivery, not the map (`docs/BACKGROUND-JOBS.md` *Scaling out*). The bus #261 deleted had
publishers and no subscriber; this map exists because its handlers do.

### Derived facts are not follow-ups

A fact derived from a write, bounded by the write's subject and needing no call outside the
process, is written in that write's own unit of work, never by a follow-up job (#3111). A reader
then sees a result and everything it moves together or not at all, and no chain of refresh jobs
can leave a slot finished under an event still in progress. For sport events the one owner of
these facts is `EventDerivations.afterWrite(sportEventIds, wrote)`
(`modules/events/event-derivations.ts`), which takes a set of events and what the write changed
in them (`EventWrite`), and runs in order: the slot dates, lock times and tiebreaker games that
change can move (its one exhaustive `STEPS_FOR` table, each step once, in that order), then the
slot statuses, the events' statuses (from the events and slots the slot step read), and the Season
competitions (each with its phase) that its moved slots are in or, after a result in an event
that plays a FINAL, whose FINAL it plays. The statuses always run, and run last. Each step reads
once for the whole set and writes only what moved, by its owner's guarded write. A writer already
holding an event as its write left it passes it in, and no step reads it again.

- **The writer derives, and says what it wrote.** A writer names its change from its write's
  result (a Game moved into or out of CANCELLED is `GAMES_CANCELLED`, any other status move
  `MATCH_STATUS_MOVED`), never the steps it wants: `STEPS_FOR` alone says what each change moves.
  An admin result, a correction, a cancel, a kickoff, an event's creation, a slot window or a
  release derives in its own service method, after its write. A feed batch derives once per batch,
  in the score publisher or the schedule sync, for the events whose writes reported a change; a
  batch that changed nothing derives nothing.
- **A Game's player points follow its box score in the same unit.** The box score writer
  (`GamePlayerStatWriter`) scores the Games whose stat rows it changed, and those of a final read,
  through `GamePlayerScoreService.scoreGames`, the one writer of player points, in its own unit of
  work (#3118). The `SCORE_GAME_PLAYERS` job stays only for a rating run's Games scored under an
  older composite, which is league-wide.
- **Actions stay jobs.** The domain events the derivations raise (`SEASON_SLOT_STATUS_CHANGED`,
  `SPORT_EVENT_STATUS_CHANGED`, ...) still queue their actions through the handler map: settling,
  rating, crowning, going live, email. League-wide, cross-contest and provider work is a job too.
- **In transition.** A bracket write (`SportEventBracketService`) writes each new
  Game's lock in its insert (`gameLockOf`, the owner `refreshHeldEventLocks` also uses, #3376), but
  still dates its slots, works out its slot locks and tiebreaker games, and moves the locks of
  Games it re-times, by one job (`SPORT_EVENT_BRACKET_WRITTEN`, `REFRESH_EVENT_DERIVATIONS`), which
  calls `EventDerivations` as every other writer does (#4550): those are writes per round, which the
  request budget cannot hold; #2833 owns them. This one job also
  brings the event's statuses up to date, through `EventDerivations`; no other job does (#3119
  dropped the status refresh job types).

### Status bubbles up in the writer's unit of work

A status flows up Game → Match → Season slot → event (#2013), each step a guarded write by its
owner, all in the writer's unit of work (*Derived facts are not follow-ups*):

- **Game → Match** is the result writer's own: a Match's status is written with its Games in
  one transaction (a head-to-head result, a series rolled up from its Games, a FIELD round or
  race), because a Match result is validated as it is written. The write tells `afterWrite` what
  it wrote (`EventWrite`), and raises no domain event of its own: nothing but the derivation
  follows a Match's status.
- **Match → Season slot** is `SlotStatusService.refreshSlots`, which computes each slot from its
  Matches with `seasonSlotStatusOf`: one completion rule per scoring family (every Match decided
  for matches and races; the feed's final call for stroke play, whose last round is not known in
  advance). COMPLETED and CANCELLED are final; nothing reopens them on its own. A slot that moves
  raises `SEASON_SLOT_STATUS_CHANGED`. A finished slot no event plays takes no event either
  (`takesAnEvent`, #3505): the events import makes none on it and raises
  `EVENT_LISTED_FOR_FINISHED_SLOT` instead.
- **Season slot → event** is the `followEvents` step of `SlotStatusService.refreshSlots`, which
  moves the event to `sportEventStatusOfSlots` through `EventLifecycleService`, the one writer of
  an event's status, which raises `SPORT_EVENT_STATUS_CHANGED`. A draft stays a draft; its release
  derives its status in the release's own unit of work.
- **Season slot → Season competition → Season phase** is
  `SeasonCompetitionStatusService.refreshOfEvents` (#2158), the one writer of both: a competition
  takes `seasonCompetitionStatusOf` over its real Season slots (a test slot never moves it), and
  its phase follows at once with `seasonPhaseStatusOf` over its competitions that have one. A
  derivation only asks for it: the unit of work runs it once, as its closing step (§5 *What shares
  a transaction*, #4068), so a unit that moved slots reads both as they stood before it. Both
  move either way, as their slots do. A COMPLETED competition's champion is its FINAL slot's
  winner as the feed states it (`seasonChampionOf`); a derivation refreshes the competitions whose
  FINAL the event plays, so a corrected final moves the champion (`CHAMPION_CHANGED`), and a FINAL
  naming no single winner leaves it null (`CHAMPION_UNDETERMINED`). A move raises no domain
  event, since nothing follows it; a championship year closes by the hourly year check.
- **`autoLifecycleEnabled` off holds the slots and the event.** The slot refresh and the event
  refresh both do nothing, so neither moves with its Games. Only a root admin's slot action
  (`AdminSlotStatusService.setSlotStatus`, `POST /events/:eventId/slots/:seasonSlotId/status`,
  audited with `statusSetAt` and `statusSetByUserId`) moves a slot then. It derives through
  the one derivation (`EventDerivations.afterAdminSlotSet`, which takes the move and the slot it set together): the slot step
  leaves the event's slots as they stand, the set one as set, the event follows its slots at once through the same lifecycle writer
  with the `ROOT_ADMIN` actor, and its competition with it. A test slot started by hand kicks off at that
  moment, so its own lock and tiebreaker game are worked out again, and no other slot's. A later derivation recomputes the slot
  from its Matches as usual (`ADMIN_SLOT_STATUS_MOVES`). Switching it back on derives
  the event's statuses in the edit's own unit of work, so it catches up at once. There is no
  other way to set an event's status: `/transition` is gone, and an event follows its slots.
- **Season slot → contests**: a contest's window closes at its first covered slot's lock
  (`cutoffTiming`'s `FIRST_COVERED_GAME`: the earliest lock of the slots it covers on the event,
  #3078), never at a status. No status change queues `ACTIVATE_EVENT_CONTESTS`: the lock-time writer
  says `CONTEST_LOCKS_MOVED` when it sets or moves a lock, naming each lock written beside the one it
  replaced, and the go-live job then times itself for the next lock; a moved lock that had a value
  also tells the contests whose closing time it moved (#3440). A contest on a later slot of an event already under way still takes entries until
  that slot's lock.

An event covering a slot starts and completes when its slots do, never on the clock. A live
score is therefore accepted for a scheduled event too: the feed's first score is what starts its
Match, slot and event. The lifecycle sweep only takes contests live at their cutoffs on the
clock, so a late feed leaves no window open. An event covering no slot has no slot to move it:
it starts at its start date and completes at its end date.

### Background jobs run on one server task

Every API task starts the schedulers (the lifecycle sweep, the clock-driven email sweeps, the
provider loops, the email sender), and prod runs more than one task. So that a job runs once, not once per task (#1159):

- **A recurring job holds a job lock** (`core/job-lock.ts`, a Postgres session advisory lock on
  a connection of its own). The task that takes a job's lock keeps it from tick to tick and the
  others skip that job, until the holder stops and its connection closes. The sync scheduler
  tick holds one (*Scheduled provider sync is jobs*, below); a loop that only changes this
  process's own state needs none.
- **One recurring job per lock.** Work that sweeps every league (an email kind, a cleanup) gets a
  timer and lock of its own rather than a step inside another sweep, so a slow one never holds
  up the rest. Each runs on a `LockedSweep` (`core/locked-sweep.ts`): the lifecycle sweep, and
  each clock-driven email kind on a `DueNotificationsScheduler` (#845), whose kinds start
  staggered within the interval so they don't all reach the database on one tick.
- **A status change that triggers side effects is a guarded write** — `updateMany` where the
  row is still in the status it was read in — and only the caller whose write landed runs the
  side effects. `SportEventRepository.moveStatus` and `ContestRepository.moveStatus`
  are the models. The lock makes a race rare; the guarded write makes it harmless.
- **A queue claims its rows** (`FOR UPDATE SKIP LOCKED`, as the email outbox does) and needs no
  job lock: each task takes different rows.
- **Work a request starts but does not wait for is a background job** (`modules/background-jobs`,
  #1439), not `outsideRequest` around a `setImmediate`. The job is written in the transaction of
  the change that caused it, so a deploy or a crashed task never loses it; any task's runner
  claims it, and a throw is retried. Its handler is idempotent, because a lapsed lease runs it
  again. A recurring job stays a timer under a job lock: the table is for one-off work. A
  follow-up to a change is queued by its domain event handler, not by the writer (*Follow-up
  work is a domain event handler*).
- **Scheduled provider sync is jobs, never in-memory timers.** One scheduler tick, under its
  job lock, is the only timer: it decides what is due and queues one background job per unit
  of work, each with a dedupe key built from ids (a league, a Season, an event, a Game), never
  from a provider id string. The live sweep queues work for the Games that are due to start
  or in progress, not for whole leagues on a clock. How often each kind of sync runs comes
  from global settings per sync kind and season state (in season, off season), never from a
  per-sport or per-league schedule, a per-provider loop with its own `setInterval`, or a
  constant. So a deploy or a crashed task loses no sync work, every run is visible as a job,
  and the rate limit sees one queue. Today's per-provider loops predate this and are replaced
  by #1917.
- **A member's own action never queues a job of its own** (#1861). Work a member's write or read
  sets off that spans a contest or an event (rebuilding its boards, its emails) is queued once
  per contest or event, keyed so a waiting job absorbs the next ask (`dedupeKey`), never one
  job row per entry or pick: members' actions could mean millions of rows. That is why
  `JobTrigger` has no member value; such upkeep records SYSTEM.
- **Every job request names a dedupe key** (#3015), built from the ids of what the job is
  about (`<TYPE>:<id>`), so a double-submitted request, a retried write or a second sweep before
  the first job runs queues nothing more: the waiting job absorbs it. Where a second job does no
  harm (each carries ids the other does not, and running twice changes nothing), the request
  passes `dedupeKey: null` and the line before says why. The type holds it:
  `BackgroundJobOptions.dedupeKey` is required, so a request that names neither does not compile.
- **A job ends three ways, and never throws for one item** (#4476). Most jobs and syncs are not
  all or nothing, so a run has three ends, each a status its owner writes through its move table
  (the job runner for `BackgroundJob`, `ProviderSyncRunLedger` for `ProviderSyncRun`): completed
  (every item done), **completed with item errors** (`COMPLETED_WITH_ITEM_ERRORS`: it finished, some
  items were not done, each recorded with why), and failed (the run itself could not do its work:
  its source did not answer, its subject is gone, its one write failed).
  - **The handler answers, the owner decides.** A handler of a job type with items
    (`BackgroundJobTypeDefinition.items`) answers how many items were done and each that was not
    (`BackgroundJobOutcomeWithItems.itemErrors`). It never throws for one item: **throwing means the
    run failed.** The end is worked out once, by `endOfItems` (`packages/shared/domain/background-job-items.ts`),
    which the runner and the ledger both call: at least one item done and at least one failed is
    completed with item errors; none done and at least one failed is failed; no failed item is
    completed. No reader works an end out from a count: `itemErrorCount` and a run's `errorCount`
    are figures beside the status.
  - **A feed sync's rows are its run's, not items of its job** (#4494). A sync is one write in one
    transaction, so a row that cannot be used is set aside *before* the write, never by a savepoint:
    by the provider's adapter as it reads (`FeedRows`: the rows, and the failed rows beside them, is
    the port's shape for every provider), or by the sync's own check. Its run keeps each as a `FAILED`
    change row and the count (`errorCount`); its handler answers only how many were used and how many
    were not (`feedRows`), and the runner ends the job by the same `endOfItems`. A writer that reads
    something from a row's absence (a withdrawal, a last word, a finding resolved) has one function
    saying what it does not take while a row failed.
  - **A type with no items cannot answer item errors.** The handler's outcome type is taken from
    the definition, so it does not compile. No lint rule or check holds this.
  - **The failed items are audit data behind one typed codec** (`keptItemErrors`),
    on the job's `result` and the run's details, capped at 50 with the count carrying
    the rest. Nothing filters or counts inside them. What needs a person is a finding.
  - **What runs a job again is a fact of its type, and of why the one job was queued.** `rerunBy`
    says who runs a FAILED job of the type again: the queue (the runner tries it again after each
    wait of `rerun`), its schedule, or the person who started it (for both, the runner does not try
    again). A type a schedule runs again names every such schedule (`schedules`, each a `JobSchedule`),
    and a schedule's definition lists the types it queues: a definition that names a schedule which
    does not list its type does not compile. A schedule is whatever asks again for the same work
    for as long as it is still wanted: the sync tick, each timed sweep, and the look of a job
    waiting on its Games' final box scores. Another asker that asks again on its own timer goes to
    an architecture review before it is made one. The job says why it was queued (`startedAs`, a
    `JobStartedAs`, beside its trigger and never worked out from it): a run of its schedule, a
    person's own request for this work, or a follow-up to a change. For a type its schedule runs
    again, a run of the schedule waits for the next run, a person's own request (Sync now) is
    theirs to run again, and a follow-up is the queue's, since no schedule is sure to read its
    subject. The runner reads both through `whoRerunsFailedJob`, in the one place it marks a
    failure; it has no `if` on a job type or a trigger.
  - **The door that queues a job states why.** The job queue is handed out as doors, each stating
    one `startedAs` for every request it builds: the follow-up door (the domain event handler map
    and the services a write or a job queues through), a schedule's own door (the sync tick,
    each timed sweep with the jobs of its chain, and the final box score wait; it refuses a job type its schedule does not list)
    and the own-request door (a route's service whose request is "do this now"). What a door states
    is in its type (`JobDoor`): a sweep's dependency is `ScheduleRunJobs`, a "do it now" service's
    is `OwnRequestJobs` and the handler map's is the follow-up door, so handing any of them another
    door does not compile. There is no default and nothing is taken from the job that queued it.
    Only the composition root hands out doors. **A job that completed with item errors is not run again by itself**: a scheduled
    job's next run takes the same items again, and the rest are on Findings until a root admin's
    Retry, which runs the failed items on the same job, or Close.
  - **Every job type is safe to run again.** `safeToRerun` is required on every definition and its
    type is the literal `true`: a type that is not safe does not compile, and the runner has no path
    for one. The first that is not widens the type, builds that path, and comes to architecture
    review with its reason (`workflow-rules.md` §2 *Architecture review before a cross-cutting change*).
- **One cause on one subject is one job, and a set of subjects under it is its items** (#4476,
  #4552). Work for the same cause on the same subject is one job: a Season slot that finished is
  one settle job, and each contest covering it is a **job item** (`JobItem`, a row of `job_items`),
  not a job of its own. A split into more job types is kept only for a real difference in who does
  the work, when, or what happens on failure. Whether a timed sweep's jobs become one job with items
  is a cost check for that sweep, not a flat rule.
  - **Three steps, and the runner owns them.** A type whose items run together
    (`BackgroundJobTypeDefinition.itemsRun`) registers `{ list, item, close? }` (`WithItems`, in
    `modules/background-jobs/job-with-items.ts`). `list` names the items once, and the set is fixed
    there; each item then runs `item` in a unit of work of its own, in the item slots, with its own
    lease, tries and waits; when every item has ended the runner closes the job. The job's `step`
    (`BackgroundJobStep`) says where it is, and only the claim (`jobDueFor` in `DueRowClaims`) reads it.
  - **An item never writes a job's row and never lists items.** It answers what it did, the jobs
    it queues (`JobItemQueues`) or that it waits (`JobItemWait`), and the runner writes the item's
    end. Items have no items.
  - **Nothing reads the items to work out a job's end.** The runner writes the end once, at the
    close, from one grouped count of the job's own items (`jobEndOfItems`): every item done is
    completed, some failed is completed with item errors, every one failed is failed. There is no
    counter on the job that items raise, and no reader works the end out from item rows.
  - **One try mechanism.** Jobs and items share `JobTries` (what a throw, a wait, a lapsed lease
    and a permanent failure do); a second copy of those rules is refused in review.
  - **Every wait has a stated end, held by a type.** An item that waits answers `JobItemWait`,
    which carries when the wait ends and the words the item fails with then ("The contest never
    went live"): a wait with no end does not compile, and the runner, not the handler, fails the
    item at that end. The bound is a product value beside the rule it belongs to
    (`contest-status.ts`), not environment tuning.
  - **A close may run twice.** A lapsed lease or a throw runs it again, and so does a root
    admin's Retry of the job's failed items (#4495), so a handler's `close` is safe to repeat,
    like every handler.
  - **A failed item is run again on its own job** (#4495): Retry queues the failed items and no
    other, and the job closes again. Nothing queues a second job for them.
- **A job never calls the queue** (#3152). A handler whose run queues jobs (its own next run, or
  one job per contest, cup or league of its subject) builds the requests with `JobRequests` and
  answers them in `QueuesJobs`; the runner writes them with the job's outcome in one unit of
  work, so a try that throws or loses its claim queues none. Its next run is a request for its
  own type, with its own payload, time and dedupe key. A handler holds `JobRequests`, which
  builds and writes nothing; `JobStarter` (`enqueueAll`, `enqueueRequestReturning`) is for what
  starts work with no write behind it: a sweep, an admin or webhook route, and the runner.
- **A job payload holds only ids, the moment of the change and who asked** (#3014): the ids of
  its subject, the time the change happened (`settleAt`, `ratedAt`) and the person or run that
  asked. It holds no feed data and no fact a row already holds: the job reads those as it runs.
  No field is optional: a job that answers more than one question names its case with a typed
  `of` (`z.discriminatedUnion('of', ...)`, as `CROWN_DUE_CUPS` does), each case with its own
  required fields. The type holds it (#3416): `PayloadShapesHeld` in `background-job-payloads.ts`
  walks every schema in `BACKGROUND_JOB_PAYLOADS` (`payload-shape.ts`) and fails typecheck on an
  optional, nullable, defaulted or partial field (or `z.null()` in a union), a `z.boolean()`, a
  list of anything but ids, an open value or any other schema kind, its message the job type, the
  field and why. A payload changed in shape has a migration that rewrites the rows already
  written, or says why the jobs already queued still parse.
- **Every job records what started it** (`JobTrigger`, #1861), stamped by the entry point's
  scope and never by the caller (#3152): a root admin route (`ROOT_ADMIN` access) is ADMIN and a
  `COMMISSIONER` route COMMISSIONER, each with the person; a `WEBHOOK_SIGNED` route WEBHOOK; a
  `LockedSweep` SCHEDULE; a job's handler SYSTEM for what it queues, never the start of the job
  that runs. `BackgroundJobOptions` has no `start`. The scope is one `JobStarts` instance
  (`core/job-start.ts`) the composition root makes and hands only to those entry points (the
  request plugin, `lockedSweeps`, the runner) and, as `current`, to the queue; nothing a service
  can import opens one. The queue throws `JobStartMissingError` when no scope says, rather than
  guess. The scope travels with the async context: work begun inside it carries it, while a
  timer or callback registered outside it does not, so a job queued from one throws.
- **A table that grows without end gets a retention period and a nightly cleanup step**
  (`core/nightly-cleanup.ts`, #1175). The step lives in the module that owns the table, deletes
  in bounded batches with plain Prisma (`deleteInBatches`; `deleteInPages`, which pages by a
  cursor, for a step whose kept rows sit among the rows it reads, so a batch that deletes nothing
  is not its end, #3372), and is added to the one
  `NightlyCleanupScheduler`, which runs under its own job lock and logs one summary line per run. A
  step deleting rows another writer may change takes their row locks first, as the abandoned
  draft contest step does (#1195), and re-reads its filter under them, so a row that changed
  meanwhile is kept.

### A live provider sync is the source of its league's events

For a sport league whose provider sync is live, the sync creates the league's events, loads
their participants and keeps them current, and an event's status follows its dates. Admin
authoring and admin result entry are the fallback for leagues no provider covers and for
correcting a feed. What the model means by this is
[`domain-model-concepts.md`](domain-model-concepts.md) §1 *The sync owns a synced league's
events* and §1 *Seasons, phases and slots*.
A league with no provider is off, and a single wrong or missing value is filled or corrected
by a root admin as an override that the sync holds (`domain-model-conventions-rules.md` §17 *A fed value and an admin's override*): events sit in a Season and cover slots,
and their status bubbles up from the feed's Games. This section describes today's code, and is
rewritten by the slices of #1917 as they land.

What the code does **today**, while the follow-up tickets of #1723 land:

- A sport league is synced once a root admin selects its provider league
  (a `SportLeagueProviderMapping`, #1997; first #1725), read per sync kind through
  `syncProviderOf(league, kind)` (`SportLeagueSyncProvider`, #3288). On the Event list interval the sync tick (`SyncTick`, #2009) runs the admin's year import for each
  synced league, this calendar year and the next, so its events appear as linked drafts, then
  writes the provider's name, venue and dates over the league's linked events through
  `updateEvent` (#1727): every one before play, name, venue and end while in progress, nothing once
  over. Each event the sync creates is kept under the provider's id for it, a
  `SportEventProviderMapping` row under the league's selected provider mapping, and only the sync
  writes one (#2004): no admin links or unlinks an event by hand. An event made by hand has none
  and is a test event; the year import still creates linked events.
- The feeds that run on a schedule by default are live scores, for the events their provider has
  an id for. The field loop loads synced leagues' next events' fields always (#1726), and every
  linked event's when its switch is on; an admin can sync one linked event by its own id.
- A sync writes scores, the field and the field size, and on a synced league the event's name,
  venue and dates, a synced game week's matches from the provider's games, and the whole bracket
  of the NFL postseason (placing its reseeded rounds from the provider's games), of the NCAA
  men's tournament (from its First Four), of the NBA's, WNBA's, NHL's and MLB's playoffs
  (each series as one game) and of the World Cup's knockout stage (#1728). An admin still builds
  the College Football Playoff's and the women's NCAA brackets. Manage shows a provider-synced
  event's name, venue and dates read-only (`isProviderSyncedEvent`, #1729), since the provider
  wins over an edit.
- Status moves by the date-driven lifecycle scheduler or by an admin, never by a provider feed.

Building toward the sync owning a synced league's events:

- Sync-driven creation goes through the event service the year import uses (series, rounds and
  default tiers seeded the same way), and every new event is born `DRAFT`, as any event is.
  **A synced draft releases itself once every ready check passes** (Derek, 2026-11-18, #1823,
  superseding the October rule that release is always an admin's press): an hourly sweep queues
  one `RELEASE_SPORT_EVENT` job per synced draft inside its sport league's
  `autoReleaseDaysBeforeStart` window before its next slot to start (7 days unless changed;
  null turns it off; #2049), and the job
  releases through the same path as the manual button. The ready checks are judged on the server
  only (`modules/events/release-checks.ts`) and carried on the event read as `releaseChecks`; the
  web app words them and never recomputes them. A failed check's words come from
  `releaseBlockerWords` in the contract package, for the email and the event page alike; write no
  second wording. Each attempt's checks and values are the job's
  result, released or held. The manual "Release for contests" stays, refused by the same checks
  less those each check marks as holding only the automatic release (`holds`: rounds, provider
  links, contest setups) and the warnings that hold nothing (missing seeds before the window).
- **On a synced event the provider writes, and an admin's override holds one value.** A field
  the provider feeds for the event itself (name, dates, venue, participants, games) is written
  by every sync. A root admin who needs a different value makes an override, and the sync holds
  it and flags a disagreement instead of overwriting it or being blocked
  (`domain-model-conventions-rules.md` §17 *A fed value and an admin's override*;
  Derek, 2026-12-14, replacing provider-wins-always of 2026-11-13). Until a fact's slice of
  that rule lands, the sync still overwrites an admin's edit of it.
- Build it on the one adapter path (each read names its league by its feed scope, a schedule is
  read by Season), `match_keyword` and the shared writers. The
  retired `EVENTSCHEDULE`, `EVENTRESULTS` and rankings feeds and the provider-owned `FULL` scope
  stay removed; do not re-add them, put them behind a flag, or keep them as a fallback.
- Status keeps coming from the lifecycle scheduler reading the event's dates; the sync's part is
  keeping a synced event's dates current, not setting its status directly.
- A provider that has no field or odds feed for a sport or league is a normal empty state, not
  an error.

### League plans

What a league's plan allows (#943) is data: `PLAN_CONFIG` holds each plan's caps and the first
plan each feature starts at, and a root admin edits it. The one place a plan becomes caps and
features is the plan entitlements service in `packages/core-api/src/modules/plans/`; a check
asks it about a cap or a `PlanFeature`, never about a plan. `league.plan === LeaguePlan.FREE`,
an order comparison against a plan, or a `switch` on a plan anywhere else is a rule a root admin
cannot change, and `poolmaster/no-plan-branching` rejects it. A lower plan only stops new things;
it never removes what a league has. Every league read carries its `planEntitlements` (plan, caps,
features, and each locked feature with the plan that unlocks it) from the same service, so the app gates on a cap or feature it was sent, and
shows the plan's name to commissioners only. A plan change goes through `LeaguePlanService`,
which writes the league and its `league_plan_changes` row in one transaction.

A cap is checked live where the new thing is made, from `forLeague` at that moment, never
stored with the contest or entry, so a plan change applies to the next create at once. A count
that two requests can race for is taken inside the create's transaction under the row lock the
create already holds or takes for it (the entries-per-contest cap counts under the contest's lock,
the sports-leagues-a-year cap under the league's, when a contest is made in a season or moved into
one), never as a read before the write. The plan entitlements service is a required dependency of every service
that checks one, passed from the one instance the composition root builds; there is no default for a test to
fall back on.

### Sport extension

A fact about a sport, a league or a Season is data in the model, set once (by migration, by
the feed, or for a league's next Season by a root admin) and returned by the API (`domain-model-conventions-rules.md` §17 *Rules Live In The
Model, Not In Code*; `domain-model-concepts.md` §1 *Seasons, phases and slots*). Behaviour that differs is the scoring family's. Nothing else
varies by sport, so a new sport or league is added by migration rows and, at most, a scoring
family, never by finding guards scattered through the code:

- **The model holds the facts.** Who competes and how a league is scored are the sport
  league's (`SportLeague.participantType` and `scoringFamily`, both required). Phases, slot
  definitions and their match format, whether games can end level and their period unit are
  slot definition rows. Seasons, their names and championship years are Season rows. Each is
  read from the row or from the API's answer, never worked out again in code. Every event
  carries its league's family and participant type, so a reader of either reads the event's
  own value (`eventSportDefinition(event)`), never `getSportDefinition(event.sport)`. Whether
  an event plays matches is its slots' match format (`eventPlaysMatches(event)`, #2008). No event has a parent event; the Clutch Card is a contest
  type on the parent league.
- **The sport registry is frozen and shrinking.** `packages/shared/domain/sports/` is what is
  left of the old design, which kept per-sport facts in code: default tournament format,
  default round count, round labels and round-name arrays, period layouts, pick'em and
  shoot-out flags, contest types and scoring definitions. Each is a model column or row in
  the league model plan, and the slice that owns it deletes it from the registry
  (its retired names entry, in `scripts/retired-names.json` or a ticket's file in `scripts/retired-names/`, names the owner of each). Until then **nothing is added**: no
  `SportDefinition` field and no new export from the folder (`rules:check:sport-registry-frozen`
  fails on either), and no new reader of a retired one (`rules:check:retired-names`). A fact a
  new feature needs about a sport or league goes in the model and comes from the API. What a
  sport's audience calls things (golfer, tournament, "Cut") is a display string,
  `sport.<SPORT>.<role>`, read through `sportWord` or `sportVocabulary` (`rules/ux-rules.md`
  §16 *Display Strings*), never registry data.
  `SPORT_DEFINITIONS` stays a `Record<Sport, …>` while it exists, so a sport added to the enum
  fails the build until it has an entry; the `Sport` enum and the validity matrices are not a
  write permission (§2 *Validity / Compatibility Matrices Source of Truth*).
- **The sport's scoring family** holds what is behaviour: how results are stored, scored and
  shown. Several sports share a family (golf is stroke play; basketball, American football,
  hockey, baseball, soccer and tennis are head to head; races are finish position), and each family owns one set of result
  extension tables beside the cross-sport event core. Never one table set per sport. An
  entry's settled total is not one of them: it is one integer in every family, read through
  the contest's scoring definition, so it lives on `ContestEntryStanding.totalScore` and a
  family adds no settled-total table. Each family's backend module lives in its own folder
  under `packages/core-api/src/modules/scoring-families/`.
  A family scores the field per contest, given that contest's scoring settings (its scoring
  configuration's typed settings row for its definition, #2018; a request's settings are checked
  by `PARTICIPANT_SCORING_SETTINGS_SCHEMAS`), returns each participant score
  with a detail keyed by family, and declares the one live-score category it accepts, or none.
  Built: stroke play (golf), finish position (horse racing, auto racing, cycling, running),
  and head to head (basketball, scored by knockout round points). Head to head's results are its
  bracket (`SportEventRoundMatch`), part of the event core rather than a family extension table,
  since pick'em reads the same matches. Finish position's admin results entry (the finishing
  order) and head to head's match results live in their folders; golf's score corrections predate the
  folders and live in `modules/golf`. Each refuses an event whose sport league's family does not
  keep its results with 422 `EVENT_SCORING_FAMILY_MISMATCH`.
  Settings a definition cannot default (a points table) are required on contest setup rather
  than invented.
  A family's results reach the shared contest screens as one block of its own on a pick
  (`ContestEntryStandingPickDto`: `golf`, `race`, `knockout`; a composite total has `composite`),
  filled by its case in the API's `pickDetailOf` and null on every other family's picks. The web
  reads which family it shows from the block, in `SCORE_BLOCKS`
  (`clients/poolmaster/src/features/contests/components/scoring-families/entry-lineup.ts`), a record of every
  block the API can send, so a block with no columns there does not compile.
  Manage has no per-family results entry: one set of Manage event, field, tier, participant
  and sport league pages serves every sport under `/manage/sports/:sport/`, and an event's
  results come from its feed, or from the test-data loader on a test event (#2008).

The rules that keep it that way:

- **Never branch on a particular sport elsewhere.** `x.sport === Sport.GOLF`, a comparison
  of a sport to a string, or a `switch` on a sport, outside the registry and scoring-family
  folders, is the bug this structure exists to prevent. `poolmaster/no-sport-branching`
  rejects it. Put the difference in the model or the family, never in the registry (frozen,
  above). Finding one sport's row
  among several is a lookup (`findSportRow`), not a branch.
  The design rule behind it is `workflow-rules.md` §1 *One global solution, never one sport's*.
- **Every `switch` over a union or enum is exhaustive.** Name every member, or end in
  `default: assertNever(value)`. A bare `default` lets the next sport, family or live-score
  category fall through silently; `@typescript-eslint/switch-exhaustiveness-check` rejects it.
- **Shared screens use the sport's words.** "Golfer", "tee time" and "Cut" are golf's display
  strings (`sport.GOLF.<role>`), not words in a component every sport renders.
- **Which contest templates an event offers is decided in one place.** A template is offered on
  an event when its sport matches, its sport league is the event's or none, and its event type
  is the event's kind of event or none: `isTemplateOfferedOn` in `@poolmaster/shared/domain`.
  Create contest and the test-participants loader both choose templates through it; anything
  else that picks templates for an event calls it too, never a filter of its own (two copies
  once disagreed, and the loader built contests no week of games could host).
- **Add a sport, family or enum value only with the code that serves it.** An unbuilt value
  is dead code. The `add-sport` skill sequences the work.

---

## 5. Project Structure and Layer Boundaries

**The layout is not documented here** — the filesystem is the source of truth, and a tree
in a rules file rots on the first directory that moves. What follows is the part the
filesystem cannot tell you: the constraints on where things are allowed to go, and what each
layer is forbidden to know.

### Structural Rules

- Tests remain outside production `src/` folders unless there is a deliberate package-local test convention already in use.
- Generated API artifacts live under `packages/contract/generated/`.
- The PoolMaster web app consumes the generated SDK through the contract package
  (`@poolmaster/contract/sdk`).
- **The contract package.** `packages/contract` (`@poolmaster/contract`) is what the API and
  the web app both name, and nothing else (`architecture-principles.md` principle 4):
  - It has exactly six entries: `.` (enums and their order lists, the API's error codes, the
    brand, static image paths, and formatters that only word a code or a number the API sent),
    `./display-strings`, `./sdk` (the generated SDK, its types, its fetch client and the
    generated `API_ROUTES` table), `./sdk/query-options` (the generated query options, apart so
    that a caller of the SDK outside the browser never loads React's query library),
    `./sdk/schemas` (the generated zod definitions of the published components, and nothing
    else, which a form reads its bounds from; they carry no refine, custom message or string
    rewrite, so a cross-field rule is the API's refusal on submit and a form trims its text
    through one `formText`) and `./sdk/openapi.json` (the generated spec, read only by the web
    app's test set-up). It has no wildcard entry, so a file inside it cannot be imported on its
    own. Everything under `./sdk` is generated; a new entry outside `.`, `./display-strings` and
    `./sdk/*` needs an architecture review.
  - It holds nothing that decides, limits, filters, sorts or derives: no status group, no
    default, no bound, no rule over an enum. Such a fact lives with its owner in
    `packages/shared/domain`, and reaches a screen as an API field. A formatter
    here takes resolved values, typed by what it words (`ContestRulesWords`), and has no
    default, fallback or derivation. The one exception is `englishLocaleFor` (#3347), which
    works out the locale dates are worded in from a reader's locale, with an `en-US` default and
    an `en-150` fallback: it only words dates, the API (for a member's `displayLocale`) and a
    signed-out page (from the browser's locale) both need it, and it decides nothing a member's
    data could change, so it has one home here rather than a copy on each side.
  - It imports only itself, `i18next` and `zod` (for `./sdk/schemas`). `packages/shared` depends on it; it never imports
    `packages/shared` or `packages/core-api`, and lint refuses either, by package name or by a
    relative path out of the package (`eslint.config.js`).
  - `packages/shared/domain`, `packages/shared/display-strings` and `packages/shared/api-routes`
    re-export it, so the API's imports stay as they were. The web app imports the contract
    itself, never those re-exports: its only workspace dependency is the contract, and lint
    refuses an import of `@poolmaster/shared`, the API, an undeclared package or a relative path
    into another package, with no exception. A config file or script imports it by its package name, never
    by a relative path into `packages/`; `turbo` builds it before `dev`, and the web's own
    aliases point the app and its tests at its source.
- Do not create parallel handwritten clients when the shared generated client can be extended with thin app-specific configuration.

### The two rules that hold the layering together

Everything below is a consequence of these.

- **Arrows into `domain/` only ever point inward.** `packages/shared/domain` imports
  nothing — not Prisma, not Zod, not Fastify. Ports are written in terms of domain types,
  DTOs in terms of domain enums, adapters translate rows into domain objects. Nothing
  translates the other way. The package-level half of this is in §4 *Service Topology*:
  `packages/shared` must never import from `packages/core-api`.
- **The contract is generated, in one direction.** Routes declare Zod schemas, the contract
  package's `generate` task boots the app, writes `openapi.json` and from it the SDK and the
  TypeScript types, and the webapp imports those. None of it is committed (§2 *Contract Output
  Is Built, Never Committed*). The webapp never hand-writes a request shape, and the
  service never hand-writes a client. The chain is in §2 *Contract-First API Architecture*.

### The service, layer by layer

Each layer is stated as what it owns, what it is forbidden to hold, and the suite that
proves it — a layer whose tests live somewhere unrelated is a layer whose boundary nobody
can see. The suites themselves are governed by `testing-rules.md` §2 *Test Layers*.

| Layer | Owns | Must not hold | Proved by |
|---|---|---|---|
| `shared/domain` | The fields an entity has; the values its enums may take; the rules, as pure functions over loaded values; the static definitions | Storage (`passwordHash` is deliberately absent from `User`), transport, authorization. **No imports** | Unit tests over the vocabulary itself — that the enum a DTO validates against and the enum an adapter maps to are the same enum. Prisma surfaces enum *member names* (`TWELVE_HOUR`) while the domain holds *values* (`12H`), so this is a real check, not a tautology |
| `shared/db/ports.ts` | One interface per aggregate, written entirely in domain terms; queries named for the question they answer | Paging (`domain-model-conventions-rules.md` §16 *No Paging In The API*), Prisma types, secrets | Nothing of their own. They are interfaces; their tests are their adapters' |
| `core-api/src/adapters` | `where`, `select`, `orderBy`, row→domain mapping, the null/undefined boundary. The only place that knows a Prisma row, and the only place enum mapping happens | Business rules, authorization, anything spanning aggregates | Integration tests against **real Postgres, no mocks**. This is the one layer where a mock proves nothing |
| `core-api/src/modules/<object>` | The operations: guards and their order, idempotence, what shares a transaction, which side effects follow a write, which typed error each failure raises | HTTP — a service never sees a `request`, never sets a cookie, never picks a status code. A Prisma client, a Prisma call or a job queue. There are no exceptions: a multi-table operation is one repository method, and credentials have their own small port | Unit tests per service, with port fakes |
| `core-api/src/mappers` | One projection per contract shape, the Detail's calling the Summary's: field selection and `Date → ISO string` | Anything conditional on the caller | The contract-verification suites, which parse real responses against the DTO schema — a stronger check than asserting a mapper's return against a literal |
| `shared/dto` | Zod schemas, their inferred types, and the `registerSchema` call that publishes each as a named OpenAPI component | Viewer context (below); per-caller variants | Unit tests over the generated artifacts: that every registered component is published, and that the generator emits `| null` where the schema says nullable |
| `<object>/routes.ts` | Path, method, schema refs and the route's declared `access`. It receives its services | Logic, and construction: a route file builds no adapter and imports neither the Prisma client nor an adapter (the dependency-direction block in `eslint.config.js`). A route declares; it does not decide or wire | Contract-verification integration (does the response still match its schema) and functional suites driven through the **generated SDK** (does the published contract and the client still agree) |
| The composition root (`core-api/src/composition/`: `owners.ts`, `model-owners.ts`, `services.ts`, `app.ts`, called by `index.ts`) | Building every adapter once, in its owner's builder in `owners.ts` (*One owner loads each kind of data* below), whose result names each one by its port; `buildOwners` hands each builder the client without raw statements (`RepositoryClient`, `core/repository-client.ts`) and builds the lock code (`RowLocks`, `DueRowClaims`) with the full client, handing it to the builders whose adapters take a lock or claim due rows (`service-rules.md` §5 *Prisma and Persistence*); building every service, job handler and scheduler and registering every plugin and module, in `composeApp(app, owners, edges)`, which starts nothing and takes every edge of the process (the clock, the environment, the job lock, the provider registry, the process-wide caches) as a required argument; and handing the owners' named readers and writers, the clock, the domain events and, to sweeps and the admin and webhook routes only, a job starter. The only place that knows both an interface and its implementation. The root calls a service's constructor itself, in one place per service: `composeApp`, or for a service a test also builds by itself an assembly function in `composition/services.ts` (`buildXService(adapters, deps)`, where `deps` is the service's own `Deps` type without its ports) that `composeApp` and the test both call, the test with the doubles it needs. `index.ts` builds the process's edges, calls `composeApp`, and alone starts the job runner, the schedulers and the listener; the integration suite's app (`tests/integration/helpers.ts`) calls the same `composeApp` with test edges and runs the handlers it lists from the map `composeApp` returns. Neither file constructs a service or an adapter. A read cache a route keeps is built by the root and handed in as a required option, keyed from the route's typed query. A module keeps a `wiring.ts` only where it assembles something of the module's own from ports (several services that share dependencies, or a closure over a reader); it takes the service's own `Deps` type, builds no adapter, and imports nothing from `adapters/`, `composition/` or `@prisma/client`. A module that needs another module's service receives it as an argument | Logic. `composition/owners.ts` holds constructions only, one per adapter class, each declared as its port | The app starting: every suite that boots the real app (functional, browser, full season) fails if a service is handed the wrong thing, and the compiler refuses a missing or mistyped port |
| `plugins/` and `core/` | Cross-cutting Fastify plugins; process-level helpers with no domain content | Domain content. Root-admin operations live in the module of what they administer — `admin` is a permission, not a place | The suites of whatever they cut across |

**One owner loads each kind of data (#3975).** Every Prisma model has exactly one owner, named in
the model owner table (`packages/shared/db/model-owners.ts`, checked against `Prisma.ModelName` in
`composition/model-owners.ts`), so a new model
does not compile until it is given one, and there is no shared or catch-all owner. An owner's
adapters are built in one place, its builder in `composition/owners.ts`, which is handed
`ClientFor<owner>`: the repository client with that owner's model delegates and no other, so a
query on another owner's table in one of its adapters does not compile. The builder returns only
named readers and writers, and they are all anything else can hold: a service of any module, the
owning module's own included, is given a reader or writer (usually a `Pick` of it) and never an
adapter, its client or a port wider than its question. A reader is the port itself where each of
its methods already answers one question with a type shaped for it; a reader class is written only
where the answer is computed from rows or joins reads, never to forward a call. A read that needs
another owner's facts asks that owner by id and joins the answers in a service or reader class
(`LeaguePollSizes` asks the sport catalog which provider league a league's events come from, and
the providers each one's poll size); a return type carries another owner's ids, never its rows.

A reader reaches another owner's table in a query only in these three ways. Everything else that
crosses owners is asked of that owner by id.

1. **Up to a parent.** A reader may join up from its own row along a required many-to-one
   relation to its parent's row in another owner's table, through a select fragment that owner
   exports, mapped by that owner's function. The fragment holds only that parent row's own
   columns, and no relation beyond the next required parent. Up only (an event to its Season and
   sport league; an event slot to its Season slot and slot definition; a field row to its
   competitor), never down to children and never sideways. An optional parent may be joined the
   same way when its null has one meaning the schema states (the parent is gone), and the answer
   then says null rather than standing in a value (an invitation to its sender); the reader's own
   row is still answered, and it filters or orders on whether the parent is there only by its own
   foreign key column.
2. **The ids of a linked row.** A reader may read, through a fragment the other owner exports,
   the ids only of a row linked one-to-one (or zero-or-one) to a row it already reads (a Season
   slot's event slot and its event id). No other column of that row.
3. **Filters, orders and counts.** A reader may filter on another owner's keys (its id, or a
   foreign key column) inline. A filter, an order or a count on any other column of another
   owner's table is written by that owner and exported by name (a `where` or `orderBy` fragment
   with its purpose comment), so the meaning of the condition lives in one place.

Each exported fragment's comment gives its purpose and "Don't use for". Anything else that
crosses owners in one statement needs a time measurement on a realistic size, joined against
asked apart, with the numbers in the PR and in the read's comment; a count of database calls
alone does not justify it. The sport catalog's fragments (`adapters/event-season-select.ts`) are
the built example (#3993). Review holds this, with the list
`scripts/data-access-scan/foreign-joins.mjs` prints; `ClientFor` holds which tables a reader may
query directly and does not see a nested select.

**An adapter writes only its owner's tables: it
names another owner's row by id, and never creates, connects, updates or deletes it through a
relation.** `ClientFor` holds that too: in the data of every write of an owned model, a relation
field that leads to another owner's model is `never`, at any depth, so the nested write does not
compile; a foreign key id and a nested write of the owner's own rows do. Where two owners' rows
must be written together, the service calls both owners' writers in one unit of work; if that is
awkward for rows always written as one thing, the owner table is wrong and is what changes. Two
ways of reading another owner's table from an owned model are not held by the compiler, so review
holds them (`review-triggers.md` §11 *Reviewing data access*): a nested `select`, `include` or
`_count` through a relation, and a relation call on a query (`findUnique(…).relation()`). A write
that must change another owner's table in the same unit of work is handed that owner's named writer
by the root. The narrowed client is derived from `RepositoryClient` by mapping, so it only takes
abilities away; the root makes it with the one cast of the hold (`ownedClient` in
`composition/owners.ts`), and no adapter or owner builder casts. An
owner that asks another is built after it, so two owners cannot need each other. Every repository,
reader and writer is built by its owner's builder and nowhere else, with no list of exceptions;
review refuses a new adapter built on the whole `RepositoryClient`, which could query any table.
The week's stored poll (the events owner's `weekPolls` and `weekPollWriter`) is the built example.

One owner may split its own client further where one part must never write another's rows. The
contests owner's contest adapters hold `ContestClient` and its template adapters `TemplateClient`,
neither of which has the other's tables, and the rules and scoring tables both use are written
only through `ContestConfigurationRows` or `TemplateConfigurationRows`
(`adapters/configuration-rows.ts`), each fixed to its own kind.

### Traps in the service layers

Each of these was a real defect, and each reads as plausible code.

- **A port with no implementation is worse than a missing port.** `UserRepository` was
  declared and exported for months with zero adapters and zero consumers, so every user
  query went straight to `prisma.user` and from there to its own result shape — two services
  accumulated 36 and 26 raw calls. The port looked like the convention was being followed.
- **A mapper's declared return type is the check.** `mapLeagueMembershipToDto` had none for
  months, which left `LeagueMembershipDto` a registered OpenAPI component with nothing
  type-checked against it: a field added to the schema or dropped from the mapper compiled
  either way, and the shape held together only because Fastify's serializer dropped unknown
  keys.
- **Exhaustive `Record`s, not switches, for enum mapping** — so adding an enum member fails
  the build in the adapter instead of falling through to `undefined` at runtime. The
  worked example: mapping a `null` through an enum `Record` returns `undefined`, which
  Prisma reads as *no change*, so "clear my preference" silently did nothing.
- **A service test may not assert which repository method was called with what.** That pins
  the call graph, breaks on refactors that change nothing, and the thing it stands in for —
  does the query return the right rows — belongs to the adapter's integration test. What it
  may assert: the returned value, the typed error (`code`, `statusCode`), the **absence** of
  a write (the only way idempotence and a short-circuiting guard are visible), that two
  writes shared one unit of work, the content of a side effect handed to a port, and that
  **both callers reach the same operation**. The one exception: a service that holds no state
  and issues no query, where the update it hands the port *is* its output — and the test file
  that relies on it says so.
- **Positional constructor parameters with trailing optionals are the reason some reads are
  still on raw Prisma.** Services taking twelve, nine and seven of them cannot absorb a new
  dependency safely: converting them landed a Prisma mock in a logger slot and a repository
  in a base-URL slot, and was reverted. Replace the parameter list with an options object
  before adding to it.
- **No live read sits in front of a table nothing writes.** Two did, and both went with the
  features that never wrote to them. An endpoint whose data can only arrive by someone
  inserting rows by hand is not an endpoint.

### One function per question

Write code for testability: many small, named functions, each answering one question, rather
than one function that serves very different situations through flags and optional arguments.
Every branch a function takes multiplies the cases a test has to cover, and a caller of one
situation silently depends on the code of all the others.

- **Split by the question, not by the shared code.** When callers ask different questions, give
  each one its own function named for that question, even if their bodies start out alike. Share
  the common part as a helper they both call.
  A private query builder that several named repository methods call, each passing its own
  fixed shape, is that helper and is fine; copying the `where` into each method instead is the
  other failure (`domain-model-conventions-rules.md` §17 *One computation per fact*).
- **A closed year and an open year are two questions.** History, trophies, records and a
  crowned cup are read by functions that touch only the rows the year close and the crowning
  wrote; the year in play is read by others, from the in-season rows. Neither falls back to the
  other, and no function serves both through a parameter
  (`domain-model-concepts.md` §1 *A closed year is read from its own record*).
- **A read loads what its question needs, and no more.** A repository method, a reader method
  and a route are each named for one question and select only the rows and columns that answer
  it. A read that many callers share because it "has everything" is the failure: each caller
  pays for all of it, and none can tell from the name what it is for. When two callers need
  different depths of the same thing (its shape, its schedule, its results), they are
  different questions with different names and different return types, so a caller cannot
  read what it did not ask for. An event's matches are the worked case (#3964):
  `SportEventRoundMatchStructure`, `SportEventRoundMatchSchedule` and
  `SportEventRoundMatchResults` are three types, a score helper takes only the last, and only
  a read of one event's results, or of the Games a row names, answers with it.
  How each read states its purpose and its `Don't use for:` line is *Every data call says what
  it is for*, below.
- **No mode parameters.** A boolean, an optional field or a union that switches which rows, rules
  or side effects apply (`{ externalId } | { sportEventIds }`, `includeScheduled?: boolean`) is two
  functions folded into one. Split them. A parameter that narrows the same question (a date, a
  limit, an id list) is fine.
- **A selector every caller fixes is two methods (#3990).** If every call site passes the
  selector as a fixed value, the selector is choosing between features, and the method is two
  methods: each is named for its caller's question, and the option and its `Cases:` list go. A
  selector stays only where a caller passes a value it knows only at run time, to narrow the one
  question it asks. "Fixed" is about the choice, not the id beside it: a settle that always
  narrows to a slot and a board that never does are two callers of two questions, though the slot's
  id differs each time. The same test applies to a write with a scope option (one event's
  contests, or every open one) and to an adapter helper several adapters call. A contest's
  entries are the worked case: `findOnRosterBoards`, `findSubmitted`, `findSubmittedOfSlot` and
  `findNamesByContest` were one method and an option, and a settle read every entry's team name it
  never used.
- **Repositories are held to this hardest.** One repository method runs one query shape. A
  method whose `where` is assembled from forks for different callers is split into a method
  per caller's question, and each is tested against Postgres for its own cases
  (`testing-rules.md` §2 *Test Layers*).
- **A where-builder helper never forks.** A private function that builds part of a query's
  `where`, `orderBy` or the like builds one fixed shape from what it is given. A ternary,
  `&&`, `||`, `??`, `if` or `switch` inside it hides a case from the method that calls it, so
  the fork moves into the method (and its `Cases:` list), or the method splits into named
  methods that each pass the helper a fixed shape. A fork on a value rather than a selector
  (a team or none) is still a fork: write one shape that serves both where SQL can say it.
- **No value that may be undefined in a query.** Prisma reads `undefined` as "no filter", so a
  `where: { sportEventId: filter.sportEventId }` whose caller leaves the id out reads every
  row. A selecting value is required, or the narrowing is a visible fork
  (`...(x !== undefined && { ... })`) with its cases listed. Prisma's `strictUndefinedChecks`
  is on, so an explicit `undefined` anywhere in a query, a write's `data` included, throws at
  run time: write `null` for an empty nullable column, leave a field out of an update with a
  conditional spread, and use `Prisma.skip` only where leaving the field out is the meant case
  (never in a `where`).
- **At most two optional selectors (rule R1).** A repository query method takes at most two
  optional selectors, each narrowing one caller's question by a value known only at run time
  (*A selector every caller fixes is two methods*, above): an optional parameter, an optional field of a filter object, a key of a
  union argument that a fork tests, or a boolean flag that changes which rows it picks or their
  order. Required inputs (an id, the moment asked about, a limit) do not count. The measure is
  the distinct inputs its forks test, so a union's final `else` arm, which no fork tests, is not
  counted: a three-arm union measures two. "A league's events, optionally by status, optionally within a date
  range" is allowed: the league is the question and status and range subset it. The same
  method with the league optional too, so it also serves "every league's events", is a second
  question and splits; at three or more selectors it splits into one named method per caller
  question, sharing a fork-free private where-builder. The one exception is a method behind a
  real search screen whose filters a person combines freely: it names the generated client
  operation the web app calls for that screen in a `Search screen: <operation>` JSDoc line,
  which the check verifies. It is not an allow list; none exists today.
- **A read by a unique key is a `findUnique`.** A read by a table's `@id`, `@unique` or
  `@@unique` key uses `findUnique` (or `findUniqueOrThrow`): its type says one row answers and
  Prisma batches concurrent calls. Conditions beside the key are allowed in its `where`, so
  "this contest, if its reminder check is due" is a `findUnique` too. `findFirst` stays for
  "does any row exist" reads, and for a key with a nullable column, which Prisma takes no
  `null` in.

The checks: `npm run rules:check:query-cases` (`scripts/check-query-cases.mjs`) fails a fork
inside a same-file helper that builds a query's selecting arguments, a selecting value whose
type includes `undefined` (it reads types), and a method whose forks test more than two of its
inputs without a verified `Search screen:` line. The `poolmaster/no-find-first-by-unique-key`
lint rule fails a `findFirst` / `findFirstOrThrow` whose `where` names every field of one of the
model's unique keys (read from the Prisma DMMF) with a plain value.
- **Writes too: one named method per change.** A repository port never takes
  `Partial<Entity>` (or `Partial<Omit<Entity, …>>`): that accepts ids, foreign keys and
  create-only columns the adapter silently drops, and its callers use the one method for
  different changes. Name each change (`rename`, `changeRole`, `inactivate`, `revokePending`); a
  typed edit lists the columns it may change (`Partial<Pick<Squad, 'name' | 'iconKey'>>`), and
  only columns the schema's `///` marks writable after create. No port method is named `update`
  or `patch`, whatever it takes: the name says only "some change" (#3023); a details edit is
  `edit`, a status change `move`, a switch `setActive`. `poolmaster/no-catch-all-updates` holds
  both in `packages/shared/db/*ports.ts`.
- **A lifecycle status has one transition table, one move method and one writer.** The table
  lives in `packages/shared/domain` (`X_STATUS_MOVES`, `as const satisfies StatusMoves<Status>`,
  with the status a row is created in beside it), and the move type is derived from it
  (`status-moves.ts`: `StatusMove`, `FromsInto`), so a move the table does not declare does not
  compile. The repository port has one `moveStatus` method taking that move: a guarded write
  (`where status in from`) that answers what it moved. No other port input carries the column,
  and create names no status (the adapter writes the initial one). A list of "statuses X may
  happen from" is read from the table (`fromsInto`, `isDeclaredStatusMove`), never written beside
  it. Inside the adapters, every write of the model is in its owner's file (#3223): its creates,
  its status moves and its other columns, nested writes under another model's relation included.
  A second adapter that must move the status calls the owner's function inside its own
  transaction (`moveEntrySlotStatus` in `adapters/contest-entry-slot-status.ts` is the example),
  and one that must write the model's other columns calls the owner's column writer, whose data
  is typed `WithoutStatus<…>` (`adapters/without-status.ts`), so a value carrying a status does
  not compile wherever it was built (`updateGame` in `adapters/match-status.ts`).
  `poolmaster/guarded-status-writes` holds the owner file without reading the data, with no
  marker and no exception, and refuses to run when a table has no owner named. Because it does
  not read the data, a `create`, `update` or `upsert` whose data could hold a relation write
  leading to a tabled model is written as an object literal at the call, or typed so that it
  holds no such relation (a row of columns, a `*Many` input); a tabled model's delegate is never
  kept in a variable, passed on or reached by a computed key outside its owner. Contest, contest
  entry slot, sport event, Season slot, Season competition and phase, Match and Game, account,
  league, league and squad membership, team (squad), league and team-owner invitation, championship
  year, cup, background job, email message and provider sync run status are held this way (a
  job's or an email's claim takes the rows `FOR UPDATE SKIP LOCKED` and then moves them by a
  guarded write in the same transaction). A team's moves are two named port methods sharing one
  private `moveStatus` (`activate`, and `inactivateIfOwnerless`, whose guard also reads that no
  seat on the team is active), because a service asks for the outcome, not the move. A team's
  seats and its status take the team's row lock (`RowLocks.squadForSeats`) in the adapter that writes
  them, so an active seat is only ever on an active team: each seat writer answers the team's
  status its lock read, and services seat and unseat owners only through `seatOwner` and
  `endSeat` (`modules/squads/owner-membership.ts`) (#3024). A league's moves are `inactivate`
  and `activate`, each answering null when the league no longer has the status the move starts
  from; its delete reads the status behind the league's row lock (`RowLocks.league`) and deletes
  nothing unless it is inactive, so an activation that commits first is never deleted under
  (#3024). One level up from a team, a league membership's writers (`create`, `changeRole`,
  `rejoinAsMember`, `inactivate`) take the league's membership lock
  (`RowLocks.leagueForMembership`) in the adapter that writes, and a path that seats an account
  reads that account's league membership fresh behind the same lock, so a membership never ends
  while a seat is taken for it (#3503). An on/off that one admin action
  moves and nothing follows is not a status: it is a boolean attribute with one named setter
  (`domain-model-conventions-rules.md` §1 *Lifecycle*). A status the feed or a root admin sets gets an any-to-any table and
  the same one writer, whose column writers take the status with the other columns, since every
  move is declared: a participant's roster status, a field row's place in its event, a FIELD side
  result's status, a standing's status and a provider sync finding's status (a root admin's choice
  can still race the sync, #3022). A Season slot's window status is any to any too, but
  its column writers refuse it: `writeSlotWindow` sets a window with its dates, and
  `moveSlotWindowStatus` confirms a guessed one by a guarded move. Every enum status column in the
  schema has a table and an owner: the rule refuses to run when one has none, so a new status
  column arrives with its table. The defect a guarded move prevents: an invitation revoke read
  PENDING, an accept committed, and the revoke's write by id left the invitation REVOKED with the
  invitee seated (#2981).
- **Name what it answers.** The name says which question and for whom
  (`findNotifiedEventsOfGames`, not `findEvents(query)`), so a reader and a reviewer can tell
  what the function must and must not return without reading its body.

This binds new and changed functions. An existing function with a mode parameter is split when a
change touches it, or ticketed from the next wide scan.

The defect this prevents: `findLiveNotifiedEvents` served both an event notification (by the
provider's event id) and a game notification (by the Games' events) through one union argument,
and gated whether scheduled events were included with an optional `startedBy`, giving four query
shapes in one method. The game case kept a filter only the event case needed, so game webhooks
synced nothing for any game league. Neither case had its own test. It is now two methods,
`findNotifiedEventsByProviderId` and `findNotifiedEventsOfGames`, each with its two cases tested.

### Every data call says what it is for

A data call is anything that hands data to another piece of code: a repository port method, a
reader or service function another module calls, a route, and a model or column of the schema. The 12-26 count that prompted this: one game read that "had
everything" grew to 80 callers, about 50 of which never read the scores it loaded. Each caller
picked the read that was nearest, nothing on the read said what it was for, and no review asked.

- **Purpose, on the thing itself.** Each says in one or two sentences the question it answers or
  the fact it holds, and who it is for: a port method, reader or service function in its doc
  comment, a route in its OpenAPI description, a model or column in its schema `///`
  (`domain-model-conventions-rules.md` §9 *Every model and field says where its facts come
  from*). "Finds matches by event" restates the name and is not a purpose; "Each event's Games
  with kickoff, lock and status, for a rule over game times" is.
- **`Returns:`, on every call behind a route.** The service, reader and port function each add one
  line that names the depth in words: `Returns: each entry's own columns and its team's name; no
  picks.` The port method behind a list also repeats each `Loads:` line of the route's description
  (`service-rules.md` §4 *Contract Documentation Requirement*), because the cost is in the read.
  What a list's read may load, and the order to try before it loads more (a click, a value saved
  on the row when it is written, then a declared load), is §2 *A list answers summaries; an id
  answers the detail*, item 4.
- **`list` and `get` are for routes and services.** `listFoos` answers Summary rows and `getFoo`
  one Detail. Repository ports and the owners' readers keep names that ask their question
  (`find…`, *One function per question*); one that feeds a list returns a type named for the
  summary row and says so in its purpose.
- **A list's count belongs to the page that lists it** (owner, 2026-12-28). A page that does not
  show a list does not show that list's count. The count of a list is printed by the page that
  lists it, from the rows that page already has. No count is saved for display, no list is loaded
  only to be counted, and there is no count route. A number the server needs for a rule (a full
  contest, a plan limit) is checked by the server, which sends the answer and not the number. A
  count that is part of a saved result (the ranked entries of a settled contest, the contests
  counted in a standing) is an own field of that saved row. The counts already on screens are
  sorted into remove and keep on #4085; until each is decided it stays as it is, and none is added.
- **`Don't use for:`, wherever two calls could be confused.** A call with a near neighbour (the
  same rows at another depth, the same fact at another moment, a list and its by-id detail)
  carries a line starting `Don't use for:` that names the wrong use and the call to use instead:
  `Don't use for: scores. Use the game results reader's slotResults.` The neighbour carries the
  line pointing back. A route's description and a model's `///` carry it the same way.
- **Pick the call by its purpose, never by what it happens to return.** A caller whose need is
  not the call's stated purpose does not use it, even when the data is in there. It uses the
  call that is for its need, or the owner of the data adds a named one. Nobody widens a call's
  purpose, or adds a relation, joined table or row list to its `select` or return type, to
  serve a second caller. Adding a column of the same row is fine.
- **Reuse is for the same question only.** "Call the owner", "one computation per fact" and
  "name the route and service method it reuses" mean: one place answers each question. They
  never mean: use the read that already exists because it holds the data. A second question
  about the same rows is a new named call by the same owner, sharing a private helper where the
  bodies overlap. "No new repository question is needed" is a reason only when the question is
  the same one. The same holds inside the owning module and for a service's own loaders: an
  owner's one `read`, or a `loadContext` behind several actions, is a catch-all like any other,
  and a mode parameter on it is refused as on a repository method (*One function per
  question*).
- **A caller uses everything the call returns.** Every relation, every joined table and every
  list of rows a call loads is read by the caller that asked. A caller that reads part of an
  answer has asked the wrong question: it gets a narrower named call. Columns of a row the
  caller does read are not counted, in one row or in each row of a list: it is the same row and
  the same read. An unread relation, joined table or row list always is counted.
- **Two things always fail the second question**, whatever else is true of the call:
  1. **It loads rows it does not need.** The caller uses a call that returns a list, a whole
     season or a whole event, then picks out one row or filters the list in code. It has to
     call one that asks the database for exactly those rows. Example: `ContestRepository.findOpenWindowsByLeague`
     for every open contest of a league, then `.find(...)` for the one to show, where
     `ContestRepository.findWithDrawById` asks for that one; or
     `SportLeagueSeasonRepository.findForSync` for all of a league's Seasons, then `.find((season) => season.id === id)`. Regrouping the answer of a read that
     was asked by exactly the ids needed (one batched read for several events, grouped back per
     event) is not this.
  2. **It loads levels it does not read.** The call joins down to child records the caller
     never uses. It has to call one that stops at the lowest level the caller reads. Example:
     `SportEventRoundMatchRepository.findResultsBySportEvent`, which loads each match with its sides, Games, side
     results and period scores, to read a kickoff or count the games, where `findSchedulesBySportEvents` and
     `countBySportEvents` stop there; or an event read with its rounds,
     games and scores to show the event's name and start date, where a read that stops at the
     event is the right one.

  Unused columns on a row the caller does need are fine.
- **The catch-all goes.** A multi-purpose function, read or route that named ones replace is
  deleted in the PR that moves its last caller, never left beside them. Until then its doc
  comment says it is being retired and names the replacement for each use, and it gains no
  caller.

Review holds this for every data call a diff adds or changes, and a "no" to either question
blocks the merge (`review-triggers.md` §11 *Reviewing data access*, item 1).

### What shares a transaction

**Every write request and every job is one unit of work** (#3005): its writes commit together
when it answers and roll back together when it throws, so no failure leaves half a change behind.

- **Where it opens.** The `unit-of-work` plugin wraps the handler of every POST, PUT, PATCH and
  DELETE route; the background job runner wraps each handler with the job's outcome; each
  sweep's pass (`LockedSweep`) is one. GET, HEAD and OPTIONS handlers run with none, and so does
  a POST whose route declares `changesNothing: true` (a read whose question is a body, such as a
  preview): a write in it throws, and the auth guard writes `x-changes-nothing` into the API
  document from the same declaration, so the web gets query options for it. A service
  never opens or passes a transaction: repositories are built with the app's client
  (`unitOfWorkClient`), which hands each call to the open unit of work. A `$transaction(fn)`
  inside one joins it.
- **A write outside one throws** `WriteOutsideUnitOfWorkError` (a 500 coded
  `WRITE_OUTSIDE_UNIT_OF_WORK`, logged with the route, the model and the operation): a GET that
  writes, or a timer that forgot its unit of work, fails loudly instead of committing part of
  something. The client reports the refusal to the unit of work's log sink before it throws
  (`unitOfWork.writeOutside`, at error, with the model, the operation and the stack), so a
  `catch` that absorbs the error for its own reason does not hide it (#3697). A read keeps what it derived in memory (the leaderboard cache, #3114), never in a
  row.
- **The app's client is its own type** (#3697). `unitOfWorkClient` answers an `AppDatabase`, and
  nothing else makes one: no cast, no second constructor. Every adapter, the row locks, the
  due-row claims, `PrismaUnitOfWork` and `buildOwners` take that type, so a plain
  `PrismaClient`, which would let a stray write through, does not compile where a write could
  go through it. Code that starts its own work (a sweep, the job runner, a watch on a timer) is
  given its `UnitOfWork` by the composition root as a constructor argument and opens none any
  other way. Tests stand on the same client (`testing-rules.md` §9A *A test writes as its real
  caller does*).
- **Nothing leaves the process inside one.** A provider fetch, a password hash or a signing
  certificate fetch runs before it; a CDN purge, a runner kick and a cache forget run after the
  commit (`afterCommit`), and never after a rollback. Email is queued as rows in the same
  transaction and sent after it. No job commits each write alone: each one that
  calls out fetches first, then writes in one unit of work. `writesCommitOneByOne(reason, …)` is
  left for work that is no job and no route: a batch loop whose every batch is one statement (the
  nightly cleanup) and the claims and marks around a send (the email sender). Every adapter that leaves the process (the sports data provider, the
  mail provider, SNS, the CDN) wraps its one transport call in `leavingTheProcess(what, …)`
  (`core/outbound.ts`), the one way out: inside a unit of work it throws
  `OutboundCallInUnitOfWorkError` (`OUTBOUND_CALL_IN_UNIT_OF_WORK`) before the call starts. There is
  no way to allow one: a call that meets it is split out of its unit.
- **A job that reads a provider fetches, then writes.** Its handler is a `FetchThenWrite`
  (`background-job-runner.ts`): the runner runs `fetch` with no unit of work open, then the write
  it answers in the job's one unit of work with the job's outcome. The two refusals above hold the
  split: a write in the fetch throws, and a call out in the write throws. No handler opens a unit
  of work: the handler's type says what the runner does.
  - **The write decides on what it reads under its own locks.** Anything can change between the
    two steps. `fetch` reads our rows only to know what to ask the provider, and hands over the
    provider's answer and ids, never our rows. Every row the write decides on (a standing
    override, a status, what already exists) it reads again inside its unit, after its lock.
  - **The run's marks are the only writes outside the unit.** A sync run's start, and its failure,
    commit at once so Activity shows the run while the provider is read and a failed run outlives
    the rollback of the job's writes. They sit behind the run's owner (`FetchingJobRunMarks`), so
    `fetch` code never holds a `UnitOfWork`.
  - A failed `fetch` leaves nothing written but the run's marks, and the retry fetches again. A
    failed write undoes the whole unit.
  - **A job of several independent parts is `InParts`** (a league's Seasons, the findings checks).
    The handler answers the list of parts, each a write or a fetch answering its write, and a
    closing write. The runner owns the loop: each part's fetch with no unit open, its write in a
    unit of its own, the lease renewed between parts, then the closing write. A failed part is
    undone alone and the parts after it still run; the closing write is told which failed, commits
    with the job's outcome, and for a type with items answers the failed ones as item errors (§4
    *A job ends three ways*). A type with no items is all or nothing: the runner fails it of its
    first failed part's error, whatever its close answered, keeping what the close wrote and
    queueing none of its jobs. A type is `InParts` exactly when its definition says
    one try commits more than once (`commitsMoreThanOnce`): the handler registry's type holds both
    directions. A parts job that outgrows its lease fans out one job per part; it does not take
    savepoints.
  - Each split job has an integration test in which the write's last statement is refused and none
    of its rows stay, and one job shows a change made between the two steps being read by the write.
- **Batches commit per batch.** A retention delete or a long import commits each batch on its
  own, so no transaction runs long.
- **A failure that keeps a record.** A write a refusal or a failure must not take with it (a
  failed try's count, ending a session whose refresh token was replayed) is written with
  `keepWhateverTheOutcome`: once the open unit of work ends, committed or rolled back, in a unit of
  work of its own. So it lands when the throw after it rolls the rest back, and also when a caller
  catches that throw and the unit commits. It must not depend on a row the open unit wrote, which
  a rollback removes. A record that fails is logged and changes nothing about the outcome: the
  work's answer or error is still the one that goes out. An `afterCommit` hook that
  fails is logged too: the writes have committed, so the rest still run and the answer still goes
  out.
- **A write whose constraint failure the caller answers** (a unique key taken, a row still named)
  runs in `mayFailOnConstraint`, a savepoint, because Postgres aborts the whole transaction on a
  failed statement. Never run two at once within one unit of work (a `Promise.all` over such
  writes): one started beside another open one throws.
- **A step a domain rule may refuse after it began writing** runs in `UnitOfWork.runOrUndo`, the
  one savepoint a service reaches through a port (#3061; a field sync's games, refused, beside the
  field it keeps). A refusal undoes that step only, and the unit carries on to record it. The
  caller catches only the typed domain refusal (a `CodedError`) and re-throws everything
  else; no provider call or other network wait happens inside the step; never two at once. An
  undone step leaves the unit as it was when the step began: its `afterCommit` hooks are dropped
  and the request's read memo forgets the reads made inside it (`afterUnitOfWork` hooks and kept
  records stay, by their own promise). With no unit open it throws: a write route or job always
  has one.
- **The unit's one closing step refreshes Season competition and phase status** (#4068). Those rows
  are the last locks, so a refresh run where a derivation ends would refuse every lock of the steps
  after it. What moves a slot reports its competition (`refreshStatusesAtClose`), and the unit runs
  one refresh over every report once its work returns, inside the transaction and before the
  commit: each competition once, in id order, then the phases that move. Its writes commit with the
  unit's and its failure rolls them back. A step undone by a savepoint takes its reports with it.
  Until the unit closes, a competition's and a phase's status read as they stood before it, and
  there is no way to refresh early: code that needs the new status does its work in the closing
  refresh. The step is for the work that takes the unit's final locks and nothing else. It is not a
  place for follow-up work before a commit (§4 *Follow-up work is a domain event handler*), and a
  second use of it goes to an architecture review first (`workflow-rules.md` §2 *Architecture review
  before a cross-cutting change*).
- **Independent subjects of one job are its items, each in a unit of work of its own** (§4 *One
  cause on one subject is one job, and a set of subjects under it is its items*, #4552; before it,
  a job queued one job each, #3069); a loop never catches an item's error and carries on writing.
  `runOrUndo` is for one step a typed refusal may undo.
- **Connections.** A write route keeps one pooled connection for its whole handler, and a job one
  for up to its limit; a lease renewal takes a second. The pool size is in
  `infrastructure/terraform/README.md` *Database Connection Pool*.
- **Limits.** A write route's transaction may stay open 30 seconds, wait 10 for a connection and
  wait 5 for any one row lock (`timeout.requestTransaction` in the system config); a job's or sweep's 120, 10 and 30
  (`timeout.jobTransaction`). The lock wait is the unit's first statement, set for its transaction alone
  (`lock_timeout`, #3071); no other code sets a timeout. Work longer than that splits into batches.
- **A write that cannot get its lock or its connection in time answers `BUSY_TRY_AGAIN`** (503,
  `Retry-After: 2`; a job's attempt fails and is tried again): today that is a lock read
  (`RowLocks`, the due-row claims) that waited past the limit, and a unit that got no pooled
  connection before its work began. A unit that runs past its own time limit answers a 500. A
  model write that meets a lock also gives up at the limit but answers a 500, and writes nothing,
  until the client reports the Postgres code (#1308); where that shows up, the unit takes its lock
  with a `RowLocks` read first.
- **A unit that holds its transaction 3 seconds or longer is reported** (#3739). The unit of work
  times every unit, from its first statement to its commit or rollback, and logs a warning
  (`unitOfWork.slow`) for one at or past the system config's `database.slowTransactionMs`: one number for every route, job
  and sweep, set below the 5 seconds a write route waits for a lock, because a unit that holds a
  row longer than that turns a person's write behind it into `BUSY_TRY_AGAIN`. The warning names
  the unit by what started it (`namingUnitsOfWork`, called by the write routes' plugin, the job
  runner and a sweep's run, and by nothing else): the route's method and pattern, the job's type
  with its part and the job's id, sport league and event, or the sweep's label. It raises no
  finding and no alarm, and there is no number per job: a unit that shows up is split or made
  quicker. The query is in `docs/LOGGING-OPERATIONS.md` *Units of work that hold locks too long*.
- **A value with more than one writer is written under a lock or a guarded write.** Where a route
  and a feed sync, or a job and a route, write the same value, each takes a row lock before its
  read (`RowLocks`), or writes guarded by the value it read, or both go through one owner writer.
  The same holds for a status a write checks before it writes. A read followed by an unconditional
  write is a defect. Where both take locks, they take them in the one order this section states.
- **Row locks are taken in one order:** provider, sport league, Season, sport event, participant,
  then league, team, contest, cup, then Season competition and Season phase. Two rows of one kind go in id order (`RowLocks.contests` sorts them; a write that
  needs two teams takes the lower id first). A unit of work that needs a later lock and then an
  earlier one releases neither, so it is a deadlock waiting for its second request: take every
  lock a unit needs in this order, before its reads. A participant's row is the lock of an
  override of its own facts (#3285): a root admin's entry or action takes its one participant, and
  each feed writer of participants (an event's field, a Season's teams, a league's roster) takes
  every existing participant it writes in one statement, in id order (`RowLocks.participantsForOverrides`,
  `FOR NO KEY UPDATE`), after the event's row where it holds one. The Season competition and phase
  rows are the last locks of their unit (#3888): a unit whose slots moved takes their
  competitions' rows (`RowLocks.seasonCompetitions`, id order, `FOR NO KEY UPDATE`) before it reads
  their slots, and the phases of the competitions that moved (`RowLocks.seasonPhases`) before it
  reads their competitions, so two units finishing slots of one competition, or competitions of
  one phase, take turns and the second reads the first's move. The unit of work runs that refresh as
  its closing step (above), and `RowLocks` refuses any other lock after these. A team's row lock is taken inside its seat
  writers and status moves (`RowLocks.squadForSeats`, `FOR NO KEY UPDATE`, #3024) and by its
  delete (`RowLocks.squadForDelete`, `FOR UPDATE`, #3552), and the league's membership lock inside
  the league membership writers (#3503), so a unit that seats an owner or ends a membership takes
  the league first. Seat writers and status moves change no key of the team, so they take
  turns with each other and with the delete but not with the key-share locks below; only the
  delete, which must stop new rows naming the team, takes `FOR UPDATE`. The sport league's row is
  held by an edit of the profiles its Clutch Card offer reads (`FOR NO KEY UPDATE`) and by a new
  player-pick contest before it reads that offer (`FOR SHARE`, so creates in one league run
  together and only an edit waits), first in each unit (#3520). The Clutch Card offer also reads its box scores provider's player stats flag,
  so the provider comes first (#3536), at these strengths: a reader of the flag (a change of the
  provider a league's box scores sync reads) holds the provider's row `FOR SHARE`, so two such
  changes on different leagues run together, then the sport league's `FOR NO KEY UPDATE`; its
  writer (turning the flag off) holds the provider's row `FOR NO KEY UPDATE`, then every sport
  league reading its box scores, in id order, `FOR NO KEY UPDATE`. Turning the flag on takes no
  hold: it can only add the offer. A foreign key takes a lock too: inserting a row takes a key-share lock
  on the row its foreign key names, so a unit that inserts a child under a later lock takes that
  key-share lock itself, first, in this order: a unit that will insert rows naming a league or a
  team (a finish, an entry, a draw's rows) takes those rows before its contest's or any other
  later lock, or it meets that league's or team's delete head on (#3556). A new contest entry takes its team's
  (`RowLocks.squadForEntry`) before its contest's, so it waits for a team delete that holds the
  team and its contests rather than meeting it head on (#3532). Settling or re-settling a contest
  takes a key-share lock on its contest's league and then on every team entered in it
  (`RowLocks.leagueAndTeams`, id order) before its contest's, for the same reason: its finishes
  name the league and those teams (#3547, #3556). A league's delete holds the league's row, then
  each of its teams `FOR UPDATE` (`RowLocks.squadForDelete`, id order), then its contests, as a
  team's delete does (#3556). Every scope lock (the
  sport event's row, and each kind the fact policy table names) is a named write of the owner of the
  row (`SportEventRepository.lockForWrite`, `SportLeagueSeasonRepository.lockForWrite`; `FOR NO KEY
  UPDATE`; several events in one statement in id order), first in its unit. The overrides' owner
  takes the lock its fact policy names for a subject (`AdminOverrideRepository.lockScope`), and
  the standing-override read for a feed's write takes its lock inside that same adapter; both go
  through `RowLocks`, as the owners' do (#3501, #3555, #3993). A unit of work remembers the sport event rows it has locked and at what strength
  (#3731): an entry takes the event's lock before its reads, the writer it calls takes it again
  for its own proof, and the second request sends no statement. Every caller still makes every
  lock call its proof needs, in this section's order; the memory is never a reason to drop one,
  since a writer called from another path is then unlocked. A savepoint rolled back to forgets the
  locks taken inside it, as Postgres releases them, and a lock that answers a row's columns is
  never remembered. A slot's tiebreaker write (the rule's refresh and a root admin's choice) and a bracket
  load or added rounds take the event's before they read the slots or the Games, since one writes
  the Game a slot names and the other deletes or adds Games (#3555); the field valuation job and
  the tier and price writes take it before they read the event (#3506); a root admin's entry or
  action on an override takes its fact's scope before it reads the fact (#3501). A contest's expansion holds its league's row `FOR UPDATE`
  (`RowLocks.league`) before its contest's, as its payment line names the league: it writes nothing
  when a delete took the league first, and it reads the league's status under that lock (a
  commissioner's expansion only in an active league), which only a lock a status move waits for
  can make current (#3571). A cup's crowning takes the same key shares on its cup's league and on
  the teams its standings name (`RowLocks.leagueAndTeams`, the method settlement uses) before it
  moves the cup, and crowns nothing when a delete took the league first (#3572), or works its standings out once more when a delete took a team they name (#3592).
  An account's row comes after league, team and contest, and after the active root admins' rows:
  a join or a seat takes its key-share lock on the account last, when it inserts its row under the
  league's and team's locks, and an account's delete takes no league, team or contest lock. The
  delete holds the account's row `FOR UPDATE` (`RowLocks.memberForDelete`, after the active root
  admins' rows) before it counts the league and team rows that block it (#3561), so a join and
  the delete take turns and the delete counts a row inserted first instead of failing on it.
  Each write route's unit of work takes its signed-in actor's own row `FOR KEY SHARE` as its first
  lock, right after its lock limit, and answers 401 when the row is gone (#3580); an account
  deleting itself takes it `FOR UPDATE` there instead. No lock on a user row other than the
  delete's may be `FOR UPDATE`, so the actor's hold waits on nothing but a delete, and it
  comes ahead of whatever lock another rule names as a unit's first (a scope lock, a league's row).
- **In-process state follows the commit.** A read cache keeps nothing read inside a unit of work
  and forgets a key again at its commit; the membership cache counts a write as under way until
  its unit of work ends.

A write route answers after its commit: a body the handler returns, or one it hands to
`reply.send()`, waits for the commit and is never sent when the unit of work rolls back.

### One clock

core-api reads "now" one way (#3082): from the `Clock` (`() => Date`, `core/clock.ts`) its
dependencies hand it.

- **Services, caches and runners take `now` as a dependency**, never as an optional one with a
  fallback (`deps.now ?? …`). The composition root (§5 *The service, layer by layer*) hands them `systemClock`; it passes
  the clock in and never calls it. A route handler factory takes the clock the same way
  (`now: Clock`), and a process-wide cache the root builds (the league membership cache) is
  passed into the adapters and services that use it, never imported by them.
- **A job reads `now` once at its start and passes that moment down**, so every decision in one
  run uses the same moment. A helper or repository method that needs the time takes the moment
  as an argument: no parameter defaults to the wall clock (`now: Date = new Date()`), which is a
  test seam the caller never passes.
- **A write's own stamp** that is only "when this row was written" is the column's database
  default (`@default(now())`), not a clock read in the adapter.
- **Tests set the moment** by injecting a clock, never by reaching the wall clock another way.
- **Not a decision:** the log line's timestamp (`core/logger.ts`). A value that only has to be
  unique (a fallback name suffix) is random, not the time.

**Check:** ESLint `poolmaster/one-clock` refuses a no-argument `new Date()`, `Date()` or
`Date.now` anywhere in core-api but `core/clock.ts` (and the logger), a parameter defaulting to
one, and `systemClock` (by any import name) named outside the composition root or called
anywhere. It covers all of `packages/core-api/src` with no baseline. `new Date(value)` builds a
date and is not a clock read.

### System tuning and credentials

What this process is told by its environment lives in two places and no third (owner 2026-12-31):
`SystemConfig` in `packages/core-api/src/core/config.ts`, and the keystore (AWS Secrets Manager).

- **System tuning is a field of `SystemConfig`**: how often, how many at once, how long, how big, how
  many retries. Its default, its unit (in the key's name) and the range an override may take are in
  the one schema. `readSystemConfig(env)` reads it once, as the app is composed, and refuses to start
  on a bad value. The composition root hands each module its part as options: no module reads the
  environment or declares a tuning constant, and the packages under `packages/` other than
  `core-api` take the values as arguments.
- **What counts as tuning.** The test is in `domain-model-conventions-rules.md` §17 *Rules Live In
  The Model, Not In Code*, under *What is outside the domain model*. A number the product states,
  or that decides when a person is told something or when something happens to their contest, is a
  product rule and is not in `SystemConfig`.
- **Shared profiles, not a number per use.** How often to check for work, how to retry, how long to
  wait, page and body sizes, request limits, cache lifetimes and kept days are each a small closed
  set of profiles named for their purpose (`checkEvery.queueMs`, `timeout.jobTransaction`), never
  for their value. A use is wired to a profile that exists; it never adds a number, or an override,
  of its own. A new profile goes to an architecture review (`workflow-rules.md` §2 *Architecture
  review before a cross-cutting change*).
- **A group of a module's own** holds only a value that no other module can have, such as how many
  jobs run at once (`jobs.concurrency`). Its comment says why no profile fits, and a new one goes to
  the same review.
- **Retry and run again are different** (owner 2026-12-31). A synchronous call is tried again on
  one of two retry profiles, both over in seconds: `failFast` for a best-effort call and `tryHard`
  for one that must get through. A rate-limited call waits as long as the other side asks, never the
  profile's time. Queued work that failed is run again later, on the one `rerun` setting. A module
  moved onto either gives up its own attempt counter or resend loop in the same PR.
- **One override rule.** `SYSTEM_CONFIG_` and the value's place in the schema, in capitals:
  `checkEvery.queueMs` is `SYSTEM_CONFIG_CHECK_EVERY_QUEUE_MS`. A set variable with that prefix that
  names no value refuses to start. Terraform sets only what truly differs by environment.
- **A credential comes only from the keystore**, through the ECS task's `secrets` block (locally, the
  developer's own `.env`), and is read by the same function. It is a `Credential`, which prints as
  redacted and is opened with `reveal()` only where it is used. It has no default, and each states in
  the schema where it is required: a required one that is missing refuses to start, and an optional
  one is `Credential | null`, never an empty secret. Settings that only work together (the mail
  server's sign-in, the first root admin) are one group, and a part set group refuses to start.
- **A deployment setting is a field of the same config**: where the process runs and what it is wired
  to (`deployment`: the environment's name, the task's role, the web app's address, how mail goes
  out, the log level, the CDN and the trusted proxies). It is neither tuning nor secret, keeps the
  variable name Terraform sets, and is handed to the module that needs it as an option, as tuning
  is. Only `index.ts` reads the environment besides the config, for what starting the process alone
  needs: the port, and the switches that keep it from listening or from starting its syncs.
- **The AWS keys are the one exception.** The AWS SDK finds its own credentials, which deployed are
  the task's role. No module reads an `AWS_*` key.
- **What is neither.** A fixed identifier (a job lock key, a provider's error name) is code beside
  its owner. A value a root admin changes while the app runs is a platform setting (§6 *Runtime
  settings live in the database, not in env*).
- **Tests** build a config through the same reader with overrides passed in
  (`tests/support/system-config.ts`), never by setting `process.env`.

### DTOs and routes

**An entity has one Summary and one Detail, or one plain shape, and an edge has one shape: never
one per page, caller or access level, and no viewer context on an entity DTO.** Each is stated
once: §2 *A list answers summaries; an id answers the detail* for the shapes,
[`domain-model-conventions-rules.md`](domain-model-conventions-rules.md) §8
*Typed-End-to-End DTO Conventions* for the variants that stay refused, and access rule A8 in
[`docs/DOMAIN-OPERATIONS.md`](../docs/DOMAIN-OPERATIONS.md) for how the viewer's
relationship travels instead (once per league, as the canonical edges). The layer
consequence: a mapper takes the entity and nothing about who asked.

**One route per operation, with the subject as a parameter.** `/users/:userId/profile`,
where `me` resolves to the caller, rather than one route per kind of caller. Two routes for
one operation drift silently and did: only one half carried the last-root-admin guard, only
one refused to write an inactive account, only one answered with the updated entity. None of
those differences were decisions — they are what happens when "who is asking" is encoded in
*which file you are in* instead of in a parameter. The general form of this rule is in §4
*Service Topology*, **One code path per piece of business logic**.

### The webapp's layers

`react-ui-rules.md` governs the frontend in detail; these are the boundary constraints.

- **`lib/api.ts` is the only place that configures the generated client** — base URL, cookie
  credentials, the CSRF header on state-changing methods, the client trace id, and the
  401-triggered refresh-and-retry. Everything else imports operations *through* it.
- **A read's query options and key are generated from the API contract**, one per operation,
  so invalidation after a mutation names the same key the read used
  (`react-ui-rules.md` §4 *Generated Query Options*). The failure it prevents is a page that
  mutates successfully and then shows stale data because two call sites spelled a key
  differently. There is no hand-written key.
- **TanStack Query is the state store, deliberately, and there is no second copy of server
  state.** The server response *is* the state; a mirror of it is a shadow. See
  `react-ui-rules.md` §4 *TanStack Query Rules* and §5 *State, Effect, Form*.
- **Types come from the generated SDK, never re-derived.** `type RootAdminUser = UserDto`,
  not an index into a response map. The second form couples a component to the shape of an
  *envelope*, so the component has to change when the envelope does even though the entity
  did not.
- **A feature folder holds its pages, modals, cards, query hooks, routing helpers and its
  tests, colocated** — whereas backend tests live centrally. That asymmetry follows the
  runner, not a preference: the webapp's tests need the Vite module graph and jsdom, which is
  vitest's environment and not the root jest project's. The consequence to know is that the
  backend unit script does **not** include the webapp.
- **Registration order in the MSW request harness is load-bearing**, because MSW matches
  handlers in order and the full operation set contains paths that shadow each other —
  `GET /leagues/{id}/squads/{squadId}` would answer a request for
  `GET /leagues/{id}/squads/owner-invitations`. Handlers are sorted most-specific-first: a
  literal segment beats a parameter at the first position two paths differ.
- **Neither route map is hand-written.** `packages/contract/generated/api-routes.ts` is generated from
  the spec and the MSW map derives from the built spec at test-setup time. Both were
  hand-maintained once and both had drifted — ten paths missing a trailing slash, four
  pointing at deleted routes, and `/account/*` entries outliving the routes themselves. The
  rule and its one narrow exception are in §2 *Route Source of Truth*.

---

## 6. Database Data: Reference, Fixture, Test

Three kinds of row get confused with each other, and the confusion is expensive: the first QA
reset wiped the `sports` table, nothing restored it, and every golf admin screen went dead —
the golf sport query threw "The golf sport is not set up." with no GOLF row. The row had
existed in each environment by a different accident, and in QA by nothing but the assumption
that it was already there.

| Kind | Test | Where it goes |
|---|---|---|
| **Reference data** | The app is *broken* without it. It belongs to the schema's meaning, is identical in every environment, and no user action creates it | **A migration** |
| **Fixture data** | Makes one environment *usable* by a human. Environment-specific, often holds credentials | **A bootstrap script**, invoked explicitly |
| **Test data** | Belongs to one test, torn down after | **Test helpers** |
| **Manual-testing seed** | Gives a human something to test by hand (tournaments, fields, scores). Made up or public, never needed by the app | **An opt-in seed through the admin API**, run on request |

### Reference data goes in a migration

- Insert it with `ON CONFLICT ... DO NOTHING` on its natural key, so the migration is idempotent
  and does not overwrite a row an environment has corrected by hand.
- State every column the table requires, including ones that have a column default, when the
  default is one the schema warns against relying on (#236).
- An `id` does not have to be supplied: every uuid `id` carries `DEFAULT gen_random_uuid()`
  (#340), so a reference-data migration can simply omit the column.
- A row that uses an enum value goes in a later migration than the one that adds the value:
  Postgres refuses a new enum value inside the transaction that adds it.
- Change it in a *later* migration, never by editing an applied one: Prisma records applied
  migrations by checksum, and an edited migration makes the next `migrate deploy` fail.
- Every reference row that existed when the history was last squashed (2027-01-01) is in
  `20271222000100_baseline_reference_data`: the sports, sport leagues, tier profiles,
  contest config templates, event pages and their offers. Later reference data arrives in its own migrations after it.
- A new sport needs code as well as a row, so its row arrives in the migration that adds its
  support — not in a list of every sport the `Sport` enum names.
- A sport league that a seeded contest template names is reference data too, though leagues are
  otherwise admin-created: insert it in the same migration, idempotent on its `(sport_id, name)`
  unique, and let each template find its league by sport and name rather than by a fixed id.
  The template's foreign key restricts the
  league's delete, so test cleanup that empties sport leagues must keep the ones a template names.
- A new sport league's row names its platform profiles, each a NOT NULL foreign key: tier and lock
  (`platformLockProfileId`, #3077: when its slots and Games lock). Point each at an existing
  profile row, or add the profile first in the same migration. Its pricing profile is an enum
  value, `pricing_profile` (#4427), so it names one of the definitions in code.

**The test for "is this reference data" is whether the app breaks without it, not whether it is
convenient to have.** A row the app merely starts empty without — `platform_runtime_configs`,
whose settings groups have their defaults in code and create their row on the first save — is
not reference data and needs no migration.

### Runtime settings live in the database, not in env

How the app *behaves* must be changeable without a Terraform apply or a redeploy (#450). So:

- **Env / Terraform holds secrets and how this deployment is wired:** `DATABASE_URL`,
  `JWT_SECRET`, cloud region and credentials, the mail transport and sender identity, SMTP
  host/port/credentials, `APP_BASE_URL`, and the sports data provider settings. System tuning
  has its defaults in code and an environment override (§5 *System tuning and credentials*).
- **A settings group in the database holds behaviour a root admin changes while the app runs:**
  on/off switches, intervals, and choices between things the deployment already has.
- **A settings group never holds a secret.** Its payload is served to root-admin screens and
  copied into the change history.

A group is declared once with `defineSettingsGroup` (key, title, description, Zod schema,
code defaults that may depend on the environment) and added to `SETTINGS_GROUPS`;
`AppSettingsService` owns all of them. What that buys, and what a new group must not undo:

- **Reads are synchronous and never write.** A missing row means the defaults; an invalid
  stored row is logged and served as the defaults, and left for an admin to fix. Nothing creates
  or rewrites a row except a save, so two tasks booting together cannot race.
- **Every task converges within the fast check.** Production runs more than one core-api task; a
  value cached once at boot is how a save on one task never reached the other. The cache is
  refreshed from one query on a timer, with no pub/sub.
- **Stored payloads are read over the defaults, nested objects included, and unknown keys are
  dropped**, so adding or retiring a field never invalidates an old row. Cleaning up an old row's shape is a migration,
  not a boot-time rewrite.
- **Every save is validated whole and recorded** in `platform_runtime_config_history` in the
  same transaction, and can be checked against the `updatedAt` the admin last saw.
- **A partial change goes through `update`, never `get` then `save`.** A task's cache can be up
  to 30 seconds old, so merging onto it and saving the whole payload unchecked silently reverts
  another task's recent save. `update` saves against the version it merged onto and, on a
  conflict, merges onto the newer one once more.

### The first root admin is the API's to make

- No script writes a user. core-api makes the platform's first root admin as it starts, from its
  `FIRST_ROOT_ADMIN_EMAIL`, `FIRST_ROOT_ADMIN_USERNAME` and `FIRST_ROOT_ADMIN_PASSWORD` settings
  (the password a secret), through the account service in one unit of work (#3293). It does so
  only where no active root admin exists, never changes an existing account, and refuses to
  start where there is no root admin and no settings to make one from. The password never
  reaches a log line or an error message.
- Every other account is made through the API: sign-up, or a root admin's action. A rebuilt
  QA gets its root admin when the next deploy starts core-api on the empty database.

### Manual-testing seed data goes through the admin API

- `packages/test-data-documents/sets/` holds every sport league's test data as committed
  document sets, and its sender loads them through the `TEST_DATA` provider's load route as a
  root admin, so every rule a feed's documents meet applies to them too and nothing writes the
  database behind the service.
- **Every set is test data** (#1850). Real events, fields and results come only from a
  provider's sync; a league no provider covers stays off. No set loads real data. Real data for
  a league with no licensed feed is a document loaded through the push provider (§2 *Provider
  and Adapter Registry Discipline*).
- **Every sport league goes through the same pipeline**: the *Fetch sport sources* workflow
  gathers last season's source pages, a committed document set is written from them, and the one
  *Load test data* workflow sends it through the `TEST_DATA` provider's load route. A league never
  gets its own loader or its own workflow.
- It runs only when someone asks, and only where the site takes test data, which the API decides:
  the test data provider's set-up route refuses elsewhere. `npm run test-data:send` locally, the
  *Load test data* workflow on QA. Never from a migration, a deploy, a reset, or a Prisma seed.
  Rebuilding QA is reset, the league syncs, then *Load test data*
  (`docs/PROVIDER-DOCUMENT-LOADING.md` *Loading the committed sets*).
- A data file carries its scope in an envelope (schema version, sport, season, sport
  leagues, contents, `testData: true`), checked before any write; the filename is never parsed.
- **A participant a set loads is an ordinary participant of its league** (#3871): the
  `TEST_DATA` provider writes it through its identity mappings, as any feed's participant, and
  nothing on the row marks it as test data. A league takes its feed or test data, never both
  (#3290), so whether its participants came from test data is its provider's, never a column of
  the participant. A made-up vendor feed id is never written. A "Test-" event
  never carries a provider id: a real one would let the live score poll write real results
  onto it.
- It is re-entrant by comparing and filling in: what is missing is added, what differs is
  updated while the event has not started, a dropped field entry is withdrawn, and nothing is
  deleted. What release locks (a bracket event's field and pairings) is reported, not
  changed. A league ranking someone already has is kept, and a started event is reported,
  not changed. A dry run reports the same without writing.
- A test seed's dates are moved relative to the day it runs, so what it creates is usable
  then. No automated test may depend on seeded rows; tests build their own.
- **Every sport league has a test seed of its last season as played**: its real events, fields
  and results (made-up odds aside), loaded through the same workflow, so every sport can be
  tried by hand end to end. The seeded-template integration test fails for any sport
  league the migrations seed that no test data file names, so a new league lands with its file.

### There is deliberately no Prisma seed

No `prisma.seed` is configured, and none should be added without a reason that survives this
paragraph. A seed runs implicitly on every `prisma migrate dev` and `migrate reset`, for
everyone, which makes it the least predictable place to put data. With reference data in
migrations and fixtures in scripts there is nothing left for it to do.

---

## 7. Documentation and Drift Prevention

Architecture rules must describe the codebase that actually exists, not an aspirational
future state. If a rule conflicts with the codebase after a refactor, update the rule in
that same change rather than leaving stale guidance behind.

**The policy for keeping rules and docs in sync lives once, in
[`workflow-rules.md`](workflow-rules.md) §2 *Rule and Documentation Maintenance*** — what
belongs in a rule, what rots, and the sorting principle for deciding between a code comment,
a rule, product truth and an ADR (§0 governing rule 7). Read it before editing any rule
file. The one addition specific to this file: a change to the API-contract flow lands in
these architecture rules and in [Service Rules](service-rules.md),
[React UI Rules](react-ui-rules.md), [Testing Rules](testing-rules.md) and
[Model Change Rules](model-change-rules.md) together, because the contract chain and the
generated-client regeneration it sequences span all five.
