# Loading provider documents

A league with no licensed feed gets its events, fields and scores from documents a root admin
loads. This page is the working routine: the one-time set-up of such a league, what a load is on
screen and through the API, and an example document of each kind to start from. What a document
means to the sync, every refusal, and the model behind it are in
[LIVE-SPORTS-DATA-SYNC.md](LIVE-SPORTS-DATA-SYNC.md) under *A provider of loaded documents*.

Everything here goes through the API as a root admin. Nothing is written to the database
directly, and nothing in the code names a league: the routine is the same for every league, and
the league it is run for is chosen by the calls.

## Setting a league up, once

| Step | Call | On screen |
|---|---|---|
| The provider league, under the PoolMaster provider (with `pollRankCount`, the ranks in each week's poll, for a league whose ranked contests read one) | `createProviderLeague` | (API only) |
| Turn the sport league's syncs on with it | `selectSyncProviders` with the provider league | the Syncs card, Choose provider |
| Each Season's id at the provider | `addSportLeagueSeasonProviderId` | Structure, Seasons |
| The mapping rows of its slots, positions, conferences, divisions and seed groups | `writeSportLeagueProviderIdentityMappings` | a Syncs row's Details, Mappings |
| The expected gap between loads, where one is wanted | `updateProviderLeague` with `loadExpectations` | a Syncs row's Details, Expected loads |

A new Season queues no events sync of its own: the provider's syncs start on load, so its events
row shows it has not run yet until the first `EVENTS` document is loaded, which syncs the Season.
Nor does the app queue a rating window week's field or scores sync, or a final Game's box score
read, for such a provider: each comes with its loaded document, and a box score still missing past
its provider league's wait raises a finding that asks for the load.

The mapping step is run again whenever a slot definition, position, conference, division or seed
group is added: it only adds the rows that are missing. A document that names one with no row
raises an unmapped-value finding, and the finding offers the same step.

## Moving some syncs of a fed league to loaded documents

A league whose events come from a licensed feed can take one sync, such as its scores, from loaded
documents instead (#3288). Each sync kind reads its own provider; the one lookup is
`syncProviderOf(league, kind)`.

| Step | Call | On screen |
|---|---|---|
| The provider league, under the PoolMaster provider | `createProviderLeague` | (API only) |
| Re-map onto it, for the syncs to move | `queueProviderRemap` with the provider league and `syncKinds` | the Syncs card, Change provider |
| Move the syncs once the re-map is ready | `selectSyncProviders` with the provider league and the same `syncKinds` | the same dialog |

The re-map maps the sport league to the provider league first, if it is not mapped yet, through
the same writer and with the same refusals as the switch. A provider naming our keys reads no feed
and matches nothing: its re-map writes the league's identity rows at the new mapping (the same
action as the set-up's mapping step: slots, positions, conferences, divisions, seed groups,
Seasons, events, participants and Games, each only where missing), and raises no finding. A mapping
no switch follows is harmless: no sync reads it. The identity rows stay after a later switch away.

From then on a document names our own ids: a `SCORES` document names our Season's id (or the
event's) as its `eventReadId` and our Game ids for its games. No `FIELD` document is needed.

## Loading a document

**On screen.** The league's Events tab has a Syncs card with a row per sync kind, and each event's
Field and Rounds tabs have the event's own row. For a league that syncs from loaded documents each
row says so and offers **Load a document**, which opens the load screen
(`/manage/providers/load-document`); the Providers page links the same screen. Choose the document
file and load it. The file is checked whole before anything is sent, and the API checks it again:
a document with a problem changes nothing, and the screen lists where each problem is in the
document. A loaded document queues the sync of its kind for each Season or event it is for, and
the runs show on Activity like any sync.

The address the screen is opened with only chooses which last loaded document its download
fetches. A document states its own provider league, kind and Season or event, and the API decides
what it is for.

**Through the API.** `POST /api/v1/ingestion/provider-documents` (`loadProviderDocument`) with the
document as the body, answered 202 with `{ providerDocumentId, syncsQueued }`.

**Order.** An `EVENTS` document first; then each event's `FIELD` document; then `SCORES` once the
event is released. A document for an event its `EVENTS` document has not made yet is refused.

## Starting from the last loaded document

**Download the last loaded document**, on a Syncs row's Details and on the load screen, saves the
newest document loaded for that sync as a file: `GET /api/v1/ingestion/provider-documents/newest`
(`getNewestProviderDocument`) with `sportLeagueId`, `kind`, and `sportEventId` for an event's
`FIELD`, `SCORES` or `BOX_SCORES` (`sportLeagueSeasonId` picks another Season than the league's
current one for `EVENTS` and `ROSTER`). The usual routine is to download it, edit it and load it
again.

The download is shown only where the API says it can be fetched from that row
(`LAST_LOADED` in `documentDownloads` on the Syncs row). A league's row offers it for `EVENTS` and `ROSTER`,
whose documents cover a Season. A `FIELD`, `SCORES` or `BOX_SCORES` document covers one event, so
its download is on that event's page: open the event, and its Syncs row's **Load a document**
leads to the load screen with the download. The league's row for those kinds still opens the load
screen, with no download.

It is the document as it was loaded, not the data as it stands: **an admin's corrections and fills
made since that load are not in it.** Loading it again unchanged changes nothing. Where nothing
has been loaded for the sync yet, the download is refused (404 `PROVIDER_DOCUMENT_NOT_LOADED`):
start from a sample instead. A stored document in an older shape version is refused with 422
`PROVIDER_DOCUMENT_UNREADABLE`.

## Starting from a sample

Where nothing has been loaded for a sync yet, its row offers a sample instead (`SAMPLE` in
`documentDownloads`): `GET /api/v1/ingestion/provider-documents/sample`
(`getSampleProviderDocument`), asked with the same query as the last loaded document. It answers
the kind's example document below in the current shape version, with its header filled from the
scope asked for: the provider code and provider league code the kind syncs from, and the
provider's id for the Season, or the id the event is read by. Replace the example values with the
league's own and load it. A sample loaded back with its body unchanged is refused (422
`PROVIDER_DOCUMENT_IS_THE_SAMPLE`); anything edited loads as any document. The sample is refused
where the kind's provider syncs on the schedule (422 `PROVIDER_TAKES_NO_DOCUMENTS`) and where the
Season or event has no id at the provider yet (422 `PROVIDER_DOCUMENT_SCOPE_NOT_NAMED`: give it
its provider id first).

## Example documents

One document of each kind, with example values throughout (`example-league`, "Example
Participant One"). They are the same examples the API publishes on each kind's schema and serves
as the sample download (below): a test compares this page with them. An example loads once its
header names the league's own provider league and Season or event, and its body the league's own
data; loaded with its body unchanged it is refused (422 `PROVIDER_DOCUMENT_IS_THE_SAMPLE`). A slot
is named by its definition's key (`example-slot` here), a position by its code.

### EVENTS

A Season's events. Load this one first: it makes the events the other kinds are for.

Every start a document gives (a slot's `startsAt`, a regular-season game's `startsAt`) comes with
its `startsAtPrecision`: `DATE_TIME` when the time is known, `DATE` when only the day is, sent as
that day's 00:00 UTC. A day-only start is a missing time (#3097): the slot is flagged
`START_TIME_MISSING` two days before that day, locks at its lock profile's fallback time, and only
its own status (under way or completed) starts it. A slot's `endsAt` comes the same way with its
`endsAtPrecision` (#3570): a day-only end (a tournament's last day) is read as the end of that day
in the sport league's time zone, never as 00:00 UTC. An event's own `end` is an object of `at` and
`precision` the same way, left out where the provider states no end. `EVENTS` and `FIELD`
documents are shape version 4 since the event's end took its precision (version 3 added the slot
end's, version 2 the start's).

`scheduleState` says whether `events` is the Season's whole schedule (#2644): `COMPLETE` when no
event will be added, `INCOMPLETE` while more are to be announced. A cup over every slot of the
Season (a Season Cup, a Clutch Cup) crowns only once its Season's schedule is `COMPLETE`. Leave it
out when the league has not said: the sync then leaves the Season's schedule as it is, and a root
admin may state it complete. A document's `COMPLETE` closes a root admin's statement it agrees
with; its `INCOMPLETE` replaces one, and the Findings page shows `ADMIN_FILL_REPLACED` about it.
The field is optional, so the shape version stays 2.

`scheduleState` says whether `events` is the Season's whole schedule (#2644): `COMPLETE` when no
event will be added, `INCOMPLETE` while more are to be announced. A cup over every slot of the
Season (a Season Cup, a Clutch Cup) crowns only once its Season's schedule is `COMPLETE`. Leave it
out when the league has not said: the sync then leaves the Season's schedule as it is, and a root
admin may state it complete. A document's `COMPLETE` closes a root admin's statement it agrees
with; its `INCOMPLETE` replaces one, and the Findings page shows `ADMIN_FILL_REPLACED` about it.
The field is optional, so the shape version stays 2.

`weekPolls` states each week's published poll (#2165), for a league whose provider league has a
`pollRankCount`: the week by its place, as its games name theirs, and each ranked team by its id with
its rank, 1 the best. The events sync stores a week's poll once every team in it maps to a
participant, and never writes an empty one; a week left out waits, and raises `POLL_MISSING` when
its first game is close. The field is optional, so the shape version stays 4.

```json
{
  "kind": "EVENTS",
  "shapeVersion": 4,
  "providerCode": "POOLMASTER",
  "providerLeagueCode": "example-league",
  "providerSeasonId": "example-season",
  "events": [
    {
      "idKind": "EVENT",
      "externalId": "example-event-1",
      "name": "Example Event One",
      "startDate": "2027-03-04T17:00:00.000Z",
      "end": { "at": "2027-03-07T23:00:00.000Z", "precision": "DATE_TIME" },
      "providerSlots": [
        {
          "place": {
            "matchType": "PROVIDER_CODE",
            "code": "example-slot"
          },
          "startsAt": "2027-03-04T17:00:00.000Z",
          "startsAtPrecision": "DATE_TIME",
          "endsAt": "2027-03-07T23:00:00.000Z",
          "endsAtPrecision": "DATE_TIME"
        }
      ]
    }
  ],
  "scheduleState": "INCOMPLETE"
}
```

### FIELD

One event's field, named by the id the event's reads are asked with (`eventReadId`, here the event's own `externalId`).

```json
{
  "kind": "FIELD",
  "shapeVersion": 4,
  "providerCode": "POOLMASTER",
  "providerLeagueCode": "example-league",
  "eventReadId": "example-event-1",
  "event": {
    "idKind": "EVENT",
    "externalId": "example-event-1",
    "name": "Example Event One",
    "startDate": "2027-03-04T17:00:00.000Z",
    "end": { "at": "2027-03-07T23:00:00.000Z", "precision": "DATE_TIME" },
    "providerSlots": [
      {
        "place": {
          "matchType": "PROVIDER_CODE",
          "code": "example-slot"
        },
        "startsAt": "2027-03-04T17:00:00.000Z",
        "startsAtPrecision": "DATE_TIME",
        "endsAt": "2027-03-07T23:00:00.000Z",
        "endsAtPrecision": "DATE_TIME"
      }
    ],
    "participants": [
      {
        "externalId": "example-participant-1",
        "name": "Example Participant One"
      },
      {
        "externalId": "example-participant-2",
        "name": "Example Participant Two"
      }
    ]
  }
}
```

### SCORES

One event's scores as they stand. Each load states every round so far; the event must be released first.

```json
{
  "kind": "SCORES",
  "shapeVersion": 1,
  "providerCode": "POOLMASTER",
  "providerLeagueCode": "example-league",
  "eventReadId": "example-event-1",
  "scores": {
    "category": "GOLF",
    "externalEventId": "example-event-1",
    "rounds": [
      {
        "participantExternalId": "example-participant-1",
        "round": 1,
        "strokes": 70,
        "scoreToPar": -2,
        "thru": 18,
        "status": "FINISHED"
      },
      {
        "participantExternalId": "example-participant-2",
        "round": 1,
        "strokes": 72,
        "scoreToPar": 0,
        "thru": 18,
        "status": "FINISHED"
      }
    ]
  }
}
```

### ROSTER

A Season's players, for a league whose contests pick players of teams.

```json
{
  "kind": "ROSTER",
  "shapeVersion": 1,
  "providerCode": "POOLMASTER",
  "providerLeagueCode": "example-league",
  "providerSeasonId": "example-season",
  "players": [
    {
      "externalId": "example-player-1",
      "name": "Example Player One",
      "teamExternalId": "example-team-1",
      "teamName": "Example Team One",
      "positionCode": "example-position"
    },
    {
      "externalId": "example-player-2",
      "name": "Example Player Two",
      "teamExternalId": "example-team-1",
      "teamName": "Example Team One",
      "positionCode": "example-position"
    }
  ]
}
```

### BOX_SCORES

The player stat lines of an event's games, each naming its game.

```json
{
  "kind": "BOX_SCORES",
  "shapeVersion": 1,
  "providerCode": "POOLMASTER",
  "providerLeagueCode": "example-league",
  "eventReadId": "example-event-1",
  "lines": [
    {
      "providerGameId": "example-game-1",
      "playerExternalId": "example-player-1",
      "playerName": "Example Player One",
      "teamExternalId": "example-team-1",
      "stats": [
        {
          "stat": "POINTS",
          "value": 21
        }
      ]
    }
  ]
}
```

## Test data as documents

Where an environment allows test data, last season's data is loaded the same way, through the
`TEST_DATA` provider: each test data file is a committed document set, and a sender loads it through
the same route as above, with its dates moved by a whole number of weeks so its events start soon.
The sender never changes a provider a league's sync already selects: a league whose sync of a kind
reads a licensed feed takes no test data of that kind. A league takes its events from its feed or
from test data, never both at once (Derek, 2026-12-23, decisions log #3260): to test a fed league
with loaded documents on QA, a root admin switches its syncs to the test data provider on the
league's provider screen, and switches them back afterwards. The sets, the writer that builds them and
how the sender runs are in
[packages/test-data-documents/README.md](../packages/test-data-documents/README.md).

## Real events as played

A league with no licensed feed can also take real events, entered by us (#2033 rebuild, Derek's
choice of 2026-12-25 for the 2026-27 College Football Playoff). Such a set is committed beside the
test data sets, but its documents name the **PoolMaster** provider, the push provider for real data
(ADR 0016), with a provider league of its own. The sender then:

- makes its provider league under the PoolMaster provider (every site has that provider, from its
  reference data), and never asks for the test data provider, so it loads where test data is refused;
- moves none of its dates: every kickoff, lock and due moment is the real one;
- makes no test slot: its places name the slot definitions' keys, which the identity mappings map
  to the Season's real slots; its Season is named by our Season's id, as a provider naming our keys
  names it.

A league holds one source at a time: never load a real set and a test data set of the same league
(the run refuses two sets of one league anyway).

Two things differ from last season's data:

- **A round played before the first load.** The events sync makes no event that has started
  (#1821). Where the event's first round was played before the set was first loaded, its `EVENTS`
  document (and each `FIELD` document's event) lists the rounds from the first one still to come;
  a one-event competition's event takes the played round beside them, and that round's games and
  finals load from the `FIELD` and `SCORES` documents as usual.
- **The bracket's announcement time.** A game links to its match only if it kicks off after both
  its sides were seated, so the set's `seats.json` states `teamsSetAt`, when the bracket was
  announced. Without it, games already played when the seats are written link to nothing.

After each game, its final goes in as a new `SCORES` document restating every final so far (and,
once a round's teams are known, a `FIELD` document with that round's games), added to the set's
manifest with its `dueAt`, then the set is sent again with *Load test data*. A root admin can load
the same file at once on the load screen instead; the next run then finds it `UNCHANGED`.

## Loading the committed sets

The committed sets are loaded by one run, the same everywhere: it reads each chosen set, checks
every document against the contract before anything is sent, signs in as a root admin and sends
each set through the sender. It takes any set: each names its own sport league and provider
league, so the run names none.

- **QA:** *Actions → Load test data → Run workflow*, with `sets` (folders under
  `packages/test-data-documents/sets`, space separated: a set such as `golf-2026/pga`, a folder of
  sets such as `golf-2026`) and `mode`. `check` (the default) reads the sets
  and lists each one's documents, sending nothing; `send` loads them. It signs in as the E2E root
  admin.
- **Locally:** with the API running, `POOLMASTER_SEED_BASE_URL=http://localhost:3000
  POOLMASTER_SEED_ADMIN_IDENTIFIER=<root admin> POOLMASTER_SEED_ADMIN_PASSWORD=<password>
  npm run test-data:send -- --set golf-2026`, adding `--check` to send nothing and `--report
  <file>` for the Markdown report.

`first_start_in_days` (`--first-start-in-days`, default 3) is how far ahead a set's first event
starts on its first load; every later run keeps the move that load chose. Each run loads what has
come due since the last, so a set's scores go in by running it again as its events are played.
The report lists every document with its outcome (`LOADED`, `UNCHANGED`, `NOT_DUE`, `SUPERSEDED`,
`NOT_TAKEN_NOW`, `OTHER_PROVIDER`, `RELEASED`); a set that stops leaves the others to run, and the run fails.

`release` (`--release`, off by default) releases each event for contests once its field is in, through
the same Release route as the event's page, and leaves an event already released alone. The field
sync has already given the field its tiers and prices. Without it every event stays a draft, for a
root admin to release by hand; an event takes no `SCORES` until it is released. The browser suite's
stack loads with it.

The site decides whether it takes test data: where it does not, the test data provider's set-up
route refuses, and the run stops on that answer before it writes anything. A run refuses two sets
of one sport league (two NFL sets, say): a league holds one set's events at a time, so choose one.
For the same reason `.` (every set) is refused while two sets name one league, as the two NFL sets do.

**Rebuilding QA after a reset.** Reset QA (only on the owner's word), deploy, turn on each fed
league's syncs, then run *Load test data* with `send` for the leagues that take test data. The run
makes the same calls the set-up table above lists, so a reset league is meant to need nothing done
by hand first: every set loads on a fresh site, a tournament league's Season with no slots yet and
a one-game round included (#3290 P1b, #3692). The `load-test-data` skill is the same routine for an agent.

**The QA smoke's tournament.** The QA smoke (the golden journey's acts 1-3, run after each deploy)
plays one loaded golf tournament, named by the repository variable `POOLMASTER_E2E_GOLDEN_EVENT`
as `<set folder>#<event id>`, such as `golf-2026/pga#pga-tour-2026-biltmore-championship-asheville`.
It has no default and nothing falls back to a hand-made event: unset, or naming an event the site
has not loaded, the smoke fails at once and says which. So a rebuild that keeps the smoke
running does two more things, once the league is chosen: it loads and releases that league's set
(*Load test data* with `send` and `release`, or locally `npm run test-data:send -- --release --set
<set folder>`), and it sets the variable (*Settings → Secrets and variables → Actions →
Variables*). The tournament must not have started: the smoke creates contests on it. The sender
dates a set a few days ahead of the moment it is loaded, and a loaded tournament then moves on with
real time, so the smoke keeps passing only until its tournament starts. Choose the set's event that
starts latest within the smoke's reach (its `startDate` in the set's EVENTS document, as loaded),
and once that tournament has started, set the variable to the next unstarted event, or reload the
set after a QA reset. The local
browser stack sets the same variable in `ci.yml` to the PGA set its load step sends.

## Checking a league end to end on QA

The routine a new league with no licensed feed is proven with on QA, by routes only. On QA it is
run for the LPGA; the same steps prove any league.

1. Set the league up as above, with a provider league of its own.
2. Load an `EVENTS` document for the current Season with one tournament whose slot key is one of
   the league's slot definitions. Activity shows the events sync completed, and the event is on the
   league's Events tab as a draft.
3. Load the event's `FIELD` document. The event's Field tab lists the golfers.
4. Release the event, then load a `SCORES` document. The event's Rounds tab shows the scores.
5. Download the last loaded `SCORES` document, change one score, load it. The Rounds tab shows the
   change and the run reports one change.
6. Load the same file again. The run reports no changes.
7. Set an expected gap of a few minutes for `SCORES` while the event is in play and load nothing:
   Findings shows the load as overdue, and the next `SCORES` load resolves it.
