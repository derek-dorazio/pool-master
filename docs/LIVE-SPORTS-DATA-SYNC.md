# Live Sports Data Sync

How a sport league's data gets from a provider (BALLDONTLIE) into PoolMaster: which leagues
sync, what each sync writes, what starts it, and what a new league adds. It describes `main` and
is written for reviewing provider PRs. Derek's standing decisions for the provider are in §8
(also in the BALLDONTLIE plan on epic #1494); the background jobs named here are
specified in [`BACKGROUND-JOBS.md`](BACKGROUND-JOBS.md).

## The short version

- **Every active sport league is synced, or switched off.** A league is synced when a root admin
  sets its `event_sync_provider_id`. Leagues no provider covers are inactive (*Switched-off
  leagues*).
- **The sync owns a synced league's events** (domain-model-concepts §1 *The sync owns events*). It creates them, keeps their name,
  venue, location and dates current, loads their fields and games, and tiers and prices the field while
  the event is a draft. A root admin's correction of a name, venue or location is an override the sync
  holds over the feed (domain-model-conventions-rules §17 *A fed value and an admin's override*,
  *An event's own name and venue* below); dates come from the event's slots. A sync never
  sets status: status follows the dates. A draft releases itself once its ready checks pass.
- **Three syncs, one schedule.** Events (the league's event list), Field (participants and
  games) and Scores (live scores). One ingestion schedule covers every league; webhooks carry
  live scores between scheduled runs.
- **An event links to a provider by a `sport_event_provider_mappings` row** (#2004): the
  provider, its id for the event (`external_id`) and the league's provider
  mapping the event came under. Only the sync writes it, and only for an id that names one of our
  events (`ProviderEventIdKind.EVENT`: a golf tournament, an F1 race); a test event has none. For
  BALLDONTLIE, which has games but no events, a league read by its slots' codes answers its season
  as **one provider event under the provider's own season id** (`2026`: the NFL's regular season
  and postseason, a Premier League season), every game coded by its slot, so no id is built
  (#2311, #2182). The adapter marks that id `SEASON_SLATE`: it is the Season's id, already on the
  Season's provider mapping, so it is never copied onto an event (#2338). The import finds the
  slate's events by Season and slot, and a feed job reads such an event by its Season's provider
  id. An event is **synced** when its league has a sync provider and it is not a test event;
  whether it holds a mapping row does not decide it. Every
  other game league's event is its Season's slate too (the NBA's postseason, an NCAA tournament,
  the college football season); golf's tournaments and Formula 1's weekends keep the vendor's own
  event id (`EVENT`). No id is built from a league's code (#2182). A field or scores job for a game
  league's event now asks by where the event is in the schedule, its **feed scope**
  (`findFeedScope`): the provider league's code, the Season's provider id, and the provider codes
  of the event's Season slots (`REG:12`), with how its competition groups its slots. An event of
  a league with a row in the **games endpoint table** (the NFL's, `NFL_GAMES_ENDPOINT`, and every
  soccer league read by matchweek, `soccerMatchweekEndpoint(paths)` built from the league's row of
  `BALLDONTLIE_PATHS`: the Premier League and MLS share one reader, #3857) is read by one generic
  read (`readSlotGames`). It reads the Season's games from the row's path and keeps those whose
  code is one asked for. `gameSlotCodeOf`, the one builder of a code from a game, builds that code
  from the row's season-type field and spelling and its place field, and compares it whole,
  never taking it apart. The import codes its plays with the same builder. A league adds a row,
  not a reader. The row's mapping reads an event of postseason games (the vendor's own flag) as a
  postseason: its field is its games' teams, a round per slot, and a team on a bye joins it from its
  Season seat (#1926). Every read
  names its league: an event is read only under the league its feed scope names, and a league's
  schedule only for a Season, never a date range (#2182). The import links an id only to the league's own events
  (`findIdsByProviderRefs` and `findSyncedByProviderRefs` take the sport league).
- **An event covers Season slots by `sport_event_slots` rows** (#2004): each slot at most one
  event's, in the event's own Season, and an event with slots takes its dates from them. Only a
  test event and the migration backfill write them until slice 8 makes the sync write them. A
  test event is one on a labelled **test slot** (`is_test_data`), which the sync never reads or
  writes; every other event is the sync's, so an event is synced exactly when it covers no test
  slot (`isTestData` on the event).
- **A participant links by feed id only**, within its event's sport league. Names are never
  compared. Test data shares a row with the sync by carrying the same feed id.
- **Each league adds a reader, not a pipeline**: a few vendor reads by Season, and a
  mapping into one of two shared shapes (`GOLF`, `GAME`).

```mermaid
flowchart LR
  subgraph Triggers
    T1[Schedule]
    T2[Admin: Sync now / event sync]
    T3[BALLDONTLIE webhook]
  end
  subgraph Core["ingestion/core"]
    K[SyncTick<br/>one minute, one write]
    J[EventSyncJobs<br/>SYNC_EVENT_FIELD / SYNC_EVENT_SCORES]
    S[EventFeedSync<br/>fetchEventScores / fetchEventField]
    E[LeagueEventsSync]
    R[ProviderRegistry]
    L[provider_sync_runs]
  end
  subgraph Adapter["adapters/balldontlie"]
    A[BalldontlieAdapter<br/>routes by feed scope's league]
    RD[League readers]
    C[BalldontlieClient<br/>one attempt, Zod]
    CP[ProviderCallPolicy<br/>pacing, cockatiel retry, breaker]
  end
  T1 --> K
  K & T2 --> E
  K & T2 & T3 --> J --> S
  E & S --> R --> A --> RD --> CP --> C --> V[(api.balldontlie.io)]
  E & S --> L
  S -- scores --> P[publishLiveScoreUpdate] --> W[GOLF / GAME writer]
  S -- field --> IP[EventDetailWrite<br/>field, then games, one unit of work] --> GT[VALUE_SYNCED_FIELD job<br/>tiers and prices]
  W & IP --> RV[event's results version<br/>boards read it, #3114]
```

## 1. Configuration

Each provider is a `Provider` row with its `ProviderLeague` rows (#1997), seeded by migration and
edited on the root admin's Providers page: base URL, request rate, webhook switch, safety-net
poll minutes, and per league its webhook event set, `quietAfterMinutes`,
`typicalGameMinutes`, `statCorrectionHours` (*Box scores* below) and whether it is read. Each environment's database holds its own values, and
an edit needs no restart.
`registerProviderAdapters` (`ingestion/core/provider-wiring.ts`) builds one adapter per Provider
code as the task starts, from the code and the task's secrets alone, and an adapter holds no row:
every call is handed the provider league and provider rows it works for (*Provider rows that
change while a task runs* below). A sport league picks a provider per sync kind (#3288): one
`sport_league_sync_providers` row per kind it syncs (EVENTS, FIELD, SCORES, ROSTER, BOX_SCORES),
each naming one of its `SportLeagueProviderMapping` rows, and a kind with no row is not synced.
`syncProviderOf(league, kind)` is the only way code learns a kind's provider: a reader inside a
sync asks for its job's own kind, and a reader outside one asks for the kind that writes the fact
it reads (schedule, Seasons, slots and seeds: EVENTS; field: FIELD; scores and their findings:
SCORES; positions: ROSTER; player stats and ratings: BOX_SCORES). The sync tick queues a roster
or box score sync only for a league with that kind's row (positions are read under the ROSTER
row's mapping, and stats need the BOX_SCORES row's provider to have them; the box score
correction window is the BOX_SCORES row's provider league's `statCorrectionHours`, and the pace is
the EVENTS row's). A root admin chooses the rows with `selectSyncProviders` (`PUT
/sport-leagues/{id}/sync-providers`, *Switching a league's provider* below): EVENTS, FIELD and
SCORES are offered by every provider league, ROSTER when its mapping names position codes, and
BOX_SCORES when the league has an active player-pick template. Every other kind needs an EVENTS
row: the rule is held by that one service method (with its test), not by a database constraint,
because a constraint across rows of one table would have to be checked at commit. An event's feed
id is read at the kind's own provider (`eventFeedRef(event, kind)`), and a Sync now whose kinds read
different providers is refused with 422 `EVENT_SYNC_KINDS_READ_DIFFERENT_PROVIDERS`: sync them one
at a time. The built adapters are
held in `ProviderRegistry` by Provider code (#2073): `forLeague(league, kind)` resolves a kind's
provider through its row, and refuses a kind with none (409 `SPORT_LEAGUE_NOT_SYNCED`) or
whose provider is not running, its row switched off or its adapter not built here (409 `PROVIDER_NOT_RUNNING`) rather than fall back to another provider
of the sport. Providers have no priority: two leagues of one sport may sync from different
providers. The scheduler runs its loops for the sports that have an active league whose selected
mapping names a running provider.

Secrets stay out of the database:

| Setting | What it does |
|---|---|
| `BALLDONTLIE_API_KEY` | The vendor key, from Secrets Manager. A deployed task without it does not start; locally the feed is off. |
| `BALLDONTLIE_WEBHOOK_SECRET` | The webhook signing secret. While unset the row's webhook switch is refused on the Providers page (409 `PROVIDER_WEBHOOK_SECRET_MISSING`), a switch already on is logged at startup, every delivery is refused (403), and live scores are polled. |

Which providers run is never read from the environment: core-api builds one adapter per enabled
Provider row, and nothing else (#2039): a provider the API calls needs its key set, and the
provider of loaded documents (below) needs nothing. A deployed task fails to start when an enabled
row's adapter could not be built. Functional and integration tests register
their own fake provider through `buildApp`'s provider factory, from test code.

A sport's leagues are read one by one: a league the vendor plan refuses (401/403) or whose read
fails is logged as `balldontlie.league.unavailable` and left out, so its neighbours still list.
A league the provider rate limits is never left out: the read throws its RATE_LIMITED refusal,
so the job is deferred rather than syncing a partial list (*Rate limit and retries* below).

**The schedule** is the `INGESTION_SCHEDULE_CONFIG` settings group
(`platform/ingestion-config-service.ts`), edited on the root admin's Providers page. One schedule
serves every sport league; there are no per-sport or per-league overrides, and every sport a
registered provider covers is scheduled. Its keys are the sync kinds, `ProviderSyncKind` (#1999),
and each kind has an interval per Season state, `SyncSeasonState` (#2009): `IN_SEASON` from
`seasonLeadDays` before one of the league's Seasons starts until it ends, `OFFSEASON` otherwise
(`syncSeasonStateOf`, read from the league's Seasons on every tick and by the box-score backfill).
An interval is set in minutes or in seconds. `syncIntervalOf` is its one reading (#4402): the
scheduler waits that long, and the schedule read answers it as its `unit`, `every` and `everySeconds`.

**The season lead** (`seasonLeadDays`, #2259) is one value for every league and every sync kind:
an integer from 0 to 60, default 14, edited on the Providers page above the Sync schedules table.
It exists so a league's Field and Events syncs run at their in-season intervals while week-1 lines
settle and preseason rosters change, rather than daily until the first game. Its anchor is the
Season's `startsAt`, a migration row dated at a month boundary, not the first game: the lead
before kickoff is `seasonLeadDays` plus whatever gap the Season row leaves. A Season dated after
its first game would leave that game's run-up off season; the events sync raises `SLOT_OUTSIDE_SEASON`
(WARNING) for that case (§2).

| Policy | In season | Off season | Runs |
|---|---|---|---|
| `EVENTS.intervals` | 6 h | 24 h | the Events sync of every synced league (§2) |
| `FIELD.intervals` | 6 h | 24 h | the Field sync of each event in the league's next slot (§3); it has no `enabled` switch and always runs (#2086) |
| `SCORES.intervals` | 300 s | 300 s | the Scores sync of each event with a Game due or in play (§5); webhooks arrive between runs |
| `ROSTER.intervals` | 24 h | 24 h | the Roster sync of each synced league whose provider mapping names position codes (*Rosters* below); no `enabled` switch, it always runs |
| `BOX_SCORES.intervals` | 600 s | 600 s | the Box scores sync of each event with a Game a player-pick contest covers, in play, or final until that contest settles and through its stat correction window (*Box scores* below); `enabled` switches it off |

The sync tick reads the schedule every minute, so a saved change applies without a restart.
The schedule read (`GET /api/v1/platform/ingestion-schedule`) answers each kind's policy with
`runs` and `switchable`, read from whether the policy has an `enabled` switch, so the Providers
page draws its Sync schedules rows from those fields alone (#2086).

There is no health check loop and no route calls a provider live (#1999). A provider's health on
the Providers page comes from its own sync runs of the last hour: HEALTHY when none failed, DOWN
when all did, DEGRADED when some did, and unknown when none finished
(`providerHealthOfRuns`).

### A provider of loaded documents (#3282)

A league with no licensed feed is synced from the **PoolMaster provider** (`ProviderCode.POOLMASTER`,
seeded by migration): a `Provider` row whose reads answer from documents a root admin loads rather
than from calls over the network. It is a provider like any other: a sport league is mapped to one
of its provider leagues and selects that mapping, its Seasons and slots are mapped by the
provider's own ids, and the same sync jobs read it through the same `SportDataProvider` interface
(`adapters/stored-documents/stored-document-provider.ts`) and write through the same writers. No
route writes a fed fact for it directly.

Two columns on `Provider` say how a provider differs, and nothing reads a provider's code to decide:

| Column | What it says |
|---|---|
| Connection group (`baseUrl`, `requestsPerMinute`, `webhookPollMinutes`, `webhookRoundPollMinutes`) | All set for a provider the API calls over the network, all null for one it never calls (a CHECK holds the group together). The Providers page shows `connection: null` as "Not called"; changing a connection or switching webhooks on for such a provider is refused (422 `PROVIDER_NOT_CALLED`). |
| `syncStart` | `SCHEDULED`: the sync tick starts its syncs by the clock, which needs the connection group (a second CHECK). `ON_LOAD`: the tick queues none of its syncs; a load starts them, and Sync now works as for any provider. The tick still queues the findings check for every synced league. |

**Provider leagues.** A called provider's leagues are the ones its feed reads, seeded by migration.
The provider of loaded documents takes new ones through the API:
`POST /api/v1/ingestion/provider-settings/{providerId}/leagues` (`createProviderLeague`, root
admin; 409 `PROVIDER_LEAGUE_CODE_TAKEN`, 422 `PROVIDER_LEAGUES_NOT_ADDABLE` for a called
provider). Every task serves the league at once: a load, a sync being turned on and a sync job
each read the provider league with its provider from the database when they run (#3383), so none
depends on rows a task read earlier. A sport league's mappings are the sport catalog's and the
provider leagues they name the provider data's, so `SportLeagueSyncReader` reads the mappings and
asks the provider data for their leagues (#3994); the sync tick and the findings check get each
synced league with its provider league's pace that way (`SportLeagueSyncReader.findEventSynced`). A
read of an event joins its league's provider league and provider (`SYNC_PROVIDER_SELECT`, #3366).

**Documents.** A document is what the provider states for one sync kind and one scope. Its shape is
the zod schema of its kind in `packages/shared/dto/provider-document.dto.ts`, the one definition:
the `SportDataProvider` payload types are inferred from the same schemas, so a document and a
licensed feed's adapter hand the sync the same types. Dates travel as ISO strings and are decoded
by one codec.

| Kind | Scope | Holds |
|---|---|---|
| `EVENTS` | a Season (`providerSeasonId`) | the Season's events, and optionally the league's participants and its regular-season games |
| `ROSTER` | a Season | the players |
| `FIELD` | an event read id (`eventReadId`) | the event's detail: its participants, and for a Season's slate its games |
| `SCORES` | an event read id | the live score result |
| `BOX_SCORES` | an event read id | the player stat lines, each naming its game |

An event read id is the id the event's reads are asked with (`feedEventIdOf`): the event's own id
at the provider, or its Season's id for an event found by its Season slots. A Season's `FIELD`
document holds the whole Season's games, and each event takes its own from them by its feed scope
(`eventReadSelectionOf`, the same pick the BALLDONTLIE adapter makes). A Season's game `SCORES`
document is cut, for each event, to the event's own Games: the games it names by the Game ids the
event holds at the scores sync's provider league (`ProviderEventScope.gameExternalIds`, #3288). At
a provider naming our keys those ids are our Game ids, so the cut needs no `FIELD` document and works
the same when an event's field comes from a vendor and only its scores are loaded.

**Loading.** `POST /api/v1/ingestion/provider-documents` (`loadProviderDocument`, root admin, body
up to 5 MB, under the request limit every signed-in route has) stores the document in `ProviderDocument` as the newest
of its scope and queues the sync of its kind for each Season or event it is for, in one write, and
answers 202 with `{ providerDocumentId, syncsQueued }`. The jobs are the ones Sync now queues, so a
load shows on Activity like any sync. The newest document of each scope is kept for ever; a document a newer load of its scope replaced is deleted by the nightly cleanup once it was loaded more than 30 days ago, the window a sync run's details are kept for (#3372). Refusals store nothing: 400 naming each field that does not
fit (the envelope's `details` list where each problem is in the document, which the load screen
shows), 422 `PROVIDER_DOCUMENT_SHAPE_VERSION` for a `shapeVersion` that is not the kind's current one,
404 `PROVIDER_LEAGUE_NOT_FOUND`, 422 `PROVIDER_TAKES_NO_DOCUMENTS` for a called provider, 409
`PROVIDER_LEAGUE_DISABLED` for a provider league that is switched off, 422
`PROVIDER_DOCUMENT_SCOPE_UNKNOWN` when nothing synced from the provider league has the id the
document names (a `FIELD` document before the `EVENTS` document that makes its event), and 409
`PROVIDER_DOCUMENT_NOTHING_TO_SYNC` when its events take no sync of the kind now (scores for an
event not yet released, or game scores none of whose games is a Game of an event read by its id).
A game scores document that names a game no event holds still loads the rest: the answer's
`gamesNotHeld` lists those games, the load logs them and the load screen shows them, so a left-out
game is never silent.

**The last loaded document.** `GET /api/v1/ingestion/provider-documents/newest`
(`getNewestProviderDocument`, root admin; query `sportLeagueId`, `kind`, `sportEventId` for a kind
that covers one event, `sportLeagueSeasonId` for another Season than the league's current one)
answers the newest stored document of the scope the sync of that kind reads, found the way the
sync finds it (`NewestProviderDocumentReader`: the league's selected mapping, then the event's
read id or the Season's id at the provider), encoded through its schema. It is the document as
loaded, not the data as it stands: an admin's corrections and fills since that load are not in it.
A download of the current data as a document arrives with the dry run (#3283). Refusals: 404
`PROVIDER_DOCUMENT_NOT_LOADED` when nothing is stored for the scope, 422
`PROVIDER_DOCUMENT_EVENT_REQUIRED` for an event's kind asked without its event, 409
`PROVIDER_DOCUMENT_UNREADABLE` for a stored document that no longer reads as its kind, 409
`SPORT_LEAGUE_NOT_SYNCED`, and 404 for a league, event or Season that does not exist.

**On the screens.** A sync's row (`SportLeagueSyncDto`, on `GET /sport-leagues/{id}/syncs` and on
an event's overview) carries its provider's name, what runs it (`mode`, `ON_LOAD` for a provider
that takes documents), the expected gap of its kind and the one action the API offers for it
(`action`: `SYNC_NOW`, `LOAD_DOCUMENT` or none); the web shows that action and decides none
itself. The league's list also carries the provider league (`provider`: its ids, its whole set of
expected gaps as `updateProviderLeague` takes it, and whether the identity mappings action is
offered). A league row's Details dialog edits the kind's expected gap, downloads the last loaded
document and runs the identity mappings action; **Load a document** opens the one load screen
(`/manage/providers/load-document`), whose address only chooses what the download fetches. The
working routine, with an example document of each kind, is
[`PROVIDER-DOCUMENT-LOADING.md`](PROVIDER-DOCUMENT-LOADING.md). The Run event sync page and its
read (`GET /events/syncable`) are gone: an event's own Syncs rows run its syncs.

**What a document means.** The newest document of a scope is the provider's whole answer for it.
Loading the same document again changes nothing. A document that leaves out an event or a
participant it stated before states that the provider no longer has it, exactly as a feed's next
answer would. And a read with **no** document for its scope is not an empty answer: it fails
(`ProviderDocumentNotLoadedError`), so the run fails and writes nothing. Per read:

| Read | With no document for its scope |
|---|---|
| Season's events, roster | fails; the events or roster sync writes nothing |
| League participants, regular-season games | answered from the Season's `EVENTS` document: fails when none is loaded; none when the loaded document leaves the part out |
| Event detail (field) | fails; the field sync withdraws nobody |
| Live scores | fails |
| Box scores | fails |
| Playoff seeds, a Season's games for a re-map | not offered by this provider |

A stored document is validated again when it is read, and one stored in an older shape version
fails its read naming the document, so it is loaded again in the current shape.

**The values a document names things by.** `Provider.namesOurKeys` says whether a provider names a
league's slot definitions, positions, conferences, divisions and seed groups by our own keys and
codes. The provider of loaded documents does; a licensed feed names its own, whichever way its
syncs start. For a provider that does, the mapping rows are written from the league's definitions:
`POST /api/v1/sport-leagues/{sportLeagueId}/provider-identity-mappings`
(`writeSportLeagueProviderIdentityMappings`, root admin) writes, at the provider mapping the league
syncs from, the row of each definition that has none, whose provider value is the definition's own
key or code (a slot's row is a `PROVIDER_CODE` place holding its key), and answers how many rows of
each kind it added. It only adds what is missing, so a second call answers zeros, and it is run
again whenever a definition is added. The same write resolves the open `SLOT_VALUE_UNMAPPED`,
`CONFERENCE_UNMAPPED`, `DIVISION_UNMAPPED` and `SEED_GROUP_UNMAPPED` findings about the values now
mapped, and those findings offer it as their action (`WRITE_IDENTITY_MAPPINGS`) for such a
provider. 409 `SPORT_LEAGUE_NOT_SYNCED` for a league that syncs from no provider, 422
`PROVIDER_NAMES_ITS_OWN_VALUES` for a league syncing from a provider that names its own. The rows
go through `ProviderDefinitionMappingRepository`, the one writer of those tables outside
migrations. A seed group's row is unique per provider mapping, competition and value (#3386), so two
competitions of one league that share a group code each get their own row, and a seed load reads a
group value within the slot's own competition. Scored formats and session types are not written by
this action.

**Setting up a league that syncs from loaded documents.** Each step is a root admin's call to the
API; nothing is written to the database directly.

| Step | Call |
|---|---|
| The provider league | `createProviderLeague` |
| Turn the sport league's syncs on with it | `selectSyncProviders` with the provider league (every sync it offers) |
| Each Season's id at the provider | `addSportLeagueSeasonProviderId` |
| The mapping rows of its slot definitions, positions, conferences, divisions and seed groups | `writeSportLeagueProviderIdentityMappings`, again after a definition is added |
| The expected gap between loads, where one is wanted | `updateProviderLeague` with `loadExpectations` |
| Its events, fields and scores | `loadProviderDocument`, an `EVENTS` document first |

**Expected gaps and an overdue load.** A provider league may hold an expected gap between loads
for a sync kind (`ProviderLeagueDto.loadExpectations`, 1 minute to 30 days,
`settingRanges.loadGapMinutes`), saved with the league's other settings as one set that replaces
the last (`updateProviderLeague`; 422 `PROVIDER_TAKES_NO_DOCUMENTS` for a called provider's
league). The provider's findings check (`ProviderFindingsCheck.checkOverdueLoads`) raises a
`PROVIDER_LOAD_OVERDUE` warning for a league and sync kind when a Season slot of the league is in
progress and no document of that kind has been loaded for the gap, counted from when the earliest
of those slots started or from the last load when that is later. A load of the kind resolves the
finding in the same write, and the check resolves it when no slot of the league is in progress or
the gap is removed. A league with no expected gap is never overdue. "In progress" is the slot's own
dates (`seasonSlotInProgressWhere`, #3385): its posted start passed, its play not over, its posted
end not passed. It is never judged by the slot's Games, so a league whose Games carry no start time
(a golf tournament's) is judged the same as any other. A slot with no posted start is not in
progress; where a contest covers it, it raises `START_TIME_MISSING` instead.

**The test data provider.** `ProviderCode.TEST_DATA` is a second provider of loaded documents, for
made-up data: the same adapter, started on load, naming our keys. No migration seeds it. A root
admin makes its row with `POST /api/v1/ingestion/provider-settings/test-data`
(`createTestDataProvider`), which takes no body, makes the row once and answers its id however
often it is called. Whether an environment allows test data is `allowsTestData`
(`core/config.ts`), one answer for each named environment: development, test, CI and QA do, staging
and production do not, and the environment variable is required, so a deployed task with it unset
does not start. Where test data is not allowed, making the row, loading a document for the
provider and creating a test slot each answer 403 `TEST_DATA_NOT_ALLOWED` and write nothing.

**Provider rows that change while a task runs.** No request, job or adapter works from a held
copy of a Provider or ProviderLeague row (#3383). Each piece of work reads the rows with the read
it already makes: an event's feed scope (`findFeedScope`) joins the provider league and its
provider, a league's feed source (`SportLeagueSyncReader.findFeedSource`) reads the league's
mapping and asks the provider data for its provider league and provider, a load reads the league by its
provider's and its own code, and turning a sync on reads the provider league by id
(`ProviderSettingsRepository.findLeagueByCode`, `findLeagueById`, `findEnabled`, `findByCode`).
The rows ride on every adapter call (`ProviderLeagueWithProvider`), so the base URL, the rate
limit, a league's sport and whether it is switched on are the row's as just read.

The adapters are wiring: `registerProviderAdapters` builds one per Provider code as the task
starts and never again. A called provider whose secret is not set on the task is not built. A
provider runs when its adapter was built here and its row, as the work read it, is switched on
(`ProviderRegistry.running`, `forLeague`, `forEvent`), so a provider or league made, switched on
or switched off takes hold at the next piece of work on every task, with no restart and nothing
rebuilt. `requireEnabledProvidersBuilt` reads the enabled rows once as a deployed task starts and
refuses the start when an enabled called provider's adapter was not built, or none was.

Nothing else holds the rows either: the sync tick and the findings check read each synced league
with its provider league's pace (`SportLeagueSyncReader.findEventSynced`, which asks the provider
data for the pace); a webhook delivery reads its
provider's row once and acts on its enabled leagues; the webhook pace, the rate-limit finding, the
box score sync's plan check, the findings' Provider ids and the Providers page each read the rows
when they act.

### Rate limit and retries

Every provider request goes through one `ProviderCallPolicy` per provider
(`ingestion/core/provider-call-policy.ts`), shared by every job on the task. The provider's HTTP
client makes one attempt per call and says what its failure was (rate limited, transient or
final); the policy is the only layer that retries.

| What | Rule |
|---|---|
| Pacing | Each task starts a request at most every `60 s × jobs.maxTasks / requestsPerMinute`: an even share of the plan's limit for each task that can run background work. The limit comes with each request, from the Provider row the work that makes it read (its feed scope or feed source joins it), so a Providers page edit takes effect at the next piece of work without a restart, and pacing adds no database read of its own. Set `SYSTEM_CONFIG_JOBS_MAX_TASKS` (`jobs.maxTasks` in the system config) to the most such tasks a deploy or scale-out runs together (unset is 1, right for QA's one task). |
| Retries | A 5xx or a dropped connection is tried again after each wait of the `failFast` profile (`retry.failFastMs`: 100, 200, then 400 ms), and the error that ends the call says which try it was. A try gets 10 s (`timeout.outboundCallMs`); one that times out is not tried again in the call, nor is any other status or a body that breaks the contract. |
| Rate limit | A 429 is never tried again on the profile. One whose Retry-After (whole seconds) is within 30 s (`feed.rateLimitMaxWaitMs`) is waited out once in a whole call, whatever 5xxs come around it, and the call made again. |
| Breaker | Five 429s in a row (`feed.breakerRefusals`) open the provider's circuit for 60 s (`feed.breakerOpenMs`); calls meanwhile are refused without reaching the provider. 5xx failures do not count toward it. |
| RATE_LIMITED | A call the open circuit refuses, a 429 that names no wait or one over 30 s, or a 429 still there after the wait it asked for throws `ProviderRateLimitedError`. The sync that made the call throws it on, and the job runner queues the job again for when the provider will answer (the circuit's reopening, the Retry-After, or 60 s when it named none) without counting the try toward its attempts (`docs/BACKGROUND-JOBS.md`). A manual sync's feed it turned away is marked FAILED and the feeds still waiting run on the next try. A scheduled sweep stops at it and the next tick carries on. |

A transient failure still there after the retries stays a provider error, and the job is
retried on the usual 1, 5 and 30 minutes.

**The rate-limit finding.** The policy tells `ProviderRateLimitWatch`
(`ingestion/findings/provider-rate-limit-watch.ts`) of each call that ended RATE_LIMITED and each
the provider answered. Once every call has been turned away for 15 minutes, each league the
Provider syncs gets one `PROVIDER_RATE_LIMITED` WARNING; once the streak lasts a league's
`quietAfterMinutes` it becomes an ERROR (logged for the alarm, *Sync findings* below). The
Provider's next answer resolves them. The streak is held in memory per task, so a restart begins
a new one; its first answer resolves what an earlier task left open. The synced leagues, each with
its provider league's quiet threshold and switch, are read when a refusal comes at least a minute
into the streak and at most once a minute after (#3383), so a short burst of 429s reads nothing and
a severity changes within a minute of its threshold.

**The Providers page** also counts each provider's rate-limited jobs of the last 24 hours (jobs
whose latest try hit the client's 429). Jobs carry no provider: a job belongs to the provider
syncing its sport league or to
the provider its event is linked to.

## 2. Events sync

### What a league needs first

Seeded by migration on `sport_leagues`:

| Column | Why the sync needs it |
|---|---|
| `selected_provider_mapping_id` | Makes the league synced: its mapping to one provider league (#1997). The sync keeps the provider's events whose provider league code is that league's, never matching a name. |
| `round_series_lengths` | Best-of lengths per round for series playoffs (NBA/NHL `[7,7,7,7]`, WNBA `[3,5,7]`, MLB `[3,5,7,7]`). Empty means single games. |
| `platform_tier_profile_id`, `pricing_profile` | The profiles the field's tiers and prices come from (§3). |
| `auto_release_days_before_start` | The auto-release window (default 7, `null` never). |
| `time_zone` | The IANA zone its calendar weeks break in (#2003). |

And its Seasons (#2003), also by migration: one `sport_league_seasons` row per championship year
(unique on league and year), and for each the provider's own id for it in
`sport_league_season_provider_mappings`, keyed by the league's provider mapping. The sync never
creates a Season. `current_season_id` is set by the nightly `currentSeasons` step
(`currentSeasonOf`), never by hand.

### The run

The sync tick (`SyncTick`, §4) queues one `SYNC_LEAGUE_EVENTS` job per active synced league on
the Event list policy; a root admin's **Sync now**
(`POST /api/v1/ingestion/sport-leagues/:id/events-sync`) queues the same job.
`LeagueEventsSync.run` reads the league's current Season and every later one (`seasonsToSync`),
or the one Season a **Sync now** names (`sportLeagueSeasonId`), asks the provider for each by its
own id for that Season, and records one `EVENTS` sync run. A Season the provider has no id for is
not read; when the last of them lacks one, the job raises one `SEASON_MISSING` ERROR finding per
league and provider (*Sync findings* below), since only a migration can add it.

**One league per read (#2005).** The provider is asked for the one league its selected mapping's
provider league code names; there is no read of every league of a sport. A code the provider does
not read (no enabled league row of the sport has it, or the adapter has no reader for it) reads
nothing: the job raises one `PROVIDER_LEAGUE_UNKNOWN` ERROR finding per league and provider and
fails for good until the mapping or the league row is fixed.

**First games of calendar-week competitions (#2142, slice 26.4).** A Season competition whose
weeks its mapping matches by `CALENDAR_WEEK` (the NBA's, WNBA's, NHL's, MLB's and NCAA
basketball's regular seasons) dates them by the one global week rule (`calendarWeek`) from its first
game, `sport_league_season_competitions.first_game_at`, which the feed gives and nothing infers.
Before reading its Seasons, each run reads it for the competitions of the league's current and
previous Season (the Seasons a rating window reads) that lack it (`SeasonFirstGameRead`): forward
from the Season's start, one request a week (`getRegularSeasonGames`, the regular season's season
type alone and each league's own date parameters), stopping at the first week holding any game.
That week's earliest game, once completed, is written once; until then the read waits. After eight
weeks with no game the competition's weeks stay undated and a `FIRST_GAME_NOT_FOUND` WARNING is
raised on its Week 1 Season slot, resolved by the read that finds the game. A week not yet begun is
never asked for. `PlayerRatingService.windowSlotsNeeded` names the dated weeks with no event that
a short rating window still needs, newest first.

**Rating-window events (#2030, 26.4).** Each run reads the newest of those weeks alone, one a run:
that week's regular-season games (`getRegularSeasonGames`), added to the Season's slate as plays of
the regular season with no week of their own, which the matcher places in the slot by its week. The
import makes that slot an unreleased event (DRAFT) though no template lists it and its games have
started: only a slot the rating window names waives those two, through `importProviderSeason`'s
`ratingSlotIds`. It is named for its week as the NFL's are ("NBA Week 3"). A week of the previous
Season is read by itself, with no slate of that Season, so nothing else of it is kept current or
judged for findings. The next run names the next week while a window is still short. An ended week
the feed lists no game in (a week after the regular season ends, a break) was not played: its slot
is cancelled (`SlotStatusService.cancelUnplayedWeek`, CANCELLED is "not played: set from the feed"),
so the window names the week before it next instead of this one forever. The cancel
comes after the import, which may still put an event on the slot from the slate. Only a slot no event plays
and no contest covers is cancelled so; a covered slot's play is a root admin's call. Such an event
offers nothing: no template covers it, and its slot's games are over, so the automatic release and
the still-in-draft notice (both read slots still to start) never reach it.

**A rating-window event's feed (26.4d).** The window names a week until its slot is COMPLETED or
CANCELLED, with the event on it. Each run also takes every named week whose event is there, so a
stuck week holds up no other: it queues each event's field sync while it has no Game, and its scores sync once it has, since no
schedule reads either (the tick reads the next slot's field and Games due now). The field sync's
load places Games whose kickoffs are long past, so it also says GAMES_PLACED_PAST_SCORES_WINDOW
(#3278) in the same write, which queues the week's scores read at once rather than at the next run;
a scores sync waiting already is joined. Its feed scope
carries its calendar-week slot's week (`ProviderEventScope.weeks`), so the adapter reads it by that
week (`weekReads`): the week's regular-season games, each a one-game match with no place, with
their teams as the field, and their scores. The slate places a game with no place in the
calendar-week slot whose week holds its start. The event stays a draft, but a draft that plays only
rounds of games takes the feed's scores (`eventTakesScores`, #3278), so its Games take their finals
and complete the slot while it is unreleased. Once the scores complete the slot, its Games count in
the windows and the box score backfill reads them. Its field is not tiered or priced: every slot of
it has started, so no contest can be made on it (*Tiers and prices*). A week whose games the feed never finishes (a
postponed game) stays named, and its event is read again each run until a root admin completes or
cancels its slot.

**Matching games to Season slots (#2005).** The adapter reduces each provider event's games to
plays: one per place the provider names for them (`providerSlots`, each with its games'
earliest and latest start). A place is the provider's own, never ours, and typed, never a string
to parse (#2442): a season type (regular season, play-in, postseason) with the vendor's week or
round in it, read once in `provider-slot-places.ts`, or a vendor id such as a tournament's. The
sync matches each place to a Season slot through the slot definition's row in
`sport_league_competition_slot_provider_mappings` at the league's selected provider mapping: a
`SEASON_PLACE` row (`provider_season_type`, `provider_place`) or a `PROVIDER_CODE` row holding the
vendor id, so a league's own offsets live in those rows, not in code. The same rows say which
games are asked for: a read of a league's games asks the endpoint only for the season types its
`SEASON_PLACE` rows name (the NFL's `season_types[]`, MLB's and the NHL's `postseason` flag, the
NBA's `season_type`), so changing a mapping changes what is read with no code change; an endpoint
with no season-type filter, or a league with no such row, is read once, unfiltered. Test slots are never
read. Each matched slot takes its games' dates (an update only when they moved): it starts at its
first game's start and ends at its last game's start, since the feed sends start times only, never
an end; no slice yet records a game's end, so this stays until one does. An event that plays slots
takes its dates from them (`eventDatesFromSlots`), on creation and on every later sync. A code no slot
maps raises one `SLOT_VALUE_UNMAPPED` INFO finding per league and code; waive it for a code the
league does not play (the preseason). A page that lists fewer events or games deletes nothing.
A feed may also send one play per game, each at its week (college football's, #2165): every play
at one mapped place is one match of that place's slot (`matchProviderSlots`), holding all its
games and dated from the first to the last, so a week of several games is one event. A week event
is then read by its slots' places (the adapter's slot reads), never by its whole Season: its games
are only that week's, each at its week's place, and its field only their teams.

**Weekly polls (#2165).** A league whose selected provider league ranks a weekly poll
(`ProviderLeague.pollRankCount`, 25 for college football) has ranked pick'ems, which take picks
only on the games of the poll's ranked teams. The events sync stores each week's poll
(`WeekPollSync`, in the Season's unit of work): every run asks the provider (`getWeekPolls`, an
optional read: BALLDONTLIE's `/ncaaf/v1/rankings` by season and week, or a loaded EVENTS
document's `weekPolls`) for each scheduled week slot that has its event, its games placed and no
poll stored yet. A poll is stored once, whole, by the one writer (`WeekPollWriter`, built by the events owner), keeping ranks
1 to the poll size, and never changed; its earliest row's time is when the week's slate was set.
While a team in it maps no participant the whole poll is held, an `UNMAPPED_PARTICIPANT` WARNING
with reason `WEEK_POLL_WAITING` names the team, and the first run after the team is mapped writes
it. A week still with no poll within a day of its first game (`isPollOverdue`) raises one
`POLL_MISSING` WARNING on its event and Season slot; it resolves when the poll is written or the
week stops waiting (started or cancelled), and a root admin may waive it or enter the week's poll
(#3898, `PUT /events/season-slots/:seasonSlotId/poll`, an AdminOverride `WEEK_POLL` FILL). An
entered poll is held once written (`heldOnceFilled` on its policy row): the feed's poll for the
week is still asked while it is scheduled; one that agrees closes the fill, and one that differs is
never written and raises `FEED_DISAGREES_WITH_OVERRIDE`. Removing the fill clears the poll, so the
week waits for the feed's again; it is offered only while no ranked contest on the week has locked
or been entered. Writing a poll, and raising `POLL_MISSING`, re-derives the week's tiebreaker
game in the same write (`EventDerivations.afterWrite`, `POLL_WRITTEN` and `POLL_MISSING`): from the
ranked games once a poll is stored, from every game once it is overdue. A failed read raises
nothing and is tried on the next run; a provider read never answers a failure as no poll.

**Tournaments matched by name (#2011).** An open phase (golf) has one slot definition per
recurring tournament, and its Season slots are not created with the Season. A league whose
selected provider mapping has `NAME_PATTERN` rows places a tournament no code places by its
normalized name (lower case, any year and anything from "presented by" on
removed), once, in `placeSlotsByName`, the one place name matching happens. One definition's
pattern matching creates that definition's Season slot when the events sync loads the season
schedule (or links the existing one) and records the tournament's code on it
(`sport_league_season_competition_slot_provider_mappings`); from then on the tournament matches by that code, whatever it is
called. A name no pattern matches places nothing and raises one `SLOT_NAME_UNMATCHED` INFO finding
per league and normalized name, whose **Link to existing** action adds the name as another
pattern of a chosen definition and resolves it (the next sync links the tournament). There is no
"create new": definitions are set by migration, so a tournament with none waits for its migration.
A name that matches more than one definition, or a slot another tournament already has, raises one
`SLOT_NAME_AMBIGUOUS` ERROR finding and links nothing. A name that matches a definition whose competition
the Season does not have gets no slot and raises one `SLOT_SEASON_COMPETITION_MISSING` ERROR finding,
so a Season added without its open competition is never skipped in silence.

**Matching by date window (#2012).** A feed that names no place for its games (BALLDONTLIE's
college football has no round, bowl name or postseason flag) sends each game as a play with a null
code. Such a game goes to the Season slot whose definition has a `DATE_WINDOW` mapping row and
whose window (`window_starts_at` inclusive to `window_ends_at` exclusive on the Season slot, kept
apart from the dates its games give) holds its start; a Season's windows do not overlap. The
windows are data: migrations loaded the first Seasons' (2026 and 2027), and a root admin sets
each later Season's from the published schedule on the League page's Season tab (#2149,
`PATCH /events/season-slots/:seasonSlotId/window`, only on a slot placed by date window); the
next events sync places by them, and nothing runs on the write. A window is `TENTATIVE` (a best guess while the
shape is known and the games are not) or `CONFIRMED`. The adapter sends each game's two teams'
feed ids with it, and only a game between two teams on the event's field (the seeds the admin
places) is the slot's own: those games give the slot its dates, and the first one in a tentative
window confirms it. Any game in a window still places the event on its slot, so the event exists
for its seeds to be placed, but a window holding only other games (a bowl between two unseeded
schools on the first round's days, or anything before the seeds are placed) takes no dates and
confirms nothing. In a seated event a window never places a game by its date (#2349): a game in
it that is not between two of its seeds is placed only where a root admin confirmed it (*The rest
of a phase* below), or nowhere. A feed-fielded event has no seats (#2241: a soccer tournament,
whose competition's `fieldSource` is FEED): its group matchdays are `DATE_WINDOW` slots of its
group stage, the league's REGULAR competition, one event a matchday, apart from the knockout's one
event (#2971). The adapter sends each group game as a play with no place, its two teams and its id,
so the window holding it puts the game on its matchday slot and that matchday's event (on the first run, before
the event has a field, the games are unplaced and raise GAMES_UNPLACED; the next run places them,
and a run that places every game of a Season resolves that finding). The slate places a game the
feed names no place for in the round whose window holds its kickoff. The order is the game's fed place, then a slot a root admin confirmed,
then the calendar week, then the window, then the stored match its two teams hold. The adapter
reads the unplaced games only inside the Season's window span, so none is read for a Season with
no windows. A round with no stored matches whose games are all placed by the feed (a fed place or
a window) is written, in draft and after release (`addRoundMatches`): the group matchdays before
the knockout, the Round of 32 once its teams are known. A game placed later in a group matchday
already written joins it, numbered after its stored games, when neither team plays a stored game of
that matchday (`roundTakesMoreGames`: a round of unlinked games with both teams set); a stored match
is never touched. A seated event loads any feed-placed rounds its seats lay none of with its
seats' bracket, so a seats load never wipes them. A game updates its own round's
match of its two teams, since a group pair can meet again in the knockout. Its
group rounds send their winners nowhere and a team may play more than once in each (a week where a
pair meets twice, #3265), so a bracket load checks links and repeated teams in the knockout rounds
only, refusing in a round of games only a team on both sides of one game; each game there is its
own match, known by the provider game id its Game holds, and a group game can end level where its
slot lets it (`canEndTied`), though the knockout forms a bracket. Games no slot places are not synced and raise one `GAMES_UNPLACED` INFO finding
per league and Season, counting only games inside the Season's span, so a waiver covers one
Season's known bowls and never a later Season's gap (inclusion only: the other bowls share the
playoff's days). A Season the sync reads with a date-window slot that has no window, or a tentative one,
raises a `SLOT_DATES_NEEDED` WARNING about each such slot, which resolves once that slot's window
is confirmed (#2909: one per slot, so no list of slot keys is packed into a name); the Structure tab flags those slots (`needsDates`). A seated event's field is the seeds
placed on it: it takes no new team from its feed, and the feed only refreshes the rows already
there (#1715). An event with no seats and no slot placed by rest of phase takes its whole field and every
game from its feed, date-window slots or not (#2241). Any game placed outside its Season's span raises one
`SLOT_OUTSIDE_SEASON` WARNING per place and is still written. A completed run of every Season the
league syncs raises again each place still outside, and resolves the rest (#2537): one a corrected
Season row or a re-dated game cleared, and also one about a past Season the run no longer reads,
which no sync would raise again. A run of one named Season resolves none. An event starts at its slots' first
game, so a season-long slate whose windowed games lie ahead is still created.

**A conference's slots (#2052).** A slot whose competition names a conference (a
`POSTSEASON_CONFERENCE` phase's bracket) takes only a game whose teams all hold that conference in
the Season, by their Season conference rows. A windowed game between another conference's teams
passes it by for the next slot whose window holds it, or is unplaced; a coded game that names its
teams and holds another conference's team is unplaced. The teams are read in the same query as the
slots, so the filter adds no statement. A Season whose conference slots have no team in their
conference yet (the field sync writes a team's Season conference, so a new Season starts empty)
places nothing in them and raises a `CONFERENCE_TEAMS_MISSING` WARNING about each such slot, which
resolves once its conference has teams.

**The rest of a phase: confirmed games (#2154, #2349).** A slot whose mapping row is `REST_OF_PHASE`
(a season's bowls, a weekend of conference title games in their own `POSTSEASON_CONFERENCE` phase)
holds exactly the games a root admin confirmed on it, never the games its dates hold: a feed that
names no place for a game (college football's bowls and title games) cannot tell a title game from
Army-Navy in the same weekend, or a bowl from a CFP game before its seats are set. A root admin, or
the `set-bracket-seeds` skill through the same API, confirms each slot's games from the published
schedule (`GET`/`PUT /api/v1/events/season-slots/{seasonSlotId}/games`), choosing from the
Season's feed games with no code, read from the provider at that moment; the slot's window only
proposes games (`proposed`). Until then a game is unplaced, under the Season's `GAMES_UNPLACED`
finding. The next events sync (or Sync now) places exactly the confirmed games, which give the slot
its dates and confirm its tentative window, and never moves one. The event's game sync puts each in
the round of the slot it is confirmed on (#2442); the feed's game carries no round of its own, and a
game confirmed nowhere is not loaded: a confirmed game whose teams a
playoff slot's window then seats stays where it was confirmed and raises a
`GAME_PLACEMENT_CONFLICT` WARNING naming the game, for the root admin to move it by hand. A
confirmed game whose teams are not both in the slot's conference is unplaced. A slot's games are
locked once the event playing it is released (409 `SPORT_EVENT_GAMES_LOCKED`). A CFP game is placed
in its CFP slot only by its seats, so before they are set it is in no slot, and never in the bowls.

**A slot that plays several rounds (#3653).** A head-to-head event in one Season slot plays
there the rounds its feed states (a tennis draw's seven in one place), or one where it states
none; an event across several slots has one round per slot. A scheduled game in a slot that plays
several of its event's rounds states `roundInPlace`, the round within that place from 1 in play
order, and the slate puts it in that round of the slot (`slotRoundsOf`, the one owner from slot to
round, for every way a game finds its slot). A game there that states none is left out and the
event's `GAMES_UNPLACED` finding is raised, resolved by the load that states it; a game
naming a round the slot does not have (any value but 1 on a one-round slot) is set aside before the
write (#4494): a `FAILED` row of the run (`ROUND_NOT_IN_SLOT`), its stored match kept, while the
event's other games are written. The round is never worked out from dates or winners.

One provider event's games can reach several competitions (a
season's slate reaches its bowls, its title games and its CFP); the sync makes one event per
competition it reaches, and an event never crosses competitions, so a linked event takes only its
own competition's slots. A competition's `eventGrouping` (#2182) says how its slots form events:
`ONE_EVENT` makes one event over every free slot of the competition once the provider event
reaches any of them (a postseason, the CFP, a soccer tournament's matchdays and knockout), so its
later rounds are its rounds before their games are known and a bracket has every round (#2182);
and `EVENT_PER_SLOT` makes one event per slot
(a regular season's weeks, a postseason made only of tournaments). It is seeded by migration, so a
league's grouping changes by migration, never in adapter code. Those events all carry the provider
event's one id, so that id is not unique per provider. Each event has its own field and scores
jobs, and a job writes only into the event it is about, named by our id (#2182), never into another
event that shares the provider's id. An event made for a competition with a name (`SportLeagueCompetition.name`, such
as "Bowl Games", "NFL Playoffs") takes that name, and the sync that keeps events current keeps it.
A Season's slate carries no name at all (#2442): the port's `SportEvent` is discriminated on
`idKind`, and only an `EVENT` (a golf tournament, a Grand Prix weekend) carries the feed's own
name. Every `ONE_EVENT` competition of a slate-read league is named by its reference data (checked
by a reference-data test). An `EVENT_PER_SLOT` event of a WEEK slot stores no name at all (#2314):
it is read as its league's name and its slot's week number (`eventNameOf`, sent as `weekName`), and
screens and emails word it ("NFL Week 5") through the display strings, so no adapter builds a
week's name and the feed's name for a week is never stored. Any other `EVENT_PER_SLOT` event takes
its slot definition's proper name (a bowl's). The one rule is `syncedEventName`. A slate whose games
reach a slot or competition with no name, and that is not a week, makes no event, and is skipped as
`NO_EVENT_NAME`. The event a group's slots already have is the group's, whatever
provider id it was linked by: an import finds it by its slots and never writes the slate's id onto
it (#2338). Migration 036500 deleted the copies of a Season's provider id that earlier imports
wrote onto week events, and each import of a slate deletes any other id an event it reaches by
slot still holds at that provider (an old week id such as `nfl-2026-week-5`, or
`nfl-2026-postseason`), since it names nothing (`deleteProviderRefs`).

**A rest-of-phase event's games and field (#2154, #2349).** A root admin's confirmations are the
rows of `SportLeagueSeasonCompetitionSlotGameProviderMapping`, one per game and provider mapping,
by the feed's game id (`gameIds` on each play); the events sync reads them and never writes them.
Migration 037400 deleted the rows earlier syncs wrote by date, so every slot's games are confirmed
afresh. A field sync then gives each event of the provider event what its slots
take: an event playing a rest-of-phase slot gets its confirmed games, which its Matches are made from, and a
field of their teams; an event playing only date-window slots gets no game and no new team (its
Matches are its seeds' bracket); any other event gets the whole feed. A date-window slot records no
games. While a rest-of-phase event is a draft, a team on its field with no game left in its slots is
withdrawn (#2221), so a team whose game a root admin takes off the slot leaves its field with its
game; a team whose game comes back is made active again. A released event keeps
every row, since a contest may already hold it, and each such team is a `FIELD_TEAM_WITHOUT_GAME`
WARNING finding on the event, named by its feed id and name (#2223); the field sync that finds the
team's game back in the slots, or the team withdrawn, resolves it.

For each provider event:

- **New, start in the future, on a slot a contest template lists**: created as a `DRAFT`
  `sport_events` row in the Season it was read for, on the league (`sport_league_id`), playing its
  matched slots (`sport_event_slots`, dates from those slots), kept under the provider's id for
  it: a `sport_event_provider_mappings` row under the league's selected provider mapping, written
  in the same transaction (domain-model-concepts §1 *The sync owns events*).
- **New, but no slot matched** (`NO_SLOT`), **no active template lists its slot**
  (`NO_TEMPLATE`), **its slot already has an event** (`SLOT_TAKEN`), or **a root admin already
  finished its slot** (`SLOT_FINISHED`, #3505: a COMPLETED or CANCELLED slot takes no event, and
  `EVENT_LISTED_FOR_FINISHED_SLOT` is raised on it): never created. The
  slot still takes the games' dates. In a competition played as one event, a slot no template
  lists (a play-in) is judged with the competition's other slots beside it: if a later round is
  listed and free, the event is made from both (#2778), so a play-in never keeps its postseason's
  event from being made, and its start is the play-in's.
- **New, start already passed**: never created (`ALREADY_STARTED`).
- **Already linked**: kept current (`SportEventService.keepProviderEventsCurrent`) through the
  same update the admin's own edit makes, so a moved start shifts the rounds and notifies leagues
  on a released event. A value the provider stops sending is kept. It also takes any matched
  slot no event plays yet, so a playoff event gains each later round as its games arrive.
  - **A held event's dates stay fed (#1735).** An admin's hold (`autoLifecycleEnabled` off) holds
    its **status** only: its start, end, rounds and Game times still follow the feed through its
    slots, the one computation of its dates (domain-model-concepts §4 *Not in the model*). Skipping the dates under a hold would make
    the event disagree with its own slots.
  - **A feed that keeps moving a start (#1735).** Every move is written, and moves the locks still
    ahead with it; a lock that has passed stays (#3078), so no move reopens a contest. Only the members' change email waits:
    once they were told of a move (an event-changed email of kind RESCHEDULED on the outbox row,
    queued, sent or skipped), a feed's next move inside EMAIL_CONFIG's `rescheduleNoticeGapHours`
    (24 by default) sends none and raises `EVENT_START_FLAPPING` (WARNING) on the league, Provider
    and event for root admins. A full run that moves it no more resolves it. Once a run leaves the
    start where it is, members are told the start the feed settled on, once, from the start their
    latest reschedule email told (`eventStartsAt` on the outbox row), so a held move never leaves
    them believing an older start. The run reads every listed event's told start in one read and
    tells none itself: each such event gets a `TELL_SETTLED_EVENT_START` job of its own, which the run answers
    with its outcome for the runner to write (#3152); the job reads the event and its told start again and tells it (#3150).
    A root admin's own move always tells members. A two-sweep debounce was rejected: it needs stored pending dates and
    moves a real reschedule's cutoff a sweep late.

| Status | Provider may change |
|---|---|
| `DRAFT`, `SCHEDULED` | name, venue, location, start, end, format |
| `IN_PROGRESS` | name, venue, location, end, format |
| `COMPLETED`, `CANCELLED` | nothing |

On a synced event the admin's Edit details shows name, venue and dates read-only
(any event that is not a test event, `SportEventDto.isTestData` false); a changed location is a
correction with a note, as a venue is (#3710); rounds, field, tiers, prices, release and result entry
stay the admin's. The older admin routes (Create from provider event, Link score source under
`/api/v1/events`) remain as a fallback for an event the feed lacks; the Year import went with
event years (#2003).

### Auto-release

`SportEventAutoReleaseScheduler` runs hourly and queues a `RELEASE_SPORT_EVENT` job per synced
draft inside its league's `auto_release_days_before_start` window. The job judges every ready
check: all passing releases the event through the manual button's path; any failing holds it.
Each attempt is stored on the event (`auto_release_checked_at`, `_outcome`, `_failed_checks`) and
shows in Activity; a repeat hold for the same failed checks is not logged again. An admin can
release earlier by hand. `sport_events.released_at` records every release.

## 3. Field sync

The sync tick (§4) queues a `SYNC_EVENT_FIELD` job, on the participants interval, for each event
in its league's next slot: the synced Season slots starting soonest after now, judged by the
slot's start and never by the event's status (`fieldWindowEventIds`). A test slot never is. An
admin's **Load Participant Field** (`POST /api/v1/events/:eventId/participants/refresh`) queues
the same job for one event, running the run it submitted: `runEventFieldSync` →
`provider.getEventDetails(externalId)` → `EventDetailWrite.write(detail, { sportEventId })`, which
writes the field of the job's own event (`IngestionPersistence.persistEventDetailWithDiagnostics`)
and then the games the detail lists for it (`ProviderGameSlateService.syncGames`, *Games and
brackets* below) in one unit of work (#3061): both commit or neither does, so the games stored are
always the latest sync's. The tiers and prices follow in one `VALUE_SYNCED_FIELD` job per event,
written with the field (the `value-synced-field` handler of `SPORT_EVENT_FIELD_SYNCED`, #1952), so
a task that stops after the field still runs them. Its payload is the event's id and the Provider
row's; it reads the stored field when it runs. A finished event queues none. Its stats and warnings
below are the job's result in Activity, not the field sync run's; a job that changed nothing and
warned of nothing leaves no row.

### Participants

| Table | Written |
|---|---|
| `participants` | One per feed id per sport league. A feed id no participant of the event's league is mapped to creates a new participant in that league, whatever the site already holds by that name. |
| `sport_league_participant_provider_mappings` | The only home of a participant's feed ids (#2040). `provider_id` is the `providers` row. Unique on `(provider_id, external_id, sport_league_id, participant_type)`. Written by the sync, bound by hand, or loaded with test data; no confidence. `last_seen_at` is set on every mapping a field sync matches. |
| `sport_event_participants` | The field row: active, ranking, odds, and an unseated bracket's seed (kept once released). A seated event's rows hold no seed: they are read with their Season seats' seeds (#2182). |
| `sport_league_season_teams` | The Season's team list (#2052, #2182): one row per Season and team, with its conference and division where its conference has them. Each events sync that reads the current Season writes that Season's list from the league's own team list (`getLeagueParticipants`), with no event needed; the provider's list has no Season, so a past or next Season is never written from it, so a bracket's seats can be set from it; a field sync writes its teams' rows too. Only a team a game of that Season names gets a row (#2907, `seasonTeamIdsOfGames`): the list also holds folded franchises (the WNBA's Comets, still given a conference), the NBA's defunct teams and all-star sides. The events sync reads the slate first and takes the teams its games name (each provider event carries its games' team ids, `teams`); while the Season has no rows and the slate names no listed team (a series league before its playoffs), or the Season has not started, it reads the Season's regular-season games over the Season's own dates once (`listRegularSeasonGames`, logged as `events.leagueSync.seasonTeamsRead`; slow on the free key: minutes for MLB and NCAA basketball). Until the Season starts, that regular-season read runs again on every events sync of the league (every run reads the whole schedule posted so far, so an off-season partial schedule cannot settle the list on a subset of the teams); on the free key each such run spends that read's minutes inside the events-sync job, and on the paid plan far less. A started league with neither source raises `SEASON_TEAMS_UNSOURCED` (WARNING, per league, Provider and Season; before the start it is only logged, as `events.leagueSync.seasonTeamsNotYetSourced`), resolved once a game names its teams; `season-team-source-reference-data.integration.ts` holds every seeded team league to having one. A field sync passes its detail's games' teams, never its participants. Its conference and division come from the codes the feed sends with the team, read through the league's `sport_league_conference_provider_mappings` and `sport_league_division_provider_mappings` (a division code is read within its team's conference: the NFL's `EAST`). A moved team's row is updated; nothing is deleted. A league whose mappings name no conference codes (soccer, golf, racing) writes none. The college leagues' conferences have no divisions; basketball's feeds code a conference by its list id, which differs between the men's and women's lists, and football's by its numeric conference id (#2843). NCAA basketball's field comes from the bracket, which names no conference, so its field sync writes no rows yet. |

A participant the site holds by name with no mapping stays beside the new one: merge them, or
bind the feed id on the participant page (`PUT /api/v1/participants/{id}/provider-mappings`).
A feed id the live scores name that no participant of the league is mapped to raises an
`UNMAPPED_PARTICIPANT` sync finding (see *Sync findings* below); its Map participant action binds
it and resolves the finding. A mapping made any other way (the participant page's bind, or a later
roster or field sync creating the participant) resolves it too: each mapping write says
`PARTICIPANT_PROVIDER_MAPPED`, whose handler queues a `RESOLVE_MAPPED_PARTICIPANT_FINDINGS` job (#2069). Participant ids are the provider's raw feed ids in every league, never prefixed (#2040).
The mapping's sport league and participant type keep a team and a player with the same raw id
apart.

**Test data is loaded only as documents.** A test data set's teams and players carry the feed's
ids where the provider serves them, so the sync matches them as its own
([`PROVIDER-DOCUMENT-LOADING.md`](PROVIDER-DOCUMENT-LOADING.md) *Test data as documents*).

### Tiers and prices

While the event is a draft, the field is tiered and priced with no typing
(`SyncedFieldValuationService`): one field order (odds, then seed, then rank, whichever every
participant has, then name to break ties), the event's tiers from its league's tier profile, and prices from
the pricing profile its league names (#4427), one for each number of picks a budget contest may
ask for (#4428). A tier placed by hand is an admin override on that row (#3287): the run keeps that
row's tier and places the rest of the field around it (`tiersHeldByHand` counts them). Every price
is worked out; none is entered by hand.
Removing the override calculates the row again.
Pressing *Auto-assign* is not a hand edit. A released event's tiers and prices are locked. A
field where nobody has odds, a seed or a rank has no order: it is not ordered by name, it is
skipped with reason `NO_ORDER` (#2040): a `TIERS_AND_PRICES_NOT_MADE` warning on the job and a
`FIELD_HAS_NO_ORDER` finding on the event. A draft with no slot left to start (`hasSlotLeftToStart`:
every slot due by `isSeasonSlotDue` or cancelled, a day-only slot due once its day has begun in the
league's time zone) is skipped with reason `NOTHING_LEFT_TO_START` (#3278): no contest
can be made on it, so nothing would read its tiers, and the skip resolves its `FIELD_HAS_NO_ORDER`.
A tiering or pricing that fails throws, and the job runner tries it again (#3061); the field and
games are already written.

### Games and brackets

In each field load's unit of work, after the field, `ProviderGameSlateService.syncGames`
(`events/provider-game-slate.ts`) turns the provider's games into the event's matches. A game is matched to a stored match by its
two teams. The run reads the event's stored games once, as their schedule and never a score
(`EventGamesReader.gameSchedules`, #4035), and again only after a step that wrote them. Nothing
loads while a team is missing from the field. A load a domain rule refuses (a
`CodedError`, such as `BRACKET_INVALID`) undoes only its own writes and raises a
`GAMES_NOT_SYNCED` finding on the event in the same commit as the field (resolved once a later
load is not refused). The sync's run keeps the refusal as a `GAMES_NOT_SYNCED` warning whose
`reasonCode` is the refusal's `ApiErrorCode` (#3433; its `message` is audit text only), with the
run's other warnings in its stored `jobPayload.warnings` (always a list), which the run's details
read (`GET /ingestion/sync-runs/{syncRunId}`) answers; any other failure fails the field sync, writing neither the field nor the
games, for the next sync to write both. Spreads stay the admin's. Each round with kickoffs starts
at its earliest one.

| Event status | Effect |
|---|---|
| `DRAFT`, seated postseason | When the event's Season slots have bracket seats (#2182), the bracket is the seats', never the provider's. No sync seats a team: a root admin sets each seat, keyed in, pasted, or loaded from a provider that sends seeds (a seat only ever holds one of its Season's teams, and a team one seat of the Season's competition). The field rows are read with their seats' seeds; none is written onto them. `bracketFromSeats` lays the seats onto the event's rounds: the better seed on side 1 and hosting Game 1 (neither side at a neutral-site slot), a FIXED round with half the matches fed 2n-1 and 2n into n, a same-count round fed into its open side, RESEEDED rounds, play-ins and third place left unlinked. Seats the rule cannot read raise a `BRACKET_SEATS_UNREADABLE` error finding and nothing loads. Seeds are never derived: where the feed sends none, the seat stays empty, a `BRACKET_SEATS_EMPTY` warning stays open once the field is loaded, the `SEATS_FILLED` ready check holds the release inside the league's automatic release window, and a root admin sets the seat from the published bracket, per Season slot and before the event exists if need be (`PUT /events/season-slots/:seasonSlotId/bracket-seats`, the `set-bracket-seeds` skill). The field grid refuses a seed change on a seated event (`SPORT_EVENT_SEEDS_FROM_SEATS`); on any other synced event a seed is an admin's fill, refused where the feed states one (`FIELD_ROW_VALUE_FROM_FEED`, #3286). |
| `DRAFT`, other | When the provider's pairings or bracket differ (or none is stored), they replace the stored ones through `loadBracket`. Otherwise matches are kept and take the provider's kickoff, and where each side plays Game 1. |
| Released, not finished | Pairings stay fixed. Unstarted matches take moved kickoffs. A reseeded round is placed by the server's own reseed when the provider pairs the same teams. Anything else is logged for an admin. |
| `COMPLETED`, `CANCELLED` | Nothing. |

| League | Shape the provider gives |
|---|---|
| NFL weeks, Premier League matchweeks | One round of games. |
| NFL postseason | Games, and its field: the NFL teams its games have so far, with no seed of their own; a team on a bye, which plays no game yet, joins the field from its Season seat (a FEED competition's field takes its seated teams too and loses none to them, #1926). Each game carries its place (postseason and its week, `slotPlace`) and no round: the slate puts it in the round of the event's Season slot that place maps to (the feed scope's `slotPlaces`), never in a round counted from the weeks (#2341), and leaves out a game whose code maps none of the event's slots, which the events sync reports as `SLOT_VALUE_UNMAPPED`. The bracket is the Season's seats, which a root admin loads from the standings' `playoff_seed` with one press (`getPlayoffSeeds`) and reviews. Every seed the standings send is read, the ones outside the playoffs too: a seed with no seat in the Season slot seats nobody, so the slot's seats are the cutoff. |
| NCAA men's and women's tournaments | Games and the field from `/ncaab/v1/bracket` and `/ncaaw/v1/bracket`; the First Four is round 1; each game's periods from `/ncaab/v1/games` and `/ncaaw/v1/games` (*Periods* below). The bracket is the Season's seats (10h.2f.1b): a root admin seats each region from the committee's bracket and names the regions (`set-bracket-seeds` skill), so the vendor's region order is never read. Men's major conference tournaments (#2155: ACC, Big 12, Big East, Big Ten, SEC) are competitions of the `POSTSEASON_CONFERENCE` phase, each its conference's, with its field from its seats: their games come from `/ncaab/v1/games` with `start_date`/`end_date` over the span of the Season's date-window rounds (`ProviderEventScope.dateWindow`), name no tournament or round, and are placed in a round's window only once both teams are seated there, as the CFP's are. An opening round that does not halve into the next is a `PLAY_IN` slot whose winners fill later seats by timeless play-in links. |
| College Football Playoff | Games only: the CFP feed has no committee seeds, so a root admin seats the bracket and the sync links games to its matches. |
| NBA, NHL, MLB playoffs | Each series as one game, and the teams its games have; the bracket is the Season's seats. The feed sends no seed, so a root admin sets them (`set-bracket-seeds` skill); until then `BRACKET_SEATS_EMPTY` stays open. |
| WNBA playoffs | As the NBA. Its provider league sends seeds (`playoff_seed` in `/wnba/v1/standings`), so a root admin loads them into the seats with one press. |
| World Cup knockout | Single games from `/fifa/worldcup/v1/matches`, each placed by its stage's `order` (`POST:n`, through the games endpoint table) on the Season slot that code maps to; the field is the edition's teams. The bracket is the Season's seats (10h.3a): a root admin loads each group's winner and runner-up from `/group_standings` (`position`, the feed's group read through its `SportLeagueCompetitionSeedGroupProviderMapping` row; a group value with no row raises `SEED_GROUP_UNMAPPED` and seats nothing) and seats the eight thirds with their groups from FIFA's published bracket (`set-bracket-seeds` skill). The feed's sources are never read as the bracket: a game links only to the match its two teams hold. |

**Nothing seeds a seat on its own** (#2182, 10h.2c.4). A provider league's `playoff_seeds` says
whether its provider sends seeds (BALLDONTLIE's NFL and WNBA are `SENT`). For a `SENT` league the
Seeds dialog offers **Load seeds from provider**: one read of the standings, on the press only,
through the same all-or-none seat write as the PUT, then the admin reviews and corrects. A
`NOT_SENT` league's seats are keyed in or pasted (`set-bracket-seeds` skill). The field sync never
reads standings and seats no team; it lays the bracket from whatever the seats hold. A plan that
refuses the standings refuses the load (`PROVIDER_LEAGUE_REFUSED`). Games without a bracket never
replace a multi-round event's bracket; a draft only takes their kickoffs.

## 4. Triggers, jobs and Activity

| Trigger | Starts | Job / runner |
|---|---|---|
| Schedule, Event list policy | Events sync per synced league | `SYNC_LEAGUE_EVENTS` |
| Root admin **Sync now** | Events sync for one league | `SYNC_LEAGUE_EVENTS` |
| Schedule, participants policy | Field sync of each event in its league's next slot | `SYNC_EVENT_FIELD` |
| Schedule, live scores policy | Scores sync of each linked event with a Game in play, or scheduled and started, not overdue | `SYNC_EVENT_SCORES` |
| Root admin event sync or field refresh | Field or scores for one event, one job per kind | `SYNC_EVENT_FIELD`, `SYNC_EVENT_SCORES` |
| BALLDONTLIE webhook | Scores for the notified events | `SYNC_EVENT_SCORES` |
| Schedule, roster policy | Roster sync of each synced league whose provider mapping names position codes | `SYNC_LEAGUE_ROSTER` |
| Schedule, box scores policy | Box scores of each event's Games a player-pick contest covers, in play, or final until it settles and through its stat correction window | `SYNC_EVENT_BOX_SCORES` |
| Hourly release sweep | Auto-release check | `RELEASE_SPORT_EVENT` |

### Rosters

The Roster sync (#2025, `modules/ingestion/roster/league-roster-sync.ts`) writes the league's
current Season's roster rows (`SportLeagueSeasonTeamRosterPlayer`): one per player, naming the
player's team and position. It runs only for a league whose selected provider mapping names
position codes (`SportLeaguePositionProviderMapping`); the League page lists the Rosters sync only
for those leagues. It reads the provider's roster for the current Season's provider id
(BALLDONTLIE: the NFL's, NBA's, WNBA's and MLB's `players/active`, each taking no season and
answering today's rosters, through the one roster read `adapters/balldontlie/roster-read.ts`, #2777;
each league's contract names only the vendor field its position code is in. The NHL has no active
players list: its `players` endpoint is asked for the Season (`seasons`) and lists each team a player
played for that season, each naming only its season. A player with one team that season is on it; one
with several, whose feed says none is theirs now, has no team stated. The soccer leagues read by
matchweek (MLS, the Premier League) have no players list: their `rosters` endpoint is asked team by
team for the Season, the teams from the Season's teams list, and a player the team lists as no
longer active is left out; the World Cup's `rosters` lists an edition's squads (#3878). Every
`players/active` needs a paid plan: the free key's 401 is `ProviderLeagueRefusedError`), and:

- keeps a player only when the feed sends a position code the league maps to a position that is
  eligible for a field, and a team. Every code a feed sends has a mapping row (#3602), as the feed
  spells it: one naming a position of the league, pickable or not (a cornerback is a position no
  field picks, so its players are left off without a finding), or the feed's own spelling of no
  position ("NA", "Not Available", "-"), read as a player with none. A spelling of none is a
  `SportLeaguePositionProviderMapping` row whose `meaning` is STATES_NO_POSITION and which names no
  position; migrations write those rows, and no screen shows them. NCAA men's basketball sends
  "Guard", "Forward/Center" and the like, and MLB "Relief Pitcher", "Shortstop" and the like, each
  mapped to its league position (a two-position code to the one it names first), and
  `roster-position-codes-reference-data.integration.ts` holds every code each league's recorded
  players response sends to a row.
- leaves off a player whose code no row names, and raises `POSITION_UNMAPPED` (WARNING) on the
  league, Provider and the code as sent, named by the first player the feed sent with it, one per
  code (#3602). It is the unmapped-value family's, beside `CONFERENCE_UNMAPPED`, and a setup check.
  The next roster sync that reads the whole roster and finds the code mapped, or no longer sent,
  resolves it; a read that fails part way resolves nothing. For a provider that names our own
  keys, the identity mapping action writes a row for every position, pickable or not, and
  resolves the league's open ones.
- leaves off a player on a team whose feed sends no position, or its spelling of none, never guessing one, and raises
  `ROSTER_PLAYER_POSITION_UNSTATED` (WARNING) on the league, Provider and the player's feed id,
  named as the feed names them, one per player. The next roster sync that gives them a position,
  or no longer lists them, resolves it (#2930).
- reads the team only through a provider mapping of one of the league's TEAM participants. A team
  id mapped to none raises `UNMAPPED_PARTICIPANT` for the team, named as the feed names it. A
  mapped team with no row in the Season's team list leaves its players off and raises
  `ROSTER_TEAM_NOT_IN_SEASON` (WARNING) on the league, Provider and the team's participant, one per
  team; the roster never makes a team or its Season row, and the next roster sync that finds the
  team in the Season (or lists no player on it) resolves it (#2422). The writer refuses a row whose
  team is not a TEAM participant of the league.
- leaves off a player the feed lists on several teams without saying which is theirs now (the NHL's
  season list, whose teams carry no date or current marker; list order is not a fact) and raises
  `ROSTER_PLAYER_TEAMS_UNSTATED` (WARNING) on the league, Provider and the player's feed id, named
  as the feed names them, one per player whose position can be picked. The next roster sync that
  lists them on one team, or no longer lists them, resolves it (#2777).
- creates a player named for the first time, with its provider mapping, renames one the feed names
  differently, and moves a traded one. A player the feed stops listing keeps their row, with the
  time it last listed them.

Mapping lookups by feed id filter to the league's own participant type, so a player mapped in a
team league never answers for a team the provider numbers the same.

**Player field rows** (#2025 part C, `modules/ingestion/persistence/player-field-rows.ts`). In a
league with an active Clutch Card template, the field sync of a draft event writes, after its team
rows and from the event Season's roster rows, a player row for each rostered player of each field
team that is not withdrawn, pointing at the team's row. A player whose roster team changed moves to
that team's row; a player on no field team's roster is withdrawn, never deleted. A released event
keeps its rows, as for teams. Every field read, count, check, tier and price leaves player rows out.

### Box scores

A Game's box score (#2026, plan §5) is its player stat rows
(`SportEventRoundMatchGamePlayerStat`): one per Game, player and `SportStat` code, with the side
the player played. `GameBoxScoreSync` (`modules/ingestion/stats/game-box-score-sync.ts`) reads a
league's box scores for the Games it is given, by each Game's provider id, and the one writer
(`game-player-stat-writer.ts`) keeps each Game's rows to what the feed last sent:

- **Plan with stats.** A league's box scores are read only from a Provider whose row says its plan
  has player stats (`hasPlayerStats`, on the Providers page). Off, nothing is read; and a provider
  that refuses the league's stats reads anyway (BALLDONTLIE's free key answers 401 on every stats
  endpoint) writes nothing. Either raises one `PROVIDER_PLAN_HAS_NO_STATS` ERROR for the league,
  which the next read that succeeds resolves.
- **Placing a stat.** A line goes on the player's own side of the Game's Match where the player is
  a side (a golfer, a driver), otherwise on the side of their team, the team of their roster row in
  the Game's Season. The database keeps the side one of the Game's own Match's. A player who plays
  neither, or has no roster row in the Season, is refused with one `BOX_SCORE_PLAYER_NOT_IN_GAME`
  WARNING per event and player; a feed id no player is mapped from raises `UNMAPPED_PARTICIPANT`.
  Since a roster row keeps no trade history, a correction to a Game played before a trade is
  refused the same way.
- **Corrections.** A Game whose rows differ from what the feed sends now is rewritten in one
  transaction; a stat the feed stops sending is dropped. A Game the feed sends no line for keeps
  its rows. The reads are a fixed few statements however many Games and players.
- **Per league (BALLDONTLIE, paid plans).** Each league's per-game player stats endpoint, and the
  columns each code is read from, are the adapter's contract (`box-score-contract.ts`): NFL and
  college football's passing, rushing and receiving touchdowns and yards and receptions; the NBA's,
  WNBA's and NCAA basketball's points, rebounds and assists; the NHL's goals, assists and shots on
  goal; MLB's total bases, runs, RBI, walks and stolen bases; the Premier League's and the World
  Cup's goals, assists and shots on target. A stat sent as null has no row. PGA TOUR and Formula 1
  have none.

- **Settling on final box scores** (#2670). A contest picking players (`ContestTypeDefinition.picksPlayers`)
  settles only once every final Game of its covered slots has had a box score read begun after
  the Game was final, written and its players scored: the composite score writer stamps
  `SportEventRoundMatchGame.finalBoxScoreAt` once, in the same write as the scores (the box score
  writer scores such a Game in its unit of work even when its rows did not change, #3118). Until
  then the contest's item of `SETTLE_SLOT_CONTESTS` answers *run again later* (every 2 minutes, every 30 once overdue) and asks
  for an immediate `SYNC_EVENT_BOX_SCORES` of each waiting event, so the wait is usually a minute
  or two. Past the provider league's `finalBoxScoreWaitMinutes` (120, set by migration) after the
  final, one `FINAL_BOX_SCORE_MISSING` ERROR per Game tells a root admin, and the contest keeps
  waiting: it never settles on unseen stats. The wait ends 24 hours after the contest's item was
  listed (`FINAL_BOX_SCORE_WAIT_MS`, #4552): the item then fails, "Final box scores never arrived",
  and its job ends done with item errors, or failed when no contest of the slot settled: a row on
  Findings either way, whose Retry settles that contest once the scores are in (#4495). A league whose plan has no player stats has
  `PROVIDER_PLAN_HAS_NO_STATS` open too, which is the cause. The findings resolve once the Games
  are read. A test event's Games are not waited on: a root admin enters their box scores. A
  Re-settle never waits. Contests of every other type settle as before.
- **Correction after settlement.** A change to a Game a settled (`COMPLETED`) player-pick contest
  covers is still written, the feed being the truth, and raises one `STATS_CHANGED_AFTER_SETTLEMENT`
  WARNING per Game, under its provider id and naming the Game's Season slot, for a root admin to
  look at. Nothing re-scores a settled contest.

**Which Games are read, and when** (#2026 part B, `ProviderSyncKind.BOX_SCORES`). The sync tick
reads box scores only for leagues with an active template of a contest type that picks players
(`ContestTypeDefinition.picksPlayers`, the Clutch Card today), and in them only the Games in play or final
of a slot such a contest covers (`SyncDueWorkReader.findBoxScoreGames`) while it is open or live,
or settled within its provider league's **stat correction window** (`ProviderLeague.statCorrectionHours`,
five days to start, edited on the Providers page; a contest's `endsAt` is when it settled). A final
Game is read again on each interval through that window, so a late stat correction is seen, and
one that lands after settlement raises `STATS_CHANGED_AFTER_SETTLEMENT`. It queues one `SYNC_EVENT_BOX_SCORES` job per event naming those
Games, paced by the `BOX_SCORES` interval since the event's latest one; the job
(`event-box-score-sync.ts`) records one `BOX_SCORES` sync run. A league whose provider's plan has
no player stats queues nothing, and its provider's findings check raises `PROVIDER_PLAN_HAS_NO_STATS`
each tick, which its first read that succeeds resolves. A league offering no player-pick contest makes no stats call,
and its League page lists no Box scores sync.

**Rating windows** (#2029). Box scores are also read for the Games a rating window needs: each
rostered team's last `gamesCounted` completed Games (the league's rating profile), test slots
skipped, sharing the provider's rate budget. A rating run that finds a window Game with no stat
rows, in a league a provider syncs, queues one `BACKFILL_RATING_BOX_SCORES` job for the league.
Each run reads one event's missing Games (the event of the first team's newest missing Game) through `GameBoxScoreSync` and queues the
next run one `BOX_SCORES` interval later, carrying the Games already asked for, so a Game the
provider never answers for is asked once per backfill. It runs only in a league offering a
player-pick contest. It gives way to provider syncs: while any provider sync job (a job type
whose definition has `recordsSyncRuns`, of any provider) is queued and due, it runs again one
interval later without calling the provider, and the try does not count. A job names no provider
(#3383), so it gives way to another provider's syncs as well as its own. The backfill rates nothing itself (#2918): the stat rows a
run writes go through the stat writer, whose `GAME_PLAYER_STATS_CHANGED` scores the Games, and
that scoring rates the league through the handler map, so the league is rated after every run that
writes rows rather than once at the end. Such a rating still finds the Games not read yet missing
and asks for a backfill again. The next run waiting under the league's dedupe key absorbs it. Only
a rating landing while that next run is itself running, a window of seconds against an interval of
minutes, starts a fresh backfill, which asks only for the Games still missing. A Game the provider never answers for stays
missing, so each later rating run of the league starts a new backfill that asks for it once more.
That is not a loop: the backfill is deduped per league and writes no rows for that Game, so
nothing rates the league again. A Game
outside every window and every covered slot is never read.

Every sync writes a `provider_sync_runs` row with its **kind** (`EVENTS`, `FIELD`, `SCORES`, `ROSTER`, `BOX_SCORES`),
its **trigger** (`SCHEDULE`, `WEBHOOK`, `ADMIN`, `COMMISSIONER`, `SYSTEM`; a job's own when a job
ran it), its sport league and event (every event sync job names its event by our own id), and the
job that ran it. Its outcome is in columns (#1999): a one-line `summary`, its
numeric `stats`, `changed_count` (rows created, updated or deleted, once it completes) and
`error_count` (at least one on a FAILED run). Who asked is the trigger; nothing else of the
request is kept. The detailed diagnostics (`details_json`) are kept 30 days. Each background job records the same trigger and who started it
("Started by" on screen). The root admin's shared Activity grid (`GET /api/v1/activity`) lists
jobs with their runs, and the Sports, League and Event pages read each league's and event's
latest run per kind for its sync health.

**The sync tick (#2009).** Every server task starts `SyncTick`; each minute the task holding the
`sync-tick` lock reads what is due and queues it as jobs in one write, and the job runner makes
every provider call. Nothing is remembered between ticks: each sync is paced by its subject's
latest job (`findLatestRunAt`), so a job a webhook or a root admin queued also counts. A league is
synced while it is active and its selected mapping names a provider running here. Its reads are a
fixed few statements however many leagues and events are due (`SyncDueWorkReader`). A job
carries only our own ids; the event's id at its provider is read when the job runs. A scores job
runs only while live scores are on; a field job always runs (#2086).

**The provider findings check (#2921).** The tick writes no finding itself. Each tick it queues one
`CHECK_PROVIDER_FINDINGS` job per provider with a synced league (payload: the provider's code;
dedupe key `CHECK_PROVIDER_FINDINGS:<providerCode>`, so a tick before the job runs queues nothing).
The job (`ProviderFindingsCheck` in `ingestion/findings/provider-findings-check.ts`) reads every
league synced from the provider when it runs, the same set its resolves cover, and raises and resolves the clock-driven
findings below (overdue, postponed with no date, covered slot with no Games, quiet live scores, plan
with no player stats) under each league's feed. Each check is a part of the job (#3005), committed in
a unit of work of its own, so one check that fails is undone alone. A slow findings write never delays the syncs the
tick queues, and one that fails shows as a FAILED job on Activity; the next tick queues a fresh one,
so a check that keeps failing leaves one FAILED row per provider each minute: one problem.
A run that opens and resolves nothing leaves no row.

**Overdue (#2013).** A Game is overdue when it is still scheduled or in progress more than 4 hours
after it should have ended: its scheduled start plus its provider league's `typicalGameMinutes`, or
when it was placed (its row's `createdAt`) if that is later (#3278). A feed that places a Game after
it was played (a rating week loaded days later, a draft week placed again whole) gives its scores
read the whole wait, which the load queues at once (GAMES_PLACED_PAST_SCORES_WINDOW, from the bracket
service's feed loads, for an event that takes scores and a Game whose latest start,
`gameStartSpan`, is behind `scoresDueSince`). A finished, cancelled or postponed Game never is
overdue, nor one with no start. One function:
`gameOverdueExpectedEnd` in `packages/shared/domain/game-overdue.ts`. The provider findings check reads the
synced leagues' unfinished linked Games that started before the wait (`findOverdueGames`), raises a
`GAME_OVERDUE` WARNING on each overdue Game under its provider's game id, once per 4-hour wait it
stays so, and on every run resolves the Provider's other `GAME_OVERDUE` findings, since their Games
are no longer overdue. The Sports page counts them under Findings; there is no event-level Overdue
chip. A Game's start here is its kickoff (`gameKickoffOf`: Game 1's is its Match's, which the game
slate keeps current, #2947), never Game 1's own column. The scores window (`gameInPlayWhere`) and
the rating window's order read the same kickoff.

**A day-only kickoff (#3098).** When the feed sends a Game's kickoff as a day only (`StartPrecision.DATE`),
the Game could start at any moment of that day in its league's time zone. `gameStartSpan` (shared/domain
`game-overdue.ts`) gives its earliest and latest start: the day's local midnight and the next one, from the
one owner of a day-only day, `dayOnlyDay`. A scheduled day-only Game is due for scores from its day's
start until the overdue wait after its day ends (`isScheduledGameDueForScores`; the adapter pre-reads the
day-only Games in a 14 h band and narrows them by that rule). A stuck one is overdue from its day's end plus
its typical length, not from 00:00 UTC. A scheduled day-only Game gives no "play under way" time
(`playUnderwaySince`), so it raises no false no-live-scores warning before it really starts.

**Postponed with no new date (#2013).** Only the feed postpones a Game: the scores writer marks it
`POSTPONED` when its provider says so. A feed that leaves the Game out, a scores job the provider
turns away rate limited, or one refused by its open circuit, writes nothing, so the Game stays
scheduled and becomes overdue instead. Events have no postponed status of their own. A Game still
`POSTPONED` more than 24 hours after its scheduled start (`gamePostponedWaitStart`, same file) raises
a `GAME_POSTPONED_NO_DATE` WARNING from the same read, once per 24-hour wait, and resolves once
the feed moves the Game to a new date or takes it out of `POSTPONED`. Its action, Complete slot,
opens the event's Slots tab: a root admin completes the slot whose Game will not be played (the
event completes once its other slots have), then resolves the finding.

**A covered slot with no Games (#2383).** A Season slot that an open or live contest covers, still
scheduled or in progress more than 4 hours after its end with no Game in it, means the feed never
filled it, so its contests cannot settle. The provider findings check reads such slots (`findCoveredSlotsWithoutGames`;
a test slot never counts). It raises a `SLOT_HAS_NO_GAMES` WARNING naming the Season slot, once per
4-hour wait, and on every run resolves the Provider's other `SLOT_HAS_NO_GAMES` findings, whose slots
now have a Game or were completed or cancelled. Nothing infers that the slot was not played: a root
admin completes or cancels it. A slot with no dates has no end, so this check never reads it. A slot
placed by date window is reported by `SLOT_DATES_NEEDED` until its window is confirmed. A slot placed
by code that the feed never lists gets no finding yet, and is raised as a Feed question.

**Starts missing or with no games before picks lock (#3064, epic #3063).** Picks lock at a slot's
posted start, so the same check watches the starts themselves, under the same rules for every league
(`packages/shared/domain/start-watch.ts`):

- `SLOT_GAMES_NOT_PLACED_AT_START`: the same read as above (`findCoveredSlotsWithoutGames`, now every
  covered slot past its posted start with no Game) raises a WARNING 30 minutes after the start
  (`START_GRACE_MS`), and holds until `SLOT_HAS_NO_GAMES` takes over an overdue wait after the end, so
  one problem holds one finding.
- `START_TIME_MISSING`: a covered slot, not over, with no posted start (`findCoveredSlotsWithoutStart`),
  once its start is due (`slotStartDueAt`): at its window start, or 24 hours (`NEXT_START_GRACE_MS`)
  after the end of its contest's last completed slot once no other covered slot with a start is still
  to play. A contest still playing an earlier round, or that has completed none, says nothing: no
  date is guessed.
  A slot whose posted start is a day only (`startsAtPrecision` `DATE`, #3097: every Game it holds
  came without a time, or a field event's feed sends only its first day) is missing its time too:
  it is read with that day (`dayOnlyStart`) and raised 48 hours (`START_WATCH_HORIZON_MS`) before
  it. Such a slot never starts by the clock (`hasSeasonSlotStarted`): it locks at its lock
  profile's fallback time that day, and starts once its own status moves to under way or completed.
  Until a root admin can fill a slot's start (#3498), a golf or race event with only a day goes
  under way on the feed's status.
  **A timed start from the feed (#2781).** Each events sync asks its provider for the timed start of
  the slots in the field window (the next slots to come due) while they are not yet due
  (`timedStartCodes`), by the code the provider names each slot by. The provider's optional
  `getTimedStarts` answers what the vendor has, and an adapter without it answers nothing: the
  BALLDONTLIE PGA TOUR reader answers a tournament's earliest round-one tee time
  (`/pga/v2/tee_times`, GOAT tier, as its field read already is). A provider whose adapter times
  nothing is not read for it. The read is part of the events sync: if it fails (the vendor down, or
  the plan refusing it), that Season's events sync fails with it and runs again as any failed sync
  does, so nothing is written from a half-read slate. The play takes it as `DATE_TIME`
  (`withTimedStart`), and the events sync's slot writer, the slot start's one writer, writes it as
  any moved start: the lock follows while it is ahead, and START_TIME_MISSING clears. A slot with no
  start yet is in no window, so it is timed from the sync after the one that gives it its day. It
  is asked again each sync until it is due, since a first tee time can still move. Once due it is
  not asked, and a day-only play whose date holds the timed start in any zone leaves it as it stands
  (`playKeepingTimedStart`, reading `dayOnlyDay(...).anywhere`): a feed dates an event by its
  venue's calendar, so an event in Japan for a league on US Eastern tees off on the fed Thursday,
  Wednesday evening in the league's zone. A day-only play whose date cannot hold it is a move and
  replaces it, so the slot is missing its time again; a one-day move whose new date's far-east
  morning still holds the tee time cannot be told from no move by the day alone.
  It is **due** from the first moment of its day in the sport league's time zone (`isSeasonSlotDue`,
  `seasonSlotDueAt`; the day's one owner is `dayOnlyDay`, which the lock reads too). Due is not
  started: a due slot is passed over as the next to start (auto-release, the draft notice, the field
  window), its event hears the feed's start notification, it counts as in progress for an overdue
  document load (`PROVIDER_LOAD_OVERDUE`, from that midnight), and it is read as past its start with
  no Games (`findCoveredSlotsWithoutGames`). The database reads take the day-only slots within 14
  hours of now first (`dayOnlySlotsDueInBand`), since a row's zone decides whether its day has begun.
  A slot's **end** carries its precision the same way (`endsAtPrecision`, #3570): a feed that names
  only a last day (a golf tournament's `end_date`) is stored at 00:00 UTC of it as DATE, and every
  reader of the end as a time (past its end with no Games, quiet since its end, the settle wait, the
  next slot's start grace, a cup's crowning, the championship year's correction window, a slot in
  progress for an overdue load) reads it through `seasonSlotEndsBy`, the end of that day in the
  sport league's time zone. The in-progress read takes the day-only ends 10 to 38 hours old first
  (`dayOnlySlotsEndedInBand`). An **event's** end carries its precision too (`endDatePrecision`):
  its latest slot end with that end's precision (`eventDatesFromSlots`, by `latestStart`), or for a
  slotless event the feed's own end (a PGA `end_date` is a day only; every other feed states a time),
  and a status move's end is the moment it completed. Its correction window counts from
  `sportEventEndsBy` (`eventTakesScores`, `eventSyncKindsOf`, the score publisher's window, the
  completed FIELD events read), so a day-only end keeps the window open until it has passed the end
  of that day in the league's zone. API answers still send the stored end, as they send the stored
  start.
- `GAME_KICKOFF_MISSING`: a covered, scheduled Game with no kickoff (`gameKickoffOf`), or one the
  feed sent as a day with no time (#3068), in a slot whose posted start is within 48 hours
  (`START_WATCH_HORIZON_MS`) or past (`findUndatedCoveredGames`), raised only for the next Game to
  play of its undecided Match (`isNextGameToPlay`), never a series Game that may not be needed.
  Named by the provider's game id. A root admin can enter the kickoff with a note
  (`enterGameKickoff`, #3066, #3281): the entry is a FILL override of the Game's kickoff (see *A
  root admin's override of a fed value* below), a Game with a standing one raises no
  `GAME_KICKOFF_MISSING`, and the feed's first timed kickoff replaces it.
- Findings offers that entry on the row itself (#3497, `ENTER_KICKOFF`): a `GAME_KICKOFF_MISSING`
  on its own Game, a `START_TIME_MISSING` on its slot's earliest placed Game
  (`kickoffGameOfStartFinding`), and the finding names that Game (`kickoffGame`). It is offered by
  the one rule Starting soon offers its Game row's entry by (`gameKickoffEnterable`): scheduled
  with no kickoff or a day only, or holding a root admin's kickoff and not yet under way. A slot
  with no placed Game offers none; its start takes the slot start override (#3498).
- A `START_TIME_MISSING` whose slot has no Game placed offers the slot's own start instead
  (`ENTER_SLOT_START`, #3498) and names the slot (`slotStart`): a golf tournament or a race before
  its first results, which has no Game to carry a kickoff. It is offered by the one rule the entry
  refuses by (`slotStartEntryRefusalOf`): a synced, scheduled slot with no Game placed and no start
  its feed sent with a time, or holding a root admin's start. See *A Season slot's entered start*
  below.
- `GAME_NOT_STARTED_AT_KICKOFF` (#3068): a synced Game still SCHEDULED 30 minutes (`START_GRACE_MS`)
  after a kickoff the feed sent with its time (`findGamesPastKickoff`, kickoffs from 12 hours ago),
  until `GAME_OVERDUE` holds it by its league's typical length (`gameNotStartedAtKickoffHolds`). A
  day-only kickoff never raises it: its time is missing, not late. Named by the provider's game id.
- `SLOT_NOT_SETTLED` (#3301, WARNING): a covered Season slot (an open or live contest counts it,
  never a test slot) whose play is over by its scoring family's own rule (`isSlotPlayedNotSettled`,
  the same `seasonSlotStatusOf` the slot status reads) and that is still not COMPLETED or CANCELLED
  one typical game length (`typicalGameMinutes`) after play ended (`slotSettleDueSince`: the later
  of the last Match kickoff plus a typical game and the feed's final mark, else the slot's
  `endsAt`). One per slot, raised only by this clock-driven check (`findCoveredSlotsAwaitingSettle`).
  Its action is the slot's own Complete move (`COMPLETE_SLOT`, `setEventSlotStatus`). Every settling
  move resolves it in its own transaction (`moveSeasonSlotStatus`), so a rolled-back settle leaves it
  open; a later run also resolves it once nothing holds it. A slot whose `SETTLE_SLOT_CONTESTS` job
  failed for good shows once (#3546): while that failure is open on Findings (not run again, not
  done by a newer settle of the slot, not closed) the check stands down for the slot and resolves
  this finding, asking the open-failures read Findings uses by the job's typed slot subject; once
  the failure leaves Findings the check raises it again if the slot is still not settled.
- `EVENT_ROUND_NOT_SCORED` (#3523, WARNING): a COMPLETED event with a round of a FIELD slot the
  feed neither scored nor called off (`UNDECIDED_FIELD_ROUND_WHERE`: its FIELD Match is not
  COMPLETED or CANCELLED, or it has none; the same predicate `hasUndecidedRounds` asks). Contest
  scoring counts such a round for nobody (#2384), so the admin is told. One per event and Season
  slot, `reason` ROUNDS_NOT_SCORED with the round count in `reasonCount`, raised again each run so
  the count stays current. The check reads only events that ended within their provider league's
  correction window (`correctionWindowOpensAt`, the rule `eventTakesScores` goes by;
  `findCompletedFieldEvents`), so its read stays bounded, and it resolves only the findings of the
  events it read. Any write that decides the last such round through
  `FieldGameRepository.applyResults` resolves it in its own transaction
  (`resolveEventRoundNotScoredIn`): today that is the feed's score or call-off, which the score
  publisher takes only inside the window (`eventTakesScores`). No real-event writer reaches it past
  the window yet: a root admin's round entry (`updateGolfRoundScore`) is test-event only until the
  override of field round results lands (epic #3280). So past the window the finding is cleared
  only by a root admin's waive or resolve. No action yet.
- `FEED_RESULT_NOT_APPLIED` (#3798, #3833, WARNING): a fed result the scores write did not take,
  that differs from the stored one. Three cases:
  - **A match's final refused** (#3833), one per match, keyed by
    `provider_sync_findings.sport_event_round_match_id` (its CHECK allows the column on this kind
    and requires it on `SERIES_GAMES_DO_NOT_FIT`): the head-to-head writer's batch
    (`recordResults`) refused the final, and the finding's `reason` says why, through one
    exhaustive map from the refusal codes the batch can answer (`FedFinalRefusalCode`):
    `RESULT_LOCKED_BY_NEXT_MATCH` (its winner or loser already played a next match with a result
    or scores), `MATCH_SIDES_NOT_SET`, `MATCH_RESULT_INVALID`. No match at its place
    (`GAMES_UNPLACED` owns an unplaced game) and an event that takes no scores now (decided by the
    publisher before the write) raise none. A later batch that writes the match's final, or
    whose final it already holds, resolves it; so does a root admin's entry on that match's Game
    (a side's line, a status), which also resolves the event's own row. A locked result is refused
    to the admin's entry too, so the way out there is a waive: a result overturned after its
    winner played on is not re-run. No action.
  - **A whole batch past the window** (#3798), one per event, no match: the feed sent a result for a
    COMPLETED event past its correction window, every Game of it decided (`eventTakesScores` refused
    the batch), and the result differs from the stored one. The score publisher raises it on the
    refused path only, counting through the event's scoring family (`LiveScoreWriter.differsFromStored`,
    the same per-result comparison its writer skips an unchanged result by: a Game's side score and
    period scores, a golfer's round, a runner's finish; box-score stats are not counted, since a
    pushed box score is taken past the window and raises `STATS_CHANGED_AFTER_SETTLEMENT`). Its
    `reason` is RESULTS_DIFFER_FROM_STORED, with `reasonCount` the number of results that differ,
    written again on each raise. Nothing is written: the root admin decides, and may enter the feed's
    result, which the window does not bound (`eventTakesAdminResults`). That entry (a side's line, a
    Game's status, a golfer's round or a runner's place, through `AdminEntryConsequences.resolveFeedCorrection`)
    resolves it in the entry's unit, since past the window the feed may never send the batch again.
    A later refused batch that agrees with the stored result also resolves it, and one that still
    differs raises it again; a root admin may waive it. No action.
  - **A batch of a championship year that is over** (#4017), one per event, no match: the year is
    closing or settled, so the publisher writes nothing whatever the event's window says, and
    raises it by the same count with `reason` CHAMPIONSHIP_YEAR_CLOSED. It offers Waive alone:
    nothing can apply the result, and a waived one stays waived when the feed sends it again.
    Only results raise it. Every other row a sync leaves for the closed year (a box score, a field
    row, a new game, a Season's team, event or roster player) is a `YEAR_CLOSED` row of the run
    and raises nothing.
- `SEASON_SCHEDULE_NOT_COMPLETE` (#2644, WARNING, one per Season, keyed by
  `provider_sync_findings.sport_league_season_id`, which a CHECK holds to this kind alone): a Season
  not stated complete (`scheduleState` null or INCOMPLETE) whose real slots an event plays have none
  left to start (it has at least one, and none is SCHEDULED; `findSeasonsWithNoSlotToStart`). Its
  all-slots cups wait on the statement. Slots no event plays are not counted, so one cannot hide it.
  Stating the schedule complete resolves it in the same write (`writeScheduleState`, from the admin
  or the feed); a later run resolves any whose Season no longer holds one. No action yet (#3504).
- `SLOT_NOT_PLAYED` (#2644, WARNING): a real Season slot no event plays and no open or live contest
  covers (those are `SLOT_HAS_NO_GAMES`), still SCHEDULED past its fed `endsAt`
  (`findSlotsNoEventPlays`), or undated once its Season's schedule is stated complete
  (`isSeasonScheduleComplete`) and no real slot an event plays is still SCHEDULED or IN_PROGRESS
  (#3505): statuses only, since until then an event may still arrive for it. Nothing moves such a slot, since
  its status follows an event's Matches, so every cup covering it would wait for good. A root admin
  completes or cancels it from its Season (`setSeasonSlotStatus`); the move resolves it in its
  transaction with `SLOT_NOT_SETTLED` (`resolveOpenOfSlotFinish`), and a later run resolves it
  once an event takes the slot. No action yet (#3504).
- `EVENT_LISTED_FOR_FINISHED_SLOT` (#3505, WARNING): the feed lists an event for a Season slot a
  root admin already completed or cancelled, which no event plays. A finished slot is final
  (`takesAnEvent`), so the import makes no event on it, and the provider event is skipped as
  `SLOT_FINISHED` when it would have taken nothing else. Raised by the events sync once per slot
  (keyed by the Season's provider id, the provider event in the value's name), only where the event
  would have been made with the slot free; the sync resolves it once the feed no longer lists an
  event there, and otherwise a root admin waives it. No action.
- `NEXT_SEASON_MISSING` (#3303, WARNING, league-level): every Season of the league that has not ended
  ends within `nextSeasonLeadDays` (one platform setting in the ingestion schedule, default 60;
  Manage › Providers › Sync schedules) and no later Season exists (`isNextSeasonNeeded`, read from
  `findSeasonSpans`). A league with no Season left to end is SEASON_MISSING's alone. It reads nothing from a feed, so a pushed league is held to it the same way.
  Adding the next Season resolves it inside `createNextSeason`'s transaction; a later run also
  resolves it once nothing holds it.

**A league's setup checks (#3303).** `GET /sport-leagues/{id}/setup-checks` (root admin) lists six
checks in one order: switched on, an events provider and its syncs running, current Season known,
slots matched, slots dated, next Season. `sportLeagueSetupChecksOf` (shared domain) judges them.
Before switch-on each is the one function its finding's raiser asks (`hasSwitchOnProvider`, the
switch-on refusal's own rule; `isSeasonMissing`; `slotNeedsDates` on a Season the sync reads;
`isNextSeasonNeeded` at `nextSeasonLeadDays`); slots matched is NOT_CHECKED, since only a sync can
match them, and switch-on offers CHOOSE_SYNC_PROVIDER until it would go. After switch-on each check
is its home kinds' open findings that need action (ERROR or WARNING, as Issues counts them; read by
`findOpenOfLeagueKinds` in two statements), so the checks, Findings and Issues agree. Every kind is
the home of one check at most (`setupCheck` on its `ProviderSyncFindingKindDefinition`); per-event,
per-game and per-participant kinds are no setup check's. Every failing check carries one action
(`SportLeagueSetupAction`), its target (the league, a Season slot or the finding) and how many
things it fails on. After switch-on the finding a check is, and its action, come from its earliest
seen open finding across its kinds, and the action from that finding's kind (the same `setupCheck`
states it beside the check): ADD_SEASON for a missing Season or next Season, SET_SLOT_DATES for a
slot needing dates, and OPEN_FINDING, where the finding's own actions are, for every other kind. A
pushed league and a fed one are judged the same way.

**How precise a start is (#3068).** Each fed Match and Game start carries `scheduledDatePrecision`:
`DATE_TIME` when the adapter read a time of day, `DATE` when the feed sent the day alone (the NBA's
`date` without `datetime`, the NHL's `game_date` without `start_time_utc`). The adapter knows which
field it read; nothing infers it from midnight. The game slate writes it with the kickoff, and the
feed's real time replaces a day the next time it is sent. Starting soon shows a day-only Game as
`START_MISSING`.

**Watching starts (#3067, #3308).** Manage › Findings › Starting soon (`/manage/findings/starting-soon`,
once Manage › Sports › Upcoming starts, whose old link now opens it) shows `listUpcomingStarts` as
one grid, for the next 2 days or, once chosen, the next 7 (`horizon` NEXT_2_DAYS or NEXT_7_DAYS: the
API owns how far each reads, `startWatchWindowOf`): each synced Season slot with its Games under it, highlighted
by the API's `watchState` (red for `NOT_LIVE_AFTER_START` and `START_MISSING`, whose slots
the API sends first (`needsLookNow`); amber within the hour; green live; grey once over), with the API's
counts above it (`stateCounts`). The page
reads when it opens, after the admin's own action and when they come back to the browser tab;
nothing repeats on a timer. Each line's ⋯ offers exactly the API's `actions`: Sync scores and Sync schedule
queue the event's live scores sync and the league's events sync; Enter kickoff writes
`enterGameKickoff` with the note the dialog requires, and a Game whose kickoff a root admin entered
(`kickoffOverrideId`) shows the override's badge, who entered it and why, with Remove my override
behind a confirm that words the API's consequence; Set window and Confirm games open the Structure tab's own slot dialogs; Waive
finding waives the line's start finding with a note; Open event goes to the event's page.

Each resolves on the next run once its slot or Game no longer holds it.

**Changed after completed (#2013).** A COMPLETED Season slot is final. When a slot refresh finds
its Matches no longer complete it (a Match moved back from final, or the feed took back a
tournament's final call), the slot stays COMPLETED and the event gets one
`SLOT_CHANGED_AFTER_COMPLETED` WARNING for a root admin, who corrects it through Re-settle
(`isSlotChangedAfterCompleted` in `packages/shared/domain/slot-status.ts`).

**Result changed after settlement (18.B).** A result changed in a slot that stays COMPLETED is
stored, from the feed or a root admin alike, by its family's writer: a score corrected on a final
Match (24-21 becomes 24-20, `MatchResultService.recordResults`), a golf round's strokes corrected
(`StrokePlayResultService`), or a race's finishing order changed by the stewards
(`RaceResultService`, the admin's order and the feed's sessions). The slot's settled standings stay
as they were, and each writer, before its write, takes the one settled-slot step
(`SettledSlotCorrections.raiseIfSettled`, one slot read): it raises one
`RESULT_CHANGED_AFTER_SETTLEMENT` WARNING naming each COMPLETED slot the change is in, for a root
admin to re-settle. A result saved again unchanged, or changed while its slot is still being
played, raises nothing: that slot settles with the change on its own.

### Webhooks

`POST /api/v1/provider-webhooks/balldontlie` checks the HMAC-SHA256 signature of
`"{ts}.{raw body}"` (5 minute tolerance; bad or missing → 403), drops unsubscribed leagues and
event types with a 200, and hands the rest to `ProviderNotificationService.receive`. It queues
one `SYNC_EVENT_SCORES` per in-progress event the notification is about, 60 seconds out, deduped
on `SYNC_EVENT_SCORES:SYNC:<sportEventId>` so a burst coalesces (the tick's job for the event waits
under the same key). A game notification is
routed by its game id within the provider league the event type names (#2007, #2678): the one
Game whose provider mapping (`sport_event_round_match_game_provider_mappings`) holds that id under
a league mapping of that provider league, and the in-progress event that Game is in. There is no prefix match and no fan-out to a league's other events. An id no Game is
mapped to queues nothing and raises a `GAME_UNKNOWN` finding (WARNING) on each league synced from
the provider league its event type names (`nfl.game.ended`); the sync maps Games as it loads the
event's slate, so the next sync usually closes it. The notification time goes on the Game
(`last_provider_notification_at`); a golf notification, found through the event's provider
mapping, goes on the event's Games in play, today the current round's Game. The job runs the
normal scores sync. **The delivery is a trigger, never a record**: only the notification time is
written.

Subscribed types are the events `GAME_EVENTS_BY_SET` and `GOLF_EVENT_PHASES` name, by each enabled league row's
webhook event set: `game.started`, `game.period_ended` (`game.halftime` for soccer, `GAME_HALVES`)
and `game.ended` for a game league, and the four PGA tournament and round events for
`GOLF_ROUNDS`. A league whose set is `NONE` subscribes to nothing: the vendor publishes no
Formula 1 webhooks (#2045), so its events keep the SCORES interval whatever the provider's other
leagues do, and are never warned quiet for want of a notification.

While the webhook secret is set, polling is only the safety net:

- **Pace.** BALLDONTLIE events poll every `webhookPollMinutes` (15), a golf round every `webhookRoundPollMinutes` (2), both on the Provider row.
- **Start.** A start notification also syncs a linked event still `SCHEDULED` six minutes out,
  after the lifecycle has moved it.
- **Reconcile.** An end notification queues a second sync ten minutes out for late corrections.
- **Quiet alert.** When an event in play hears nothing for longer than its league's
  `quietAfterMinutes` (or 6 hours for a golf round), the sweep logs
  `ingestion.providerNotifications.quiet`, which a CloudWatch alarm forwards.

### Sync findings

`provider_sync_findings` (#1999) is the one list of problems the sync found, shown in root admin at
Manage › Findings (`/manage/findings`, #3308: the root admin's start page and a top menu item) and
counted per league, by severity, in the Sports page's Issues column. `listFindings`
(`GET /api/v1/ingestion/findings`, #3309) sends every source errors first, then warnings, then
information only, and marks each row `needsAction` (a finding OPEN, and an ERROR or a WARNING:
`providerSyncFindingNeedsAction`); `countProviderSyncFindings` counts the same rows for the
Findings menu item. Its sources are these findings, the background jobs that
failed for good and need a root admin (`docs/BACKGROUND-JOBS.md` *Activity*), and the kinds of
system email we failed to send (#4595, `docs/EMAIL-DELIVERY.md`), each a row with its source, a
`rowId` that is only the list's key, a status, and the sport league and event it is about; the count includes those jobs and kinds,
with `withoutSportLeague` for what is about no league. The Open tab lists the rows that need an
action, each with the actions the API offers in its "⋯" menu, and shows the information-only ones
once asked. Each finding names its sport league; its event, Provider row and the feed's raw value
(`provider_value`) are there when its kind has them.

- **One row per kind and subject.** A NULLS NOT DISTINCT unique index on (kind, league, event,
  Provider, value, sync kind) dedupes: a finding seen again counts the sighting and takes the new
  severity. Only `SYNC_FAILED` and `SYNC_ROWS_FAILED` have a sync kind (a
  check constraint says so).
- **Status.** `OPEN`, `RESOLVED` or `WAIVED` (a waive needs a note, a CHECK constraint). A resolved
  finding the sync sees again opens again; a waived one stays waived.
- **Kinds.** `PROVIDER_RATE_LIMITED` (WARNING after 15 minutes of every call rate limited, ERROR
  at the league's quiet threshold, raised per synced league; resolved by the Provider's next
  answer, *Rate limit and retries* above), `UNMAPPED_PARTICIPANT` (WARNING, raised by the live
  scores writer; its action is the Map participant page) and `WEBHOOK_SECRET_MISSING` (ERROR,
  raised per synced league when a worker task starts with the Provider's webhooks on and no
  signing secret; resolved once it is set, and on a league the Provider no longer syncs at the next check, #2070),
  `SEASON_MISSING` (ERROR, *The run* above), `PROVIDER_LEAGUE_UNKNOWN` (ERROR, a mapping's
  provider league code the provider does not read, *The run* above), `SLOT_VALUE_UNMAPPED`
  (INFO, a provider code no slot maps, *Matching games to Season slots* above; it has no action,
  since a mapping is added by migration), `SLOT_NAME_UNMATCHED` (INFO, a tournament name no
  pattern matches; its action is Link to existing) and `SLOT_NAME_AMBIGUOUS` (ERROR, a name that
  matches more than one slot) and `SLOT_SEASON_COMPETITION_MISSING` (ERROR, a matched slot whose competition the
  Season lacks), all three *Tournaments matched by name* above, and `SLOT_OUTSIDE_SEASON` (WARNING),
  `GAMES_UNPLACED` (INFO) and `SLOT_DATES_NEEDED` (WARNING, one per slot, resolved once its window is
  confirmed), all three *Matching by date window* above. Two are checked on an event by each sync that
  could see them, raised as a WARNING when it does and resolved when a later one does not:
  `NO_PROVIDER_PARTICIPANTS` (a completed FIELD run whose provider sent no field) and
  `GAMES_NOT_SYNCED` (the field's follow-up job could not load the games the provider listed).
  `NO_PROVIDER_LIVE_SCORES` (#2094) is a WARNING the provider findings check raises on an event in play whose
  scores no completed run has changed, and whose provider has sent no notification, for its
  provider league's `quietAfterMinutes` (counted from play getting under way, or the later of the
  two), once per quiet window; a poll with no updates inside the window raises nothing, since a
  game between scoring plays is quiet. The next SCORES run that brings updates resolves it. `FIELD_TEAM_WITHOUT_GAME`
  is checked the same way per team, by the field sync of a released rest-of-phase event (*A
  rest-of-phase event's games and field* above). The ledger turns a feed
  run's warning into its finding, so a run carries no warnings of its own; the tier and price
  warnings stay in the follow-up job's result.
- **Failed syncs (#2092).** Every run that ends `FAILED` (its feed threw, its job failed, or an
  earlier try stopped mid-run and the retry marks it interrupted) raises `SYNC_FAILED`, an ERROR on
  its league, event (none for a league's events sync), Provider and sync kind, naming the latest
  run that failed. The next `COMPLETED` run of the same sync resolves it, so a field sync that
  completes leaves the event's failed scores sync open. The ledger checks every feed run's outcome;
  the league events sync checks its own. A findings write that fails is logged
  (`ingestion.syncFinding.checkFailed`), never thrown, since the run's outcome is already written.
  The Sports page's Sync chip lists a league's open `SYNC_FAILED` findings, each opening its run,
  and its health is ERROR while any is open; the Findings chip counts the rest, a `SYNC_FAILED`
  whose run the history has cleared among them.
- **Rows a sync could not use (#4494).** One bad row never fails a feed sync. A row is what a result
  is decided on: a game's score, a golfer with all of their rounds, a race session, a game of the
  field, a competitor of a golf field, a Game's whole box score, a roster's player. Each is checked
  on its own, by the provider's adapter as it is read or by the sync before its write, and one that
  fails is set aside (`FailedSyncRow`) so the rest are written, in the one transaction they always
  were. The run keeps it as a `FAILED` change row with its `failureReason` and what was wrong, and
  its `errorCount` is how many there were. The run ends by the one rule (`endOfItems`): some used and
  some failed is `COMPLETED_WITH_ITEM_ERRORS`, none used is `FAILED`, and a row our own data does not
  match (`NOT_MATCHED`) is no failure. Its job ends as it did; neither is run again for a failed row,
  since the next sync reads it again. The run raises `SYNC_ROWS_FAILED`, an ERROR on the same subject
  as `SYNC_FAILED` with the number of rows, resolved by the next run whose rows all read.
  A failed row is a row missing, never the feed saying a thing is not there, so what a sync reads
  from a row's absence waits: the stored game and its match stay, no other game is taken for its
  re-issue and a draft's pairings are not rebuilt (`provider-game-slate.ts`); a series with the game
  is neither found unfit nor fit (`game-score-writer.ts`); no roster warning is resolved by absence
  (`league-roster-sync.ts`); and the feed's last word on a golf event is not taken while the
  golfer lacks a round it ends on (`lastWordWaitsOn`), so their slot does not complete without them.
  The way out is the feed's corrected row, or a root admin entering the golfer's or the game's result,
  or marking a golfer who was cut or withdrew so on the field: what is stored is what is asked, whoever
  sent it.
- **A list of games with one that could not be read (#4602).** A vendor's games list is read row by
  row: a game that does not read is an `UnreadGame`, its `FAILED` row with the provider's id and the
  two teams where those read, beside the games that did (`unreadGames` on an event's detail and on
  its game scores; a World Cup team that does not read is a failed row, and its matches are unread).
  A Game already stored is found by its provider id, so it is dated and scored whatever happened to
  its neighbour. What only the whole list can say waits, and `short-game-list.ts` is the one place
  that says what does: no stored id is re-issued, no match dropped, no pairing rebuilt, no team
  withdrawn or reported as left without a game, and no `GAMES_UNPLACED` resolved. A series' games are
  numbered from all of them, so while an unread game may be of a series its new games are each a
  `FAILED` row with the reason `SERIES_NOT_WHOLE` and its Games keep the numbers they have; an unread
  game that is a stored Game holds up its own series alone, and one that names neither a stored Game
  nor both teams holds up every series in the list. A list in which no game reads is a failed read.
- **A Season's lists with a row that could not be read (#4602).** The events sync's three reads, a
  Season's slate (`getUpcomingEvents`), its league's teams, drivers or golfers
  (`getLeagueParticipants`) and a week's regular-season games (`getRegularSeasonGames`), each answer
  what read beside what did not. Every row that did not read is a `FAILED` row of the run, kept once
  however many of the run's reads met it, and the run ends Completed with item errors; a list in
  which no row reads is a failed read, so its Season is a failed Season. A tour's event that did not
  read is set aside alone, a race weekend with the session of its own that did not (its rounds are
  its sessions). A slate's unread game names the place its row still gives, or none, and the slot it
  may be of waits (`slotWaitsOnUnread`): that slot takes no dates and confirms no window, and its
  event is not made (skipped as `GAMES_NOT_READ`) until the slate reads whole, while an event
  already made keeps its dates. An unread game that names no place holds up every slot of the
  Season, as it may be any one's. Nothing is concluded from what such a slate lacks: no covered event
  is raised as unlisted, no finding of the Season's games, names or dates is resolved, and no played week is cancelled.
  An unread team leaves out only what needs the whole list: no conference is said to have no
  teams, nor the Season's teams to be unsourced. A Season with no team rows yet takes its first ones
  from its regular season only when every team and game read, since a started Season with rows is
  not read so again; until then the next run reads it again. A Season's first game is not taken from a week with
  an unread game, which may be the first; that read waits for the next run.
- **Unknown conferences (#2052).** A field sync's team in a conference code the league's mapping
  has no row for gets no Season conference row and raises `CONFERENCE_UNMAPPED`; one in a division
  code its conference has no row for is written with its conference alone and raises
  `DIVISION_UNMAPPED`. Both are WARNINGs on the league, Provider and code, one per code. Conferences
  and divisions are definitions added by migration (inclusion only, as positions are), so the fix
  is a migration, then Resolve.
- **Formats not scored (#2430).** A feed that names how an event is decided (BALLDONTLIE's PGA
  `format_type`, read as `CompetitionFormat`) has it checked against the formats its league's
  selected provider mapping scores (`sport_league_provider_mapping_scored_formats`, inclusion only,
  added by migration). An event of a format with no row is never made, and raises
  `EVENT_FORMAT_NOT_SCORED` (INFO) on the league, Provider and the provider's event id; one already
  made whose feed now names such a format raises it as an ERROR, keeps the new format, and is held
  at release by the `FORMAT_SCORED` ready check. It resolves once the feed no longer sends the
  event with an unscored format. A feed that names no format is judged on none.
- **Round counts that do not fit (#3653).** An event plays the rounds its feed states (a field's,
  or a head-to-head draw's in one slot), and one across several head-to-head slots a round in
  each. A feed that states another count for such an event makes no event (skip reason
  `ROUND_COUNT_MISMATCH`); a feed that states more rounds for an event in one slot that has not
  started has them added there, numbered on from its last, and its locks worked out again; a count
  below the rounds it holds, or a new count once it has started, changes nothing. Each mismatch
  raises `EVENT_ROUNDS_MISMATCH` (WARNING) on the league, Provider and the provider's event id, and
  on our event where one was made, with the count stated in `reasonCount`. It resolves on the sync
  that finds the counts agreeing or the rounds added, or with a full run that no longer sends the
  event. The count is set against the event's rounds not called off (#3679): a shortened event
  keeps every round, and since a count does not say which round was lost, the sync calls none off.
  The feed names the round (and the sync cancels its Game, #3359), or a root admin cancels its
  Games through the Game status entry; then the counts agree and the next sync resolves the
  warning. A called-off round counts for nobody (#3529).
- **Covered events the feed drops (#2431).** After each Season's import, the events sync compares
  the Season's events that hold an id at the league's selected provider mapping and that an OPEN
  or ACTIVE contest covers (test events, completed and cancelled ones left out) with the ids the
  feed lists. Each one the feed no longer lists before it starts raises `COVERED_EVENT_UNLISTED`
  (ERROR) on the league, Provider, event and provider's id, for root admins only: no commissioner
  or member is emailed or told, until the logic and the provider are proven. The Season's others
  resolve on every run: listed again, no longer covered, completed or cancelled. No sync resolves
  one once its event has started (nothing moves a dropped event on): a root admin cancels the event
  or waives the finding. A listing with no event at all for the Season (a vendor outage answering
  `data: []`) raises one Season-level finding instead, with no event and the Season's provider id,
  so the alarm pages once; it resolves once the feed lists events again. A Season slate's events hold no id of their own
  (#2338), so a slot game league's missing games are `SLOT_HAS_NO_GAMES`'s instead. The finding
  offers no fix of its own: the provider is the source of truth (domain-model-concepts §4 *Not in the model*), and any one-off
  recovery is a separately scoped ticket.
- **Alert.** An ERROR that opens logs `ingestion.syncFinding.errorOpened`; a CloudWatch metric
  filter and alarm (`infrastructure/terraform/monitoring.tf`) send it to the alerts topic.
- **Retention.** The nightly cleanup deletes RESOLVED findings 90 days after they were resolved,
  never an OPEN or WAIVED one: deleting a waiver would let the finding open again.

The actions a finding offers come from the API (`actions` on each finding); the web app draws them.

## 5. Scores sync

```mermaid
sequenceDiagram
  participant S as EventFeedSync.fetchEventScores
  participant A as BalldontlieAdapter.getLiveScores
  participant P as publishLiveScoreUpdate
  participant F as Scoring family writer
  S->>A: getLiveScores(externalId), with no unit of work open
  A->>A: route to the reader of the league the feed scope names
  A-->>S: LiveScoreResult {GOLF | GAME | RACE}
  Note over S,P: the job's one unit of work starts here (#3005)
  S->>P: onLiveScores(result, { sportEventId, providerId })
  P->>P: Zod-validate; read the job's event by our id; skip unless SCHEDULED or IN_PROGRESS
  P->>F: the event's scoring family's writer, if it accepts the category
  F-->>P: rows + the event's new results version, one transaction
```

The scores job fetches, then writes (`docs/BACKGROUND-JOBS.md` *Running*): the scores, what they
derive, their findings and the run's COMPLETED record commit together with the job's outcome, or
none do, and the run is then marked FAILED for the next try.

The family is the event's sport league's (`scoringFamilyForEvent`).

| Category | Writer | Writes |
|---|---|---|
| `GOLF` | `StrokePlayResultService` | Each round as the golfer's side result in the round's FIELD Game, and the standings with their totals and ranks, in one write. A tick that changes nothing writes nothing. Stroke play only. |
| `RACE` | `RaceResultService.persistSessionUpdatesForSportEvent` | Each session the event plays as a Round (*Sessions* below) as its FIELD Game, each runner a side with its place or how it went out (`FINISHED`, `DID_NOT_FINISH`, `DID_NOT_START`); the Game is `COMPLETED` once the provider marks the session final. The standings follow the race's finishing order. A session the event has no Round for, a runner with no mapping or not on the field, and a session that has not changed are skipped. Finish position (racing) only (#2045). |
| `GAME` | `writeGameScores` | `sport_event_round_match_games`: maps each provider game id to its Game and keeps the Game's status; `sport_event_round_match_game_side_results`: each side's score in that Game and where it played; `sport_event_round_match_game_side_result_period_scores`: each side's points in each period the feed says is over (*Periods* below); `sport_event_round_matches` and `sport_event_round_match_sides`: a match's status and each side's outcome, written for a final of a single game or a series through `MatchResultService.recordResults`. Postponed games are marked `POSTPONED`. |

**Games** (#2007). Every match has its Games: a single game has Game 1, and a best-of series is
one match whose Games are numbered in the order they start. A provider's game id lives on the
Game's provider mapping, never on the match. The mapping is kept under its league's mapping of the
provider (`sport_league_provider_mapping_id`), and an id is unique only within that mapping
(#2678): two leagues of one provider may each hold the same game id, and a scores sync reads only
the ids of its own event's league. A provider switch within one provider copies each Game's id to
the new mapping.

**Sides** (#2046). A match has two numbered sides. The sync that creates a match puts the
provider's away team on side 1 and its home team on side 2, and a side keeps its team from then
on: a provider listing the two teams the other way round later changes only where each side
plays that Game (`home_away` on the Game's side result), which is how a series' home court
alternates. Each Game holds each side's score and its periods as each period's own points (a
shoot-out is one `SHOOTOUT` period, never part of the score); the match's score is read from its
Games, never stored on the match.

**Periods** (#2476). A game update carries `periodScores`: each period of play and overtime the
feed says is over, with both teams' points, read the same way for every league from its own
fields (the NFL's and college football's quarters, a men's college basketball game's halves, a
women's quarters), for the games squares are played on by the owner's decision
(`docs/CONTEST-TEMPLATE-GUIDELINES.md`, *Squares*): the NFL's playoffs, college football's playoff,
bowls and title games, and the March Madness finals. No other slot is squares eligible, and no
other league's periods are read. An endpoint that names the period in play (NCAA
football, the NCAA tournaments' `/games`) sends each period once the next one starts; one that
does not (the NFL's) sends them only at `FINAL`. The NCAA tournaments read the bracket for the games
and `/ncaab/v1/games` or `/ncaaw/v1/games` (yesterday to tomorrow, by date) for the periods,
joined on the vendor's game id. The writer stores them with the Game's score in the same write,
and writes nothing when they have not changed. At `FINAL` they must fit the Game: as many periods
of play as its slot's period count, and each side's periods adding up to its score. When they do
not, the Game's periods are cleared (so a squares pool waits rather than settles on bad numbers)
and `PERIOD_SCORES_DISAGREE` (WARNING, on the event and the provider's game id) is raised; the
first sync whose periods fit writes them and resolves it. A root admin's score at the end of a
period on a synced Game (the period-score route, with a note, for a game whose feed sends its
quarters only at the final whistle or sent them wrong) is an override of each side's periods it
changes (see *A root admin's override of a fed value* below): a fill where the feed had sent that
side none, which the feed's first periods for the side replace, and a correction where it had,
which the sync leaves standing, that side left out of its write, until the feed's whole set for the
side agrees or the admin removes it. An unfit final set never clears a side a correction stands on:
it is recorded as the feed value held against the correction, and `PERIOD_SCORES_DISAGREE` is still
raised. A side's final score is its own fact (`GAME_SIDE_SCORE`, #3284), decided the same way
below, so a corrected final stands beside the feed's periods and is never worked out from them. A golfer's round is one fact (`STROKE_PLAY_ROUND`, #3284) on the round's FIELD Game side result: the golf score sync reads the standing round overrides once per write, keeps a corrected round while the feed differs (raising `FEED_DISAGREES_WITH_OVERRIDE`), writes the feed's round over a fill and closes it, and closes a correction the feed agrees with. A root admin enters a round through `updateGolfRoundScore` (one golfer's round, a note on a synced event). A runner's race result is one fact the same way (`RACE_RESULT`, #3284), its status and place together on the session's FIELD Game side result: the race score sync reads the standing result overrides once per write under the event's lock, leaves a corrected runner out of its write (its stored result is what the event's standing ranks), raises `FEED_DISAGREES_WITH_OVERRIDE` while the feed differs, and closes a correction the feed agrees with; a root admin enters one runner through `enterEventRaceResult`. A player's box score stat is one fact too (`GAME_PLAYER_STAT`, #3284) on its stat row (`sport_event_round_match_game_player_stats`, one per Game, player and stat): the box score writer reads the event's standing stat overrides once per write, under the event's lock, and decides each held row by `decideAutoWrite`, so a corrected stat stays while the player's other stats follow the feed; a row any override has named is written in place, never deleted, and emptied where the write no longer sends its stat. A stat is not stated with no row or with an emptied row, alike to every reader (`statedStatsOf` / `STATED_STAT`). A root admin enters a list of a player's stats in one Game with one note through `enterEventGamePlayerStats`; a removed fill empties the stat and keeps its row with the closed override as history, and the feed's later value lands in the same row; a removed correction writes the feed's value it held out, or the box score sync's next write brings it. A decided Game whose periods change queues its Game's settling again, so a squares pool
still waiting for its periods settles then, and raises `RESULT_CHANGED_AFTER_SETTLEMENT` when its
slot has already completed (a root admin re-settles it).

### A root admin's override of a fed value (#3281)

The rule is `rules/domain-model-conventions-rules.md` §17 *A fed value and an admin's override* and
ADR 0016. An `AdminOverride` row records that a root admin entered a fact the feed also writes: its
`fact`, its subject (a Game for `GAME_KICKOFF`; a Game's side result for `GAME_PERIOD_SCORES`, the
side's whole set of periods, for `GAME_SIDE_SCORE`, the side's final score with its shoot-out kicks, and for `STROKE_PLAY_ROUND`, a golfer's round of stroke play (strokes, to par, holes thru and status together), #3284, and for `RACE_RESULT`, a runner's race result (status and place together), #3284; a player's stat row in a Game for `GAME_PLAYER_STAT`, #3284; an Event Field row for its ranking, seed, odds and status, #3286), its `kind` (`FILL` where the feed had stated nothing, `CORRECTION`
where it had), who and why. The value itself stays in the fact's own column, written by the fact's
own writer. Each fact has one row in the policy table (`modules/admin-overrides/fact-policies.ts`):
a kickoff takes a fill only, a side's periods and a side's final score each take a fill or a
correction. A root admin enters a side's periods and final together as the side's line
(`saveGameSideLine`, `PUT /events/:eventId/games/:gameId/sides/:sideNumber/line`): one request, one
note, one override per value sent; a value the side already holds refuses the whole line (409
`ADMIN_OVERRIDE_SAME_AS_FEED`). The score sync decides each side's final of every Game under way or
final against its standing override, in the same one read of the batch's overrides as the periods; a
decided single game's result is then the winner the side scores that stand name. A series is
counted from its Games by one function (`seriesStandingOf`): the score sync counts it from the Games
its batch leaves, and a root admin's corrected final on a series Game counts it again in the same
write, so a correction that decides a series, or turns its winner, writes that result at once. It
counts by the slot's series format (#3839): a best-of series by Games won, a tie over legs
(`AGGREGATE`) by goals over its legs once every leg is final, a level aggregate by the last leg's
shoot-out, which the sync keeps on that leg whatever the leg's own score.
Where the Games, as the feed states them, do not fit a series (more decided games than it can
have, whether it is in play or decided, a decided series they leave with no winner, or a tie with
a leg cancelled), the series keeps what it has and `SERIES_GAMES_DO_NOT_FIT` (WARNING) is raised on
the event and our series match, with the Games that count toward it as its count (won, or a tie's
legs played); the finding reads the series' length and format from the match. Only a score sync that counts that match's Games and finds them fitting again
resolves it (#3656).

Every automatic write of such a fact asks one function, `decideAutoWrite`
(`modules/admin-overrides/decide-auto-write.ts`), with the standing override, the stored value and
the feed's:

| Standing override | The feed sends | The sync |
|---|---|---|
| none | anything | writes it |
| FILL | nothing, or less than a full value | leaves the entry (`HELD`) |
| FILL | a full value equal to the entry | closes the override `FEED_STATED`, no finding (`ENTRY_AGREED`) |
| FILL | a full value that differs | writes the feed's, closes the override with the value it held, raises `ADMIN_FILL_REPLACED` (`ENTRY_REPLACED`) |
| CORRECTION | a value that differs | leaves the entry, records the feed's value on the override the first time it is seen (`heldFeedValue`), raises `FEED_DISAGREES_WITH_OVERRIDE` (`HELD`) |
| CORRECTION, kept over that same feed value | that value again | leaves the entry, raises nothing |
| CORRECTION | the entry's own value | closes the override `FEED_AGREED`, resolves its finding (`ENTRY_AGREED`) |

For a side's final "a full value" is any score. For a side's periods "a full value" is any period at all, so a fill of one quarter is replaced by
the feed's first quarter for that side. The override's own moves are written in the same
transaction as the fact (`applyAdminOverrideSyncEffects`). The score sync's decisions on a side's
periods are change rows of its run (`HELD`, `ENTRY_AGREED`, `ENTRY_REPLACED`); the game slate
writes no change rows, so its kickoff decisions show as the override's own moves and its finding.
After an admin removes their override the feed's next write is a plain `UPDATED`.

A root admin's entry asks `decideAdminEntry`: the value the Game already has is refused (409
`ADMIN_OVERRIDE_SAME_AS_FEED`), an entry over a standing override supersedes it, and a note is
required (the kickoff body always; the period body on a synced event, 422
`ADMIN_OVERRIDE_NOTE_REQUIRED`).

The two finding kinds name their override (`adminOverride` on the finding) and offer only its
actions, each a route under `/api/v1/admin-overrides/:overrideId` (root admin only):

- `getAdminOverride` answers the override, what its fact holds now, the feed value held against
  it, which periods differ, and one consequence per action it offers now. A confirm words that
  consequence; the action answers the same one, computed by the same function.
- **Remove my override** (`removeAdminOverride`). A fill's value is cleared and the feed's next run
  writes whatever it states. A correction's value stays until the feed's sync, queued by the
  removal as Sync now queues it, writes the feed's; where Sync now is refused (409
  `EVENT_NOT_LINKED` and its other refusals) the removal is refused whole.
- **Keep mine** (`keepAdminOverride`, with a note): the held feed value is recorded as decided
  against (`keptAgainstFeedValue`), the override becomes `KEPT_OVER_FEED` and its finding resolves.
  A different feed value later opens the finding again.
- **Put my value back** (`putBackAdminOverrideValue`, with a note), after a fill was replaced: the
  value the fill held is written over the feed's as a new correction. Offered only for a fact that
  takes corrections, so never for a kickoff.
- **Acknowledge** (`acknowledgeAdminOverrideReplaced`): the `ADMIN_FILL_REPLACED` finding resolves
  and the feed's value stays.

**One row of overrides (#3284 slices 7+8).** The overrides of one of our rows (a Game side's
periods and final, a Game's kickoff, a field row's facts, a Season's, a participant's) are read and
acted on as one row, the same for every kind of row: the row is the subject its facts' overrides
hang on (`ADMIN_OVERRIDE_FACT_SUBJECTS`). `getAdminOverrideSubjectRow`
(`GET /api/v1/admin-overrides/subjects/:subject/:subjectId`) answers each override of the row
that offers something now, as `getAdminOverride` has it with its open finding, and for Remove and
Keep the ids each takes together. `removeAdminOverrideSubjectRow` and `keepAdminOverrideSubjectRow`
send those ids back and act on all of them or none: under the row's scope lock the set is worked out
again, and a set that changed since the read (the feed came to agree with one, another admin acted)
is 409 `ADMIN_OVERRIDE_ROW_CHANGED` with nothing changed. Each value is removed or kept as the single
action does it, by the same code; the row queues one Sync now per event and one automatic Re-settle
per settled slot. `listStandingAdminOverrides` answers one row per subject, and `listFindings` shows
the findings about one row's overrides as one `ADMIN_OVERRIDE_ROW` row, which
`countProviderSyncFindings` counts once: both group with `groupFindingsIntoRows`.

An action the override does not offer now is 409 `ADMIN_OVERRIDE_ACTION_NOT_OFFERED`. A period
change on a Game whose slot has already settled raises `RESULT_CHANGED_AFTER_SETTLEMENT` as any
other correction does, and the consequence says so (`resettles`).

**An Event Field row's facts (#3286).** A field row's ranking, seed and odds to win
(`FIELD_ROW_RANKING`, `FIELD_ROW_SEED`, `FIELD_ROW_ODDS_TO_WIN`) take a fill only, and its status
(`FIELD_ROW_STATUS`) a fill or a correction; all four are keyed by the field row
(`sportEventParticipantId`), and any stated value is a full one. The field sync reads the standing
overrides of the rows it can reach once per write and decides each value with `decideAutoWrite`
(`ingestion/persistence/field-row-overrides.ts`): it writes only the values that change, so a
value the feed does not state is left as it is, never copied back from the stored row. A draft's
team whose game left its slots is withdrawn unless a status correction holds it, which records the
withdrawal on the override and raises `FEED_DISAGREES_WITH_OVERRIDE`. The decisions are change
rows of the field run, and the override's moves are written with the field
(`applyAdminOverrideSyncEffects`).

A root admin enters these through the field's existing routes: the grid save
(`updateEventParticipants`) for ranking, seed and odds, and the row's status move
(`setEventParticipantStatus`) for status. On a synced event each changed value is an entry with
the admin's note (422 `ADMIN_OVERRIDE_NOTE_REQUIRED` without one, and 422
`ADMIN_OVERRIDE_NOTE_UNUSED` for a note on a save that records no override): a ranking, seed or odds the
feed states is refused (409 `FIELD_ROW_VALUE_FROM_FEED`), a value is cleared only by removing its
override (422 `ADMIN_OVERRIDE_REMOVE_TO_CLEAR`), and a status move is a correction of the fed
status. A test event's own writes need no note and open no override. A player row's status follows
its team's row and is not entered (404 `EVENT_PARTICIPANT_NOT_FOUND`). Removing a status correction
queues the event's field sync; removing a fill clears the value.

**An event standing's place (#3284).** The place a feed states for a golfer on an event's
leaderboard (`FIELD_ROW_PLACE`: the position and its display position, "T2") takes a correction
only, keyed by the field row (`sportEventParticipantId`), with no column of its own: it is the
standing's `position` and `displayPosition`. Only a place the feed states can be corrected. Whether
an event's places are fed is one fact of its scoring family,
`ScoringFamilyDefinition.feedStatesPlace`: a stroke-play event's are; a race's and a head-to-head
event's are worked out from their results and are never entered (422 `EVENT_PLACE_WORKED_OUT`;
correct the result instead). The offer, the entry and the standings writer all read it. A root admin
reads the place and whether it can be entered with `getEventParticipantPlace` and enters one with
`enterEventParticipantPlace` (`PUT /events/:eventId/participants/:sportEventParticipantId/place`,
with a note): a golfer with no standing yet is refused (409 `EVENT_PLACE_NO_STANDING`), and the
place they hold already is 409 `ADMIN_OVERRIDE_SAME_AS_FEED`. Every write of the event's standings
keeps a held place; only a place the score sync states for that golfer is decided against the
correction with `decideAutoWrite`, so a feed that agrees closes it `FEED_AGREED`, one that differs
keeps it and raises `FEED_DISAGREES_WITH_OVERRIDE`, and a place worked out from to-par never meets
it. Removing the correction queues the scores sync, or past the sync window writes the place the
feed stated.

**A Season's stated schedule (#2644).** Whether a Season's schedule is complete
(`SportLeagueSeason.scheduleState`, `SEASON_SCHEDULE_STATE`) is a fact of the Season itself: its
override is keyed by the Season (`sportLeagueSeasonId`, subject `SEASON`), the first subject with
no event, so its `where` names the league and Season and an action on it queues no event sync. The
fact is a fill only, and its lock is the Season's row (the EVENTS sync's scope for a Season fact).
No licensed feed states it, so the BALLDONTLIE adapter has no `getSeasonScheduleState`, and a root
admin states it complete through `setSportLeagueSeasonScheduleState`; removing that fill clears it.
The push provider's EVENTS document may state it (`scheduleState`): the league events sync reads it
beside the Season's events (`ProviderSeasonScheduleReader.readSeasonScheduleState`) and writes it
after the Season's events through its owner (`SeasonScheduleStateService.fromFeed`), decided by
`decideAutoWrite` against a standing fill under the Season's lock, in a unit of work of its own. A
document that does not say changes nothing; one that agrees closes the fill; one that differs
replaces it and raises `ADMIN_FILL_REPLACED` (naming no event), and the run's change rows show the
override it met. An all-slots cup crowns only once its Season's schedule is complete.

**A Season slot's entered start (#3498).** A slot's start (`startsAt`, `SEASON_SLOT_START`) has one
order of sources: its placed Games' kickoffs where a Game has one (`SeasonSlotDatesService`), else
the feed's start for it (the league events sync), with a root admin's fill standing in for the
fed start. The override is keyed by the slot (`seasonSlotId`, subject `SEASON_SLOT`, in no event),
and its lock is its Season's row, the events sync's scope. A root admin enters it through
`enterSeasonSlotStart` after `previewSeasonSlotStart` states what it does (the contests on the
slot's event and when the slot then locks). The entry takes the Season's lock and then the slot's
event's, which every writer of its Games holds, and is refused once a Game is placed (that Game's
kickoff is entered instead). It works out that slot's own lock and tiebreaker game again, and no
other slot's (`EventDerivations.afterSlotStartEntered`). Both feed writers decide by one rule (`fedSlotStarts`, by
`decideAutoWrite`): a timed start closes the fill (flagged `ADMIN_FILL_REPLACED` where it differs),
and a day only keeps it, the slot keeping the entered start with an end no earlier
(`playKeepingFilledStart`). A placed Game's timed kickoff counts as the feed's timed start. A Game
placed with no kickoff (a tournament's first results) leaves the fill standing. The events sync
reads the fills under the Season's lock in its unit of work, and the slot-dates write reads them
unlocked (the event's lock is held there, and the entry is refused while a Game is placed).
Removing the fill clears the start; the next events sync writes what the feed states. Deleting the
league removes the slots' overrides first, as a named step.

**A participant's own facts (#3285).** A participant's name (`PARTICIPANT_NAME`, one value of its
name with its first and last names), its nationality (`PARTICIPANT_NATIONALITY`) and its status
(`PARTICIPANT_STATUS`, `SportLeagueParticipant.status`, not a field row's) take a correction only; each is
keyed by the participant (`participantId`, subject `PARTICIPANT`), so its `where` names the league
and the participant and no event. Three syncs write them, each at its own scope: the field sync
(an event's field), the events sync (a Season's teams, `persistSeasonTeams`) and the roster sync
(the league's players). Nothing is common to those scopes but the participants' rows, so each
writer locks the existing participants it is about to write, in one statement in id order
(`RowLocks.participantsForOverrides`), reads their standing overrides and their values under that
lock (`participants/participant-fact-overrides.ts`), decides each with `decideAutoWrite`, and
writes, all in its unit of work; a new participant has nothing to lock. A value the feed does not
state this run (a nationality it leaves out, a status it does not send) changes nothing. The
roster states a player's name alone, so the name it is decided with keeps the first and last
names the row holds. The league's row is not taken: a Clutch Card's create and a profile edit
hold it, and a feed's write of the league's participants never waits on them.

A root admin enters these through the participant's own edit (`updateParticipant`, with a
`note`, 422 `ADMIN_OVERRIDE_NOTE_REQUIRED` without one, and 422 `ADMIN_OVERRIDE_NOTE_UNUSED` for a
note that no override would keep): each changed value is a correction of the
fed value, under the participant's row lock, and an edit that changes nothing is 409
`ADMIN_OVERRIDE_SAME_AS_FEED`. A participant no feed writes (added by hand, with no provider
mapping: `participantAddedByOf`, the League page's `addedBy`) takes them as a plain write, with no
note and no override, which nothing could ever close. Short name and ranking stay plain edits. No sync can be queued for
a participant, so removing a correction writes the feed's value it held at once, where it holds
one; otherwise the value is left to the feed's next write of the participant, offered only while
a sync that writes participants is selected for the league.

**An event's own name and venue (#3285).** An event's name (`EVENT_NAME`) and venue
(`EVENT_VENUE`) are keyed by the event (`sportEventId`, subject `EVENT`), whose `where` names its
league, and locked by the event's row, the events sync's scope for them. Who sets the name is one
answer, `eventNameSourceOf` (`shared/domain/event-name.ts`), read from the event's competition and
slot (`SportEventRepository.findNameShape`): the feed for a tournament whose competition has no
proper name and a slot that is neither named nor a week; the competition (a `ONE_EVENT`
competition's proper name) or the slot definition (a bowl's proper name, or a nameless week's,
worded when read) otherwise; the root admin for a test event. The same answer decides what the
events sync writes, what the event read offers (`nameSetBy`), and what the edit takes: a name the
feed does not set is refused with 422 `EVENT_NAME_SET_BY_COMPETITION` or
`EVENT_NAME_SET_BY_SLOT_DEFINITION`, to be changed where it is set, and the sync never compares a
name the model gives with an override. A venue is fed on every event, and an event the feed gives
none takes a fill. An event's location (`EVENT_LOCATION`, #3710) is the same as its venue: one
string each adapter maps from its feed (a town, region and country joined by the adapter, never
by the sync), written when the event is created and kept current; a fill where the feed sends
none, which the feed's first location replaces; a correction where it differs. A feed that states
no location writes nothing and raises no finding. Provider documents state it in `location`, and
the committed test-data sets keep the locations they carry.

The events sync (`keepProviderEventsCurrent`) writes each listed event in its own unit of work: it
takes the event's lock, reads the overrides standing on its name and venue under it, decides each
fed value with `decideAutoWrite`, writes them through the event's one writer of these two facts
(`EventFactEntries.writeFacts`, `SportEventRepository.writeFacts`) with the override effects,
raises the override flags and settles the findings of the overrides it closed; its dates go on
through the event update as before. An event the feed changed nothing on is still decided where an
override stands on it, so a feed that comes to agree closes it. A root admin enters them through
the event edit (`updateEvent` with a `note`, 422 `ADMIN_OVERRIDE_NOTE_REQUIRED` without one, and 422
`ADMIN_OVERRIDE_NOTE_UNUSED` for a note on an edit that records no override; a
value sent as it stands is not entered; a cleared venue is 422 `ADMIN_OVERRIDE_REMOVE_TO_CLEAR`);
a test event's are a plain write with no note and no override. Removing a correction writes the
feed's value it held at once, where it holds one; otherwise it queues the league's events sync
of the event's Season (the usual job and dedupe key), offered while the league's events provider
has an id for that Season. Deleting an event deletes its overrides first. A name or venue change
is not a result, so it keeps the event's results version.

**GAME mapping.** A game id no Game holds is mapped to Game *n* of the one open match between its
two teams, *n* being the game's number in its series (1 for a single game); a series Game the
match does not have yet is created. Two candidate matches map nothing until a later sync
(`liveScore.game.ambiguous`). A series' result is recorded once a side has won more than half of
its stored Games, never at Game 1. Two cases raise a WARNING finding and keep going:

- `GAME_ID_REISSUED`: the provider sends a new id for a game a Game already holds (same teams and
  game number); the mapping moves to the new id.
- `GAME_MOVED`: a mapped id turns up in another event's slate (a game moved to another week). The
  old Game is kept, with whatever points at it, and marked moved; the target event's Game takes
  the mapping. Voiding the picks on the old Game is #2016's.
**The feed is the only writer** (#2074): a
provider final overwrites whatever the match holds, a result written by hand before included,
and so the API carries no result source on a match (#2184); nothing stores one. A level knockout game takes its winner from the shoot-out wherever its slot's games
cannot end level.

**Status** is never set by a sync. It bubbles up from the feed's scores (#2013): a Match's
status moves its Season slot, and the slots move the event, `SCHEDULED → IN_PROGRESS →
COMPLETED`; settlement and emails follow as jobs. So a score is accepted for an event still
`SCHEDULED` as well as one `IN_PROGRESS`: the feed's first score is what starts it. A draft that
plays only rounds of games (every slot a week of games or a group matchday, `eventPlaysOnlyRoundsOfGames`)
takes them too (#3278): its pairings are the feed's own games, so its slots follow its Games while
the event stays a draft. Scores for any other draft, and for a finished event past its correction
window, are skipped (`liveScore.publish.eventNotInProgress`); the feed's result write
(`MatchResultService.recordResults`) asks the same rule. An admin's result on a draft is still refused.
`EventLifecycleScheduler` (every 5 minutes) only takes contests live at their cutoffs on the
clock, and moves an event covering no slot on its start and end dates.

## 6. Per league

All files are under `packages/core-api/src/modules/ingestion/adapters/balldontlie/`. Each league
has a vendored OpenAPI document and fixtures under `tests/fixtures/balldontlie/`. The adapter
keeps only the vendor's league code mapped to the reader for its endpoints; which leagues it
reads, their sport and their name are the Provider's league rows (#1997). An event's details and
scores go to the enabled league its feed scope names; an event with no scope, or under a league
that is not enabled, reads nothing (#2182).

| League | Vendor code | External id | Participants | Category | Files |
|---|---|---|---|---|---|
| PGA TOUR | `pga` | vendor tournament id | bare player id | `GOLF` | `pga-*` |
| NFL | `nfl` | `<season>` (regular season and postseason, each event read by its slots' codes) | raw team id | `GAME` | `nfl-*` |
| College Football Playoff | `ncaaf` | `<season>` (the season's slate, games placed by date window) | raw team id | `GAME` | `ncaaf-*` |
| NCAA men / women | `ncaab` / `ncaaw` | `<season>` (the tournament's slate, and the conference tournaments' games placed by date window) | raw team id | `GAME` | `ncaa-tournament-*` |
| NBA / NHL / MLB / WNBA playoffs | `nba` / `nhl` / `mlb` / `wnba` | `<season>` (the postseason's slate, series placed by bracket seat) | raw team id | `GAME`, as series | `<league>-*`, `series-playoffs*.ts` |
| Premier League | `epl` | `<season>` (matchweeks by slot code) | raw team id | `GAME` (draws allowed) | `epl-*`, `soccer-contract.ts` |
| FIFA World Cup | `worldcup` | `<season>` (the edition, read by its slots' codes) | raw team id | `GAME` with shoot-outs | `fifa-world-cup-*` |
| Formula 1 | `f1` | vendor event id | raw driver id | `RACE` | `f1-*` |

A participant id is the provider's raw feed id, never prefixed (#2040). The same raw id can name a
team in two leagues, or a team and a player in one: the participant's provider mapping tells them
apart, since it is unique on (provider, feed id, sport league, participant type), and its provider
is a `Provider` row. Sync runs and sync jobs name their `Provider` row too, and a run's event is a
link to the `SportEvent` it synced.

League notes that are not obvious from the code:

- **CFP by date window.** College games carry no playoff marker, so the reader sends each
  season's games (`seasons[]`) as plays with no code, and the CFP's four rounds are placed by
  their Season slots' date windows (*Matching by date window* above). Live scores read
  yesterday, today and tomorrow (`dates[]`). A conference title game can pair two playoff teams,
  so no window covers title weekend. If the feed ever gains a playoff marker, it wins: map the
  rounds by `SEASON_PLACE` instead.
- **Series playoffs** hand every postseason game over each sync, because the writer counts
  wins from the batch. Readers keep games by the vendor's `postseason` flag for the asked
  season, so every normalizer must read it.
- **Series rounds come from the bracket** (#2182). The feeds name no round, so a series is sent
  as a play marked the postseason with no round (`seasonPlace(POSTSEASON)`, the feed's own mark)
  and its two teams. The events sync gives it the code of the Season slot whose bracket match its
  teams hold (`placePlaysByBracket`, read by `BracketSeatService.matchHolders`): a first-round match
  by its two seats, a later one by its stored sides once the winners advance. A series no match
  holds yet stays unplaced and is placed on a later sync; no round is counted from the games, and
  it is never dated into a regular-season calendar week, even when the playoffs start in the last
  one, as the NHL's and WNBA's 2025 playoffs did (#3214). Until a root admin sets a league's seats (keyed in, pasted, or loaded from a provider that sends seeds), its postseason
  event is not made. The slate finds a series' match by its two teams, with no round from the feed.
- **Formula 1** (#2045). A Grand Prix weekend is one event, its slot code the event id, placed on
  its Season slot by the Grand Prix's name (`NAME_PATTERN`), as golf's tournaments are. The
  weekend lists every session (practice, qualifying, sprint, race); the league plays as Rounds
  only the types its `sport_league_provider_session_type_mappings` rows name, which for Formula 1
  is `Race` alone. The one computation is `sessionRounds` (`packages/shared/domain`): the played
  sessions with a start, numbered from 1 in the order they start, read by both the events sync
  and the RACE writer. A weekend with no played session scheduled yet is not created
  (`NO_PLAYED_SESSION`); a session added to a weekend after it is created gives it no new Round.
  The grid is the season's driver standings, or the season before's while the new one has none.
  Plan tiers: events and drivers are free; sessions, session results and driver standings need
  a paid key, so a free key's events sync is refused (`PROVIDER_LEAGUE_REFUSED`).
- **WNBA** has no postseason filter, so the whole season is read. **NHL** starts a game at
  `start_time_utc`, and on its `game_date` (midnight UTC) only while the time is unset (#2779).
  Such a game reads early until its time arrives (midnight UTC is the evening before in North
  America), so its pick cutoff errs early, never late; that is expected, not #2779 coming back.

### Switched-off leagues

Leagues no provider covers are `is_active = false` by migration, not deleted; bringing one back is
**Activate** on the root admin, or a migration, once it has a source. An inactive league is left
out of How to Play, Contest types, Create contest, event pages and offers, event emails and the
scheduled syncs.

| Switched off | Return ticket |
|---|---|
| Cycling | #682 |
| Running | #683 |
| FIFA Women's World Cup, UEFA Euro, Copa América | #1814 |
| NASCAR, IndyCar | #681 (provider check #1813, deferred) |
| Horse racing | #680 (provider check #1813, deferred) |
| NWSL, PWHL, college hockey, NCAA soccer and tennis | #1815 |

Each return first re-checks BALLDONTLIE's specs before any other provider.

### Switching a league's provider

A league switches its sync to another provider league it is mapped to (#2032): a second vendor's
league, or another provider league of the same vendor. The provider is the source of truth, so a
switch never guesses: everything the new provider league cannot be matched to is a finding, and
the switch waits on it.

1. **Add the new provider league's data by migration.** Its mapping row, and the same data rows the
   current one has: position, conference, division and seed group codes, Season ids, slot values,
   scored formats, session types, and each team's id. The re-map checks these and derives none.
2. **Run re-mapping** (Re-map in a Syncs row's menu; `POST
   /api/v1/ingestion/sport-leagues/{id}/provider-remap` with the provider league and, for some of
   the syncs only, their `syncKinds`, which must all read the same provider league now, or 422
   `PROVIDER_REMAP_KINDS_DIFFER`). It queues one
   `REMAP_PROVIDER` job that:
   - raises a `REMAP_MAPPING_MISSING` **ERROR** for each data row the new provider league lacks;
   - matches each **Game** by its two teams (through the new provider's team ids) and its day in the
     league's time zone, never by name or game number, and writes the new provider's id for it and
     its event. None or two candidates (a doubleheader) is a `REMAP_GAME_UNMATCHED` **ERROR**, and
     an event left with no id at the new provider is a `REMAP_MAPPING_MISSING` ERROR;
   - matches each **player** only by the id the new provider's player feed states for him at the
     current provider (a cross-reference field), on his team there. Each new-provider player left
     over is a `REMAP_PLAYER_UNMATCHED` **WARNING** with "map to"; until it is mapped, resolved or
     waived, the new provider's roster sync makes no player for him, so mapping never becomes a
     merge. A new vendor whose player feed states no cross-reference id leaves every player
     unmatched, so every one is held until a root admin maps it. An unmatched player an open or
     live contest counts is a `REMAP_MAPPING_MISSING` ERROR;
   - confirms each game a root admin **confirmed on a slot** for the new provider league, as the
     same Game found above. One whose Game is not matched is a `REMAP_GAME_UNMATCHED` ERROR naming
     the slot, to confirm again.
   Each re-map finding carries a typed **reason** (#2677): what kind of data row is missing
   (`POSITION_NOT_AT_TARGET`, `SEASON_NOT_AT_TARGET`, `TEAM_NOT_AT_TARGET`, `EVENT_NOT_AT_TARGET`,
   `PLAYER_NOT_AT_TARGET`...), or why a Game was not matched (`GAME_NONE_ON_DAY`,
   `GAME_AMBIGUOUS_ON_DAY` with its candidate count in `reasonCount`, `GAME_SHARED`...). The feed's
   own name for the value stays in `providerValueName`, never a sentence of ours; Findings shows the
   reason's code and words beside it.
   Within one vendor the game, event and player ids are the same, so only the data rows and the
   confirmed slot games are re-mapped. The same Participants are kept; the old provider's rows stay.
   The job runs in parts (#3005): the data rows, then each Season (its events locked), then the
   roster (its players locked), each committed on its own. A part that fails leaves the rest to
   run and the job failed, so the re-map is not finished and the switch below stays refused; the
   next run maps only what is still missing.
3. **Fix and run again** until no ERROR is left. Each run raises what it still finds and resolves
   the rest.
4. **Switch** by choosing the provider league for one sync (Change provider on its Syncs row) or for every
   sync it offers (Choose provider on the card; `selectSyncProviders`, with `syncKinds` for some of
   them). The preview (`previewSyncProviderChange`, `GET .../sync-providers/change`) is the same
   service function as the save: it answers READY, CHECKING while the re-map is queued or running,
   or BLOCKED with its blockers, which syncs read a provider after the change and which none, and
   each standing admin override of a fact a switching sync writes, with what the new provider's
   first sync does to it: a FILL gives way to the first full value the new provider sends, and a
   CORRECTION is kept, any differing value held out for the root admin (`heldFeedValue`). The Save
   is refused with 409 `PROVIDER_SWITCH_NOT_READY` unless the preview is READY: the league's newest
   re-map onto that provider league has finished (none queued or running after it), no ERROR
   finding of the league is open, the old feed's included, and, when EVENTS switches, no
   unfinished ranked contest wants a poll deeper than the new provider league ranks. Without a
   finished re-map, the new provider's first roster sync would make a second player of everyone.
   On the switch, the open WARNING and INFO findings of the providers the switching syncs read
   before close, since nothing syncs that feed for those syncs any more. Turning syncs on or off
   needs no re-map; turning off an active league's EVENTS sync is refused (409
   `SPORT_LEAGUE_NOT_SYNCED`): turn the league off first.

A second vendor's Game and player re-map is covered by unit tests until its provider code exists
(#2517).

## 7. Reviewing a provider PR

A new league usually touches only these:

1. **Spec and fixtures**: `tests/fixtures/balldontlie/openapi/<league>.yml`, fixtures, and a
   contract test comparing the Zod schemas with the vendor's.
2. **Contract**: `<league>-contract.ts`, Zod schemas for exactly the fields read.
3. **Mapping**: a Season slate under the provider's season id (`SEASON_SLATE`), or the vendor's
   own event id (`EVENT`), never an id built from the league's code; a raw participant id, events stamped with the league's `providerLeagueCode`, states through `competition-status.ts`.
4. **Reader**: reads through `BalldontlieClient` only (its call policy's pacing and retries, payload capture). A series
   league supplies a `PlayoffsSource` instead.
5. **Adapter routing**: the league's reader in the adapter's `readers` record, keyed by its code;
   no branch. The adapter hands each reader its own row of `BALLDONTLIE_PATHS`, so a reader or
   mapping declares only the endpoints it reads and never names a league code.
   `check-balldontlie-league-names.mjs` fails any league or sport name in an adapter file outside
   the contracts and the endpoint table; it has no baseline.
6. **Migration**: the `provider_league` row (code, sport, webhook event set, `quiet_after_minutes`,
   `typical_game_minutes`) and the sport league's mapping to it; `round_series_lengths` for a
   series league.
7. **Webhooks**: nothing beyond the `provider_league` row: its code is the event type's prefix,
   and its webhook event set says which notifications it takes.
8. **Docs**: this page.

A change to `score-publisher.ts`, the schedulers, the writers or the persistence layer changes
every league, and the PR must say so.

## 8. Standing decisions

Derek's decisions for the provider (2026-11-09 to 11-12), as recorded in the BALLDONTLIE plan:

- **A provider's final completes a match by itself**, advancing the winner. Each match records who
  set its result (#1531): an admin's correction stands, and a later provider final that disagrees
  is logged, not written. Results come from the provider (domain-model-concepts §4 *Not in the model*).
- **Live scores show on brackets**, read-only: a live game puts `IN_PROGRESS` and its score on its
  match with no winner.
- **Webhooks**: start, period end (halftime for soccer) and end for a game league; tournament and
  round start, a player's round completed and tournament end for golf; never per-play or per-hole
  events, which would cost hundreds of deliveries a game and the job refetches the box score
  anyway. The safety net's cadence and quiet gaps are in §4 *Webhooks*.
- **Injury reports are not read** (#2121): BALLDONTLIE's `player_injuries` endpoints go unused
  and a participant has no injury status. Injured and reserve players stay pickable. If injuries
  are ever wanted, they come as a fed roster-row status that is shown only and never blocks a
  pick (#1934).
- **No LPGA**: BALLDONTLIE has none. Out of scope with it: college hockey, PWHL, NWSL and the
  Women's World Cup.

## 9. Open items

- **Unconfirmed webhook names** for college football, NHL, MLB and WNBA (assumed from the NFL's);
  MLB's `quietAfterMinutes` is 210 in case innings are not notified. Confirm during the paid trial
  (#1500).
- **CFP feed**: confirm bowl and playoff games are carried and whether a marker exists (#1500).
- **CFP windows each Season**: a root admin sets the next Season's round windows on the Structure
  tab once the schedule is published (#2149); 2027's first round and final are not set yet.
  Golf tournaments match by name (#2011).
- **CFP read cost**: the events and field syncs each page the whole college season by
  `seasons[]`, thousands of games, since the vendor marks no playoff game; the field sync reads it
  only to refresh rows already on the field. Fine on the paid key; on the free key (5 requests a
  minute) one sync spends several minutes of the shared budget. Revisit with the paid trial (#1500).
- **NCAA semifinal pairing** by `region_id` order: verify against a real bracket.
- **Per-event tier override** from the event ⚙ dialog is in progress.
- **Not read yet**: UCL two-leg ties, MLS's playoffs (#3879: the vendor's match states no postseason, so none is placed; parked until the paid key shows what a playoff match carries).
