# PoolMaster — Testing Rules

All services and clients must follow these testing standards. This document defines the testing strategy, contract verification rules, functional test expectations, and when old tests should be removed rather than preserved.

> **Architecture dependency:** This document assumes the stack in [architecture-rules.md](architecture-rules.md): Fastify + TypeScript backend, the single React PoolMaster web client, a future React Native mobile app, DTO-driven OpenAPI, and shared generated `hey-api` clients.

---

## 1. Testing Tools

### Backend

| Tool | Purpose |
|---|---|
| Jest | unit and integration test runner |
| Fastify `inject` | request/response integration testing |
| Prisma test DB / local infra | repository and route integration tests |
| `nock` / service mocks | external dependency isolation where needed |

### Frontend — PoolMaster Web

| Tool | Purpose |
|---|---|
| Vitest | unit and integration-style test runner |
| React Testing Library | user-focused component and page tests |
| MSW | request-level API mocking |
| Playwright | post-deploy browser E2E tests for the rebuilt PoolMaster web app |

### Mobile

Not built or scheduled: one React Native app with Expo for iOS and Android. Tooling is in
`rules/mobile-rules.md` §4 *Testing*.

### Testing Persona Boundary

- **Coverage planning** defines expected scenario/layer coverage in a feature test matrix when
  that planning artifact exists.
- **Verification** executes the relevant lanes, triages failures, and reports release
  confidence.
- **Code review** covers quality and regression risk, but does not replace coverage planning
  as the coverage-matrix owner.

### Core Testing Standard

Coverage percentages are only a backstop. The primary standard is behavioral
proof:

- every documented positive use case must be represented by at least one
  automated test at the most appropriate layer
- every documented negative/error/permission use case must be represented by at
  least one automated test at the most appropriate layer
- if a released behavior does not have a truthful automated proof, it is not
  considered complete just because line coverage thresholds pass

The 80% changed-file expectation exists to pressure slices toward writing tests,
but it does not replace use-case coverage. A slice with acceptable percentage
coverage but missing core positive/negative use-case proof is still incomplete.

### Coverage Floors

The backend unit suite enforces floors per file, not only over the whole suite, so a weak file
cannot hide behind strong ones and a new file cannot land untested (#1477). They live in
`coverageThreshold` in `tests/jest.config.js`, as globs: every file a glob matches must meet its
floor on its own, and a new file in a matched folder falls under it the day it is added.

- **Scoring, calculators, standings and settlement** (they decide who wins): 100% of lines,
  statements and functions, and every branch a test can reach. The floor is the lowest any of
  these files reaches (96% of branches today). A branch left unrun is a defensive one no input
  can reach, such as a default on a lookup in a map built from the same list; prefer reshaping
  the code so the branch does not exist over leaving it.
- **Services, module logic, route handlers, mappers, shared domain and shared DTOs**: 90% of
  lines and 80% of branches per file. That is every file under `modules/` except routes,
  `wiring.ts`, `*-job-requests.ts`, repositories, barrels and ingestion's provider `adapters/`
  and `persistence/` (but `adapters/balldontlie/`, which no live API reaches in CI, so its unit
  tests are its proof); every mapper in `packages/core-api/src/mappers` but its barrel; and
  everything under `packages/shared/domain` and `packages/shared/dto`. A mapper's unit tests name
  each of its null, omitted and per-sport cases. A handler's unit tests call it with a stand-in
  service and no Fastify app or database, normally through the request and reply doubles in
  `tests/support/handler-call.ts`, and name each refusal's status and code and that an error the handler does
  not own reaches the global error handler unchanged. The left-out files are proven by the
  integration and functional suites. A new file in a matched folder is held to 90/80 the day it
  lands, so it lands with its unit tests.
- A file matched by several globs must meet every one of them, so a scoring file is held to
  both its own floor and 90/80. A looser glob cannot carve out an exception.
- **The rest of the suite** has a suite-level floor. Jest leaves every file a glob matches out of
  `global`, so re-measure and re-set `global` whenever a glob is added, about 1 point under the
  new figure.

The floors are measured with Babel, the provider CI's `service-unit-tests` job uses. Raise a
floor as coverage grows; never lower one to pass. Meet a floor with tests that prove behavior
(§1A), never with application code shaped for a test (§1B).

**Every file has its own floor (#2103).** On top of the floors above, which stay as they are,
every file is held per file to at least **80% of lines and 80% of branches**:

- **Backend and shared:** every file under `packages/core-api/src` and `packages/shared`
  (generated clients aside), judged on the unit and integration runs merged, so a file counts
  as covered by whichever suite proves it (`scripts/coverage-floors-merged.json`).
- **Job code at 100% of lines and 96% of branches**, scoring's floor, in the same merged report:
  the job bodies, the runner and queue, domain events, the schedulers and the job lock. Jobs
  settle contests and move workflow status, so they decide outcomes the way scoring does. The
  job lock is a Postgres lock, so only the integration suite can prove it; a mock proves nothing.
- **Web:** every file in `clients/poolmaster/src` (`scripts/coverage-floors-web.json`), beside
  the folder floors below.

A file under its floor when the floor came in is a named exception at its number then, rounded
down. An exception only tightens: the check fails when the file improves until the exception is
raised, and when it reaches the floor until the exception is deleted. No exception is added and
none is lowered (`architecture-principles.md` principle 8): a new file lands at the floor, and
`rules:check:baseline-ratchet` fails a new or lowered one.

The webapp enforces per-folder coverage floors on top of its whole-suite floor:
every `clients/poolmaster/src/features/*` folder and every `src/lib` folder must
keep 90% of its lines and 85% of its branches covered (`vitest.config.ts`,
`poolmaster-unit-tests` in CI). A source file no test loads still counts, at 0%.
A slice that drops its folder under the floor adds
behavior tests for what it left uncovered; it never lowers the floor or excludes
app code to pass. The numbers live in `docs/CI-AND-QUALITY-GATES.md`.

### Logging and Branch-Proof Rule

When a slice is instrumenting logging or auditing branch behavior, the testing
goal is still behavioral proof, not log-string proof.

- Do not assert log message strings or snapshot raw log output as the primary
  test evidence.
- Tests must assert the natural outcome of the branch under test:
  - typed exceptions
  - normalized error envelopes/codes
  - returned values
  - state transitions
  - persistence/query results
- If branch logic is not testable without asserting logs, refactor the code so
  the branch behavior becomes testable directly.
- Logging/backfill slices are incomplete until the newly instrumented positive
  and negative branches are also covered by truthful automated tests at the
  appropriate lower layer.

---

## 1A. Test Self-Documentation

Every test must announce *what it is testing*. A test that does not explain its purpose is
hard to maintain and easy to delete for the wrong reason.

### The requirement

**A test name must state the behavior and its expected outcome, specifically enough that a
reader knows what breaking it would mean.**

```typescript
// Not enough — names the subject, not the behavior
it('handles archived leagues', ...)

// Enough — a reader knows what a failure costs
it('rejects DELETE on an archived league with 409 LEAGUE_ARCHIVED', ...)
```

That is the whole rule for ordinary tests. No ID is required.

**Assert the observable, not the call.** Prefer a returned value, a thrown typed error or the
persisted state to `expect(x.y).toHaveBeenCalledWith(...)`; keep a call-shape assertion only
where the effect has no other observable, and fix the ones already in a file when you next
touch it. A Prisma query or write is observable against Postgres, so it is asserted in an
integration test, not by a call shape on a Prisma double. The one exception is that several
writes land in one transaction, which has no end state to observe without fault injection; a
Prisma double may assert that they all went through the transaction client.

### Struck: the defect-reference requirement

Until 2026-09 this section **required** a regression test to reference its defect's issue
number, on the grounds that it linked the test to the incident that motivated it.

**That requirement is struck.** Set by the repo owner: the product is pre-launch and not yet
functional end to end, so a defect id on a test records the history of code that is still
being written. It is a tax, and the id adds a lookup rather than information — a test name
that states the behaviour and what breaking it would mean already tells a reader everything
they need.

No new test needs an id. A test name meeting the requirement above is sufficient, for
regression tests and ordinary tests alike.

**Existing ids stay.** Around 739 tests carry `pool-master-<suffix>`, `UC-` or `BR-` ids, and
mass-renaming them would be its own pointless churn. Leave them where they are; they are
harmless. But when a test is **deleted or rewritten**, its id goes with it rather than moving
into the replacement — see §1D.

Note this is the *second* generation of this convention to be dropped: the `UC-`/`BR-`
use-case and business-rule requirement was struck before it, for reasons the next section
records. Two rounds of the same outcome is the argument against adding a third.

### Why the use-case/business-rule requirement was dropped

`§1A` used to require every test to cite a `UC-` or `BR-` ID drawn from
`requirements/product-requirements/features/<feature>/use-cases.md` or `business-rules.md`.
Three things were wrong with that:

1. **It coupled a permanent test suite to documents designed to be deleted.** Those files
   are *feature-life* under `workflow-rules.md §0`, retired once a feature stabilizes. A
   permanent suite referencing IDs in impermanent documents accumulates dangling references
   by design.
2. **It taxed exactly the slices where a test matters most.** "If none exists, create or
   update the product artifact before expanding the test suite" landed hardest on small
   defect-fix slices.
3. **It was never real.** At the time of the decision the suite used `UC-` 6 times and
   `BR-` 4 times, against 985 defect-ID references — and at least one cited ID
   (`UC-GOLF-ADMIN-03`) resolved to no document at all. The rule was already a defect-ID
   rule in practice.

The scanner that enforced it (`check-test-traceability`) is retired with the requirement.
What remains — "is this name specific enough" and "is this a defect-fix test" — is a
judgment call, and per `rules/review-triggers.md §1` judgment belongs in review rather than
in a scanner that cannot make it.

---

## 1B. Forbidden Application-Code Patterns

Tests exist to exercise real production code paths. Production code must never be modified to accommodate tests.

### Forbidden in application code

- **Hardcoded sample responses** — `if (id === 'test-123') return { … }`.
- **Synthetic fallbacks** — returning a fabricated default object when the real lookup fails, *for the purpose of making a test pass*.
- **"Test mode" branches** — `if (process.env.NODE_ENV === 'test') { … behave differently … }` to produce predictable test outputs.
- **Mock data baked into production paths** — seed-style records, stub user accounts, or placeholder entities that production-flow code returns.
- **Suppressed errors that production should surface** — swallowing a real error so a test that expected success doesn't fail.
- **Branches that exist solely to fail in a controlled way under test** — code structured to *fail* unnaturally so a test can assert that failure.

If a test cannot be made to pass against real production code, the conclusion is one of:

1. The production code has a real defect — fix it.
2. The test is asserting something the contract does not actually require — fix the test.
3. The behavior is not exercisable at this layer — move the test to a layer where it is.

The conclusion is **never** "modify the production code to make the test pass."

### Where mocks and fakes belong

Mocks, fakes, builders, fixtures, MSW handlers, and `nock` interceptors live in **test code** (`tests/**`, `*.test.ts`, `*.spec.ts`, `clients/**/test/**`, MSW handler modules). They never live in `packages/`, `clients/poolmaster/src/`, or any other production source path.

### Repository surface

If you find yourself adding any of the patterns above to make a slice pass, **stop**. Surface the conflict to the user before proceeding. This is a hard rule — any instance is a blocking review finding.

See also `§3 Defect Verification Protocol` (formerly *Defect Regression Proof Rule*) for the failing-test-before-fix discipline that prevents the most common path into these patterns.

### Test doubles are typed by the contract they stand in for

A double typed `any` keeps passing when the interface it replaces changes, so the suite stays
green while the contract underneath it moves. Type every double at its source; ESLint's
type-aware rules hold `tests/**` to this.

- **Ports** use the whole-interface fakes in `tests/support/repo-fakes.ts`, overriding only
  what the test cares about.
- **An override that computes its result** uses `mockFn<Port['method']>(impl)` from
  `tests/support/mock-fn.ts`, so its parameters and return are checked against the port.
  `jest.fn().mockImplementation(...)` is `jest.Mock<any, any>` and checks nothing. A fixed
  value needs only `jest.fn().mockResolvedValue(x)`.
- **A partial Prisma double** stays an uncast object literal, so the test reads its delegates
  as `jest.Mock`s rather than `any`, and crosses into `PrismaClient` once at the constructor through
  `asPrismaClient` in `tests/support/prisma-double.ts`, or, for an adapter built on one owner's
  client (`ClientFor`), through `asOwnerClient<Owner>` beside it.
- **A spy that calls through to the real method** on a prototype reads the method first with
  `callThrough(Class.prototype, 'method')` from `tests/support/call-through.ts`, then calls
  `method(this, ...args)` inside `mockImplementation`. The method keeps its own parameters and
  result, and never runs without its instance; `jest/unbound-method` refuses the bare
  `const m = Class.prototype.method` it replaces.
- **A logger** is `fakeLogger()` from `tests/support/fake-logger.ts`: a whole
  `FastifyBaseLogger` of `jest.fn()`s, not a local literal of the methods the test expects.
- **A sport-data provider** is `fakeSportDataProvider(overrides)`, and a `ProviderRegistry`
  holding it is `registryWith(provider)`, both in `tests/support/fake-sport-data-provider.ts`.
- **A third-party data API** (BALLDONTLIE) is `createFakeBalldontlie` from
  `tests/support/balldontlie-fake-api.ts`, which checks every request and every served reply
  against the vendor's vendored OpenAPI document. Its replies are fixtures under
  `tests/fixtures/balldontlie/`, each of which must fit that document; a fixture the vendor
  could never send proves nothing about the contract. Each league's contract test compares the
  adapter's schemas with the document's components through `contractGapsAgainst`
  (`tests/support/balldontlie-contract-gaps.ts`). The exception is a **recorded** fixture
  (`<league>/recorded-*.json`): a response the live feed really sent, saved verbatim under the
  request that fetched it by `npm run balldontlie:record`. The vendor's document is not reliable
  (scores and quarters it calls integers come as null), so each league's mapping tests also read
  its recorded files, and where a recorded response departs from the document the adapter is held
  to the feed; the schema's comment and the fixtures README record that departure and why. **A defect
  caused by a feed response the adapter did not expect saves that response as a recorded fixture,
  and its failing-first test (§3) reads it.** The weekly `BALLDONTLIE feed drift` workflow
  re-records every recorded response and raises a change in its shape.
- **A collaborator typed as a class** (private fields, so no literal can be one) is
  `stubInstance(Class, { method: jest.fn() })` from `tests/support/stub-instance.ts`.
- **A Fastify request or reply** stays an uncast literal and crosses over once at the call
  through `asFastifyRequest` / `asFastifyReply` in `tests/support/fastify-doubles.ts`.
- **An HTTP response body** is read as `res.json<ResponseDto>()` with the route's shared DTO
  type, not as a bare `res.json()`.
- **An asymmetric matcher inside an object literal** (`{ id: expect.any(String) }`) needs
  `import { expect } from '@jest/globals'` at the top of the file: `@types/jest` types every
  matcher as `any`, and the `@jest/globals` copy types it as an `AsymmetricMatcher`.
- **A mock whose calls the test reads back** (`.mock.calls[0][0]`) is typed at its source, with
  `mockFn<Port['method']>(impl)` or `jest.fn<Return, Args>()`, or the read becomes
  `toHaveBeenNthCalledWith(1, expect.objectContaining({ ... }))`.
- **A private method under test** is reached as `service['method'](...)`, which TypeScript
  types, not as `(service as any).method(...)`.
- **A value the test expects to be present** (`result.data`, `rows.find(...)`) is narrowed with
  `expectDefined(value)` from `tests/support/expect-defined.ts`, not `value!`. It fails at
  that line with a clear message instead of a `TypeError` further on; ESLint's
  `no-non-null-assertion` forbids the `!`.
- **Test data sets inputs, never computed values.** A column whose schema doc says
  `Source: COMPUTED (...)` (alone or beside another source) is filled by the code that computes
  it, so a fixture, builder, test or the test-data loader sets the inputs and lets that code
  run: a match's teams and seats, not its conference; a Game's scores, not its outcome. In #2749
  the test data hand-set each NFL playoff match's `SportEventRoundMatch.seedGroupId`, so the
  tests agreed with the fixture rather than the code and a release defect shipped. Builders
  leave COMPUTED fields to the code. A status or computed column is written only by its owner
  (`architecture-principles.md` §4 *The target shape*), and a builder in `tests/support` reaches
  a computed state by calling that owner: a result through the result writer, a slot's dates
  through the sync's write, a settled place through settlement's writers. A status or computed
  column value no production code can make is written only in `tests/support/unreachable-states.ts`, one named function per
  state, and only for one of four reasons, which its comment names: the database refuses it (the
  test proves the refusal), another connection wrote it mid-race, an earlier deploy stored it,
  or it is a corrupt state production refuses or repairs (the comment names that guard). A test
  of a state that fits none of these tests nothing production does, and goes with the code only
  it reaches. Shared rows a suite seeded and must put back go through
  `tests/support/teardown-writes.ts`. Review holds this; no check script reads it.
- Never clear a type error or lint finding with `as X`, `as unknown as T` or `as never` on a
  double. That makes the double lie about the contract, which is worse than `any` because it is
  invisible. (`as never` fits any parameter, so it is the same escape hatch in one step.)
- **A domain object** comes from its typed builder in `tests/factories` (`buildLeague({ id })`):
  one per domain type, returning a complete, valid object, with overrides for the fields the
  test is about. A type with no builder yet gets one in the PR that first needs it. The lint
  rule `poolmaster/no-test-double-cast` refuses `as unknown as` and `as never` in tests; the
  shared escape hatches above (`asPrismaClient`, `asOwnerClient`, `asFastifyRequest`, `asFastifyReply`,
  `asRouteRequest`, and `stubInstance`, whose instance comes from `Object.create`) hold the one
  cast each and are exempt. There is no baseline: a new cast fails lint. A request the generated
  SDK refuses goes through its raw client (`client.put({ url, path, body, security, headers })`).
- **A value typed `unknown` or `any` is checked, never cast.** With type information the same
  rule refuses `x as T` when `x` is `unknown` or `any` (a caught error, `JSON.parse`, a
  `response.json()`, an untyped mock's `mock.calls`, a job row's `payload`), or an array or
  tuple with such an element (`rows as Contest[]` on an `any[]`): the cast claims a shape
  nothing checked. Parse it with its zod schema (the DTO's, the job type's payload schema,
  or a small one beside the test for a shape that has none), type the double by the contract so
  its calls are typed (`mockFn<Port['method']>`), assert on it with a matcher
  (`toHaveProperty('body', …)`), or narrow it: `instanceOf(error, Class)` and `codeOf(error)` in
  `tests/support/narrow.ts` (`instanceOf` in the web app's `src/test/narrow.ts`),
  `loggedEntries` and `callsLogging` for a logger double's lines, `readOpenApiDocument()` for the
  generated spec. `as const`, `as unknown` and `as any` claim nothing and pass.
- **`Reflect.set`, `Reflect.get` and `Reflect.deleteProperty` are not a way round the type
  check.** Writing or removing a member with them, or reading one the type does not declare, is
  allowed in a test only for a value deliberately outside its type or a member deliberately
  absent: a stored status the enum no longer has, a navigator with no `sendBeacon`, a server
  answer missing a field, a retired export that must stay gone. Start from a complete, valid
  object (a builder's), change only that one member, and say in a comment on the line what is
  out of type and why the test needs it. A fixture that merely lacks fields gets them from its
  builder instead. Their ordinary uses need no comment: forwarding in a `Proxy` trap, restoring a
  global the test replaced, and a fake copying a typed patch onto its row. Review refuses any
  other use.

---

## 1C. Test-Disable Discipline

A skipped, todo'd, or expected-to-fail test is a hole in the suite. The auto-merge gate
is meaningless if "all green" is achieved by silently turning off the tests that are not
passing.

**There is no marker that makes a skip acceptable.** A test that cannot pass is fixed or
deleted.

### Why there is no escape hatch

This rule used to permit a skip paired with a `SKIP: #NN` comment naming a tracking
issue. That was a worse rule than no rule, for two reasons:

- **The marker was permanent.** Nothing reconciled a `SKIP:` comment against the issue it
  named, so the issue could close — or be closed as stale years later — with the skip still
  sitting in the suite, still green, still claiming coverage it did not have.
- **It made the wrong thing easy.** Writing a comment is cheaper than fixing a test or
  arguing for deleting one, so the marker became the default resolution for any test that
  went red, which is precisely the failure the section exists to prevent.

The two cases the exemption was written for both have better answers. A test asserting
behavior deferred to a future slice should be **deleted**, with the behavior captured in
the issue that will implement it — the test is not signal until there is something to
assert against, and an issue is a better carrier for that intent than a disabled test. A
test blocked by a fixture or environment is a **broken fixture**: fix it, or delete the
test and note the gap in the slice's closing comment, where a human reads it.

### Forbidden in all cases

- `it.skip(...)`, `xit(...)`, `test.skip(...)`, `xtest(...)`
- `describe.skip(...)`, `xdescribe(...)`
- `it.todo(...)`, `test.todo(...)`
- `it.fails(...)`, `test.fails(...)` (Vitest expected-failure marker)
- `it.failing(...)` (Jest equivalent)
- `test.fixme(...)`, `test.describe.fixme(...)` (Playwright's skip)
- `test.fail(...)` (Playwright's expected-failure marker), and `testInfo.skip()`, `testInfo.fixme()`, `testInfo.fail()`
- Test files renamed to `.skip.test.ts` or moved into a `skipped/` directory to evade discovery
- `pending(...)` calls inside a test body
- Hand-rolled early-`return` from a test body that bypasses assertions

### Enforcement

`poolmaster/no-disabled-tests` (`eslint-rules/no-disabled-tests.mjs`) fails the lint gate
on every form above except the last. It replaced a line-based scanner in #158; the repo had
zero skipped tests at that point, so the unconditional ban locked in the existing state
rather than demanding a cleanup.

The early-`return` form is **not machine-checkable** — an early return is indistinguishable
from ordinary control flow — so it stays a review item:

- Any skipped/todo/expected-fail test introduced by the slice is a **TEST / HIGH** finding
  and blocks merge.
- Any test body that returns before reaching an assertion is a **TEST / HIGH** finding and
  blocks merge.
- Re-disabling a test that was re-enabled in a prior slice is a regression: surface it to
  the user rather than handling it in the diff.

### Known flaky tests are tracked, never skipped

A test that fails and then passes on a re-run of the same commit is a defect, in the test or
in the code, that has not been found yet. "Flake" is never where it ends.

- **Listed in the same turn.** Whoever sees such a failure adds the test to
  `tests/flaky-tests.json`, with a ticket opened for it, in the same turn: `file` and `test`
  (its title as written in the file), `ticket` (an open issue whose only scope is that
  test's fix), `firstSeen`, `fixBy` (a date, normally two weeks out) and `cause` (what is
  known, with the run that showed it). A test already listed gets the new run added to its
  ticket. "Flake", "flaky" or "passed on re-run" is never a PR's or a ticket's closing note.
- **Tracked, not quarantined.** The list changes nothing about how a test runs: no runner
  reads it, and no listed test is skipped, retried or moved out of the gate. It still fails
  its PR when it fails, and being listed earns it no extra re-run.
- **Removed with the fix.** The PR that fixes the test removes its entry, and its ticket
  closes with that PR. The fix follows §3 *Defect Verification Protocol*, which for a flaky
  test means showing the cause (a race, a leftover, an ordering) and a test that pins it.
- **Enforcement.** `scripts/check-flaky-tests.mjs`: on PRs (`rules:check`) it checks each
  entry's test still exists and its fields are well formed; daily
  (`.github/workflows/flaky-tests.yml`) it also fails on a ticket that is not open and on an
  entry past its `fixBy` date, which the daily CI check reports. A date passing never blocks
  an unrelated PR. An overdue entry is fixed or its date moved, on its ticket, with the
  reason.

---

## 1D. Tests Follow The Code They Test

Set by the repo owner, 2026-09-26. Test propagation is reduced the same way implementation
propagation is: **a test belongs to exactly one implementation, and it goes where that
implementation goes.**

### Tests must earn their place

> "Tests must earn their place. If they have no value, don't carry them forward. If they
> represent a good use case and test case, layer them into the correct test class accordingly.
> But stop trying to preserve tests that exist only to enforce code we are deleting."

That is the governing principle, and it decides the three cases:

| The old test | Do this |
|---|---|
| Exists only to enforce the shape of code being deleted | **Delete it.** No replacement owed |
| Describes a use case that still holds | **Re-express it** at the layer where it is observable (see *Test layering*), written against the new implementation |
| Cannot be placed at any layer without asserting which method was called | It was never testing behaviour. **Delete it** |

The default is delete. A test survives by being a case worth asserting, not by having existed.
Preserving a test because deleting it feels like losing coverage is how a suite ends up
enforcing the code it was meant to outlive.

### Removing code removes its tests

If the code is being deleted, delete its tests in the same change. Do not repair them, do
not port them to the replacement, do not leave them asserting something that no longer
exists. A test written against code you are removing is testing the wrong thing by
definition.

This includes tests that still pass. Passing is not evidence a test is worth keeping.

### Migrating code replaces its tests

When a function or query moves to its correct implementation, write the test for the new
implementation as part of that change. **That new test is the replacement for the one you
deleted** — not an addition to it.

Deciding what the new test must cover is work you have already done: consolidating shadow
implementations means comparing their use cases, and those cases are the specification. So
the new test is written from that comparison, not from the old test's assertions.

**The documented operation set is the specification — not the shadows.** Set by the repo
owner, 2026-09-26: *"the shadow tests don't necessarily represent something that must be
tested. The existing code isn't necessarily correct. We have a documented domain model and
set of operations for this domain model. So tests should reflect the actual carry forward
operations. We don't have to preserve bad use cases."*

So the new test's cases come from `docs/DOMAIN-OPERATIONS.md` and the access rules, and the
shadows are read as **evidence of what the code does, not a statement of what it should
do**. A case the shadows cover that no documented operation calls for is a candidate to
drop, and dropping it is the default.

### The procedure

Set by the repo owner, 2026-09-26, after it was run on the User cluster:

> "Mine the superset of use cases, but try to justify if they are worth carrying them forward
> or not. If so, add them to the documentation and implement in the correct place with the
> correct tests. If not worthwhile, delete the code and tests and don't bother implementing at
> all in the new implementation."

1. **Mine the superset.** Enumerate every case the shadow implementations and their tests
   cover — all of them, not just the surviving implementation's. This is evidence gathering,
   so be exhaustive and do not filter yet.
2. **Justify each one.** For every case, say why it exists and whether it should survive.
   "Why it exists" is usually recoverable: a defect tag, a guard that predates a better guard,
   a fix applied to one surface and not its twin. That history is the argument for or against
   carrying it.
3. **Surface the ones with no documented basis and ask.** A case the documented operation set
   does not call for is a candidate to drop, and dropping is the default — but whether a given
   guard is a real requirement or accumulated habit is the repo owner's call. Present the
   case, the reason it probably exists, and a recommendation.
4. **Carried forward → document it, then implement it.** The case goes into
   `docs/DOMAIN-OPERATIONS.md` (or the relevant rule) *before* or alongside the code, so the
   documented operation set is what the next reader consults, not the implementation. Then
   implement once, in the right place, with the test at the right layer.
5. **Not carried forward → delete the code and the test, and do not reimplement.** No
   stub, no TODO, no "kept for reference." It is gone, and the decision is recorded in the
   commit that removes it.

The point of step 4 is that the documentation accumulates the spec. Each slice leaves
`DOMAIN-OPERATIONS.md` a more complete statement of what the product does, so the next slice
mines shadows against a stronger reference and has fewer open questions than the last.

### Drop the defect reference; do not carry it

A deleted or rewritten test's defect id — `#142`, `pool-master-<suffix>`, `UC-`/`BR-` — goes
with it. Do not migrate the reference into the replacement test and do not record it in a
comment.

Set by the repo owner, 2026-09-26: *"I don't care about carrying defect references forward if
the test case is moved. This code is not even functional yet. Logging defects in code comments
and test cases is not helpful. It's just an unnecessary tax."*

If the behaviour still matters, the replacement test asserts it and its **name** says what
breaking it would mean — which is what §1A asks for and is the whole of what a reader needs.
The id adds a lookup, not information.

### What this rule rules out

- Repairing an assertion during a refactor so it matches the new code. That converts a
  mirror of the old implementation into a mirror of the new one and produces no safety.
- Keeping a test "for coverage" when the code under it is gone.
- Adding a test during a migration that has no deleted counterpart and asserts no behaviour
  the migration changed — it has not earned its place. An invented call-count or efficiency
  assertion is the usual form.

### The test count is an outcome, not a target

Consolidating N implementations into one should leave roughly one implementation's worth of
tests, covering N implementations' worth of cases. If the count is not falling as
implementations collapse, tests are propagating independently of the code — which is the
same defect as a shadow object, one layer out.

Do not set a count as a goal in either direction. Let it fall out, then explain the delta.

## 2. Test Layers

### Which tests a change needs

Read this table when planning, building or reviewing a ticket. Each row is one type of test: the
layer it lives in, the job it owns, what it must not be relied on for, the change that requires
it, and where it runs. A ticket's *Tests* section names a row for every scope line that matches
(*Each slice names its layers* below), and a review checks each one is present. A behaviour is
proven in the row that owns it; no other row's test stands in for it. The section named beside
each test type says how to write it.

| Layer | Test type | Owns | Does not own | Required when the change… | Runs |
|---|---|---|---|---|---|
| Unit | Logic test (`tests/unit`; §1B, §7) | How a service, calculator, mapper or job handler reacts to every case of data its dependencies can return: every branch of business logic, against port doubles and typed builders. Gates, for all test code: no `as unknown as`, `as never`, or `as T` on an `unknown` or `any` value (`poolmaster/no-test-double-cast`), no hand-set computed column (§1B, held by review) | Queries, ORM mapping, or what a repository returns for given rows | adds or changes any logic | every push, no DB |
| Unit | Domain event handler test and the pinned handler map (§8) | This event in, these job requests out; the map changes only on purpose | The work the jobs do | adds or changes a follow-up | every push, no DB |
| Repository integration | Postgres test per case (`tests/integration/core-api`; *The unit/repository boundary* below, §6, §9C) | Each case a repository method serves (its port doc's `Cases:` list) against Postgres: each filter, join, order, aggregate and write, and the mapping between Prisma rows and domain types. Gates: every query call runs in one (`check-query-call-sites`), every listed case is named by one, and every write that picks rows by a filter has a `[leaves-others]` test (`rules:check:query-cases`) | Business decisions made on the results | adds or changes a repository method or its query | CI shards, real DB |
| Repository integration | Migration test (`model-change-rules.md` *Migration Rules For Backend Model Cleanup*) | The migration applies to a database holding the rows the old model allowed, and leaves them right | Code that reads the new shape | adds a migration that moves rows from one shape to another | CI shards, real DB |
| Route integration | Route test (`app.inject`; §6, §10) | A route's auth, validation, typed refusals and league scoping, against stored rows. Gate: every refusal code and finding kind is asserted by a route or FAPI test (`rules:check:untested-rules`). The route table test (`tests/integration/core-api/route-table.integration.ts`) runs every route in the generated API: another league's id is refused with a typed 403 or 404, every write to an inactive league is refused, a caller with no session gets 401 and one without the role a route's gate asks for gets 403, each writing nothing, a malformed id in a route path answers 400 before the route runs, and every create sent twice at once writes what one send writes, never answering 500; a new route is in it automatically, and only an entry with its reason in `tests/integration/route-table-exceptions.ts` leaves it out. An entry for an open defect names its ticket and keeps the route in the check, which must still fail, so the fix fails the suite until the entry is deleted | Every branch of the logic behind it (unit) | adds or changes a route | CI shards, real DB |
| Route integration | Query scaling test (§9B) | A read holding an array, or a call taking a list, costs the same statements at 2 rows and 20 | What the rows say | adds or changes a GET whose response holds an array, or a route, service method or job that takes a list or returns one | CI shards, real DB |
| Route integration | Job test (§6, §8A) | A job does its work against stored rows, is harmless run twice, and handles data that arrives late. Gate: every job type has a `[run-twice]` test (`rules:check:job-repeat-tests`) | Every branch of the handler's logic (unit) | adds or changes a job type | CI shards, real DB |
| Contract | Contract verification (§4) | Live request and response shapes against the shared DTO schemas, on representative endpoints | Behaviour | adds or changes a DTO or a route's shape | CI, real DB |
| FAPI | Functional API flow (`tests/functional`; §6 *Backend Functional API Tests*) | A user flow through the generated SDK over real HTTP | Exhaustive branches or query cases; a real league's own reference rows against played data (a season row: a committed set never loads into a real league in the shared functional database, §9A) | adds or changes a user flow, or a step of one | CI shards, real DB |
| Full season | Season row (`tests/season`; its README) | A whole season for one league shape from a fresh database: league, email invites, contests from setups, picks, results through the sync from a fake provider vendor, settlement, re-settle, the year's close; the wiring across modules, jobs and sweeps. Also a real league's own reference rows (its rounds, seats, tiers, periods and contest setups) against played data: the league's committed test data set sent by the sender and played through its documents, a file a fresh site (the README's *A real league's own reference rows*) | A branch's cases (unit) | adds a contest type, a league shape or a settle path | nightly and on demand (`season.yml`), and the stability gate: a red night is a defect fixed before other API work merges (`workflow-rules.md` §2 *Know The CI Baseline Before You Start*), and the required check `season-suite` on PRs into main (`architecture-principles.md` §5, move A), run when the PR opens and again before merge (`season-gate.yml`; `workflow-rules.md` §6 *The season suite before merge*), and locally on the pushes between (§3) |
| Web unit | Component test (`react-ui-rules.md` §7 *Required Frontend Test Layers*) | A shared or product piece's behaviours, events, states and refusals, once, beside the piece | How it looks (no class name, computed style or picture); what the API answers | adds or changes a shared or product piece | every push |
| Web unit | Helper test (same section) | What a helper that stays or is shared decides, such as which words a value gets | A hook or helper the screen test already shows | adds or changes such a helper | every push |
| Web integration | Screen test with MSW (§5) | What the page itself decides: which data it shows, what it sends, where an action leads, against the generated client's real shapes | A shared piece's Save, busy, refusal and loading behaviour (its component test); whether the API really answers that | adds or changes a page or a flow on it | every push |
| Browser | Journey (§6 *Browser E2E Tests*) | A real user completes a use case through the built app and the real API | Every branch or state of a screen | adds or changes a user journey | pre-merge, local stack with a throwaway DB |
| Browser | Screen-matches-API row (`clients/poolmaster/e2e/screen-matches-api.moves-world.e2e.ts`; §6 *Browser E2E Tests*) | For each contest type and state, a member's and a commissioner's pages show no error card, raw key or failed request, and offer exactly the actions the API allows | The rules behind those actions (unit, route) | adds a contest type or state, adds an action control (it carries `data-action` and its rule in `e2e/helpers/screen-actions.ts`), or changes which actions a page offers | pre-merge, local stack with a throwaway DB |
| Browser | Deploy gate, the `deploy-gate` project (§6 *Browser E2E Tests*) | The deployed stack boots and a root admin can sign in | Any product behaviour; it writes no data | changes deployment, boot or sign-in | after a QA deploy |
| Any | Failing-first defect test (§3 *Defect Verification Protocol*) | The defect fails on the old code and passes on the fix, in the row where the defect lived | Anything beyond the defect | fixes a defect | with that row |

**Season coverage is by situation, not by league.** The season suite has a row for every way a
contest plays, not for every league or setup (#3864), and three checks hold it. Every committed
test data set loads on a fresh site (`every-set.season.ts`). Every switched-on league's set is
played to its end by a row that declares it in `rows.ts`: `playCommittedSet` checks at the end that
every event of the league is final and no finding of it is open but the one kind the declaration
names with its reason. And every situation and variant of a switched-on league's active setups has
a contest played (`coverage.season.ts`). `tests/season/situations.ts` lists the facts play forks
on, one line per fact naming what forks on it: the league's sport, scoring family and participant
type, the setup's type, coverage and slot shapes (its situation), and its rules and scoring settings (its
variant). No league or provider is a fact, and the sport is in the situation only. What a row plays is what `rows.ts` declares for its
file, and the harness holds the row to it: a contest made from a setup, or a set played to its
end, that the file does not declare fails there, and anything declared that the file never played
fails after it. A setup or set no row can play yet is held only by an open ticket in `rows.ts`'s
pending lists. So a change that adds a fact the app forks on adds its line, and a change that adds
a setup with a new situation or variant, or a switched-on league's set, adds the row that plays it,
in the same PR.

**The unit/repository boundary.** A unit test replaces a repository with a double typed by its
port (§1B *Test doubles are typed by the contract they stand in for*), so the domain types are
the same objects the real repository returns. The double answers what the test scripts; it is
never evidence that the real query returns that. So **every repository method a service calls
has its own repository integration test against Postgres**, covering each case the services rely
on (for example "a Game's notification finds its event when the event has no provider
mapping"). A unit test passing with a scripted answer and no repository test behind it is a
missing test, not a covered one. This binds every new or changed repository method; CI holds it
for every query call and each named case (§9C *Every Query Runs In A Repository Test*), and a review
enforces it (`review-triggers.md` §10). An older method found without such a test is filed as a
test-gap ticket; it does not put unrelated PRs out of policy.

**Line coverage cannot see a query.** A Prisma `where` is one expression, so any call to the
method marks its filters covered whatever case ran. The repository coverage floor (§6
*Repository Coverage Floor*) is a floor; it is not the proof that each case of a query was
tested. A review checks that a new or changed repository method has a test of the case the
change is about.

**In-memory fakes** (`tests/support/in-memory-*.ts`) are port doubles that store rows so a
service test can read back what it wrote. They are unit-layer doubles like any other: they prove
nothing about a query. But a fake that picks or orders rows re-implements its adapter's query, and
a service test passes on the fake's version of it, which is how code-scan finding A1 shipped. So
**every port method of a fake that picks or orders rows runs in a contract suite against its
Postgres adapter**: the fake's suites in `tests/integration/contracts/` (one file, or one per part of a
large fake) call
`describeRepositoryContract` (`tests/integration/repository-contract.ts`), which runs each case,
with the same expectations, against the adapter over Postgres and against the fake. A case seeds
through the world each target builds (Prisma rows for Postgres, the fake's own helpers for the
fake) and never asks which target it is on; its titles name the method as `<Port>.<method>`, as
§9C names cases. When a case fails on the fake, the fake is fixed to match the adapter, or, where
it cannot be made to match, its filtering is deleted and the service tests script their answers
with a typed double. A unit test that leaned on the fake's difference is wrong too, and changes
with it. `scripts/check-fake-contracts.mjs` reads each fake's port methods whose body (or a helper
of its file it calls) filters, finds, tests or sorts rows, and fails one no contract suite of that
fake names; it runs in `rules:check` and has no baseline. A scripted answer (a map a test sets,
read by its key) is a typed double and needs no case. A fake method no unit test reaches throws
(`tests/support/unexercised.ts`) instead of answering untested: a test that needs it puts the
method back with its contract case.

### Each slice names its layers

Coverage floors (§1 *Coverage Floors*) say how much of a file runs; they do not say a behaviour
is proven at the layer that can see it. A route's query count, a migration applying to real
rows, or a journey reaching settlement only shows up in its own suite. So each slice ticket's
*Tests* section names, for every scope line, the rows of *Which tests a change needs* above that prove it
(`workflow-rules.md` §1 *A slice ticket is a checklist*), and the PR ticks each with the test
file. A layer the ticket names and the PR lacks is a blocking review finding; a layer the
slice skips is stated with its reason. The floors stay as CI gates beside this.

---

## 3. Required Local Quality Gates

**The gate list itself lives once, in
[`workflow-rules.md`](workflow-rules.md) §3 *Required Local Validation Before Push*.** This
section used to carry a second copy; the two had drifted — this one treated `api:validate`
as conditional on an OpenAPI change, which is wrong, because building the contract output boots the app to
export the spec and so fails on any change to application bootstrap. Run the list there.

What belongs here is what a gate failure means for a *test*:

- The precursor to the CI-baseline rule is local truthfulness: if the relevant
  required local suites for a slice are failing, the slice is not finished.
- Focused or nearby test runs are useful for iteration speed, but they are
  additive only. They never replace the required local gate set before commit
  or push.
- A slice that passes only targeted tests but skips a required broader gate is
  still unvalidated. If CI later finds a stale unit/integration/functional
  failure that the required local gate would have caught, that is a workflow
  failure, not a CI-only surprise.
- DB-backed integration tests may need to run outside the agent's sandbox/container when they depend on a developer-local Postgres instance such as `localhost:5432`.
- In those cases, ask for permission and run the exact integration command outside the sandbox rather than treating the failure as an application defect.
- If a DB-backed integration command fails with a local connection error in the sandbox but local database commands such as `prisma migrate deploy` or `psql` succeed, retry the exact test command outside the sandbox before assuming the failure is in application code.
- Treat `poolmaster_test` as an always-disposable local test database. It is
  acceptable to reset or recreate it before an integration, FAPI, or merged
  coverage run.
- If a DB-backed run was interrupted or residue is suspected, prefer the
  supported reset-first path:
  - confirm local Postgres is running
  - rerun the exact command once Postgres is available
  - if `poolmaster_test` still looks dirty, use `npm run db:test:reset` or the
    matching `:fresh` script (`test:service:integration:fresh`,
    `test:service:functional-api:fresh`). These
    work from agent sessions too: the reset drops and recreates the `public` schema
    through `prisma db execute`, then runs `migrate deploy`, rather than calling
    `prisma migrate reset`, which Prisma refuses for an AI agent. It refuses any
    database whose name does not end in `_test`.
- Backend work must not be pushed with required test gates intentionally
  skipped. CI is confirmation, not the first place we discover missing local
  validation.
- "I ran the tests closest to the code I changed" is not sufficient when the
  repo rules require broader gates. Shared-model, shared-contract, or shared
  service changes must still clear the full required local suites because stale
  assertions often live outside the immediately touched files.
- Failing automated tests indicate either:
  - a real defect that must be fixed immediately, or
  - a test that is no longer truthful and must be corrected or removed in the
    same slice
- Do not knowingly deploy broken or half-implemented code behind a green-ish
  test story. If the released behavior is still broken, the fixing slice is not
  done and deployment should stop.
- Webapp work that changes shared domain types, DTOs, generated contract
  outputs, backend mappers, or backend response shaping is not frontend-only
  testing scope. Treat it as backend-impacting work and rerun the full backend
  gate set before push.
- When a slice changes the backend model, rerun and repair every impacted suite
  in the local gate set as part of that slice. Stale mocks, factories,
  builders, or setup helpers are not separate cleanup work; they are part of
  the model-change fix.

### Defect Verification Protocol

(Formerly *Defect Regression Proof Rule*.)

For any slice whose purpose is to fix a defect (a bug, a regression, a wrong-behavior report), the slice must include both:

1. **A failing test that reproduces the defect** *on the broken code*. The test asserts the expected correct behavior and demonstrates that the unfixed code violates it.
2. **The fix** that makes the test pass without weakening any unrelated test.

### Required ordering and visibility

The slice must make both halves visible in its history:

- **Preferred:** two commits — `commit 1` adds the failing test (and may temporarily mark it `it.skip` only if absolutely required to keep `main` green; this is rare). `commit 2` lands the fix and unmarks the test. Both name the same defect in their test names; no id is required (§1A).
- **Acceptable:** one commit when adding the failing test alone would block other work. The PR description must then explicitly state that the test was written first and observed to fail before the fix landed, and the issue's closing comment must record the failing-then-passing observation.

The intent is reviewable proof that the test actually catches the defect — not retrofit confidence after the fact.

### Required behavior

- Start by writing or updating at least one automated regression test whose assertion would fail if the old buggy behavior were still present.
- Prefer a red → green loop locally: run the new regression test before the fix, confirm it fails for the right reason, then implement the fix and rerun it to green.
- If the defect is discovered after code is already partially patched, tighten the regression test so it still clearly proves the old behavior would fail and explain that in the slice notes or handoff.
- Do not introduce synthetic failures just to make a regression test go red. The regression test must exercise the real escaped scenario and assert the natural buggy outcome or signal, such as an unexpected extra fetch, stale UI, wrong state transition, or incorrect returned value.
- Do not settle for post-fix snapshotting or cache-shape assertions when the real regression risk is a user-visible failure mode such as a refetch loop, thrown error state, broken navigation, or stale screen state.
- After the focused regression test passes, run the full required local gate set for the slice. Focused tests prove the bug; broad gates prove the fix did not regress the rest of the repo.

### Test placement

The failing test goes in the layer that most naturally proves the defect:

- API-visible bug → functional API test
- Persistence/query bug → repository integration test
- Pure logic bug → unit test
- A feed response the adapter did not expect → a unit test reading that response, recorded (§1B *Test doubles are typed by the contract they stand in for*)
- UI bug → frontend integration / Playwright test

Adding the test only at a layer where it cannot actually catch the defect (e.g., a unit test for a bug that only reproduces with a real DB) does not satisfy this rule.

### The failing second write

A change that writes more than once (a row and its finding, standings and the contest's status)
proves it commits together with an integration test in which the second write fails and the first
did not stick. The database refuses the second write through a trigger the test adds and drops
(`tests/integration/refused-writes.ts`, `whileTableRefuses`), optionally only when a column
changes; the test drives the real route or job, and asserts the first write's rows as they were.
It must fail with the unit of work switched off (`architecture-rules.md` §5 *What shares a
transaction*): a refusal that stops the first write too proves nothing.

### Two writers of one value

A value with two writers (`architecture-rules.md` §5 *What shares a transaction*)
proves its lock with an integration test on two real connections: the test holds the row from a
second connection (`tests/integration/contest-lock.ts`, `holdTransaction`) and shows each writer
waits, is refused, or its guarded write lands nothing, and that a writer that waited finishes
right after release. No pause hook goes into production code.

### Traceability

**No defect id is required.** §1A's reference requirement was struck in 2026-09; this section
used to carry it from the other direction and no longer does.

What the failing test must do is **name the defect's behaviour** — what was wrong and what
correct looks like — specifically enough that a reader knows what breaking it would mean. That
is §1A's ordinary requirement, and it is the whole of it.

### When this rule does not apply

- Slices that add genuinely new behavior (no prior code path to defect against) — the use-case coverage rules in §1 still apply; the defect protocol does not.
- Slices that refactor without behavior change and are covered by existing tests.
- Slices whose only purpose is documentation, dependency bumps, or test-infrastructure work.

---

## 4. Contract Verification Rules

PoolMaster treats API contracts as first-class test surfaces. Contract verification is an **execution gate**, not a follow-up task.

- Contract verification suites must validate live responses against DTO Zod schemas using `.safeParse()`.
- New or changed endpoints must update:
  - `tests/integration/core-api/contract-verification-web.integration.ts`
  - `tests/integration/core-api/contract-verification-root-admin.integration.ts`
  - or a clearly equivalent contract-verification suite
- If response shape changes, update the contract-verification case in the same change.
- Do not rely on TypeScript alone to prove runtime payload shape correctness.

### Contract Verification Gate

A backend slice that adds or changes an API endpoint is **not complete** until a contract-verification case exists for that endpoint.

If the contract-verification suite files do not yet exist, the first slice that adds or changes an endpoint must create them. Subsequent slices add cases to the existing suites.

**Minimum contract-verification case per endpoint:**

```typescript
it('GET /api/v1/<resource> matches <Resource>ResponseSchema', async () => {
  const res = await app.inject({ method: 'GET', url: '/api/v1/<resource>', headers: authHeaders });
  expect(res.statusCode).toBe(200);
  const parsed = <Resource>ResponseSchema.safeParse(JSON.parse(res.payload));
  expect(parsed.success).toBe(true);
});
```

Do not defer contract verification to a "testing cleanup slice." It is part of the slice that changes the contract.

A functional SDK journey that already holds the live response is a clearly equivalent suite: check
it there with `expectMatchesSchema(<Resource>ResponseSchema, res.data)` from
`tests/support/expect-matches-schema.ts` rather than rebuilding a bracket or a played event in a
contract-verification file. The hey-api SDK does not validate responses, so a journey that reads
`res.data` without this check proves nothing about the contract.

`npm run rules:check` (`rules:check:contract-verification`) fails when an exported
`*ResponseSchema` is checked nowhere in `tests/` (parsed, handed to `expectMatchesSchema`, or
read through `okBody`). No list lets a schema go unchecked.

### Shared DTO Reuse Rule

When a route reuses an existing shared DTO on a new API surface, contract
verification must include at least one representative happy-path assertion for
that surface, not only error-path checks.

Why:

- shared DTO reuse is a common place where fields get omitted or remapped
  incorrectly
- negative-path-only coverage will miss serialization and enum-mapping drift
  until broader CI coverage fails

Examples that require happy-path verification:

- root-admin or admin routes reusing account/auth user DTOs
- alternate list/detail surfaces reusing an existing entity DTO
- new role-scoped endpoints returning a previously defined response schema

### Contract Verification Heuristics

Use contract verification when the goal is to prove exported DTO/OpenAPI alignment, not to re-run whole user journeys.

- Keep these suites small and representative.
- Validate endpoints that are new, materially changed, or especially likely to drift.
- Prefer one focused schema assertion over a second broad behavioral workflow.
- Do not turn contract verification into a duplicate FAPI suite.
- Do not keep a contract-verification case once it only repeats behavior already better proved elsewhere and adds no schema-drift signal.

---

## 5. MSW Rules

MSW is the default pattern for frontend tests that should exercise real request wiring.

Use MSW when testing:

- hooks several screens share
- pages
- form submission flows
- authenticated screen loading
- query/mutation behavior

Why:

- the real API layer executes
- the real URL/method/body gets constructed
- path drift and request-shape drift are caught

### Banned Frontend Test Patterns

- `vi.mock('@/lib/api-client')`
- mocking the generated API layer so completely that request construction never runs
- tests that only assert copied path strings
- preserving old tests that validate retired manual-client behavior
- broad MSW rewrites that silently expand into unrelated feature slices without explicit approval

### Allowed Cleanup

Remove tests if they are:

- enforcing obsolete manual API wrappers
- built around fake application fallback data that no longer exists
- lower-signal duplicates of stronger MSW/contract verification coverage

Do not keep bad tests just because they already exist.
Before deleting an existing test suite for architecture/strategy reasons, confirm with the user first unless they already explicitly asked for that deletion category in the current thread.

### Test Proof Rules

- Tests must prove the behavior they claim to cover, not just that the page renders.
- If a test claims role, permission, or ownership behavior, it must assert an observable difference between the relevant states.
- When replacing manual API mocks with MSW, keep the slice scoped to the intended feature area unless the user explicitly approves broader cleanup.
- Add DB-backed integration only when the real backend boundary materially increases confidence over a unit or MSW-backed UI test.

---

## 6. Functional and Browser E2E Rules

Which of these tests a change needs is §2 *Which tests a change needs*; this section says how
to write the FAPI, route, repository, job and browser rows there.

Backend functional tests and any future browser E2E tests must be **use-case driven**. Each test file must walk a documented user journey from the plan use-case companions rather than poking endpoints or asserting page loads.

### Required Use-Case Coverage Mapping

For every active feature lane, coverage planning and verification must be able to point to where
the documented use cases are proven.

Minimum expectation before deployment:

- positive happy path coverage for each released use case
- negative/error or permission-path coverage for each released use case where a
  failure mode is product-significant
- at least one full-stack connected proof for each released user-facing
  workflow family

Acceptable proof layers vary by behavior:

- unit: business logic and validation branches
- repository integration: persistence/query semantics
- contract verification: DTO/runtime shape proof
- functional API: truthful API-level user journey proof
- browser E2E: truthful connected browser workflow proof

Do not rely on only one layer when the released behavior spans multiple risks.
For example, a commissioner contest setup flow may need:

- contract verification for the routes
- functional API for the create/update journey
- browser E2E smoke for one truthful connected path once the environment is
  stable

### Use-Case Traceability

Smoke and E2E tests must follow §1A *Test Self-Documentation*: the name states the behaviour and what breaking it would mean. No use-case, business-rule or defect id is required (§1A struck that in 2026-09).

Additional E2E-specific guidance:
- If a test covers behavior not yet documented and the behavior is product-significant, document the use case before expanding that suite further.
- When a use-case companion changes, update the corresponding functional or E2E tests in the same work.
- As the PoolMaster web app grows, extend the existing reviewed Playwright
  journeys to cover each newly delivered page, route, or meaningful user-facing
  function when that behavior fits an established journey.
- If a new webapp slice does not fit cleanly into an existing reviewed browser
  journey, create a new focused journey tied to the relevant plan/use-case
  companion instead of leaving the new behavior uncovered.
- Browser E2E does not need exhaustive assertions for every new screen, but it
  should exercise a basic truthful proof that each newly delivered page or
  function can be reached and works in the intended user journey.
- If it is unclear whether a new webapp behavior belongs in an existing browser
  journey or needs a new one, stop and ask the user before finalizing the test
  plan.

### Long-Term Browser E2E Strategy

- Prefer a small number of long-lived browser journeys over many overlapping
  scripts.
- Start with one primary commissioner-centric script and extend it as new
  commissioner functionality is added.
- Add additional browser scripts only when a different user role or a clearly
  separate journey cannot be covered cleanly inside the primary script.
- When additional scripts are needed, split by role or truly distinct journey,
  not by arbitrary feature duplication.
- Do not create multiple commissioner scripts unless there is a concrete reason
  that one commissioner journey can no longer stay coherent.

### Browser E2E Purpose

The browser E2E suite exists to smoke test a real connected workflow through
the deployed stack so we can catch integration breakage that lower layers miss.

That means:

- each browser test must prove something a user depends on: a journey a real
  user completes, or a screen that agrees with what the API allows (*Browser E2E
  Tests* below), never just that a page loads
- browser E2E should flush out connection defects between frontend, API,
  persistence, auth, background work, and environment data/setup
- if a browser E2E workflow cannot run because required environment data does
  not exist, that is an environment/product-readiness defect to plan around,
  not a reason to pretend the flow is already proven

Browser E2E is **not** the primary mechanism for discovering ordinary coding
defects. The intended defect-detection order is:

1. local unit/integration/contract/functional suites before commit
2. CI validation before publish/artifact promotion
3. browser E2E smoke for deployment failures, broken stack wiring, and
   environment/configuration regressions

If browser E2E is repeatedly finding defects that should have been caught by
lower layers, stop expanding E2E and strengthen the lower-layer tests first.

### Browser E2E Cleanup Rules

- Browser E2E should not rely on application seed data, legacy QA state, or
  ambient existing records.
- Browser E2E should create the data it needs through truthful user-facing
  flows whenever practical.
- Prefer cleanup through real product lifecycle APIs and UI flows rather than
  privileged backdoors.
- It is acceptable to defer richer browser E2E expansion while the lower-layer
  test foundation is still not reliably proving the same workflows.
- Long-term target:
  - commissioner journeys clean up league-owned data through real commissioner
    lifecycle flows
  - user accounts clean up through real self-service account lifecycle flows
- If the real product lifecycle needed for cleanup does not yet exist, keep the
  deploy-gate browser lane minimal rather than keeping broader residue-creating
  journeys active.
- Do not expand the deploy-gate browser suite with new residue-creating flows
  unless the cleanup path for those flows is also designed and tracked.

### Seed Data Rules (Applies to Functional and E2E)

- Application seed flows are never a place for test fixtures. No agent may add QA data, functional-test data, E2E data, fake contests, fake odds, or fake results to `prisma/seed.ts` or any other application seed path.
- Keep seed data limited to production-required bootstrap records and default configuration.
- Non-production fixture catalogs, recorded provider payloads and fake provider servers belong in test code under `tests/`, injected by the test, never in a package that production source or configuration can select (`rules/architecture-rules.md` §3 *Provider and Adapter Registry Discipline*).

### Backend Functional API Tests

- Lives under `tests/functional/*.functional.ts`.
- Treat functional tests as full service-stack validation through the generated SDK and real backend behavior.
- Functional tests are part of the required local and CI backend gate.

**When a backend behavior belongs in FAPI:**
- the behavior should be proven from the perspective of a real SDK client
- real HTTP serialization or cookie/session handling matters
- the flow is a documented API use case or client journey
- the frontend or a mobile client would rely on the behavior as a product capability
- the test should verify positive flow, negative/error flow, permission behavior, or representative parameter handling at the API layer

**Do not use FAPI when:**
- the only value is proving a DTO shape on a representative endpoint
- the assertion is mainly about DB persistence internals rather than a client-visible workflow
- the goal is exhaustive logic-branch or query-permutation coverage that belongs in unit or repository integration tests

**Data strategy:**
- Functional tests must create all the data they need through real routes or approved test builders.
- Do not rely on seed data, ambient discovery data, fake UUIDs, or preexisting state.
- Each functional test file should use isolated setup and must not depend on data from other test files.
- Functional cleanup helpers must delete child records before parent records; for contest flows, remove contest entries and contest descendants before squads and leagues.
- Functional builders and setup helpers must fail descriptively. When an SDK setup call fails, include the response status and error payload in the thrown error so review and debugging do not stop at a vague \"register failed\" message.

**Assertion rules:**
- Assertions must be strong and intentional. Do not accept broad fallback status ranges like `200 | 400 | 500`.
- Assert on response body shape using DTO schemas where practical (`schema.safeParse(body)`).
- Call the generated SDK rather than building a URL. Where a literal path is unavoidable — a route with no SDK operation, or a request the SDK cannot construct — use the generated constants from `@poolmaster/shared/api-routes` and never a string literal.
- Use shared domain enums from `@poolmaster/shared/domain` for status values, sport types, etc.
- When endpoint contracts change, functional tests must change with them.
- Do not weaken a test to match known-wrong production behavior when the contract or domain rule says the implementation is wrong. Fix the service behavior first, then update the test to assert the corrected behavior.
- When a slice introduces or standardizes intentional error conditions, functional API coverage must include explicit negative-path cases for those errors and assert the expected application error codes, not just the HTTP status.
- Do not stop at a single generic failure case when the route exposes multiple meaningful denial reasons; cover the distinct error conditions that the frontend or other clients need to handle differently.

**Query budget (#1244):**
- Every request the functional suite makes must run at most its route's limit of Prisma queries: 26 (`REQUEST_QUERY_BUDGET` in `packages/core-api/src/core/request-query-usage.ts`), or the route's own declared `queryCeiling`. The server records each request over its limit, and the test that made it fails after it runs, naming the route, the count and the limit.
- A read answered by the request read memo is not a query; each statement of a `$transaction([...])` batch is one.
- An over-budget route is fixed by batching its reads, not by splitting the test. A write route whose honest cost is over the budget (derived facts written in the writer's transaction, a write that puts a different value on each row while #2833 waits) declares it on the route, beside its `access`: `queryCeiling: { statements, why }` (#3830). `statements` is the measured count of its costliest case, not a round number with headroom; `why` says what the queries over the budget buy, and the API document carries both (`x-query-ceiling` and a sentence of the description). It is the one limit: the production warning and this check read the same value, and no list names routes. A read route cannot declare one (the app refuses to start), a declaring route has a 2-against-20 scaling case naming it as its `route` (§9B; `rules:check:query-scaling` requires it), and a new or raised ceiling is a review trigger (`review-triggers.md` §5).
- A full functional run (unsharded, no file or name filter, as `rules/workflow-rules.md` §3 runs it) fails in teardown on any declared ceiling whose route never went over the budget, or was never called: the cost it declared is gone, so the ceiling comes off or comes down. CI runs the suite in shards: each shard writes which ceilings it saw needed, and the `service-functional-api-tests` job fails on a ceiling no shard needed, or on a shard with no answer (`tests/functional/query-ceiling-shards.ts`).
- A root admin GET that answers with every row of a table on purpose (a grid the owner decided loads whole and filters in the browser, Derek 2026-11-18) declares it the same way, beside its `access`: `readsWhole: { table, why }` (#2825), `why` citing the decision. The API document carries it (`x-reads-whole` and a sentence of the description), and the integration index check excuses that table's whole read only in statements sent while a request of that route is open; a route the file called whose statements read its table whole in none fails it, so a declaration never outlives its read. The app refuses to start on one that is not a GET only a root admin may call, or whose table is no model's: a job or a sweep has no route and can never declare one. The route keeps its fixed-statement scaling case (§9B), which `check-query-scaling.mjs` requires of every declaring route whatever it answers: reading every row is the decision, reading per row is not. Two things make the per-file match sound: plans are made on the fixed plan database, so a route's read plans the same in every file that calls it, and every declaring route has its scaling case, so no declaration goes uncalled. What it cannot tell apart is a statement another route or a job sends while a declaring request is open; such a statement is excused only if every one of its sendings had one open, so the check errs toward failing. A table bounded by design (only migrations, a root admin or the calendar add rows) says so on its model instead (`/// Bounded:`, `rules/model-change-rules.md` *Indexes Follow The Reads And The Foreign Keys*).
- Work a request starts but does not wait for (the email sender's drain, a manual event sync) runs in `outsideRequest` (`packages/core-api/src/core/request-scope.ts`), so its queries are not the request's and it does not share the request's read memo.
- The same count is on every `request completed` log line as `res.queryCount` and `res.dbMs`, and a request over its route's limit logs `request.queryBudget.exceeded` at `warn` in every environment, with that limit as its `budget`.

Functional suites should prioritize durable critical-path journeys covering:

- auth
- league membership and invitation
- commissioner contest setup
- member entry creation
- selection/draft flow
- scoring and standings read paths
- history reads
- consent and account essentials

The exact set of required flows may evolve with the active product scope and should follow the current plans.

### Backend Repository and Route Integration Tests

Both live under `tests/integration/core-api/*.integration.ts` and run against Postgres. What each
owns is §2 *Test Layers*; this section says what to keep.

**Repository integration** is the persistence-layer unit suite: CRUD, query correctness
(filtering, sorting, joins, aggregation), DB-backed fallbacks, and persistence-edge constraints
such as uniqueness, cascade deletes, recalculation persistence and read-model materialization.
Keep these permanently for scoring results and recalculation, ingestion persistence, history read
fallbacks, roster-pick persistence, sport-event participant queries and standings read models.

**Route integration** calls a route with `Fastify.inject()` (or runs a job or sync for real) and
inspects the database: auth, validation, typed refusals, and lower-level state transitions that
are not product journeys on their own.

Do not keep a route integration test if FAPI now proves the same workflow, error behaviour and
client-visible outcome with equal or better confidence, or if it exists only because a pre-SDK
strategy once needed it. A repository integration test is never replaced by FAPI: FAPI does not
pin each case of a query.

### Integration Depth Requirement

An integration file proves a meaningful slice, not a single happy-path stub.

- **Repository integration:** each method's cases the services rely on (each filter, the empty
  result, the missing row), not one call.
- **Route integration:** happy path, validation refusal with its typed code, permission refusal
  (401/403) and not-found, where each applies.
- Prefer 3-5 substantial cases per file; a narrowly focused file may have fewer, as the exception.
- Do not create placeholder files that prove one trivial success path.

### Repository Coverage Floor

Repositories (`packages/core-api/src/adapters/**`) are tested by the integration suite, so their
per-file coverage floor is checked against the integration suite's coverage (#1483): **every
repository file reaches 90% lines and 80% branches**. The floor lives in
`scripts/coverage-floors.json`. When a repository falls short, the fix is an integration test for
the query or branch it misses, not a unit test against a mocked Prisma client (§1B). A file may
sit lower only as a named exception in that config with a reason, which the reviewer accepts.

CI runs the suite in shards, and a shard measures every file but runs a share of the
tests, so the check runs on the merged shard reports in the `service-integration-tests` job, not
in Jest's `coverageThreshold`. Reproduce it locally with one unsharded run, which gives the same
per-file numbers:

```
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/poolmaster_test npm run test:coverage:service:integration
npm run coverage:floors:check
```

The floors are Babel counts (Jest's default provider); a V8 run counts per line, so its numbers
are not comparable. `docs/CI-AND-QUALITY-GATES.md` covers the CI side and the sharded reproduction.

### Backend Suite Placement

Choose the suite from §2 *Test Layers*: the layer that owns the behaviour. Where a test could sit
in route integration or FAPI, prefer FAPI for user and client workflows, and route integration for
lower-level state invariants and refusals best checked against stored rows. Query correctness is
always repository integration.

Redundancy between suites is acceptable when each suite is true to its purpose. Do not delete a test merely because another layer also touches the same feature area. Remove a test only when it no longer serves its intended suite role.

### Browser E2E Tests (Playwright)

- Browser E2E should target only the PoolMaster web app.
- The current active browser lane is intentionally tiny and runs after a manual QA deploy succeeds; a push to `main` does not deploy QA.
- The deploy-gate lane runs only the `deploy-gate` Playwright project: the specs named `*.deploy-gate.e2e.ts`, a project with no dependencies, which create no domain data: today the boot ping and a root-admin sign-in that reaches `/manage` and logs out (#3951). The gate assumes nothing about which leagues the site feeds or which test sets it holds. Specs that write data, every journey included, run pre-merge, against the production build on a local stack with a throwaway database (`poolmaster-browser-e2e-local`). A spec is in the gate by its file name, never by a tag; one spec set, never two copies.
- Do not expand this deploy-gate lane into deeper product coverage until those product surfaces are intentionally designed and stabilized.

**Every browser test asserts something a user would notice if it broke.** A test that only
opens a page and checks its title or heading proves nothing: the first browser suite did only
that, and it caught nothing. Two kinds of browser test earn their place:

- **Journeys.** Walk the flow a real user follows for a use case: fill forms, click buttons, and
  assert the outcome ("the entry appears in the list", "standings show the new score", "the
  invite link copies").
- **Screen-matches-API checks.** For each contest type in each state it can reach (Set up,
  Open, Live, Final), open the pages a member and a commissioner use (League Home, the contest
  page) and assert two things: no error card, raw display key or failed request shows, and the
  actions the page offers (Enter, Make picks, Add entry, Open, Draw) are exactly the ones the
  API answers allow for that viewer, no more and none missing. Lower layers test the API's
  answer and each component on its own; only a browser sees a screen call the wrong route or
  offer an action the API refuses. One data-driven spec covers every type and state; a new
  contest type or state is a new row, not a new test. Defects this catches: League Home's live
  tile calling the wrong standings route for pick'em, survivor and squares; "Add entry" offered
  at the entry limit; a Sweepstakes saying "Make your picks" with nothing to pick. The spec is
  `clients/poolmaster/e2e/screen-matches-api.moves-world.e2e.ts`. Its rows come from the contract
  (`ContestDetailDto`'s contest types and statuses), and every control that acts on a contest carries
  `data-action` naming the action, so the spec compares the set a screen offers with the set the
  API allows. The names are one typed list (`ApiAction`, `clients/poolmaster/src/lib/api-action.ts`), and
  the attribute comes from the action's `apiAction`, which `actionOf` draws on its button and its menu
  row; no page writes it beside an action given as data, and nothing in the app reads it. A new
  action control gets its name there and its rule in `e2e/helpers/screen-actions.ts`, read only from API answers; a screen showing a `data-action`
  the spec has no rule for fails, never passes.

**Data strategy:**
- E2E tests must create their own data through real UI flows whenever possible (register → create league → invite → etc.).
- A screen-matches-API spec is not testing the setup flow, so it seeds its rows (a contest of each type in each state) through the API in `beforeAll`, on the loaded events, never the UI.

**Two phases over the loaded world** (#3587, #3291). The local stack's browser suite plays on one
loaded world: the committed test data sets the CI job's load step sends through the sender, one set
per league, each event released as its field loads (`--release`). No spec builds an event, a field,
tiers or prices by hand, and none uses a test event: a spec names the loaded event it plays by the
id its documents give it (`e2e/helpers/loaded-world.ts`), and reads what it expects (teams, games,
tiers, prices) from the API or the set, never types it again. Phase one is every spec that
only adds its own rows to the loaded events (leagues, contests, entries, members); it runs in
parallel. Phase two is every spec that moves a loaded event or Game forward (starts, finishes or
corrects it): it plays by sending the set's later documents through the same sender, each game or
slot it reaches restated as started a moment ago by the package's one function (`playedThrough`),
never by a clock, a kickoff route or a hand result. Its file name ends `.moves-world.e2e.ts`, which puts it in the `moves-world`
Playwright project: it runs after phase one and only when phase one passes, on one worker, in file
order. There is no third phase. A phase-two spec only moves time forward, uses only contests and
entries it made itself (never a phase-one spec's leftovers), and states the world it needs at its
start: finding it already moved, it fails and says to load the test data again. It never skips,
never puts data back itself, and is never retried: a retry would start on the world its first
attempt moved (#3813). Its jobs still move the world after a status is reached (the auto-draw
sweep, a score sync), so a check reads the API again once its screen settles and compares the
screen with that read, opening the screen again when the read changed while it was open. The browser job is not sharded, so a project dependency orders
the phases; a sharded job would run phase two as a second invocation after the first passes.
- Do not hardcode seed data IDs (e.g., `00000000-0000-0000-0000-000000000001`). If a test needs pre-existing data, create it through the UI or API in a `beforeAll` hook.
**Selector rules:**
- Prefer stable machine selectors (`data-testid`, stable `id`) over human-readable copy.
- Do not anchor deploy-gate tests to marketing headings, button labels, or translated strings unless the explicit purpose is to validate that copy.
- If a browser flow needs to click or read an element repeatedly, add a stable `data-testid` selector in the product code.
- Interactive controls: `data-testid`
- Form inputs: semantic `id`
- Page landmarks: `data-testid` with domain-oriented kebab-case naming (e.g., `league-create-submit`, `contest-entry-list`)
- Browser E2E must use machine-oriented selectors (`getByTestId`, stable `id`, or equivalent deterministic selectors) for workflow navigation and state assertions.
- Do not use visible copy selectors such as `getByText`, `getByRole({ name })`, or link/button text as the primary locator strategy in browser E2E unless the explicit purpose of the test is to validate user-facing copy.
- These rules are for Playwright only. Component tests query by role and label; see *React Testing Library Selector Rule* below.

**Error detection:**
- Every E2E test must assert no uncaught exceptions, no console errors (excluding known benign patterns), and no error boundary fallback UI.
- Use the shared fixtures pattern (`fixtures.ts`) that captures `console.error`, `pageerror`, and 5xx responses.

### React Testing Library Selector Rule

Component and page tests find elements the way a user does. This is the opposite of the
Playwright rule above, on purpose: a browser journey runs against a deployed app whose copy
changes, so it anchors on machine selectors; a component test runs against a fixed render,
where a query by role and accessible name is stable and also fails when the element stops
being reachable (a missing label, an icon-only button with no name, a `div` with a click
handler). `getByTestId` passes through all of those.

- `getByRole` with an accessible name is the default.
- `getByLabelText` for form fields.
- Text queries (`getByText`) are fine. A query or assertion on the words for a code (an enum
  value's label, an error code's message) reads them from the display-string module,
  `enumLabel('ContestStatus', ContestStatus.OPEN)` or `displayString('error.CONTEST_FULL')`,
  never a typed copy, so a change of wording does not break the test
  (`rules/ux-rules.md` §16 *Display Strings*).
- `getByTestId` only where no accessible query reaches the element. Which case it is decides
  what to do:
  - An interactive or user-meaningful element (a control, a field, a status a user reads)
    that no accessible query reaches is an accessibility defect. Fix the component (a label,
    an accessible name) rather than reaching for the test ID.
  - A purely structural element with no role (a layout wrapper, a list container) may use
    `getByTestId`. Note it in the PR's review triggers.
- Do not reach into the DOM (`querySelector`, `.closest`, `.parentElement`, `.children`
  and the like). Query by role, label or text, scoping with `within()` when needed.
- These are enforced in `clients/poolmaster` by the `testing-library` and `jest-dom` lint
  rules (`no-node-access`, `no-container`, `prefer-screen-queries` among them), so a
  reach-in fails `npm run lint` rather than review.
- Existing tests are not swept. The rule applies to new tests and to the queries a change
  adds or edits; touching a test does not oblige converting its other lookups.

---

## 7. Test Data Builders

Integration and functional tests must create complex object graphs (league → membership → squad → contest → entry → roster picks). To avoid duplicating setup logic across every test file, use shared builder/factory functions.

### Builder Pattern

- Shared test builders live in `tests/helpers/builders.ts` (or a `tests/helpers/builders/` directory for larger sets).
- Each builder creates a valid domain object through real service calls or Prisma, not by inserting raw SQL.
- Builders return the created object (with ID) so tests can reference it.
- Builders accept optional overrides for fields the test cares about; use sensible defaults for everything else.

**Example:**

```typescript
// tests/helpers/builders.ts
export async function buildLeagueWithOwner(
  app: FastifyInstance,
  overrides?: { leagueName?: string }
): Promise<{ user: AuthUser; league: League; token: string }> {
  const { user, token } = await buildAuthenticatedUser(app);
  const league = await createLeague(app, token, {
    name: overrides?.leagueName ?? `Test League ${Date.now()}`,
    visibility: 'PRIVATE',
  });
  return { user, league, token };
}

export async function buildContestWithEntries(
  app: FastifyInstance,
  opts: { entryCount: number; sportEventId: string }
): Promise<{ contest: Contest; entries: ContestEntry[] }> { ... }
```

### Rules

- When integration or functional tests repeatedly create the same complex object graphs, prefer shared builders/helpers over copy-pasted setup.
- Builders must create data through the application layer (Fastify inject or service calls), not raw Prisma inserts, unless testing the persistence layer itself.
- Builders must not leave orphaned data. If a test needs cleanup, the builder should return enough context for the test to clean up in `afterAll`.
- Builders must use unique identifiers (e.g., `Date.now()` suffix on emails, names) to avoid collisions when tests run against a shared database.

---

## 8. Domain Event Handler Testing

Follow-up work goes through the domain event handler map (`architecture-rules.md` §4
*Follow-up work is a domain event handler*), and each piece of it is tested where it lives:

- **The map is pinned.** One unit test holds `{ eventType: [handler keys] }` as a literal, so
  adding, removing or reordering a follow-up changes the pin and shows in review.
- **Each handler is unit-tested from event to job requests**: this event in, these requests
  out, and none when its `when` says no, covering every line. A test also checks that the job
  types a handler queues are the ones it declares, since the generated table in
  `docs/BACKGROUND-JOBS.md` reads them.
- **Each writer is tested to hand its collected jobs to its write** and to call `queued()` only
  once the write landed: none on a write that fails or loses a guarded race.
- **Integration tests stay outcome tests**: the rows a change writes, its job rows among them,
  the status moved, the standing settled. Never a mocked map in production code; a test that
  is not about a follow-up passes the real `DomainEvents` over test ports
  (`tests/support/domain-events.ts`).
- **A test calls a service as its entry point does** (#3414). The test queues read the same job
  start scope the app's queue reads, with no fallback, so a call made outside every scope throws
  `JobStartMissingError` as it would in the app. A test that calls a service method directly runs
  it in the scope of the entry point that calls it in the app: `calledVia(service, entry)` or a
  `via…` wrapper from `tests/support/in-memory-background-jobs.ts` (`viaSweep`, `viaJobHandler`,
  `viaWebhook`, `viaMemberRequest`, `viaAdmin`, `viaCommissioner`; in integration
  `asRootAdminRequest`, whose admin is a real user row). `TEST_JOB_START` stamps only a job row the
  test lays itself (`asTestLaidJob`, `enqueueOne`), and the unit tests of the queue, the handler
  map and the job builders, whose subject is the request and not its start.

---

## 8A. Background Jobs Run Twice, And Wait For Late Data

Every job type in `docs/BACKGROUND-JOBS.md` says why a retry is safe. The runner retries a job
whose try failed or was cut off, a sweep queues the same work again, and two writers can each queue
one; a claim the docs make and no test checks is how a second email or a double settle ships.

- **Run twice.** Every `BackgroundJobType` has an integration test against Postgres that runs the
  job, runs it again, and asserts the second run wrote and queued nothing more: no second email in
  the outbox, no second standings row, no second job, the same result. Its title path names the
  type and carries `[run-twice]`, e.g. `describe('SETTLE_SLOT_CONTESTS job') > it('[run-twice] a second
  run settles nothing more and queues no second results email')`. `npm run
  rules:check:job-repeat-tests` (`scripts/check-job-repeat-tests.mjs`, in `rules:check`) fails a type
  with none, and no list lets one wait (#2825). A new job type lands with its run-twice test. A job
  whose only write is raising an invalidation counter (a version a cache key reads, such as
  `SportEvent.scheduleVersion`) may raise it again on a second run, which only computes the kept
  copies once more; its run-twice test asserts that nothing else is written and nothing is queued,
  and its title says so (#3910).
- **Stopped halfway.** A job type whose definition says one try commits more than once
  (`BackgroundJobTypeDefinition.commitsMoreThanOnce`: an `InParts` job, each part its own unit of
  work) can stop with some of its work saved. It has an integration test that stops the job after
  each part's commit (`inPartsStoppedAfter`, `tests/support/fetch-then-write.ts`), runs it again,
  and asserts it ends as one clean run does: a further run writes nothing more
  (`expectSecondRunWritesNothing`). A job with items (`{ list, item, close? }`) commits its list,
  each item and its close apart, so its test stops it at each: after the list, during an item,
  after the last item and during the close (#4552). Its title path names the type and carries `[stopped-halfway]`.
  The same check script holds it, reading the types from the definitions: no list, and none allowed
  to wait (#4476). A job whose try commits once needs none: a try that stops leaves nothing.
- **Late data.** A job that reads what another job or a feed writes (a box score after a Game's
  final, a settlement an hour after the slot finished, a poll after its week's games) has a test
  where that data arrives late: the job runs before it, then again after it, and the outcome is
  the one the data calls for (the job waits, or a later run does the work it could not). Its title
  carries `[late-data]`. The job-timing scan's T1 to T4 are the cases this rule comes from. A
  review holds it; no check reads it, since which data a job waits on is in the handler, not a
  declaration.

---

## 9. Integration Test Depth Requirement

See §6 *Integration Depth Requirement*.

---

## 9A. Integration Test Isolation and Cleanup

Integration test files run a few at a time, each Jest worker on a Postgres database of its own (`tests/integration/workers.cjs` says how many, and why). The files one worker runs share its database and run one after another, and which files share a worker changes from run to run. This works only if each test cleans up after itself. A test that fails only when another file runs beside it has found something shared outside the database: that is fixed, never retried, skipped or moved.

### Rules

- Prefer shared cleanup helpers or other reliable isolation patterns appropriate to the test harness.
- Tests must not depend on data created by other test files. Each file is self-contained.
- Tests must not depend on execution order. If test B fails when test A is skipped, test B has a hidden dependency.
- Use unique identifiers (timestamps, UUIDs) for all created records to avoid collisions.
- Use explicit cleanup, unique identifiers, or transaction-based isolation as appropriate for the slice.
- **Cleanup deletes only what the test created, never reference data.** The `sports` rows and
  every other row a migration writes (`architecture-rules.md` §6 *Database Data: Reference,
  Fixture, Test*) belong to the database, not the test. A cleanup that deleted the GOLF and
  HORSE_RACING sport rows (#758) broke every later test that needed them, far from the cause.
- **No test depends on today's date.** Build events with start dates relative to the clock the
  test runs on (or a clock it controls), never fixed calendar dates that a later run outlives.
  A seeded season is moved relative to the run day for the same reason.
- **Two clients.** `getPrisma()` is the tests' own: seeds written straight to a table, reads
  that check what was written, cleanup. A repository, adapter or service the test builds takes
  the app's client, so the missing-index check plans its statements (`model-change-rules.md`
  *Indexes Follow The Reads And The Foreign Keys*) and its writes meet the guard the app's meet.
  The types hold it: an adapter takes `AppDatabase`, which only `unitOfWorkClient` makes
  (`architecture-rules.md` §5 *What shares a transaction*), so the plain client does not compile
  there. A test gets one from `getAppPrisma()`; a shared support file that holds a plain client,
  from `appClientOver(prisma)` or `adaptersOver(prisma)` (`tests/support/adapters-over.ts`); a
  unit test over a Prisma double, from `asAppClient(double)`.

### A test writes as its real caller does

The app's client refuses a write outside a unit of work, in a test as in the app (#3697). A
test never switches that off; it gives the write the unit its real caller has.

- **A service or job called directly** runs as the route or job that calls it: `asWriteRoute`,
  `asWriteRouteCalls(service)` for every method of one, `asJobUnit` for a job's write. A builder
  in `tests/integration/helpers.ts` wraps what it builds as its real caller does, so a test that
  takes its service from a builder writes nothing extra.
- **A repository test** wraps once in its set-up, not at each call:
  `eachCallAsWriteRoute(repository, [...the methods that write])`. A fake contract world, whose
  cases call any method of a repository, wraps each real repository it builds with
  `asWriteRouteCalls(repository)`.
- **A shared seed helper** that writes through a repository wraps that write in
  `seedUnit(prisma, …)`. One that is handed a repository, and so cannot know its client, is
  wrapped by the caller that built the repository.
- **Code that starts its own work is tested through its starter.** A sweep runs through
  `LockedSweep` and its scheduler, a job through the runner or `fetchThenWrite` and `inParts`, a
  watch through its own start, each given a real `PrismaUnitOfWork` over the app's client. A
  pass-through unit of work is for fakes only: over the app's client it opens nothing, and the
  first write is refused.
- **A second writer in a race stands outside the first writer's unit.** A unit of work is found
  by the async call chain, not by the client, so a write made from inside another writer's unit
  joins it. A test that interrupts one writer with another runs the other in
  `outsideUnitOfWork(…)`.
- **A unit test over a Prisma double opens its unit over the same double.** The app has one
  client, so inside a unit every adapter's call runs on that unit's transaction:
  `asAppClient(withUnitOfWork(double))` for the adapters, and `viaJobUnitOfWorkOver(client)` or
  `inUnitOfWorkOver(client, …)` for the unit.

### A refused write fails its test

The app's client reports a write it refuses before it throws (`unitOfWork.writeOutside`, to the
unit of work's one log sink), so a `catch` in the app cannot hide it (#3697). The integration
suite's shared set-up (`tests/integration/refused-write-collector.ts`, in `setupFilesAfterEnv`)
listens on that sink, whoever names it, and fails the test during which a write was refused,
naming the model, the operation and the stack. No file opts in and none can opt out. A refusal
fired by work that outlives its test (a timer, a queued callback) stays listed until the next
test ends, which then fails, or until the file ends, which fails the file.

`expectingRefusedWrite({ model, operation }, work)` is for a test of the guard itself, and only
that: it takes the one refusal named off the list and fails on any other, a second one, or none.
Using it anywhere else, to get a test past a write that lacks its unit of work, is a review
rejection: the write is given its caller's unit instead.

### Cleanup Pattern

```typescript
afterAll(async () => {
  const prisma = getPrisma();
  // Delete in reverse dependency order
  await prisma.rosterPick.deleteMany({ where: { entryId: { in: createdEntryIds } } });
  await prisma.contestEntry.deleteMany({ where: { id: { in: createdEntryIds } } });
  await prisma.contest.deleteMany({ where: { id: { in: createdContestIds } } });
  await prisma.leagueMembership.deleteMany({ where: { leagueId: { in: createdLeagueIds } } });
  await prisma.league.deleteMany({ where: { id: { in: createdLeagueIds } } });
});
```

Do not rely on `prisma migrate reset` to compensate for hidden inter-test
dependencies or bad cleanup. Tests must still be idempotent against a reused
database within normal local and CI execution.

However, the local `poolmaster_test` database is intentionally disposable. It
is acceptable to reset or recreate `poolmaster_test` before a validation run
when you need a clean migrated schema.

---

## 9B. Query Scaling Tests

A read that queries once per row passes every other test, because tests seed a handful of rows and
a handful of extra queries costs nothing measurable. A scaling test counts SQL statements instead of
timing them, so it catches the per-row read at any data size.

**What these tests are for.** They catch a query per row (N+1): the statement count must be the
same for a small set as for a large one. The number itself matters only as a ceiling, and an exact
match of it is no goal (owner's decision, 2026-12-23).

- **Required for** every GET route whose response holds an array, at the top or anywhere inside:
  lists, and detail reads that embed one (a contest with its events, a setting with its history).
  It lands in the slice that adds the route.
- **How:** `expectConstantQueries` from `tests/integration/query-scaling.ts`, in
  `tests/integration/core-api/list-route-query-scaling.integration.ts` or the route's own suite.
  `route` names the route exactly as the OpenAPI spec does (`'GET /api/v1/leagues/{id}/contests/'`),
  `seed(rows)` builds a fresh parent with that many child rows, `call` reads it through
  `app.inject`, and `rowsShown` says how many of them the response shows. The helper reads a seed of
  2 and one of 20 and fails if the statement count differs, listing the statements whose count
  changed.
- **Anything that takes a list or returns one.** A route, service method or job that takes a
  list (ids, rows to write, events to sync) or returns one, and is not a GET the line above
  covers, gets the same comparison with `expectSameStatementCount` from the same file: `seed(rows)`
  builds the list, `call` sends it, `rowsShown` says how many of its items the call handled. It
  lands in the slice that adds or changes the code; review holds it (`review-triggers.md` §5 *Reviewing for performance cost*),
  with no scanner and no sweep of code that is not being changed.
- **The sizes are 2 and 20.** Equal counts for both is the whole test: no tolerance. The small
  set is 2 and not 1 because code may rightly treat one item apart from many (a point read for
  one id, a batch read for several), which would show as a difference that is not growth.
- **A list whose length code fixes** (one row per plan, per email category, per settings group)
  cannot grow from 2 to 20, and must still cost the same few statements however many rows it
  has. It takes `expectFixedQueries` instead: `route`, `call`, `fixedBy` naming what fixes the
  length, `rowsShown`, and `statements`, the most statements the read may send. A per-row read
  added later goes over it. The helper refuses a response showing fewer than two of the items that could each
  cost a query, since one item costs the same either way. Never use it for a list a user or a sync
  can grow.
- **The event leaderboard is also pinned at full size.** Twenty rows hide reads that cost per
  round or per side, and a real field is far larger than twenty. The one event leaderboard
  read and its score write are pinned at the largest realistic field, today a 150-competitor,
  4-round `FIELD` event (a golf tournament), to a statement count as its ceiling: the standings come
  from one query and every round's Game side result scores from one event-wide query, and a
  score update is a batch upsert, not a write per competitor. It lands with the slice that
  builds the read on Game side results and Standing.
- **Seed the rows that could each cost a query:** the teams of a team list, the years of a history,
  the contests of a cup, and each parent of the row (give each contest its own event, so a read per
  event shows too). The helper refuses a case whose larger seed the response does not show, or whose
  read sends no recorded statement, since its count would prove nothing. It sends any email the
  seed queued before it starts counting.
- **Enforced by** `npm run rules:check:query-scaling`, which reads the list routes from the OpenAPI
  spec. It has no exemption list: every list route has its case. It also reads each write route
  that declares a query ceiling (`x-query-ceiling`, §6 the query budget) and requires a case naming
  it as `route` in an `expectSameStatementCount` or `expectSameStatementCountBesidePerRowWrite` call.
- A count that grows is a defect: fix the read (§3 *Defect Verification Protocol*), never loosen the
  case.
- **A write that puts a different value on each row.** Prisma cannot send an UPDATE that sets a
  different value on each row as one statement, and those writes wait on their tickets under the
  per-row-value epic, #2833, with no raw SQL in the meantime (#1308). A route or job holding one
  takes `expectSameStatementCountBesidePerRowWrite` from `tests/integration/query-scaling.ts`
  instead of `expectSameStatementCount`, naming the write: `perRowWrite: { table, perRow, waitsOn }`.
  It fails unless every other statement is the same in number for 2 rows as for 20, and the named
  table's UPDATEs grow by exactly `perRow` for each further seeded row (an UPDATE of the same table
  sent once whatever the rows, such as a clear before the per-row writes, is a fixed cost the same
  in both runs). Exact both ways: a new
  statement that grows fails it, and so does the day the #2833 ticket batches the write, which
  sends the case back to `expectSameStatementCount`, so it retires itself. Review accepts it only
  for an UPDATE of a different value per row inside one transaction, bounded by one sync, event or
  contest, with its #2833 ticket named in `waitsOn`; never for a read, an insert, a delete, or an
  update whose rows can be grouped by value. It is the one exception for an open external blocker
  with its ticket (owner's decision, 2026-12-09), and it lives in the test that measures it: there
  is no list of such writes.
- **A pinned count is a ceiling.** A test that states how many statements a call sends states
  the most it may send: more fails, fewer passes, so a change that removes reads edits no test.
  `expectCountsWithin(statementCounts(statements), ceilings)` from
  `tests/integration/statement-log.ts` holds a tally by table (a table no ceiling names fails, which
  is what catches a new read; a write a ceiling names must still run), `expectAtMostStatements` a
  total, and `expectFixedQueries` a fixed list. Do not write `toEqual` against a tally by table, whatever its numbers, or `toHaveLength`
  against a total of three or more. Three kinds of count stay exact: a count of none (no read
  of a table, no write when nothing changed), a count of one or two for one named table or one
  whole call (`statementsOn`, or a total) that says a row is read once, and the equal counts of
  a small and a large run. Lowering a ceiling when a count drops is
  welcome and not required. Raising one is a line in the PR's description with the reason
  (`review-triggers.md` §5 *Reviewing for performance cost*).
- **One counter per layer.** An integration test that counts queries counts SQL statements with
  `recordStatements` from `tests/integration/statement-log.ts`, whether or not it is a scaling
  case; `statementsOn` and `statementCounts` there name what each statement did to which table, and
  `statementParams` what it was sent with. An `include` is one Prisma operation but a statement per
  relation, so a statement count is the database's real cost. Do not add another test counter.
  The functional suite's per-request budget (§6) is the other counter: `countingQueries` in
  `packages/core-api/src/core/request-query-usage.ts` is production code, counts Prisma
  operations, and applies only to that budget.

---

## 9C. Every Query Runs In A Repository Test

§2 says every repository method has its own repository integration test. Two CI gates hold that
for every Prisma query in `packages/core-api/src`, because line coverage cannot (§2 *Line coverage
cannot see a query*), and a rule alone did not: code-scan finding A1 shipped a wrong
`findLiveNotifiedEvents` query that only a mocked repository had ever answered.

**Every query call runs in a repository test.** A query call is one Prisma model operation in
source (`db.contest.findMany(...)`), wherever it sits: an adapter, or a service that still queries
directly. It counts as tested when a test's own code called it against Postgres, directly or
through a service the test called. A query a route ran for an `app.inject` call does not count (it
is the route's test, §2), nor does anything a contract-verification file runs. The integration
run records each file's calls (`tests/integration/query-call-site-recorder.ts`) and
`scripts/check-query-call-sites.mjs` checks them in the `service-integration-tests` job. It has no
baseline: every query call is tested, so a new or changed query (its key is
`<file>#<method>#<model>.<operation>`) needs its test in the same PR. Locally, after one full unsharded integration run:
`npm run queries:check` (or `node scripts/check-query-call-sites.mjs --untested` for the list).
What the gate cannot see, review holds: a query a `tests/support` helper runs while seeding (for
example through a core-api service) counts as tested though nothing asserts on it, and a query
the test calls but never awaits loses the test from its stack and counts as untested.

**A declared whole read is tested on the app client too.** The repository test of a read a
`readsWhole` route makes (§6) runs it on `getAppPrisma()` inside `indexCheck.readingWholeAs`,
passing the route's own declaration, imported from the route module (a constant beside the
route, never a table typed in the test). Its statements are then planned, excused for that table
only, and held to the same stale rule: the test fails when nothing inside reads the table whole.
No repository test stands on `getPrisma()` to escape the index check.

**Name each case of a query.** A query whose selecting arguments fork (a ternary, `&&`, `||` or `??`
in its `where`, `orderBy`, `take` and the like, or in a local it builds them in) can send several
different queries, and one test of it proves one. So its port method (or the method itself, when
its class implements no port) lists its cases in a `Cases:` list in its JSDoc, one
`- <name>: <what it selects>` line per case, and a repository test names each case in its title.
A method with one shape needs no list. Listing the cases is also how a writer sees that a method
has too many (*Forks that ask different questions* below):

```ts
/**
 * The events a game's notification is about: those of the asked ids the provider syncs.
 * Cases:
 * - live-only: `IN_PROGRESS` events only, as the scheduled live-score sweep reads them
 * - due-to-start: also `SCHEDULED` auto-lifecycle events that start by `startedBy`
 */
findNotifiedEventsOfGames(query: GameNotifiedEventQuery): Promise<ProviderNotifiedEvent[]>;

describe('PrismaSportEventRepository.findNotifiedEventsOfGames', () => {
  it('[live-only] returns an in-progress event and leaves a scheduled one out', ...);
  it('[due-to-start] returns a scheduled auto-lifecycle event that starts by the given time', ...);
});
```

Each case's test seeds a row the case must return and a row it must leave out. A case name is
kebab-case; the test's title path (its `describe` titles and its own) carries `[<case>]` and names
the method with its repository, `<Class or port>.<method>` (`PrismaLeagueRepository.extendPlanRenewal`
or `LeagueRepository.extendPlanRenewal`) or the method nested under a describe naming its class or
port (`describe('PrismaLeagueRepository') > describe('extendPlanRenewal')`), so a test of one repository's `findById` never proves a
same-named case on another's. A function outside any class is named by its name alone. `npm run rules:check:query-cases` (`scripts/check-query-cases.mjs`) fails a forked query
method whose `Cases:` list has fewer than two cases, and a case no test names. It has no baseline. It
follows a `where` into the locals and same-file helpers that build it, and fails the patterns that
would hide a case: a fork inside a where-builder helper, a selecting value whose type includes
`undefined`, and more than two optional selectors (`architecture-rules.md` §5 *One function per
question*). A `where` passed in from another file is still read as given; review holds that.

**A filtered write leaves other rows alone.** A write that picks its rows by a filter (an
`updateMany`, `deleteMany` or `updateManyAndReturn` whose `where` is more than one plain `{ id }`,
and an `update` or `delete` guarded by more than its key, such as `{ id, status }`) changes every
row the filter matches, so a filter one term too wide moves another contest's, league's or user's
rows with no error. Each method holding one (or the free function, when it sits outside a class)
has a repository test whose title path carries `[leaves-others]` and names the method as a case
test does above. The test seeds a neighbouring row the write must not touch (another contest,
league, event, user or status, whichever the filter tells apart), runs the write, and asserts the
neighbour unchanged, not only that the target moved. A private method is named with its class
(`PrismaLeagueMembershipRepository.movedFrom`). `tests/integration/leaves-others.ts` snapshots an
event's rows for a write that reaches across them. `npm run rules:check:query-cases` fails such a
write no `[leaves-others]` test names (`node scripts/check-query-cases.mjs --list-writes` lists
them), with no baseline. An `upsert` is never counted: its `where` is a unique key.

**Every case has a production caller.** A case only a test sends is dead: it keeps a branch, a
selector and a test alive for no one, and the next writer reads it as a question the app asks. So
each optional input of a forked query method's port (an optional parameter, an optional field of
an object parameter, or a field only some arms of a union parameter have) is sent by at least one
call outside tests (core-api source or a repo script), and each query parameter of a route is sent
by at least one production client: a call of a generated-SDK function (imported from the SDK) in
the web app, a repo script or core-api source, an operational script that calls the deployed API by
path (the QA residue sweep), or a URL the API writes itself (an email's link). An SDK call with no
options sends no parameter. `npm run rules:check:query-callers`
(`scripts/check-query-callers.mjs`) fails the rest at zero; `--list` shows each input's production
callers. A call that passes an object it did not write out, spreads one in, or passes on its own
optional value counts as sending everything, so the check is a floor: a review still asks who sends
each input such a call carries. Delete a dead input with its branch and its tests; never keep one
for a test's convenience (a test builds its rows instead).

The same holds for background jobs: each case of a job payload (each value of its typed
discriminator, `of`, and of any sub-object's) and each value of an enum field it carries is queued
by core-api source, in an object literal TypeScript types as that payload. `npm run
rules:check:job-cases` (`scripts/check-job-cases.mjs`) fails the rest at zero; `--list` shows each
case's producers. A value the check cannot narrow to literals (a row's provider code, a payload
passed on, an object it did not write out) counts as sending every value. Delete a dead case with
the branch of the job that runs it and its tests, or narrow the enum.

The same holds for whole methods: every public method of a core-api class is called by production
code, through the class, through a port or base class it implements or extends, or through a port
it fits without naming one. A method only tests call (a `runSweep` "so tests need not wait on the
timer", a single-job `enqueue` beside the `enqueueAll` the app uses) is a test-only path in
production source (§1B). `npm run rules:check:query-callers` fails each at zero, with no baseline
and no allow comment: delete the method and its tests, or drive the test through the production
path (a scheduler takes its sweep as a dependency the test runs). A test helper that wraps the
production path (`tests/support/enqueue-one.ts`) is fine; it lives in test code.

**Forks that ask different questions are different methods.** When the cases of a method are not
refinements of one question (a different lookup key, a different caller's set of rows), split it
into named methods, each with fewer cases: `architecture-rules.md` §5 *One function per question*.

---

## 10. What Must Be Tested

### Backend

- Authentication and authorization behavior
- Route validation behavior
- DTO contract compliance (via contract test suites)
- Error response shape compliance (consistent error envelope)
- Persistence for changed model fields
- League isolation (formerly tenant isolation)
- Critical business flows as documented in use-case companions
- **Every refusal and finding is asserted.** Each `ApiErrorCode` (`packages/contract/api-error-codes.ts`)
  and each `ProviderSyncFindingKind` is a business rule with a name, and an integration test
  (`app.inject`, or the real job or sync) or a functional test makes the API refuse with it, or
  raise it, and asserts it. A new code lands with that test. `npm run rules:check:untested-rules`
  (`scripts/check-untested-rules.mjs`, in `rules:check`) fails a code no such test names. It has
  no baseline or allow list: a code no request can reach is dead code, so it is deleted and the
  guard that threw it throws a plain `Error` (a 500, the broken row or caller it is).

### Frontend

- Loading, error, and empty states
- Form validation and submission behavior
- Navigation to critical product pages
- Mutations that change server state
- Critical authenticated flows
- Error handling for the important backend error states exposed by the flows under test, especially authentication, authorization, validation, and not-found cases

### Smoke (API)

- Critical-path deployed checks aligned with the active product scope
- Error paths for authentication (expired token, missing token)
- Error paths for authorization (wrong role, wrong league)

### E2E (Playwright)

- Minimal deploy-gate authentication proof for the current primitive PoolMaster app
- High-value end-to-end user journeys aligned with the active product scope once the rebuilt app grows beyond the primitive baseline
- Error boundary absence on all tested pages
- Console error absence on all tested pages

---

## 11. What Not To Do

- Do not keep around tests that verify bad architecture.
- Do not preserve tests for no-op UI.
- Do not update mocks without checking whether the real contract changed.
- Do not hand-wave broken contract verification as “just generated client issues.”
- Do not skip OpenAPI validation after changing route schemas.
- Do not modify application code to make a test pass — see §1B *Forbidden Application-Code Patterns*. The conclusion is never "add a hardcoded response, fallback, or test-only branch to production code."
- Do not write a defect-fix slice without first writing a failing test that catches the defect — see §3 *Defect Verification Protocol*.
- Do not add a test whose name does not say what behavior it proves — see §1A *Test Self-Documentation*. No id is required, for defect-fix tests or any other.
- Do not carry a deleted test's defect id into its replacement, and do not preserve a test that exists only to enforce code being deleted — see §1D *Tests Follow The Code They Test*.

---

## 12. Documentation Drift Rules

The policy for keeping rules and docs in sync is stated once, in
[`workflow-rules.md`](workflow-rules.md) §2 *Rule and Documentation Maintenance*. Applied to
this file: a material change to test strategy updates it in the same work — a move between
mocking approaches, a change to where a suite lives or what command runs it, or a change to
what contract verification is expected to prove.

The gate list is not in this file; it is `workflow-rules.md` §3. Changing it means editing
that section, not adding a copy here.
