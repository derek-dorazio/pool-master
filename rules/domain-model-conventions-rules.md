# PoolMaster — Domain Model Conventions Rules

These rules define consistency conventions for the PoolMaster domain model
itself. Use them when proposing, reviewing, or implementing schema/entity/DTO
shape changes.

This file is intentionally separate from two others:

- `domain-model-conventions-rules.md` defines **what a consistent model should
  look like**
- [model-change-rules.md](./model-change-rules.md) defines **the process/checklist
  for changing a model safely**
- [domain-model-concepts.md](./domain-model-concepts.md) says **what the model is** —
  the entity chain, what each entity means and is called on screen, and the verbs

---

## Guiding Principle: Strongly Typed End-to-End

PoolMaster's domain model is **strongly typed at every layer** — Prisma schema,
service-layer interfaces, shared Zod DTOs, generated SDK, and React consumers
all agree on the same shape for the same entity. Drift between layers is a
defect, not a tolerable trade-off.

Specifically:

- **Amorphous shapes are forbidden** when the application code already knows
  the shape. `Json` columns, `z.record(z.unknown())`, `Record<string, unknown>`,
  and discriminator-driven nullable columns are all variations of the same
  anti-pattern: pushing interpretation onto the reader instead of encoding it in
  the type system.
- **The only acceptable use of opaque shapes is at integration boundaries**
  where the shape genuinely cannot be enforced — raw provider payloads
  pre-normalization. After normalization, the shape is typed.
- **Strongly typed beats more concise.** Verbose table names, more mapper
  files, and more discriminated-union variants are acceptable costs when the
  alternative is nullable interpretation, JSON-blob fields, or
  schema-as-context-dependent.

The rules below are concrete applications of this principle.

Sections are numbered §1, §2, then §8 onward. §3–§7 were merged into §1 and §2 when this
file was de-duplicated; the later numbers are kept because code comments, generated API
descriptions and an applied migration cite them by number.

---

## 1. Lifecycle

### Active vs Inactive: a status or a switch

A record that can be active or inactive carries that state in one of two shapes. Pick by
what moves it and what depends on it, not by how many values it has today.

**A status** (an enum `status` column, a transition table in `packages/shared/domain`, and one
owner that writes it) when either holds:

- more than one cause can move it: a person's action and a system follow-on, or two different
  actions; or
- another row's write depends on its value (a seat may only begin on an active team).

**A boolean attribute with one named setter** when both hold:

- exactly one admin action moves it, and
- no other write follows when it moves.

`Squad.status` is a status: a team goes inactive when its last owner leaves
and active again when an owner is seated, and a seat write depends on the team's status, so the
team's seats and its status take the team's row lock in the adapter that writes them (#3024).
`League.status` is a status too: a commissioner or a root admin moves it, and the league's
delete depends on it, so the delete reads it behind the league's row lock (#3024).
`SportLeague.isActive` is a switch: a root admin turns a sport league on or off, and nothing
follows. `LeagueMembership` and `SquadMembership` are statuses for the same reasons as Squad;
a league membership's writers take the league's membership lock in the adapter that writes them,
and a seat taken for an account reads its membership behind that lock (#3503).

Either way the state is a first-class persisted field on the record itself:

- never model it only in DTOs
- never hide it inside JSON/settings blobs
- expose the same field, under the model's name, through shared domain types and DTOs

A reader asks the owner's predicate (`isActiveSquad`, `isActiveLeague`, `isLeagueReadOnly`), never
compares the value itself; the web app compares against the contract enum, which is the one
place the values are named.

### Hard Delete

Permanent delete should usually mean actual row removal.

- hard delete removes the record
- do not add `deletedAt` just to accompany a true hard delete
- only add tombstone-style fields such as `deletedAt` when the product
  explicitly needs retained deleted-record metadata rather than real removal

### Status

`status` is also the shape for workflow or business-state progression:

- contest workflow
- invitation lifecycle
- member approval flow
- scoring or processing progress

A status of only `ACTIVE | INACTIVE` is the right shape when the test in *Active vs Inactive*
says status. Keep a separate switch beside a workflow status only when an admin turns the record
off independently of where it is in its workflow; do not collapse the two for convenience.

### Inactive Reasons

If future business needs require distinguishing *why* something is inactive,
prefer a separate field such as:

- `inactiveReason`

This allows PoolMaster to keep the primary active/inactive filter simple while
still supporting richer lifecycle semantics later.

Do not over-model reason enums preemptively when current product behavior only
needs active vs inactive. When the reasons are themselves the states a record moves
through, skip the pair and go straight to a `status`: `SportEventParticipant.status`
(`ACTIVE`, `WITHDRAWN`, `ELIMINATED`, `DISQUALIFIED`) replaced an `isActive` +
`inactiveReason` pair that never needed to disagree (#2184).

### Start with the simplest lifecycle

When designing a new entity, start with the simplest lifecycle model that matches approved
product behaviour, and move along this progression only when the product needs the next
step:

1. no lifecycle field, when the entity is always ephemeral or always hard-deleted
2. a boolean switch with one named setter, when one admin action turns it on or off and
   nothing follows — `SportLeague.isActive` is the reference case
3. `inactiveReason`, when *why* it is inactive genuinely matters
4. `status`, when more than one cause moves it, another row's write depends on it, or workflow
   tracking is required — `Squad`, invitation and contest lifecycles are the reference cases

### Filtering

Default "active" product views filter on the active value (`status: ACTIVE`, or the switch
being on). When inactive records remain user-visible, say so explicitly in the contract and
the UI plan, and make the difference clear in route docs and DTO field descriptions. Do not
rely on tribal knowledge for whether inactive rows still appear. That an inactive record is
filtered on read and not locked against writes is access rule A9 in
[`docs/DOMAIN-OPERATIONS.md`](../docs/DOMAIN-OPERATIONS.md).

### Lifecycle on the wire

DTOs carry the same lifecycle field as the domain model, under the model's name.

- a `status` goes out as `status` (or `squadStatus` where a row carries another record's
  status), typed by the contract enum
- a switch goes out under its own name
- never translate one shape into the other in a DTO
- if a DTO intentionally differs from the domain model, document the boundary
  reason in a code comment at the mapper, where the next reader will be standing

Lifecycle wording should stay consistent across:

- Prisma schema
- shared domain types
- DTOs
- service logic
- route documentation
- frontend UI copy where practical

### Questions to ask of any proposed model change

- Can more than one cause move it, or does another row's write depend on it? Then it is a
  `status` with a table and one owner; otherwise a switch with one named setter.
- Is it a workflow state as well as an on/off state, and do the two ever disagree?
- Will the DTOs stay semantically aligned with the proposed model?
- Is a proposed extra field needed now, or should it be deferred?

If a proposal breaks these conventions, say so before implementation begins. The process
for making the change safely is [`model-change-rules.md`](./model-change-rules.md).

---

## 2. Closed Sets Are Enums

When a field is intentionally constrained to a closed set of values, model it
as an enum/union rather than a broad string.

Use enum-backed modeling for:

- persistence schema enums when the storage tier supports them and the value set
  is stable
- domain enums in `packages/contract/enums.ts`
- shared domain types
- DTO schemas
- mapper return types

Do not use free-form `string` when the product meaning is actually:

- a known provider set
- a known format choice
- a known policy choice
- a known workflow state

If persistence still stores a broad string temporarily, document that as
transitional debt and keep the API/domain surface strongly typed.

For closed sets that are stable enough to persist strongly:

- use a first-class enum in the persistence schema rather than a broad `String`
  column
- keep mapper logic explicit when persistence enum identifiers differ from the
  API/domain literals
- normalize legacy values during migration rather than preserving stale aliases
  indefinitely

Do not leave persistence as free-form text once the repo has high confidence
that the values are:

- closed
- reviewed
- actively used in product/API flows

### Every enum declares its order

A new enum in `packages/contract/enums.ts` states its order beside it, as
`<Name>Order`: `explicitOrder({...})` giving every value its place, or
`alphabeticalOrder('<Name>')` when the set has no natural order and its values sort A
to Z by their display strings, in the reader's language. Every list, grid, picker and sort uses that
order through `compareByEnumOrder`; no consumer keeps a
`Record<Enum, number>` rank map of its own. A screen that genuinely needs another
order (the Home page's current contests, Open before Live) gets a named order beside
the enum, such as `ContestStatusOrderForHomeCurrent`, with a comment saying where it
applies. `tests/unit/shared/enum-order.test.ts` refuses an enum without an order, and
`rules:check:enum-order-maps` refuses an order map declared anywhere else.

The Prisma enum declares its values in the same order, because an SQL `ORDER BY`
on the column sorts by declaration order. Where that order cannot match (reordering
a Postgres enum's values is a migration with a type swap), no read orders by the
column in SQL: the read sorts in code with `compareByEnumOrder`, and the enum is
listed with its reason in `scripts/enums-sorted-in-code.json`. The enum-order test keeps
that list exact, and `rules:check:enum-sorted-in-code` refuses an `orderBy` on any of
its columns.

An enum whose every value has a reference row may keep its order on that row instead, as a
`display_order` column, when the order is a fact an admin or a migration sets rather than one
the code decides. `Sport` is the one such enum: each `sports` row carries its `displayOrder`
(and its stored `urlSegment`), the API returns them, and every list of sports, web lists
included, sorts by them. No `SportOrder` sits beside the enum, and the test's
`ORDERED_BY_ROW` names it with its reason.

### Every enum value has its words in the display-string module

The words shown for an enum value are not kept beside the enum or on any screen: every value of
every enum in `enums.ts` has an entry in `packages/contract/display-strings/en-US.ts`, read
through `enumLabel('<Name>', code)` (`rules/ux-rules.md` §16 *Display Strings*). A new enum
is added to `SharedEnums` in `display-strings-module.ts` and given its words in the same
change; the type check fails on a missing value, and `rules:check:display-strings` fails on an
enum left out of `SharedEnums`. No code declares a `Record<Enum, string>` of its own.

### A yes/no field is a Boolean

A field that answers yes or no is a non-null `Boolean`, shown as Yes or No. A
third state ("not set", "not applicable", "unknown") is not a nullable Boolean: it
is a named enum whose values say what each state means.

---

## 8. Typed-End-to-End DTO Conventions

These rules apply specifically to keeping types aligned across all layers of
the contract chain.

### Type alignment across layers

If a TypeScript interface exists in the service layer for an entity's data,
the Prisma schema must store it as typed columns (or as a child table for
variable-cardinality data), and the DTO must expose it as a typed Zod schema.

- A shape that's typed in `packages/core-api/src/.../types.ts` but stored as
  Prisma `Json` or wired as `z.record(z.unknown())` is drift.
- The fix is to promote the shape: typed Prisma columns or child tables, typed
  Zod schema, regenerate the SDK.
- Drift between any two of the three layers (storage, service, wire) is a
  defect, not a tolerable trade-off.

### At most two shapes per entity: a Summary and a Detail

An entity has **at most two response shapes** on the wire: `FooSummaryDto`, the row of every list
of foos, and `FooDetailDto`, the answer of the by-id read, built by extending the Summary. An
entity whose Detail would add nothing has one shape and the plain name, `FooDto`. What each holds,
what a list may load and how they are named is `architecture-rules.md` §2 *A list answers
summaries; an id answers the detail*. An edge (a membership) has one shape.

- Each shape is the same for every caller and every route that returns it. No field is present
  on one route and absent on another.
- The Detail (or the one plain shape) is the single source of truth for the entity's full shape
  on the wire.
- An answer to a screen's question (a board, a pick room, a menu) is not an entity shape and is
  never named Summary or Detail.

**This replaces the one-shape rule** (owner's decision, 2026-12-28, superseding #248). Until then
one DTO served list, detail and dashboard alike, and #248 had collapsed the earlier summary and
detail variants into it. The effect was that every list carried the whole object: a contests list
row held the contest's events, slots and counts, an entries list loaded every entry's picks, and
fields became optional because which route filled them varied. What the one-shape rule guarded
against was drift between two hand-written shapes. That is now held by construction, since the
Detail extends the Summary, and the variants below stay refused.

### Mutation inputs derive from the entity's DTO

Create / update body schemas are derived from the entity's Detail schema (its
one schema, where it has one shape)
using `.pick()`, `.omit()`, or `.partial()` — not hand-shaped from scratch.
The TypeScript types are inferred from the derived schema, not declared
separately.

```ts
// Correct — Zod-first, TypeScript inferred
export const CreateLeagueBodySchema = LeagueDtoSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type CreateLeagueBody = z.infer<typeof CreateLeagueBodySchema>;

// Forbidden — hand-shaped, drifts from LeagueDtoSchema silently
export const CreateLeagueBodySchema = z.object({
  name: z.string(),
  // ...
});
```

Deriving the schema means every change to the entity's DTO automatically
flows to its mutation inputs at compile time. Hand-shaping breaks that
guarantee.

### No DTO variants — view-driven or permission-driven

Beyond the Summary and the Detail there is no other shape of an entity.

A DTO cut for one page is forbidden: it drifts from the entity. A page that needs
a different row asks its own question and gets a screen answer, named for the
screen.

A redacted DTO that hides fields based on the viewer's access level is **also
forbidden**. Permission decides who may call an operation; it never justifies
another shape. Admin-only fields are annotated on the entity's Detail (or its one
shape) and left exposed — see §13.

- ❌ `LeagueListDto`, `LeagueDashboardDto` — one per page.
- ❌ A second summary, `ContestCardSummaryDto` beside `ContestSummaryDto` — every
  list of a thing answers the same row.
- ❌ A Summary and a Detail written by hand side by side, neither extending the
  other — two statements of the same fields, which drift.
- ❌ `AdminTeamOwnerSummaryDto` — three fields of `SquadMembership`, described in
  its own docstring as a "thin owner summary row for root-admin surfaces".

#### Struck: the former permission-variant allowance

Until 2026-09, this section permitted redacted variants for restricted access
levels, with `ContestEntryThinDto` given as an approved example. **That allowance
is withdrawn**, for a reason worth recording so it is not reinstated:

`ContestEntryThinDto` was never built. In the entire codebase the allowance
produced **zero** of the variants it sanctioned, and exactly one artifact —
`AdminTeamOwnerSummaryDto`, a shadow copy of `SquadMembership` written in the
allowance's own vocabulary ("thin", role-scoped, "for root-admin surfaces") while
violating this section's own rule.

A rule that produced only its own abuse is not a rule worth keeping. If genuine
field-level redaction is needed later, it is a model change requiring explicit
approval under §14 — not a standing licence.

---

## 9. Schema Design — Discriminated Unions and Constraints

### Discriminated unions are physical, not nullable-conditional

When variant data has minimal cross-variant overlap, the table must be split
into separate tables on the discriminator axis.

A single table with nullable columns whose meaning depends on a discriminator
column is a JSON blob in column syntax — same anti-pattern, same problems:

- Schema stops being self-documenting (readers need outside context to
  interpret a row).
- Database constraints become impossible (`UNIQUE` over partially-NULL tuples
  is ambiguous).
- Application code has to branch on the discriminator before reading any
  variant column.

The decider is the schema-as-documentation test below: if every column of a
candidate single table applies to every row regardless of the discriminator
value, the single table is correct. If some columns are meaningful only when
the discriminator has a specific value, the table must be split. There is no
threshold around "how many nullable columns is too many" — the test is
binary.

A common case where a single table is correct: `league_memberships`. Its
columns (`league_id`, `user_id`, `role`, `status`, `joined_at`) apply to every
row whether `role` is `COMMISSIONER` or `MEMBER`. The role discriminator
narrows what the membership authorizes, not which fields exist. Splitting it
by role would also cost a constraint — `UNIQUE (league_id, user_id)`, one
membership per user per league, cannot be enforced across two tables.

### Make impossible states unrepresentable at the storage layer

The database schema enforces what it can — `NOT NULL`, foreign keys, unique
indexes, check constraints. Application code is the second line of defense,
not the first.

- Failure proximity: a wrong write must fail at insert time with a
  constraint error, not at read time with a confused renderer.
- "We'll enforce that in the service layer" is acceptable only when the
  constraint genuinely cannot be expressed in the schema.

### Schema-as-documentation

Every column in a table applies to every row. If a column is meaningful only
when another column has a specific value, the table must be split.

Test: can you describe what a column means without referencing any other
column's value? If yes, it belongs. If no, the table is two tables in
disguise.

### Every model and field says where its facts come from

The schema is the one description of the model. The tables and columns show what exists; the
`///` comment on each says what it means, where its value comes from and which table is the
one home of a concept, so anyone about to add a table, a column or a computation searches the
schema first and finds the fact already held. A separate model document was rejected because
it drifts from the schema; the comment changes in the same diff as the column.

- **Every model** has, in its `///` block, what it is and a line
  `Definitive for: <concept>` naming the concept it is the one home of ("a team's conference
  in one Season"), or `Definitive for: none, <what it is instead>` ("none, a Season copy of
  SportLeagueCompetitionSlot", "none, a provider mapping of SportEvent", "none, a log of sync
  runs"). Before adding a table, search `Definitive for:` for the concept.
- **Every scalar and enum field** has, in its `///` block, what it means and a line
  `Source: <SOURCE> (<detail>). Write: <WRITE>.` A field with more than one source lists each,
  separated by ` | `. Relation fields carry no line (their foreign key does), and neither do
  `id`, `createdAt` and `updatedAt`.
- **A model or field that could be taken for another's home** adds a line `Don't use for: <the
  wrong use>. Use <the model or field that holds it>.` (a saved week standing: "Don't use for:
  the live board. Use the contest's leaderboard read."), as every data call does
  (`architecture-rules.md` §5 *Every data call says what it is for*).

| Source | Meaning | Detail |
|---|---|---|
| `FEED` | Written from a provider's feed by the sync | the provider and the feed field |
| `MIGRATION` | Reference data set by a migration | |
| `ADMIN` | Entered by a root admin, through the admin UI, the admin API or a skill calling it | the route or screen, when it helps |
| `MEMBER` | Entered by a user of the app: an account holder, a league member, a commissioner | |
| `COPY` | Copied from another row when this one is made, and kept as this row's own | the `Model.field` copied |
| `COMPUTED` | Worked out by the app from other stored facts, then stored | the one writer (function or job); it is the only place the fact is computed (§17 *One computation per fact*) |
| `SYSTEM` | The app's own bookkeeping: a status it moves, a token, a counter, when it did something | |
| `FK` | A foreign key | the definitive table it points at |
| `UNKNOWN` | Not established from the code | raised as a finding, never left |

| Write | Meaning |
|---|---|
| `ONCE` | Set when the row is made, never changed |
| `SYNCED` | Rewritten from its source on every sync or run |
| `UPDATED` | Changed later by its source's actions |
| `UNKNOWN` | Not established from the code; raised as a finding |

A comment documents the target, never a defect. Where a model or field has a filed refactor
ticket, its comment adds a line `PENDING REFACTOR #<N>: <what it should be>; do not copy or
extend.`, so nobody builds on the thing the ticket removes. Where the code contradicts a rule or
a plan and no ticket exists, the comment says only what the code does, and the contradiction is
raised as a finding of its own (`workflow-rules.md` §1 *Name the kind of every question*), never
written up as correct. A change to a field's type,
optionality, default or relation is a change to its fact, so its comment is re-read and changed
in the same diff.

Only one model may claim a concept: two `Definitive for:` lines naming the same concept (the text
before the first comma) mean two homes, and one of them is a copy, a mapping or a log to say so.

`rules:check:schema-docs` fails a model without its `Definitive for:` line, two models claiming
one concept, a field without a well-formed source line, and a field whose definition changed
while its comment did not. A blank line between a comment and its model or field does not detach
it. There is no list of lines allowed to wait: a model or field lands with its comment.

### No nullable either/or parents

A row never has two or more nullable foreign keys of which exactly one is set ("this pick
points at a team *or* a player", "this finding is about an event *or* a game"). The pair is a
discriminated union in column syntax: the database cannot say "exactly one", a reader has to
test which one is filled before it knows what the row is, and every new kind of parent adds a
column and widens every reader.

- **Smell:** `teamId?` beside `playerId?`, `eventId?` beside `gameId?`, a check constraint
  `num_nonnulls(a, b) = 1`, or a comment saying "one of these is set".
- **Instead:** point at the one parent the alternatives share. A team and a player in an
  event are both field rows, so a pick points at one `SportEventParticipant`; a side of any
  Match is one `…MatchSide`. Where no shared parent exists, the variants are separate tables
  (*Discriminated unions are physical, not nullable-conditional*, above).
- **One nullable parent is fine** when null has one meaning of its own, such as a Match side
  whose field row is not known yet (an undecided bracket place). The rule is about choosing
  *between* parents, not about a parent that may be missing.
- **Nor is one detail named two ways** on a row whose parents are all set: a game pick
  (`ContestEntryRoundMatchPrediction`) always has its entry, match and side, and names the team
  it means either as a field row or as a play-in-fed seat, exactly one. That is one answer with
  two true forms, not a choice of parent, so the pair stays on the row and one function
  (`holderOf`) is its only reader; a third form, or a fact only one form has, splits it.

### A foreign key points at one table's own id

A row that refers to another thing points at that thing's definitive table by its primary
key, `id`. It never refers to it by a natural key of several columns that only finds the row
by what it holds, such as (season, team), and it never copies a fact from the referenced row
into a plain column with nothing to keep the two in step.

- **Smell:** a relation whose referenced columns do **not** include the target's `id`, such
  as `[seasonId, participantId]` to find "the Season's team"; a plain column (a
  `participantId`, a conference) copied from the referenced row with no composite key
  enforcing that it agrees.
- **Instead:** point at the `id`, and read the team, conference or name through it. If the
  thing has no table with its own `id`, that is a model gap: raise it, and do not stand in a
  natural key for it.
- **Never bypass a table that already holds the pair.** When a table already exists for a
  combination (a Season's team, a contest's slot), a row that means that combination points
  at that table's `id`. It never carries the pair's columns itself and goes past it. A Season
  seat that names its team by (season, team) bypasses the Season's team row; it points at
  that row instead.
- **Allowed: a scoped key**, only where the point above does not apply. A composite foreign
  key made of the target's `id` and the scope columns both rows share (the sport league, the
  Season, the contest, the event, the match, a Season's year), such as `[sportLeagueId, id]`,
  `[contestId, id]` or `[id, championshipYear]`. It still references the target's `id`; the
  scope column is there so the database refuses a row whose parts belong to different
  parents. The shared column may also be a fixed kind: where rows of one table each belong to
  one of two parent tables, the row says which (`kind`), each parent carries its own one kind,
  held by a check, and its key is `[id, kind]`, so the database refuses a row pointed at from
  both. A contest template's and a contest's rules and scoring rows are the built example
  (`PrismaContestConfigurationKind`).

### A composite key may be a missing level

A new composite unique constraint, composite index or composite foreign key says two or more
things are related: one row per (contest, slot), one row per (season, team). That
relationship may be a level the model is missing. It does not always need a table, but when
the relationship holds data or configuration of its own (a team's conference that Season, a
slot's tiebreaker game in one contest), it is its own table with its own `id`, and other rows
point at it.

- **Check each one.** For every new composite unique constraint, index or foreign key, ask
  what the combination is and whether anything is, or is planned to be, recorded about it.
  If so, add the table; if not, the constraint stays.
- **Record the check.** A plan or PR that adds one says, in a line, what the combination is
  and why it is or is not its own table, and a review checks that line
  (`review-triggers.md` §9 item 11). An index only for a read's speed, on columns that mean
  nothing together, needs no line.

### Season-scoped rows point at Season-scoped rows

A row that repeats each Season (a Season slot, a Season bracket seat, a Season team's
conference) records facts about that Season. When it names a thing as it is in that Season,
it points at the Season's own row for that thing, never at the league-wide row the Season row
copies or belongs to.

- **Example:** the Season copy of a bracket seat records which team holds it this year. It
  points at the Season's team row (one row per Season and team, with its own `id`), not at
  the league-wide `SportLeagueParticipant`. A team that is in the league but not in that Season cannot
  then be seated, and the team's conference that Season comes with the row.
- **Smell:** a table whose name holds `Season` with a foreign key to `SportLeagueParticipant`, a
  league-wide definition row, or an event row, for a fact that belongs to one Season.
- **Allowed:** a Season row's link to the definition it is a copy of (a Season slot's
  definition slot, a Season seat's definition seat). That link says what the row copies, not
  which thing it names this Season.
- If the Season has no row for the thing yet, that is a model gap: raise it
  (`workflow-rules.md` §1 *Raising a gap in a settled plan or model*), and do not point at the
  league-wide row instead.

---

## 10. Naming Disambiguation

No bare noun is reused across the domain for two distinct concepts.

If `SportLeagueParticipant` exists as a real-world entity (e.g., a golfer in a
tournament), the pool-app side uses a different word (`Pick`) for the
analogous concept. Disambiguate at the entity-name level, not via context.

When a bare noun would otherwise collide across two domains, the
longer-prefixed name wins:

- `ContestEntryPick` not `Pick` — there are multiple pick-like entities; the
  prefix clarifies the parent.
- `SportEvent` not `Event` — `Event` overloads with DOM and Node events, and with "domain
  event" as a general term.
- `SportLeague` not `League` — `League` is already the office pool.

This is **not** a rule to prefix every entity. It's a rule to disambiguate
where there's collision risk. Bare names that have only one referent in the
domain (`SportLeagueParticipant` is fine if no other "participant" concept exists) stay
unprefixed.

### Full-path names

A table that belongs to another is named by its full owner path, so the name says where it sits
without reading the schema: `SportLeagueSeasonCompetitionSlot` is a slot of a competition of a Season
of a sport league, and `SportEventRoundMatchGameSideResult` is a side's result in a game of a match
of a round of a sport event. Two tables with the same last word (a slot definition and a
Season's slot) never need context to tell apart.

- **`SportEvent` is the event path's root.** It is not renamed `SportLeagueSeasonEvent`: it
  points at its Season with a `seasonId` foreign key, and its own tables
  (`SportEventRound`, `SportEventParticipant`, …) extend its name.
- **A platform setting a league picks is a `Platform…Profile` table**, and the league's
  column that picks one is `platform…ProfileId` (`PlatformTierProfile` and
  `SportLeague.platformTierProfileId`). A profile is defined once, at platform level, and
  shared; nothing sets it per sport. Pricing is the exception in form only: its profiles are
  fixed in code, so the league's column is the enum `SportLeague.pricingProfile` (#4427).
- **A profile or definition row describes itself** (Derek, 2026-11-26). Every top-level
  `Platform…Profile` row and every definition row a league owns (a cup definition) has a unique,
  stable `code` and a required `description`: plain English for agents and root admins saying
  what the row is and why it exists. It is not translated and not shown to commissioners or
  members. Child rows of a profile (its sources, its ranges) carry neither. What commissioners
  and members read about the row (its name, a line of description, a (?) explainer) follows
  §17 *Proper names are data, generic words are strings*: display strings keyed by the code,
  with any proper name a column on the row. The agent that adds the row seeds those strings in
  English in the same change, written for the reader on screen: what the row does for their
  league or contest, in plain words, not the agent description restated. A row a root admin adds
  on screen shows its root-admin name until a change seeds its strings. The first change that
  adopts this rule for a model adds a reference-data test that every seeded row has a description
  and every code has its display strings.
  A contest template (`ContestConfigTemplate`) is not covered: its `name` and `description` are
  the member copy, kept as columns.
- **A row of settings that is copied into something when it is created is named
  `…Template`** (`ContestConfigTemplate`); the copy belongs to its target, so a later change
  to the template never rewrites what was copied. A copy kept on the target row (a Season
  slot's series format, copied from its definition) is a column there.
- **A link table is named by its owner plus the target's distinguishing last words**, not the
  target's full path: `SportEventSlot` links an event to its Season slots, and
  `ContestSeasonSlot` links a contest to its covered Season slots (which also keeps it apart
  from `ContestEntryPick.slot`). The plan or ADR that adds a link table settles its name.
- **A provider key's table ends in `…ProviderMapping`** (§17 *Provider keys live only in
  ProviderMapping tables*).

---

## 11. Open-Ended Additive Substrate Design

Schema designs must accommodate future variants (new sports, new contest
types, new event formats) without reshaping what exists, and without a new
table set for every variant.

- **One model when the shape is the same.** Before adding a table, check
  whether an existing one already holds that shape: a playoff series is one
  match with a game row per game played, an NFL week reuses the bracket's
  matches, every family's settled total is the one
  `ContestEntryStanding.totalScore`. A per-sport or per-variant copy of an
  existing shape is the smell; consolidate instead.
- **Results have one shape for every sport.** The model
  (`domain-model-concepts.md` §1 *The Entity Chain*) records every result the same way:
  - **A Match has two or more sides.** Two teams, two players, or a whole field: a golf
    stroke-play round is one Match with every golfer as a side, and a race is one Match
    with every driver as a side. A best-of series is one Match.
  - **Head-to-head or field is a property of the Round** (`matchFormat` `HEAD_TO_HEAD` /
    `FIELD`), read from the feed where it varies by round. A `HEAD_TO_HEAD` match has
    exactly two sides; a `FIELD` match has one per competitor. Nothing branches on the
    sport to tell them apart.
  - **A side's number is its fixed place, not home or away.** A Match side holds its field
    row, its `sideNumber` and its spread (side 1 only). The sync writes the away side as 1
    and the home side as 2 on Matches it creates, and never renumbers an existing one. Code
    reads sides by number, never by assuming home or away.
  - **Home/away is per Game, on the Game side result** (`homeAway` `HOME` / `AWAY` / `NONE`),
    because it alternates within a series; a neutral-site Game or a `FIELD` match records
    `NONE`. **The neutral site and the completion time are the Game's** (#2047): a Match keeps
    neither, and its "vs or at" and its `completedAt` are read from its Games through
    `matchIsNeutralSite` and `matchCompletedAt`. **A seed is never copied onto a Match side**:
    a seated event's seed is its team's Season bracket seat's, which its field row is read with
    (#2182); an unseated bracket's seed is the field row's.
  - **A Game is one game played** in a Match, and each side's result in that Game is one
    Game side result row (score, position, periods completed, home/away, status). A side's outcome in
    the Match (WON / LOST / TIED / PENDING) is a rollup of its Games.
  - **Period scores are per Game side result** (a period kind `REGULAR` / `OVERTIME` /
    `SHOOTOUT`), and **player stats are per Game** (one row per Game, player and stat
    code). Neither is stored per period of a player, or per team.
  - **No sport or scoring family gets its own result tables.** A golf round, a race result and
    a game score are all Game side results. A `FIELD` event's final result per competitor is
    one standing row; a head-to-head result lives on its Match sides, and a season standing
    belongs to the Season, so no standing row is written for them. A new sport adds data and,
    at most, columns every row of the shape can carry, never a `…GolfRound` or `…RaceResult`
    beside the shared shape.
  - *Status:* golf rounds and races are Game side results since #2008, and match sides
    replaced the home and away columns (#2046); no per-family result table is left.
- **A new shape goes with its scoring family, not its sport.** Where a family scores
  differently (matches decided by games won, stroke play by strokes), the difference is one
  function per family over the shared result shape, never a table set
  (`architecture-rules.md` §4 *Service Topology*, the sport registry and scoring families).
  Adding a sport to an existing family adds a registry entry and data, not tables.
- **Adding a variant within an existing axis** is a new row or enum member.
  A new nullable column on an existing table that only one variant fills is
  the smell to avoid.

The substrate test is: "can the next sport / contest type / variant ship by
reusing an existing shape or adding its family's own tables, without
altering what other variants use?" If no, the design is too coupled to
today's variants.

---

## 12. League, Squad, and Membership Invariants

What a Squad, a membership and an owner *are* is
[domain-model-concepts.md](./domain-model-concepts.md) §2 *Vocabulary*. These are the
rules the model holds them to. Do not introduce synonyms or sub-concepts for them.

### Squad, never team, in the contract layer

Route paths, DTO fields and variable names use **Squad**. `teams[]` as a field name for
squads is wrong. The reasoning, and the UI-side half of the rule, is
`rules/poolmaster-webapp-rules.md` §1 *A Squad Is a Team On Screen*.

### Squad member and squad owner are the same thing

`SquadMembership` has **no role column**. Every member of a squad is an owner of it. There
is no primary owner, no secondary owner, no owner-versus-member distinction. Do not add
one, and do not name a field `owners` when the entity is `SquadMembership`.

Contrast with `LeagueMembership`, which *does* carry `role: COMMISSIONER | MEMBER` —
that distinction is real and belongs to the league edge, not the squad edge.

### One squad per user per league

`SquadMembership.@@unique([leagueId, userId])` is a deliberate product rule: **a user
belongs to at most one squad in any given league.** It keeps screens and flows simple
and is intended to stay.

This is why `SquadMembership.leagueId` is denormalised even though it is derivable via
`squad.leagueId` — the constraint needs it on the row. **That denormalisation is
load-bearing; do not "clean it up".**

### Squad names are unique within a league

`@@unique([leagueId, name])`. A league may not contain two squads with the same name.

### League creation establishes the first commissioner

Creating a league must also create a `LeagueMembership` for the creator with
`role = COMMISSIONER`. That membership is the authoritative statement of who runs a league,
and it is the **only** record of it: `League` has no `createdBy` column.

It had one until #202. It was a bare uuid with no relation, and because the membership is
written in the same operation as the league, any query over it was answerable from
`LeagueMembership` instead — including the two user-hard-delete guards that counted it.
Do not reintroduce a creator column on an entity whose creator already holds a membership
or ownership row; that row is the fact, and a parallel column is a second source for it.

### Membership and squad membership are one unit

**Every ACTIVE `LeagueMembership` has exactly one ACTIVE `SquadMembership` in that league,
and no ACTIVE squad membership belongs to a non-member.** Both paths that create a league
membership also create the squad membership, so the squad list *is* the member roster —
expect it to be the member layer's UI rather than a separate roster screen.

Every way a membership can end routes through the one unit that ends both. `removeOwner`
once ended the squad membership and left the league membership, so a removed co-owner kept
league access while vanishing from every surface that lists people. An integration suite
asserts the invariant against the database after each way a membership can begin or end;
a new path that creates or ends either edge must go through the same unit.

### League and squad management never touches a user's account

Ending a relationship must not mutate the object's lifecycle. Leaving a last league once
deactivated the user and revoked their refresh tokens, which made recovery impossible:
login refuses an inactive account, accepting an invitation needs a session, and only a root
admin can re-enable. The unit that ends a membership takes no Prisma client, so the
guarantee is structural — keep it that way. Account state belongs to the user
(self-service disable) and to a root admin; see §13 *Operation Access Roles*.

---

## 13. Operation Access Roles

Every operation declares who may call it. The declaration is part of the contract and
belongs in the route definition and the OpenAPI description, not in tribal knowledge.

### The actors

| Actor | Scope |
|---|---|
| **Root admin** | Every league, every user, every object |
| **Commissioner** | One league — the league their `LeagueMembership.role` names them commissioner of |
| **Member** | One league — as a `LeagueMembership` holder |

### The default access pattern within a league

This is the common case and should be assumed unless an operation states otherwise:

| Actor | Own data | Peer data (same league) | League-wide data |
|---|---|---|---|
| **Member** | read / write | **read only** | read |
| **Commissioner** | read / write | read / write | read / write |

"Own data" means the objects tied to the caller's own `SquadMembership` — their squad,
their contest entries, their picks. "Peer data" is the same objects belonging to another
member of the same league. **Members can see their peers; they cannot change them.**

### Annotating operations

Each operation is tagged with the minimum role required, and where the own/peer
distinction applies, which side it falls on. Examples:

- `rootAdmin` — cross-league operations
- `commissioner` — league-scoped write
- `member:own` — the caller's own data, read or write
- `member:peer` — another member's data, read only
- `member` — league-scoped read available to any member

An operation whose access cannot be expressed in these terms is a signal that the
operation is modelled wrong, not that the vocabulary needs extending. Raise it.

### Access level is not a reason for a second object

Permission never justifies a duplicate DTO, a duplicate route, or an `AdminXDto`
beside an entity's own shapes. The object is the object; the role decides who may call the
operation. See §8 and §14.

Field-level redaction for lower-privilege callers has **no implementation yet**.
Admin-only fields are annotated on the entity's Detail (or its one shape) and left exposed for now — a
deliberate, recorded trade in exchange for a single coherent model. Do not build a
redaction scheme, and do not create a variant DTO to avoid one.

**One recorded exception: counts that cost queries on every read.** `SportEventDto.adminCounts`
(release readiness and the contest count across every league) is filled on a root admin's read
of one event and `null` for everyone else; the event list's items have no such field (#3974). It is still one shape for every caller; the field is nullable, never optional, and its
description says who gets it. The reason is cost, not secrecy alone: those counts were five extra
queries on every member's event read, and the contest count crossed leagues, which are tenants.
A new exception needs the same two things — a measured per-read cost and a nullable field on the
by-id answer (the Detail, or the one shape) — and is recorded here. It is never on a Summary,
whose fields are filled alike for every caller, and never another DTO.

---

## 14. Gaps Are Requirements

No shadow or derived object may be created — no per-page DTO, no projection, no "just
for this view" shape, no `AdminXDto` beside an entity's own shapes. An entity's Summary and Detail
are its own shapes, not derived objects: §8 says which an entity has.

A read or route that answers a different question is not a shadow object. An event's schedule,
an event's results and one game's result by id are three questions, each with its own name, its
own stated purpose and one shape for every caller
(`architecture-rules.md` §5 *Every data call says what it is for*). What this section refuses
is another shape for the same question, cut for one page or one audience. It never asks a caller
to load the widest object: a list and a by-id read are two questions, and each has its shape.

If the model appears to lack something, that is not licence to work around it. Bring it
back as a question: **what is the new concept, and where does it fit in the core domain
model?** The answer either changes the model — a new entity, edge, field or operation —
or reveals the concept already exists under another name. Both are progress. Inventing
a parallel shape is neither.

**A written convention has already proven insufficient here.** §8 forbade per-page and
per-role DTO variants from the repository's first commit, and hand-written ones shipped in the
published contract anyway. Treat this section as a hard stop, not guidance, and hold it by a
type before a restated rule (`architecture-rules.md` §2 *A list answers summaries; an id answers
the detail*).

---

## 15. Residue — The Right Mechanism, Built Then Bypassed

§14 covers the shadow object someone *created*. This section covers its twin, which has
been the more common finding by far: the correct mechanism **already existed and was not
used**, so a second path grew beside it and both now ship.

This is not a milder version of §14. It is worse in one specific way: the codebase
contains proof that someone already understood the problem, so the next reader finds two
plausible paths with no signal that one is abandoned. "Does it exist?" is the wrong
question — the answer is usually yes.

One pass over the identity cluster (#201, #202, #206) found seven: a whole mapper that no
handler called, a request decorator bypassed by reading identity from the request body, a
repository port bypassed by 60-odd raw Prisma calls, and four more. All were removed. Assume
any cluster holds more.

### The rule

**Finding that the correct mechanism exists does not close the finding. Removing the
bypass does.** A slice is not done while both paths ship. Specifically:

1. **Check for an existing mechanism before adding one** — a repository port, a mapper, a
   provider, a cached query, a request decorator. Search for the capability, not the name
   you would have given it.
2. **When you find one unused, the unused-ness is the defect.** Wire the callers to it and
   delete the bypass in the same change. Leaving a correct-but-dead mechanism in place is
   how it stays dead.
3. **Dead code that encodes a convention is worse than absent code.** `auth.mapper.ts`
   looked like the convention was being followed. Delete it or use it; never leave it.
4. **Prefer the compiler over the serializer.** A contract enforced only by a runtime
   stripping unknown fields is not enforced. The dead mapper was invisible for exactly that
   reason: Fastify's serializer dropped what the handlers shaped wrongly.

### Every slice ends with a residue sweep

Set by the repo owner, 2026-09-26: *"So many times your answer is yes that already exists,
but it wasn't used. I want all of the residue removed."*

The last phase-1 step of every slice is a deliberate sweep of the cluster for residue and
derivations that the slice's forward work did not happen to touch — not a review of the
diff, a search of the cluster. It is a numbered step in the workflow precisely because
it will not happen if it is left to judgement at the end of a long slice.

---

## 16. No Paging In The API

Set by the repo owner, 2026-09-26: **no API operation takes `page`, `pageSize`, `limit`,
`offset` or a cursor, and no response carries a paging envelope.**

A list operation returns its whole result. Narrowing is the job of a **filter** — a league,
a status, a search term — which answers "which rows do I want", a question the caller can
actually answer. Paging answers "how many at a time", which is a transport concern that
leaks into the contract, forces a second parallel count query, and makes every consumer
reassemble a result the server already had.

**A list returns current data by default, and history is reached by a filter.** A league
keeps every season it has played, so a list that returns everything grows with history while
the screen only needs what is current. The default answer is what is open and live — the
current season, the open and in-progress contests — and older rows are one filter away, such
as a year. Where a set could grow without bound even then, the answer is a tighter filter or
a retention policy, not a page parameter.

### What this rules out

- Query parameters `page`, `pageSize`, `limit`, `offset`, `perPage`, `cursor`.
- Response envelopes carrying `total`, `page`, `pageSize` or `totalPages` beside `items`.
  Use an entity-named array — `{ users: [...] }`, `{ leagues: [...] }`, `{ squads: [...] }`
  — matching `SquadListResponse`, one list to an envelope (`service-rules.md` §4 *List Envelope
  Discipline*).
- Repository ports that take paging arguments or return `{ items, total }`. A port is not
  a place to hide a page either: `SportLeagueParticipantRepository.search` takes a term and filters,
  and returns `Participant[]`.

**Append-only history is bounded by a window, not a page.** The background job history grows
without bound, so `listActivity` takes a queue-time `window` instead (`ActivityWindow`: the
past day, the past week, or everything kept), defaulting to the past day, backed by indexes on
`created_at`. The API owns how long each window is, and the answer names the one it read. That is a
filter, not a page: the caller names a window and gets everything in it. Reach for the same shape for any
future log-like read.

**A platform-wide list requires its filter.** The lists that cross leagues — every sport
event, every participant — grow with the platform, not with a league, so none of them may be
read whole (#1180). The event list a contest is set up from names its sport, which its query
schema requires (#3974); one sport league's events are its page's own list, a route of their
own, never a second filter on the same route; participants are listed one sport league at a time, which the list's query schema
requires. A background job that must
reach every row has its own named read, a page at a time, such as `LeagueRepository.findPage` for
the commissioner notices (#1313, #2825; `architecture-rules.md` §4 *A sweep finds and queues*). A Manage page over one of these lists asks for the filter
first — a search box, or a year that defaults to this one — rather than loading everything
and filtering in the browser.

**The root admin's Customers grids read every league and every user whole**
(Derek, 2026-11-18: root admin grids load every row and filter on the client, with no server
search and no paging). `listCustomerLeagues` and `listCustomerUsers` (#1882) answer from a
fixed number of grouped queries, so they cost the same for any number of rows (a pinned
query-count test holds each), and take the root admin request limit. They replaced the searched
user list and `listLeagues`'s every-league scope (#1896); `listLeagues` reads only the
caller's own leagues. A new whole-platform read
for a root admin grid follows the same three conditions: grouped queries, a scaling test,
a rate limit.

---

## 17. Rules Live In The Model, Not In Code

The same facts end up hard-coded across sync adapters, services and the web app, each copy
plausible on its own: round tables per league, season rollover months in five readers, a
date window that finds one league's playoff, ids built and parsed as strings, and one "is
this a week of games?" guess in three copies. Every one had passed review. **A fact about a sport, a league, a season or an event is data. It
lives in the model, is set once, and code reads it. Code holds behaviour, never a table of
facts about particular leagues.**

The sections below are prohibitions. Each names the smell to search for, because a reviewer
reading a single hunk sees plausible code (`rules/review-triggers.md` §9 *Reviewing for
hard-coded rules* is the review lens; the `scan-hard-coded-rules` skill sweeps the codebase
for them).

### Identify by key, never by position

A row, a round, a phase or a slot is found by its id, its code or a stable key column, never
by where it sits in an array or by counting.

- **Smell:** `rounds[3]`, `rounds.length - 1` as "the final", `weeks.indexOf(week) + 1` as a
  round number, "distance from the final", "the first event that started", an index into a
  list returned by another call, a `Record<number, …>` keyed by round number that one league
  fills in.
- **Instead:** a key the model declares (`FINAL`, a slot key, a phase kind code) or a foreign
  key. Order comes from enum order (§2 *Every enum declares its order*) plus a checked
  qualifier column where the enum repeats (a `WEEK` slot's `weekNumber`), or from a date
  where the order itself changes each Season (a tour's tournaments by their start). It is
  used to *sort*, never to *identify*. Nothing is identified or sequenced (which round
  comes next, which slot is the final) by an `order` or `orderIndex` column kept by hand. A
  display-only `displayOrder`, used only to list rows on screen (as on `Sport`,
  `SportLeague` or a league's positions), is fine.
- Positions shift the moment a provider adds a round, a league adds a play-in or a season is
  shorter; a key does not.
- **The rule:** never pick a domain item by its position when the model gives it a meaning,
  such as a slot kind (`FINAL`), a round or game number, a phase, a covered slot or the
  contest's event. Position is fine only when the order **is** the meaning: iterating, the
  ends of a list by a declared order (the earliest by `startsAt`, a covered slot's
  `playOrder`), the one row a read promised, or destructuring a parsed value. Such a read goes
  through a named pick that checks what it relies on (`packages/shared/domain/list-picks.ts`,
  #3153): `firstAndLastBy` for the ends by an order, `onlyOne` / `soleItem` for the one item,
  `atMostOne` for a `take: 1` read, `itemAt` for an index worked out from the list itself. A
  read the database can answer (one row by a unique key, an order in the query) is fixed in
  the query instead. No comment excuses a pick.
- **Typed (#3153):** shared, the contract and core-api compile with
  `noUncheckedIndexedAccess`, so `list[i]` is `T | undefined` and every index read handles the
  missing item. The tests program and the web app are not on it yet.
- **Enforced (#2115):** `poolmaster/no-positional-pick` reports `[n]` with a literal index,
  `.at(n)` and `[x.length - 1]` on a list named `rounds`, `slots`, `phases`, `events`,
  `games`, `matches`, `sides`, `seasons`, `regions` or `fieldRows` in production source.
  No list or marker lets a file keep one.
  It cannot see `indexOf(...) + 1`, a counter, or a list under another name; review still
  owns those.

### Never build or parse an id string

An id is opaque. No code concatenates parts into one (`nfl-2026-week-5`,
`…-postseason-round-4`) and no code takes one apart with `split`, a regex or `startsWith` to
learn what it refers to.

- **Smell:** a template literal or `join('-')` producing an id or scope key; `.split('-')`,
  `.match(/…/)`, `startsWith` or `includes` applied to an id, a slug or a provider ref to
  recover a year, a round, a league or a kind; a regex choosing which adapter or reader
  handles an id.
- **Instead:** each part is its own column or foreign key, and the row says what it is
  (a season row, a phase row, a slot row, a provider mapping row). A provider's own
  reference is stored as given, in a `…ProviderMapping` row and nowhere else (*Provider keys
  live only in ProviderMapping tables*, below), and is only compared for equality.
- A slug made for a URL is a display key: it is looked up, never parsed.

### Never match on a name

Code never identifies a sport, league, event, round, team or participant by a name, label or
title string: not `=== 'Super Bowl'`, not `name.includes('Playoff')`, not a keyword list.
Names are for people and change; ids and codes are for code.

- **Smell:** comparing or searching a `name`, `title`, `label` or `displayName` field; a
  constant list of names or keywords; joining two records because their names agree;
  building a display name and later reading meaning back out of it.
- **The one exception is a provider that offers nothing better.** When an external feed
  identifies something only by its name (a stage called "Third Place", a season type by
  word), the match lives in the adapter, as **data**: a mapping table or reference rows that
  pair the provider's string with our key, maintained by migration. The adapter looks the
  string up; it does not branch on it. The mapping is inclusion only, and a string that
  matches no row is not synced and raises the one deduplicated finding described in
  *Provider keys live only in ProviderMapping tables*, never a silent default. Past the
  adapter, everything is keyed.

### Real-world facts are fed or entered, never inferred

A fact about what happened or was decided in the real world (a seed, a matchup, a bracket, a
draw, a result, a schedule) comes from the provider feed, or is entered by a root admin, or
by a skill that writes it through the admin API or a migration from a published source. Code
never works one out from other data, however reliable the inference looks.

- **Smell:** seeds ranked from standings or win percentage; a first-round matchup built from
  seeds by a formula (1 v 8) rather than read; a bracket path guessed from the schedule; a
  winner taken from the higher score when the feed sends no result; a tiebreak applied by our
  code to decide a league's real standings.
- **Instead:** read the feed where it sends the fact. Where it does not, the fact is a gap,
  raised for review as a Feed question (*Feed fit* below). Where the answer is an entry (as it
  is for seeds), the admin or a skill fills it from the league's published source, and until it
  is filled the code raises an open finding and holds whatever depends on it (a contest cannot
  release). It never fills the gap with a guess.
- A league's own tiebreak rules, reseeding rules and play-in formats change between seasons
  and are applied by the league, not by us. An inference that matches this season is the bug
  that ships next season.
- **Where model structure stops.** A rule about how our model links its own rows (the next
  round of a fixed bracket takes half the matches) is model structure. So is a rule recorded
  on the slot and applied to fed facts: the reseeded round's proposed pairing
  (`SlotPairing.RESEEDED`, best remaining seed against worst, over fed seeds, confirmed by an
  admin), and a series winner counted from fed game winners under the best-of-N format on
  the slot. What is not structure is a fact the slot does not record and the feed does not
  send, filled in by our code because it is usually right. "It is on the slot" covers only
  what the slot actually records.
- **Results and box scores are fed; facts the feed does not state are entered.** A Game's
  status, scores, period scores, positions and player stats come from the feed. A fact the feed
  does not send at all (playoff seeds, a slot's games the feed names no place for) is not a
  result: it is entered on real events by a root admin or a skill, as above. A value the feed
  does send, or will send later, that a root admin fills in early or corrects is an admin
  override, and *A fed value and an admin's override* below is its one rule.
- **Known violations.** None left for seeds: the BALLDONTLIE adapters' standings ranks
  (`toMlbSeeds`, `toNbaSeedRanks`, `toNhlSeedRanks`) and the bracket built from them were
  deleted by #2182. A seed is always set by a root admin: loaded with one press from a provider
  league whose `playoff_seeds` is `SENT` (NFL, WNBA `playoff_seed`), or keyed in or pasted
  through the `set-bracket-seeds` skill. No sync writes a seat.

### A fed value and an admin's override

A feed and a root admin can both write the same fact. This section is the one answer to "may an
admin change a value the feed owns, and what does the next sync do?" (Derek, 2026-12-14,
decisions log #3260; the architecture is `docs/adr/0016-fed-values-and-admin-overrides.md`). A
ticket never asks it again for one field: it reads the fact's policy, or proposes one.

1. **One writer per fact, and every write says where it came from.** A fact a feed can state is
   saved by one writer, used by the sync and by the admin route alike. Its command carries a
   required source: the feed (its provider), an admin (user and a required note) or the
   system (which calculation). A write with no source does not compile. The source's kind is
   the enum `FactSource` (FEED and ADMIN since #3281; SYSTEM joins with the first enterable fact
   the system writes), and it is the one code the API sends wherever
   it says where a value came from. Until test data arrives through the push provider, a root
   admin's test-event routes write as a third member of the writers' argument, TEST_DATA: made
   only from the answer of the test-event check, never sent by the API, stored or worded. An admin value's kind (FILL, CORRECTION) and its override's
   status are codes of their own, never folded into the source; the screen words all three
   (`ux-rules.md` §12 *League Pages and Commissioner Tools* item 18).
2. **Each fact has one policy**, in one exhaustive table beside the writers, which is the one
   place to look:
   - **Feed only.** Identity: provider ids and mappings. No admin entry.
   - **Fill.** An admin may enter the value while the feed has none.
   - **Correct.** An admin may also replace a value the feed has stated.
   Results, box scores, names and statuses on real events are *correct* facts. Corrections are
   exceptions and are expected to be rare. The three policies, and identity as feed only, are
   on the decisions log (#3260, 2026-12-14). The feed's correction window (how long a completed
   event's late values are taken from the feed) does not limit an admin's correction; a closed
   championship year does (`eventTakesAdminResults` beside `eventTakesScores`, #3798). A fed
   result the write does not take, and that differs from the stored one, is raised, never left
   to a log: one finding kind, `FEED_RESULT_NOT_APPLIED`, whatever the reason (a batch past the
   window, on the event; a final the write refuses, on its match, with the refusal as its
   reason), cleared when a later feed write takes or agrees with it, or when a root admin enters
   or waives it (#3798, #3833).
3. **An admin's entry is an `AdminOverride` row**, a fill or a correction, keyed to our own row
   (never a provider id, so it survives a provider switch), with who, when and why. Only an
   admin's entry makes a row; a feed's changes are the sync run's change rows. A closed row is
   history and is never edited or reopened: changing or putting back an override is a new row.
   At most one override stands per fact and subject. An open override never carries its own
   value: the value is in the fact's column. It carries the feed value held against it
   (`heldFeedValue`, with when the feed first sent it), written only by the fact's owner in the
   sync's transaction; a kept one also carries the feed value the admin ruled on
   (`keptAgainstFeedValue`). A closed one carries what it held (`closedValue`) whenever the
   column no longer holds it: a replaced fill, a removal, an entry superseded by another.
4. **A sync is never blocked by an override.** The writer asks one decision function what an
   automatic write may do, and the run goes on either way:
   - A **fill** gives way to the feed's value. If the feed's value differs from the fill, the
     run raises a warning that stays until a root admin acknowledges it or puts the value back
     as a correction.
   - A **fill of a fact written once because members choose on it** (a week's poll, whose
     ranked games members pick from) is held as a correction is: the feed's differing value is
     never written and raises the same warning, and one that agrees closes the fill. The fact's
     policy row says so with a typed property (`heldOnceFilled`), never a branch on the fact,
     and its removal is offered only until a contest choosing on it has locked or been entered
     (#3898).
   - A **correction** is held. While the feed sends a different value, the run raises a warning
     that stays until a root admin removes the override (the feed's value is then written, by
     the feed's next sync where the event can still be synced, else from the feed value the
     override held, or by the feed's next write where no run can be queued for it (a
     participant's own facts, #3285); where none of these exists, removal is not offered, except
     for a fact whose row is never empty, below) or keeps it, with a reason, as a final decision recorded on the override. A kept override is
     quiet while the feed repeats the value the admin ruled on, and is flagged again if the
     feed sends a new different value. When the feed comes to agree, the override closes.
   - A **calculated** fact (`FactSource` SYSTEM: a Season slot's tier placement, from
     the event's tiering) has no feed. A value an admin sets by hand is an override
     the calculation keeps: each run decides every row against its standing override and leaves
     a held row as it is. Removing it calculates that row again (removal `RECALCULATES`); a tier
     replace that drops the held tier closes the override as released by the admin.
   - Entering the value the feed already has is refused; nothing is overridden.
   - A fact whose row is never empty, because the row is created with a value (a field row's
     status), has an **unstated value**: that creation value, named once beside the fact's
     owner and read by row creation and the fact's feed access alike. Removing a correction of
     it always leaves a definite value: the feed value it held out, else the unstated value,
     written at once (and the feed's sync queued too where it would still run). While an
     override stands, entering the value its removal would write is refused, and the way back is
     Remove, so corrections never stack (#3510).
   - Removing a fill returns the value to missing.
   - **An admin's action and the feed's write of the same subject never interleave:** both take
     the subject's lock, and the feed reads its standing overrides under that lock, in the
     transaction that writes (#3501). The lock is the feed writer's scope, named per fact in the
     fact policy table (`lockScope`): the sport event's row for every fact an event sync writes
     and for an event's own name and venue, which the league's events sync writes event by event (#3285),
     and the participant's own row for a participant's facts, which three syncs write (#3285),
     each taken by the overrides' owner (`AdminOverrideRepository.lockScope`, #3555, #3993).
     It is the first lock its unit of work takes, in the order `architecture-rules.md` §5 *What
     shares a transaction* states; the provider fetch happens before the unit opens.
   - **A write that drops a row an override holds keeps the row** (#3499, architecture ruling
     2026-12-22). Before a writer removes rows the feed (or a root admin's seats) no longer names,
     it asks the one shared function (`rowsHeldByOverrides`) which of them a standing override
     holds, in one read, and keeps those rows. The run raises the override's feed-disagrees
     warning, and the rest of the write goes on. A dropped row whose overrides are all closed
     goes, with them. A deliberate delete (the root admin's removal, an event's delete, test
     clean-up) removes the row's overrides first, as a named step. The override's key is
     `ON DELETE RESTRICT`, so a writer that forgets fails loudly instead of losing the entry.
   - **A writer that replaces rows by delete and insert writes a held row in place** (#3500).
     A row with any override on it, open, kept or closed, keeps its id: a draft bracket's reload
     matches it by the feed's game id where the write names one, else by its round and match
     number, and writes it in place, its fed kickoff decided by the override as any fed value
     is; a golf or race round's rewrite does the same for a side result. A Game a slot's
     tiebreaker names is held the same way. A held row the reload no longer names goes with its
     overrides and its slot's tiebreaker choice, as named steps before the delete. Free rows are
     still deleted and inserted, so a row's id is stable only while an override or a tiebreaker
     holds it, and each held row costs its own few statements.
5. **A tier the system works out from fed data** follows the same rule: an admin's placement
   holds for that one row, and every other row keeps following the feed.
6. **The API states each action's consequence** (what the value becomes, whether a settled slot
   settles again) and the screen confirms it before acting. The screen works nothing out. The
   contract is `service-rules.md` §4 *A root admin action answers its consequence before it
   is taken*, which holds for every root admin action, not only overrides.

In transition: the facts move onto this rule one family at a time. Until a family's slice lands
it keeps the mechanism it has today (`architecture-principles.md` §5 *In transition*, row G),
and no new one is added.

### The model, not the clock, says what happened

Whether something started, finished, is current or came before is a fact the model holds: a
status, a Season slot's `startsAt` and status, a Season's `championshipYear`, a current pointer.
A query reads that fact; it never works it out by comparing a time, however close the time looks.

- **Smell:** "last year's winner" found by an event's start date; an event treated as started
  because `SportEvent.startDate` has passed; "the current Season" taken as the one whose dates
  cover today.
- **Due reads are the one place a query compares a time.** A due read finds the rows whose time
  has come so a job can act on them (reminders to send, picks to lock, a sync to run), or bounds
  a window the read is defined by (a rate window, a since-cursor, a retention cut-off). Its port
  member (or the method, with no port) says so in a `Due:` line in its JSDoc, naming what the read
  moves or bounds: `Due: picks lock at the slot's posted start`.
- **`SportEvent.startDate` and `endDate` are computed** from the event's Season slots, so no
  `where` compares them, a due read included: read the covered Season slots' `startsAt` and
  status. The one exception is a test-data branch (an object that also says `isTestData: true`,
  or requires it through a relation filter, such as `slots: { some: { seasonSlot: { isTestData:
  true } } }`), whose slots no sync schedules.
- `npm run rules:check:due-reads` (`scripts/check-due-reads.mjs`) fails a time comparison in a
  query's `where` (followed through locals and through helper functions, in the same file or
  imported) with no `Due:` line, and any event-date comparison outside a test-data branch, at
  zero; `--list` prints every due read. A where that reaches the query as a parameter hides its
  comparisons from it, and a review holds those.

### Feed fit: right source or none, and a mismatch is raised, not bridged

A provider's feed is shaped for the provider, not for PoolMaster. When the two do not fit, the
temptation is to make the feed say what we need: read a trade from a box score, find a bracket
by polling a schedule, call a game a bowl because of its date. Each such bridge works for the
case it was written on and fails quietly on the next one. Several real defects came from this:
playoff brackets looked for by polling every few hours for a once-a-year announcement, a trade
inferred because a player's box score showed a new team, bowls and title games picked by date
window.

1. **Right source, or none.** Each fact comes from the feed endpoint that states it
   explicitly: a roster from the roster endpoint, a result from the scores endpoint, a
   transaction from a transactions endpoint. A fact is never inferred from a feed meant for
   another fact (a trade from a box score), and a once-a-year event (a bracket announcement,
   a schedule release) is never caught by polling for it.
2. **Missing data is not a puzzle.** When no feed states a fact explicitly, it is not derived
   from dates, order, names, counts or another table. The gap is raised for review as a Feed
   question (`workflow-rules.md` §1 *Name the kind of every question*), with the options. An
   entry by a root admin or a skill is one option, not the default answer; another provider,
   another endpoint, or a change to what the product offers may be the better one.
3. **A mismatch is surfaced, not bridged.** When the feed's shape does not fit the model (its
   ids, its grouping, its idea of a season or a round), the work stops at that fact and raises
   a Feed question naming the fact, what the feed sends and the options. It does not build a
   translation layer of rules that make the feed look like the model.

A plan or a ticket that needs a fact names the feed endpoint that states it, or names the gap
and its question. A reviewer rejects a diff that derives a fact a feed does not state, or that
reads it from an endpoint meant for something else, and asks for the Feed question instead.

The same holds for a feature, not only a fact. An implementer building, or a reviewer
reviewing, a feature that depends on data no source provides raises that as a Feed question
before the feature ships, rather than shipping it to run on hand-entered or empty data. A
contest scored against the spread, offered while no feed sends spreads, is the example: the
option is turned off until a source exists.

### An admin entry draws its choices from data that exists before it

When a root admin (or a skill through the admin API) enters a fact the feed does not send,
the choices offered come from data that exists independently, before the entry. They never
come from data that only the feed creates, and never from data the entry itself is meant to
create. Otherwise the list is empty exactly when the admin needs it.

- **Example:** setting a postseason's bracket seats. The seat picker lists every team of the
  Season, from the Season's team rows. It does not list the playoff event's field: the feed
  builds that field only once the event exists, and the seeds the admin is entering are what
  would tell anyone who is in it.
- **Smell:** a picker over an event's field, matches or sides to enter a fact the feed does
  not send; a choice list filtered by the very column the admin is about to fill; an admin
  route keyed by a row the feed may not have created yet.
- **Instead:** key the route and the list by the scope that owns the fact (the Season, the
  league) and list from its definitive rows. If those rows are not filled in time, that is a
  timing question about when they are filled (`workflow-rules.md` §1 *Name the kind of every
  question*), not a reason to list from something else.

### Provider keys live only in ProviderMapping tables

Every id or code a data provider uses (its league code, season id, event id, game id,
participant id, position code, round or tournament code) is stored in a table whose name ends
in `…ProviderMapping`, one row per provider per thing, and in no other column. A row of ours
never carries `externalId`, `providerRef`, `providerId` + `externalId` or a list of external
ids; the mapping points at it.

- **Why one place.** A provider key on the row ties the row to one provider, so a second
  provider or a provider switch needs new columns, and the key gets read as if it meant
  something (it is opaque, *Never build or parse an id string*). In a mapping table a switch
  is new rows, and the same row of ours keeps its identity.
- **Mappings are inclusion only.** A mapping row names each provider value we sync, and
  anything else is not synced. A value the feed sends that matches no row creates nothing
  and raises **one `INFO` finding per league and value**, deduplicated across runs and games,
  so a new format or a renamed tournament is seen once and is never synced by default.
  Resolving it is adding a mapping row; **waiving** it records that the value is known and
  deliberately excluded, and silences it. Two mapping rows matching one value is an `ERROR`,
  since the sync cannot choose between them.
- **The provider's own words** (its status codes, its webhook event names) are parsed in its
  adapter as data (*What stays in code*). An unknown word about a thing we do sync (a status
  code on a synced Game) is not an inclusion question, since that thing cannot be set
  correctly: it raises a `WARNING` when the run can continue and an `ERROR` when it cannot,
  deduplicated per league and value the same way, and it cannot be waived.
- **Smell:** a column named `externalId`, `…Ref`, `providerEventId` or `providerId` +
  `externalId` on a table that is not a `…ProviderMapping`; an id prefix that says which
  provider an id came from; a provider code in a constant or a `Record`; a sync that falls
  back to a default when a provider value is unknown.
- **Each key field says where the key comes from**, in its `Source:` line (§9 *Every model
  and field says where its facts come from*): `MIGRATION` for a key set with the definition it
  maps (a league's provider league, a position's code, a slot's season type and place), `FEED`
  for one the sync records as it reads (an event's id, a Game's, a player's), `ADMIN` for one a
  root admin confirms (a slot's game the feed names no place for). A mapping table's model is
  `Definitive for: none, a provider mapping of <Model>`.
- *Status:* every provider key lives in a mapping table (the league model redesign, #1917,
  moved the last ones: `SportEvent`'s in #2004, a Game's into
  `SportEventRoundMatchGameProviderMapping`). The stated exceptions are `Provider` and
  `ProviderLeague`, which are the provider's own lists, and `ProviderSyncFinding.providerValue`,
  which is what the feed sent that nothing maps.

### Proper names are data, generic words are strings

A proper name (a team's, a player's, a tournament's, a slot's own label such as Super Bowl
or The Masters) is a fact about one real thing, so it is a `name` column on that thing's row,
set by the feed or a migration, and it is never translated. A generic word (Week, Round,
Semifinal, Final, Tie, Lives, a status label) is the same for every row of its kind, so it is
a display string keyed by the code it labels, held in the web app's display strings and never
stored on a row.

- **A row stores a name only when it has its own.** A slot definition has an optional `name`
  for a league's own label; a slot without one shows the word for its kind ("Week 14",
  "Semifinal") from the display strings. Code never copies a generic word into a `name`
  column to have something to show, and never builds a proper name from generic words.
- **Generic words come from one place**, keyed by enum code, and a sport's own word for a
  role is a display string keyed by sport code and role, not a column per sport (read through
  the typed `sportWord(sport, role)` helper). The display strings' home is
  `packages/shared/display-strings` (#1956, `rules/ux-rules.md` §16).
- **A column that held display text and becomes a key holds an enum code**, mapped to a typed
  display-string key, never a free key string a reader builds or parses.
- **Smell:** a `label`, `displayName` or `roundNames` column holding words every league
  shares; an array of round labels per league; a `name` filled with "Week 1".."Week 18";
  a proper name hard-coded in a constant or a component.

### Per-league facts are model rows, not code tables

How many rounds a league plays, what each is called, how long a series is, which phases are
synced, when its season rolls over, how many teams are seeded, where its regions are: these
are properties of a league or season, so they are columns or rows on the league, season,
phase or slot definitions (`rules/domain-model-concepts.md`). They are never a constant, a
`Record<League, …>`, a `switch` on a league or a mapping file per league.

- **Smell:** a constant or `Record` keyed by a league, sport or provider league code that
  holds numbers, names, months or dates; one mapping file per league whose functions differ
  only in their constants; a helper that takes a league and returns a number; a date window
  ("between January and March") used to find one league's event; the same adapter function
  copied per league with different literals.
- **Instead:** add the property to the definition it describes and set it by migration
  (`rules/architecture-rules.md` §6 *Reference data goes in a migration*); the shared code
  reads it. The words for keys and codes live in the display-string module, keyed by the code
  (`rules/ux-rules.md` §16 *Display Strings*); proper names are name columns on the model.
- This is the data half of `rules/workflow-rules.md` §1 *One global solution, never one
  sport's*: a league's difference is data any league can carry, never a path one league takes.
  It replaces the sport registry (`rules/architecture-rules.md` §4 *Sport extension*, where
  the registry is frozen and shrinking): what one sport, league or season owns is in the
  model.

### One computation per fact

A derived fact — the current season, whether an event is over, which round is the final,
whether an event is a week of games or a bracket, how many events a contest may cover, which
events can take a contest, whether tiers are locked — is worked out in **one** place. Either
it is stored (set by the code that owns it, such as the sync) or it is computed by one
shared function, and every consumer reads that.

- **One home for the fact, not one read for every caller.** Reading a fact from its owner means
  calling the owner's function for your question, never the widest read that contains it
  (`architecture-rules.md` §5 *Every data call says what it is for*).
- **The web app never re-derives what the API knows.** When a screen needs a fact the
  server decides, the API returns it as a field; the screen does not mirror the server's
  rule. Two copies of a rule disagree sooner or later, and the screen then offers what the
  server refuses (`rules/react-ui-rules.md` §3 *API Integration Rules*).
- **A rule both sides must run lives in `packages/shared`** beside the type it describes
  (status predicates beside the status enum), and both import it. It holds behaviour, not
  domain values: a limit, range or default it would carry is model or config data
  (*The web app holds no domain values*, below).
- **The data provider is the source of truth.** A fact the feed supplies (scores, totals,
  finishing positions and ties, a game's or competitor's status, the cut) is stored as the
  feed gives it, by the sync, and never recomputed from other columns. We compute a fact
  only when the feed does not supply it (composite scores, ratings, standings for a scoring
  family the feed does not rank), and then in one function per fact. Deriving our own value
  beside the feed's makes two answers that drift.
- **A final value is worked out once, saved by its owner, and read from there.** "Stored, or
  computed by one shared function" above is the choice while the thing is still open: a live
  board, an open cup's standings and an open championship year are worked out on read, by the
  one function. Once the owner makes it final (a slot or contest settles, a cup is crowned, a
  championship year closes) the choice is gone. The owner's one writer saves every value its
  screens, emails and later readers show of it, in the same write that makes it final, and from
  then on every reader reads the saved rows. Nobody works a final value out again from picks,
  finishes, games, scores or any other detailed or raw row, and calling the shared function
  again is still working it out again: a correction made later would change a result people
  were already shown, and every open of the page pays for the whole sum.
  - **Save all of what is shown, not the headline.** A close that saves the place and the
    points while the page beside them still tallies medals from the finishes has saved part of
    the answer, and the detail read stays. The plan lists each value the final screens show
    and its saved home; one with no home is a Model question before the build. No reader fills
    a missing saved value on its way past: an unsaved value on a final thing is a defect in the
    writer, never a reason to work it out once more.
  - **Final is the owner's stored status.** A thing is final when its owner's writer has
    stored that it is (a contest `COMPLETED`, a cup `CROWNED`, a league's championship year
    closed by the year-end write, which saves its values in that same write), never by a date
    or a count a reader works out. A read chooses the saved rows or the live function by that
    stored fact, in one place.
  - **A saved value changes only through its owner's writer**, run again on purpose (a
    Re-settle of the slot rewrites everything that slot saved, together). Never by a reader.
  - **What a final thing does not own is not copied into it.** An entry owns its pick's result
    and points, never the game's score, odds or spread: those are read from the event by the
    one who needs to show them (`domain-model-concepts.md` §4 *settle*, and *Not in the model*:
    "History reads only what settlement saved").
  - **A value built from saved rows is not a break.** League records and perpetual trophies are
    worked out on read from closed years' saved rows (Derek, 2026-12-26); they read nothing
    in-season.
- **Smell:** a read of a settled contest, a crowned cup or a closed year that loads picks,
  finishes, games or scores; a "frozen" value overlaid on a freshly computed row; a comment
  saying "still read from" beside a saved table;
  `new Date().getFullYear()` or a year worked out from today's date; a set of
  statuses spelt inline (`[FINAL, CANCELLED].includes(…)`); a function whose body matches
  another's under a different name; a web helper that restates a server check; a comment
  saying "keep in sync with …"; a total, position, tie marker or score-to-par computed from
  stored rows when the feed sent it.
- This is `rules/architecture-rules.md` §4 *Service Topology* ("one code path per piece of
  business logic") applied to facts and across the backend/web boundary. On the web side the
  screen renders the API's answer without sorting, grouping, filtering, counting or deriving
  from it; the user's own sort and filter in `DataGrid` is the one exception
  (`rules/react-ui-rules.md` §3 *The web never reworks an API answer*).

### The web app holds no domain values

`clients/poolmaster` contains no domain value of any kind (Derek, 2026-11-23: "Nothing should
ever be hardcoded in the webapp code"). No option list, range, limit, default, threshold,
penalty or scoring number is written in web code, nor imported into it from a shared
constant: every such value is model or configuration data that the API returns, and the
screen renders what it is sent.

- **What the web app may own:** display strings, through the display-strings module
  (`rules/ux-rules.md` §16 *Display Strings*), and pure layout constants (spacing,
  breakpoints, column widths, animation timings) that mean nothing about the domain.
- **Calibration.** Every value of a shared enum, read from the enum in its declared order
  (a grid filter of every status), is the model, not a copy of it; a hand-written subset or
  range of it is a finding. A display cap (how many rows before "and N more") is layout. A
  shared schema's shape is fine for the web to use, but its numeric bounds come from the
  API.
- **Why it is absolute:** a value in the screen is a second copy of a rule the server holds
  or should hold. It is invisible to the model, cannot differ by league or contest, and
  drifts; the screen then offers what the server refuses or shows a number the scoring never
  used.
- **Smell:** an array of choices (`WINNING_SCORE_OPTIONS`, a +10 to -30 range), a numeric
  literal that is a rule (`'80'` for an unplayed round, a maximum entries count, a default
  roster size), a `min`/`max` on an input that the API did not send, a map from a code to a
  number, a default picked in a form because the API sent none.
- **Instead:** the value lives where it belongs in the model (a contest's scoring or setup
  settings, a definition row, a platform profile) and the read that the screen already makes
  returns it (`rules/react-ui-rules.md` §3 *API Integration Rules*). When no API field carries
  it yet, adding that field is part of the slice; a web constant "for now" is not.
- *Status:* existing values of this kind move to model or config data with the league model
  redesign (#1917): the web's golf winning-score tiebreaker options (the unplayed-round `'80'`
  became the contest setting `unplayedRoundToPar`, read off the leaderboard, in #2008),
  the limit and default constants in `packages/shared/domain` and `packages/shared/dto`
  (events per contest type, survivor lives, roster, squares and tier-profile maximums, the
  game-picks tiebreaker, rounds par, auto-release days and stat value bounds) and the numeric
  bounds in their Zod schemas. The web app no longer imports any of them (#3162). A change
  that touches one moves it to an API field, and no new constant is added.
- *Enforced:* the web app imports only the contract: the generated SDK and its types, the
  enums and their order lists, and the display strings (`architecture-principles.md` principle
  4). The contract is its own package, `packages/contract` (`@poolmaster/contract`, #3162; what
  it may hold is `architecture-rules.md` §5 *The contract package*). The web depends on it
  alone: lint refuses any other workspace import, by package name or by a relative path into
  another package. Three lint rules hold the same line on the web's own code:
  `poolmaster/no-enum-string-literals` (a contract enum value compared, used as a `case` label
  or written as a literal type), `poolmaster/no-dto-shaped-local-types` (a local type copying
  a generated one under another name) and `poolmaster/no-local-enums` (an enum of the web
  app's own).

### A fixed set of facts is a definition, read through a port

Some facts change only with a deployment: what a contest type is, what a scoring family
stores, which group a plan feature belongs to. They were kept as separate lists keyed by an
enum, one fact per list, spread over many files, with nothing naming them as one thing. **All
code-only data that is part of PoolMaster's logic is part of the domain model** (owner
2026-12-31): it has a named type, a port, and an adapter that loads it from a code package
instead of a database table.

- **What it covers.** A closed set the product defines, whose members and facts are fixed
  between deployments and changed by PR: a contest type, a scoring family, a plan feature, a
  background job type, a finding kind, a slot kind, a pricing profile.
- **Prefer a property on what already exists** (owner 2026-12-31). A value that belongs to one
  thing is a named value on that thing's existing domain object, in its domain file, with no
  port and no adapter. A value that is one of a list goes on that list's definition as a field.
  A definition is for a set with members; no new type is made for a lone value, and no new set
  is made where an existing definition's members already cover it.
- **The object.** One named domain type per set, `<Thing>Definition`, with a `code` (the enum
  value), a required `description` for agents and root admins (§10 *Full-path names*, **A
  profile or definition row describes itself**) and one typed field per fact. It holds no words
  a member reads: display strings stay keyed by the enum (§2 *Every enum value has its words in
  the display-string module*). A definition points at another by its code, typed by that enum,
  never by copying the other's facts.
- **The code package.** The definitions are one `as const satisfies Record<Enum, Definition>`
  in `packages/shared/domain/static-data/<thing>-definition.ts`, so the compiler proves every
  member has every fact. The list is not exported from the domain index. The package's README
  and the comment on the static adapter say what belongs there (facts fixed between
  deployments), what does not (anything that can change while the app runs, or a fact about
  one row), and how to add or change an entry; each list's file and each port carries a
  purpose comment. Only the composition root imports a list's value, to hand it to the static
  adapter; everything else may only `import type` it (a compile-time type reads the list's
  type with `typeof`).
- **The port and the adapter.** One generic read-only port, `DefinitionReader<Code,
  Definition>`, with two questions: the definition of one code, and every definition in the
  enum's declared order. Each set names its alias (`ContestTypeDefinitionReader`), so a service
  says what it depends on. One generic static adapter (`staticDefinitionReader`; `Static…`
  names where it loads from, as `Prisma…` does) builds a reader from any list it is handed;
  the composition root builds each reader once (`architecture-principles.md` §4 *The target
  shape*).
  There is no adapter class per set.
- **Who hands the definition over.** A pure domain function takes the definition, never the
  code and never the reader. Where shared domain functions read a set's facts off a holder (a
  contest's type, read in dozens of places), the adapter that builds the holder attaches the
  definition (`contest.typeDefinition`): in the domain mapper only, by reference, never written
  to a table, a job payload or a kept answer, which hold the code. A DTO mapper picks fields by
  name and never spreads it. Where a single service needs it, the holder carries the code and
  that service asks the reader. Test builders attach it through the same static reader, so no
  test writes a definition by hand.
- **A link to a definition is a first-class relationship.** Nothing outside the adapter can
  tell where a definition is stored. The API names it by its code like any reference, with a
  named read for the choices and an ordinary typed refusal for an unknown code; the screen that
  chooses one is an ordinary select, its words from display strings keyed by the code.
- **Data or code.** A value that is data (a yes or no, a number, another enum, a list of them)
  is a fact and goes on the definition. A value that is code (a module, an engine, a handler, a
  function) is behaviour, and lives in one registry per behaviour: an exhaustive `Record` whose
  values are code. An `if` or `switch` on the enum that produces data is a fact written as a
  branch, and is refused in review. Beyond that the enum stays only as the definition's code
  and the tag of a typed union.
- **When it is a table instead.** Three tests and no more: a fact changes without a deployment
  (an admin edits it, or a feed or a user writes it); a database query must filter, sort or
  join on one of its facts (the code alone is an enum column and needs no table); or the set is
  open, with rows nobody listed in code. A set that comes to meet one gets a table as a second
  adapter of the same port, and no caller changes.
- **Static data already in tables stays there.** Sports, sport leagues, competitions, slots,
  positions, contest templates, cup definitions and platform profiles each meet a test for a
  table. A table whose runtime editing the owner removes may move to a definition in the ticket
  that is already changing it. Nothing is moved for its own sake.
- **Per-league facts are untouched.** A fact about one sport, league or season is a model row
  or column (*Per-league facts are model rows, not code tables*, above); a definition never
  holds one.
- **The API.** A definition a screen or an agent needs is returned by a named read from the
  same object, and the web holds none of its facts (*The web app holds no domain values*,
  above). A set nothing reads over HTTP gets no route.
- **In the model, in another form.** These are part of the domain model and are not entries
  in a definition list. Each has its own rule and its own home, and none is read through a
  port:
  - A lifecycle status's transition table (`X_STATUS_MOVES`) and the predicates beside the
    status enum. The table is the state machine: the move type is derived from it and one move
    method reads it (`architecture-rules.md` §5; *One computation per fact*, above). This
    covers the status owner's move table and predicates in the owner's file only: a list keyed
    by a status that holds any other fact about it, anywhere else, is a fact and goes to its
    owner.
  - An enum and its declared order (§2 *Every enum declares its order*), kept in the contract
    package so the web can import them. The order is the order of the
    set, not a fact on one member, and `allDefinitions()` answers in it.
  - A registry that picks code (**Data or code**, above). It is behaviour, owned by the
    module whose behaviour it picks.
  - A runtime setting's default value. It is part of its settings group's definition
    (`architecture-rules.md` §6 *Runtime settings live in the database, not in env*), used
    until a root admin saves the group.
  - A domain rule's own number, keyed by nothing (a time window, a limit). Its home is the
    object it belongs to (**Prefer a property on what already exists**, above), or a platform
    setting if the owner asks for it to change without a deployment.
    A fact about one league or season is a column (*Per-league facts*, above).
- **What is outside the domain model.** This is the whole list (`architecture-principles.md`
  §2). Anything else is in the model.
  - Display strings: the words a person reads, keyed by the model's enums and codes (§2
    *Every enum value has its words in the display-string module*). Words are not facts.
  - The contract's transport shape: which DTO or payload shape goes with an enum value. It
    says how an answer travels, never what is true.
  - Of an error code, only two things: the HTTP status of each *kind* of answer, which is how
    an answer travels and is one table in the API's error handler, and the shape of a code's
    `details`, which is the contract's transport shape above. What a code *is* (its meaning,
    its kind, whether the same request can succeed if sent again) is in the model:
    `ApiErrorDefinition`, one per code, read through `ApiErrorDefinitionReader` (#4434;
    `service-rules.md` §7 *Error Handling*). No other list, `Record` or `switch` is keyed by
    an error code, and nothing but the error handler names an HTTP error status.
  - A provider's own vocabulary inside its adapter (a wire code, a status word). The adapter
    turns it into the model's values at the edge, and nothing past the adapter sees it (*What
    stays in code*, below).
  - The web app's own structure and look: pure layout (a column width, a breakpoint), the
    page registry, menus and theme tokens. Whether an item is offered to this viewer is a fact
    the API sends.
  - Pictures and email layout. The files and the HTML are presentation, keyed by code as
    display strings are; which email is sent, to whom and when is in the model.
  - What a route requires. The route states the permission it needs; the permission rule
    itself is in the model.
  - System tuning: thread counts, connection pools, batch sizes, timeouts, how often a job
    looks for work, and resiliency settings such as retries. The domain model is events,
    participants, matches, contests, entries and trophies, and leagues, squads and members;
    these values are hosting, scaling and tuning, which is environment specific (owner
    2026-12-31). **The test:** a number is a rule of the product if the product would state it
    to a person (How to Play, a plan's terms, an email's promise, a refusal that tells them the
    limit). It is system tuning if it exists to protect capacity or security and the person is
    only ever told to try again later. So a limit on requests per minute is tuning, and a send
    limit per day that the product states is a domain rule's number.
    A number that decides when an admin or a member is told something, or when something
    happens to their contest, is also a rule of the product, stated or not (how long a cup
    waits before it is reported uncrowned).
    Where these values live: `architecture-rules.md` §5 *System tuning and credentials*.
  - Logging and operations vocabulary: log event names, metric names, alarm thresholds.
  - Deployment configuration: values that differ by environment (an address, a secret, a pool
    size, a cache lifetime). Where it lives, with system tuning and credentials, is
    `architecture-rules.md` §5 *System tuning and credentials*. A number that is the same in every environment and changes what
    the product does is a domain rule's number or a platform setting, never an environment
    variable. A schedule a root admin can change is a runtime setting; one that is fixed is
    on its job type's definition.
  - Test code: fixtures, builders and fakes.
- **Smell:** a `Record`, `Map`, `switch` or helper keyed by a product enum that returns a yes or
  no, a number or another enum; a second list keyed by an enum that already has a definition; a
  value import of a `static-data/` list outside the composition root.
- **Held by** the compiler, which proves every member has every fact, and review, which
  checks who imports a list's value: the package's export map lets any backend module reach
  `static-data/`. It adds no lint rule, check script or start-up check; where the existing
  import boundary rule lists restricted paths, `static-data/` joins that list.

### What stays in code

Parsing a provider's wire format inside its adapter (a golf score's `CUT`, `WD`, `DQ`, a
hole-by-hole string) is behaviour, and stays code. So does a scoring family's computation.
So does a registry that picks code by an enum (*A fixed set of facts is a definition, read
through a port*, **Data or code**).
The test is: **would a new league, season or sport need this code edited to work?** If yes,
the fact is in the wrong place.

### Finding one is a ticket, not a footnote

A reviewer or a scan that finds one of these names the model home it belongs in. Moving it
in the same slice is preferred when the slice already touches that fact; otherwise it is a
tracked issue linked from the PR, and the slice does not add a second copy (§15 *Residue*).
