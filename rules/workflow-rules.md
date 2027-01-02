# PoolMaster — Workflow Rules

## 0. Document Lifecycle (Governing Rule)

> **One source of truth per concept. Working documents are deleted when the work ships. What a table or column means goes in its `///` comment; concepts that span tables, and product choices that hold for now, go in `rules/domain-model-concepts.md`; ADRs are for architecture only. Git history is the archive.**

The repository uses layered artifacts. Each artifact has a clear lifetime and a single canonical purpose. Do not duplicate content across layers — reference instead.

### Durability tiers

| Tier | Artifact | Lifetime | Purpose |
|---|---|---|---|
| Permanent | `rules/*.md`, `.claude/skills/**/SKILL.md`, `docs/adr/*.md`, `AGENTS.md` | Months–years | How we build here; who does what; what the model means (`rules/domain-model-concepts.md`); why we chose an architecture |
| Permanent, model | The `///` comments in `packages/core-api/prisma/schema.prisma` | Life of the table | What one table or column means, where its facts come from, and its odd cases (what a null means) |
| Permanent, derived | `CLAUDE.md`, `.claude/rules/*.md` | Life of the rules they cite | Loading mechanics for Claude Code only. `CLAUDE.md` imports `AGENTS.md`; each `.claude/rules/` file is a short path-scoped summary that cites `rules/` and owns no policy — see §2 *Task Skills* |
| Permanent, local | Code comments at the implementation site | Life of the code | Why *this* code is shaped this way — hidden constraints, non-obvious invariants, mechanisms that would surprise a reader |
| Permanent | Top-level `requirements/product-requirements/*.md` — `domain-concepts.md`, `roles-and-actors.md`, `navigation-and-entry-points.md`, `glossary.md` | Months–years | What is *true* about the product: domain invariants, actors, information architecture. Durable despite the directory name — a relocation to a home named for what they are is tracked, not yet done |
| Feature-life | `requirements/product-requirements/features/<feature>/` | Weeks–months (during active feature development) | Product intent for a *major* feature; retire/delete when the feature stabilizes |
| Slice-life | The epic issue's plan (its body, or a comment the body links) | Days–weeks (a single feature reorg or major effort) | Narrative execution context; closes with the epic. Not a file in this repo — see `§1` *Plans live on the epic issue* |
| Drafting | Project files `designs/<issue#>-<short-name>/` (outside the repo) | Until its issue closes | Working files for one issue: plan drafts and reviews, HTML mockups, screenshots, scan reports, spikes. Never cited as the record. See §1 *Working files* |
| Pre-implementation | `tech-specs/features/<feature>/` | Up to ship | Technical framing before implementation; **deleted** when the implementation lands |
| Live | GitHub Issues | Hours–days | Current task state, slice list, status. Not a file in this repo — see `§1` |

### Governing rules

1. **One canonical home per concept.** If you're writing the same thing in two files, pick one and link from the other. Business rules live in `requirements/.../business-rules.md`. Task status and task lists live in GitHub Issues. Architecture decisions live in `rules/` or `docs/adr/`. What a table or column means lives in its `///` comment; concepts that span several tables and product choices that hold for now live in `rules/domain-model-concepts.md` (its *Not in the model* and *Deferred Concepts* sections for the choices), edited when they change. The generated SDK + domain types are the API contract. The code + tests are the behavioral spec.
2. **Short-lived artifacts reference long-lived ones, never the reverse.** Plans reference rules, not vice versa. A permanent document never cites a plan as current truth; what it needs from one moves into a rule, the concepts doc, the schema's `///` comments, a code comment or (for architecture) an ADR. The `plans/` folder is retired; when a permanent document must cite an old plan file as history, the citation carries its own retrieval command — `` `git show <sha>^:plans/NN-name.md` ``, where `<sha>` is the commit that deleted it — so it survives the deletion; a citation of a plan's *content* as current truth is a sign that content belongs in a rule, an ADR, or a code comment instead. `rules:check:plan-references` (warn-only: CI prints its findings but does not fail on them) flags a `plans/NN` reference under `docs/`, `rules/`, `requirements/`, `tech-specs/`, `AGENTS.md`, `CLAUDE.md`, or any `README.md` under `packages/` or `clients/` whose plan is absent and which has no such command within three lines. Accepted ADRs are exempt: they are immutable, and git retrieval is the accepted path for their history. Find the deleting commit with full history (`git log --all --diff-filter=D -- 'plans/NN-*'`); a shallow clone reports nothing and makes a plan that existed look like one that never did.
3. **Delete on ship, don't archive.** A plan lives on its epic issue and closes with it. When a tech spec's implementation lands on main, the spec is deleted, and any durable decision made in it moves to its permanent home first, or it is lost with the spec. Git preserves history; `git show <sha>:path/to/file` retrieves any prior version. Archival directories are anti-patterns — files in the tree get read.
4. **ADRs are for architecture only.** An Architecture Decision Record in `docs/adr/` captures a choice about how the system is built (a cross-tier pattern, a tool or platform, where a kind of rule lives) together with the alternatives it rejected. A product choice is not an ADR, however deliberated: what the product does or deliberately does not do, such as "no multi-event field pools" or "a tiered contest covers one event", is a choice for now and goes in `rules/domain-model-concepts.md`, where it is edited when it changes. A process choice goes in this file; a hard boundary future work must respect is a rule. Once accepted, an ADR is immutable; supersede it with a new one rather than editing.
5. **Rules absorb what plans learn.** If a plan introduces a durable pattern (a new convention, a hard boundary, a reusable approach), update `rules/`, the concepts doc or the schema's `///` comments (or, for an architecture choice, write an ADR) in the same effort. Don't leave the pattern only in the plan — nobody reads a closed epic.
6. **Delete-on-ship applies to production source too.** When a replacement UI,
   route, service, helper, or workflow ships, remove the superseded production
   source in the same slice unless a follow-up issue explicitly owns the
   retirement. Dead source files are not harmless; future agents read and copy
   them.
7. **Route knowledge to where its reader will already be standing.** Code
   comments are a first-class layer of this model, not an afterthought below
   `rules/` and `docs/adr/`. Each layer answers a different question for a
   different reader:
   - **Code comment** — *why is this code like this?* Read by whoever opens the
     file, which is exactly the person positioned to break it.
   - **`rules/*.md`** — *what do I do?* Read by someone doing work in this area,
     and only if they remember the rule exists.
   - **Top-level `requirements/product-requirements/*.md`** — *what is true about
     the product?* Domain invariants, actors, information architecture. Read by
     someone who needs to know how the product behaves, independent of how it is
     built. (These files are durable despite living under a directory named for
     inputs. Relocating them to a directory named for what they are is tracked
     separately and does not change their durability.)
   - **`///` comments and `rules/domain-model-concepts.md`** — *what does the
     model mean?* One table or column in its `///`; a concept that spans tables,
     or a product choice for now, in the concepts doc. Read by whoever plans,
     builds or questions model code, and shown to them where they open it.
   - **`docs/adr/*.md`** — *why is the system built like this?* Architecture
     only. Read by someone questioning the approach, including the alternatives
     that were rejected.

   Three cuts separate these:

   **Comment vs rule** — does the knowledge constrain code that **exists** or code
   that **has not been written yet**? A comment can only reach the former. "Always
   use the shared logger" is a rule; it governs files not yet created. "This
   interceptor must run before X because Y" is a comment; it governs this file.

   **Rule vs product truth** — does it say *how we build* or *what is true*? "Prefer
   a new page over another tile" is a build convention, so it is a rule. "A user
   belongs to a league if and only if they own a team in it" is a fact about the
   product that would hold under any implementation, so it belongs with the
   product-truth layer. Invariants, actors, and deliberate absences live there;
   an absence — "there is no league-level Members page" — is invisible in code and
   has nowhere else to go.

   **Anything vs an ADR** — is it a choice about how the system is *built*, with a
   viable alternative rejected? Then the rejection is the value, and an ADR holds
   it. A product or model choice with rejected alternatives is still not an ADR: it
   goes in the concepts doc, with its reason in a sentence, and changes there.

   Prefer a comment when the constraint is bounded by specific files someone must
   open to break it, and tests catch violation. Prose in `rules/` that describes
   one mechanism in one place is the weakest option available: nobody doing
   feature work will read it, and it drifts silently because nothing forces a
   revisit. A comment versions with the code and appears in every diff that
   touches it.

---

## 1. Plans and the Issue Tracker

### Plans live on the epic issue

- **A plan**, when the effort warrants one, is the narrative of an epic: scope, rationale,
  architecture, site maps, settled decisions, open questions, references. It lives **on the epic
  issue**: in its body, or in one comment the body links to when the body is the slice list.
  Plans do **not** contain task tables; the epic's sub-issues are the task list.
- **No plan files in the repo.** The `plans/` folder is retired: a plan in the repo outlived its
  epic, and one in project files was invisible to agents working in the repo. Agents read a plan
  with `gh api repos/{owner}/{repo}/issues/{n}` (and `/comments`).
- **Drafts and mockups** are written in project files under `designs/` while a plan is being
  worked out and reviewed. Once approved, the plan text is posted on the epic and the epic
  is what tickets, builders and reviewers cite. A mockup the plan relies on is shown in the epic
  as an image (a screenshot of an HTML mockup), not only as a path to a project file.
- **Citing a plan.** A code comment or rule that needs a plan's reasoning names the epic's plan
  (`the #931 plan §3`), never a file path. What must outlast the epic moves to its permanent
  home before the epic closes (*When an epic closes*, below).

### Pick the right shape: issue / epic / epic with a plan

Not every effort needs all three. Match the shape to the work.

- **One issue, no epic.** Single-slice work: a typo fix, a small bug fix, a one-file refactor, a routine dependency bump, a single follow-up. The issue body and its comments carry all the context needed.
- **One epic issue + sub-issues, scope only.** Small efforts (≈2–3 slices) with no architectural narrative. The epic body carries scope and sequencing; each sub-issue carries its own slice context.
- **Epic issue with a plan + sub-issues.** Major efforts: feature reorgs, new feature areas with site maps, cross-cutting refactors, anything that benefits from diagrams, authority models, tile-to-destination mappings, or a "settled decisions" section.

Give an epic a plan when:

- It grows past about three slices.
- A non-obvious architectural choice is being made.
- The narrative would benefit from a Mermaid diagram (GitHub renders them in issues), a site map, or a structured pattern explanation.

### What a plan contains

- **Purpose** — why this effort exists
- **The domain model first** — what the effort adds to or changes in the domain model (objects, relationships, facts, each with its owner), written before any route or screen is named. The API and the screens follow from it; a plan that starts from a screen or an endpoint is not ready for review (`architecture-principles.md` §2, the rule stated once)
- **Governing principles** — link to relevant rules/ADRs
- **Site map / structural references** (where applicable)
- **Architecture or pattern narrative** (authority models, URL structures, etc.)
- **Tile → destination mapping** (for reorgs; these are structural, not status)
- **Settled decisions** — one line each, the model and design decisions the plan builds on, so an implementer or reviewer can trace a suspected gap against them (*Raising a gap in a settled plan or model*, below)
- **Open questions** (unresolved product/contract calls)

What a plan does **not** contain:

- Task tables with slice numbers, status columns, or Done markers
- Duplicated rule text
- Per-slice completion notes (those live in the issue's closing comment)

### GitHub Issues is the canonical task state

- Every active slice is a sub-issue of its epic.
- Status transitions happen on the issue as work starts and completes: assign it when starting, close it when done.
- Slice context, scope changes, and closeout notes go in issue comments.
- When a slice closes, the plan is not edited — the issue's closing comment captures the execution record. The plan is edited only when scope, architecture, or open questions change.

### When an epic closes

- Durable patterns and decisions the plan established are codified **before the epic closes**, in whichever layer fits per `§0` governing rule 7: the schema's `///` comments for a fact about one table or column, `rules/domain-model-concepts.md` for a concept that spans tables or a product choice for now, `rules/` for conventions that constrain code not yet written, `docs/adr/` for an architecture choice with rejected alternatives, or a **code comment at the canonical implementation site** for a mechanism that is fully encapsulated and test-guarded. An epic whose plan introduced a convention without codifying it somewhere is not ready to close.
- A well-placed code comment satisfies this requirement. It is often the *better* choice for a self-contained mechanism: `rules/` prose describing one implementation in one place is read by nobody doing feature work and drifts silently, while a comment is read by whoever opens the file and moves with the code. See `packages/shared/openapi/nullable-to-3-1.ts` for the reference example.
- Its working folder is then deleted (*Working files*, below).
- **The close checklist.** The thread that closes an epic ticks these on the epic, in a closing
  comment, before closing it:
  1. The epic's full-season suite row passes, where it has one.
  2. Every lasting fact the epic settled is in its home: the schema's `///` comments or
     `rules/domain-model-concepts.md` (or one of the other layers in the first bullet).
  3. Its retired names and its "used to mean" lines are removed. `node
     scripts/check-retired-names.mjs --close-epic <n>` removes the epic's entries from
     the retired names files and refuses while any of them still has a use, so a name must
     have no use left in production source before the epic can close. It also refuses while a
     "Used to mean …; now … (#<n>)" line naming the epic is left in `schema.prisma` or the
     concepts doc, and lists each one: delete them in the same PR.
  4. The plan comment on the epic is final: it says what was built, not what was planned.
  5. The working folder is deleted through the close card (*Working files*, below).
- **Retired names and changed meanings last as long as their epic.** Each retired name's
  owner line names its epic first (`"epic #1917: #2006 (9): …"`; a ticket with
  no epic is its own epic), and each changed meaning is one line in exactly the form "Used to
  mean …; now … (#<epic>)", so the close check can find it. While the epic runs they stop old
  names and old meanings coming back; once it closes, the code and the docs say only what is
  true now, and git keeps the history.

### Working files

Drafts, reviews, mockups, screenshots, scan reports and spikes are working files. They live in
project files, never in the repo, and each belongs to one issue:

- **One folder per issue:** `designs/<issue#>-<short-name>/` (`designs/2749-bye-seats/`). No
  loose files at the top of `designs/`; work with no ticket yet (a new scan) gets a tracking issue
  first. The issue names its folder ("Working files: `designs/2749-bye-seats/`"). A slice
  works in its epic's folder, which goes when the epic closes, so closing a slice never deletes
  files the epic still needs; a ticket with no epic has its own folder.
- **Nothing in the folder is the record.** Before the issue closes, what must outlast it moves to
  its permanent home: the plan onto the epic, a model meaning into the schema's `///` comments or
  `rules/domain-model-concepts.md`, a rule, an architecture ADR, and a mockup a rule relies on into the repo as an image. An issue reopened after
  its folder is gone loses nothing that matters: its record is on the issue.
- **At close, the folder goes.** A project-file delete cannot be undone, and a thread's safety
  mode refuses it without the owner, so the thread that closes the issue posts a one-tap decision
  card ("Delete `designs/2749-bye-seats/`? Issue closed") and deletes on the owner's tap.
- **Weekly sweep, the backstop.** The weekly dependency run lists every folder whose issue is
  closed and was closed at least 14 days ago (read from GitHub, never assumed), and puts them on
  one card. A folder whose issue is open, reopened or unreadable is never offered; a folder or
  loose file with no issue number is listed for the owner to place under an issue or delete. The sweep normally finds
  nothing: a hit is a close-out that was missed.

### Tracker conventions: epics, slices, sizing, naming

**Epics vs slices.** An epic issue represents a major effort (a feature reorg, a new feature area, a cross-cutting refactor). Each sub-issue is a single committable, validatable slice — typically one commit. If a "slice" naturally needs more than one commit, it's actually two slices.

**Sizing.** Aim for slices that close in 1–3 hours of focused work and produce one coherent commit. Layer-granularity is the default unit (schema + migration is one slice; service + repo is another; DTOs are another; mappers are another; route schemas are another; each test layer is a separate slice when meaningful coverage is being added). Bundle layers in one slice only when the layers are trivially small.

**Naming.**
- Epics: short imperative noun phrase that names the effort. Examples: "Root admin elevation", "Test data hygiene", "Contest event feed integration". Avoid date prefixes or internal version numbers.
- Slices: short imperative phrase describing what the slice produces. Each title should make sense without reading the parent epic.

### Grounding a plan in code before it is reviewed

A plan that moves facts into the model is two lists: each fact and its model home, and every
place in the code that reads the fact today. The second list is what the league model plan
lacked. Three review rounds read the plan against itself, so they never saw a reader the plan
had not named, and a later pass over the code found about seventy. So, for every plan or
ticket that adds, changes, moves or retires a fact:

- **Generate the readers; never recall them.** For each name the plan retires (a column, a
  field, a constant, a helper, a registry entry, an enum value), `git grep -nw` it across
  `packages/`, `clients/poolmaster/`, `tests/`, the e2e journeys and `scripts/`, and paste
  the hits, grouped by owning slice, into the ticket's *Readers* section. A fact held under
  no single name (the current year worked out from the clock, a round found by position)
  gets the search that finds it, from `review-triggers.md` §9, and its hits.
- **Search both sides, by meaning as well as by name.** A new answer retires no name, and the
  web's copy of a fact goes by another one: the API gained `canEnter` while the web kept
  `isContestFull`, and no search by name found it. So for a fact a screen shows or decides,
  run `review-triggers.md` §9 items 5 and 13 (a second computation; the web reworking an
  answer: a clock comparison, re-sort, recount or role check) over the screens that show it,
  and list every web reader and every web or server copy of the computation.
- **This comes before the plan reviews.** Reviewers get the plan, the tickets and the reader
  lists, and check each list against the code, not the plan against itself. A plan review
  that cites no code has not done this.
- **Register each retired name in its ticket's own file, `scripts/retired-names/<ticket number>.json`**,
  with its epic and owner ticket under `$owners` (`"epic #E: #T: <its model home>"`) and `null` for its count, then run
  `node scripts/check-retired-names.mjs --update`, which measures the count and writes it; a count is never typed. One file per
  ticket, so two PRs do not edit the same lines. A name new to the whole set, listed there, needs no entry in
  `scripts/baseline-raises.json`: the ticket's file in the diff is the declaration. The old single file,
  `scripts/retired-names.json`, is still read and takes no new names; its entries leave as their epics close. From then
  on `rules:check:retired-names` stops new readers appearing while the slices are built, and the
  entry goes when the epic closes (*When an epic closes*). This file is a countdown of work an
  open ticket owns, not an exception list: every entry names its ticket, only counts down and
  is deleted at the epic's close, so it stands under `architecture-principles.md` principle 8.
  A new change may declare three things in `baseline-raises.json` and nothing else: a retired
  name, a new sport's one definition export in `scripts/sport-registry-frozen.json` (the
  `add-sport` skill), and a moved file's entry under its new path, at the same count or lower,
  with the old path's entry removed. The move and the entry are in the same PR, and the old path
  no longer exists; a file split in a move may spread its count over the new files, but the sum
  may not grow. None excuses a finding.
- **Re-map owners after every split.** When a ticket is split or merged, one pass checks that
  each plan line and each reader hit has exactly one owning ticket. A line that was carried
  "by slices 7 and 8" is carried by neither.

### A slice ticket is a checklist

The ticket body is the one statement of what the slice does. Review comments on a ticket
(a final review, a code pass) are folded into the body as they are agreed, never left as
comments that override it, because an implementer reads the body. The body has these
sections, each a list of lines the PR can tick:

- **Scope** — each change, with the model home for each fact it moves.
  A line that adds or changes a repository method names the question it answers and for whom
  (its name), its cases when its query forks, and the production caller of each case, so the
  plan is checked against `data-access-rules.md` §1 *The rules and their checks* before the
  code is (`architecture-rules.md` §5 *One function per question*).
- **Retires** — each name the slice deletes, and **Readers**, the generated hits for each
  (above). The slice is done when none is left, or each one left is a line with a linked
  deferral ticket. Both cover **both sides**: every web reader of a fact the slice adds or
  changes, and every web or server copy of its computation. A change to a fact (a response
  field, a route, or a server rule a screen shows) is one full-stack change, made in one PR
  (`architecture-principles.md` §2 principle 3, *One computation per fact*).
  **Readers also runs the other way: what this slice reads.** For each piece of data a Scope
  line needs, the section names the data call it uses and that call's owner, or the new named
  call the owner adds for it, with the question it answers. "Reads the event's games" names no
  call and is not written yet. Fourteen PRs added callers to one whole-game read in December
  and not one of their tickets named a read, so each builder took the nearest
  (`architecture-rules.md` §5 *Every data call says what it is for* and *One function per
  question*).
  **For a call that answers a list or one item, the line also names the Summary or Detail it
  returns**, and every child join behind a list with the reason the list needs it. An aggregate
  over child rows, a grandchild or a second branch of the graph is not the plan's to add: it goes
  to the repo owner with its justification, and the answer is in the decisions log, **before the
  plan is reviewed**. The plan first says why a click, or a value saved on the row when it is
  written, will not do (`architecture-rules.md` §2 *A list answers summaries; an id answers the
  detail*).
- **Facts**, on a ticket that changes only one side — one line saying why nothing on the
  other side changes. A web-only ticket also names each fact its screens show or decide and
  the DTO field or route it reads it from. Web-only is for layout, copy, display strings and
  behaviour that decides no fact (interaction, accessibility, the user's own `DataGrid` sort
  and filter); a fact with no API source makes the ticket full stack, and it goes to `main`.
  **A missing fact stops the build on that point and is raised**, as a missing piece is: the page
  never works it out meanwhile (`react-ui-rules.md` §3 *The web never reworks an API answer*).
- **Pieces**, on a ticket that adds or changes a screen — a table that defines each page in four
  fixed parts, in this order (`react-ui-rules.md` §5 *A Page Is Made Of Shared Pieces; A Gap Is
  Raised, Never Built In Place*):
  1. **Template** — the one page template the page stands on, from the list in that section.
  2. **Pieces** — each section and every other element of the screen, and the piece that draws it.
  3. **Reads and writes** — the generated operation behind each.
  4. **Built first** — every enhancement, new component or exception the page needs, each with the
     link to its approval. An enhancement or a new component also names its own ticket and that
     ticket's merged PR. "None" when there is none.

  A ticket with no template named, an unapproved gap, or a *Built first* entry not yet merged is
  not ready to build.
  Once the page is built, `npm run pages:inventory -- <word>` prints the same four parts from the
  code, so the table is the "before" and the command's entry the "after" a reviewer compares.
- **Tests** — for each Scope line, the layer or layers that prove it (unit, data
  integration, contract verification, functional API, web unit or MSW integration, browser
  journey: `testing-rules.md` §2 *Test Layers*), plus a pinned query-count case for each list
  GET it adds or changes (`testing-rules.md` §9B *Query Scaling Tests*) and the failing test
  first for a defect (`testing-rules.md` §3 *Defect Verification Protocol*).
- **Blocked by** and **Done when**, as before.

The PR body repeats the list and ticks each line with the file or commit that does it, or
links the ticket that takes it. The reviewer checks every line
(`review-triggers.md` §10 *Reviewing against the ticket: omissions and leftovers*).

### Name the kind of every question

Every question or issue raised to the owner, in a plan, a plan review, a PR or an
escalation, says which of four kinds it is, and holds one issue only. In one seeded-bracket
slice a timing problem (a Season's team list filled too late) was answered with a model
change, then a workaround, then another, each raised as part of one question; the owner could
not tell what was being asked, and each answer moved further from the settled design.

| Kind | It says | Example |
|---|---|---|
| **Model** | A table, column, key or enum is wrong or missing | "The Season seat points at the league-wide `SportLeagueParticipant`; it should point at the Season's team row." |
| **Logic/API** | The model is right; code or a route does the wrong thing with it | "The seat route lists the event's field instead of the Season's teams." |
| **Feed** | The provider does not send a fact the model holds | "The feed sends no MLB seeds, so a root admin enters them." |
| **Timing** | The data exists in the model but is filled too late, or in the wrong order, for its reader | "The Season's teams are written only by the event field sync, which runs after the admin must set seeds." |

- **One issue per question.** A question that needs a second kind to explain it is two
  questions; raise them separately, each with its own recommendation.
- **Fix within the kind.** A timing issue is fixed by when or what fills the data; a feed
  issue by the endpoint that states the fact, another source, an admin entry or a skill, or a
  change to what is offered, whichever the owner chooses, never by an inference
  (`domain-model-conventions-rules.md` §17 *Feed fit: right source or none, and a mismatch is
  raised, not bridged*); a logic issue in the code. None of them is
  fixed by changing the model unless the question shows, as its own Model issue, that the
  model is wrong.
- **Search the decision record before asking.** A question goes to the owner, and a ticket is
  filed from a findings document, only after a search shows the owner has not already answered
  it. In one planning round, questions about
  squares on NBA play-in games and on soccer went to the owner when the record already said
  squares run on football and the March Madness final only, never on series, soccer or
  hockey (see `docs/CONTEST-TEMPLATE-GUIDELINES.md` for the rule itself; this list is only an
  illustration). Search, at the least:
  - the decisions log, the open issue labelled `decisions-log`
    (`gh api -X GET search/issues -f q='repo:<repo> label:decisions-log <terms> in:comments'`),
    which holds one line per owner decision (*Decisions are written once, where the thing
    lives, and logged*);
  - `docs/CONTEST-TEMPLATE-GUIDELINES.md` (which contest types each league offers, and why);
  - the `///` comments in `schema.prisma` for every table the question touches;
  - `rules/domain-model-concepts.md`, for concepts that span tables and product choices for now
    (*Not in the model*, *Deferred Concepts*);
  - `docs/adr/`, for architecture;
  - the `rules/` section for the layer;
  - the bodies **and comments** of the epic, the slice ticket and every ticket they link
    (`gh api -X GET search/issues -f q='repo:<repo> is:issue <terms>'`), and the discussions of
    the PRs that implemented them (`is:pr`), where some decisions were settled in review.

  The question then says what was searched. A plan or review that finds the record answers it
  writes the answer into the plan with its source instead of asking. Where the record says one
  thing and the data or code another (a template removed but its slot flag still set), that
  mismatch is a finding, not a question. A pre-review checks each question for this before it
  reaches the owner.
- **A Model question quotes the model.** It quotes, word for word, the `///` comment of every
  table and column it is about and the `rules/domain-model-concepts.md` text that names them,
  and says why that text does not already answer it. The model-context hook
  (`.claude/hooks/model-context.mjs`) shows exactly that text whenever an agent opens or edits
  code that reads or writes a model, so the quote costs nothing. A question that cannot quote the
  model has not looked at it.
- **A second agent repeats the search before a Model question reaches the owner.** Another
  agent, not the one asking, runs the same decision-record search from the question alone. If it
  finds the answer, the question is withdrawn and the answer written into the plan or ticket
  with its source; only a question both searches miss goes to the owner. In #2749 a settled
  meaning (the 1 seed's seat names no match) reached the owner as an open question because only
  the asker searched.
- **No migration on a table merges while a Model question about it is open.** A pull request
  whose migration touches a table waits while a Model question about that table is open with the
  owner, so the answer is never overtaken by a schema it would have changed. Work that does not
  depend on the answer carries on meanwhile.
- **The escalation format.** A question escalated to the owner gives, in this order:
  **Ticket** (the issue number), **Kind**, **Description** (what the ticket does), **Issue**
  (the one problem), **Options**, and **Recommendation and rationale**. Work that does not
  depend on the answer carries on meanwhile.

### Raising a gap in a settled plan or model

Plans and the agreed model have real holes, and finding them is part of the job: a gap that
is real must still be raised, however settled the decision looks. But a gap that is only
suspected is not raised until it has been pressure-tested. In one seeded-bracket slice an
implementer reported two "problems" with the settled bracket model: a fourth table to link
later rounds, which the ordered fixed and reseeded slots already did, and seeds worked out
from standings, which the model had ruled out. Neither was real. The plan review endorsed
both and they reached the owner as decisions; had he not caught them, the slice would have
built wrong answers to problems that did not exist.

This section is for claims that a settled decision cannot express a case. A missed reader,
an unowned plan line or a fact with no home in a plan review is shown by its code reference
and is raised as it is (*Grounding a plan in code before it is reviewed*), with no real-world
case asked for.

Before an implementer or a reviewer raises a gap in a plan or a settled model decision:

- **Name the real-world case.** A real league's played or published case (the league, the
  season, and the event or round), not "some league might". A format announced for next
  season (an expanded playoff, a new play-in) is a real case before any event row exists.
- **Trace it through what exists.** Walk that case through the plan's settled decisions,
  the current schema and the code that reads it. The trace ends at one of two places, and
  either one is a gap:
  - the table, column, enum or rule that cannot express the case; or
  - the fact the case needs that nothing holds, with where it would have to live, the schema
    search showing nothing holds it, and the reader that would need it. (Which slots form one
    event, and a bracket's seats, were both gaps of this kind.)
- **Try to solve it inside the settled model first.** Many suspected gaps are a rule the plan
  already gives, a column that already exists, or a fact the model deliberately takes from
  the feed or an admin (`domain-model-conventions-rules.md` §17 *Real-world facts are fed or
  entered, never inferred*).
- **Raise what survives, with the evidence.** The case, the trace, where it ended and what
  was tried, then the options.

A claim raised without the trace does not quietly drop. The raiser completes the trace or
withdraws the claim, in writing, in the same thread. A reviewer who can run the trace in a
few searches runs it rather than sending it back. A gap the raiser cannot trace for want of
access (a provider endpoint, a published source) is raised as an open question that says
what is untraced; it is not held back.

A reviewer checks that a claimed gap is real, by the same trace, before judging the fix it
proposes. Endorsing a fix to a problem nobody has shown exists is the failure this rule is
for. Nothing here applies to a question the plan leaves open: that is asked as it is.

To make the trace possible, a plan lists the settled decisions it builds on, each in a line
(*Plan file structure*), and a decision the owner settles mid-epic is added to that list in
the same turn.

### Decisions are written once, where the thing lives, and logged

A decision that lives only in a closed ticket's comments gets asked again. In one week the
owner was asked whether to keep the settings history route four days after deciding to keep
it: a scan row written before the decision still read "no screen calls it", the route itself
said nothing, and the session that turned the row into a ticket never opened the closed
ticket where the answer was. The same happened with a route kept as the only writer of a
hand-placed tier. Four things stop it, and all four are required.

- **Write the decision at its home, in the same turn it is made.** The home is where the next
  reader of the thing will look, not where the conversation happened:

  | The decision is about | Its home |
  |---|---|
  | A route (kept with no screen, kept for root admins, answers a certain way on purpose) | The route's API `description`, so it is in the OpenAPI document and the generated SDK. A route kept with no screen declares `noScreen` (the deciding ticket, why, and the ticket that ends a keep for now), which the auth guard renders into the description and `x-no-screen` (`service-rules.md` §4) |
  | A table, column, key or enum | Its `///` comment in `schema.prisma` |
  | A concept across tables, or a product choice that holds for now | `rules/domain-model-concepts.md` |
  | How we work | This file |
  | A convention for code not yet written | The matching `rules/*.md` |
  | How the system is built, with an alternative rejected | An ADR |

  The API and the model are the documentation of record: a reader of the OpenAPI document or
  the schema alone must be able to tell a deliberate choice from an oversight. A decision made
  before its code exists is written at its home by the PR that builds it, and the ticket says
  so in its checklist. The session that hears the decision opens that PR, or adds that line,
  before its turn ends.
- **Add one line to the decisions log.** The log is the open issue labelled `decisions-log`.
  Each decision of the owner's is one comment there, added in the same turn: the time, the
  kind (*Name the kind of every question*, or Process), the subject in the words someone
  would search for (the route path, the model, the screen, the ticket), the decision, its
  home and its source. The log is an index, not a second copy: the home holds the rule, and
  the line says where. A decision that changes an earlier one is a new line naming the line
  it replaces.
- **Mark a decided finding in the document that raised it.** When the owner decides a scan or
  review finding, its row in the findings document gains `Decided: <keep | fix | drop>
  (#ticket, date)` in the same turn. A later reader of the row sees the answer beside the
  finding, and a later scan reports the finding as decided, not as new.
- **A question, or a ticket filed from an older finding, goes through one gate.** The session
  that runs the project's intake (the coordinator, where threads are used) passes a question
  to the owner, or lets a ticket be filed from a findings document, whatever its age, only
  with the search shown: the words searched, in the log and in closed tickets, and what came back.
  No search, no question. A hit is written into the plan or ticket as the answer, with its
  source, and nothing is asked.

A reviewer who finds a decision cited in a PR, a plan or a ticket checks that its home says
it and that the log has its line, and asks for whichever is missing.

### Wide scans report, and ticket every real defect

A review sees one diff, so it cannot see a fact worked out in five places, a helper written
three times, or one read gaining a caller a week; each copy looks fine on its own. Wide scans
read the whole tree to find what reviews let through. The `wide-scan` skill sequences them.

- **A scan runs when the owner asks, and as the repeating pass on the timing the owner set.**
  The repeating pass is the whole suite over the whole codebase, the web app included. When one
  run cannot hold the whole suite, the scans rotate in the order the skill states and the
  report says which ran; a run never quietly reads a part.
- **The output is a findings document, and a ticket for every real defect.** A scan changes no
  code. A finding whose verdict is real defect gets a ticket in the same run: a defect found
  and left standing gives the next session permission to copy it (§2 *A new rule lands with
  every break of it listed and ticketed*). Nothing is kept as accepted: no count is carried
  from run to run and no list of allowed places is written.
- **Search before filing: open issues, closed issues, open PRs and the decisions log.** A match
  is reported with what it matched and is not filed again: an open issue as already ticketed, an
  open PR as in progress, and a closed issue or a line in the log as decided, with that decision
  as the verdict (*Decisions are written once, where the thing lives, and logged*). A finding
  closed as kept or not planned never comes back as a new ticket. The report cites the search
  behind each ticket it filed.
- **A finding that needs the owner's choice is a question, not a ticket.** The scan files
  defects; it does not decide. A choice goes to the owner in the usual form (*Name the kind of
  every question*), and becomes a ticket when it is answered.
- **Every finding is one issue of one kind** (*Name the kind of every question*), with the
  real case that goes wrong, a fix in the same kind and a verdict (real defect, acceptable,
  already ticketed, in progress, or decided). An acceptable finding stays in the report with
  its reason, so the next run does not raise it again.
- **Functional faults first; size is a clue.** A scan asks whether an owner saves what it
  owns, whether a fact is worked out once, and whether a call is used for its purpose. How much
  a call loads is a place to look, never a finding by itself.
- **A finding cites code, not memory.** Each one names the files and symbols it read; a
  suspected finding that could not be traced is listed as untraced, not as a defect.
- **The scan's scripts are tools, never gates.** A script a scan runs prints a report for a
  person to read. It is in no gate, fails nothing, and its output is not committed
  (`architecture-principles.md` §3 *How a rule is enforced*).

### Tracker conventions: scope of use

- Use one epic issue per active feature lane or cross-module initiative.
- Use sub-issues for refinement questions, design decisions, implementation slices, and verification/review slices.
- Keep the resolved truth in `requirements/`, `tech-specs/`, or the epic's plan as appropriate; do not let the tracker become the only durable home for product or technical decisions.
- When a tracked question is resolved, update the corresponding document in the same effort or immediately after.
- When a plan already exists for the lane, keep the plan narrative in sync with the tracker for material milestones and direction changes.

### Tracker conventions: labels

**The repo has no label taxonomy yet, on purpose.** The Beads migration created none — the
original label strings are preserved as plain text inside each migrated issue body, so
nothing was lost, and a tracker this size does not need filtering to be legible.

Create a label the first time a query actually needs one, not in advance. If a family does
become worth creating, these are the ones the Beads history proved useful:

- **Layer:** `layer/schema`, `layer/service`, `layer/dto`, `layer/mapper`, `layer/route`, `layer/test-unit`, `layer/test-integration`, `layer/test-fapi`, `layer/test-e2e`, `layer/ui`, `layer/infra`, `layer/docs`.
- **Risk / scope:** `risk/high` (touches shared contract, schema, infra, auth), `risk/refactor` (no behavior change but broad blast radius), `risk/migration` (data migration / backfill), `cross-cutting` (affects multiple modules).
- **Workflow:** `blocked/external` (waiting on a third party), `blocked/decision` (waiting on a product call), `cleanup` (debt removal, no new behavior), `defect` (bug-fix slice — see Defect Verification Protocol in `rules/testing-rules.md` §3), `deferred` (consciously dropped scope).

`persona/*` labels are **not** carried forward — they encoded a role-shaped assignment model
the repo no longer uses.

An issue with 0–3 labels is normal. Don't turn labels into a taxonomy exercise; they should help future filtering, not document everything.

### Tracker conventions: dependencies

This is the one place the move off Beads lost capability, and it is worth naming rather
than papering over. Beads had first-class, queryable `blocks` / `blocked_by`. Plain GitHub
Issues does not: sub-issues model *parent/child*, not *ordering*.

So dependencies are prose, written where a reader will hit them:

- State the blocker in the blocked issue's body: `Blocked by #NN — <one line on why>`. GitHub
  renders the cross-link and shows the blocker's open/closed state inline, which covers the
  common case of "can I start this yet".
- Declare a dependency only when a slice genuinely cannot start until another closes (e.g.,
  DTO depends on schema; UI depends on regenerated SDK). "Should be done in this order for
  cleanliness" is narrative — that belongs in the epic's plan.
- Cross-epic dependencies are allowed and useful. A slice in Epic A blocked by a slice in
  Epic B is the right way to model genuine coupling between efforts.
- Circular dependencies are a smell. If two issues block each other, one of them is sized
  wrong — split it.

**If dependency order ever becomes load-bearing enough that prose stops working**, that is
the signal to adopt a GitHub Project with a relationship field — not the signal to build a
side-file tracker.

### Tracker conventions: issue comments

An issue's comments are the slice's execution record. Two comments per slice is the working norm.

**Starting comment** (added when work begins):

- Planned approach: which files will change, which patterns will be applied, which contract surfaces are touched.
- Risk callouts: anything the slice is being asked to be careful about.
- Validation plan: which gates will be run, and which test layers will be added, updated or **deleted** — see `rules/testing-rules.md` §1D, which makes deletion the default when the code under a test is going away. No use-case or defect ids are required.

**Closing comment** (added when the issue is closed):

- Files changed (paths only — diffs live in git).
- Decisions made: any non-obvious technical call that future readers should understand.
- Gates run: explicit list of validation commands and their results.
- For defect-fix slices: an explicit note that the failing test was observed to fail on the broken code before the fix landed (see `rules/testing-rules.md` §3 *Defect Verification Protocol*).
- Residual risk: anything left for follow-up, ideally with the new issue number that will own it.
- Spillover: if the slice touched files outside its declared scope, name them.

The closing comment is the canonical post-ship execution record for the slice. Plan files do not capture this — they're narrative-only.

### Tracker conventions: closed, deferred, reopened

- **Closed as `completed`** — work done; gates pass; commit landed.
- **Closed as `not planned` + `deferred` label** — work was scoped but consciously dropped. Add a closing comment explaining why and pointing at the future issue (if any) that picks it up.
- Reopening a closed issue is allowed when the closeout turns out to be wrong (e.g., a hidden regression surfaces). Add a comment saying why it's being reopened and what changed in the original validation.
- An issue that is "blocked, not deferred" stays open with a `blocked/*` label and a comment explaining what it's waiting on.

### Issue ↔ commit and PR linkage

- Reference the issue number in the commit message footer: `#NN`. GitHub links the commit onto the issue automatically.
- Put a closing keyword in the **PR body**, not in individual commits: `Closes #NN`. The issue then closes when the PR merges, which is the point at which the work is actually live.
- Reference the parent epic in the PR description alongside the slice's own issue.
- For defect-fix slices, also reference the defect ID in the failing test's traceability comment per `rules/testing-rules.md` §1A.

**Historical `pool-master-<suffix>` IDs.** Commit messages and test traceability comments
written before the migration still carry Beads IDs. They remain valid as
historical references — `git show <sha>:.beads/issues.jsonl` recovers any record, closed or
open — and they are deliberately **not** rewritten. Every migrated issue names its original
ID in its body, so searching the tracker for a `pool-master-` suffix resolves the mapping.

### One global solution, never one sport's

Every feature is designed and built as one global solution that works the same way for every
sport and every sport league. Never plan, ticket or build something for a single sport or
league: no "NBA-only" path, no "golf for now, the rest later", no flag or table that only one
league fills in.

- **Every active league gets its data through a provider; a league with none stays off.** A
  provider is a licensed feed or the push provider of loaded documents, and both run through
  the same sync. There is no admin-authored path for a live league: its Seasons, events, fields
  and results come from its provider (`domain-model-concepts.md` §1 *The sync owns events*).
  Admin overrides fill or correct single values
  (`domain-model-conventions-rules.md` §17 *A fed value and an admin's override*); they do not stand in
  for a missing provider (Derek, 2026-12-14, replacing "a league with no feed stays off" of
  2026-11-18, #1812). A switched-off league does not come back because the push provider
  exists: each returns only through its own return ticket, and the rest stay held. Seeded test data on QA
  is not a second path.
- **More than one global path is fine** where a property any league can have chooses it (a
  provider, a scoring family, a participant type, a match format), never a league's or
  sport's name. Each path serves every league that has the property.
- **A sport's real difference lives in its data or its adapter**, behind the shared seam:
  model rows (its leagues, slot definitions and Seasons) and its scoring family
  (`architecture-rules.md` §4 *Sport extension*; the sport registry is frozen there), a
  provider adapter's reads, a profile or setup row. The flow around it stays one flow.
- **Connecting one league first is allowed; designing for it alone is not.** A slice may
  land a global path with one league connected, only when the code has no branch that only
  that league takes and the work to connect every other league is already ticketed: issues
  filed, each saying what that league needs, and linked from the plan and the PR. Untracked
  follow-on work gets forgotten and misleads later slices, so without those tickets the slice
  is not done.
- **When an ask names one sport or league, design the global version** and say so in the
  plan. If only a sport-specific shortcut fits the time, escalate to the owner rather than
  build it.

Plans and reviews reject sport- or league-specific special cases
(`review-triggers.md` §7 *Reviewing for architectural fit*).

## 2. Slice Execution and Rule Maintenance

### Slice Execution Rules

- Keep one execution slice per commit unless the user explicitly approves bundling multiple slices together.
- Report every changed file in the final handoff for a slice. Do not summarize a broader file set as if it were narrower.
- If slice work exposes adjacent-slice files or tasks, stop and report that spillover instead of bundling it into the same commit.
- Coverage threshold changes are main-thread coordination work. Worker slices must not raise or lower thresholds on their own.
- Update tracker state only for the exact slice being worked. Do not close unrelated issues.
- Close a slice's issue only when the exact scoped work is complete and validated. Partial work stays open.
- A slice is not finished while any relevant required local test suite for that
  slice is still failing.
- "Implementation complete" without green relevant local validation is still
  `In Progress`, not `Done`.
- Defect-remediation slices must include an automated regression proof that
  would fail under the buggy behavior, then rerun the required broader local
  gates before the slice can move to `closed`.
- Targeted validation does not override the required repo gate set. When the
  rules call for full unit, functional, coverage, typecheck, or lint gates,
  those gates must be run even if focused nearby tests already passed.
- If a slice is pushed after only focused validation and CI then fails in a
  required gate that was skipped locally, treat that as a workflow miss in the
  slice closeout, not as an acceptable CI discovery pattern.
- Do not bypass required local database validation by making manual non-migration
  schema changes directly in the database. If a migration does not apply
  locally, fix the migration path or the local test-database state before
  treating the slice as validated.
- If code cleanup resolves a previously logged plan finding, reconcile that plan
  finding in the same or immediately following slice. Do not leave active plans
  implying drift that no longer exists in the codebase.

### Slice Completion Checklist (Required Before Marking Done)

Before marking any slice `Done`, reconcile the tracker so it matches the actual
repo state. A slice is not complete if the code, tests, and commit history say
"finished" but the corresponding issue still reads like active unfinished work.

**Tracker Reconciliation Gate:**
- [ ] The exact issue for the slice has been reviewed at closeout time
- [ ] The issue has been moved to the correct end state:
  - closed as `completed` if the scoped work is complete
  - closed as `not planned` with a `deferred` label if the remaining work is
    intentionally postponed
  - left open with a `blocked/*` label if it is waiting on something external
- [ ] If scope changed during implementation, the issue title/body was updated
      before closing it
- [ ] The parent epic was reviewed so it does not remain open merely because no
      one reconciled the sub-issue status
- [ ] The final slice handoff explicitly states which issues were closed,
      deferred, or remain active and why

The `Stop` hook (`.claude/hooks/check-tracker-reconciliation.mjs`) surfaces issue
numbers referenced by this session's commits that are still open. It is a
reminder, not a gate — it cannot tell a genuinely-unfinished issue from one the
PR will close on merge.

Common failure modes to avoid:

- finishing implementation but forgetting to close the corresponding issue
- leaving workflow/process items open as plain tasks when they are really
  ongoing behaviors or already-adopted rules
- leaving outdated task wording in place after the architecture direction has
  changed
- allowing CI firefighting or adjacent follow-up work to skip the tracker
  reconciliation step

The default rule is simple: if a slice is done enough to commit and announce as
complete, it is done enough to reconcile in the tracker during the same slice.

Before marking any backend slice task `Done`, run through this checklist for every domain object or endpoint touched by the slice. This checklist enforces the layer-completeness requirements from `rules/model-change-rules.md` and `rules/service-rules.md` as execution gates, not just reference material.

**Schema & Domain:**
- [ ] Prisma schema updated (if model changed)
- [ ] Migration generated (if schema changed)
- [ ] Shared domain types/enums updated in `packages/shared/domain/`

**DTOs & Mappers:**
- [ ] Explicitly confirm whether the domain/model changes require DTO/request/response updates. Default assumption: yes.
- [ ] Zod request DTO exists in `packages/shared/dto/<module>.dto.ts` for every request body
- [ ] Zod response DTO exists in `packages/shared/dto/<module>.dto.ts` for every response
- [ ] Mapper file exists at `packages/core-api/src/mappers/<module>.mapper.ts` with named export functions
- [ ] Handlers call mapper functions: no DTO, and no service input, shaped in a route or handler file

**Route Schemas:**
- [ ] Every request body and response is a named component via `schemaRef()` (`rules/service-rules.md` §4) — no inline schemas
- [ ] A route returning domain data has its own response DTO, not `SuccessResponse`
- [ ] Every route has `operationId`, `summary`, and `tags`
- [ ] Changed backend/shared contract work also satisfies the contract-documentation checklist from `rules/service-rules.md`

**Tests:**
- [ ] Unit test exists for service logic
- [ ] DB integration test covers create, read, update, delete/inactivate, findById for new/changed domain objects
- [ ] Contract-verification case added to `contract-verification-web.integration.ts`, `contract-verification-root-admin.integration.ts`, or an equivalent contract-verification suite for every new/changed endpoint
- [ ] Coverage on changed files ≥ 80% statements
- [ ] Positive documented use cases affected by the slice are covered at an
      appropriate automated layer
- [ ] Negative/error/permission use cases affected by the slice are covered at
      an appropriate automated layer
- [ ] Every new test's name states the behavior and expected outcome; defect-fix tests reference their issue number, per `rules/testing-rules.md` §1A *Test Self-Documentation*
- [ ] For defect-fix slices: a failing test reproducing the defect was written *before* the fix and observed to fail on the broken code, per `rules/testing-rules.md` §3 *Defect Verification Protocol* (record the observation in the issue's closing comment)
- [ ] No application code was modified to make a test pass — no fakes, fallbacks, hardcoded responses, "test mode" branches, or synthetic defaults were added to production paths, per `rules/testing-rules.md` §1B *Forbidden Application-Code Patterns*
- [ ] No `.skip` / `.todo` / `xit` / `it.fails` / `describe.skip` markers were introduced — there is no marker that exempts one — per `rules/testing-rules.md` §1C *Test-Disable Discipline*
- [ ] If the slice instruments logging or branches, each identified positive
      and negative branch is covered by a truthful automated test at the
      appropriate layer
- [ ] Logging/branch slices assert branch outcomes, not log message strings
- [ ] Branches that were not testable at the start of the slice were refactored
      or isolated enough to make their logic testable
- [ ] Misshaped or untyped errors discovered during branch coverage work were
      normalized to architectural standards in the same slice
- [ ] Every required local gate for the slice was actually run; targeted checks
      were not used as a substitute for the broader required suite

**OpenAPI:**
- [ ] `npm run api:refresh` succeeds
- [ ] `npm run api:validate` succeeds

**Docs and rules (ride with code):**
- [ ] Every doc update triggered by this slice is in *this* PR, not a follow-up. Triggers include: README change, skill update, rule cross-reference, API doc revision, setup-guide line, ADR cross-link.
- [ ] Standalone doc-only PRs are not used as a workaround for "I forgot to update the README" — the doc update belongs with the code change that triggered it (per `§6 Docs ride with code`).
- [ ] If the slice changed architecture, testing patterns, or developer workflow, the matching `rules/*.md` files were updated in the same diff (per `§2 Rule and Documentation Maintenance`).
- [ ] If the slice deviates from its epic's plan, the plan on the epic was edited or the deviation was explicitly noted in the issue's closing comment.

A slice that lands the schema and service logic correctly but skips DTOs, mappers, or tests is `In Progress`, not `Done`.

For user-facing or workflow-heavy slices, "tests" also means the team can
explain where the end-to-end use case is proven:

- unit, repository and route integration, and contract coverage may prove sub-layers
- functional API should prove the API-facing user journey
- browser E2E should prove at least one truthful connected UI workflow when the
  released feature is intended to be browser-usable

If no automated layer currently proves the documented positive and negative use
cases for the released behavior, the slice is not complete enough to deploy.

For backend/shared contract slices, "complete" also means the documentation
surface is complete enough for frontend consumption:

- route descriptions are updated where behavior is not obvious
- DTO/object descriptions exist for changed payloads
- field semantics are described where names alone are not enough
- any backend explanation that frontend needed has been pushed back into the
  contract source instead of left as one-off tribal knowledge
- stale or retired request/response fields have been removed or explicitly
  justified, not merely re-described

For model-change slices, "tests" includes not only production-facing test files
but also the support code that makes those suites truthful:

- factories
- builders
- repository mocks
- seeded test fixtures
- route/setup helpers
- SDK/client test helpers

If CI or local validation shows those layers still encode the retired model
shape, treat that as an incomplete implementation slice rather than unrelated
test cleanup.

### Slice Deliverables

When a feature requires coordinated work across multiple layers (schema, service, DTOs, mappers, route schemas, unit tests, integration tests, contract verification), each layer is its own checkbox in the Slice Completion Checklist above. For substantial multi-layer slices, break the work into multiple sub-issues — one per layer — so progress and blockers are visible in the tracker.

A slice is only complete when every applicable layer has been validated, not when the "hard part" (schema + service) lands.

### After A Slice: Fix The Rule, Not Just The Occurrence

Keep this short — the point is a habit, not a ceremony.

When a slice surfaces friction, avoidable rework, or a defect class:

- **If it violated a rule that already exists**, the rule is not being held. Ask why the code
  could express the mistake at all, and close that with the first step that can hold it: the
  model, the API contract, structure, a type, a startup refusal, a real-path test
  (`architecture-principles.md` §3 *How a rule is enforced*). A new scanner, lint rule or
  checklist line is the last resort, never the reflex, and it goes through *Architecture
  review before a cross-cutting change* (below) before it is built.
- **If it exposed a rule gap**, update the matching `rules/*.md` file in the same effort, or
  open an issue for the rule change. Durable workflow changes belong in `rules/`, not in a
  slice's closing comment.
- **If the same pattern keeps appearing across slices**, track the cleanup as an epic so it
  is remediated in a batch rather than as isolated one-off defects.

**A new rule lands with every break of it listed and ticketed.** Code that breaks a rule gives
the next session permission to do the same: it reads the code beside it, sees the pattern in
use, and copies it. A rule with breaks left standing is a rule nobody holds. A check starts at
zero because it fails on its first run, but a rule only a reviewer holds fails nothing, so its
breaks stay unseen: *One function per question* landed on 2026-12-08 over 63 callers of one
whole-game read, nobody listed them, and 18 more were added before it was found. So the task
that adds or tightens a rule, with a check or without one, also does this, before it is done:

- **Inventory.** Search `main` for everything that breaks the rule and list every place, by
  file and function, with the search that found them, on the rule's issue. A count alone is
  not an inventory.
- **Fix or ticket each one.** Each place is fixed in the rule's PR, or is in a ticket filed as
  part of the same task and linked from the rule's PR and issue. The tickets refactor the code
  to conform; none records a break as accepted, and the rule's task is not done while a listed
  place has neither a fix nor a ticket.
- **Nothing is kept as allowed.** The inventory is working state on the issue. No file holds it,
  and it is no baseline or allow list (`architecture-principles.md` §3 *How a rule is
  enforced*).

A rule whose breaks cannot be searched for says so, and names the wide scan that will read for
them.

Per-slice validation catches what a slice broke. This catches what the slices are
collectively drifting toward, and it is worth a deliberate look after a large refactor, a
batch of features, or any stretch where repeated defects suggest the rules are not holding.

### Architecture review before a cross-cutting change

A feature or defect fix that follows the existing patterns needs none of this. Everything else
that changes how code is written across modules does: a new or changed pattern or convention,
lint rule, check script, guard, marker, list, generator, CI gate, review lens, test layer or
gate, shared helper used by more than one module, package or module boundary, and any change to
how auth, transactions, jobs, events, caching, the clock, errors or logging work.

- **Before any build**, the proposer writes five lines on the ticket: the problem with one real
  example from the code; the principle it serves (`architecture-principles.md` §2); which
  enforcement step holds it and why no earlier step can (§3); what it deletes; what it costs
  every later change.
- **The architecture reviewer answers go, change or stop** on the ticket, checked against the
  code. A lane does not start a cross-cutting ticket without that verdict, and a design that
  changes after the verdict goes back for another.
- **One cross-cutting change per area at a time.** Two changes that each touch every service, or
  every screen, run one after the other.
- **A proposal that needs exceptions on its first day is not ready.** The code is fixed first, or
  the proposal is narrowed (principle 8, *No grandfathering*).
- **Prefer the standard tool.** If the framework, the compiler or a well-known library already
  does it, the proposal says why that is not used.
- **Every custom lint rule keeps its reason.** The header of each rule in `eslint-rules/` names
  the rule it enforces, `Rule: rules/<file>.md §<n> *<heading>*`, and why no earlier step of
  `architecture-principles.md` §3 can hold it, `Why lint: <what the compiler cannot see>`; a rule
  a planned change will replace says `Why lint until #<ticket>:` instead.

### Know The CI Baseline Before You Start

Check the relevant CI status before starting implementation, so an inherited red build is
not mistaken for a regression the new slice introduced.

- Do not stack new slices on a red `main` unless fixing that red is the work. The scheduled
  full-season suite (`season.yml`) counts: it is the one run that plays the real path, so a red
  night is a defect ticketed that day and fixed before other API work merges
  (`architecture-principles.md` §5 *In transition*, move A).
- If failures already exist, say so before coding starts, and keep pre-existing failures
  distinct from ones the slice caused.

### Durable-Decision Capture

- Plans are execution tools, not long-lived policy documents. Durable rules belong in `rules/`, `rules/domain-model-concepts.md` or the schema's `///` comments (architecture choices in `docs/adr/`), not in a plan.
- Before an epic closes, verify that durable patterns, conventions, or boundaries its plan introduced have been codified (*When an epic closes*, §1). An epic whose plan introduced durable guidance without updating those layers is not ready to close.

### What belongs in a rule

**A rule that describes what *exists* rots. A rule that describes what must *never happen*
is the only kind that carries information found nowhere else.**

That is the sorting principle, and it is worth applying every time a rule file grows. A
model reads `package.json`, `schema.prisma` and the filesystem directly — a table restating
them is a second source of truth that drifts silently and is always the less reliable one.
What a manifest cannot express is the part worth writing: a prohibition, an invariant, a
deliberate absence ("we considered X and do not use it"), or a trap that reads as plausible
code.

Applied to `rules/architecture-rules.md` this removed 63 lines of stack tables and directory
trees while keeping every decision. Expect a similar ratio elsewhere.

Two corollaries:

- **Before collapsing two sections that "both mention X", read both.** Overlapping subject
  matter is not shared ownership. Two rules can name the same concept and each carry
  something the other does not, and a collapse then deletes content while looking like a
  dedupe.
- **Measure before acting on a size argument.** A file's length is evidence of nothing on
  its own, and section-size estimates written from memory are routinely inverted.

### Retiring an enforcement script

Moving a check from `scripts/check-*.mjs` to an ESLint rule, or deleting it outright, has
three failure modes that all look like success. Each of these was learned by committing it.

- **A test spawns the script you deleted.** Before deleting any `scripts/check-*.mjs`,
  audit *every* scanner name referenced under `tests/` against what still exists on disk,
  in one pass. Grepping only for the scanner currently in hand is how this recurred **four
  times** — the fourth after the lesson was already written down, because the audit was
  scoped to the wrong set.
- **The replacement is narrower than what it replaced, silently.** A rule migrated into
  `eslint.config.js` is listed, passes, and checks nothing wherever the lint command does
  not reach. Compare the replacement's actual file set against the scanner's walk roots,
  not against its intent. This cost a second config once: `npm run lint` globbed
  `packages/` and `clients/` but not `tests/`, so `poolmaster/no-disabled-tests` needed
  `eslint.tests.config.mjs` to reach the test tree at all. #345 Phase 2 PR 1 put
  `tests/**` in the glob and deleted that config, so the three roots now match — but check
  the glob, and check **both halves** of it (`lint:service` and `lint:webapp` are what CI
  runs, not `lint`), rather than assuming it.
- **A green gate over zero findings proves nothing.** When both the old scanner and the new
  rule sit at zero, "it passes" is compatible with the rule matching nothing at all. Verify
  with **planted violations and line-level diffs** between old and new. Every migration that
  did this found a discrepancy; the shapes a line-based regex misses — a chain split across
  lines, a lowercase name, a computed access, an assignment operator instead of a binary one
  — are not hypothetical.

The same three apply in reverse to a rule you write fresh: plant the violation, confirm it
fires, and confirm the shapes you meant to allow stay silent.

### This file is deliberately not split

`workflow-rules.md` is long, and splitting it has been proposed and **rejected**. The
argument was that it mixed durable policy with runbooks; the runbooks were removed for
unrelated reasons, and what remains is durable process.

The concrete ground for keeping it whole: **it is consumed sectionally, not read end to
end.** `AGENTS.md` routes to §0, §1, §3 and §6 individually by task shape. Splitting would
rewrite the path in every cross-reference across `rules/`, `AGENTS.md` and the PR template
while giving the reader the same experience.

Rejected alternatives, recorded so they are not re-raised: extracting §1's tracker
conventions into a separate file, extracting §2 on the argument that rule maintenance has a
different reader than product work, and trimming §1's Slice Completion Checklist — the last
of which addresses duplication rather than length and remains open on its own merits.

### Skills cite rules, and nothing that can disappear

A skill in `.claude/skills/` outlives the work that produced it, so anything it cites has
to outlive it too. A pointer to something that has since been deleted is worse than no
pointer at all: it still reads as authoritative, and the reader cannot tell whether the
guidance moved or was abandoned.

The durable target is **`rules/<file>.md §N *Section Name*`**. Include the section name —
numbers get renumbered, and a bare number then points confidently at the wrong section.

A skill must not cite:

| Not this | Because |
|---|---|
| A GitHub issue number | Issues close, and a closed issue explains nothing to a later reader |
| A plan, or a `plans/` or `designs/` path | A plan lives on an epic and closes with it; `designs/` is outside the repo |
| `tech-specs/**` | Deleted when the implementation ships (§0 governing rule 3) |
| A feature directory under `requirements/` | Retired when the feature stabilizes |
| An ADR | Permanent, but a decision's rationale is not a work instruction. Put the instruction in a rule and let the rule carry the ADR link |
| A source file line number | Drifts on the next edit above it. Name the file and the symbol |

When the thing worth citing is transient, **state the content directly in the skill
instead.** A trap is worth two sentences of explanation; it is not worth a pointer to the
ticket where someone once argued about it.

`scripts/check-skill-references.mjs` enforces this. Fenced code blocks are exempt, so a
skill can demonstrate a format — a test name, a `SKIP:` marker — without the placeholder
being read as a live pointer.

This applies to skills specifically. `rules/` files may name a directory as policy (a rule
about `requirements/` has to say `requirements/`); what they must not do is point at a
*specific* transient artifact.


When a refactor changes architecture, API usage, testing patterns, or generated-client workflow:

- update the relevant file in `rules/` in the same change
- do not leave stale rules behind for a future cleanup
- prefer tightening rules after a painful refactor so the same mistake is harder to repeat

Examples that require rule updates:

- moving frontend API access to the generated `hey-api` client
- changing OpenAPI generation/validation workflow
- replacing manual-client tests with MSW
- removing obsolete UI or endpoint patterns

### Feature Delivery Lifecycle

Most work is: **plan narrative → implement → verify → review**. That is the whole lifecycle
for incremental work, and incremental work is the common case here.

A *major* new feature — new actors, new domain concepts, a new product surface — adds a
definition pass in front of it: discovery, refined requirements, and a technical spec. Those
are governed by `product-requirements-rules.md` §0, which is written to be read as
skip-by-default, and the authoring workflow is the `define-a-feature` skill.

Do not run the definition pass on work that fits inside an existing feature. Capture that
narrative in the epic's plan.

Artifact lifetimes for every layer are in §0 *Document Lifecycle* above. The two that matter
most often:

- An epic's plan — narrative on the epic issue; **closes with the epic**
- GitHub Issues — live task state, always

`requirements/` and `tech-specs/` are never a substitute for tracker state. Once
implementation is underway, GitHub Issues is canonical for status.

### Webapp Direction

The web frontend is a single role-based application: `clients/poolmaster`. The rebuild it
replaced is finished, and the old web apps are gone. Do not split functionality across
multiple React apps. The full statement is `architecture-rules.md` §1 *One web application*.

### Task Skills

Guidance is organised by the **task being performed**, not by a role performing it. The
skill table is in `AGENTS.md` *Task Skills*. A role tells an agent what it is not allowed to
know; a task tells it what order to do things in. Role personas once partitioned knowledge
(a frontend persona forbade reading backend source) to keep weaker models on task; a current
model is better off holding it at once, and noticing when a description contradicts the code.
Two shapes were rejected and stay rejected: keeping role personas on a single runtime (it
keeps the partition, which was the cost), and moving `rules/` into skills as bundled
references (shared policy would be copied per skill, and `rules/` has readers outside
`.claude/`: people, `AGENTS.md`, the PR template and the scanners that name rule sections).
Review is one pass with lenses (`review-triggers.md`), not reviewer personas or subagents.
What this section adds is the constraints on the files themselves.

- Task skills live in `.claude/skills/<name>/SKILL.md` — one copy, no wrappers. A suite
  skill (`wide-scan`) may keep one file per member beside its `SKILL.md`; those files obey
  the same citation rule and `rules:check:skill-references` reads them too. There is no
  `personas/` tree, no `.agents/`, and no `.codex/`; the multi-runtime thin-pointer layout
  was retired along with the personas it carried.
- A skill sequences work and names the traps. It cites policy as
  `rules/<file>.md §N *Section Name*` rather than restating it, so there is one canonical
  home per rule. See *Skills cite rules, and nothing that can disappear* above.
- `AGENTS.md` and `rules/` remain canonical. A skill that contradicts a rule is a bug in the
  skill.
- **`CLAUDE.md` imports `AGENTS.md` with `@AGENTS.md`; it does not paraphrase it.** Claude
  Code reads `CLAUDE.md` *instead of* `AGENTS.md` when both exist, so a prose pointer ("read
  AGENTS.md") depends on the model choosing to follow it, while the import loads it.
- **`.claude/rules/*.md` are short path-scoped summaries, never a home for policy.** Claude
  Code injects one automatically when it opens a file matching its `paths:` frontmatter, so
  each costs context on every matching read. Keep them to the Non-Negotiables of their area,
  a line each, with every line citing the rule it summarises. A file without `paths:` loads
  into every session — do not add one. Large rule files stay in `rules/`, reached by the
  routing table in `AGENTS.md`: auto-loading tens of kilobytes on each file read would cost
  more attention than it buys.

Review lenses and when to apply them are in `AGENTS.md` *Reviewing*.

Cross-cutting workflow requirements remain mandatory regardless of which skill is in play:

- checking for active plans
- updating the issue state for the exact slice worked
- validating work before marking slices done
- updating docs and rules when the change affects them

Plan shaping, slice sequencing, and progress reconciliation are shared between the agent and
the user. The tracker owns live task state; plans own narrative.

### Layer Handoff Within a Slice

The generated SDK and its exported types are the frontend's contract. Backend source is
readable — a current model reading it infers the contract correctly and notices when the
OpenAPI description contradicts it — but it is not the *spec*. When the SDK does not
describe what the frontend needs, the gap is in the contract documentation, and the fix
belongs in the contract source (route summary, description, tags, DTO field and enum
descriptions) in the same slice that surfaced it. Answering the question once and leaving
the documentation gap is not a fix.

**Ordering within a slice that spans both layers:** the contract change lands and is
exported before frontend work consumes it. Building against an intended-but-unexported
contract means rewriting when it arrives, and it hides whether the contract is right.

**Classify before implementing.** When work implies a shared-contract, DTO, or persistence
change, decide which it is — no change, contract-only, or a true model change — before
starting. Getting that wrong in the optimistic direction is the expensive failure: treating
an unclear implication as "probably frontend-only" means discovering the model change
halfway through the UI work. If the classification is not obvious and clearly supported by
the reviewed plan, confirm with the user first. The sequence is in the `model-change` skill;
the conventions it must satisfy are `domain-model-conventions-rules.md`.

**Where ambiguity goes:** product ambiguity to the user. Contract ambiguity is resolved by
reading the contract and fixing its documentation. Model-impact classification is a decision
made in the slice, not a handoff.

## 2A. Source-Of-Truth Priority

- `rules/`, the schema's `///` comments and `docs/adr/` are the authoritative durable guidance; for what the model means, the `///` comments and `rules/domain-model-concepts.md`.
- An open epic's plan is the authoritative narrative context for work in flight; its sub-issues own task state.
- GitHub Issues is the canonical source for task status and slice lists.
- For product intent: `requirements/product-requirements/features/<feature>/` is authoritative for *major* features while they are active; for code/behavioral contract, generated SDK/types + code + tests are authoritative; active plan prose never overrides either.
- Treat `docs/` as reference material only unless an active rule or ADR explicitly promotes a doc as current source of truth.
- If any document conflicts with the currently valid `rules/` + ADRs + active plan + generated contract, follow the governing layer and treat the stale doc as pending cleanup.

---

## 3. Required Local Validation Before Push

**This is the one canonical gate list.** It was previously restated in
`testing-rules.md` §3, `AGENTS.md`, the `release-check` skill and the PR template, and the
five copies had drifted apart — two disagreed on whether `api:validate` was conditional, and
the shortest carried five of the ten — no `rules:check`, `api:check`, `api:validate` or
coverage. All four now
point here. A copied command list goes
stale silently, which is exactly how a gate ends up believed-to-run and not running.

Before pushing code that could trigger CI, agents must run the full local quality gate set first unless the user explicitly approves skipping a gate for a narrow reason.

Required local pre-push commands:

1. `npx turbo typecheck --force`
2. `NODE_OPTIONS=--max-old-space-size=6144 npm run lint:service`, then `npm run lint:webapp`
   (eslint at `--max-warnings 0`): the two lint runs CI makes. The single `npm run lint` covers
   the same files in one process and runs out of memory even at 6 GB.
3. `npm run test:coverage:service:unit`: the unit suite with the coverage threshold CI enforces
4. `npm run test:service:functional-api`
5. `npm run test:poolmaster:unit`
6. The integration files the change touches, not the whole suite: each changed or added
   `*.integration.ts`, and the files that exercise a changed repository, service or route
   (find them by searching `tests/integration` for the changed names). Run them with coverage,
   then the changed-files mode of the two gates CI runs after its shards, the repository query
   gate and the coverage floors (repository, and unit plus integration merged):
   `rm -rf coverage/query-call-sites coverage/service-integration`, then
   `npm run test:integration -- --coverage --coverageDirectory coverage/service-integration <files>`,
   then `npm run gates:changed` (it reads item 3's unit coverage too). It judges only the files the
   branch changes against `main`, from these runs alone, so a changed file that other test files
   cover can read low here. Then add the test the file lacks, or name the file that covers it in
   the PR. The full integration suite and
   the repository coverage floor (`coverage:floors:check`) are CI's gate: it runs the suite in
   shards, which takes about an hour end to end when run serially on one machine
   (`docs/CI-AND-QUALITY-GATES.md` *Repository coverage floor*). Run the whole suite locally
   only when the owner asks.
7. `npm run test:coverage:poolmaster:unit`
8. `npm run rules:check` (it includes `rules:check:duplicates`, the web app copy detector)
9. `npm run api:validate`
10. `npm run typecheck:tests`: item 1 compiles `packages/` only, and the test suites compile
    without type-checking (`tests/tsconfig.json` sets `isolatedModules`), so this is the one
    local command that catches a type error in `tests/`.

`npm run api:refresh` is not on the list: it builds the contract output, which is never
committed, and every command above that reads the output runs it first
(`architecture-rules.md` §2 *Contract Output Is Built, Never Committed*). There is no generated
file to commit and no freshness gate to pass.

**The pre-commit hook.** `git commit` runs ESLint on the staged files inside `npm run lint`'s
scope (`docs/CI-AND-QUALITY-GATES.md` *Pre-commit hook*). A failing hook means fixing the lint
error. Never bypass it with `git commit --no-verify`: the same error fails CI's lint job, so
skipping the hook only moves the failure later. The hook needs the same setup as `npm run lint`
(`npm ci`, then `npx prisma generate --schema packages/core-api/prisma/schema.prisma`). Without
it, Prisma-derived types collapse to `any`, and the errors the hook reports are false ones, so
fix the setup, not the code. The hook is a fast early check, not a replacement for the
pre-push list above.

Rules:

- **Items 8 and 9 are unconditional, not "only if API contracts changed."** Building the
  contract output boots the app in-process to export OpenAPI, so anything touching application
  *bootstrap* fails it with no contract change at all — a required env var added to the logger
  did exactly that. The CI `contract-output` job runs `api:refresh`, and `all-contract-gates`
  runs `rules:check` and `api:validate`; skipping them locally and pushing is how a red build gets discovered in CI
  rather than before it.

- Treat these as pre-push gates, not optional follow-up checks.
- Do not rely on GitHub CI to discover basic lint, unit, or touched-file integration failures that could have been caught locally.
- Do not push backend changes on a "likely green" assumption. The local gate
  must actually pass first.
- Do not intentionally skip required backend gates and defer that validation to
  CI.
- Treat coverage threshold enforcement as part of the required local gate once thresholds are configured; do not defer coverage regressions to GitHub CI.
- Retired smoke suites and browser E2E must not be reintroduced into the active gate set unless an active plan explicitly restores them.
- If a gate is blocked by local environment constraints, state that clearly before pushing.
- When the slice includes a model change, a passing subset is not enough. The
  push is blocked until every impacted suite in the gate set has been rerun or
  otherwise explicitly accounted for, including failures caused by stale test
  infrastructure rather than production code.
- For backend/service changes, the default is simple: no push until lint,
  typecheck, unit (with its coverage floor), the touched integration files and FAPI
  have passed locally. If API contracts changed, `api:validate` must also pass first.
- Do not classify a slice as “frontend only” if it changes any shared or
  backend-owned contract layer, including:
  - `packages/shared/domain/**`
  - `packages/shared/dto/**`
  - generated OpenAPI / generated `hey-api` outputs
  - backend mappers
  - backend route schemas
  - backend services that shape client-facing payloads
  Those slices are backend-impacting and must satisfy the full backend gate
  before push even if the user-facing feature is primarily in the webapp.
- **The season rows between the PR's two season runs.** CI runs the full-season suite
  (`tests/season`) only when a PR opens and again before merge (§6 *The season suite before
  merge*; for now on no PR at all, only on `main`), so it no longer runs on a review-fix push. On every push, run locally the
  season rows the change can reach, `npm run test:season -- tests/season/<row>.season.ts`: each
  row whose league shape, contest type or path the change touches (the rows table in
  `tests/season/README.md`), and when unsure, each row of a league the change touches.
- **The thread that pushed owns its PR's CI.** Because the full integration suite runs only
  in CI, a red integration shard is expected now and then, and nobody else will notice it.
  After every push the thread watches CI, by subscribing to the PR's activity or with a
  check scheduled about 20 minutes later. When a job fails, it reads the failure and fixes it
  straight away, without waiting to be told, pushes, and watches again. It reports the PR
  green, or hands it to review, only once every job on the latest commit has passed. A PR is
  never handed to review, or left alone, while CI is red or still running unchecked.
- **The DB-backed lanes share one database.** Export `DATABASE_URL` before running
  them, run them one at a time (functional, then integration),
  and never two at once: concurrent lanes clean up each other's rows and fail in
  ways CI never shows. Under load an integration setup can time out locally; rerun
  that file alone before calling it a failure.
- If a DB-backed gate fails only because the agent's sandbox cannot reach the
  local database, rerun that exact command outside the sandbox before pushing.
  Do not treat the sandbox failure as permission to skip the gate.
- For repeated migration incidents in shared environments, stop after two failed
  repair attempts and inspect the real database/task state before pushing a
  third code tweak. Do not use CI as a blind migration experiment loop.

### Allow markers

**New code adds no marker of any word, and no new marker word is created**
(`architecture-principles.md` principle 8 and §3). The markers that exist are decided by their
tickets (#3150, #2833, the web fixes of epic #3017, and the moves in
`architecture-principles.md` §5 *In transition*): each is fixed, or kept by a decision recorded
on its ticket. Until then the rest of this section describes how the existing ones are checked.

A rule or check that takes an escape hatch takes it inline, on the line before the finding:
`// poolmaster-allow-<rule>: <reason>` (in JSX, the same text as a block comment). The reason says
why this one case is right, not that the rule is inconvenient. Two things hold for every marker,
and `rules:check:allow-markers` checks both (`docs/CI-AND-QUALITY-GATES.md` *Allow markers*):

- **A marker sits only where its rule runs.** A marker in a file the rule does not cover excuses
  nothing and reads as if it did, and nothing can tell the next one from it. Rules that guard
  production cost (`no-query-in-loop`, `no-positional-pick`, `no-list-lookup`) are off in test
  code, so a test takes none of their markers. A rule declares its word as `meta.allowMarker`, and
  a check script exports `ALLOW_MARKER` and `readsMarkersIn`; the check reads them there, never
  from a copied list.
- **A marker that waits on other work names it:** `<reason> (waits on #<n>)`, one open ticket,
  last. A lasting reason (a fixed bound, a deliberate fan-out) names none. A daily run fails once
  the ticket closes, so the fix that closes it also deletes the marker, the same exception
  `rules/testing-rules.md` §1C keeps for a known flaky test.

---

## 4. Do Not Preserve Bad Patterns

Do not protect obsolete architecture with inertia.

- Remove or replace stale tests that enforce retired code paths.
- Remove dead endpoints and no-op UI instead of keeping them “for later.”
- Strengthen rules when a refactor reveals a repeated failure mode.

---

## 5. Finding Tasks

Query GitHub Issues. An agent with the GitHub MCP tools uses `list_issues` /
`issue_read`; from a shell it is `gh`:

- `gh issue list` — currently open issues across all epics
- `gh issue view <NN>` — full context for one issue, including a link to its parent epic
- `gh issue view <NN>` on an epic — its plan and its sub-issues

Active plans are exactly the open epics that carry one; do not keep a list of them anywhere else.

---

## 6. Branching, Review, and Merge Cadence

This project uses a **branch-per-slice** flow reviewed by a person. The loop is:

> branch → PR → CI → **the repo owner reads the changeset** → the owner asks for the merge

There is no bot approval step. Branch protection on `main` sets
`required_approving_review_count: 0`; CI and the rule scanners are the automated merge
signal, and the human read is the judgement one.

**The agent does not merge on its own initiative.** It opens the PR, reports what it did,
and stops. Merge happens when the owner asks for it, after their own read.

### What skips the PR flow

Nothing skips the PR. `main` is protected by the `protect-main` ruleset with no bypass
(`docs/CI-AND-QUALITY-GATES.md` *Repository setup — branch protection*): GitHub refuses
every direct push, from agents and the owner alike, and merges only a PR whose required
checks are green, whose CodeQL scan has no high-or-worse security alert or error, whose
branch is up to date with `main`, and whose review threads are all resolved. GitHub rules apply to a whole branch, not to paths, so there is no docs-only
exception.

What a small change skips is the *review*, not the PR.

**Fast lane (PR, no review, the author merges on green):**

- `requirements/` and `tech-specs/` artifacts under active design discussion (before
  implementation begins), and research documents.
- Trivial typo, link, or formatting fixes anywhere in `docs/` or `rules/` that do not change
  rule meaning.

A doc-only PR runs only the `changes` and `all-contract-gates` jobs and CodeQL; every other
required check is skipped, which GitHub counts as passing. Its `season-suite` check comes from the
season suite gate like any PR's (*The season suite before merge* below): when no season row has
to run it passes in about a minute, so the PR is mergeable in a few minutes. The author squash-merges it as soon as it is green, with no review thread and no
merge go. Each merge leaves other open PRs behind `main`, and they must update and re-run CI
before they can merge, so batch fast-lane changes rather than landing them one at a time
while code PRs are waiting.

**Reviewed PR for substantive plan/doc changes.** When a plan or doc change is large enough
to warrant a second pair of eyes — a brand-new ADR, a workflow-rules rewrite, a
multi-section rule addition, a coordinated cross-doc update — it goes through the normal
review flow so the diff is reviewed in one place.

Examples that warranted review in this repo's history:

- Workflow-rules additions that introduce new branching or review semantics.
- A new ADR with cross-cutting impact.

Examples that did not:

- Updating a plan with a mid-execution status note.
- Fixing a broken cross-reference in a rule file.
- Adding a session-handoff "resume here" note.

### Substantive plan or rule change — ask before fast-laning

Before fast-lane merging a non-trivial plan, rule, or ADR change without review, the agent
**must ask the user** whether it should be reviewed first. Phrasing:

> "This <plan / rule / ADR> change is substantive enough that you may want it reviewed —
> should it go through review, or should I merge it once it is green?"

Substantive triggers (any of these → ask):

- Changing the **meaning** of an existing rule (not just refining wording, fixing a typo, or
  updating a cross-reference).
- Adding a **new rule section** that future slices will be audited against.
- Creating a **new ADR** or modifying a published one.
- **Rewriting a process** (workflow steps, review flow, branching convention, slice
  closeout).
- Any change a **future agent will read as canonical guidance** rather than as ephemeral
  execution notes.

The cost of asking once is low; the cost of silently merging a process change that should
have been reviewed is high — process changes propagate through every future slice, and
reverting them after the fact is awkward.

### Docs ride with code (Definition of Done)

When a code slice triggers a doc update — README change, rule cross-reference, API doc
revision, setup-guide line — the doc update lands in the **same PR** as the code change.
The issue for that slice is not closeable until both are in the same merged commit.

Why this matters:

- Standalone doc-only PRs add overhead and break the connection between the change and its
  rationale.
- Doc updates filed as separate stories drift — the code merges and the doc-update story
  sits open until it is stale or forgotten.
- A reader looking at the PR for a code change should see the doc update next to the code,
  not have to chase a follow-up PR.

Standalone doc-only PRs are for changes with no code behind them: the fast lane and the
*substantive plan/doc* cases above. They are **not** a workaround for "I forgot to update
the README in the code slice."

### Branch convention

- One branch per slice. Name: `issue-NNN-<short-slug>` where `NNN` is the issue number and
  `<short-slug>` is a 2–5 word kebab-case description (e.g.
  `issue-118-scores-only-header-guard`).
- Workflow-infrastructure slices with no issue use a descriptive name without the number
  prefix.
- Branch off the current `main` HEAD at slice start. Do not stack branches unless the
  dependency is genuine; when it is, follow *Slices in a series* below.
- Never push directly to `main`; the ruleset refuses it. Every change, docs included, lands
  through a PR (see *What skips the PR flow* above).

### Slices in a series

CI is not where a series of dependent slices loses time: a PR run takes about five minutes
and `main`'s run, deploy included, about eighteen. The time goes in the waits between them.
So:

- **Open the next PR as soon as its local gates pass**, without waiting for the PR it builds
  on to merge. Branch it from the earlier slice's branch and **target `main`**, never the
  earlier branch: CI runs only on pull requests into `main` and into a UI batch branch, so a
  PR aimed at another branch gets no verdict. Its diff carries the earlier slice's commits until that merges; say so in
  the body, naming the PR it builds on, and review only the commits that are new. (A UI
  batch branch, below, is the one other base CI runs on.) Once the
  earlier PR merges, merge `main` into the branch, re-run the gates and push.
- **Combine tiny related tickets into one PR** when each is a small change in the same area,
  with `Closes #NN` for each. The cost is a larger diff and a coarser revert, so keep
  separate anything with a migration, a contract change or its own review question.
- **Two merges close together are fine.** `main` holds one run in progress and one pending,
  and both get their own verdict. A third merge while one is still pending replaces the
  queued run, and the commit it replaced loses its own verdict (see
  `docs/CI-AND-QUALITY-GATES.md` *Trigger model*). So don't wait for a deploy to finish
  before merging the next PR, but don't merge three inside one `main` run either.

### UI batch branches

Web-app-only tickets in a UI epic land through a **batch branch**
instead of one `main` merge each. A `main` merge costs a full run plus the spacing above;
a run of mechanical UI sweeps pays that per ticket for changes that cannot touch the
service, the model or the scoring. The owner opts an epic in; everything else, provider and
service work included, stays on the normal flow to `main`.

- **The branch** is `ui-batch/<n>`, numbered upward, created from `main` by the coordinator
  (GitHub's *create branch*, nothing pushed). One batch is open at a time. Nothing is ever
  pushed to a batch branch: it changes only by ticket PRs merging into it.
- **A ticket branch starts from the batch tip, never from `main`**:
  `git checkout -B <branch> origin/ui-batch/<n>`, and the same when a thread restarts its
  branch after a merge. CI diffs a ticket PR from its merge base with the batch, so a
  branch cut from `main` carries every `main` commit since the batch was cut: the guard
  below fails on any that touched the service, and web ones would be squashed into the
  batch a second time.
- **A ticket PR targets the open batch branch**, not `main`. Its CI is the quick check:
  `changes`, `all-contract-gates`, `service-lint-typecheck`, `poolmaster-build` and
  `poolmaster-unit-tests`; the service suites and `poolmaster-browser-e2e-local` skip. It is
  reviewed as usual (for a mechanical sweep, the diff and the screenshots), and once the
  review approves it is squash-merged into the batch at once: no merge spacing and no
  trial merge of `main`, since nothing deploys from a batch.
- **Web app only.** `changes` fails a batch PR that carries anything outside
  `clients/` and the docs and rule baselines, the lint rules' query-states baseline among
  them (`scripts/ci-changed-areas.mjs`): a change to
  `packages/shared`, the service, `tests/`, a script, a migration or a dependency (a
  `package.json` anywhere included) needs the full suites and goes to `main` as its own PR.
  A ticket enters a batch only with its *Facts* line (§1 *A slice ticket is a checklist*),
  and the coordinator checks it before routing. A ticket that turns out to need an API change
  leaves the batch and lands full stack on `main` in one PR: a fact is never split across
  tickets, and only unrelated web work may be split off. Browser e2e specs under `clients/`
  may change in a batch;
  they first run when the batch lands. So a ticket that changes a test id or a dialog's
  structure first greps `clients/poolmaster/e2e` for the old ids and runs every journey that
  uses them on the local stack (the `run-local-stack` skill) before it merges into the
  batch; otherwise the break first shows on the landing PR.
- **Ticket PR bodies say `Part of #<epic>` and `Refs #<ticket>`, not `Closes`.** A closing
  keyword only acts on a merge into `main`, and the ticket is not done until it is there.
- **Landing a batch, about twice a day, from the landing thread's own branch.** When the
  coordinator calls it, ticket merges into `ui-batch/<n>` stop. The landing thread runs
  `git checkout -B <its-branch> origin/ui-batch/<n>`, merges `origin/main`, resolves any
  conflict, runs the gates (§3) and opens **its branch → `main`**: an ordinary PR, so it
  gets the full CI and browser e2e, the `land-a-pr` trial merge and the normal merge
  spacing, and keeping it up to date with `main` is the usual merge of `main` into that
  branch. Nothing writes to the batch branch, so its ruleset needs no bypass. The PR's
  title is `UI batch <n>: <the tickets in a few words>`; its body carries `Part of #<epic>`,
  one `Closes #NN` for each ticket the batch finishes, and the list of ticket PRs. No second
  review: each ticket was reviewed on its way in. A conflict resolution or a fix that
  changed code gets a quick re-check as on any PR. A red run is fixed on the landing
  branch; the batch does not land red.
- **After it merges**, the coordinator creates `ui-batch/<n+1>` from `main` (which now holds
  batch n), retargets any open ticket PRs to it, each of which merges
  `origin/ui-batch/<n+1>` into its branch, and deletes `ui-batch/<n>` (it was never a PR
  head, so the delete-on-merge setting does not remove it). Cutting `<n+1>` before batch n
  lands would put batch n's tickets into every retargeted PR's diff.
- **Staying current with `main`.** A batch branch is not kept up to date while it fills;
  it meets `main` only on the landing branch. A ticket that needs something just merged to
  `main` waits for the next batch.
- **The tradeoff accepted:** a web-app break can sit on a batch for a few hours before the
  landing PR's browser e2e catches it, and it never reaches QA.

### Review triggers in the PR body

Every PR body carries a **Review triggers** section under the literal HTML comment
`<!-- review:triggers -->`. CI reports on its presence via
`npm run rules:check:pr-review-triggers`, which is **advisory**: a missing marker produces a
warning annotation, not a failure (#284). Write the section anyway — it is read, by the owner
and by the review session, and it is the reason the gate list below can stay mechanical.

The section names what the slice touched that warrants a closer read. This exists because
the owner reviews at file-list-and-changeset resolution, and that is exactly the altitude at
which "this adds a mutating route with no authority preHandler" is most useful — it says
where to zoom in.

`rules/review-triggers.md` holds the trigger list and the rule for maintaining it. The
dividing line: **anything a scanner can detect stays a scanner** — self-reporting it would
be strictly weaker, since the agent attesting is the same context that would have written
the problem. Triggers cover only what needs judgement.

**Blast-radius disclosure is mandatory, not a trigger.** When a slice carries any of the
following, the PR body must say so explicitly, with what it touches and whether rollback is
possible:

- A **destructive database migration**: `DROP TABLE`, `DROP COLUMN`, `RENAME COLUMN` on a
  populated column, type narrowing, or adding `NOT NULL` without a backfilled default.
- A **data backfill or one-time data-modifying operation** against production-shaped data.
- Any other **non-reversible production effect**: deleting production records, retiring an
  endpoint with active consumers, removing a feature flag gating production behavior.

A reviewer scanning a file list will not infer `DROP COLUMN` from a migration filename. For
these specifically, state what the operation does, what data it touches, the rollback plan
(or "none — this is one-way"), and whether a dry-run was performed.

### The season suite before merge

Derek 2026-12-23 (#3260): the full-season suite runs on a pull request twice, when it is opened
and again before merge, but not on each review-fix push. Everything else in CI runs on every push.
It runs from `.github/workflows/season-gate.yml`, and its `season-suite` job is a required check.

- **For now (Derek 2027-01-02, #3260): no PR plays the rows; main plays them once for every
  three backend merges.** Until the refactor's PRs have landed, everything below this point is
  switched off. The suite was 48% of all runner time and PRs waited up to 100 minutes for runners,
  and with no production a fault found a few merges late costs less than a season run on every
  PR. On a pull request the gate is one short job: `season-suite` reports green on every head
  and says it played nothing, so no toggle is needed and the check stays required. A push to
  `main` starts `season.yml`, and it plays the rows when three backend merges have landed since
  they last played (`scripts/season-main-due.mjs`; a backend merge is one whose files the suite
  covers, so a web-app-only or documentation-only merge does not count), when at least one has
  waited four hours (the schedule is that backstop, and GitHub starts it hours late), and always
  when the last run was red. A newer merge never cancels a run that has started. What this gives
  up: a fault the season suite would have caught now reaches `main`, and is found up to three
  backend merges later. A red run opens "Scheduled run failing: Full-season suite" with the
  merges since the last green run, newest first; the fault is among them. A red season run on
  `main` is a red `main`: fix it before other API work merges (§1). Before pushing, still run
  locally the rows your change reaches (§3). To go back: the opening note of
  `season-gate.yml` names the edits.
- **Opening run.** Opening a PR into `main` starts it. A PR opened as a draft gets no run when
  it opens, and its `season-suite` check reports red until the PR is marked ready, which starts
  the run.
- **In between.** A push starts no season run, so the new head has no `season-suite` check and
  `protect-main` holds the merge as waiting for it. A missing run never counts as a pass. The
  implementer runs the rows the change can reach locally on each push (§3).
- **Before merge.** Once review has approved and the head is green, the implementer trial-merges
  `main` locally and runs the checks. `main` is pushed into the branch only when the trial conflicts
  or a check fails on it, because a push restarts all of CI. Then they convert the PR to a draft
  and mark it ready for review (the `land-a-pr` skill, Step 2b). Marking it ready is the pre-merge
  run: an ordinary pull_request run, the kind `protect-main` counts. It plays the PR merged with
  `main` as of the head's last push, the same `main` the head's other required checks ran against.
  GitHub doesn't recompute a PR's test merge when `main` moves. That's no weaker than before:
  the ruleset has never required a branch to be up to date. The local trial merge against current
  `main` covers the gap, and so does the season run on `main` after the merge, which catches two
  green PRs that break each other. Wait for `season-suite` and every season row on that head to pass,
  then squash. When the opening run is green on the exact head being merged (nothing pushed since),
  that run counts and the toggle is skipped. A push after the toggle needs the toggle again. A PR
  that goes back to draft for more work runs again when it is marked ready, and that's the
  intended behaviour.
- **Not a dispatch.** `season-gate.yml` keeps `workflow_dispatch` only as a manual re-run for
  diagnosis. A dispatched run's `season-suite` check does not clear `protect-main`, even when it
  is green on the PR's head (PR 3736, `docs/CI-AND-QUALITY-GATES.md`), so nothing relies on it.
  A branch cut before `season-gate.yml` reached `main` keeps a green `season-suite` it already
  has on its head. Otherwise it merges `main` in, which brings the gate, and takes the toggle.
- **After merge.** Each push to `main` runs the gate too, and a red one is read like any red main
  (the `fix-broken-ci` skill). Not for now: see the first point.

### Slice closeout protocol

When an agent finishes a slice:

1. **Verify the slice-completion checklist** in §1 — gates run, traceability present, defect
   protocol satisfied if applicable, no app-code fakes added.
2. **Run all required local gates** (`rules/testing-rules.md` §3). Do not push on a "likely
   green" assumption. CI is now the primary automated merge signal, which raises the cost of
   a red push.
3. **Commit** with the issue number in the footer (`#NN`). One slice = one commit where
   practical. Keep closing keywords out of the commit — they belong in the PR body, so the
   issue closes on merge rather than on push.
4. **Push the branch.**
5. **Open a PR** with `gh pr create`. Title: short imperative summary. Body: `Closes #NN`
   for the slice's issue, the parent epic, one-paragraph context, the gates that were run,
   and the `<!-- review:triggers -->` section. For defect-fix slices, state explicitly that
   the failing test was observed to fail before the fix landed.
6. **Report and stop.** Summarize the change and what the triggers flag. Do not merge.

Merge happens when the owner asks. Before squashing, merge `main` into the branch and run the
migration order check locally (`npm run rules:check:migration-timestamps`): a green run from
before `main` gained a later migration would otherwise merge one that sorts too early, wherever
`main` does not require a branch to be up to date. At that point the agent runs
`gh pr merge --squash --delete-branch`. The `Closes #NN` keyword closes the issue on merge;
the agent still adds the closing comment per §1, since the keyword records *that* it closed,
not *what happened*.

Running `/code-review` before opening the PR is a good habit rather than a rule: it costs
one command and puts findings where the owner is already looking.

### Branch lifecycle

- Open branches stay short-lived (hours to days). A branch open longer than its story has
  been in progress is a sign the work has stalled — close or split it.
- **The remote branch is deleted on merge automatically.** The repo has
  `delete_branch_on_merge: true` set at the repo level, so any merge cleans up the head
  branch. Verify with `gh api repos/derek-dorazio/pool-master --jq '.delete_branch_on_merge'`.
- **CLI merges should still pass `--delete-branch` explicitly.** The repo-level setting is
  the safety net for UI merges and any case where the flag is forgotten.
- The local branch can be deleted with `git branch -d <branch>` once switched back to `main`.
- Reopened stories spawn a new branch; do not reuse a merged one.

### Applying Terraform

A Terraform change merges like any other slice, but merging it changes nothing in AWS: an
apply does, and only the repo owner runs one, from their own machine with their own AWS
credentials. CI never applies, and an agent session cannot (it has no AWS credentials). An
agent whose slice needs an apply hands the owner copy-paste steps; the `apply-terraform`
skill is the sequence.

- **Apply from an up-to-date `main` that contains the change.** State is shared, so an apply
  makes AWS match the checkout it runs from. An apply from a PR branch that lacks another
  branch's already-applied change reverts that change. When a change has to be applied before
  its PR merges, rebase the branch onto current `main` first.
- **The plan lists only the resources the change names.** Anything else (a replace, a
  destroy, a resource the change never touched) means the checkout or the state is not what
  the change assumed. Stop and investigate; never apply past it.
- **Secrets are reused, never regenerated.** `jwt_secret` and `db_password` take the values
  the environment already has. A new `jwt_secret` signs every member out; a new
  `db_password` resets the RDS master password while the tasks already running still hold the
  old one.
- **Apply a saved plan file and delete it after.** `terraform apply <plan file>` applies what
  was reviewed and nothing newer. The file holds every sensitive value in plain text, so it
  is git-ignored and never kept.
- **The change is done when its effect is observed**, not when the apply exits. IAM, DNS, SES
  and security-group changes take effect at the apply; core-api environment changes reach the
  running service only on the next deploy (`infrastructure/terraform/README.md`, *How
  Terraform's Task Definition Env Reaches the Service*).
