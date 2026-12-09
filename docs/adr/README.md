# Architecture Decision Records (ADRs)

An ADR captures one **architecture** choice: how the system is built, together with the
alternatives that were rejected. Nothing else goes here.

| Kind of knowledge | Its home |
|---|---|
| What one table or column means, where its facts come from, its odd cases | That table's `///` comment in `packages/core-api/prisma/schema.prisma` |
| A concept that spans several tables (a contest covers Season slots; what differs between team and individual events) | `rules/domain-model-concepts.md` |
| A product choice that holds for now but could change (no multi-event field pools; results come only from the feed) | `rules/domain-model-concepts.md` §4 *Not in the model* or §5 *Deferred Concepts*, edited when it changes |
| How we work: tracker, plans, skills, review, docs lifecycle | `rules/workflow-rules.md` |
| A convention or prohibition that governs code not yet written | the matching `rules/*.md` |
| Why *this* code is shaped this way | a code comment at the implementation site |
| A choice about how the system is built, with a viable alternative rejected | an ADR |

Product and process choices were filed here until December 2026 (the task tracker, plans,
tech specs, agent guidance, the provider sync, the Season and slot model, results only from
the feed, no multi-event field pools). They were moved to the homes above and deleted; git
history keeps the files (`git log --all --diff-filter=D -- docs/adr/`). See
`rules/workflow-rules.md` §0 governing rule 4.

## Properties

- **Short.** Target ~1 page. Title, status, context, decision, consequences, alternatives considered.
- **Numbered.** `NNNN-kebab-case-title.md`, sequential. Numbers of deleted records are not reused.
- **Immutable once accepted.** Do not edit an accepted ADR. When the decision changes, write a new ADR that supersedes it, and delete the old one once nothing cites it (a history line in a kept ADR does not count); git keeps it.
- **Architecture only.** Cross-tier patterns, platform and tool choices, where a kind of rule lives. Not how a feature behaves, not a product choice, not a model meaning, not process.

## Statuses

- `Proposed` — draft for discussion; not yet in effect.
- `Accepted` — the current working decision.
- `Superseded by ADR-NNNN` — overridden by a later decision.

## Authoring

1. Check the table above: if the knowledge has another home, put it there instead.
2. Copy `docs/adr/0000-template.md` to the next unused number.
3. Fill in Title, Status, Date, Context, Decision, Consequences, Alternatives considered.
4. Open a PR. Accept the ADR by merging; do not edit after that.

## Index

- [ADR-0005 — Cross-tier log correlation via client trace/request IDs](./0005-cross-tier-log-correlation.md)
- [ADR-0007 — Small validity matrices live in code, not the database](./0007-small-validity-matrices-live-in-code.md)
- [ADR-0010 — React Native with Expo for the iPhone and Android app](./0010-react-native-expo-for-mobile.md)
