# Static data

Domain data that lives in code instead of a database table. Each file here is one fixed list of
**definitions**: what each member of a product-defined set (a contest type, a scoring family, a
pricing profile) *is*. It is part of the domain model like any table: it has a named type, a port
and an adapter. The only difference is where the adapter loads it from.

The rule is `rules/domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition,
read through a port*. This page is the short version for whoever opens the folder.

## What belongs here

A fact that is true of a member of a **closed set the product defines**, and that changes only
with a deployment, by PR:

- what a contest type's format, board and entry method are (`contest-type-definition.ts`);
- how each pricing profile prices a field (`pricing-profile-definition.ts`);
- what a background job type is about, and whether its failure for good needs a root admin
  (`background-job-type-definition.ts`);
- which job types a schedule (the sync tick, a timed sweep) queues, so a type its schedule runs
  again can name it (`job-schedule-definition.ts`);
- what results a scoring family stores, and whether its feed states places
  (`scoring-family-definition.ts`);
- what actions a sync finding kind offers and which groups of kinds it is in
  (`provider-sync-finding-kind-definition.ts`), and what each of those actions changes
  (`provider-sync-finding-action-definition.ts`);
- whether a sync's change row counts as one it failed to do (`sync-write-disposition-definition.ts`);
- what an error code means, what kind of answer it is and whether the same request can succeed
  if sent again (`api-error-definition.ts`);
- what a system email's category, plan feature and scope are, and the facts one email has of its
  own: how long before a start it goes, how long its link works (`email-template-definition.ts`);
- a yes or no, a number, another enum's value, or a list of them, about one member of the set.

## What does not belong here

- **Anything that can change while the app runs.** If a root admin, a commissioner, a feed or a
  user can change it, it is a table row.
- **A fact about one row.** A fact about one sport, sport league, season, template, contest or
  league is a column on that row, never an entry here.
- **A set that is open**, with members nobody listed in code, or one a database query must
  filter, sort or join on by a fact. Those are tables (the code alone as an enum column is fine).
- **Words a member reads.** Display strings are keyed by the enum in the contract.
  A definition's `description` is English for agents and root admins.
- **Behaviour.** An engine, a handler or a module chosen by an enum is code, and lives in one
  registry per behaviour beside that code.
- A status's move table, an enum's declared order, or a single number that belongs to one thing
  (a named value on that thing's domain object, beside the rule that uses it). They are part of
  the domain model in another form: see **In the model, in another form** in the rule.
- The HTTP status of a kind of error answer. That is how an answer travels: one table in the
  API's error handler, keyed by the kind. The *kind* of an error code is a fact, and is here.

## The shape of a set

| Piece | Where | Example |
|---|---|---|
| The definition type, one field per fact, with `code` and `description` | `packages/shared/domain/<thing>-definition.ts`, exported from the domain index | `ContestTypeDefinition` |
| The list, one `as const satisfies Record<Enum, Definition>` | `packages/shared/domain/static-data/<thing>-definition.ts`, **not** exported from the domain index | `CONTEST_TYPE_DEFINITIONS` |
| The port alias on the one generic port | `packages/shared/db/definition-ports.ts` | `ContestTypeDefinitionReader = DefinitionReader<ContestType, ContestTypeDefinition>` |
| The adapter: one line at the composition root, on the one generic static adapter | `packages/core-api/src/composition/definitions.ts` | `staticDefinitionReader(CONTEST_TYPE_DEFINITIONS, ContestTypeOrder)` |

There is no adapter class per set, and no second list beside a definition.

## How code reads a definition

- **Something that has one carries it.** The adapter that builds a domain object with a type
  attaches the definition (`contest.typeDefinition`), and a domain function takes
  `Pick<Contest, 'typeDefinition'>` or the definition itself. Never the bare code, never the
  reader.
- **Code that holds only a code** (a request before the thing exists, a list of every member)
  asks the reader in its service: `definitionOf(code)` or `allDefinitions()`.
- **Nobody imports a list's value** except the composition root. Anything else may
  `import type` it, to derive a compile-time type with `typeof`.
- A definition is never written to a table, a job payload or a kept answer, which hold the code,
  and a DTO mapper picks its fields by name.
- Tests get definitions from the same reader the app builds; no test writes one by hand.

## How to add or change an entry

- **A new member of a set:** add it to the enum. The compiler then refuses the list until the
  member has an entry with every fact.
- **A new fact:** add the field to the definition type. The compiler then refuses the list until
  every entry has it. Delete the `Record`, `switch` or helper that held the fact in the same PR.
- **A changed value:** edit the entry. It ships with the deployment.
- **A new set:** the four pieces in the table above, and nothing else.
- No migration in any of these.

## When a set stops belonging here

When a fact must change without a deployment, a database query must filter, sort or join on a
fact, or the set becomes open. The set then gets a table and a second adapter of the same port,
and no caller changes.
