# PoolMaster — Service Rules

For domain-model consistency conventions such as lifecycle-field naming,
`status` vs `isActive`, and soft-delete defaults, see
[domain-model-conventions-rules.md](./domain-model-conventions-rules.md).

These rules govern backend services in `packages/*/src`, especially Fastify modules, Prisma-backed services, DTOs, mappers, and OpenAPI generation.

---

## 1. Core Standards

- Use TypeScript strict mode.
- Use English for code and documentation.
- Avoid `any`.
- Prefer explicit return types on exported functions and public methods.
- Use descriptive names and small, focused functions.
- Prefer immutable data and `readonly` where practical.
- Use shared enums/constants instead of bare string literals.

### Banned Backend Patterns

- Returning hardcoded sample JSON from handlers
- Returning raw Prisma entities directly from handlers
- Defining a route without a real `schema.response`
- Shipping mock data or development-only fallbacks in `packages/*/src`
- Shipping sentinel fallback values such as `''`, `'UNKNOWN'`, or similar
  invented placeholders in API-facing service output
- Hand-editing generated OpenAPI/client output
- Fixing generated-client problems with frontend casts instead of repairing backend schemas
- Logging and continuing after required runtime configuration is missing,
  malformed, or unsupported in deployed runtime paths

### Which Environment This Is

Two variables, each with one owner and one set of legal values (#184):

| Variable | Owner | Values | Read by |
|---|---|---|---|
| `POOLMASTER_ENVIRONMENT` | us | `development`, `test`, `ci`, `qa`, `staging`, `prod` | the system config (`core/config.ts`), which hands our code `deployment.environment`, an `AppEnvironment` |
| `NODE_ENV` | Node and third-party libraries | `development`, `test`, `production` | libraries only |

- Every environment-gated behaviour (secure cookies, email defaults,
  the `env` field on log lines, `/version`) is handed `deployment.environment`. The start is
  refused when the variable is unset or names an unknown environment; there is no fallback.
- `NODE_ENV` is not ours to repurpose. Terraform sets it to the literal `production` in
  every deployment and sets `POOLMASTER_ENVIRONMENT` to `var.environment`. Backend source
  never reads it; `poolmaster/no-node-env-reads` enforces that with no allowlist.
- Deployed names are Terraform's: `prod`, never `production`. Do not add a third variable
  for the same question; `ENVIRONMENT` and `APP_ENV` were both tried and removed.
- Test suites set what they need (`POOLMASTER_ENVIRONMENT=test`, `LOG_LEVEL=warn`) in test
  setup; production code has no test branch.
- Which build is running is not read from the environment at all. It is
  `version-info.json`, written at build time by `packages/core-api/scripts/write-version-info.mjs`
  and read only through `core/version-info.ts` (#180). The build fails without a version;
  test setups write the file with the same script.

---

## 2. No Mock Data in Application Code

The prohibition itself is stated once, in
[`architecture-rules.md`](architecture-rules.md) §3 *No Mock Data in Application Code*, and
it covers every runtime: no mock data, fake data, stub responses or hardcoded sample records
in application code, and no development-only fallback payloads. Where test doubles are
allowed to live is [`testing-rules.md`](testing-rules.md) §1B *Forbidden Application-Code
Patterns*. Both apply here in full; the presence of mock data under `packages/*/src/` is a
defect.

What follows is the backend-specific shape of the same rule — the two ways a service fakes
data without ever writing a `MOCK_` constant.

### No Synthetic Lookups

Backend code must not fabricate domain objects, scores, statuses, or aggregate
rows when a real lookup misses.

Rules:

- A missing row returns a typed not-found/domain error, an empty list, or an
  explicitly documented empty-state DTO. It does not return an invented
  placeholder entity.
- Do not synthesize zero scores, default entries, fallback owners, fake
  participants, or sentinel values to keep a workflow moving.
- Do not paper over missing joins with placeholder names such as `UNKNOWN`,
  `Unassigned`, or empty strings in API-facing output.
- If product behavior needs a default, model it explicitly in the domain and
  document it in the DTO/API contract.
- Tests that need missing-data scenarios must assert the real missing-data
  behavior rather than relying on fabricated application responses.

### No Silent Configuration Failures

Backend services must surface required configuration problems as real startup or
registration errors. Logging a missing dependency, credential, provider binding,
endpoint, or feature-critical configuration value and then continuing is a
defect in deployed runtime paths.

Rules:

- Missing required runtime configuration in deployed runtimes such as QA,
  staging, and production must throw a
  typed or explicit configuration error before the dependent workflow is
  registered as usable.
- Unsupported provider IDs, malformed binding JSON, missing credentials, and
  missing required base URLs must fail fast. They must not silently disable a
  production workflow.
- Local/development opt-out behavior is allowed only when the workflow is
  explicitly optional in that runtime and the disabled state is observable.
- Emergency overrides must be explicit, auditable, narrow, and include a
  meaningful operator reason that is safe to log. Do not make a permissive
  fallback the normal behavior.

---

## 3. Fastify Module Structure

Organize backend code by domain module.

Typical module layout:

```
modules/<domain>/
  routes.ts
  handler.ts
  service.ts
```

Rules:

- Keep one domain area per module.
- Route files define Fastify schemas and wire handlers.
- Handlers translate HTTP concerns to service calls.
- Services apply the domain's rules (`architecture-principles.md` §2 *The principles*).
- Mappers translate domain/service results to DTOs.

### Route Authorization

Every route declares which roles may call it, and one enforcer decides (#3161). Nothing about
access is left to a hook a route adds, a list of paths, or a scan that reads the code.

- **`access` is a required route option** (`plugins/route-access.ts`, merged into Fastify's own
  route types): `access: { roles: [AccessRole.X], scope? }`. A route without it does not compile,
  and the auth guard refuses at boot to start the app on a route that slips past the type (the
  handler-only `fastify.get(path, handler)` form). The roles:
  - `PUBLIC` with a `PublicReason`: `REFERENCE_DATA` (platform reference data or a public page,
    identical for every viewer), `CREDENTIAL_IN_REQUEST` (a password or a refresh, reset or
    unsubscribe token is the request's whole authority) or `OPTIONAL_SESSION` (a session is read
    when sent, never required). A `PUBLIC` route whose path has a parameter may only be a public
    page's address or a token: the guard refuses `OPTIONAL_SESSION` there at boot.
  - `INVITE_HOLDER` (an invite code is the whole authority, checked by the service) and
    `WEBHOOK_SIGNED` (a provider delivery; the route names a `DeliveryVerifier` in `verify`,
    and the guard runs it after the body is parsed and before its schema, so no handler checks
    its own signature and an unsigned caller learns nothing about the body's shape; the guard
    refuses at boot a `WEBHOOK_SIGNED` route with none). Like `PUBLIC`, these need no session.
  - `SIGNED_IN`: any signed-in user. What they get is their own, or a global object owned by no
    league (access rule A11).
  - `LEAGUE_MEMBER` / `COMMISSIONER` with a league scope, `SQUAD_ACTOR` with a team scope,
    `ACCOUNT_OWNER` with the account scope; `ROOT_ADMIN`. The type refuses a role with the wrong
    kind of scope, or none.
- **Scopes say where a role is checked.** League and team scopes live in
  `modules/leagues/permissions.ts`:
  - `leagueScope(membershipRepo, leagueOf)`. The resolver says where the league comes from:
    `leagueFromPath` (`:id`), `existingLeagueFromPath(leagueRepo)` for a route that reads the league
    itself (a missing league is 404, not a membership 403), `leagueFromCodeInPath(findByCode)`
    (`:leagueCode`), `leagueOfContest(contestRepo)` (`:contestId`, from the contest's own row
    alone). `LEAGUE_MEMBER` admits an active member of any role; `COMMISSIONER` an active
    commissioner, and records COMMISSIONER on any job the request queues (#1861).
  - `squadInPath` (`/leagues/:id/squads/:squadId`), `callersSquadInLeague` (a team route whose path
    names no squad) and `invitationSquadInPath` (`:invitationId`, the invitation's squad), for
    `SQUAD_ACTOR`: an ACTIVE owner of the team, or the league's commissioner acting for a member
    (access rule A7). They alone decide A7: each hands the handler the resolved actor (root admin,
    commissioner, or owner of which squad) through `requireSquadActor(request)`, and the squad
    services take that actor and keep only business rules, never re-checking roles.
  - `accountInPath` (`modules/users/user-access.ts`) for `ACCOUNT_OWNER` on `/users/:userId`
    (`me` is the caller). `[ACCOUNT_OWNER, ROOT_ADMIN]` reads and changes an account; a route only
    the account's own user may call (a password change, leaving and coming back) names
    `[ACCOUNT_OWNER]` alone. `UserService` states the same rule once for its other callers.
  - Acting for the caller's own squad where the path names none (`/contests/:contestId/entries/me`,
    and changing or withdrawing one of its entries) is `LEAGUE_MEMBER` on the contest's league.
    An ACTIVE league membership always comes with exactly one ACTIVE squad membership
    (`domain-model-conventions-rules.md` §12), so the service reads the caller's squad from it; no
    squad there is a broken row (a 500), not a refusal. No commissioner bypass: the service acts
    only for the caller's own squad.

  Root admins pass every league and team role (access rule A10), after the scope's own 404. Every
  refusal in a scope awaits `sendError`; a check that sends without awaiting lets Fastify run the
  handler behind the refusal. `poolmaster/no-unawaited-send-error` fails lint on a `sendError(...)`
  whose promise is discarded (`void sendError(...)` or a bare statement) anywhere in
  `packages/core-api/src`.
- **One enforcer, the auth guard** (`plugins/auth-guard.ts`). A `ROOT_ADMIN`-only route is decided
  in `onRequest`, before validation, so a non-admin's malformed request answers 403, not a 400 that
  tells them the operation's shape; it records ADMIN on any job the request queues. Every other
  route is decided in the guard's `preHandler`: the session (401), then the scope. A route's own
  `preHandler` holds only what is not access, such as the inactive-league write check
  (`requireWritableLeague`) or a plan feature, and runs after the guard.
- **The API documents the roles.** The guard writes each operation's roles into the spec as
  `x-roles` (root admin included where a league or team role admits one) and its description, sets
  `security: []` on a route open without a session, and documents the 401 on every other route.
  Every route's request limit reads the same roles (`plugins/request-limit.ts`).
- **An authenticated handler reads its caller with `requireAuthUser(request)`**
  (`plugins/auth-guard.ts`), never `request.authUser!`: it answers 401 if the route is ever made
  public, instead of a `TypeError` or an `undefined` user id.
- League and squad membership are resolved by query inside the scope, never read from the token —
  `docs/DOMAIN-OPERATIONS.md` access rule A12.

---

## 4. DTOs, Mappers, and OpenAPI

PoolMaster uses DTO-driven API contracts.

### Required Backend Flow

For every API endpoint:

1. Define or update the DTO Zod schema in `packages/shared/dto/`.
2. Map domain/service results to that DTO in `packages/core-api/src/mappers/`.
3. Publish each request body and response schema as a named OpenAPI component: `registerSchema('Name', NameSchema)`
   in the DTO module, then `schemaRef('Name')` in the Fastify route schema. An inline schema generates no
   importable type, so `api:validate` refuses one.
4. Provide `tags`, `summary`, descriptive endpoint documentation, and unique `operationId`.
5. Regenerate and validate the shared OpenAPI/client artifacts.

### Request Normalisation Lives on the DTO

Trimming and case-folding a request string is declared on its Zod schema (`.trim()`,
`.toLowerCase()`), never left to the service. JSON Schema cannot say either, so
`zodToJsonSchema()` records them under `x-transform` and core-api's Ajv plugin applies them
before the rest of the schema checks the value. Without that, `" derek@x.com "` fails
`format: email` before any service code runs.

- Every email a request carries uses `EmailInputSchema` from `common.dto.ts` (trimmed and
  lowercased).
- Every `Fastify()` that registers routes, in the app or in a test, passes
  `ajv: FASTIFY_AJV_OPTIONS`. Ajv refuses a schema whose keyword it does not know, and an
  app built without the option would also skip the normalisation.

### Ids in a Route Path Are UUIDs

A path parameter named `id` or `…Id` names a row by its key, and every key is a UUID. Each one is
`format: uuid` in the published API, so a malformed id answers 400 `FST_ERR_VALIDATION` before
any hook or query runs, never a Prisma 500. A route need not declare it: the `id-path-parameters`
plugin's route hook (`packages/core-api/src/plugins/id-path-parameters.ts`) types every such
parameter the route leaves bare. It is registered at the root before every route, in the app
and in the integration test app.

- A parameter that takes something besides a UUID keeps a shape of its own (`userId`'s pattern
  also admits `me`) and is listed, with that pattern and its reason, in
  `scripts/check-openapi-id-path-parameters.mjs`. A value that is not a row's key (a code, a URL
  segment, an invite code) is not named `…Id`; a bare string path parameter of that kind is
  listed in the same script's `NON_ID_PATH_PARAMETERS`, so a row key under another name (`uid`
  once was) fails the check instead of reaching Prisma.
- `rules:check:id-path-parameters` holds the generated API to this, and
  the route table test (`tests/integration/core-api/route-table.integration.ts`) calls every such
  route with a malformed id.

### An Address A Visitor Types Is Not Found, Never Invalid

A public read addressed by URL segments a visitor can type (`/event-pages/football/nfl/super-bowl`)
takes those segments as plain text, and the owner answers its own not-found code when nothing
matches, for any text the route takes: a letter in the wrong case, an unknown word, an odd character. A 400
says the caller sent a bad request body or query; an address is neither, and a screen shows it as
a failure worth trying again. The route declares no pattern for such a segment, and the service asks
`isUrlSegment` before the read, so text no stored segment can hold never reaches the database.

### Mapper File Requirement

Every module that registers Fastify routes **must** have a corresponding mapper file at `packages/core-api/src/mappers/<module>.mapper.ts`. The mapper file must export named functions that handlers call to transform service/domain results into DTO shapes.

An entity with a Summary and a Detail has two, `toFooSummary` and `toFooDetail` (`architecture-rules.md` §2 *A list answers summaries; an id answers the detail*). The Detail mapper calls the Summary mapper and adds to its result, so a shared field is mapped once. Each takes required inputs and no options bag: a mapper that fills a field for some callers is two shapes under one name.

- Inline `.map()` transformations in route handlers or handler files are not acceptable as a substitute for a dedicated mapper.
- The mapper is the single place where persistence/domain shapes are translated to API response shapes.
- A mapper may call a pure domain function only when the function's only input is the one object
  the mapper was handed (no clock, reader, second object, viewer or setting), the function owns
  the fact and its result is copied to a field as it is (no comparison, default or choice around
  the call), and the fact is a way of stating that object, the same for every caller; otherwise
  the service hands the mapper the fact. An action or visibility fact (`can…`, `…Refusal`,
  `…Shown`) is never worked out in a mapper, even when it needs only that object: it comes from
  the function its write or guard calls, in the service.
- The only exempt modules are `config` (static data only) and `health` (no
  domain objects). This exemption is closed: do not extend it casually, and do
  not treat "admin", "internal", "small", "read-only", or "simple" routes as
  equivalent exemptions.
- Reusing an existing shared DTO on a new route surface does **not** justify
  local inline shaping in the handler. The route must call a mapper, and if no
  suitable shared mapper/helper exists yet, creating or extracting one is part
  of the slice.
- "Small", "obvious", or "admin-only" response shaping is not an exception.
  Handler-level DTO assembly is prohibited because it is one of the main ways
  DTO/domain drift re-enters the codebase.

If a module currently lacks a mapper file, creating one is part of the slice — not deferred cleanup.

### Required Route Schema Fields

Every route must include:

- `tags`
- `summary`
- `description`, with the labelled lines of *Contract Documentation Requirement*
  below
- `operationId`: `listFoos` for a list, `getFoo` for one by id, `get<Screen>` for a
  screen's answer (`architecture-rules.md` §2 *A list answers summaries; an id
  answers the detail*)
- request schema where applicable (`body`, `params`, `querystring`)
- `response` schema for every supported status returned by the handler

### Contract Documentation Requirement

Backend-owned API contracts must be documented well enough that frontend
implementation can normally work from the generated SDK/types and OpenAPI docs
without reading backend service code.

That means:

- add meaningful route summaries, descriptions, and tags
- write each route description as the labelled lines below
- a route kept on purpose although no screen calls it declares `noScreen` beside its `access`
  (`plugins/route-access.ts`): the ticket where the owner decided it, why in one sentence, and,
  for a keep that holds only for now, the ticket that ends it. The auth guard renders it into
  the operation as `x-no-screen` and as a generated sentence of the description, so the
  sentence is never written by hand and a reader of the OpenAPI document can tell a deliberate
  keep from a dead route. A route a screen calls declares nothing
- document DTO/object purpose when the type name alone is insufficient
- document field meaning when a consumer could plausibly misread semantics
- document enums/status values when names alone do not explain lifecycle or
  behavior

**The lines of a route description.** Someone choosing a call must be able to tell from the name
and the first lines alone which one is for a list and which is for one item. The generated SDK
comment carries the description, and that is what an agent building a page reads. In this order,
each a labelled sentence:

| Line | On | Says |
|---|---|---|
| `Purpose:` | every route | The one question it answers, and the screen and actor it is for |
| `Returns:` | every route | A list: "`FooSummaryDto` rows: (what a row holds, in words). No (the child data it leaves out)." A detail: what it adds to the Summary. Any other: what the answer holds |
| `Detail:` | lists | The operation that returns one row's detail, or "none: a foo has one shape" |
| `Don't use for:` | every route with a near neighbour | Each wrong use, with the operation to use instead. A list with a Detail always says "one foo's (child data). Use `getFoo`." and the Detail always says "a list page. Use `listFoos`." |
| `Loads:` | a list that loads more than the row and 1:1 names; a screen's answer whose rows do, or that carries a further list | Each child join and each further list with its reason; each approved exception with "approved (date)" and its entry in the decisions log |

Then what a description already says: order and filters, and access. For example:

```text
Purpose: who has entered this contest, for the contest page of a member before it goes live.
Returns: ContestEntrySummaryDto rows: each entry's name and its team's name. No picks, slots or spend.
Detail: getContestEntry.
Don't use for: one entry's picks. Use getContestEntry. Standings. Use getContestLeaderboard.
```

A list that loads child rows adds, for instance, `Loads: each game's two sides, a child join: a game
cannot be shown without them.`

**The lines of a schema description.** `FooSummaryDto` says which lists return it and names
`FooDetailDto`; `FooDetailDto` says which routes return it. No field description says "present only
on …": a field that is there on one route and not on another is a shape fault, not something to
document.

Where the schema builders take these lines as typed members, the description is generated from
them, as `noScreen` is, and is never written by hand (`architecture-rules.md` §2 *A list answers
summaries; an id answers the detail*). These lines bind new and changed routes; an older
description gains them when its route is next changed. The matching lines of a service, reader or
port function are `architecture-rules.md` §5 *Every data call says what it is for*.

If a frontend question reveals that the contract meaning was not clear from the
documented API surface, treat that as a backend documentation defect and fix it
in the contract source.

Contract correctness comes before contract prose:

- DTOs and route schemas must reflect the current domain model and approved
  product behavior, not merely a broader set of technically accepted fields.
- If a field is retired from the active domain or product model, remove it from
  DTOs, route schemas, regenerated OpenAPI, and generated SDK/types.
- Do not leave stale properties in the API contract just because handlers or
  services currently ignore them.
- If a DTO or schema is no longer used by any active route, remove it instead
  of leaving it exported as orphaned contract surface.

### Contract Documentation Checklist

Before finishing backend/shared contract work, explicitly verify:

1. Every changed route still has:
   - `tags`
   - `summary`
   - `operationId`
   - `description` with its labelled lines (`Purpose:`, `Returns:`, and `Detail:`, `Don't use for:` and `Loads:` where they apply)
2. Every changed request and response schema in `packages/shared/dto/` has:
   - an object-level description when the schema represents a meaningful payload or DTO
   - field descriptions for any property whose semantics are not unmistakable from its name alone
3. Any changed enum, status, lifecycle value, or role exposed to clients is documented when the value names alone do not explain how the client should interpret them.
4. Any frontend question that required backend explanation is either:
   - now answered by the documented contract source, or
   - escalated as a product ambiguity rather than left as tribal knowledge.
5. `npm run api:refresh` has been rerun after contract changes, and the generated artifacts still reflect the improved descriptions.

Do not treat contract documentation as optional polish after the code is correct.
For backend/shared API work, documentation completeness is part of the
definition of done.

### Response Rules

- Always describe the real response envelope.
- If the response is `{ league: ... }`, schema must say `{ league: ... }`.
- If the response is `{ success: true }`, schema must say `{ success: true }`.
- Dates over the wire must be ISO 8601 strings, not `Date` objects.
- A response that is stored and served again must be recomputed once its shape changes. Fastify
  refuses to serialise a body missing a required field, so a stored copy written before a deploy
  that added one answers 500. Nothing stores a response today: a leaderboard is kept only in
  its own task's memory, keyed by its inputs' versions (#3114), and a deploy starts each task
  with none kept.

### An answer says what the viewer may do, and when to ask again

A page works out no status, rule or time (`react-ui-rules.md` §3 *The web never reworks an API
answer*), so the answer it reads states them. Two shapes, and no new route for either:

1. **What the viewer may do.** One value per rule, on the answer the page already reads:
   - `<action>Refusal`, a nullable enum, where the page shows the control and says why it is
     held: null when the write would succeed, otherwise the reason (`editRefusal`,
     `entryRefusal`, `claimRefusal`, `pickRefusal`, `adjustRefusal`, `openBlockedBy`).
   - `can<Action>`, a boolean, where the control is simply not drawn.
   - It comes from the domain function the write itself refuses by, never from a second check
     beside it, and a test holds the two together both ways: the write is refused when the field
     says so, and succeeds when it does not.
   - **One rule, one value.** Actions refused by the same rule share one refusal; only an action
     with a rule of its own has a field of its own.
   - A "the one" or a combined state the page shows (the current round, the next contest, a slot
     missed) is a named fact on the same answer, for the same reason.
2. **When to ask again.** An answer that changes with time carries `answeredAt` and
   `checkAgainAt`, by `architecture-rules.md` §2 *The server says when to check again*. A list
   carries one `checkAgainAt`, the soonest moment any of its rows changes, worked out from the
   rows the read already loaded, with no further statement.

A `/status` route exists only where the page's own answer is too heavy to read again on a timer.
`getContestStatus` is the one there is.

### A root admin action answers its consequence before it is taken

A root admin action that changes state for others says what it will do, from the API, before
the admin confirms it: a status move on a slot, event or match, settle and Re-settle, release,
withdraw, a provider switch or re-mapping, entering, keeping or removing an override, loading a
document. "This will change the status" is not a consequence; "3 contests go live and 41
members are emailed" is (Derek, 2026-12-14; architecture review go, 2026-12-14).

1. **One typed consequence per action family**: a union discriminated by the action's code,
   each branch built from shared typed parts (affected contests and leagues, members emailed,
   what the value becomes, whether a settled slot settles again, whether it can be undone). Never
   one object of optional fields that every action fills a few of
   (`domain-model-conventions-rules.md` §9 *Discriminated unions are physical, not
   nullable-conditional*).
2. **Where it is sent.** A field on the read that offers the action, when the consequence needs
   nothing the admin enters. A preview route only when it depends on what the admin enters (the
   value, the document).
3. **The preview and the action call the same service function**, and the action answers the
   same consequence object for what it did. A real-path integration test per action family
   compares the two. The action checks again when it writes; a preview grants nothing.
4. **Counts are bounded count queries**, and each read that gains the field moves its pinned
   query count with it (`testing-rules.md` §9B *Query Scaling Tests*).
5. **The API sends codes and numbers, never the sentence.** The screen words it from display
   strings and confirms it (`ux-rules.md` §12 *League Pages and Commissioner Tools* item 17); it
   works nothing out.

In transition: the existing admin actions that have no consequence yet are listed on #3300 and
gain one family at a time; a new admin action ships with its consequence.

### List Envelope Discipline

List endpoints must return a consistent envelope rather than ad hoc arrays.

**There is no pagination in this API.** See §16 of
`rules/domain-model-conventions-rules.md`, set by the repo owner 2026-09-26: no operation
takes `page`, `pageSize`, `limit`, `offset`, `perPage` or a cursor, and no response carries
a paging envelope. This section previously told you how to build one — it was written
before §16 and contradicted it. Where a set could grow without bound, the answer is a
tighter filter or a retention policy: a date range narrows *which rows you want*, which the
caller can answer, while a page answers *how many at a time*, which is transport leaking
into the contract.

Rules:

- A list answers a named DTO envelope, `{ entries: [...] }`, not a bare array. It is built by
  `listResponse` (`packages/shared/dto/summary-detail.ts`) and carries **one list**, of Summary rows or of a one-shape entity's
  (`architecture-rules.md` §2 *A list answers summaries; an id answers the detail*). An answer
  with several lists is a screen's answer, not a list route.
- **A value beside the list is declared** in `listResponse`'s `members`, as worked out from the
  rows (`fromRows`) or loaded from elsewhere (`architecture-rules.md` §2, as above).
- **When to read a list again is one time beside it** (`answeredAt`, `checkAgainAt`, declared in
  `fromRows`): the soonest moment a row changes, from what the read has loaded, never a field per
  row or an added statement. A publicly cached answer's check-again time comes from the public
  cache's function (`publicCheckAgainAt`), not from the service's change moment alone.
- **A `total` is an aggregate like any other**, declared and approved as that section says, or
  gone. The number of rows sent is never sent beside them: the page has the list
  (`architecture-rules.md` §5 *Every data call says what it is for*).
- **No paging parameters and no paging envelope.** No `total`, `page`, `pageSize` or
  `totalPages` beside `items`. §16 lists what this rules out and what remains to be
  converted.
- Narrow with filters instead: a status, a league, a search term, a date range. An
  append-only log gets a window, not a page.
- Route schemas and OpenAPI descriptions must document how the list is filtered and
  sorted, and what the default ordering is.
- Frontend code must consume the DTO envelope from the generated SDK rather
  than guessing at route-specific array shapes.

### Generated Artifacts Rules

- The generated artifacts are built, never committed (`architecture-rules.md` §2 *Contract Output Is Built, Never Committed*). `npm run api:refresh` builds them after a DTO or route change; typecheck, lint and the tests run it themselves.
- Run `npm run api:validate` after a DTO or route change.
- Never hand-edit:
  - `packages/contract/generated/openapi.json`
  - anything under `packages/contract/generated/hey-api/`

### What Not To Do

- Do not leave placeholder `SuccessResponse` responses on endpoints that return real domain data.
- Do not omit response schemas because “the frontend already knows.”
- Do not add local frontend interfaces to paper over backend schema gaps.
- Do not use `as unknown as` in app code to force a generated response into shape.
- Do not put a union branch whose required fields are a subset of the fields another branch's payload carries ahead of that branch in a body schema. Fastify validates with `removeAdditional`, so in an `anyOf` the first branch whose required fields all match strips every field it does not list before later branches are tried. A branch that needs only its discriminator (survivor contest rules) goes last. `tests/unit/shared/openapi-union-branch-order.test.ts` scans every `anyOf` in the published `openapi.json` and fails on such an order.
- Build every core-api Fastify instance with `FASTIFY_SCHEMA_CONTROLLER` (`packages/core-api/src/plugins/serializer-cache.ts`) alongside `FASTIFY_AJV_OPTIONS`. Each response serializer build adds and checks every shared schema it is handed, so the controller hands each build only the components its route `$ref`s and reuses each compiled serializer; without it boot time grows with routes × components, and on QA's small task that made deploys miss the health-check window (#808, #2555).
- The shared DTO components are registered once, on the root instance in `buildApp` (`schemaComponentsPlugin`). Route modules register the plugin too, so each can be built on its own in a test, but on the real app their registration finds the root's copies and adds nothing. A module that added its own copies would convert every component again and get its own schema compilers; that took QA's boot to about 150 s (#2555). The `boot.phases` log line on start says how long each step took.

---

## 5. Prisma and Persistence

- Use Prisma for database access.
- No raw SQL, and no raw SQL that writes data. The only raw statements are the concurrency
  controls Prisma has no API for: a row lock, a `SKIP LOCKED` claim, a Postgres advisory lock
  and a savepoint. They live in the lock code alone (the lock module, the claim helper, the job
  lock and the unit of work), which is the only code given a Prisma client that has
  `$queryRaw` / `$executeRaw`; every repository gets a client type without them
  (`RepositoryClient`, `packages/core-api/src/core/repository-client.ts`), so an adapter that
  writes SQL does not compile, on its client or inside a `$transaction` callback. An adapter
  that needs a lock or a claim calls a method of `RowLocks` or `DueRowClaims` with ids; those take
  no transaction argument and run on the unit of work that is open, and refuse to run with none
  open. `$queryRawUnsafe`, `$executeRawUnsafe` and `Prisma.raw` are never used.
- Keep persistence concerns out of handlers.
- Keep Prisma row shapes from leaking directly into API responses.
- When Prisma models change, update DTOs, mappers, route schemas, and tests in the same work.
- Prefer explicit mapping from persistence models to domain/DTO models.
- Repository list reads take the filters their callers need (status, year, squad, event) and
  apply them in SQL, instead of returning every row for the caller to filter in JS.
- A point read that the gates, the handler and the service each repeat within one request goes
  through `memoizedRead` (`packages/core-api/src/core/request-read-memo.ts`), keyed by a
  `ReadMemoKey` prefix, and every repository write to that row wraps itself in
  `forgettingReads` with the same prefix, as does any write outside the repository, such as a
  draw that changes what the contest read carries, or a transaction that disables a user. A batch read by ids goes through
  `memoizedReadMany`, so its rows answer later point reads. Remembered values are shared, so
  callers never mutate them. Reads through a transaction's client are never remembered, and
  outside a request only a scope opened with `runWithReadMemo` remembers (the event lifecycle
  sweep opens one per sweep). Work a request starts but does not wait for, such as a background
  sync, runs in `outsideReadMemo`, so it never reads what the request remembered.
- Code that builds one result per row by reading per row (a leaderboard per contest, a field per
  event) and has to answer for many rows at once runs the per-row builder side by side under
  `Promise.all` on reads batched with `BatchedRead` (`packages/core-api/src/core/batched-read.ts`),
  rather than a second copy of the builder that reads in bulk. Each batched read collects the
  asks made in one turn of the event loop and answers them from one repository read across
  them, so the fan-out costs the same statements for 2 rows as for 20. The batched reads are
  built for one fan-out and dropped with it; `ContestService.livePositionsOfMany` (a cup's
  projection) and the event pages' `createContestOpeningReader` are the worked examples.
- A loop over an event's contests (starting, settling or reminding them) reads the event's own
  data once, not once per contest: wrap the repositories with `modules/events/event-reads.ts`
  before the loop and hand the wrappers to each contest's reads. A wrapper lives for one loop
  only, which writes none of what it holds; a scheduler sweep builds new ones each time. Which
  tool fits: the read memo covers point and id reads that a `ReadMemoKey` names (leagues and
  their memberships, teams and their memberships, users, contests, events, sport leagues),
  within a request or a `runWithReadMemo` scope; the loop wrappers
  cover what the memo does not, such as an event's matches, tiers and field, and keep the
  event and sport league reads to one per loop where no memo scope is open, as in an ingestion
  sync that runs in `outsideReadMemo`.
- Each relation a read includes loads with its own statement by default (`relationLoadStrategy:
  'query'`). A read opts into one joined statement with `relationLoadStrategy: 'join'` where its
  includes fan out to many small one-to-one tables, as a contest configuration's or template's
  rules and scoring settings do (#2544). Turning on Prisma's `relationJoins` preview makes `join`
  Prisma's default for every read, so every client that runs the app's reads (the API's one in
  `index.ts`, and the integration and functional suites' clients) goes through `separateRelationLoads` (`packages/core-api/src/core/relation-load-strategy.ts`), which keeps
  `query` the default. A client that runs no include of the app's (the job lock's advisory-lock
  connection, the migration and reset scripts, a test's scratch client) needs no wrapper. A read that opts in re-pins its statement counts and gets its joined SQL
  planned by the integration run's index check, like any other statement.
- A nested `take` under several parent rows limits nothing in the database unless the read is
  joined: the default strategy loads every child row and keeps the taken ones in memory. Such a
  read names `relationLoadStrategy: 'join'`, or asks its question as a filter or a count.

---

## 6. Enums, Constants, and Paths

### Enums and Status Values

- Never compare important state with ad hoc bare strings if a shared enum/constant exists.
- Use shared domain constants/enums from `packages/shared/domain`.
- Route schema enums must derive from shared values, not copied literal arrays where possible.

### Route Constants

- `packages/contract/generated/api-routes.ts` is **generated** from the OpenAPI spec (#212) — see `rules/architecture-rules.md`, "Route Source of Truth". Do not hand-edit it: it is built, never committed, and the next build overwrites it.
- Prefer the generated SDK to a literal path. `api-routes.ts` exists for callers that cannot use it: backend registration prefixes, and integration suites building `inject()` URLs.
- **Adding an entry needs the repo owner's explicit approval**, and it goes in the manifest in `packages/contract/scripts/api-routes.mjs`, not in the generated file.
- Do not create new duplicate route-constant registries.

### Time and Timezone Discipline

Time-sensitive behavior must be explicit about the clock and timezone it uses.

Rules:

- Persist instants as UTC timestamps.
- API date/time fields must be ISO 8601 strings and must document whether the
  field is an instant, a local date, or a display-only date.
- Do not use local server timezone assumptions for contest locks, event
  windows, ingestion lookahead, schedule boundaries, or scoring transitions.
- If a workflow is user- or league-timezone aware, carry the timezone as an
  explicit input/config value and test at least one non-UTC timezone.
- Avoid `new Date()` scattered through business logic. Prefer injecting or
  passing a clock when the behavior changes based on current time.

### Frontend Boundary Clarification

- Frontend runtime app code should prefer the generated `hey-api` SDK over manual path constants when an operation exists.
- Backend work must still keep `API_ROUTES` current so non-generated consumers stay aligned.

---

## 7. Error Handling

- Catch exceptions only to add context, translate domain errors, or handle expected failures.
- Do not swallow backend errors to preserve a fake success path.
- Prefer clear typed/domain errors over ambiguous generic errors where practical.
- Let global Fastify error handling deal with unhandled failures.

### A refusal is thrown as a code

One rule for every refusal and failure the API answers (#4434):

- **A service or a domain function refuses by throwing a code**: `new CodedError('SQUAD_NOT_FOUND',
  logMessage)` (`packages/shared/domain/api-error-definition.ts`), with the code's typed
  details where it has them. It states no HTTP status and no kind. `logMessage` is for the
  log and may name ids and values; it is never sent.
- **What a code is lives on its definition**: `ApiErrorDefinition` holds the code, a fixed
  `description`, its `kind` (`ApiErrorKind`, a closed enum in the contract) and `retryable`.
  There is one definition per code, in
  `packages/shared/domain/static-data/api-error-definition.ts`, read through
  `ApiErrorDefinitionReader` (`domain-model-conventions-rules.md` §17 *A fixed set of facts is
  a definition, read through a port*). One code has one kind on every route that answers it:
  a second meaning is a second code.
- **The kind decides the HTTP status, in one place**: `HTTP_STATUS_BY_KIND` in
  `packages/core-api/src/core/error-handler.ts`, exhaustive over the enum. No code outside the
  error handler names an HTTP error status: not a throw site, not an error class, not a
  handler, not a status table. A request that does not fit its schema and a refused sign-in
  go through the same table.
- **The handler does not translate.** A route handler has no `catch` that turns a thrown
  refusal into an answer: it lets the error reach the app's error handler, which answers it
  from the definition and logs it. A hook that cannot throw calls `sendError` with the code.
- **Code that must tell refusals apart reads `error.code`**, never a class and never a status.
  Code that asks "can this be tried again" reads the definition's `retryable` (the two syncs
  do); a client that asks "what kind of answer is this" reads the envelope's `kind`.
- **Adding a code**: add it to `API_ERROR_CODES`, then the compiler refuses the definitions
  list and the display strings until it has an entry in each. The description is fixed text
  with no values in it. Pick the kind by what the caller can do about it, from the comments
  on `ApiErrorKind`.

Still in transition (`architecture-principles.md` §5 row N, removed module by module under
#4437): the older per-module error classes with a `statusCode` field, handler `catch` blocks
that call `sendError` to translate them. The error handler ignores the field, so it changes
nothing an answer says; new code adds none. `modules/squads` is the converted example.

### Error Response Shape Consistency

All error responses must follow a consistent envelope so frontend clients can handle errors uniformly without per-endpoint parsing logic.

**Standard error envelope:**

```typescript
{
  error: {
    code: string;         // the error code (e.g. "LEAGUE_NOT_FOUND"): what a client branches on
    kind: ApiErrorKind;   // what kind of answer the code is, from its definition (e.g. "NOT_FOUND")
    message: string;      // the definition's fixed description: for developers and logs, never shown
    details?: unknown;    // typed details for the codes that have them; a refused request's issues
  }
}
```

**Rules:**
- Backend routes must use this envelope for error responses unless the route intentionally returns a domain-specific validation/result DTO instead of a generic error payload.
- The currently documented exception is scoring configuration validation, which returns a validation-result DTO on `400` instead of the generic envelope.
- Validation errors (400) should include `details` with per-field errors when available.
- Not-found errors (404) should use domain-specific codes (e.g., `CONTEST_NOT_FOUND`, not generic `NOT_FOUND`).
- Permission errors (403) should use codes that distinguish the denial reason (e.g., `INSUFFICIENT_PERMISSION`, `NOT_LEAGUE_MEMBER`).
- Intentional application errors must use stable, descriptive,
  domain-specific codes rather than transport-only placeholders such as
  `BAD_REQUEST`, `FORBIDDEN`, or `NOT_FOUND`.
- Error codes must be specific enough for clients and tests to distinguish materially different failures that share the same HTTP status.
- The envelope's `message` is the code's fixed `description`, the same on every answer of the
  code. It names no id or value and is not for display: a screen shows the code's display
  string. What happened in this request goes in the thrown error's log message, and what a
  client needs beyond the code goes in typed `details`.
- When useful, `details` should carry structured machine-readable context rather than ad hoc string blobs.
- Typed details (#3557): a code whose envelope carries `details` (a 400's validation issues
  apart) is listed in `ApiErrorDetailsByCode` (`packages/contract/api-error-details.ts`) with
  its shape, a published component named in the description of each route that answers it.
  Error classes and `sendError` take details exactly when their code is listed, typed by it, and
  the global handler sends `details` for listed codes only; the web reads them only through
  `errorDetailsOf` (`@poolmaster/contract/error-details`). A code is added only with a consumer
  that reads its details. A list in details is bounded, with its total count beside it. A general
  error class takes a `PlainErrorCode`; a code with details is thrown by a class that states them.
- The field a refusal is about, and the step it offers (#4312): a refusal about one field of the
  request carries `field`, that property's own name, a literal checked by the compiler against the
  request type of every route that answers the code (`packages/shared/dto/error-details.dto.ts`).
  One rule keeps one code: where its routes spell the property differently, `field` is the closed
  union of the spellings, and the function that refuses is told which by the service method that
  received the request. A second code is only for a different rule. A refusal about two fields, or
  about a nested one, names none. A refusal with a next step carries `offers`, a `RefusalOffer`
  value naming the action, which the refusing service sets only when this viewer may take it and
  leaves null otherwise. The web reads them for any code through `refusedFieldOf` and
  `refusalOfferOf`, and never maps a code to a field or a link.
- The envelope is `ErrorEnvelopeSchema` in `packages/shared/dto/errors.dto.ts`, published once as the `ErrorEnvelope` component. Route schemas reference it with `schemaRef('ErrorEnvelope')` (spread it with a `description` to name the codes a status carries); never inline it.
- Fastify's global error handler should format unhandled errors into this envelope where practical, and new route work should not bypass that standard.
- Route schemas must declare error response shapes for the most relevant statuses such as `400`, `401`, `403`, and `404`.
- Functional API, contract-verification, or route integration tests must validate representative error response shapes, not just success paths.

### Typed Error Class Discipline

Domain and service layers should throw typed application/domain errors rather
than generic `Error` values when the error is expected and client-visible.

Rules:

- Every code the API sends, apart from Fastify's own `FST_ERR_*` codes, is listed once in
  `API_ERROR_CODES` (`packages/contract/api-error-codes.ts`), and typed as `ApiErrorCode`. Error classes'
  `code` fields and `sendError` take only listed codes, so a new code is added to the list in
  the same change, and a code that stops being sent is removed from it (a unit test fails while
  a listed code appears nowhere in the server source). The web shows a code's words from
  the display strings (`error.<CODE>`, and a screen's own wording `error.<CODE>.<context>`;
  `rules/ux-rules.md` §16 *Display Strings*), never the API's message, and the display-string
  module is typed by `ApiErrorCode`, so words for a removed or misspelled code fail typecheck.
- The global error handler sends only listed codes. A thrown error whose `code` is in
  `API_ERROR_CODES` is answered from that code's definition. An error with no listed code is
  one Fastify or a plugin raised before our code ran, or a fault: it answers as `BAD_REQUEST`
  (keeping Fastify's own `FST_ERR_*` code where it has one) with the kind its origin gave it,
  or as `INTERNAL_ERROR`, and only the log keeps the original code (a Prisma `P2002`, a Node
  `ECONNREFUSED`) and message.
- An expected application failure is a `CodedError`: a stable code, a log message, and the
  code's typed details where it has them (*A refusal is thrown as a code*, above).
- Do not infer domain meaning from a generic `Error.message` string in route
  code.
- If a new error condition is product-significant, add or reuse a typed error
  class/value and cover it in the appropriate test layer.
- Unexpected programming failures can remain untyped and should flow to the
  global error handler.
- A create that checks a unique key is free before it writes answers a create of the same row
  sent at the same moment with the same typed refusal its check gives, never a 500: both
  requests pass the check, and the second write loses at the unique index. The repository runs
  its create through `refusingTakenKeys` (`packages/core-api/src/core/unique-key-taken.ts`),
  listing each unique index it can lose with its `UniqueKey`, and the service maps
  `takenKeyOf(error)` to its own error beside the check. The error handler never maps a Prisma
  `P2002` itself. A create that only adds a row the caller already has (adding an owner who is
  now seated) answers as a repeat does instead.

---

## 8. Testing Expectations for Backend Work

- Unit-test service logic.
- Integration-test request/response behavior with Fastify `inject` where appropriate.
- Add/update contract-verification suites for API response shapes.
- When API schema changes, verify:
  - contract verification
  - `api:refresh`
  - `api:validate`

### Do Not Preserve Bad Tests

- Do not keep tests that only lock in outdated manual wrapper behavior.
- Do not keep tests that validate copied path strings without exercising real request construction.
- Replace stale tests with contract verification, repository or route integration, or FAPI coverage where that provides better signal.

---

## 9. Backend Review Checklist

Before finishing backend API work, verify:

1. Does every changed route have real request/response schemas?
2. Do handlers return mapped DTOs instead of raw Prisma rows?
3. Is `operationId` present and unique?
4. Does `npm run api:refresh` succeed?
5. Does `npm run api:validate` succeed?
6. Did generated files update as expected?
7. Did any frontend casts/local API interfaces become removable?
8. Did changed routes and DTOs pass the Contract Documentation Checklist above?

---

## 10. Pre-Commit Self-Review

Each route rule is held by the contract, a schema or review, not by a grep of route files:

| Rule | What holds it |
|---|---|
| Every operation answers with a success response, and each body and response is a named component | The built contract. `npm run api:validate` refuses an operation with no success (2xx) response, or with no JSON content on one other than a 204 (`scripts/validate-openapi-spec.mjs`). It also refuses any body or response that is not a `$ref` to a registered component, so a passthrough or inline schema can't be published (`scripts/check-openapi-named-schemas.mjs`). Path and query parameters are OpenAPI parameters, not components. |
| `SuccessResponse` carries no domain data | Its schema. `SuccessResponseSchema` is `{ success: true }` and the response serializer drops every other field, so a route that has data to return needs its own response DTO. |
| A handler returns what a mapper built: no DTO shaped in a route or handler file | Review (`review-triggers.md` §7 *Reviewing for architectural fit*). A handler calls the service and hands the result to a mapper in `packages/core-api/src/mappers/`. A request body becomes a service input in a mapper too. `.map(toXDto)` over a list is a mapper call. |

A route's error statuses come from `errorResponses(...statuses)` in `packages/core-api/src/plugins/schema-components.ts`, which answers each with the `ErrorEnvelope` ref. It sits in the plugin that registers the components, not beside `schemaRef` in `packages/shared`, because only core-api routes build response maps.

Before committing backend code, run `npm run api:validate`, and read the changed handlers for an object literal built from domain data.

---

## 11. Backend Logging Conventions

Pino's `logger.info({...})` accepts any object — nothing in the type system
requires an `action` field or a particular shape, so this convention is held
today only by developers copying nearby code. That drifts the moment
someone works in a file with no nearby example. This section is the
enforceable version, for new code as much as existing code.

### Envelope Shape

Pass a payload object as the first argument, a human-readable message string
as the second:

```ts
logger.warn({
  action: 'authService.login.invalidCredentials',
  data: { identifierType },
}, 'Rejected login for missing or passwordless user');
```

- `action` — a stable, dot-separated identifier for what happened, shaped
  `<domain>.<verb>.<outcome>` (e.g. `authService.login.invalidCredentials`,
  `ingestion.providers.unconfigured`). This is the primary field CloudWatch
  queries filter on. Each module names its own actions following this
  shape — there is no fixed enum to import; enumerating specific action
  names here would just create a second, drifting list.
- `data` — event-specific fields (ids, counts, flags). Nest them under
  `data`; don't spread them across the root of the payload object.
- `err` — pass the raw error object through this field on a failure log so
  Pino's serializer captures `type`/`message`/`stack`, rather than manually
  picking fields off the error into `data`.

A handler logs on `request.contextLogger`, which the request logging context
plugin sets on every request (`composeApp` registers it; a unit test's app gets
it from `buildTestFastify`), never on `request.log` as a fallback. It already
carries `reqId`, `sessionId`, `userId`, `isRootAdmin`, `ip`, `method`, and
`route` via `buildRequestLogBindings` (`packages/core-api/src/core/logger.ts`)
— do not re-pass these manually in `data`.

Cross-tier correlation (`clientTraceId`, `clientRequestId`) is a separate,
already-documented mechanism — see ADR-0005
(`docs/adr/0005-cross-tier-log-correlation.md`). This section covers the
shape of one backend log entry, not how it joins to a browser-originated
event.

### Severity Semantics

- `debug` — verbose trace: parameter bindings, intermediate state,
  entry/exit points. Useful only during investigation.
- `info` — meaningful lifecycle milestones and successful major operations:
  startup, sync/ingestion summaries, admin actions, successful mutations.
- `warn` — expected negative paths: validation failures, authorization
  denial, missing-but-expected resources, invalid state transitions. The
  system is working correctly by rejecting something; `warn` is not a bug
  signal.
- `error` — unexpected exceptions, failed background jobs, unhandled
  request failures, `5xx` conditions. Something went wrong that shouldn't
  have.
- `fatal` — unrecoverable process-level failure; the service cannot safely
  continue. Reserve it for that specific case — it is part of the logger's
  level set but has no call sites in the backend today, and reaching for it
  on an ordinary unexpected error would blur the one severity level meant
  to signal "this process is done."

### Redaction

At minimum, redact authorization headers, cookies, passwords, access
tokens, refresh tokens, and any other secret-bearing value before it can
reach a log line. `packages/core-api/src/core/logger.ts`'s `REDACT_PATHS` is
the enforced list — extend it when a new secret-bearing field enters any
request/response shape; don't work around it with ad hoc field-stripping at
the call site. A secret carried in a URL's query string (the email
unsubscribe `token`) goes in the same file's `REDACTED_QUERY_KEYS`, which
the request serializer applies to the logged `req.url`.

### Testing

Per `rules/testing-rules.md`'s Logging and Branch-Proof Rule, tests assert
branch outcomes (typed exceptions, error codes, state transitions), never
log message strings. That rule depends on this one: branch-outcome
assertions only make sense as a substitute for log-string assertions when
logs are actually structured enough to reason about without reading their
prose.
