# Architecture Decision Records (ADRs)

An ADR captures a single durable decision that outlasts any individual feature slice — cross-cutting architectural or workflow choices that future contributors and agents need to understand the "why" behind.

ADRs are one of three durable documentation layers:

- **Code comments at the implementation site** — *why is this code like this?* Hidden constraints, non-obvious invariants, mechanisms that would surprise a reader. Read by whoever opens the file.
- **`rules/*.md`** — *how* we build here (current conventions, checklists, requirements). Read by someone working in the area, if they remember the rule exists.
- **`docs/adr/*.md`** — *why* we chose the approach behind those rules (historical decision record), including the alternatives that were rejected.

An ADR and a rule may describe two sides of the same decision — that is fine.

Choosing between them: a comment can only constrain code that already exists, so knowledge that governs code not yet written belongs in `rules/`. Knowledge that only makes sense as "we considered X and chose Y" belongs in an ADR — a rule has nowhere to put the rejected alternative. See `rules/workflow-rules.md §0` governing rule 7.

## Properties

- **Short.** Target ~1 page. Title, status, context, decision, consequences, alternatives considered.
- **Numbered.** `NNNN-kebab-case-title.md`, sequential (`0001-…`, `0002-…`, …).
- **Immutable once accepted.** Do not edit historical ADRs. When a decision changes, write a new ADR that references and supersedes the old one; leave the old one in place for context. The exception is a record that should never have been an ADR — feature design filed here for want of a better home. Move its durable content to `rules/` and delete it; git keeps the file.
- **Scoped to how the system is built.** Architecture patterns, cross-codebase conventions, tooling choices. Not how a feature behaves; not task lists; not things better captured in a plan or a rule.

## Statuses

- `Proposed` — draft for discussion; not yet in effect.
- `Accepted` — the current working decision.
- `Superseded by ADR-NNNN` — overridden by a later decision; kept for history.

## When to write an ADR

Good ADR candidates:

- Choice of a cross-cutting tool or convention (e.g. which task tracker, which API client, which test framework layer).
- A system-shaping constraint that many modules must build around (e.g. a live provider sync is the source of a league's events).

Being deliberated, and having rejected alternatives, is not enough on its own: every feature-design fork has both. The *subject* must be cross-cutting.

Not ADR candidates:

- Feature scope, sequencing or behaviour — who may press which button, which page an action lives on (plans while in flight, then `rules/` or `rules/domain-model-concepts.md`).
- A hard boundary that future work must respect. That is a prohibition, and prohibitions are rules.
- Implementation details local to a module (those are code comments or rules).
- Current process or rules (those are `rules/`).

## Authoring

1. Copy `docs/adr/0000-template.md` to the next sequential number.
2. Fill in Title, Status, Date, Context, Decision, Consequences, Alternatives considered.
3. Open a PR. Accept the ADR by merging; do not edit after that.

## Index

*(Add a one-line summary here when a new ADR lands.)*

- [ADR-0001 — Beads as the live task tracker](./0001-beads-as-live-task-tracker.md) *(superseded by ADR-0006)*
- [ADR-0002 — Plans are narrative; deleted after their tracking epic closes](./0002-plans-as-narrative-delete-after-epic-closes.md) *(superseded by ADR-0015)*
- [ADR-0003 — Tech specs are pre-implementation only; deleted after ship](./0003-tech-specs-pre-implementation-only.md)
- [ADR-0005 — Cross-tier log correlation via client trace/request IDs](./0005-cross-tier-log-correlation.md)
- [ADR-0006 — GitHub Issues as the live task tracker](./0006-github-issues-as-live-task-tracker.md) *(supersedes ADR-0001)*
- [ADR-0007 — Small validity matrices live in code, not the database](./0007-small-validity-matrices-live-in-code.md)
- [ADR-0008 — Agent guidance is task-shaped and single-tool](./0008-single-tool-task-shaped-agent-guidance.md)
- [ADR-0009 — Admin-authored events and score-only linking are the only provider pattern](./0009-admin-authored-events-score-only-linking.md) *(superseded by ADR-0011)*
- [ADR-0010 — React Native with Expo for the iPhone and Android app](./0010-react-native-expo-for-mobile.md)
- [ADR-0011 — Once a league's provider sync is live, the sync creates its events](./0011-provider-sync-creates-events.md) *(supersedes ADR-0009; amended by ADR-0012)*
- [ADR-0012 — Leagues have Seasons, Phases and Slots; contests cover slots; Clutch Card is a contest type](./0012-season-phase-slot-model-contests-cover-slots.md) *(amends ADR-0011; amended by ADR-0013)*
- [ADR-0013 — Templates list slots with a coverage mode; results come only from the feed](./0013-templates-list-slots-results-only-from-feed.md) *(amends ADR-0012; amended by ADR-0014)*
- [ADR-0014 — No multi-event field pools; cups sum the per-event contests](./0014-no-multi-event-field-pools.md) *(amends ADR-0013)*
- [ADR-0015 — Plans live on the epic issue, not in the repo](./0015-plans-live-on-the-epic-issue.md) *(supersedes ADR-0002)*
