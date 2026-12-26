---
paths:
  - "packages/core-api/src/adapters/**"
  - "packages/shared/db/*ports.ts"
  - "packages/core-api/src/modules/**"
---

# Data access — reads, writes and their checks

You are editing a repository adapter, a port, or a service or job that reads and writes through
them. The full list, each rule beside the check that holds it, is `rules/data-access-rules.md`
§1 *The rules and their checks*; each line here cites its one canonical statement, which wins if
this summary ever disagrees.

- **Every data call states its purpose and, where another call could be confused with it, a
  `Don't use for:` line. Call the one meant for your need and use everything it returns; never
  widen a call for a second caller; a replaced catch-all is deleted with its last caller.** A
  review blocks on either. `rules/architecture-rules.md` §5 *Every data call says what it is
  for*.
- **One method per question, at most two optional selectors, no fork inside a where-builder
  helper, no value that may be undefined in a `where`, `findUnique` for a unique key.**
  `rules/architecture-rules.md` §5 *One function per question*.
- **A forked query lists its `Cases:` and a repository test names each; every case, route query
  parameter, job payload case and public method has a production caller.**
  `rules/testing-rules.md` §9C *Every Query Runs In A Repository Test*.
- **A query compares a time only in a read whose JSDoc carries a `Due:` line, and never compares
  `SportEvent.startDate` or `endDate`.** `rules/domain-model-conventions-rules.md` §17 *The model,
  not the clock, says what happened*.
- **Writes are named per change, a status moves only from the status its `where` names, and a
  filtered write has a `[leaves-others]` test.** `rules/architecture-rules.md` §5 *One function
  per question*; `rules/testing-rules.md` §9C *A filtered write leaves other rows alone.*
- **Every write route and job is one unit of work, and nothing leaves the process inside it.**
  `rules/architecture-rules.md` §5 *What shares a transaction*.
- **Prisma stays in the adapters.** `rules/architecture-rules.md` §5 *The service, layer by
  layer*.
