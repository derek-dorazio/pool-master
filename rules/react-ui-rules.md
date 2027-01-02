# PoolMaster — React UI Rules

These rules govern the single go-forward React application: `clients/poolmaster`.

The PoolMaster web app is a React 19 + TypeScript application using:

- Vite
- React Router
- TanStack Query
- React local state for component/UI state
- React Hook Form
- TailwindCSS
- shadcn/ui
- the generated `hey-api` SDK, from the contract package (`@poolmaster/contract/sdk`)

---

## 1. Core Frontend Standards

- Use functional React components.
- Keep components focused and composable.
- Prefer explicit loading, error, and empty states.
- Avoid `any`.
- Prefer shared types and generated types over local copies.
- Do not add comments unless they explain non-obvious behavior.
- Treat `clients/poolmaster` as the only active webapp delivery target.

---

## 2. No Mock Data in Application Code

This is the top frontend rule, and it is stated once, in
[`architecture-rules.md`](architecture-rules.md) §3 *No Mock Data in Application Code* —
which names the banned shapes (`initialData: mockData`, `queryFn: async () => mockData`,
`catch { return mockData }`, a development-only fake API branch) and applies to hooks, pages,
components, stores and runtime utilities alike.

The frontend consequence worth repeating: **call the real API, let errors propagate, and
render loading, error or empty states honestly.** A missing endpoint is a contract problem
to fix in the backend, not a reason to add fake frontend data. The `poolmaster/no-mocked-api`
ESLint rule enforces the module-mocking half; the rest needs a reader. Where test doubles
belong is [`testing-rules.md`](testing-rules.md) §1B *Forbidden Application-Code Patterns*.

---

## 3. API Integration Rules

### Primary Rule

Import the SDK, enums and display strings from `@poolmaster/contract` (the SDK through
`@/lib/api`); nothing else exists to import. Lint refuses `@poolmaster/shared`, the API, an
undeclared package and a relative path into another package (`architecture-rules.md` §5 *The
contract package*).

Examples:

- `import { client, listLeagues } from '@/lib/api'`
- `await listLeagues({ client })`

### Required Patterns

- Use generated SDK functions and generated response/request types first.
- Treat the generated SDK/types plus documented OpenAPI behavior as the normal
  frontend contract source of truth.
- If a feature requires backend/shared contract changes, wait for the updated
  exported SDK/types before implementing the frontend slice against that new
  contract.
- Keep app-specific API code thin:
  - auth token injection
  - base URL configuration
  - very small app-local convenience helpers if truly needed
- If the generated contract is wrong, fix the backend DTO/route schema and regenerate. Do not invent local replacement contracts.
- Render the API's answer as it arrives. See *The web never reworks an API answer*, below.
- Read `response.data` straight. The SDK throws on every refusal (`throwOnError` is set once in
  the generator config, so `data` is typed present), and `lib/api.ts` holds the one error
  interceptor: a refusal arrives as `ApiError` with the envelope's code, a 2xx with no body as
  `ApiUnexpectedAnswerError`. Screens read both through
  `extractErrorMessage`, and ask what a failure means through the named questions of
  `lib/errors.ts` (`isRefusal`, `isNotThere`, `isNoAccess`, `isDeadLink`, `isConflict`), which
  sort the error's `kind` in one switch. A screen compares no kind, code or status number. What a
  refusal is about or offers is in its typed details (`refusedFieldOf`, `refusalOfferOf`,
  `errorDetailsOf`). A code's sentence may name the numbers and plain strings of its own details,
  which `lib/errors.ts` fills in for every form (`ErrorWordsNameOnlyTheirDetails` refuses any other
  name); no screen passes them. A count stands as a label and its number, so it reads right for any
  number, and the web does no sum with it. An answer that lacks one shows the write's own sentence.
  A piece given `reads` needs none of these.
- An auth-lifecycle call (login, logout, register, the session refresh) passes
  `meta: AUTH_LIFECYCLE`, so its 401 is its answer and never starts a refresh. Nothing matches
  request URLs.
- Do not create alternative API object shapes that drift from the exported contract just to make components easier to write.

### Banned Patterns

- New manual `fetch()` wrappers for endpoints already covered by the generated client
- New handwritten OpenAPI client adapters when `@/lib/api` already provides the operation
- New local interfaces duplicating generated response types just because the generated contract is inconvenient
- New local "frontend contract" types that restate backend DTOs under different names
- Treating backend service code as the normal way to answer frontend contract
  questions
- `as any`, `as unknown as`, or manual shape rewriting to bypass generated types
- Continuing to use legacy manual-client helpers when generated SDK operations now exist
- A call-site check for missing data or a returned `error` (`if (!response.data) …`,
  `response.data ?? …`, re-throwing `response.error`): the client already threw
- Any domain value written in web code or imported from a shared constant: option lists,
  ranges, limits, defaults, thresholds, penalties or scoring numbers. The API returns them;
  the web app owns only display strings and pure layout constants
  (`rules/domain-model-conventions-rules.md` §17 *The web app holds no domain values*)

### The web never reworks an API answer

The screen shows what the API sends, in the order and shape it sends it (Derek, 2026-12-13;
`rules/architecture-principles.md` §2 principle 4, *The web invents nothing*, states it; this
section is how a screen keeps it).
**The web arranges what it was sent, and may work out a figure only for display**: a layout, a
sentence, the plain difference between two numbers the API sent. After a call returns, web code
does not sort, filter, merge or derive a fact from the answer to suit a screen. When a screen
needs a different order, shape or fact, the API sends it: a field on the DTO, a list in display
order, or a named read for the question. This is
`rules/domain-model-conventions-rules.md` §17 *One computation per fact* across the
backend/web boundary: a fact the web works out is a second computation of it, which drifts.

- **The one exception: the user sorting and filtering a `DataGrid`.** A screen may load the
  rows the API sent into the shared `DataGrid` (`features/shared/ui/data-grid.tsx`), whose
  column sort, filters and search let the *user* reorder and narrow them. Rows enter the grid
  in the API's order, with no sort or filter applied by the screen; a grid's default sort is
  the API's order. A user choosing a view of the rows is not the screen deciding for them.
- **Still allowed:** user-driven view state (which tab is open, which row is expanded, the
  search text typed into a `DataGrid`); printing how many rows a list on the page has, its length
  as the API sent it, which a `DataGrid` does itself from the noun its page gives (`rowNoun`), so
  no page counts rows beside one
  (`architecture-rules.md` §5 *Every data call says what it is for*); formatting a value for display (dates, numbers, money, display strings
  through the shared formatters and the display-strings module) and pure layout (which
  columns show at a width, splitting a list the API sent into rows of a fixed size). Ordering
  an enum marked `alphabeticalOrder` by its display strings in the reader's language
  (`rules/ux-rules.md` §16 item 9, *Sorting follows the words*) is allowed too: it orders an
  enum the web imports from the contract, not an API answer, by words only the web holds.
- **Not allowed, for example:** re-sorting a list by date, position or name; finding a
  team's next game or the round it went out in by scanning a bracket; working out a plan
  change's effects, whether a contest is full, or which years have a championship from
  several lists; counting rows to state a fact (how many are overdue, whether a contest is full); filtering a list by status before
  showing it; sending the API a list of statuses so the browser chooses the question.
- **Commissioner lists that can grow use `DataGrid`.** Members, teams, invitations and
  contests can reach thousands of rows in a large league, so a commissioner screen listing
  them uses `DataGrid`, through `ListPage` where the page is the list and `ListSection` where it
  is one section (`rules/ux-rules.md` §12 *League Pages and Commissioner Tools* item 7, *Lists scale*), unless the screen is
  purpose-built UI such as a leaderboard, a board or a pick room. A small fixed list (a
  league's commissioners, a team's owners) stays a plain list. A purpose-built screen that
  offers a search or a filter (a leaderboard's search and **My entries** switch) sends it to
  the API as a query parameter and shows the rows that come back; only `DataGrid` narrows
  rows in the browser.
- **Read models per resource, not per screen.** The API answers in display order with the
  facts a screen shows, shaped per resource (a contest's leaderboard, a league's members),
  so two screens showing the same resource read the same answer rather than each getting an
  endpoint of its own. A list of a thing and one of it by id are the two shapes a resource has
  (`rules/architecture-rules.md` §2 *A list answers summaries; an id answers the detail*).
- **Review:** `rules/review-triggers.md` §9 item 13 reads every web diff for this.

**The test: what may stay in the web** (owner, 2026-12-31). Code stays in the web only if its
result is words, a look or a layout, a small reshaping or a derived figure for display included,
and it:

1. turns no action, field, link, read or row on or off;
2. reads no clock, apart from the shared time piece;
3. picks no "the one" (the current, the next, the winner, the default);
4. combines no two status values, nor a status with another fact, into a new state;
5. holds no domain number.

Code that fails any part is a fact the API sends. There is no exception for choosing from a
single status value: what is chosen has to pass all five.

**The form that makes a breach visible.** A page file writes no `===` or `!==` against a contract
enum:

- One value to its words or look goes through `EnumBadge`, `enumLabel` or an exhaustive
  `Record<Enum, …>`. Narrowing a union goes through a `switch` that ends in `assertNever`. Each
  stops compiling when a value is added.
- **The form is not permission.** An exhaustive `Record<Status, boolean>` that turns a button on
  is the same rule in a tidier shape, and fails part 1.
- In a folder on `CLOSED_PAGE_FOLDERS`, the whole folder except its tests and `test/` (fixtures
  play the API, so stating a status is their job), `poolmaster/no-bare-ui-controls` refuses a
  comparison with a named enum member, a named member passed to `refusalOf` (a refusal is the
  value the API sent), and a `refetchInterval`. It cannot see two variables compared, a list's
  `includes`, or what a `Record` or a `switch` decides, so review reads for those.

**What the page reads instead.** Two answer shapes cover it, and `service-rules.md` §4 *An answer
says what the viewer may do, and when to ask again* states both: why an action is refused, or
whether it is offered, is a field of the answer the page already reads; and an answer that changes
with time says when to read it again. Where neither field is there, the build stops on that point
and the fact is raised (`workflow-rules.md` §1 *A slice ticket is a checklist*).

### Low-Level Transport Exceptions

- Observability or browser-lifecycle transports may use `sendBeacon` or
  `fetch(..., { keepalive: true })` only when the generated client cannot
  express the required browser transport behavior.
- These exceptions must still use shared request DTO types and route constants;
  they must not invent a parallel API contract.
- Feature pages, hooks, and domain data flows do not qualify for this
  exception.

### Route Constants Clarification

- Use `API_ROUTES` in tests, smoke suites, and MSW handlers.
- Do not use route constants as the primary runtime path source in React app code if a generated SDK operation exists.
- **A page's address is written once, on its row in the page registry**
  (`features/app-shell/navigation/pages`, #4375). The row states the address pattern, who may
  open the page, its name and, where it has one, its description. The router is built from the
  rows, `pathTo(key, params)` writes every address, the menus name pages by key, and the shell
  sets the tab title and description from the row. A new page is one row, its module in
  `routes/page-modules.tsx` (the compiler asks for it) and its page file. No address is typed
  anywhere else, no route is added to the router by hand, and no page sets its own tab title.
  The exception is a page whose built shell carries its own head (the public event pages,
  `ux-rules.md` §13 *Event Pages*): its row says `head: 'ownedByPage'` and the shell writes
  nothing over it. What still stands from before is `architecture-principles.md` §5 row P.

---

## 4. TanStack Query Rules

- Use TanStack Query for server state.
- A read is the generated query options of its API operation (`listCupsOptions(...)`
  through `@/lib/api`): the query function and the key are generated together from the API
  contract, so no read writes either by hand. See *Generated Query Options* below.
- Handle invalidation intentionally after mutations.
- Components must handle:
  - loading
  - error
  - empty
  - success

Do not hide broken requests with local fallbacks.

### Generated Query Options

Every read has one generated options function and one generated key function, named for
its API operation (`getSquadYearHistoryOptions`, `getSquadYearHistoryQueryKey`). The SDK generator's
TanStack Query plugin writes them beside the SDK into
`packages/contract/generated/hey-api/@tanstack/`, built with the rest of the contract output
and never committed (`architecture-rules.md` §2 *Contract Output Is Built, Never Committed*).
The web's typecheck is what compiles
that folder: the contract package's build leaves it out, it has its own entry
(`@poolmaster/contract/sdk/query-options`), and the API never imports it.

- **A hook adds policy only.** It spreads the generated options and adds `enabled`,
  `staleTime`, retry and refetch settings, and a `select` that only picks the answer's data
  out of its envelope (`select: (answer) => answer.cups`). A `select` never sorts, filters,
  joins or renames (§3 *API Integration*).
- **A section hands its reads to its card** (#4241). A read a section waits on is options: the
  generated ones as they are or, only where a policy is added, the feature's own
  (`leagueContestsQueryOptions(leagueId)`, built with `queryOptions` from the generated ones in
  its hook file). There is no wrapper that adds nothing. The section gives them to `SectionCard`'s
  `reads`. The card runs it and draws loading, failed and empty; the section
  calls no `useQuery` for it and branches on no `isLoading` or `isError`. A hook over the same
  options is for a component that needs the data and is not a section, a page frame or a grid;
  a page whose header names what is read gives its reads to `Page` the same way (#4242), a dialog whose
  choices are read only when it opens gives them to `FormDialog` (#4583), and until the grid
  takes `reads` (#4246) a list uses `QueryState`.
- **One read, one cache entry**, the generated one, holding the API's whole answer. A write
  that puts an answer in the cache (`setQueryData`) writes that whole answer under the
  generated key.
- **A read that cannot be asked yet** (an id or a year still loading) is
  `readWhenKnown(getSquadYearHistoryOptions, year === null ? null : { ... })` from
  `@/lib/api-reads`: no request and no data until the values are known. It compiles only for
  an operation that needs a value; a read that can be asked with nothing never waits.
- **A write names the reads it makes stale by operation**, with
  `readsOf(listCupsQueryKey, { path: { id: leagueId } })` from `@/lib/api-reads`: every
  cached read of that operation asked with those path or query values. With no values it is
  every read of the operation. A hook file may export a named list of its feature's reads
  for writes to spread (`cupReads(leagueId)`). No hand-written key array and no operation
  name as a string anywhere.
- **A read the API serves by POST** is one whose route declares `changesNothing: true`
  (`architecture-rules.md` §5 *What shares a transaction*): the generator gives it options and
  a key like a GET, with the body in the key. A POST that changes something is a mutation,
  even a session step such as the token refresh (`invalidates: []`).
- **`lib/api-reads.ts` holds exactly these two helpers.** A third is a new cross-cutting
  pattern and gets an architecture review first (`workflow-rules.md` §2).
- **A write is defined once, from its generated mutation** (*Writes* below). It names the
  reads it makes stale with `readsOf` (or a named list) in `invalidates`.
- Prefer narrow invalidation keyed by entity identity. Broad invalidation is
  acceptable only when the mutation truthfully affects the whole feature
  collection.
- **One key per read.** A read cached under a hand-written key and a generated key at once
  is two keys for one fact, so there is no hand-written key: no query-key factory and no
  key array.

### Writes

A write is a function of its request. The generator writes one `xMutation` per operation that
changes something, and `lib/api-writes.ts` is the one way a screen runs it (#3613, #3452). This
replaces the 2026-12-14 ruling on #3274 that mutations stay hand-written.

- **Define the write once, at module level**, with `apiWrite(xMutation, { ... })`: one definition
  per operation, in a feature file named for its API area (`contest-lifecycle-writes.ts`), never in
  a page's own file or folder, and never inside a component or a hook. The definition carries the
  list of reads it makes stale. One still in a page file moves when that page is rebuilt.
- **Every function of a definition takes only the answer and the request.** `invalidates` names
  the stale reads with `readsOf` over generated keys or a feature's named list, never a key by
  hand. Where a read is keyed by a value neither carries, the write names that read for every
  key, through a named list whose comment says why it is wide; that is not a pattern for a page
  that shows several of them at once. `caches` fills a read with `fill(xOptions(...), answer)`, which compiles only when the
  answer is that read's whole data: an answer is never reshaped to fit a cache, so a write whose
  answer is part of a read invalidates that read instead. The one exception is an answer the API's
  contract says is merged (the selection room's pick answers "only what changed", #1259):
  `caches` places it with `merge(xOptions, asked, next)` into every cached read of that operation
  asked with those values. `next` is a pure, module-level function that only places what the
  answer carries (rows by id, numbers as sent) and works nothing out; a read not yet answered is
  left alone. One write uses it, and a second is an architecture review question, not a pattern. `rereadsWhenRefused` names what to ask
  again when the write is refused. `log` names it in the log; the helper writes the started,
  succeeded and failed lines, so a screen writes none.
- **Every save confirms and every refusal has words** (#4236): a definition that names no
  `saved` gets the shared "Saved" toast, and one that names no `refused` sentence gets the shared
  "That did not go through."; neither can be set to nothing, and the API's own words
  for a refusal code always win. A write that destroys, removes or cannot be undone states its
  question in `asks`, so every piece that runs it asks the same way. The question has two
  shapes (#4261): a fixed `sentence`, which may name the thing acted on and states no other
  fact, or a `consequence` made with `askedConsequence`, which reads what will happen from
  the API each time the question opens and words the answer's codes. A count, a list of what
  goes with the thing, or what still holds the action back is always the second shape, never
  worked out from what the page holds. `typed` on either shape asks for a name typed back.
- **`saved` is the confirmation toast** (`ux-rules.md` §3 *Save, Submit and Cancel*).
  Where its words need what neither the request nor the answer carries, the definition types a
  third parameter and the press hands it over. Display values only.
- **A shared piece runs it, not the screen, wherever one takes the write** (#4236). A `Button`
  given `action={{ write, request }}` holds itself busy, asks the definition's question, confirms
  and says a refusal in the app-level message, which stays until dismissed; a refusal shows
  inside the question while that is open, unless the definition has `rereadsWhenRefused`: the
  reread may take the row away, so the question closes and the app-level message gives the reason
  (a button or a menu row only; a form always shows its refusal on the form).
  A `Switch` given `action` saves its own flip the same
  way, with an `apiSaveOnPress` write, and says a quiet "Saved" beside itself (#4254). A
  `PickChoice` given `pick={{ write, request, label }}` saves its own press the same way: it
  shows where it is going, sends the presses of its group one at a time in the order pressed
  (a press made while one saves waits its turn; a refusal drops those behind it, #4299), and
  names itself in the refusal;
  the group's one "Saved" is `PicksSavedLine` (#4252). A drawing of a pick (a game's side, a
  player's row) supplies only what is inside a `PickChoice`. A screen there calls no `useWrite`, keeps no open
  state and draws no refusal. The two bullets below are for the shared pieces themselves and for
  the screens a shared piece does not yet cover (`architecture-principles.md` §5 row J).
- **Where no shared piece takes the write yet, a screen runs it with `useWrite(definition)`, which takes nothing else.** The press handler
  builds the request from the render the person pressed in and calls `run(request)`. `run` never
  rejects: it answers `{ saved: true, answer }` or `{ saved: false, error }`, and what the screen
  does next (close, navigate, clear a draft) follows the `await`. No
  `mutateAsync().catch(() => undefined)`, no per-screen `onSuccess`.
- **`run` answers when the API does, not when the page has re-read.** By then the caches are
  filled, the stale reads are marked and the toast is showing, so a dialog closes and a page
  navigates at once. `isPending` stays true until the re-reads are back, so a Save is not live
  again before its page changes.
- **A failure shows in place, in words**: the form, dialog or bar that was pressed shows the
  hook's `refusal` (the code's words, else the definition's sentence, else the shared one, with
  "Try again." only when the API could not be reached or faulted). A button with no form or
  dialog around it says it in the app-level message. The `error` on the outcome is for a handler whose place is gone by then (a row the
  refusal removed), which shows the reason in a danger toast with `showToast`, or one that puts
  the refusal on the form's fields. Never both.
- **The log carries only the ids a request's path names** (`id` and names ending in `Id`). No
  other path value, and nothing of a body or a query: a path can carry a working code.
- **A page still on `HandWiredFormPage` saves through `formPageSave(form, save, { request, then })`** (`FormPage` needs none of it). A page that stays
  open after a save gives `staysWith`, the form's values from the API's answer; if the answer does
  not carry them, raise the contract gap, never reset from what was sent. Neither is given only
  where the save itself replaces the page.
- **A step is not a save.** `apiStep` defines a write whose result is a page and which says
  nothing of its own: sign in, sign out, the token refresh, an unsubscribe link, forgot password,
  reset password, undo email change. Those seven are all there are. An eighth is a review
  trigger, since the types cannot tell a step from a save.
- **A save on a press is its own kind.** `apiSaveOnPress` defines a write where the press on a
  choice is itself the save, with no Save button, and the person makes many in a row (owner's
  decision, 2026-12-30, on #3452: a pick saved on a tap shows a quiet "Saved" line, and a toast
  only on Submit or when a change turns a submitted entry back into a draft). Its `toastWhen` is
  required and answers the toast for the saves that change more than the choice pressed, or null.
  It reads only the answer and the request, so the reason is a fact the API's answer states (a
  picks save's `returnedToDraft`), never one a screen works out from before and after. For this
  kind alone `useWrite` also answers `savedInPlace`, the only thing the shared `SavedLine`
  accepts: it shows from a saved run until the next run starts, and never after a refusal. Its
  users are listed in the comment on `apiSaveOnPress`; a form with a Save button is never one.
  It is over when the API answers, not when a re-read lands, so the next press is not kept
  waiting: its `caches` is required and fills the reads its choices show from the answer, and a
  fact only a re-read would bring belongs on the answer (architecture ruling on #4252). A
  refused one still waits for its re-reads.
- **One write, run apart, where one operation has two places to fail.** A screen may call
  `useWrite` twice with the same definition, so each shows its own refusal. A screen never reads
  a run's request back to tell them apart. One press is one request: a card whose button saves
  several things sends them in one call the API saves whole or not at all (a submit with the
  entry's name and tiebreaker, #4313), never a chain of writes.
- **`run` always answers.** A definition's own function that throws (an `undo`, a list of reads)
  is logged; the press still gets its outcome.
- **`before` (an optimistic change) has one user**, the selection room's pick. A second is a
  review trigger: it shows the member something the API has not decided.
- **`lib/api-writes.ts` exports `apiWrite`, `apiStep`, `apiSaveOnPress` and `useWrite`** (with
  the types of their results), and `useSharedSaveOnPress` for `shared/ui` alone: the pieces that
  stand several to a page on one save-on-press write wait for each other through it (#4254).
  Writes that must wait for each other though they are different operations (a pick and its
  unpick, the Submit that must not pass a pick on its way, the card's save) are named once, at
  module level beside the definitions, with `writesThatWait`; a write is in at most one group,
  and nothing lists the group at a point of use (#4252). The group's readers are
  `useSharedSaveOnPress`, `useSavedInPlaceOf` and `waitsWith` for `shared/ui` alone, and
  `useIsWaitedOn` for the feature hook of a card whose button is not yet a shared piece that
  waits by itself. Another export is a new cross-cutting pattern and gets an architecture review first.
- **In transition** (`architecture-principles.md` §5 row I): files not yet moved still use
  `useInvalidatingMutation` or `useMutationActionWorkflow`. A file is one style at any commit.

### A list page reads its list once

A list route answers summary rows; what a row leaves out is the by-id read
(`architecture-rules.md` §2 *A list answers summaries; an id answers the detail*).

- **The page calls the list read once** and draws every row from it. `ListPage` and `ListSection`
  (`features/shared/ui/list-page.tsx`) run it from the options they are given.
- **A row's detail is read when the row is opened**: the click, hover, expand or navigation that
  shows it, for that one id (`readWhenKnown` with the open row's id, or the detail page's own
  read). Never for every row: no `useQueries` over the rows, no read in a row component that runs
  on mount, no prefetch of rows nobody opened.
- **The one named case of a read on mount: the viewer's own rows.** Where a page shows the
  viewer's own rows with more than the summary carries (the contest page's status line and picks
  on a member's own entries), each of those rows reads its detail when it is shown. They are
  bounded by one team's entry limit, never by the size of the list, and another team's row is
  never read this way. The row says it is loading and offers Retry when the read fails
  (`ux-rules.md` §6 *Page-Level State Communication*).
- **Children of the opened thing are their own list read**, asked for when they are shown. A tab
  or a week that is not open is not read (`ux-rules.md` §15 *Showing More* item 9 for a contest
  over several weeks).
- **Pick the call by its description.** The generated SDK comment says what each returns, which
  operation gives the detail and what it is not for.
- **A row that needs a fact the summary does not carry** is a question for the plan, not a second
  read per row and not a field added in passing.

### Generated Types, Not Copies

- Do not define page-local API-shaped type aliases or interfaces with the same
  names as generated `hey-api` types. The `poolmaster/no-parallel-api-types`
  ESLint rule enforces this.
- Do not copy a generated type under another name either: a local interface or
  object type whose fields are mostly one DTO's is that DTO. Use it, `Pick<>` it,
  or have the API add a field. `poolmaster/no-dto-shaped-local-types` enforces
  this (`rules/domain-model-conventions-rules.md` §17 *The web app holds no
  domain values*).

### Query Defaults Must Be Intentional

- Choose `staleTime`, retry behavior, and refetch triggers intentionally for
  the domain instead of relying blindly on defaults.
- Be deliberate about `refetchOnWindowFocus`, `refetchOnReconnect`, and similar
  behaviors on screens where surprise refetching would create noisy or
  confusing UX.
- If a query intentionally deviates from the local default behavior in a
  non-obvious way, leave a short explanation in code.
- A read repeats only at the time its own answer gives, never on an interval
  written in the web app (`architecture-rules.md` §2 *The server says when to
  check again*).

### Mutation Cache Behavior Must Be Explicit

Every write says what it does to the cache, in its definition (*Writes* above): `invalidates`
is required, and `caches` fills the reads its answer is the whole data of. A write that changes
no read says so with an empty list.

---

## 5. State, Effect, Form, And Component Rules

### State Ownership

- TanStack Query owns server state from generated SDK calls.
- React local state owns transient component state such as open/closed controls,
  selected tabs, local drafts, optimistic UI affordances, and wizard step
  position.
- React Hook Form owns non-trivial form drafts and validation state.
- Zustand, if used, owns only cross-route client UI state that cannot reasonably
  live in local component state, URL params, cookies, or React Query.
- Redux must not be introduced into `clients/poolmaster`.
- Do not fetch server data with `useState` + `useEffect` loops when TanStack
  Query can own the request lifecycle.
- Do not mirror current-user, league, team, contest, entry, provider, or other
  API response data into Zustand or another client store.

### Use Effect Only For External Synchronization

- Use `useEffect` to synchronize with external systems:
  - browser APIs
  - subscriptions
  - imperative third-party widgets
  - timers that are truly side effects
- Do not use `useEffect` to derive render data from props or other local state.
- Do not use `useEffect` as the primary server-data fetching mechanism when
  TanStack Query or the reviewed route/data pattern should own that work.
- If a value can be computed during render from existing props/state, compute it
  there instead of storing derived state and syncing it with an Effect.
- `npm run lint:webapp` enforces this with the `react-hooks` React Compiler rules
  (`purity`, `refs`, `immutability`, `set-state-in-render`, `set-state-in-effect`
  and the rest of `recommended-latest`), as errors.

### State Structure Rules

- Avoid redundant, duplicate, or contradictory state.
- Do not mirror props into state unless intentionally creating a user-editable
  draft.
- Prefer storing stable identifiers over storing copied selected objects in
  component state when the source object already exists elsewhere.
- Keep state minimal and normalize or flatten nested state when updates become
  difficult to reason about.
- When route or entity identity changes, reset local state intentionally rather
  than accidentally carrying it across league, contest, or member changes.

- Use React Hook Form for non-trivial forms.
- Keep validation clear and consistent with backend constraints.
- Pages must compose reusable page sections/components rather than growing into
  giant page files.
- Keep UI state distinct from server state.
- TanStack Query owns server state. Do not mirror current-user, league, team,
  contest, or other API response data into Zustand or another client store.
- If Zustand is reintroduced, use it only for ephemeral client-side UI state
  when local component state or query state is insufficient.

### A Page Is Made Of Shared Pieces; A Gap Is Raised, Never Built In Place

**A page is defined by four things**, and its ticket states them before any code
(`workflow-rules.md` §1 *A slice ticket is a checklist*, **Pieces**):

1. **Template**: the one page template it stands on. These are `Page`, `FormPage`, `ListPage` and
   `StatusPage` in `features/shared/ui`, `PublicInviteJoinPage` and `LandingPage` beside them, and
   `ContestPageFrame` and `ContestEntryFrame` in `features/contests`. A page opened from an emailed
   link that can die (reset password, undo email change, unsubscribe) stands inside
   `EmailedLinkPage`, which draws the dead-link page itself.
2. **Pieces**: each section, and the composite that draws it.
3. **Reads and writes**: the generated operation behind each.
4. **Built first**: each component change the page needs, approved and merged before the page
   starts.

So a change of look or behaviour lands in one template, one component or the theme, never in a
set of pages. This is the order of work for every screen, member, commissioner and root admin
alike (owner 2026-12-30, #4236 and 2026-12-31, #4368; decisions log #3260).

- **Start from the composites.** A page is a page frame, sections, lists, forms and actions
  from `features/shared/ui`, given the page's reads, writes, data and words. It is not their
  primitives arranged again. An agent finds the piece for a job with `npm run gallery:inventory`
  (*The Shared Layer: Where A Piece Is Described*, below); a person looks in the published
  gallery, whose first page is the same inventory and whose address is in
  `docs/CI-AND-QUALITY-GATES.md`, *The component gallery on GitHub Pages*.
- **A page builds nothing of its own.** No form, dialog, button row, message, loading or failed
  state, table or layout wrapper is written for one screen, however small. A mock is never the
  spec for one.
- **A page or section file names components only**: no `<div>`, `<span>`, `<ul>` or any other
  raw element (#4374). A product piece that needs one lives in its feature's `components/`
  folder, with a story, an inventory entry and a line in the folder's `index.ts`, and pages
  import it from that index. It takes no `className` and no `style`, as a shared piece takes
  none. The last PR of a page group adds its folder to `CLOSED_PAGE_FOLDERS` in
  `eslint.config.js` with nothing left to fix; no single file is ever listed.
- **When the pieces do not cover something, the build stops on that point and raises exactly
  one of three things**, and carries on with what does not depend on the answer:
  1. *an enhancement* to a shared component (the default: try this first);
  2. *a new shared component*;
  3. *an exception* to do it in the page.

  Each gets a UX review before it is built. An enhancement or a new component also has its
  spec (what it is for, when to use it, when not and what to use instead) approved by the
  architecture review before the build (`workflow-rules.md` §2 *Architecture review before a
  cross-cutting change*). When both reviews approve an enhancement or a new component that
  follows the specs the owner has already approved, that is its approval (owner 2027-01-01);
  the ticket links both verdicts. The owner still decides a real product choice, a new look
  and every exception to do it in the page, and a visible change is listed to him when it
  merges. It is then built in `shared/ui` first,
  with its story, its tests and its entry, and the page uses it after it has merged. A missing
  kind of form field is such a gap: the plan names it and it is added to the shared form.
- **A surface says what it is filled with, in `--surface-fill`** (#4660). The class that paints a
  fill sets it (`styles/globals.css`), and a piece that pins cells over scrolling ones reads it. A
  new fill that is not one of those tokens sets it beside its own class. Read it; never set it from
  a page.
- **An approved exception is built only from what `shared/ui` exports.** It does not reopen
  `className`, a drawn slot or an unexported hook. The ticket and the PR carry the approval; a
  comment in the page's file says in words what the exception is and why, for the next reader.
  The comment has no fixed wording and nothing reads or counts it.
- **Working around a gap is the same as building in place**: a `className` to restyle a piece,
  a drawn slot filled with a hand-made control, a primitive used where a composite exists, a
  second copy of a piece's behaviour.
- **A page PR changes no shared component** (owner 2026-12-31). A PR for a page ticket has no file
  under `features/shared/ui/` or a feature's `components/` folder, and changes no page template
  wherever it lives, except the import line of a story or test that the page's own rename forces. A component change has its own ticket, its own
  PR, its own review and approval, and merges first; the page PR is opened after it. Moving a
  product piece into a `components/` folder is a component PR too.
- **A component PR declares its looks** (owner 2026-12-31). Its description lists every look that
  changes on purpose, each with a before and an after picture at phone and at computer width, and
  says "no other look changes". Nothing compares pictures automatically, so this list is the
  record.
- **One purpose per page.** A page has one purpose and one title. A second, distinct concern is a
  new page with its own menu item, not another tile; a longer menu is the expected result. Tiles
  that share one concern (one per active contest) are one purpose. A sensitive or destructive
  action (password change, delete or inactivate an account) gets a page, or a danger-zone section
  of the page that owns it, with its warning.
- **One Save per page.** A page shows at most one form's Save. Where a page seems to need a
  second form, the planner asks the owner first; the default is tabs or a smaller page of its
  own.
- **The form has two frames.** The *form page* is a whole page or one section of a page, for a
  form the person came to the page to fill in. The *form dialog* is for a quick edit or create
  started from a list or a button, where leaving the page would lose the person's place (Create
  league, Join league, Invite people). There is no third frame: a group of settings is a set
  of tabs with one form page and one Save each, not cards whose Edit opens a dialog (owner
  2026-12-30 for League settings; My account follows it). A dialog holds a few simple fields;
  a form that needs sections or room is a page. Root admin
  uses the same two frames.
- **The frame places a form's and a dialog's buttons; a page places none of them.** Where they
  sit and in what order is the frame's behaviour, described in its entry. Save, Create and
  Submit are the form's one button under three words: a form says `creates` or `submits` with
  its word, never both, and there is no Submit a page imports (#4301). A Submit's fields travel
  in its one request, and its button is held while a write that waits with the form's write is
  on its way (§4 *Writes*, `writesThatWait`).
- **An action asks first when it cannot be undone, and every Delete or Remove asks**, whether
  or not it can be undone. The question is `asks` on the write's definition (§4 *Writes*),
  never a dialog the page draws. A form whose write asks opens the question itself, once its own
  checks have passed, and says a refusal on the form (#4568). `DeleteButton`, and `actionOf.remove` and `actionOf.delete`
  wherever they are drawn (a slot's button or a `RowActionsMenu` row), take only a write that
  asks, by type.
- **An action in a slot is data, and the piece draws it.** A shared piece's action slot (a
  section row's `actions`, a section's `trailing`, a page header's, a hero's, a notice's, an
  empty or status message's) and a `RowActionsMenu` take `actionOf` data: `edit`, `create`,
  `back`, `goes`, `opens`, `runs`, `remove`, `delete`. Each names the standard button it is,
  and none takes a look, a size or a handler that writes. The piece decides the size, the
  order and what folds into the "⋯"; a folded action asks, runs and reports as its button
  would. `opens` only opens something the page holds: a write is `runs`, a page is `goes`.
- **A control that cannot be used now is held with the API's reason** (#4404). Two different
  things stop an action, and each has one look:
  - *A state rules it out* (an inactive league, closed entries, a used team, a plan that leaves
    it out): the API answers a refusal, and the control is drawn held with the refusal's words in
    view, never hidden. The page hands it over as `refusal={refusalOf('LeagueChangeRefusal',
    context.changeRefusal)}`. `refusalOf` takes an enum the contract marks as a refusal
    (`RefusalEnumName` in `packages/contract/refusals.ts`) and the field an API read answers, never
    a member the page picked by a check of its own; a sentence, a status or a comparison does not
    compile. Null is a live control.
  - *This viewer may never do it*: a `can<Action>` the API answers false means the control is not
    drawn. `can<Action>` is about permission only, never about a state.

  One rule is one refusal, stated once on the answer for the thing it is about and shared by every
  control under it. Where no answer carries the reason, that is a gap to raise on the API, not a
  sentence to write on the page. `disabled` and `isDisabled` take no new caller. Four cases are no
  refusal and stay inside the pieces: a form that is unchanged or not valid yet, a field that
  needs another typed first, a move button at the first or last row, and a control held while its
  own save runs.
- **What a failed read or write means is its error's `kind`**, sorted in one place
  (`lib/errors.ts`): refused, not now, or a fault worth trying again. No screen or piece keeps a
  list of error codes for that, or reads a status number.
- **A screen links to the place that owns a piece of information and does not show it a second
  time.**
- **A shared piece's behaviour is tested once, in the piece** (§7 *Required Frontend Test
  Layers*).
- **A new pattern replaces the old one everywhere, in the same epic** (#1615). The epic that
  brings in a shared component or paradigm converts every call site and deletes the old one before
  it closes. "Migrate as touched" is not allowed: untouched pages keep the old look and new work
  copies them. When that is too big for one PR, the follow-up tickets are opened under the epic
  when the pattern lands, and the old component stays marked as retiring in its story and its
  inventory entry until the last one merges.

What a reviewer asks is `review-triggers.md` §8 *Reviewing for UI conformance*.
What is held today by an export that no longer exists is rows J and K of
`architecture-principles.md` §5 *In transition*.

### Server Data Form-State Hazard

Forms may intentionally create local editable drafts, but they must not mirror
server query data into form state in a way that overwrites user edits on
refetch, route changes, or background refreshes.

Rules:

- Initialize form drafts from server data once per entity identity, not on every
  query result object change.
- Key draft resets by stable entity ids or explicit reset actions.
- Do not use `useEffect` to blindly copy query data into form state whenever
  the query data reference changes.
- If server refreshes should update untouched fields in an active form, document
  that merge behavior and test it.
- Important edit flows must cover the "user typed, query refetched" case when
  the page uses both TanStack Query and local form state.
- `npm run rules:check:form-query-mirror` records a warn-only baseline for
  suspicious `useEffect` state/form writes from query-like dependencies.

### Where Page Code Lives

**One file per section** (owner 2026-11-11, #1615). A page with more than one titled section is a
folder named for the page (`account/my-account/`) holding:

- `<page>-page.tsx`, always named so: the template, its header and its sections, nothing else;
- one `<page>-<section>-section.tsx` per section, with its own reads and actions and its own test
  file.

`rules:check:page-sections` finds pages by that name and fails one that draws more than one
`SectionCard` itself; `scripts/page-sections-baseline.json` lists the pages still to be split, and
only shrinks.

**A helper stays with its page only if removing it would change how something reads or looks and
nothing else, and only that page uses it** (owner 2026-12-31, #4368). It says so in its comment.
Everything else has one home, and it is never a second copy:

| What it is | Where it lives |
|---|---|
| A generic piece, one that knows nothing about the product | `features/shared/ui`, imported from the index and never from a file inside it (`no-restricted-imports`). What the index leaves out is for the other shared pieces only |
| A product piece, one that knows a product concept (a team's name, a contest row) | the `components/` folder of the feature that owns the concept. Every feature imports it from that folder's `index.ts`; what it lands with is *A Page Is Made Of Shared Pieces*, above |
| What the web alone knows of one contest type: its icon, its words, its rules' inputs and their reading | its row in `features/contests/contest-type-table.ts` and its module in `features/contests/contest-rules/`. Nothing else names a contest type: a screen reads the contest answer's own facts (`board`, `entryMethod`, `membersPick`) or asks the row (`no-restricted-imports`; a type-only import is fine) |
| A read | the generated options, given to the page, section or grid (§4 *Generated Query Options*) |
| A write | its one definition in the feature (§4 *Writes*) |
| A form's fields, limits and checks | the shared form, from the generated request schema (*Form State Discipline*, below) |
| A sentence made from API facts, or an enum's words | the display strings, with the facts as values (`ux-rules.md` §16 *Display Strings*), never fragments joined in the web app |
| Turning an answer into rows or cells | inside the piece that draws it, which takes the API's answer. It arranges; it does not rank or pick |
| Which dialog, tab or row is open | the shared frame or list piece |
| Formatting or parsing that draws nothing | a shared helper from the second use on (the rule of two) |
| A rule, a status or a limit worked out | the API (§3 *The web never reworks an API answer*) |

- **UI has no first hand-built copy.** The rule of two is only for helpers that draw nothing;
  anything drawn is a shared or product piece from the start.
- `npm run rules:check:duplicates` fails on any near-identical block in the web app. There is no
  list of copies allowed to stay.
- **Tests follow the code** (`testing-rules.md` §1D *Tests Follow The Code They Test*). They move
  with code that becomes shared and stay with code that stays on the page. Code that is deleted
  takes its tests, test support, fixtures, stories, docs, comments and any rule or inventory text
  that names it, in the same PR.

### Entity Pages: Read-Only View, "My" Page, and Commissioner Tools

- A member-facing list row opens the entity's read-only page (e.g. a squad's
  row in Members opens that squad's page). It never shows edit or lifecycle
  controls, whoever is viewing.
- The viewer's own entity has its own page that they act on (their own squad,
  in the menu by its name), and editing it is a form page of its own (Edit). A link to
  the viewer's own entity's read-only page redirects to the "My" page.
- Managing any entity on someone else's behalf (Manage, inactivate,
  delete) lives on a separate page in Commissioner tools, behind the
  Commissioner tools route guard. The read-only page may link to it for a
  commissioner or root admin; it does not embed those controls.
- Decide what a viewer may do from the league context (`viewer.isMember`,
  `managesLeague`, `isRootAdmin`, `mySquadId`) at the page that renders the
  action. `managesLeague` is the API's answer (root admin or active
  commissioner), as are `seesSetupGuide`, `changeRefusal` (why the league takes
  no changes now), `canLeave`, `canActivate` and the leagues list's
  `commissionerLeagueIds`, `offeredLeagueIds` (what the selector lists),
  `runningLeagueIds` and `runsOnlyInactiveLeagues` (#3169); never rebuild them
  from the membership role or the league's status. Do not scatter ad hoc role checks across subcomponents; pass the
  decision down as a prop.
- Does not apply to quick transactional admin actions on platform-admin list
  pages, where the workflow is search → act → done → next entity. Those use
  modals on the list page instead of a per-entity detail page. Reserve a
  dedicated admin detail page for content that genuinely needs a rich,
  multi-field edit form.

### URL, Cookie, And Store Ownership

- Shareable navigation state belongs in the URL:
  - route params
  - search params
- Persistent default-context state may live in cookies when it influences app
  entry behavior, such as the recent-league routing rule.
- If a shared client store such as Zustand is reintroduced, it is for
  client-side UI/application state, not for server data already owned by
  TanStack Query.
- Do not put route-shaped or shareable navigation state into a client store when
  the URL should be the source of truth.
- Do not duplicate the same state across URL, query cache, and client store
  unless there is a clearly documented reason.

### Pending UI Is Required

- Interactive route transitions, form submissions, and important mutations must
  provide immediate pending feedback.
- Do not leave navigation or submissions visually inert while async work is in
  flight.
- Pending UI can be subtle, but it must be intentional and visible enough to
  avoid double submits and dead-end uncertainty.

### Form State Discipline

- **A form is the shared form in one of its frames** (#4236, owner 2026-12-30). A screen
  gives a frame the request schema, the fields as data, the starting values and the write;
  the frame checks, saves, shows the refusal at the top of the form and asks before changes
  are discarded. There are two frames (*A Page Is Made Of Shared Pieces; A Gap Is
  Raised, Never Built In Place*, above): `FormDialog` and `FormPage`. Once saved, a page's form
  goes somewhere (`then`) or stays and starts again from the API's answer (`savedValues`). Until
  a form has moved onto its frame it stays as the bullets below describe.
  New code does not call `useForm` beside a frame that has moved. What a screen gives and
  cannot give is in the comment on `FormDialog` in `features/shared/ui/form-dialog.tsx`.
  A request that is one of several shapes is given to the form as the generated union: the form
  reads which fields there are, and which are required, from the shape its values are in, and a
  screen writes no rule for it.
- Use React Hook Form for any form with more than two fields, multi-step forms,
  forms with conditional validation, or forms with server-returned field errors.
- Reuse shared Zod schemas or generated request types where they match the
  actual frontend form shape. If the shared contract is missing or ambiguous,
  route that through the backend/shared contract workflow instead of copying a
  local DTO.
- Keep local form-only schemas near the form when they model browser-only input
  state, but convert to generated request types at the submit boundary.
- **A form's bounds are its request schema's.** Every length, range and list
  limit a form checks is read from the shared request schema it submits to:
  reuse the field, `pick`/`extend` the request schema (adding UI-only fields
  such as "confirm password"), or read the bound with `requestMaxLength`,
  `requestMinLength`, `requestNumberRange` or
  `requestMaxItems` (`features/shared/ui/request-bounds.ts`) when the form
  needs its own message or edits the value in another unit (dollars for
  cents). A bound typed as a number drifts: sign-up once refused first names
  between 51 and 100 characters that the API takes. A message quotes the bound
  it read, never a number of its own. `poolmaster/no-literal-form-bounds` fails
  a numeric literal, arithmetic on literals, or a same-file `const` set to one,
  in `.min`, `.max`, `.length`, `.gt`, `.gte`, `.lt` or `.lte` on a zod chain in
  the web app. `.min(1)` on `z.string()` or `z.array()`, which says the field
  must be filled in, is allowed; on a number it is a floor the API owns. The
  lint does not see a bound imported from another file or a comparison outside
  a zod chain (`parsed >= 1`), so a reviewer reads for those.
- A submit handler runs a defined write (§4 *Writes*), never a raw SDK call.

### Component Gallery

- Every component file in `features/shared/ui` has a Storybook story file beside it,
  `<name>.stories.tsx`, showing each variant and state a page may use (#1615). A new shared
  component lands with its story; a deleted one takes its story with it.
  `rules:check:gallery-stories` fails on either gap.
- Stories are dev code, like tests: their example content stays in the story file
  (`rules/testing-rules.md` §1B), nothing under `src` imports one, and coverage leaves them out.
  A story shows the component as a page would use it, with no local styles beyond layout.
  `rules:check:text-styles` skips `features/shared/ui`, stories included, so review enforces
  this half (`rules/review-triggers.md` §8 *Reviewing for UI conformance*).
- Every story file's `meta` carries an inventory entry for each piece it shows (*The Shared
  Layer: Where A Piece Is Described*, below). A new shared component lands with its entry as
  well as its story.
- When a shared component's look or props change, its story changes in the same PR, and
  screenshots for review are compared with the story as well as with the page's before.

### Theme And Styling Discipline

- The active theme is expressed through CSS variables and semantic Tailwind
  tokens. Feature code should use those semantic tokens, not raw color-scale
  classes or literal color values.
- Do not use inline `style={{ ... }}` for theme values such as color,
  typography, border, radius, or shadow.
- Inline styles are reserved for genuinely dynamic values that cannot be
  represented by class names or CSS variables, such as measured positions,
  animation transforms, and third-party widget geometry.
- **Words are gold only on navy** (#4585). On a page or a card, in light and dark mode, words take
  the text colour, and words that are a link are underlined where nothing else says so. The gold fill (`bg-primary`,
  `border-primary`) is not among the theme's text colours, so `text-primary` is no class; the
  `accent` tone of `Text` and `Heading` is gold on navy and the text colour elsewhere. A piece
  that paints its own navy ground says so with `data-surface="inverse"`.
- **The full yellow on a light surface is for a drawn mark, never words** (#4585): an icon
  (`Icon`'s `accent` tone) or a numeral (`AccentMark`, inside the shared layer), always beside
  words that say the same. It is too pale for the 4.5:1 rule, so it is never the only way a fact is
  said. The one exception is a standings count that opens what it counts, yellow by the owner's
  choice, with its button saying the count to a screen reader.
- New reusable theme tokens belong in the theme/shared UI layer before feature
  code consumes them.
- The `poolmaster/no-raw-theme-colors` ESLint rule guards raw Tailwind colour-scale
  classes and literal colours in feature code outside `features/shared/ui/`.
- The `poolmaster/no-arbitrary-type-sizes` ESLint rule guards hand-typed `tracking-[…]` and
  `text-[Npx]` in the same scope: letter spacing and text size come from the theme
  (`tracking-eyebrow`, `tracking-label`, the `text-*` steps) or from `Eyebrow`.
- The `poolmaster/no-inline-theme-styles` ESLint rule guards literal inline theme
  styles for color, border, shadow, and typography properties.
- The brand's colours have one home per medium, kept in step by a test:
  `clients/poolmaster/src/styles/globals.css` for the app, and `BRAND_COLORS` in
  `packages/contract/brand.ts` for everything outside it (system email, link preview
  images, the browser's tab colour). Those read `BRAND_COLORS`, never a hex of their own, and
  a palette change edits both files (`src/styles/brand-colors.test.ts` fails until it does).
- Dark mode is on when the root element carries `data-color-scheme="dark"`; there is no
  `.dark` class, no `dark:` utility and no `prefers-color-scheme` query in CSS.
  `src/lib/color-scheme.ts` sets it from the member's Appearance (Match my device, Light or
  Dark; no choice means Match my device), signed-out visitors follow their device, and a short
  script in `index.html` sets it before the first paint from the choice the browser remembers.
  `globals.css` defines the light theme in `:root` and redefines, in its one dark-mode block,
  every colour role that changes. Dark mode sets roles (`--surface-*`,
  `--text-*`, `--accent-primary`, …), never a raw `--color-*` value. A new colour role needs a
  dark value, or must be built from a role that has one; `src/styles/globals.test.ts` fails
  otherwise, unless the role is listed there as the same in both modes (the navy header bar, the
  silver and bronze medals). Emails and link previews stay light.
- The house type style is set once in the shared layer, not per page. The wordmark, card and
  tile titles (`title-card`), buttons, and the league menu are uppercase; the wordmark and
  titles are also italic. Page titles and section titles that sit on the page stay normal case.
  Every title is a `Heading`: `level` picks the tag and `variant` the look (`hero`, `display`,
  `page`, `section`, `subtitle`, `label`, `eyebrow`, or `card` with a `size`), so no page types a heading's font, size or
  `title-card` class string by hand. Small labels over a title are `Eyebrow`, in label blue (`text-label`),
  or `tone="inverse"` on a navy panel (a `Tile` with `variant="inverse"` or `"inverseDeep"`, never hand-built). The gold pill is a `Chip` with `tone="brand"` (`asChild` when it is a link), and the outlined uppercase tagline pill is a `StatusBadge` with `tone="brandOutline"`. The selected tab is `bg-selected`. A leaderboard's total is a `DataGrid` column of the
  `figure` kind, which draws it in strong figures (`score-total`, condensed, only outside a grid), and a leaderboard's `DataGrid` takes `headerTone="scoreboard"`
  (navy header, gold column names). A `Button` or `LinkButton` used as a row or card, not as a button, takes
  `layout="row"` (sentence case, full width, left aligned, wraps; colour still comes from
  `variant`), and a dropdown menu entry is a `DropdownMenuItem`. A `Button`, `LinkButton` or `DropdownMenuItem`
  takes no `className` at all (#1615, #3163): its look is `variant`, `size` and `layout`, and
  where it sits is the typed `placement` prop (width, space above or after, row end, no shrink,
  sitting in a line of text). A look or a placement the props don't offer is a gap, raised as an enhancement
  (*A Page Is Made Of Shared Pieces; A Gap Is Raised, Never Built In Place*, above).
- **Text styles live in the shared parts; pages pick a part.** A title is a `Heading`, the small
  uppercase line over one is an `Eyebrow`, and every other piece of text is a `Text`: `body`
  (running text), `meta` (the muted line under a name: counts, dates, a team line), `caption`
  (a small aside such as a timestamp), `label` (a column header or field caption, the muted
  eyebrow look), `value` (a number, with lined-up digits) or `strong` (a name that leads its
  row), with an optional `tone` (`muted`, `danger`, `accent`), `weight` (`normal`,
  `medium`, `semibold`, `bold`) and `size` (`inherit` keeps a name inside a larger line at that
  line's size). The header's display type (`wordmark`, `nav`, `displayLabel`,
  `display`) and its dark-band tones are `Text` variants too, and `hoverTone` gives a link its
  hover colour. It takes
  no `className` and no `style` (#4251): the space around words is a `Stack`'s, a `Row`'s or an
  `InlinePair`'s. Words that open a page are a `TextLink`, never a router `Link` with a class. An icon is an `Icon`, whose `tone` colours
  it and whose `size` sets it. **No shared piece takes a `className` or a `style`** (#4251):
  its looks are its named options, and what it holds is laid out inside it.
  `no-page-styling.test.tsx` holds this for every piece the index exports, by its type. A
  title, a name and a label are words (`string`): the icon before them and the (?) after them
  are the piece's `icon` and `help`. An input fills the place it is in, so a page that needs a
  narrower one puts it in a `Row` or a `Grid`, and in a plain `div` with a width only until the
  page takes the shared form. Where a pattern repeats inside
  a composite (`SectionRow`, `PageHeader`'s fact line) the composite owns it, and the page
  passes plain content. Space, rows and columns are `Stack`, `Row`, `Grid` and `InlinePair`, never
  a new hand-typed flex, grid, gap or `space-y-` class; pages keep the rest of the layout classes
  (width, text alignment, wrapping) and never set font size, weight, family, slant, line height, case, tracking,
  figures or any text colour (icons included).
  `rules:check:text-styles` counts those classes in each web source file outside
  `features/shared/ui` against `scripts/text-style-baseline.json`: a file over its entry fails,
  and a file under it fails until its entry is lowered (`node scripts/check-text-styles.mjs
  --update`, which only ever lowers entries), so the baseline only shrinks. A look no variant covers is a gap, raised as an enhancement, never a class on the page.

### Frontend Logging Discipline

- Use the shared frontend logger for diagnostics. Do not add `console.log` in
  application code.
- `console.warn` and `console.error` are reserved for boundary-level fallback
  reporting, error boundaries, and test utilities where the message is
  intentional and user/action context is not sensitive.
- Logger context should be derived from already-loaded app/auth state or query
  cache data. Do not trigger extra API reads only to decorate logs.
- Never log tokens, passwords, raw request bodies, or generated authorization
  headers.

### Environment And Time Discipline

- Runtime environment reads belong in a small config module. Feature components
  should not read `import.meta.env` directly.
- Display formatting lives in one module, `features/shared/ui/format.ts`
  (exported from `@/features/shared/ui`), and nowhere else (#1587). It writes
  places (`formatOrdinal` "1st", `formatPlace` "T2"), whole numbers
  (`formatNumber`), cup points in tenths (`formatCupPoints`), US-dollar prices (`formatMoneyCents`),
  a list a form box reads back (`formatNumberList`), each entry's short code on a board
  (`formatEntryInitials`), and re-exports the date
  formatters. A list that is not a `DataGrid` prints its row count with `rowCountText`
  ("5 of 12 entries"), as the grid does. A count with its noun ("1,000 entries") is a display string with
  `_one`/`_other` forms, given `count` and the formatted number as `n`. Numbers follow the viewer's locale, `useDisplayPreferences().locale`
  (en-US when they have none): a German viewer sees "1.000". A view function
  that writes a number takes the `locale` as an argument rather than fixing one.
  Golf to-par ("-36", "E") stays with the sport scoring definitions. The
  `poolmaster/no-inline-display-format` ESLint rule rejects `toLocaleString`,
  `toLocaleDateString`, `toFixed` and `new Intl.*Format` anywhere else in the app.
  A number that is never shown (an SVG coordinate, a computed width) rounds with
  `Math.round(x * 10) / 10` rather than `toFixed`, so the rule needs no exception.
- Date/time formatting should use the shared `formatDateDisplay` and
  `formatDateTimeDisplay` utilities with the member's `useDisplayPreferences`:
  their time zone, their clock, and English words in their locale's region
  (`englishLocaleFor`). Do not sprinkle raw
  `new Date(...).toLocaleDateString()` or UTC arithmetic through feature pages.
- **A page holds no clock and no interval.** How far off a time is ("2d 14h", "in 6 days", a
  countdown) is worded only by `TimeUntil`, and a read is asked again on a timer only by
  `timedRead` (`src/lib/timed-read.ts`), at the `checkAgainAt` its answer carries. `TimeUntil`
  counts from when that read was answered (`asOfRead`), so a wrong device clock changes nothing.
  It draws nothing once the moment has passed and fires nothing: "Closed", "Under way" and the like
  are worded from a status or fact the API sent. An answer with no `answeredAt` and `checkAgainAt`
  is an API gap, raised and filled there (`architecture-rules.md` §2 *The server says when to
  check again*), never a clock on the page.
- When product behavior depends on an event, league, or user timezone, keep the
  timezone explicit in variable names and tests.
- Frontend HTTP calls must use generated SDK operations from `@/lib/api`.
  Low-level transport exceptions are limited to app infrastructure such as
  generated-client setup, logger transport, and static asset loading. `npm run
  eslint.config.js`'s `no-restricted-globals` / `no-restricted-imports` enforce this.

### The Shared Layer: Where A Piece Is Described

There is no hand-written catalog of the shared pieces (#4253). What a piece is lives beside
its code, in two places, and nowhere else:

- **Its inventory entry**, in the `meta` of its story file (`satisfies GalleryMeta<...>`,
  `clients/poolmaster/.storybook/inventory.ts`): whether it is a primitive or a composite,
  its job in a sentence, when to use it, and when not to with the piece to use instead. A
  piece is named by reference (`{ Tile }`), so an entry cannot outlive its piece, and every
  "not when" names a piece that has an entry of its own. The gallery build refuses a
  `features/shared/ui` story file with no entry, and a product piece in a feature's
  `components/` folder that has no entry or is not on the folder's index.
- **The comments on the component and its props**: the props that matter, what the piece does
  for the page and what a page must not do beside it. The piece's gallery page shows them
  with its options. When to use a piece and when not is the entry's to say, so a comment does not
  repeat it. A component whose comment was written with a "Use it for" and "Do not use it for"
  paragraph keeps it, as what an editor shows on hover; the entry is its short form, and a PR
  that changes one changes the other.

`npm run gallery:inventory` prints every entry as text (`-- composite` or `-- primitive` for
one kind, `-- <word>` to search, `-- tasks` for real tasks worked out piece by piece); the
gallery's first page is the same table. A plan's or a ticket's component table starts from
that output. Nothing built from the entries is committed.

`npm run pages:inventory` is the same for pages (`-- <word>` to search): one entry per row of
the page registry (§3 *Route Constants Clarification*), with the page's key, address, who may
open it, title, description and purpose from its row, then the template, the shared components
and the generated reads and writes it imports, and the menus that name it. Those last lines are
found by following imports from the page's module through the page's own feature folder, so
nothing in them is typed by hand, and a read is listed when a file the page reaches imports it.
It is a printer: nothing it prints is committed and no check reads it. A page's plan states the
same lines for the page as it should be, and this output is what it is compared against.

The shared layer has three levels:

1. **Primitives** own one control or visual pattern, such as `Button`, `Tile` or `Heading`.
2. **Composites** (templates and sections) compose primitives into a repeated shape, such as
   `PageHeader`, `SectionCard`, `FormDialog` or `DataGrid`.
3. **Feature pages** own data fetching, writes and copy, and no business rule (`architecture-principles.md` §2
   *The principles*). They compose the
   first two levels and never repeat page chrome, section frames or dialog footers.

**The section is the unit.** A page is a `Page` holding a stack of sections, each section in
a file of its own (*Where Page Code Lives*, above). A section reads its own data and
draws itself from shared pieces, so it is also the unit that will port to the React Native
app: a section rebuilt there keeps its props and its data, and only its drawing changes.

**A status the API sends as an enum is drawn by `EnumBadge`**, which takes its words from
`enumLabel` and its colour from the one table in `shared/ui/enum-tones.ts`; a yes or no is an
`OnOffBadge`. No feature file maps an enum to a badge colour. **A small table is built from
`SimpleTable`** and its parts, a table that needs search or sorting is a `DataGrid`, and an upload
preview is an `UploadPreviewTable`.

Page shapes that are not a template of their own:

- **An admin list** is a `PageHeader` (with the search box, or one action and the grid's own
  search), then a `DataGrid`. Views go in the grid's `views`.
- **A page whose header names what is read** is a `Page` with `reads`. A header that is fixed
  text stays put, and the section that waits takes the read.
- **An address whose data decides which page it is** (an entry that opens as a bracket, a week's
  picks or a result) is a `PageByRead`: it waits as `Page` does, then draws only the page chosen.
- **A contest's pages** stand on `ContestPageFrame`, and a pick page on `ContestEntryFrame`, which
  takes the picks read itself, so no pick page draws a waiting state.
- **League pages and administration areas** use `NavigationBar` (drawn by the app shell),
  `PageHeader`, settings tabs, a danger-zone `SectionCard` of `layout="action"` rows, and a form page for a
  full-page edit (`rules/ux-rules.md` §12 *League Pages and Commissioner Tools*).
- **A public page someone arrives on from an ad, a link or a search** is a `LandingPage`: the page
  gives its hero as data and states its one action once, and the frame draws it in the hero and in
  the phone's bar. Inside it, and on the other public pages, go `NumberedSteps` or `StepStrip`,
  `FaqList`, `ExpandableTile`, `TimeUntil` and the event page kit in
  `features/event-pages/components`.
- **A card with an action** gives it to `Tile` or `PanelCard` as `foot`, as `actionOf` data. The card
  draws it at its bottom left, so the buttons of a `Grid`'s row line up; no page places it.
  Its title is the card's `title`, in words, with `titleIn` for a card in a named group inside a
  section; no page writes the heading.

The checks that hold the shared layer, each stated by the rule it enforces and listed here
only as an index:

| Check | Fails |
|---|---|
| `gallery:build` | a shared story file with no inventory entry, a component in a feature's `components/` folder with none or left off its index, or an entry naming a piece with none |
| `no-page-styling.test.tsx`, by type | a piece on the shared index, or on a `components/` folder's index, that takes a `className` or a `style` |
| `rules:check:gallery-stories` | a shared component with no story beside it |
| `rules:check:text-styles` | hand-written font size, weight, case or text colour classes |
| `rules:check:card-corners` | `rounded-2xl`, `rounded-3xl` or `rounded-4xl` outside the shared layer |
| `rules:check:titled-tiles` | a `Tile` with a hand-built title instead of a `SectionCard` |
| `rules:check:page-sections` | a page file drawing more than one section itself |
| `rules:check:duplicates` | a new near-identical block in the web app |
| `poolmaster/no-hand-written-query-states` | a hand-drawn loading, error or empty line |
| `poolmaster/no-inline-display-format` | `toLocaleString`, display `toFixed` or `new Intl.*Format` |
| `poolmaster/no-bare-ui-controls` | a bare `<button>`, `<input>`, `<textarea>` or `<table>`; in a folder on `CLOSED_PAGE_FOLDERS`, any raw element outside `components/`, and anywhere in it a comparison with a contract enum member, one passed to `refusalOf`, or a `refetchInterval` (§3 *The web never reworks an API answer*) |
| `poolmaster/no-ad-hoc-more-info` | `InfoPopover` or a hand-built tooltip instead of the four more-info pieces |
| `poolmaster/no-raw-theme-colors` | a raw colour-scale class or a literal colour |
| `poolmaster/no-arbitrary-type-sizes` | a hand-typed `tracking-[…]` or `text-[…px]` |

---

## 6. Generated Client Rules

Import the SDK, enums and display strings from `@poolmaster/contract`; nothing else exists to
import. The SDK's functions and types come through `@/lib/api` (the logger's network sink alone
imports `@poolmaster/contract/sdk` itself, since `@/lib/api` logs through it).

- Never edit generated files directly.
- After backend contract changes, expect generated method names/types to change and update callers accordingly.
- Remove legacy workarounds as the generated contract improves.

### What Agents Must Not Do

- Do not add a parallel manual API abstraction because “it is easier than fixing OpenAPI.”
- Do not keep obsolete `openapi-fetch` or similar legacy helpers alive for new code paths.
- Do not preserve dead compatibility code for removed endpoints or shapes.
- Do not add new pages/hooks that depend on stale contract assumptions.

---

## 7. Testing Rules for React Apps

The runners, the layer table and the MSW rules are in
[`testing-rules.md`](testing-rules.md) — §1 *Testing Tools*, §2 *Test Layers* and §5 *MSW
Rules*.

What follows is the part specific to this app.

### Required Frontend Test Layers

> "We should have tests for behaviors, events, states, etc. But not the actual pixels. In the
> component library." (owner, 2026-12-31)

- **A component test** owns a shared or product piece's behaviour, once, in the test file beside
  it: a case for every state it can be in, every event it raises, every refusal it shows and every
  keyboard path.
- **A screen test** renders the page with MSW and covers only what the page itself decides: which
  data it shows, what it sends, and where an action leads. It does not press Save to see a
  spinner. Until a page is rebuilt on the shared pieces, a state it still draws itself is tested
  there.
- **A helper test** exists only for a helper that stays with its page or is shared and decides
  something, such as which words a value gets.
- A browser journey is a smaller layer on top (`testing-rules.md` §6 *Functional and Browser E2E
  Rules*); frontend confidence is not all pushed into Playwright.
- Each feature folder carries its own coverage floor (90% lines, 85% branches, enforced by `vitest.config.ts`), so a new or changed feature brings its own tests rather than leaning on the rest of the suite. See `rules/testing-rules.md` §1 *Core Testing Standard*.

### Banned Test Patterns

- **An assertion on pixels**: a class name (`toHaveClass`, `className`, `classList`), a computed
  style or a picture comparison. Where a look carries meaning (a tone from a status), the piece
  sets a data attribute and the test reads that.
- **`renderHook` on a hook only one screen uses**, when the screen test can show the same thing.
- **A screen test that repeats a shared piece's Save, busy, refusal or loading behaviour.**
- `vi.mock('@/lib/api-client')` or equivalent module-level replacement of the runtime API client for new tests
- direct mocking of generated SDK response objects in a way that invents shapes not present in exported types
- assertions that only check copied path strings
- low-value tests that lock in obsolete manual-client behavior

### Acceptable Cleanup

It is acceptable to remove or replace tests when they enforce old architecture, as long as the resulting coverage is higher-signal and aligned with current patterns.

### Frontend Test Data Rule

Fixtures belong in test files and test helpers only — §2 above, and
[`testing-rules.md`](testing-rules.md) §1B for the exact paths. The frontend-specific
requirement: **tests must use the exported contract shapes from the generated SDK and
types.** Do not invent an alternative test object shape the application never really
receives; a test that passes against a shape the API cannot send proves nothing.

---

## 8. Accessibility and UX

- Follow `rules/ux-rules.md` for first-draft UX decisions and PoolMaster-
  specific interaction conventions.
- Use semantic HTML.
- Preserve keyboard accessibility.
- Use accessible shadcn/Radix primitives correctly.
- Provide clear empty and error states.
- Avoid interaction dead-ends and no-op buttons.
- Do not ship UI actions that do nothing.

---

## 9. Stable Automation Selectors

UI surfaces that participate in automation must expose stable machine-oriented selectors. Do not make browser automation depend on changing copy, marketing text, or translated visible labels.

### Required Selector Strategy

- Interactive controls used by smoke/E2E or repeated UI automation must expose a stable selector:
  - prefer `data-testid` for buttons, links, panels, banners, tabs, and cards
  - keep semantic `id` attributes for form inputs and fields
- Page-level anchors should expose stable `data-testid` markers for the main hero, primary CTA, page title, form shell, and other high-value landmarks.
- Reusable features should use consistent selector prefixes by domain, for example:
  - `league-create-submit`
  - `contest-create-hero`
  - `sign-up-email`
  - `selection-room-available-panel`
- New web/admin UI code should add these stable selectors as part of implementation, not later as test-only cleanup.
- If a DOM element may need to be addressed from browser automation or app-side JavaScript, give it a stable selector when the component is created.

### Selector Naming Rules

- Use lowercase kebab-case.
- Prefer domain-oriented names over presentational names.
- Name by product meaning, not current copy text.
- Do not encode translation text in selector names.
- Do not generate random test IDs from props unless the entity itself has a stable identifier.
- Do not generate runtime-random GUIDs/UUIDs for DOM selectors. Tests and automation need stable deterministic selectors that do not change between renders.
- If JavaScript needs to target an element directly, use a stable semantic `id` or stable `data-testid`, not a random identifier.

### Testing Rules

- Browser smoke/E2E should prefer `getByTestId()` or stable input `id` selectors over visible-copy selectors.
- React Testing Library tests do not follow the selector strategy above: they query by role and label. See `rules/testing-rules.md` §6 *React Testing Library Selector Rule*.
- In browser E2E, only assert visible text when the test is explicitly about copy, localization, accessibility wording, or user-facing content.
- In browser E2E, do not use headings, button text, or link text as the primary selector for automation-critical navigation if a stable machine selector can be provided.
- Treat stable selectors as part of the UI contract for the active PoolMaster web app.

### Exceptions

In browser E2E, it is acceptable to assert visible copy when:

- verifying the actual content shown to the user is correct
- verifying accessibility names intentionally
- verifying localized strings intentionally

But those tests should still avoid using copy text as the only way to find critical UI elements when a stable selector exists.

---

## 10. Review Checklist for PoolMaster Web Changes

Before finishing frontend work, verify:

1. Is the page/hook using the generated client rather than a new manual wrapper?
2. Are there any local API-shape interfaces that should be removed?
3. Are loading/error/empty states present?
4. Did the refactor remove stale no-op UI or mock fallbacks?
5. Do tests use MSW where request wiring matters?
6. Do automation-critical UI elements expose stable `data-testid` or `id` selectors?
