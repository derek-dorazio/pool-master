---
paths:
  - "packages/**/src/**"
  - "packages/shared/**/*.ts"
  - "clients/poolmaster/src/**"
---

# Production source — the Non-Negotiables

You are editing application code. These hold for every change here; each line cites its one
canonical statement, which wins if this summary ever disagrees.

- **No mock, fake, sample or fallback data, and no test-mode branches.** Missing data is a
  typed error or an honest empty state. `rules/architecture-rules.md` §3 *No Mock Data in
  Application Code*; `rules/testing-rules.md` §1B *Forbidden Application-Code Patterns*.
- **Never change production code to make a test pass.** Fix the defect, fix the test, or
  move the test to a layer that can exercise the behaviour. `rules/testing-rules.md` §1B.
- **Respect the layer you are in.** Domain imports nothing; services never see HTTP;
  adapters are the only place that knows a Prisma row; an entity has a Summary and a
  Detail or one plain DTO, with no viewer context on it. `rules/architecture-rules.md` §5 *Project Structure and Layer Boundaries*.
- **One code path per piece of business logic**, however many callers reach it.
  `rules/architecture-rules.md` §4 *Service Topology*.
- **Facts live in the model; code reads them.** No matching on names, no building or
  parsing id strings, no picking by array position, no per-league constant tables, and no
  second computation of a fact the API or a shared helper already gives; and no domain value
  in the web app (option list, range, limit, default, threshold, penalty, scoring number),
  which reads them from the API.
  `rules/domain-model-conventions-rules.md` §17 *Rules Live In The Model, Not In Code*.
- **Follow-up work is a domain event handler.** A write that sets off work beyond itself
  collects its jobs from `DOMAIN_EVENT_HANDLERS` and writes them in its own transaction; a
  handler only collects jobs. `rules/architecture-rules.md` §4 *Follow-up work is a domain
  event handler*.
- **A contract change moves its consumers in the same slice** — DTO, mapper, route schema and
  the callers of the SDK move together. The OpenAPI spec and the SDK are built from the routes,
  never committed. `rules/architecture-rules.md`
  §2 *Contract-First API Architecture*; the `add-endpoint` skill sequences it.
