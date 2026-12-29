---
name: add-endpoint
description: Adding or changing a backend API endpoint — the DTO → mapper → route → OpenAPI → SDK chain, in order, with the gate that catches each step being skipped. Use for any work that adds, changes, or removes a Fastify route in packages/core-api.
user-invocable: true
allowed-tools: [Read, Grep, Glob, Edit, Write, Bash]
---

# Adding or changing an endpoint

This is a **sequence**, not a checklist to satisfy in any order. Each step produces the
input the next one needs, and the common failure is doing step 3 first and back-filling.

The rules this routes to are authoritative. This file exists to say *what order* and
*what breaks if you skip*.

## First, which kind of answer is it?

Settle this before the DTO, because it decides the name, the schema and what the read may load
(`rules/architecture-rules.md` §2 *A list answers summaries; an id answers the detail*):

- **A list of a thing**: `listFoos`, `FooSummaryDto` rows, one list to the envelope.
- **One thing by id**: `getFoo`, `FooDetailDto`, extending the Summary.
- **A thing with one shape**: `FooDto` for both.
- **A screen's question** (a board, a pick room, a menu): `get<Screen>`, never named Summary or
  Detail.

Then list what the list's read loads beyond the row and its 1:1 names. Each child join needs its
reason in the ticket. A total, a grandchild or a second branch needs the owner's decision in the
ticket; if it is not there, stop and ask, and build the click meanwhile. The count of a list is
not one to ask for: the page that lists the rows prints it, and no route returns it
(`rules/architecture-rules.md` §5 *Every data call says what it is for*).

A read that an open page repeats answers when to ask again, worked out for each request and never
cached (`rules/architecture-rules.md` §2 *The server says when to check again*).

## The chain

1. **DTO** — define or update the Zod schema in `packages/shared/dto/`, and `registerSchema()` it.
   An entity's list and detail schemas use the schema builders (`summarySchema`, `detailSchema`,
   `oneShapeSchema`, `listResponse` in `packages/shared/dto/summary-detail.ts`), not a bare
   `z.object`; a builder registers the schema itself, so there is no `registerSchema` line for it.
2. **Mapper** — map domain/service results to that DTO in
   `packages/core-api/src/mappers/<module>.mapper.ts`. The Detail mapper calls the Summary mapper.
3. **Route** — in a new route file, use the typed route declaration (`typedRoutes(fastify)` from
   `packages/core-api/src/core/typed-routes.ts`), whose `list…` routes take only
   `listResponseRef(<envelope built by listResponse>)` as their 200; an existing module moves onto it as a whole,
   never one route at a time. Review holds this while the older form still compiles
   (`rules/architecture-rules.md` §2 *A list answers summaries; an id answers the detail*).
   `schemaRef()` to the registered component in the Fastify route schema, with `tags`, `summary`,
   `operationId`, request schema, and a `response` schema **for every status the handler
   actually returns**. The `description` has its labelled lines: `Purpose:`, `Returns:`, and
   `Detail:`, `Don't use for:` and `Loads:` where they apply (`rules/service-rules.md` §4
   *Contract Documentation Requirement*).
4. **Rebuild the contract output** — `npm run api:refresh`, then `npm run api:validate`. The
   output is built, never committed, so there is nothing to add to the commit
   (`rules/architecture-rules.md` §2 *Contract Output Is Built, Never Committed*).
5. **Contract-verification case** — a `.safeParse()` assertion against the live response, in a
   contract-verification suite or a functional journey that already holds it
   (`rules/testing-rules.md` §4 *Contract Verification Gate*). `rules:check:contract-verification`
   fails a response schema no test checks.
6. **Scaling case, for a GET that answers with a list** — an `expectConstantQueries` case that
   reads the route with 2 child rows and with 20 and expects the same SQL statement count
   (`rules/testing-rules.md` §9B *Query Scaling Tests*). `rules:check:query-scaling` fails a list
   route with none.

Full detail: `rules/service-rules.md` §4 *DTOs, Mappers, and OpenAPI*, including the
Contract Documentation Checklist you run before calling the work done.

## Where this goes wrong

- **Answering a list with the by-id shape because it exists.** The list then loads every row's
  children to fill it. Write the Summary, and give the list its own read that stops at the row.
- **Adding a field to a Summary for one page.** Check first whether a click would do. A field
  filled for one caller makes it optional, which a Summary refuses.
- **Shaping the response in the handler.** Every route module needs a mapper file. Inline
  `.map()` in a handler is not a substitute, and "small", "admin-only" or "read-only" are
  not exemptions — the closed exemption list is `config` and `health`, and it is closed.
  Creating the mapper is part of the slice, not deferred cleanup.
- **Reusing a shared DTO and shaping locally anyway.** Reuse of the DTO does not license
  handler-level assembly. If no suitable mapper exists, extracting one is part of the slice.
- **Documenting the contract badly and expecting the frontend to read your source.** The
  generated SDK and OpenAPI descriptions are the frontend's spec. If a frontend question
  exposes a documentation gap, the fix is in the contract source — route summary,
  description, tags, DTO field and enum descriptions — not an answer in chat.
- **Leaving a deliberate choice out of the contract.** A route kept with no screen declares
  `noScreen` beside its `access`, and never writes the sentence by hand; one that answers a
  certain way because the owner decided it says so in its `description`. The next scan then
  does not report it as dead or wrong (`rules/workflow-rules.md` §1 *Decisions
  are written once, where the thing lives, and logged*).
- **Committing generated artifacts.** `packages/contract/generated/` is ignored by git and
  built from the routes. A pull request's contract change is its route schema and DTO diff.

## Error responses

Error envelope shape and codes are in `rules/service-rules.md` §7 *Error Handling*. Typed error classes are
§7 *Typed Error Class Discipline* — and that discipline is currently clean in
`packages/core-api`, so a new plain-object throw would be the first.

## Before you call it done

`rules/testing-rules.md` §3 *Required Local Quality Gates* defines the gate set;
`rules/workflow-rules.md` §3 *Required Local Validation Before Push* says it is not optional. Contract verification, unit, repository and route integration, and FAPI are **separate layers
with distinct goals** — a FAPI test is not a substitute for a unit test of the same logic.
