# Model Change Rules

For domain-model consistency conventions such as `isActive` vs `status`,
soft-delete vs hard-delete semantics, and lifecycle naming defaults, see
[domain-model-conventions-rules.md](./domain-model-conventions-rules.md).

When a field or API-facing model changes, update every affected layer for every
affected entity and DTO. Skipping one layer causes runtime drift,
generated-client breakage, stale API docs, or stale UI assumptions.

---

## Checklist

## Definition Of Done For Backend Model Slices

A backend slice that changes the domain model is not done until all applicable layers for that slice are updated together:

- schema
- migration
- ORM/entity mapping
- DTOs
- route schemas
- OpenAPI refresh/validate
- unit tests
- DB integration tests
- contract-verification tests
- functional API tests
- browser E2E or MSW-backed frontend tests when the changed model is on an
  active client flow

Do not mark a backend slice done if any of those applicable layers are still
intentionally stale.

Model-change slices must also update the supporting test infrastructure that
depends on the model shape, including:

- factories and builders
- repository mocks
- fixture creators
- route setup helpers
- SDK/client setup helpers

If a model change leaves any affected suite failing because those test-support
layers are still shaped like the old model, the slice remains `In Progress`.

## Ownership And Handoff Rules

- Frontend agents must not directly implement backend-owned model or shared
  contract changes as a convenience while doing UI work.
- When frontend work reveals a possible model or shared-contract change,
  classify the impact — no change, contract-only, or a true model change —
  before implementation continues. See the `model-change` skill.
- Backend developers own the implementation of approved model/shared changes,
  including regeneration of the exported SDK/types used by frontend.
- Contract documentation gaps exposed by frontend questions are backend-owned
  defects. The backend developer must fix the documented contract, not merely
  explain the answer out-of-band.

### 1. Persistence and Domain

- [ ] Update Prisma schema if the database model changed.
- [ ] A new column is typed: no `Json` column outside an integration boundary (`rules/domain-model-conventions-rules.md` *Guiding Principle: Strongly Typed End-to-End*), and no feed key (`externalId`, `provider…Id`, `providerCode`) outside a `…ProviderMapping` table (`rules/domain-model-conventions-rules.md` §17 *Provider keys live only in ProviderMapping tables*). `rules:check:schema-shapes` fails on either one not listed in `scripts/schema-shapes.json`. That list takes a new entry only by an architecture ruling (`rules/workflow-rules.md` §2 *Architecture review before a cross-cutting change*), and only for one of two shapes: a provider's own payload, or an envelope whose discriminant is a typed column on the same row and whose every read and write goes through one codec (`AdminOverride`'s value columns, discriminated by `fact` and read by `modules/admin-overrides/fact-policies.ts`, architecture ruling 2026-12-15 on #3281). Such an entry is a design declaration, not a frozen finding (`rules/architecture-principles.md` principle 8); every other new column is typed. An envelope's stored value that its codec cannot read is an error naming the row, never a fallback; nothing queries or indexes inside it; and it reaches the contract as a union typed per discriminant, never as `unknown`.
- [ ] Each new or changed model and field carries its `///` comment: what it is, `Definitive for:` on a model, `Source: … Write: ….` on a field (`rules/domain-model-conventions-rules.md` §9 *Every model and field says where its facts come from*). `rules:check:schema-docs` fails one without it, and a field whose definition changed while its comment did not.
- [ ] Generate a new Prisma migration if required.
- [ ] Update shared domain types/enums/constants.
- [ ] Update repository/service logic and persistence mapping.
- [ ] Rename files, types, functions, and modules so they reflect the new domain model rather than retired terminology.
- [ ] Remove retired associations and legacy compatibility fields instead of preserving them by default.
- [ ] Do not introduce mixed old/new terminology in the same slice.
- [ ] A new setting that differs between sport leagues is a platform definition each league names, never a sport registry value or a per-league column of numbers: `rules/domain-model-concepts.md` §2 *Vocabulary* (*The sport side*, "Platform definitions, league picks"). Its migration creates a definition for every value in use and points each league at its own.

### 2. DTO and API Contract

- [ ] Explicitly review whether each domain-model change also requires DTO
  changes. Default assumption: yes, DTOs and route contracts should stay in
  sync with the active domain and product model unless there is a deliberate,
  documented boundary reason not to.
- [ ] Update or add the DTO Zod schema in `packages/shared/dto/`.
- [ ] Update the backend mapper in `packages/core-api/src/mappers/`.
- [ ] Update route request/response schemas in `routes.ts` as named components (`registerSchema` + `schemaRef`, `rules/service-rules.md` §4).
- [ ] Ensure `operationId`, `summary`, and `tags` remain correct.
- [ ] Add or refresh descriptions where field/object/endpoint meaning is not
  obvious from names alone.
- [ ] Remove DTO/request fields that are no longer part of the active domain or
  approved product model. Do not leave retired fields in place just because the
  handler currently ignores them.
- [ ] Remove orphaned DTOs/schemas that are no longer referenced by active
  routes or handlers. Do not keep dead contract exports alive "just in case."
- [ ] If a DTO intentionally differs from the domain model, document why in the
  active plan notes or code comments instead of leaving the mismatch implicit.
- [ ] Run `npm run api:refresh`.
- [ ] Run `npm run api:validate`.
- [ ] Confirm the regenerated OpenAPI and generated SDK/types no longer expose
  removed properties.

### 3. Generated Client Consumers

- [ ] Update PoolMaster app code to match the regenerated `hey-api` contract.
- [ ] Remove any local API-shape interfaces or casts that the generated contract now makes unnecessary.
- [ ] Do not patch generated-client issues with local fake types if the backend contract is wrong.

### 4. Frontend Surfaces

- [ ] Update React hooks/pages/components that read or write the changed field.
- [ ] Update any active root-admin UI inside PoolMaster if relevant.
- [ ] Ensure loading/error/empty states still behave correctly.
- [ ] Remove dead UI for removed endpoints or fields.

### 5. Tests

- [ ] Update backend unit/data-integration tests.
- [ ] Update contract-verification suites.
- [ ] Update functional tests if the changed field/shape is on a critical path.
- [ ] Update browser E2E or MSW handlers if request/response shape changed and those layers are active for the affected flow.
- [ ] Update factories, repository mocks, builders, fixture setup, and other test-support code that still assumes the retired model shape.
- [ ] Remove or replace stale tests that were enforcing old architecture.
- [ ] Add DB-backed CRUD coverage for new or materially redesigned domain objects, including `findById`.
- [ ] Add use-case-driven tests that prove the backend supports the documented workflows for the changed domain area.
- [ ] Remove invented placeholder values in service output paths that only
  existed to satisfy stale DTOs or retired model assumptions.

### 5A. Test-Impact Rule For Model Changes

- Any persisted field addition, removal, rename, or semantics change must
  trigger an impact sweep across unit, repository and route integration, contract
  verification, FAPI, and active browser/MSW tests.
- Treat failing test suites caused by stale model assumptions as part of the
  production slice, not post-merge cleanup.
- Do not push a model change while knowingly leaving broken mocks, factories,
  or DB-backed tests that still reflect the old model.
- If the affected suite list is not obvious, document the expected impacted
  files in the plan notes before marking the task `Done`.

---

## Migration Rules For Backend Model Cleanup

- Prefer a clean target schema over preserving obsolete table structures.
- Do not contort the schema to preserve legacy naming or associations when the product model has clearly changed.
- Keep migration files, ORM models, DTOs, and route contracts consistent with the new domain model names in the same slice.
- Never work around a migration problem by applying manual non-migration
  database changes to a local, shared, CI, QA, or production database in order
  to unblock tests or validation.
- Do not create tables, columns, indexes, constraints, or seed-like rows by
  hand as a substitute for getting the checked-in migration path working.
- If a schema change is required, validate it through the migration itself or a
  checked-in repair/migration script that is part of the repo's normal database
  upgrade path.
- Manual SQL inspection for diagnosis is acceptable. Manual SQL mutation as a
  workaround is not.
- If local validation is blocked because the migration will not apply cleanly,
  stop and fix the migration or test-database state rather than bypassing the
  migration and deferring the risk to CI.
- For risky data migrations and repair scripts, add explicit verification of the
  intended end state before marking the migration applied in metadata.
- If a migration fix fails twice in a real environment, stop incremental
  patching and inspect the live database state before authoring another code
  change. At minimum, inspect:
  - `_prisma_migrations` rows for the target migration
  - duplicates/nulls in the affected data
  - expected indexes/constraints
- Do not keep editing a migration repair path without confirming that the code
  path still runs for the target database state.
- A migration that moves rows from one shape to another (fills a new NOT NULL column from an old
  table, then drops it) gets an integration test that applies it to a database holding the rows the
  old model allowed, edge cases included: a scratch database migrated to the migration before,
  the old rows inserted, this migration applied, the result read back with the new client.
  A test database that is reset empty never runs the migration's `UPDATE`s, so a NOT NULL that
  fails on real rows passes every other gate. #1853's test was the pattern; it left with the
  migration it tested in the 2026-11-19 squash, and is in git at that squash's parent
  (`tests/integration/core-api/participants-one-sport-league-migration.integration.ts`).
- A migration may drop data the no-data rule below allows it to, but it must still apply to any
  database it reaches: when a fill has no source (a sport with participants and no league), it
  creates what it needs rather than failing.
- **A migration that queues a job** writes a payload its job type's schema
  (`BACKGROUND_JOB_PAYLOADS`) accepts, and a type the runner still has. A change that removes a job
  type, a payload arm or a payload field rewrites or deletes, in its own migration, the rows earlier
  migrations queued (as `season_competition_refresh_per_competition` and `drop_status_refresh_jobs`
  did). `tests/integration/core-api/migration-queued-jobs.integration.ts` reads the jobs left queued
  on a database the migrations alone built (#3034), so it holds every row a migration queues on a
  fresh database. It cannot see a row a migration queues from data only a lived-in database holds (a
  backfill per existing event, say): a migration that queues from existing rows, and a change that
  removes a type, arm or field, each say in the PR how rows already queued are handled.

---

## Schema And Migration History Must Agree

`schema.prisma` is treated throughout this repo as the description of the deployed
database. It only *is* one if something checks. Nothing did until #340, which found 7
altered columns across 5 tables: the schema declared `@default(uuid())` on columns the
history had given `DEFAULT gen_random_uuid()`, and declared unbounded `String` for two
columns the history had built as `varchar(255)`.

- **The check is `npm run db:drift:check`**, and the `schema-migration-drift` CI job runs
  it. It applies every committed migration to an empty database and diffs the result
  against the schema. A non-empty diff fails.
- **Drift is not always the schema's fault, so read the diff before changing anything.**
  Where the database already has a type or default the schema never declared, the
  *schema* is what is wrong and the fix adds no migration. Where an intended schema
  change has no migration yet, the migration is missing.
- **Generate the migration, never write it by hand.** `prisma migrate diff --from-url
  <migrated db> --to-schema-datamodel <schema> --script` emits exactly the statements
  needed and omits the ones already satisfied — which is the point, because a hand-written
  version will either miss a table or redundantly re-apply one. It uses no shadow
  database, so it works where `migrate dev` and `migrate reset` are refused.
- **`@default(uuid())` leaves the column with no database default.** Prisma generates that
  value application-side. A column that should have a database default needs
  `@default(dbgenerated("gen_random_uuid()"))`, and every uuid `id` in this schema now
  declares it (#340). It changes nothing about Prisma's write API: an explicitly supplied
  id is still accepted.
- Keeping the two in agreement is what makes a history squash a mechanical, provable
  change instead of a rewrite nobody can verify.

---

## Squashing The Migration History

The history was squashed on 2026-11-04 (#1429), 217 migrations into two baselines; again on
2026-11-11, folding the 12 migrations added since; again on 2026-11-12, folding 17; again on
2026-11-19, folding 23; again on 2026-12-04 (#2533), folding 166, before the QA rebuild the
redesign epic ends with; again on 2026-12-25 (#2033), folding 140, before the QA rebuild after
the backend refactor; again on 2026-12-30 (#4197), folding 8; and again on 2027-01-01 (#4536),
folding the 5 added since into `20271222000000_baseline_schema` and
`20271222000100_baseline_reference_data`, before the next QA reset. A squash is only free
while no environment holds data worth keeping, so each one has gone with a QA reset the owner
approved. Once QA holds data the owner wants kept, a squash instead means marking the baseline
applied there (`prisma migrate resolve --applied`) after proving its schema matches, and the QA
reset must never be pointed at it.

- **Do it when nothing else is adding a migration.** Any branch with its own migration deletes
  it after the squash merges and regenerates it against the baseline, because an older timestamp
  sorts before the baseline and cannot apply to an empty database.
- **The schema migration is generated, then completed by hand from the old database.**
  `prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script`
  builds everything the schema declares. It does not build what the schema cannot say: the
  extensions (`pg_trgm`, `citext`), CHECK constraints, partial unique indexes, unique indexes that
  treat nulls as equal (`NULLS NOT DISTINCT`), and NOT NULL on scalar lists (Prisma never emits it
  for them). Take those from the database the old history builds. The extensions go at the top,
  before any table, because a `CITEXT` column cannot be created before its extension; the rest are
  appended in a section of their own. Prisma also writes each enum's labels in the order
  `schema.prisma` lists them; keep the order the history added them in.
- **Reference rows are dumped, never copied from the old `INSERT`s.** Later migrations update and
  delete rows earlier ones inserted. `pg_dump --data-only --column-inserts` of an empty database
  after the whole old history is the truth, and every row there is reference data because test
  data never goes in a migration, and so is a job row the history queued (it runs once on a new
  database). Literal build-time timestamps become `now()`. pg_dump orders tables by their foreign
  keys but cannot break a cycle: insert a column that names a row inserted later as NULL, and set
  it with an `UPDATE` once that row exists.
- **Prove it.** Build one scratch database from the old history and one from the baseline.
  Compare, per table, each column's type, nullability and default, every constraint
  (`pg_get_constraintdef`), index (`pg_indexes`), enum (in label order), extension, trigger and
  function; and every row as `to_jsonb(row) - 'created_at' - 'updated_at'`. Column order, `now()`
  against `CURRENT_TIMESTAMP`, a UNIQUE constraint against a unique index of the same name, and
  the grouping parentheses Postgres prints for a chain of `AND`s or `OR`s in a CHECK (it nests one
  written by a migration and flattens the same one restated) are equivalent; nothing else may
  differ. Replaying the old files by hand needs one transaction per file (`psql -1`), as
  `prisma migrate deploy` runs them: a migration may use a temporary table dropped at commit. Then `npm run db:drift:check` and the full gate set.
- **Roll it out on QA with a reset, deploy first.** QA records the old names, so the deploy's
  migrate step stops and names the Reset QA database workflow (`run-migrations.mjs`). The reset
  runs the latest registered migrate image, so the deploy that registers the new one comes
  before it: a reset first would record the old names again, and one between a Terraform apply
  that replaces the migrate task and the deploy would run Terraform's bootstrap image. The order
  after merge, each step the owner's or on the owner's word: apply any
  Terraform that pairs with the deploy (the `apply-terraform` skill); deploy QA
  (`docs/CI-AND-QUALITY-GATES.md` *Deploying QA*), whose migrate step stops as expected; Reset QA
  database (the owner's approval); re-run the deploy's failed jobs; turn on the league syncs one
  league at a time; Load test data.
- **Tests that replayed a deleted migration go with it.** A test that reads an old
  `migration.sql` to check its one-time backfill has nothing left to test.

---

## What A Delete Takes With It

- **A row a person entered, or history, is never deleted or emptied by its parent's delete.** Its
  relation to the parent is `onDelete: Restrict`, not `Cascade` or `SetNull` (an override, a pick,
  a payment; a `SetNull` that clears a person's choice is the same loss). The service that
  deliberately deletes the parent removes those rows first, as a named step. `Cascade` is for rows
  that have no meaning without the parent.
- **A writer that deletes and re-inserts gives its rows new ids.** Nothing that must survive is
  keyed to them, or the writer keeps those rows in place and rewrites only the rest.
- **The change that adds a relation names every writer that deletes the parent**, in the PR.

---

## Indexes Follow The Reads And The Foreign Keys

Postgres does not index a foreign key's referencing column. Without one, deleting the row
it names, and every read by that column, scans the referencing table (#1177).

- **Every foreign key gets an `@@index` leading on its first column** in the same change
  that adds the relation. A unique key that already leads with it counts.
- **A read that filters by a column another table grows by** (a user's memberships, a
  squad's entries) needs an index leading on that column, filter columns first and the
  sort column last: `@@index([userId, status])`, `@@index([status, joinedAt])`.
- **No index whose columns another index on the table already starts with.** Every write
  maintains it and no read needs it (#1178). The same goes for an index on a column no read
  filters by.
- The database-indexes integration suite checks the first and third against the migrated
  catalog, so a missing or duplicate index fails before review.
- **The integration run checks the second.** When a test file ends, every distinct statement
  the app sent is planned by Postgres with sequential scans off and no bound values, on the
  check's own plan database (`tests/integration/index-plan-database.ts`): the schema with a fixed,
  realistic number of rows in every growing table, analyzed once, so a statement gets the same
  plan on every run whatever the test database holds. A table's row count there is set in that
  file, in proportion to its neighbours. A plan that
  still reads a table whole means no index serves the filter: a sequential scan, an index walked
  by a column it does not lead on, or an index walked for its order with every row filtered. A
  walk passes only when another index on the table could serve the read: it leads on a column
  the filter compares by an operator that index serves (`ILIKE` needs a trigram index, and
  `lower(col)` none can), or on the join column, when another table of the query is filtered by
  a bound value an index on it could look up. The file fails naming the table, the SQL and the
  test. Add the index. Every table is checked except one whose model says its rows are bounded by
  design: a `/// Bounded: <who adds a row, about how many>` line in the model's comment block. The
  line names what bounds the table, not only its size today: only a migration, a root admin or
  the calendar (one row a year) adds a row. A table that members, commissioners, syncs or jobs
  add rows to never carries one, however small it is now; that is the reviewer's test. The bound
  is a fact about the table, so it lives on its model and nowhere else
  (`tests/integration/bounded-tables.ts` reads it, for the check and the plan database alike).
  The only other whole read is a root admin grid the owner decided loads every row, which
  declares `readsWhole` on its route (`rules/testing-rules.md` §6, beside the query ceiling).
  There is no list of excused statements. The tests' own seeds, checks and cleanup run on `getPrisma()` and are not planned. A
  repository, adapter or service a test builds itself takes `getAppPrisma()`, so its statements
  are planned like the app's, with no exception (`rules/testing-rules.md` §9C for the repository
  test of a declared whole read).

---

## No-Data Clean Reworks

When there is no production deployment with real persistent data — and dev /
test rows reset on every reseed — prefer **clean reworks** over backfill
scripts, dual-write phases, compatibility tables, or zombie tables kept "in
case we need them later."

The check before writing migration / compatibility code:

- Does the table have rows in any persistent (non-dev) database? If no, drop or
  reshape freely.
- Is application code reading or writing the table? If no (zero call sites),
  drop it.
- Are there persisted rows in dev / test / CI databases? Those reset on every
  reseed; they're not data to preserve.

When all three answers are no, the right migration is a single Prisma
migration that drops, reshapes, and adds in one step. No backfill, no
dual-write, no shim period.

The point: deferring cleanup under "we might need to migrate someday" creates
exactly the drift this ruleset is designed to prevent. If the data isn't real,
the cleanup isn't optional.

---

## Seed Data Rules

- The only acceptable baseline seed target is the minimal bootstrap required to operate the system, currently the root admin user.
- **Reference data is set by migration, not seed**, so every environment has the same rows: a sport league's definitions (phases, competitions, slot definitions, bracket seats, play-in links, seed groups, positions, conferences and divisions, with their provider mappings), each real Season up to the reset (named and dated by the migration that adds it, never computed from a clock; the next Season after that is entered by a root admin, `createSportLeagueSeason`, which copies the league's definitions; a league with no Season to read raises `SEASON_MISSING`), platform profiles, `Provider` and `ProviderLeague` rows, contest templates and their slots, cup definitions and event pages (`domain-model-concepts.md` §2). A migration that seeds a row a later one depends on guards it with a `DO $$ … RAISE` check, so a missing row fails the migration instead of seeding nothing. Tests may read reference data; they create everything else.
- **Test events live on labelled test slots of the current Season.** Test data is a few re-dated real events on Season slots with a test label (never a synced slot), written through the admin API or a migration (`architecture-rules.md` §6 *Manual-testing seed data goes through the admin API*); only test events take admin-written results, apart from the two real-event exceptions in `domain-model-conventions-rules.md` §17 *Real-world facts are fed or entered, never inferred*.
- Integration, functional, and E2E tests must create and destroy the data they need rather than relying on ambient seeded contest/member/provider state.

---

## Frontend-Specific Rules

For PoolMaster web:

- Prefer generated `hey-api` types/functions from `@/lib/api`.
- Do not introduce new local interfaces just because the generated type changed.
- Do not keep legacy `openapi-fetch` helpers, old wrappers, or path-copying tests alive for new work.

If a generated type is wrong:

1. fix DTO
2. fix route schema
3. regenerate
4. update callers

Do not reverse that order.

---

## Contract Integrity Rules

- Every API-facing model change is also an OpenAPI change unless proven otherwise.
- If the handler returns a different envelope than before, treat it as a contract change.
- The generated client is downstream of the backend contract. Fix the source, not just the consumer.
- Contract sweeps must validate field-level correctness, not only descriptions.
  A well-documented stale field is still a bug.
- This rule applies repo-wide, not just to the feature currently being designed.
  Every active entity/DTO pair must stay aligned with the current domain and
  approved product behavior.

---

## Common Mistakes to Avoid

| Mistake | Consequence |
|---|---|
| Updating Prisma but not DTOs | backend and frontend drift |
| Updating DTOs but not route schemas | exported OpenAPI is wrong |
| Keeping local frontend response types | frontend silently diverges from backend |
| Preserving tests for deleted wrappers or endpoints | bad architecture becomes sticky |
| Leaving no-op UI after endpoint removal | broken user experience and stale browser tests |
