---
name: add-frontend-feature
description: Building a feature in clients/poolmaster — generated SDK usage, generated query options, mutation cache behavior, state ownership, forms, theme tokens, and selectors. Use for any React work in the PoolMaster web app.
user-invocable: true
allowed-tools: [Read, Grep, Glob, Edit, Write, Bash]
---

# Building a frontend feature

The contract is the **generated hey-api SDK and its exported types**, imported through
`@/lib/api`. Not the backend source. If the SDK does not describe what you need, the gap is
in the contract documentation and belongs in a backend change — not in a locally invented
shape.

Detail lives in `rules/react-ui-rules.md` (§3 *API Integration Rules*, §4 *TanStack Query Rules*, §5 *State, Effect, Form, And Component Rules*), `rules/ux-rules.md`, and `rules/poolmaster-webapp-rules.md`. This file is the
order of operations and the traps.

## Before you start

If the feature needs a contract change that does not exist yet, **the exported SDK has to
land first.** Building against an intended-but-unexported contract means rewriting when it
arrives, and it hides whether the contract is actually right.

## Picking the call

Read the operation's comment in the generated SDK before using it. `Purpose:` must be your need,
`Don't use for:` must not be, and `Detail:` names the call for one row. A list row that lacks
something the design shows is raised with the plan, not filled in by a second call per row.

Then check the answer holds every status, reason, choice and time the page shows or acts on. The
page works out none of them: `rules/react-ui-rules.md` §3 *The web never reworks an API answer*
has the five-part test for what may stay in the web. Where a fact is missing, stop on that point
and raise it, and carry on with what does not depend on it.

## Before you build any UI

Take the ticket's **Pieces** table and check its four parts: the template, the piece for each
element, the reads and writes, and what is built first. With no template named, or something
under *Built first* not merged, the ticket is not ready: stop and say so. Then find each
element's piece in `features/shared/ui` (or the feature folder that owns a product concept). `npm run
gallery:inventory` prints every shared piece with its job, when to use it and when not
(`-- <word>` searches, `-- tasks` shows real tasks worked out piece by piece); the comment on
a component says what its props are and what it does for the page. For a page that exists,
`npm run pages:inventory -- <word>` prints what it is made of today: its registry row, then the
template, shared components, reads and writes it imports and the menus that name it. The page gives each
piece its reads, writes, data and words, and writes no form, dialog, button row, message,
state, table or layout of its own (`rules/react-ui-rules.md` §5 *A Page Is Made Of Shared
Pieces; A Gap Is Raised, Never Built In Place*).

**When no piece covers an element, stop on that element and raise it** as one of three things:
an enhancement to a shared component (try this first), a new shared component, or an exception
to do it in the page. Carry on with what does not depend on the answer. Each is approved before
it is built, and a shared piece merges before the page that uses it.

**A page PR changes no shared component, and a component PR lists the looks it changes** with
before and after pictures. Both are in the same section, and a reviewer blocks on them.

## Self-check before review

Walk the changed surface against these. Each maps to a section of `rules/react-ui-rules.md`, and
several are scanner-enforced, so a miss fails CI rather than review.

- **State ownership** — TanStack Query owns server state; local state owns local UI state;
  React Hook Form owns non-trivial form drafts. Redux is not introduced.
- **SDK and types** — generated operations and types through `@/lib/api`. No handwritten
  fetch wrappers, no parallel DTOs, no shapes derived by reading backend source.
- **Query keys and mutations** — a read spreads its operation's generated query options and a
  write is defined once with `apiWrite` and run with `useWrite` (`rules/react-ui-rules.md` §4
  *Generated Query Options* and *Writes*). Every write names the reads it makes stale or fills.
  "The next render will refetch" is not an answer.
- **One list read, detail on open** — a list page calls its list read once. A row's detail is
  read when the row is opened, for that one id, never for every row
  (`rules/react-ui-rules.md` §4 *A list page reads its list once*).
- **No timer of your own** — a read repeats only at the time its answer gives
  (`rules/architecture-rules.md` §2 *The server says when to check again*).
- **In its place** — cups, trophies and championships stay on the Championships pages, a setting
  is changed on one page and linked from the rest, and what the plan leaves out is greyed, not
  hidden (`rules/ux-rules.md` §12 *League Pages and Commissioner Tools* items 20, 5 and 13). A
  contest over several weeks opens on its totals and one week (§15 *Showing More* item 9).
- **Component reuse** — repeated markup and helpers get extracted or routed to shared UI
  primitives. No bare `<button>`/`<input>`/`<textarea>` where a shared primitive exists.
- **Theme discipline** — semantic theme tokens and CSS variables. No inline theme styles,
  no raw color literals.
- **Forms** — more than two fields, or conditional validation, means React Hook Form
  submitting through a React Query mutation.
- **State communication** — loading, error, empty, pending and success states are visible
  and honest. An endpoint that is missing or broken surfaces as an error state; it is never
  papered over with fallback data.
- **Logging, env, time** — shared logger, config and time utilities. Not `console.log`, not
  direct `import.meta.env`, not ad hoc date arithmetic.
- **Tests and selectors** — a component's behaviour is tested beside the component; a page's test
  covers what the page shows, sends and leads to; nothing asserts a class name
  (`rules/react-ui-rules.md` §7 *Required Frontend Test Layers*). Request wiring tested with MSW against generated contract
  shapes; automation-critical controls expose stable selectors per `rules/react-ui-rules.md` §9 *Stable Automation Selectors*.

## Traps worth naming

- **Working around a gap.** A `className` to restyle a piece, a drawn slot filled with a
  hand-made control, a primitive where a composite exists, or a copy of a piece's behaviour is
  building in place under another name (`rules/react-ui-rules.md` §5 *A Page Is Made Of Shared
  Pieces; A Gap Is Raised, Never Built In Place*).
- **A second Save.** A page shows one form's Save. A second form is a tab or a smaller page,
  and the planner asks the owner before proposing two (same section).

- **A domain value in the screen.** An option list, range, limit, default, threshold, penalty
  or scoring number written in a component, or imported from a shared constant, is a second
  copy of a server rule. Read it from the API; if no field carries it, adding the field is
  part of the work. The web app owns only display strings and pure layout constants
  (`rules/domain-model-conventions-rules.md` §17 *The web app holds no domain values*).

- **Server data into form state.** Initialize form drafts from server data once per entity
  identity, not on every query-result object change. Memo deps keyed on narrow fields
  (`data?.id`, `data?.name`) rather than the whole `data` object are **deliberate** — see
  `rules/react-ui-rules.md` §5 *Server Data Form-State Hazard*.

  If a dependency-array lint rule tells you to depend on the whole query object, the rule
  is wrong here and the code is right. Suppress it inline with a comment naming that rule
  section; do not widen the deps.
- **Error handling.** SDK calls throw on refusal, already coded as `ApiError` by the client's
  interceptor (`rules/react-ui-rules.md` §3 *Required Patterns*): read `response.data` with no
  guard, and read messages back through `extractErrorMessage` from
  `clients/poolmaster/src/lib/errors.ts`. Do not fork a local copy of that helper —
  the `poolmaster/no-duplicate-extract-error-message` lint rule exists because it has happened.

## UX defaults

Make ordinary layout, hierarchy and state-communication decisions yourself rather than
escalating them. Bias toward consumer-product conventions over enterprise-admin patterns
unless the reviewed plan says otherwise. Escalate product *questions* — what the feature
should do — not conventional UX details.
