# @poolmaster/test-data-documents

Test data as provider documents (#3290): the documents the `TEST_DATA` provider's leagues are
loaded with, and the code that writes, dates and sends them. It depends on the contract package
alone (the SDK and the document schemas), with no Prisma and no API import, so tests and the
sender share it and neither can reach the database through it.

## What is here

| Part | What it does |
|---|---|
| `src/writer/` | Builds a league's documents from a description of its events, one module per scoring family (`stroke-play.ts`; `finish-position.ts` for a field's race, sent as the sessions it plays; `head-to-head.ts` for two teams meeting in games: a week's slate or a bracket's matches, a series' games, shoot-outs and called-off games). It names no league: every value comes from the description. A writer states every value its family's real feed states, so test data runs the fed path (stroke play: each golfer's leaderboard place), and nothing that feed does not state: no odds, since no feed of ours sends them, so a test field has none until a root admin enters them, as a real one would. |
| `src/shift.ts` | Moves every instant of a document by a whole number of weeks. Which values are instants is read from the contract's schema of a load, never from a list of field names. |
| `src/document-set.ts`, `src/read-set.ts` | A document set: a folder with a `manifest.json` (provenance, the sport league by URL segment, the provider league, the documents in load order, each SCORES document's due moment) and its documents. Any document the contract would refuse fails when the set is read. |
| `src/set-seats.ts`, `src/seats.ts` | A set's optional `seats.json`: each seated postseason's teams by seed group and seed, or by play-in match and side, its seed groups' names and its play-in links. A game feed sends no seeds, so the sender keys them in through the root admin's seat routes, as the set-bracket-seeds skill does. |
| `src/sender.ts` | Loads a set into a running PoolMaster through its API as a root admin. Routes only. |
| `src/send-sets.ts`, `src/cli.ts` | The *Load test data* run: chooses sets by folder (a folder of sets stands for each beneath it), refuses two sets of one sport league, reads and checks every chosen set before anything is sent, signs in as a root admin, sends each set and writes a Markdown report. `npm run test-data:send`; how to run it is in `docs/PROVIDER-DOCUMENT-LOADING.md` *Loading the committed sets*. |
| `src/rate-limited-fetch.ts` | The run's fetch: a 429 from the request limit waits out its Retry-After and sends again. |
| `src/play.ts` | Playing a loaded set ahead of real time: `playedThrough` restates each game, and each tournament or race slot, that starts by a moment as started just past, in each EVENTS, FIELD and SCORES document that states it, so contests lock by it and its score loads through the scores sync as a feed's would. It is the one function that restates a start: suites and the browser stack call it, never a clock or a kickoff route. `loadedOffsetOf` (in the sender) reads back the move the set's first load chose. |
| `sets/` | The committed sets, one folder per test data file and sport league, with last season's dates; a set of real events as played (its documents name the PoolMaster provider) keeps its real dates. |

## How the sender runs

1. It makes the test data provider and the set's provider league where they are missing. A set of
   real events as played (`DocumentSet.provider` is `POOLMASTER`) makes its provider league under the
   PoolMaster provider instead, is never moved (step 4) and makes no test slot: its places name the
   Season's real slots (docs/PROVIDER-DOCUMENT-LOADING.md *Real events as played*).
2. For each kind the set holds, it looks at what the sport league's sync of that kind reads:
   - nothing: it selects the test data provider league for it and writes the identity mappings;
   - the set's provider league: nothing to set up;
   - another provider: it sends no document of that kind, and says so on each one's row
     (`OTHER_PROVIDER`). The sender never changes a selection that exists; switching a fed league
     to test data is a root admin's action on the switch screen.
3. It gives the league's current Season the documents' Season id, unless the Season already has an
   id at the provider league (selecting a provider that names our keys gives it one), and loads
   Season-wide documents under the id it has.
4. It works out the move once: at the first load, the whole weeks that start the set's first event
   `firstStartAfterMs` from now (never earlier), measured from the first moment any event, slot or
   session starts (`firstStartOf`); on every later run, read back from the EVENTS
   document as last loaded (`getNewestProviderDocument`), never from the time of the run. A day-only
   date stays at the start of its day and every game keeps its weekday; across a clock change a
   local start drifts by an hour, which test data accepts.
5. Where the set has `seats.json`, once the EVENTS (and ROSTER) documents have loaded and before
   anything else, it seats each event's teams through the seat routes (with the event's
   `teamsSetAt`, moved, where the set states when the bracket was announced), writing only seats, names
   and links that differ (never removing a seat), and stops, naming the event, when the event's
   SEATS_FILLED ready check still fails: a short `seats.json` is a set to fix.
6. It sends each document in order, unless:
   - its moment has not passed (`NOT_DUE`);
   - a later document of the same sync and event is due too, which restates all of it
     (`SUPERSEDED`): a run never sends an event's scores backwards;
   - it equals the document last loaded for its sync (`UNCHANGED`).

   A load the API answers with `PROVIDER_DOCUMENT_NOTHING_TO_SYNC` (its event takes no sync of
   the kind now, such as scores for a draft) stores nothing and is recorded as `NOT_TAKEN_NOW`; a
   later run sends it again. Whether an event takes a sync is the API's to say, never the sender's.
   It waits for the league's jobs each load queues before the next, and no other league's.
7. With `release`, once an event's FIELD document is in (loaded now or before), it releases the
   event through the Release route while it is a draft (`RELEASED`), and leaves a released event
   alone; the field sync has already tiered and priced the field. Off by default: a site's root
   admin may release by hand.

Each event lands on a test slot of its own, so the sender names each event's place, and each week's
poll in the EVENTS document (`weekPolls`, #2165), by that test slot's id: a week's poll goes to the
test slot of every event placed in that week. A manifest's `providerLeague.pollRankCount` is the
real league's poll size, stated when the sender makes the provider league. The size is set only then,
so the sender refuses a set whose provider league already exists with another size, naming both,
rather than load weeks whose polls would never be stored.

A run is safe to repeat and to resume after a run that stopped half way: what was loaded is not
sent again. The events sync makes no event that has already started, so a set's EVENTS and FIELD
documents load ahead of the first event, and its scores on later runs.

## Where the sets came from

Each set was converted once from a file of the old test data loader, now deleted (#3290); its
manifest's `provenance` says which. The committed sets are the source: a change is made to the set.
