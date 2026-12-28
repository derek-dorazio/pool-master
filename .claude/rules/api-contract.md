---
paths:
  - "packages/shared/dto/**"
  - "packages/core-api/src/**/routes.ts"
---

# API contract — lists and details

You are editing a DTO or a route. Each line cites its one canonical statement, which wins if this
summary ever disagrees.

- **A list route (`listFoos`) answers `FooSummaryDto` rows, one list to an envelope; a by-id route
  (`getFoo`) answers `FooDetailDto`, which extends the Summary.** A thing with one shape keeps
  `FooDto`. No `include` or `expand` parameter.
- **A Summary holds the row's own fields and the names of what it points at**: no child list, no
  optional field, no count. A child join needs a written reason. An aggregate, a grandchild or a
  second branch needs the repo owner's decision before it is built. Try a click first, then a value
  saved on the row. A list's count is printed by the page that lists it, never sent.
  Both: `rules/architecture-rules.md` §2 *A list answers summaries; an id answers the detail*.
- **A description has its labelled lines** (`Purpose:`, `Returns:`, `Detail:`, `Don't use for:`,
  `Loads:`), and no field says "present only on".
  `rules/service-rules.md` §4 *Contract Documentation Requirement*.
