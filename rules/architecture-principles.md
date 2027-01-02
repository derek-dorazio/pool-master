# Architecture Principles

One page, read before any plan, build or review. Every other rules file cites it. Where an older
section of another rules file disagrees with this page, **this page wins**, and the slice that
lands the matching structure rewrites that section (§5 lists them).

## 1. What we are building toward

A member can set up, enter, follow and settle a contest, for every sport and league, the same
way. Work is ranked by whether it moves that. A defect found by running the app (the full-season
suite, a browser journey, a person) outranks a finding from a code scan.

## 2. The principles

**The rule, stated once (owner, 2026-12-31).** No business logic in the front end or the API
layer. No data, metadata, enum, list or other static content outside the domain model, except
display strings. If it cannot change while the app runs, a Static adapter loads it; otherwise
nothing is different.

- **The API layer** is the routes, their handlers and the DTO mappers: they check access, call
  one service method and shape the answer. A mapper shapes and renames and never derives. What
  the web may do with an answer is in `react-ui-rules.md` §3 *The web never reworks an API
  answer*.
- **A rule is a domain function; a service applies it.** A rule that can be stated on values
  already loaded (a check, a refusal, a derived fact, a status move, a limit) is a pure
  function in the shared domain. A service owns only what to load and through which port, in
  what order, in which unit of work, and what follows (events, jobs, audit); it decides
  nothing a domain function could decide. This binds new code. A rule already inline in a
  service moves in the slice that touches that rule, and is a ticket otherwise
  (`domain-model-conventions-rules.md` §17 *Finding one is a ticket, not a footnote*).
- **Facts are named types with relationships, read through a port.** A table when the fact can
  change while the app runs; a definition loaded by a Static adapter from a code package when
  it cannot. Both are first-class parts of the model (`domain-model-conventions-rules.md` §17
  *A fixed set of facts is a definition, read through a port*).
- **Enums and their orders are part of the domain model.** They are kept in the contract
  package only so that the web can import them, and are imported, not read through a port.
- **A feature is designed from the model outward.** A plan says what it adds to or changes in
  the domain model before it names a route or a screen (`workflow-rules.md` §1 *What a plan
  contains*). Once the model and the API are settled, no layer keeps its own copy of a rule or
  a mirror of a model object.
- **Very few exceptions,** and the whole list is in one place
  (`domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition, read through
  a port*, **What is outside the domain model**). Anything not on it is in the model.

The numbered principles below say how that is held.

1. **The model matches the business.** Every business fact has one row or column that is
   definitive for it. Rules live in the model, never in constants, names, positions or branches
   (`domain-model-conventions-rules.md` §17 *Rules Live In The Model, Not In Code*). One global
   solution, never one sport's.
2. **The backend owns the business.** Each status has one transition table and one writer. Each
   derived fact has one owner, which computes it in the transaction of the write that changes it.
3. **One computation per fact.** A fact is computed once and read everywhere. A change to a
   fact changes the API and the web in one PR and deletes the old path.
4. **The web invents nothing.** It imports only the contract: the
   generated SDK, the enums and the display strings. The only client-side rework is a user's own
   sort and filter in a data grid. A screen that needs a fact it cannot import gets it as an API
   field, added in the same ticket.
5. **Everything is typed.** Routes, DTOs, jobs and their payloads, configs, profiles, settings.
   No `any`, no cast across a contract gap, no `Json` for a known shape. A mistake that can be a
   compile error is one.
6. **Structure before policing.** A rule is enforced by the first step of §3 that can hold it.
7. **Standard before custom.** Prefer what the framework, the compiler or a well-known tool
   already does over a mechanism only this repo has. Every custom mechanism can drift, and every
   new session has to learn it.
8. **No grandfathering.** No baselines, allow lists or excuse comments. A new rule starts at
   zero findings, so the code is fixed first. A real exception is declared in the model or the
   type where it lives, never in a list.
9. **Cross-cutting concerns have one home.** Authentication and authorization, transactions,
   the clock, logging, errors, caching and job starts are each declared at the edge and enforced
   in one place. Feature code never re-implements one.
10. **A write is one transaction.** A request or a job commits everything or nothing. Follow-up
    work is a domain event recorded in that transaction, never an inline call or a queue call
    from a service.
11. **Layers point one way.** Route, then service, then port, then adapter. Only adapters hold
    the database client. Only the composition root builds adapters. A service holds no database
    client and no job queue, and a route file builds nothing.
12. **Tests prove behaviour on the real path.** A defect gets a failing test first. Test data is
    produced by the code that owns it. Application code is never bent for a test.
13. **Delete as you go.** A change removes what it replaces in the same PR: the old path, the
    rule, the marker, the list, the doc line.
14. **One home per statement.** A fact about a table lives in its schema comment, a cross-table
    concept in `domain-model-concepts.md`, a rule in one rules section. Everything else cites it.

15. **One way in.** Every way of putting data into the product, a screen, a file upload, a
    skill, a GitHub workflow, a script, a bulk load from a scrape or a screenshot, calls a
    route of the API, and a provider feed arrives through a job or a webhook the API itself
    runs. Each of them calls the same service, so every entry is checked by the
    same validation and written by the same model, the same transaction, the same events, jobs
    and audit. A new way in is a new caller of an existing route. Where the caller cannot use
    that route as it is (a file instead of a form, a machine instead of a person), it gets its
    own route with its own declared access, and that route's handler calls the same service
    method the first one does. Nothing outside the API process opens a database connection to
    enter or change business data (§4 lists the three exceptions), and no caller carries its
    own copy of a rule.
16. **Reuse before a second implementation.** Before anything new is built, its proposal names
    the existing path that already does the job (the route, the service method, the job, the
    event) and shows the new work is a caller of it or an extension of it. A second path to the
    same data, with its own parsing, checks, writes or job, is a shadow implementation: it is
    refused in review, and one found in the code is a defect that is deleted, not maintained.

## 3. How a rule is enforced

Use the first step that can hold the rule. A later step is allowed only when every earlier one
cannot, and the proposal says why.

1. **The model:** the bad state has no row or column to live in.
2. **The API contract:** the web is sent the answer, so it has nothing to compute.
3. **Structure:** who is handed what by the composition root, and what a package exports.
4. **A type.**
5. **A refusal at startup** (a route with no access declared does not register).
6. **A test on the real path** (the route table test, a journey, a repository test).
7. **A standard lint rule**, or the one dependency-direction rule.
8. **A custom lint rule or check script**, with a written reason steps 1 to 7 cannot hold it. It
   starts at zero findings and takes no markers and no list.

New code adds no allow marker of any word, under an old rule or a new one. The markers and lists
that exist are decided by their tickets (`workflow-rules.md` §3 *Allow markers*). The only lists a
change may still add to are the retired-names registry, which is a countdown of work an open
ticket owns and is deleted when its epic closes, and a new sport's one definition export in the
frozen sport registry (`workflow-rules.md` §1 *Grounding a plan in
code before it is reviewed*).

npm workspaces link every package at the repository root, so "package A may not import package B"
cannot be held by the compiler alone. One dependency-direction rule (step 7) holds it. That one
rule replaces the custom import scans.

## 4. The target shape

```
schema.prisma (model, /// docs)
  adapters      the only code holding a Prisma client, each repository on its owner's tables only;
                named reads and named commands; raw SQL only in the lock module
  ports         interfaces in domain terms
  services      one use case = one transaction; own every rule, validation and state move;
                raise domain events; hold no Prisma client and no job queue
  routes        path, schemas, declared access; receive services; build nothing; no logic
  OpenAPI       generated from the routes; the generated SDK is the contract (built, never committed)
  web           SDK + enums + display strings only; shows answers
```

- **One composition root** builds every adapter, once, in the builder of the one owner of its
  tables, on a client that holds that owner's tables and no other. The lock code and the unit
  of work, which belong to no owner, are built by the root on the full client. It hands each
  module's service factory the owners' named readers and writers, never an adapter or its client
  (`architecture-rules.md` §5 *The service, layer by layer*, **One owner loads each kind of data**).
- **Code-only data is part of the domain model.** A fixed set of facts (what a contest type
  is, what a scoring family stores) is a named definition type, read through a port, whose
  adapter loads it from a code package instead of a table. No list or branch keyed by an enum
  holds such a fact outside it (`domain-model-conventions-rules.md` §17 *A fixed set of facts is
  a definition, read through a port*, **In the model, in another form** and **What is outside
  the domain model**).
- **Follow-up work** is a domain event in the write's transaction, then the handler map, then a job.
- **A job starts three ways only:** a domain event's handler, a sweep or an admin or webhook route
  that the composition root handed a starter, or a running job's own return value (its next run
  and its fan-out), queued by the runner.
- **Every route declares who may call it** (`access`), and one enforcer checks it.
- **The API is the only way in.** A screen, a skill, a workflow and a script are all callers of
  the generated SDK or the HTTP API, with a session or a token for a declared role. What holds
  it: a workflow or a skill is given an API credential and no database credential, so it has no
  connection to open; inside the API only the composition root builds a database client; and a
  route file receives services and builds nothing, so a new route cannot bring its own writer.
  Three kinds of program connect to a database without going through the API, and no other:
  1. the migration runner, which seeds setup facts only (definitions, Seasons, mappings,
     template rows), never results, fields or member data;
  2. the environment resets (the QA reset, the local and test database resets), which rebuild
     a database and enter no business data;
  3. test set-up, in an environment with no credential and no network path to QA or
     production. `testing-rules.md` keeps moving that set-up to the code that owns the data;
     a test that sets up through the database today is not a violation of this page.
- **A way in for machines is still a route.** A bulk load, an upload or a pushed feed is a
  route with its own access role, whose handler hands the same service the same command a
  screen would, one item or many. Its results show in the same sync runs, findings and audit.

## 5. In transition

The code is moving to §4 in five approved moves (Derek 2026-12-14), row F holds the one-way-in
principle he set the same day, whose removal tickets follow, and row H the list and detail
shapes he set on 2026-12-28. Until a move lands, the code
it replaces still exists. **New code follows this page now**: it adds no new use of anything in
the right-hand column, and a slice of the move deletes that column when it lands.
Move B, the backend boundary (#3004, #3154), has landed: its row is gone, and the
dependency-direction block in `eslint.config.js` holds it (§4).

| Move | Lands | Until then, add no new |
|---|---|---|
| A. The full-season suite is the stability gate | Suite green on `main`, played there once per three backend merges for now (#4650; before that, and again after it, green and required on PRs that touch the API; `workflow-rules.md` §6 *The season suite before merge*); a browser contest-setup journey per contest type | Scan, lint rule, check script, marker scheme, baseline, review lens or PR template, until moves B to E land. The exceptions are the dependency-direction rule moves B and D add, which replaces custom scans, and the report scripts of the `wide-scan` repeating pass (owner 2026-12-26), which gate nothing (`workflow-rules.md` §1 *Wide scans report, and ticket every real defect*) |
| C. Route access (#3161) | `access` on every route, one enforcer | Per-route auth hook, public path list entry, authorization opt-out |
| E. One owner per state; services get no queue (#3152, #3160) | A transition table and one `move` method per status; computed columns written by their owner's method only; job fan-out and re-queue as return values | Write of a status or computed column outside its owner; queue call from a service (the types refuse it: services get `JobRequests` at most, #3152) |
| F. One way in (owner 2026-12-14) | Every script, skill and workflow that enters or changes business data calls the API; no database connection outside the API except the three kinds §4 *The API is the only way in* lists | Script, skill step or workflow that opens a database connection to write business data (today: the suites' database set-up, #3291); second parser, validator or writer for data a route or the feed's writer already takes (today: the unused mock feed provider package, #3292; the test data loader's own engine and the test-only route branches, #3290; the paste-upload routes, #3283; and root-admin value routes with their own write code for a fed column, which epic #3280 folds into each fact's one writer: #3281, #3284, #3285, #3286, #3287) |
| G. Fed values and admin overrides (owner 2026-12-14, ADR 0016) | One writer per fed fact with a required source; `AdminOverride` and one decision function; leagues with no licensed feed loaded through the push provider | Waived-finding hold of an admin's value (gone for kickoffs and period scores, #3281); test-event-only guard on a result route; `??` fall-through between a fed and an entered value; source column that freezes a whole event; a second way of loading a league is row F's; a root admin action shipped without its consequence (`service-rules.md` §4 *A root admin action answers its consequence before it is taken*); a confirm sentence the web words from counts it works out itself. Epic #3280: the override row and decision function #3281; results #3284; participant and event details #3285; field row #3286; tier freeze #3287; push provider #3282; provider per sync kind #3288 |
| H. A list answers summaries, an id the detail (owner 2026-12-28, `architecture-rules.md` §2 *A list answers summaries; an id answers the detail*) | The builders and contest entries (#4084), contests (#3980), then the leaderboards and the detail views opened from one, under epic #4085. The contest lists and the viewer's own entries list answer Summary rows since #3980 (`ContestSummaryDto`, `MyContestEntrySummaryDto`), and all of `modules/contests/routes.ts` is on the typed route declaration. Every other list of today waits in #4094. A change to a waiting list adds nothing the rule refuses (no new child join, aggregate, count, optional field or second list), and the list is not converted until that ticket is taken up. This row is the only record of them | List row that is the whole entity, carries child rows, or has a field only some routes fill; count or total on a list with no approval; `include`, `expand` or `view` parameter; second list in a list envelope; new route file not on the typed route declaration; count of a list on a page that does not show it; page that reads the detail once per row |
| I. One shared write action in the web app (#3613, #3452; `react-ui-rules.md` §4 *Writes*) | Every write on `apiWrite` or `apiStep` and `useWrite`; `useInvalidatingMutation`, its layout-effect ref and `useMutationActionWorkflow` deleted by the closing PR; the pick screens' quiet "Saved" line | `useInvalidatingMutation` or `useMutationActionWorkflow` call; hand-written `mutationFn`; toast, dialog close or log line wired in a screen's `onSuccess`. A file is one style at any commit |
| J. Shared pieces own the press (#4236, owner 2026-12-30) | `Button` given its `action` runs the write: busy, the question a one-way write asks, the confirmation and the refusal are the button's, and a form or dialog frame places its own Save and Cancel. A shared piece's action slot and a `RowActionsMenu` take `actionOf` data, which names the standard button each action is, and the piece draws it (#4255); a row or slot action that saves takes the same `action`, and `DeleteButton` is the page's delete (#4301). Each slot's `ReactNode` half (`SectionRow` `actions` and `aside`, `SectionCard` `trailing`, `PageHeader` `actions`, `HeroTile` and `ExpandableTile` `actions`, `Notice`, `EmptyState`, `ErrorState` and `StatusPage` `action`) leaves with the page group (#4266 to #4273) that moves its last caller (#4251), and so does `actionOf.opens`'s `tone: "danger"`, which stands for a question a page still draws itself. `StartEntryButton` stays for League Home's rows and heroes, over the one press `useStartEntry` gives a slot as data (#4593), until #4267 and #4272 move them. `Button`'s `isLoading` and `disabled`, every `pendingLabel`, and `useWrite` as a feature import leave with their last caller. `Switch` given its `action` saves its own flip (#4254). A tier's pick rows save through `PickChoice` (#4243); the budget pick screen keeps the page's own pick save with its guess of the lineup (`lineupRulesFor(...).applySelection`), and the room page's hand-built Submit waits for a tier pick through `useIsWaitedOn`, until the pick screens (#4271) take the API's row facts (#3451) and the form's Submit (`FormPage` given `submits`, which holds its button itself, #4301); `getNextSelectedParticipantIds` then stays only for a setup preview's trial picks | `isLoading`, `disabled` or a hand-swapped busy word on a `Button`; `pendingLabel`; a `useWrite` call in a feature file where a shared piece takes the write; a refusal, confirm dialog or open state a page draws around its own button or its menu row's `opens`; a new caller of a slot's `ReactNode` half for an action, or of `actionOf.opens` with `tone: "danger"` or with a handler that writes; a question's count, list or reason worked out on the page instead of read by `asks.consequence`; a `Switch` with `onCheckedChange`; a pick save or a guess of a lineup held by a page; a `useIsWaitedOn` call in a feature file |
| K. One form (#4236, owner 2026-12-30) | A form is the shared form in a frame: the screen gives the request schema, the fields as data, the starting values and the write, and the frame does the rest. There are two frames, the form dialog and the form page (`react-ui-rules.md` §5 *A Page Is Made Of Shared Pieces; A Gap Is Raised, Never Built In Place*). `FormDialog` and `FormPage` are on the shared form; `HandWiredFormPage` (the page frame before it), a card with its own form and `DetailEditModal` each become one of the two, then root admin's hand-held form state. Save, Create, Cancel, Close and Try again are placed by a frame and are not exported to features. `PublicInviteJoinPage` draws a join page's form from data (#4242); its `handWiredForm` holds only the co-owner invitation's sign-up form, until the sign-up form is on the shared one (#4266). `FormModal`, `HandWiredFormPage`, `formPageSave`, `handWiredForm`, and `useForm`, `zodResolver` and a hand-written form schema in a feature file leave with their last caller | `FormModal`; `HandWiredFormPage`; `handWiredForm`; `useForm` or `zodResolver` in a feature file whose frame has moved; a form schema written by hand beside a generated request schema; a field's label, error, busy and clear-the-refusal lines written on a screen |
| L. Shared pieces wait on their reads (#4241, owner 2026-12-30) | `SectionCard` given `reads` runs them and draws loading, failed and empty through the one `useReads` and `ReadStates`; `Page`, `PageByRead`, `ContestEntryFrame`, `LandingPage` and `PublicInviteJoinPage` (#4242) take `reads` the same way; so does `FormDialog`, for choices read only when it opens (#4583); `Page` owns a page's outer element, gap, not found and no access, `FormPage`'s included; the grid (#4246) follows. `PendingPage`, `PageHeader`, `LoadingState`, `ErrorState` and `refetchFailed` stop being feature imports with their last caller | Hand-written loading, failed or empty branch in a section; `isLoading` or `isError` read by a section to draw a state; a hand-typed page wrapper or a not-found branch on a page made of a header and sections; an HTTP status read in a feature file to draw a state |
| M. One navigation (#4236, owner 2026-12-30; `ux-rules.md` §5 *Moving around: one bar, three levels*) | The app shell draws the bar and its rows from one menu per mode and the page on screen (#4309, #4375); each mode moves in one PR that removes the old piece from every page in it. All three modes are on it, and `LeagueMenu`, `ToolsArea` and `PageHeader`'s `tabs` are gone. `PageTabs` and `PanelTabbedCard` stay only for their in-page callers until each one's page ticket moves it (#3289, #4266, #4271, #4272). A list's views are the switch in its title bar (`views`) | A new caller of `PageTabs`; tabs drawn for a list of records; a tab look inside a section; a page that styles or places its own navigation; a page that renders `NavigationBar` or passes navigation items, a mode or a chosen item; a page that draws a back link to its list or a breadcrumb trail to its area |
| N. Fixed facts are definitions behind a port (#4418, owner 2026-12-31; `domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition, read through a port*) | Contest types first (#4419), which builds the generic reader and the static adapter; then scoring families (#4420, done), plan features (#4421, done), background job types (#4422, done), finding kinds and finding actions (#4423, done), slot kinds (#4424, done) and pricing profiles (#4427, done). Each list keyed by one of those enums is deleted in the PR that moves its fact onto the definition. Error codes (#4434, epic #4437): `ApiErrorDefinition` and the one kind-to-status table are on main and every answer's status already comes from its code's kind; the per-module error classes, their `statusCode` fields, and the handler `catch` blocks that translate them stay until each area's ticket (#4449 to #4456) deletes them, with `modules/squads` converted as the example | `Record`, `switch` or helper keyed by a product enum that holds a fact; second list beside a definition; function that takes a bare code to answer a fact once its set has a definition; error class that carries a `statusCode`, HTTP status at a throw site or in a handler, or handler `catch` that turns a thrown refusal into an answer (new code throws `CodedError`) |
| O. Shared pieces take words, not drawings (#4251) | A title, name, label or description is a `string`, and anything beside it is a named option. A value, a status or a line of facts is a `Fact`, and `FactValue` draws it: `PageHeader` `facts` and `status`, `HeroTile` `eyebrow`, `SectionRow` `value` (with `valueNone` for having none, and `rowValueOf` for a read the card does not wait on). Still open to drawn content, each until the page group that moves its last caller: `SectionRow` `value` (no page passes a drawn one now), `PageHeader` `meta` (My team, #4268, and the root admin pages), `PageHeader` `description` (the contest page's notes line, #4270), `PageHeader` `status` (#4266 to #4273), a `help` of several parts (its page's group); and `ConfirmDialog` `description`, until the question that reads its consequence (#4261, in the root admin phase) | Element passed to one of these; new shared piece whose words, facts or status are a `ReactNode` |
| P. One registry of pages (#4368, #4375, owner 2026-12-31; `react-ui-rules.md` §3 *Route Constants Clarification*) | A page's address, guard and name are one row in `features/app-shell/navigation/pages`; the router, `pathTo`, the menus and the tab title are derived from it. Still standing, each until its step: the named path builders in the feature folders, which call `pathTo` and go when their callers move to it; addresses typed in page files; a row's `purpose`, optional until each page group's last PR writes its pages' and the last group's PR makes it required; four old-link pages kept as rows because removing them edits page files (the points race's, the contest leaderboard's, the plan's edit page and a participant's); the public event page's old address, which the API still answers (#4447); and `pathTo` answering a plain `string`, until the shared link pieces take the branded `AppPath` (#4375 step 4) | A new address typed outside the registry; a new named path builder; a route added to the router by hand; a menu item with a label or an address; a page that sets the tab title or a description tag; a new page with no `purpose` |
| Q. A page file draws no raw element (#4374; `react-ui-rules.md` §5 *A Page Is Made Of Shared Pieces; A Gap Is Raised, Never Built In Place*) | `CLOSED_PAGE_FOLDERS` in `eslint.config.js` names the page folders that are finished, and `poolmaster/no-bare-ui-controls` refuses every raw element in them outside `components/`. In the same folders, `components/` included, it refuses a page's own logic on an API answer as far as lint can see it (#4399; `react-ui-rules.md` §3 *The web never reworks an API answer*). The last PR of each page group (#4266 to #4273), of the app shell (#4397) and of the root admin phase adds its folder. When the list is all of `features/**` except `shared/ui`, it goes and the block names `features/**`; the class and section checks it replaces, with their baselines, go as each one's count reaches zero (#4368, #2825) | Raw element in a page or section file, in a folder on the list or not; a single file, or a folder with findings left, on the list; a component in a `components/` folder without a story, an entry and a line in its index |
| S. Form helpers leave the shared index (#4373, `react-ui-rules.md` §5 *Form State Discipline*) | `formText` and the `request*` bound readers of `request-bounds.ts` are on the `features/shared/ui` index only for the hand-written forms; a screen on the shared form needs neither. Each page group removes its own imports of them as it lands, and they leave the index with the last hand-written form (row K) | A new import of `formText` or a `request*` bound reader by a screen on the shared form |
| T. The pick preview and squares claim facts come from the API (#4683) | Built directly after the Squares page and pick preview rebuild. Until then three interims stand in the web: `nextTrialIds` works out the roster preview's next trial lineup (the roster preview takes no `change`), `toPreviewWeek` reshapes the game preview's answer into the pick screen's week, and the squares board picks the entry a commissioner claims for by default | A new caller of `nextTrialIds` or `toPreviewWeek`, or a second place that picks an entry to claim for |

Sections of other rules files that describe the old mechanisms (baselines and ratchets, allow
markers, the per-route gates) stay accurate
about code that still exists, and are rewritten or deleted by the slice that removes the
mechanism (principle 13). They are never a reason to add to it.

## 6. A new cross-cutting idea is reviewed before it is built

A new or changed pattern, convention, lint rule, check script, guard, marker, list, generator, CI
gate, review lens, test layer, package or module boundary, or any change to how auth,
transactions, jobs, events, caching, the clock, errors or logging work, gets a short note and an
architecture review **before any build** (`workflow-rules.md` §2 *Architecture review before a
cross-cutting change*). A feature or a defect fix that follows the existing patterns does not.

A proposal for a new tool, screen, upload, skill, workflow, loader or integration also says, in
its note, which existing route and service method it calls (principles 15 and 16). If it needs a
new route, it names the service method that route shares with the existing one. A proposal that
reads or writes the database from outside the API, or repeats a parse, a check or a write the
API already has, is answered stop.
