---
name: load-test-data
description: Loading the committed test data document sets onto a site through its API — after a QA reset, to put a league's test events back, or locally for a screen or a journey. Takes the site's base URL; checks the sets, sends them as a root admin, reads the report, and runs again as scores come due. Use when a league that takes test data needs its events, fields and scores loaded or rebuilt.
user-invocable: true
allowed-tools: [Read, Grep, Glob, Bash]
---

# Loading the committed test data sets

Test data is last season's documents, committed as sets under `packages/test-data-documents/sets`,
loaded through the `TEST_DATA` provider's load route as a root admin would load them. The run makes
the same calls as the set-up table in `docs/PROVIDER-DOCUMENT-LOADING.md` *Setting a league up,
once* (provider league, sync selection, the Season's provider id, identity mappings, switching the
league on), then loads each document that is due. It calls only routes: no step opens a database
connection (`rules/architecture-principles.md` §2 principles 15 and 16). How a run behaves is
`docs/PROVIDER-DOCUMENT-LOADING.md` *Loading the committed sets*; how the sender decides each
document is `packages/test-data-documents/README.md`.

**Argument: the site's base URL**, such as `http://localhost:3000`. It is required; never assume
one. On QA, run the *Load test data* workflow instead of the local command, and only on the
owner's word: QA is shared.

## Steps

1. **Choose the sets.** A set is a folder with a `manifest.json`; a folder of sets (`golf-2026`)
   stands for each set beneath it. A sport league takes one set at a time, and the run refuses two
   of one league: pick one. To rebuild after a reset, choose a set for each league that takes test
   data, never one whose syncs read a licensed feed (a league takes its feed or test data, never
   both; the run reports such documents as `OTHER_PROVIDER` and changes no selection).
2. **Check first.** `npm run test-data:send -- --set <folder> --check` reads each set and checks
   every document against the contract, sending nothing. A set that fails here is a set to fix,
   not a document to edit by hand on the site.
3. **Send.** With the API running at the base URL, set `POOLMASTER_SEED_BASE_URL`,
   `POOLMASTER_SEED_ADMIN_IDENTIFIER` and `POOLMASTER_SEED_ADMIN_PASSWORD` (a root admin) and run
   `npm run test-data:send -- --set <folder> --report report.md`. The site refuses where it takes
   no test data; stop there, never work around it.
4. **Read the report.** Each document has an outcome: `LOADED`, `UNCHANGED`, `NOT_DUE`,
   `SUPERSEDED`, `NOT_TAKEN_NOW` or `OTHER_PROVIDER`. A set that stopped names the call and the
   API's answer; the other sets still ran.
5. **Run again as events are played.** Scores load once their moment has passed, and a draft event
   takes no scores until it is released (`NOT_TAKEN_NOW`). A later run sends only what is new; the
   first load's move of the dates is kept.
6. **Check the league.** Its Findings show nothing open from the load, and its Events tab lists the
   set's events. A finding is answered the way the Findings page offers, not by another load.

## Traps

- `--first-start-in-days` matters only at a set's first load: later runs keep that move. To start
  a set over, its league's loaded events must go first, which is a reset, not a flag.
- Two sets of one league in turn replace each other's events. Choose one per league per site.
- The old file loader (`npm run seed:golf`) is a different, retiring path; this skill never uses it.
