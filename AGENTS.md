# PoolMaster Agent Instructions

`AGENTS.md` is the canonical entry point for coding-agent instructions in this repository.

All agents working in this repo should:

1. Read this file first. Claude Code loads it every session through the `@AGENTS.md` import
   in `CLAUDE.md`; other agents read it directly. Then read `rules/architecture-principles.md`
   before any plan, build or review. It is one page: the principles, the order a rule is
   enforced in, the target shape, and what is in transition. It wins where another rules file
   disagrees.
2. Treat the files in `rules/` as the detailed source of truth for architecture, implementation, testing, and workflow requirements. Each rule is stated in exactly one place; everywhere else cites it as `rules/<file>.md §N *Section Name*`.
3. Use the task skills in `.claude/skills/` for the work they name. They sequence a task and point at the rule that governs each step; they do not restate rules.
4. `.claude/rules/` holds a few short, path-scoped reminders that Claude Code injects
   automatically when it opens a matching file — the Non-Negotiables below, at the moment
   they apply. They carry no policy of their own; each one cites the rule it summarises.
5. Keep `CLAUDE.md` as a thin import of this file rather than maintaining duplicate policy text elsewhere.

## Non-Negotiables

- **Never modify application code to make a test pass or fail predictably.** No mock data, fake data, fallback sample payloads, hardcoded API responses, synthetic defaults, "test mode" branches, swallowed errors, or test-only code paths in production source. Mocks/fakes/fixtures live exclusively in test code. See `rules/testing-rules.md` §1B *Forbidden Application-Code Patterns*. The `poolmaster/no-mocked-api` ESLint rule enforces the module-mocking half in CI.
- **Defect-fix slices must include a failing test before the fix.** The slice must demonstrate that a test reproducing the defect fails on the broken code, then passes on the fixed code. See `rules/testing-rules.md` §3 *Defect Verification Protocol*.
- **Every test name states the behavior and its expected outcome**, specifically enough that a reader knows what breaking it would mean. No issue, use-case, or business-rule ID is required — that requirement was struck. See `rules/testing-rules.md` §1A *Test Self-Documentation*.
- **One global solution, never one sport's.** Never design or build for a single sport or league (no "NBA-only" path). Every feature works the same for all sports and leagues; there may be more than one global path, chosen by a property any league can have (a provider, a scoring family, a match format), but each is global. Every active league gets its data through a provider (a licensed feed, or the push provider of loaded documents); a league with none stays off. Plans and reviews reject sport- or league-specific special cases. See `rules/workflow-rules.md` §1 *One global solution, never one sport's*.
- **Rules live in the model, not in code.** Everything the product knows and decides is in the domain model: no data, metadata, enum, list or other static content outside it except display strings, and what cannot change while the app runs is a static definition, which is part of the model. A feature is designed from the model outward (`rules/architecture-principles.md` §2 *The principles*). Identify things by id, code or key, never by name or array position; never build or parse id strings; a fact about a particular sport, league or season is a model row or column, not a constant, `Record` or branch; every derived fact is computed once and read everywhere, so the web app reads what the API decides rather than re-deriving it. The web app holds no domain values at all (no option lists, ranges, limits, defaults, thresholds, penalties or scoring numbers); it owns only display strings and pure layout constants. See `rules/domain-model-conventions-rules.md` §17 *Rules Live In The Model, Not In Code*.
- **Layers point one way, and nothing reaches around them.** Route, service, port, adapter. No business logic in the web app or the API layer (routes, handlers, mappers): a rule is a domain function and a service applies it. Only adapters hold the database client and only the composition root builds them; a service holds no database client and no job queue; a route file builds nothing; the web imports only the contract (generated SDK, enums, display strings). New code adds no use of the old paths, even where old code still has them. See `rules/architecture-principles.md` §4 *The target shape* and §5 *In transition*.
- **One way in, and no shadow implementation.** Every way of entering data (a screen, an upload, a skill, a workflow, a script, a bulk load, a pushed feed) calls the API, a pulled feed runs inside it, and each reaches the same service, validation, model, events, jobs and audit. Nothing outside the API opens a database connection to enter or change business data; migrations, environment resets and test set-up that cannot reach QA or production are the stated exceptions. A proposal for something new names the existing route and service method it reuses; a second path to the same data is refused. Reuse is for the same question: a different question about the same data is a new named call by its owner, never a wider use of the one that exists (`rules/architecture-rules.md` §5 *Every data call says what it is for*). See `rules/architecture-principles.md` §2 principles 15 and 16 and §4 *The target shape*.
- **Structure before policing, and no new guard without review.** A rule is held by the model, the API contract, structure, a type, a startup refusal or a real-path test before any lint rule or check script. No new baseline, allow list or marker. A new cross-cutting pattern, lint rule, check, guard, generator or gate gets an architecture review before any build. See `rules/architecture-principles.md` §3 *How a rule is enforced* and `rules/workflow-rules.md` §2 *Architecture review before a cross-cutting change*.
- **A page is made of shared pieces; a gap is raised, never built in place.** A screen is built from the composites in `features/shared/ui` and builds no form, dialog, button row, message, state, table or layout of its own. Where the pieces do not cover something, the build stops on that point and raises an enhancement, a new shared component or an in-page exception, each UX-reviewed and approved before it is built. The UX and architecture reviews together approve an enhancement or a new component that follows specs the owner has approved; a product choice, a new look and every in-page exception are the owner's. The shared piece merges before the page that uses it. One Save per page. See `rules/react-ui-rules.md` §5 *A Page Is Made Of Shared Pieces; A Gap Is Raised, Never Built In Place*.
- Fix the real architecture and contract problems first; only adjust tests after the production behavior is correct.
- Keep OpenAPI, shared DTOs, mappers, generated clients, and frontend/backend usage in sync.
- Update the GitHub issue (status, comments) when working against an existing epic or slice. A plan lives on its epic issue as narrative; it does not carry task tables, and there are no plan files in the repo (see `rules/workflow-rules.md` §1 *Plans live on the epic issue* and §1 *GitHub Issues is the canonical task state*).
- Keep documentation and rules in sync when architecture, workflow, or testing patterns change.

## Read the Rules Your Task Touches

`rules/` is far too large to read end to end before a slice, and doing so is not
useful — attention spent there is attention not spent on the change, and a directive nobody
can follow is one that gets ignored wholesale. Read by task shape instead.

The **Non-Negotiables** above apply to every slice regardless of what it touches.

| If the slice… | Read |
|---|---|
| Adds or changes a backend route, service, DTO, or mapper | `service-rules.md` — §4 *DTOs, Mappers, OpenAPI*, §7 *Error Handling*, §11 *Backend Logging*; `architecture-rules.md` §2 *Contract-First API Architecture* |
| Adds or changes a list, a by-id read, or what either returns or loads | `architecture-rules.md` §2 *A list answers summaries; an id answers the detail*; `service-rules.md` §4 *Contract Documentation Requirement*, *List Envelope Discipline*; `testing-rules.md` §9B *Query Scaling Tests*; a list page, `react-ui-rules.md` §4 *A list page reads its list once* |
| Changes the Prisma schema, a domain type, or an enum | `domain-model-concepts.md`, `model-change-rules.md`, `domain-model-conventions-rules.md`, then the backend row above |
| Adds a sport, a sport league or a contest template (setup) | the `add-sport` skill; `ux-rules.md` §12 *League Pages and Commissioner Tools* item 12 (setup names, defaults, the How to Play and Contest types pages); `architecture-rules.md` §4 *Sport extension*, §6 *Manual-testing seed data goes through the admin API* (each league's last-season test data file) |
| Adds or changes an event page (`/play/...`) or its link preview | the `add-event-page` skill; `ux-rules.md` §13 *Event Pages* |
| Adds or changes a sport photo, a contest type picture or a link preview image | the `update-pictures` skill; `ux-rules.md` §14 *System Email* item 5, §13 *Event Pages* items 5 and 6 |
| Adds or changes a system email | the `add-email` skill; `ux-rules.md` §14 *System Email*; `docs/EMAIL-DELIVERY.md` |
| Touches domain entities, or the ask uses domain words (squad, team, entry, pick, field, release, submit, settle) | `domain-model-concepts.md` — what each entity is, what it is called on screen, and what the verb means in the model |
| Touches `clients/poolmaster` | `react-ui-rules.md` — §3 *API Integration*, §4 *TanStack Query*, §5 *State, Effect, Form* (first *A Page Is Made Of Shared Pieces; A Gap Is Raised, Never Built In Place*); `ux-rules.md`; `poolmaster-webapp-rules.md` |
| Adds or changes tests, or plans or reviews a ticket's tests | `testing-rules.md` §2 *Which tests a change needs* (the table of every test type, its purpose and when it is required), §1A–§1C and §3 always, plus the section for your layer: §4 contract verification, §5 MSW, §6 functional/browser E2E, §9/§9A integration depth and isolation, §9B query scaling |
| Adds a module, port, adapter, mapper, or has one module call another | `architecture-rules.md` §5 *Project Structure and Layer Boundaries*, §4 *Service Topology* (follow-up work goes through the domain event handler map; results needed now are a service call) |
| Adds a follow-up to a change, or a new kind of change | `architecture-rules.md` §4 *Follow-up work is a domain event handler*; `testing-rules.md` §8 *Domain Event Handler Testing* |
| Defines product behavior, use cases, or screens | `poolmaster-webapp-rules.md`, `ux-rules.md` |
| Proposes a new cross-cutting pattern, lint rule, check script, guard, marker, generator, CI gate or test gate | `architecture-principles.md` §3 *How a rule is enforced*; `workflow-rules.md` §2 *Architecture review before a cross-cutting change*. No build before the review's verdict |
| Changes process, plans, tracker state, or rules themselves | `workflow-rules.md` — §0 *Document Lifecycle*, §6 *Branching, Review, Merge*; `working-style.md`; a plan that moves facts into the model, the `plan-an-epic` skill and `workflow-rules.md` §1 *Grounding a plan in code before it is reviewed* |
| Adds or changes a repository adapter or port, a query, a call to another module's reader, or a service or job's writes | `data-access-rules.md` §1 *The rules and their checks* (each data-access rule, where it is stated and what checks it); `architecture-rules.md` §5 *One function per question*, *Every data call says what it is for* and *What shares a transaction*; `testing-rules.md` §9C *Every Query Runs In A Repository Test* |
| Adds or changes a fixed list of facts keyed by an enum (what a contest type, scoring family, plan feature, job type, finding kind or slot kind is), or anything that reads one | `domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition, read through a port* |
| Reads a provider feed: adds or changes an adapter, a sync, or code that needs a real-world fact | `domain-model-conventions-rules.md` §17 *Feed fit: right source or none, and a mismatch is raised, not bridged* and *Real-world facts are fed or entered, never inferred* |
| Raises a question to the owner, claims a settled plan or model decision cannot express a real case, or reviews such a claim | `workflow-rules.md` §1 *Name the kind of every question* and *Raising a gap in a settled plan or model*; a gap about seeds, matchups or results, `domain-model-conventions-rules.md` §17 *Real-world facts are fed or entered, never inferred* |
| Touches CI, deployment, or infrastructure | `architecture-rules.md`, `workflow-rules.md` §3 *Required Local Validation Before Push*; a Terraform change also `workflow-rules.md` §6 *Applying Terraform* and the `apply-terraform` skill |
| Lands a Dependabot PR, changes `.github/dependabot.yml`, or upgrades a dependency | the `dependency-updates` skill; `workflow-rules.md` §3 *Required Local Validation Before Push* |
| Is iOS or Android work | `mobile-rules.md` — one React Native app with Expo, not built or scheduled |
| Is a review of someone else's diff | the `review-a-pr` skill; `review-triggers.md` — §2 for what the author should have disclosed, §5 *Reviewing for performance cost* when the diff has a performance surface, §9 *Reviewing for hard-coded rules* always, §10 *Reviewing against the ticket: omissions and leftovers* for a ticketed PR |

**Before you plan, build or review anything that reads, writes or works out a fact**, look
up who owns it: the model's comment in `packages/core-api/prisma/schema.prisma` (what each
table is definitive for, where each field comes from, and PENDING REFACTOR where it is
moving), the concepts and for-now product choices in `rules/domain-model-concepts.md`, and the
concept→owner index in `packages/shared/domain/README.md`. In Claude Code, opening or editing code
that uses a Prisma model shows its `///` comments and concepts text (`.claude/hooks/model-context.mjs`). Call the owner;
never clone, re-derive or re-source the fact. A planner names the owner in the ticket, an
implementer calls it, and a reviewer rejects a diff that computes a fact its owner already
gives (`domain-model-conventions-rules.md` §17 *One computation per fact*).

**Before any push**, `workflow-rules.md` §3 defines the required gate set, and
`testing-rules.md` §3 says what a failing gate means for a test. Neither is optional
regardless of task shape.

**If your task isn't on this list**, route by the same principle: read the rules governing
the layer you are changing, plus `testing-rules.md` for whatever you are testing. When a
rule scanner fails, read the section it names — the scanner output *is* the routing hint.

**Rarely needed:** `product-requirements-rules.md` governs the pre-implementation
definition layers — discovery, refined requirements, tech specs — and is written to be read
as skip-by-default. Most work here is incremental and skips all three; the narrative goes in
the epic's plan instead. Reach for it, and the `define-a-feature` skill, only when framing a
genuinely new product surface with new actors or domain concepts.

## Task Skills

Guidance is organised by the **task being performed**, not by a role performing it. A role
tells an agent what it is not allowed to know; a task tells it what order to do things in.

| Skill | Use when |
|---|---|
| `add-endpoint` | Adding or changing a Fastify route — the DTO → mapper → route → regenerate → contract-verification chain |
| `model-change` | Changing the Prisma schema, a domain type, or an enum. Classify the blast radius first |
| `add-frontend-feature` | Building anything in `clients/poolmaster` |
| `add-sport` | Making contests possible for a new sport or scoring family: refine, registry entry, scoring family, then reflect on the skill |
| `add-event-page` | Adding an event page and its link preview: settle the offers, seed them by migration, write the copy, draw the preview image, check it on QA |
| `add-email` | Adding or redesigning a system email: settle audience and timing, the key and migration, the renderer from the shared pieces, the notice that queues it, tests, and a preview in a real inbox |
| `load-test-data` | Loading the committed test data sets onto a site through its API (after a QA reset, or locally): check the sets, send them as a root admin, read the report, run again as scores come due |
| `set-bracket-seeds` | A postseason's seeds the feed does not send, or the bowls and title games a feed names no place for: read the empty seats or the slot's feed games, find each in the league's published bracket or schedule, write them through the root admin API, and check the findings and ready check clear |
| `update-pictures` | Adding or changing a sport photo, a contest type picture or a link preview image: check, crop, note the source, redraw, and see it live on QA |
| `release-check` | Before a push or PR, and when a gate fails |
| `fix-broken-ci` | CI is red: find the run that matters, match the known causes, fix the cause |
| `land-a-pr` | Merging an approved, green PR: trial-merge main, settle generated files and migrations, re-run lint, squash with the right closing keywords, close out |
| `run-local-stack` | Running the whole app in an agent's container with test data, for screenshots, phone-width reviews or the browser E2E suite |
| `apply-terraform` | A change under `infrastructure/terraform` needs applying to an environment: the copy-paste steps the owner runs on their machine, and the post-check |
| `dependency-updates` | The Monday dependency run, or a Dependabot security PR midweek: land each Dependabot PR through the gates, review and merge spacing, set aside an update that breaks, propose new major versions to the owner |
| `review-a-pr` | Reviewing someone else's PR: read the plan, the ticket checklist and the diff, apply the general pass and every lens the diff has a surface for, always the hard-coded-rules lens, tick every ticket line, test layer and retired name against the whole branch, and post the findings on the PR |
| `plan-an-epic` | Writing or revising a plan and its slice tickets: each fact's model home, the generated list of code that reads it, tickets as checklists (scope, retires, readers, tests), retired names registered, then review against the code and an owner re-map after every split |
| `wide-scan` | The repeating whole-codebase pass, or a scan the owner asks for: a suite of scans (model drift; redundancy; feed fit; data access; final facts; with the hard-coded rules sweep), each a findings document labelled Model, Logic/API, Feed or Timing with a fix in the same kind; files a ticket for every real defect after searching open and closed issues, open PRs and the decisions log |
| `scan-hard-coded-rules` | Run when the owner asks: a sweep of the whole codebase for hard-coded per-league facts, name and id-string matching, positional lookups and facts computed in more than one place, reported grouped with the model home for each |

Each skill is a sequence and a set of traps. The authoritative policy stays in `rules/`,
and skills cite it as `rules/<file>.md §N *Section Name*`. A skill must not point at a plan,
an issue, an ADR, or a source line number — all four disappear or drift, and
`rules:check:skill-references` enforces it. The reasoning is in `workflow-rules.md` §2
*Skills cite rules, and nothing that can disappear*.

### Reviewing

Review is one pass, sequenced by the `review-a-pr` skill, with lenses applied when the diff
has the matching surface (the hard-coded-rules lens always applies to production source):

- `/code-review` — correctness, the general pass
- `review-triggers.md` §5 — performance cost
- `review-triggers.md` §6 — security
- `review-triggers.md` §7 — architectural fit
- `review-triggers.md` §8 — UI conformance, for a diff that adds or changes a screen
- `review-triggers.md` §9 — hard-coded rules, for **every** diff that touches production source
- `review-triggers.md` §10 — the ticket against the whole branch (every checklist line, test layer and retired name), for **every** PR that implements a ticket
- `review-triggers.md` §11 — data access, for a diff that adds or changes a data call (two questions per call: is it the function meant for this purpose, and does the caller use everything it returns; a "no" blocks the merge; a list also answers for what its rows carry and load), or touches an adapter, a port or a service or job's writes

`/security-review` covers general security classes; §6 covers what is specific to this
codebase. What a PR must *disclose* is `review-triggers.md` §1–§4, which is a different
question from what a reviewer looks for.

Important:

- `AGENTS.md` and `rules/` remain the canonical shared contract.
- Skills sequence work; they do not redefine or contradict repo-wide policy.
- Cross-cutting workflow requirements such as checking the tracker and validating slices remain required for all agents.
- Frontend implementation should be driven by reviewed plans, generated SDK/types, and documented API contracts rather than backend implementation details.
- Contract meaning, API documentation quality, and model-change implementation remain backend-owned responsibilities.

## Workflow Expectations

- Check whether the work is already tracked in GitHub Issues (an epic's plan is on the epic), and update the relevant issues as work starts and finishes. Plans are narrative only — they do not carry task rows.
- At the start of a resumed session, re-read `rules/working-style.md` to restore the expected collaboration style and continuity defaults before implementing.
- When a refactor changes architecture, testing patterns, or developer workflow, update the matching `rules/*.md` files in the same effort.
- Do not maintain competing instruction sets across `AGENTS.md`, `CLAUDE.md`, `rules/`, and `.claude/skills/`.
- Treat `requirements/` and `tech-specs/` as design inputs and handoff artifacts; GitHub Issues is the live execution/refinement tracker, and an epic's plan on the epic issue is the narrative execution context.
- **Web-app-only tickets in an opted-in UI epic target the open `ui-batch/<n>` branch, not `main`**, and land on `main` in batches, per `rules/workflow-rules.md` §6 *UI batch branches*.
- **Every change goes through a PR; not every PR needs a review.** `main` refuses direct pushes (no bypass). Narrative plan updates during execution, research docs and trivial doc fixes take the fast lane: a PR the author merges once green (about two minutes), with no review, per `rules/workflow-rules.md §6` *What skips the PR flow*. Substantive plan, rule, ADR, or persona changes go through review — and when in doubt, the agent asks the user (per *Substantive plan or rule change — ask before fast-laning*).

## Documentation Expectations

- Update `README.md`, package READMEs, and feature READMEs when the change affects architecture, setup, scripts, endpoints, or tests.
- Update service/module docs when adding or materially changing backend endpoints.
- **Doc updates ride with the code change that triggered them.** When a slice changes user-visible behavior, public API, setup, or tests, the matching doc update lands in the *same* PR — not as a follow-up doc-only PR. The issue is not closeable until both are in the same merged commit. See `rules/workflow-rules.md §6` *Docs ride with code (Definition of Done)*.

## Quality Gates Before Commit

The gate list is `rules/workflow-rules.md` §3 *Required Local Validation Before Push* — run
every command on it before pushing. It is deliberately not copied here: five copies of it
once drifted apart. Image and publish workflows are CI-only follow-up signals.

Commits run a staged-files ESLint hook. When it fails, fix the error; never use `--no-verify`. See the
same section, *The pre-commit hook*.

## Repo Map

- `packages/`: backend services and shared packages
- `clients/`: PoolMaster web app and mobile clients
- `tests/`: unit, integration, and functional coverage
- `requirements/`: product discovery inputs, overview artifacts, and refined product requirements
- `tech-specs/`: technical specification artifacts for approved features
- `rules/`: detailed policy and architecture guidance — the one canonical home per rule
- `docs/`: operational reference (CI, logging, email, domain operations) and `docs/adr/`, the Architecture Decision Records
- `.claude/skills/`: task skills — how this repo does a given kind of work
- `.claude/rules/`: path-scoped Non-Negotiable reminders, auto-loaded by Claude Code
- `infrastructure/`: deployment and environment assets
