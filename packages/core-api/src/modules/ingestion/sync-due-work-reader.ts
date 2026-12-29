/**
 * What the syncs and the findings check owe each synced league (#2009): the slots and Games the
 * model holds, never an event's status. The Seasons, slots and leagues are the sport catalog's, the
 * events and Games the events', the covering contests and their setups the contests', and a
 * provider's codes, position names and sync runs the provider data's. This joins them; each read is
 * a fixed few statements however many leagues, slots and Games there are.
 */
import type {
  BoxScoreGameView,
  BoxScoreLeagueRef,
  CompletedFieldEventView,
  ContestConfigTemplateRepository,
  CorrectionWindowLeagueRef,
  CoveredSlotAwaitingSettleView,
  CoveredSlotWithoutGamesView,
  CoveredSlotWithoutStartView,
  GameNotStartedView,
  LeagueSlotInProgressView,
  LiveEventView,
  OverdueGameRow,
  OverdueGameView,
  ProviderDefinitionMappingRepository,
  ProviderSettingsRepository,
  ProviderSyncRunRepository,
  SeasonScheduleUnstatedView,
  SeasonSpanView,
  SlotNoEventPlaysView,
  SlotPlayReader,
  SportEventContestReader,
  SyncDueCatalogReader,
  SyncDueEventReader,
  SyncedLeagueRef,
  UndatedGameView,
} from '@poolmaster/shared/db';
import { coveredSlotsInPlayOrder, gameStartSpan, sportEventEndsBy, type FieldWindowSlot } from '@poolmaster/shared/domain';

export interface SyncDueWorkReaderDeps {
  catalog: SyncDueCatalogReader;
  events: SyncDueEventReader;
  slotPlays: Pick<SlotPlayReader, 'findEventIdsOnSlots'>;
  contests: Pick<SportEventContestReader, 'findSlotsOfContestsCovering'>;
  templates: Pick<ContestConfigTemplateRepository, 'findPlayerPickLeagueIdsOf'>;
  definitionMappings: Pick<ProviderDefinitionMappingRepository, 'findLeaguesNamingPositions'>;
  syncRuns: Pick<ProviderSyncRunRepository, 'findScoresLastChanged'>;
  providers: Pick<ProviderSettingsRepository, 'findProvidersOfLeagues'>;
}

/** The reads of what is due, without how they are joined. */
export type SyncDueWorkReads = Pick<SyncDueWorkReader, keyof SyncDueWorkReader>;

const unique = (ids: readonly string[]): string[] => [...new Set(ids)];
const idsOf = (leagues: readonly SyncedLeagueRef[]): string[] => leagues.map((league) => league.sportLeagueId);

/** A league's time zone, among the zones read for the rows' own leagues. */
function zoneOf(timeZones: ReadonlyMap<string, string>, sportLeagueId: string): string {
  const timeZone = timeZones.get(sportLeagueId);
  if (timeZone === undefined) throw new Error(`Sport league ${sportLeagueId} was not among the leagues whose time zones were read`);
  return timeZone;
}

/** The latest of the times given, or null when none is set. */
function latest(times: ReadonlyArray<Date | null>): Date | null {
  const set = times.filter((time): time is Date => time !== null).map((time) => time.getTime());
  return set.length === 0 ? null : new Date(Math.max(...set));
}

export class SyncDueWorkReader {
  constructor(private readonly deps: SyncDueWorkReaderDeps) {}

  /**
   * The leagues' Seasons that have not ended by `now`, in one read: what `syncSeasonStateOf` reads.
   * Called by: `IngestionSyncTick`, `ProviderFindingsCheck` and `RatingBoxScoreBackfill`.
   * Don't use for: which Season is current (`SportLeagueSeasonRepository.findCurrentSeasonFacts`).
   * Due: a Season not ended by `now`, a running or future one: the tick paces its league's syncs by its distance to the
   * Season (the current Season is the `currentSeasonId` pointer's, never this read's).
   */
  findSeasonSpans(input: { leagues: readonly SyncedLeagueRef[]; now: Date }): Promise<SeasonSpanView[]> {
    return this.deps.catalog.findSeasonSpans(idsOf(input.leagues), input.now);
  }

  /**
   * The slots each league plays next (`fieldWindowEventIds`): of the league's synced Season slots
   * still to be played (SCHEDULED, #2977) starting after `now` with an event linked under its
   * provider mapping, those due first (`slotsDueFirstByLeague`: by when each is due in its league's
   * time zone, so a day-only start counts from its local midnight, #3537), each with that event.
   * A test slot never is.
   * Called by: `IngestionSyncTick`.
   * Don't use for: a league's next start on the leagues page (`SportLeagueSeasonRepository.findNextSlotStarts`).
   * Due: a slot still to start: the field sync pulls the next slots' fields.
   */
  async findNextSlots(input: { leagues: readonly SyncedLeagueRef[]; now: Date }): Promise<FieldWindowSlot[]> {
    const slots = await this.deps.catalog.findNextSlots(idsOf(input.leagues), input.now);
    const events = await this.deps.slotPlays.findEventIdsOnSlots(slots.map((slot) => slot.seasonSlotId));
    return slots.flatMap(({ sportLeagueId, seasonSlotId, startsAt }) => {
      const sportEventId = events.get(seasonSlotId);
      return sportEventId === undefined ? [] : [{ sportLeagueId, startsAt, sportEventId }];
    });
  }

  /**
   * The leagues' linked events with a Game in play at `now` (`gameInPlayWhere`), each
   * with those Games and when its scores last changed. A fixed few statements.
   * Called by: `IngestionSyncTick` and `ProviderFindingsCheck`.
   * Don't use for: the Games that are late (`findOverdueGames`).
   * Due: a Game in play at `now` (its start come, not overdue): the tick syncs its scores.
   */
  async findLiveEvents(input: { leagues: readonly SyncedLeagueRef[]; now: Date }): Promise<LiveEventView[]> {
    const games = await this.deps.events.findGamesInPlay(idsOf(input.leagues), input.now);
    if (games.length === 0) return [];
    const [timeZones, fieldSlotIds, changedAt] = await Promise.all([
      this.deps.catalog.findTimeZones(unique(games.map((game) => game.sportLeagueId))),
      this.deps.catalog.findFieldSlotIds(unique(games.map((game) => game.seasonSlotId))),
      // Each live event's latest scores sync that changed something, on the (event, kind, created at) index.
      this.deps.syncRuns.findScoresLastChanged(unique(games.map((game) => game.sportEventId))),
    ]);
    const events = new Map<string, LiveEventView & { games: LiveEventView['games'][number][] }>();
    for (const { sportEventId, sportLeagueId, seasonSlotId, status, kickoff, playStartedAt, lastProviderNotificationAt } of games) {
      const event = events.get(sportEventId) ?? { sportEventId, sportLeagueId, timeZone: zoneOf(timeZones, sportLeagueId), games: [], lastHeardAt: null, lastScoresChangedAt: changedAt.get(sportEventId) ?? null };
      event.games.push({ status, kickoff, playStartedAt, playedAsField: fieldSlotIds.has(seasonSlotId) });
      event.lastHeardAt = latest([event.lastHeardAt, lastProviderNotificationAt]);
      events.set(sportEventId, event);
    }
    return [...events.values()];
  }

  /**
   * The leagues with a Season slot in progress at `now` (`seasonSlotInProgressWhere`, #3385): due to
   * start by the one rule (`isSeasonSlotDue`: a day-only start once its day has begun in its league's
   * zone, #3097), its play not over, its posted end not passed. Each league once, with the earliest
   * time its slots in progress were due (`seasonSlotDueAt`). Judged by the slot's own dates, never by
   * its Games, so a league whose Games carry no start time (a golf tournament's) counts too. A test
   * slot never does. In two reads.
   * Called by: `ProviderFindingsCheck`.
   * Don't use for: the Games in play (`findLiveEvents`).
   * Due: a slot in progress: the findings check judges each expected load of its league against the gap.
   */
  findLeaguesWithSlotInProgress(input: { leagues: readonly SyncedLeagueRef[]; now: Date }): Promise<LeagueSlotInProgressView[]> {
    return this.deps.catalog.findLeaguesWithSlotInProgress(idsOf(input.leagues), input.now);
  }

  /**
   * The leagues' Games that may be overdue, or postponed with no new date, at `now` (#2013): of
   * their linked events, still scheduled, in progress or postponed, not moved to another Game, and
   * scheduled to start before `overdueStartCutoff(now)`. A fixed few statements; the tick judges each by its
   * league's typical length, or by the postponed wait.
   * Called by: `ProviderFindingsCheck`.
   * Don't use for: a Game that has not started yet (`findGamesPastKickoff`).
   * Due: a game scheduled before `now` and not yet decided: the overdue-game sync pulls it.
   */
  async findOverdueGames(input: { leagues: readonly SyncedLeagueRef[]; now: Date }): Promise<OverdueGameView[]> {
    const games = await this.withProviderGameIds(await this.deps.events.findOverdueGames(idsOf(input.leagues), input.now));
    const timeZones = await this.deps.catalog.findTimeZones(unique(games.map((game) => game.sportLeagueId)));
    return games.map(({ kickoff, ...game }) => ({ ...game, latestStart: kickoff === null ? null : gameStartSpan(kickoff, zoneOf(timeZones, game.sportLeagueId)).latest }));
  }

  /**
   * Which of the leagues have a roster to sync (#2025): those whose provider mapping names the
   * provider's code for at least one of the league's positions. In one read.
   * Called by: `IngestionSyncTick`.
   * Don't use for: which leagues read box scores (`findPlayerPickLeagueIds`).
   */
  findRosteredLeagueIds(input: { leagues: readonly SyncedLeagueRef[] }): Promise<Set<string>> {
    return this.deps.definitionMappings.findLeaguesNamingPositions(input.leagues.map((league) => league.sportLeagueProviderMappingId));
  }

  /**
   * The leagues' Season slots that a contest open or live covers, still scheduled or in progress,
   * whose posted start is before `now`, with no Game in them (#2383, #3064). A test slot never is.
   * In one read.
   * Called by: `ProviderFindingsCheck`.
   * Don't use for: a covered slot with no start (`findCoveredSlotsWithoutStart`).
   * Due: a covered slot started with no games: the check raises SLOT_GAMES_NOT_PLACED_AT_START, and
   * SLOT_HAS_NO_GAMES once it ended.
   */
  findCoveredSlotsWithoutGames(input: { leagues: readonly SyncedLeagueRef[]; now: Date }): Promise<CoveredSlotWithoutGamesView[]> {
    return this.deps.catalog.findCoveredSlotsWithoutGames(idsOf(input.leagues), input.now);
  }

  /**
   * The leagues' Seasons whose schedule is not stated COMPLETE (null or INCOMPLETE), with at least
   * one real slot an event plays and none of those still SCHEDULED (#2644). Statuses only: a slot
   * no event plays never counts here, and a test slot never does. In one read.
   * Called by: `ProviderFindingsCheck`.
   * Don't use for: a Season's own slots (`SportLeagueSeasonRepository`).
   * Due: none by the clock; the check raises SEASON_SCHEDULE_NOT_COMPLETE for each.
   */
  findSeasonsWithNoSlotToStart(input: { leagues: readonly SyncedLeagueRef[] }): Promise<SeasonScheduleUnstatedView[]> {
    return this.deps.catalog.findSeasonsWithNoSlotToStart(idsOf(input.leagues));
  }

  /**
   * The leagues' real Season slots no event plays and no active contest covers, still SCHEDULED,
   * whose fed end is before `now` (#2644), or which have no end and whose Season's schedule is
   * stated complete with no real slot an event plays still SCHEDULED or IN_PROGRESS (#3505). A test
   * slot never is. In one read.
   * Called by: `ProviderFindingsCheck`.
   * Don't use for: a covered slot, which is `findCoveredSlotsWithoutGames`.
   * Due: a dated slot whose fed end has passed, or an undated one by statuses alone: the check
   * raises SLOT_NOT_PLAYED.
   */
  findSlotsNoEventPlays(input: { leagues: readonly SyncedLeagueRef[]; now: Date }): Promise<SlotNoEventPlaysView[]> {
    return this.deps.catalog.findSlotsNoEventPlays(idsOf(input.leagues), input.now);
  }

  /**
   * The leagues' Season slots that a contest open or live covers, still scheduled or in progress,
   * played by an event whose every Match is decided (COMPLETED or CANCELLED) or which the feed
   * called final (#3301), each with its Matches' statuses and kickoffs. A test slot never is. A
   * fixed few statements.
   * Called by: `ProviderFindingsCheck`.
   * Don't use for: settling the slot (`SlotStatusService`).
   * Due: a covered slot whose play is over and which has not settled: the check raises
   * SLOT_NOT_SETTLED once a typical game length has passed.
   */
  async findCoveredSlotsAwaitingSettle(input: { leagues: readonly SyncedLeagueRef[] }): Promise<CoveredSlotAwaitingSettleView[]> {
    const slots = await this.deps.catalog.findSlotsAwaitingSettle(idsOf(input.leagues));
    const played = await this.deps.events.findMatchesPlayed(slots.map((slot) => slot.seasonSlotId));
    return slots.flatMap((slot) => {
      const play = played.get(slot.seasonSlotId);
      if (play === undefined) return [];
      return [{
        ...slot,
        sportEventId: play.sportEventId,
        matchStatuses: play.matches.map((match) => match.status),
        matchKickoffs: play.matches.map((match) => match.scheduledDate),
        feedFinalAt: play.feedFinalAt,
      }];
    });
  }

  /**
   * The leagues' COMPLETED events with a round of a FIELD slot that ended at or after their league's
   * `endedSince`, an end read through `sportEventEndsBy` (#3570: a day-only end at the end of its last
   * day in the league's zone, so the read takes day-only ends a day and a band earlier and narrows
   * them per row): the events still within their provider's correction window, and no older, so the
   * read stays bounded however many events a league completes. Each with its rounds nothing has
   * decided. A test event never is; an event with no end is never within a window. A fixed few statements.
   * Called by: `ProviderFindingsCheck`.
   * Don't use for: whether one event has undecided rounds (`FieldGameRepository.hasUndecidedRounds`).
   * Due: a completed event with a round neither scored nor called off: the check raises
   * EVENT_ROUND_NOT_SCORED for it, and resolves the findings of every event it read that has none.
   */
  async findCompletedFieldEvents(input: { leagues: readonly CorrectionWindowLeagueRef[] }): Promise<CompletedFieldEventView[]> {
    const events = await this.deps.events.findCompletedFieldEvents(input.leagues);
    const timeZones = await this.deps.catalog.findTimeZones(unique(events.map((event) => event.sportLeagueId)));
    const endedSince = new Map(input.leagues.map((league) => [league.sportLeagueId, league.endedSince.getTime()]));
    // Still taking corrections when it is over by (`sportEventEndsBy`) no earlier than its league's window opens.
    const withinWindow = events.filter((event) => (sportEventEndsBy(event, zoneOf(timeZones, event.sportLeagueId))?.getTime() ?? -Infinity) >= (endedSince.get(event.sportLeagueId) ?? Infinity));
    return withinWindow.map(({ sportLeagueId, sportEventId, undecidedRounds }) => ({ sportLeagueId, sportEventId, undecidedRounds }));
  }

  /**
   * The leagues' Season slots that a contest open or live covers, not over, with no posted start
   * (#3064), each with its window start and, for each covering contest, the slots it plays before
   * this one, in play order (`coveredSlotsInPlayOrder`). A test slot never is.
   * A fixed few statements.
   * Called by: `ProviderFindingsCheck`.
   * Don't use for: a slot's Games with no kickoff (`findUndatedCoveredGames`).
   * Due: a covered slot with no posted start: the check raises START_TIME_MISSING once `slotStartDueAt` passes.
   */
  async findCoveredSlotsWithoutStart(input: { leagues: readonly SyncedLeagueRef[] }): Promise<CoveredSlotWithoutStartView[]> {
    const slots = await this.deps.catalog.findSlotsWithoutStart(idsOf(input.leagues));
    const contests = await this.deps.contests.findSlotsOfContestsCovering(slots.map((slot) => slot.seasonSlotId));
    const coveredIds = unique(contests.flatMap((contest) => contest.seasonSlotIds));
    const [covered, eventIds] = await Promise.all([this.deps.catalog.findSlotsInPlay(coveredIds), this.deps.slotPlays.findEventIdsOnSlots(coveredIds)]);
    const slotOf = new Map(covered.map((slot) => [slot.place.id, slot]));
    // Each covering contest's slots in the order they are played, as every contest read orders them.
    const played = contests.map((contest) => coveredSlotsInPlayOrder(contest.seasonSlotIds.flatMap((id) => slotOf.get(id) ?? []), ({ place }) => ({ place, sportEventId: eventIds.get(place.id) ?? null })));
    return slots.map((slot) => ({
      ...slot,
      coveringContests: played.flatMap((contestSlots) => {
        const at = contestSlots.findIndex(({ place }) => place.id === slot.seasonSlotId);
        return at === -1 ? [] : [{ earlierSlots: contestSlots.slice(0, at).map(({ status, startsAt, endsAt }) => ({ status, startsAt, endsAt })) }];
      }),
    }));
  }

  /**
   * The leagues' synced Games, still SCHEDULED and not moved, whose kickoff (`gameKickoffOf`) is
   * missing or a day with no time (#3068), of an undecided Match, in a Season slot a contest open or
   * live covers whose posted start is at or before `horizonEnd` (#3064). A fixed few statements.
   * Called by: `ProviderFindingsCheck`.
   * Don't use for: a slot with no start (`findCoveredSlotsWithoutStart`).
   * Due: a Game that may play soon with no kickoff time: the check raises GAME_KICKOFF_MISSING for the next one to play.
   */
  async findUndatedCoveredGames(input: { leagues: readonly SyncedLeagueRef[]; horizonEnd: Date }): Promise<UndatedGameView[]> {
    return this.withProviderGameIds(await this.deps.events.findUndatedCoveredGames(idsOf(input.leagues), input.horizonEnd));
  }

  /**
   * The leagues' synced Games, still SCHEDULED and not moved, whose kickoff (`gameKickoffOf`) the
   * feed sent with its time and is in [`from`, `to`] (`gameNotStartedWindowOf`, #3068), each with
   * that kickoff. A fixed few statements.
   * Called by: `ProviderFindingsCheck`.
   * Don't use for: a Game past its whole length (`findOverdueGames`).
   * Due: a Game whose kickoff passed the start grace still scheduled: the check raises GAME_NOT_STARTED_AT_KICKOFF.
   */
  async findGamesPastKickoff(input: { leagues: readonly SyncedLeagueRef[]; from: Date; to: Date }): Promise<GameNotStartedView[]> {
    return this.withProviderGameIds(await this.deps.events.findGamesPastKickoff(idsOf(input.leagues), input.from, input.to));
  }

  /**
   * Which of the leagues offer a contest picking players (#2025, #2026): those with an active
   * template of a type in `PLAYER_PICK_CONTEST_TYPES`. Only they read box scores. In one read.
   * Called by: `IngestionSyncTick`, `ProviderFindingsCheck` and `RatingBoxScoreBackfill`.
   * Don't use for: which leagues sync a roster (`findRosteredLeagueIds`).
   */
  findPlayerPickLeagueIds(input: { leagues: readonly SyncedLeagueRef[] }): Promise<Set<string>> {
    return this.deps.templates.findPlayerPickLeagueIdsOf(idsOf(input.leagues));
  }

  /**
   * The Games whose box scores are due at `now` (#2026): of the leagues' linked events in a league
   * offering a contest picking players, each Game in play (`gameInPlayWhere`) or completed in a
   * slot such a contest covers while it is open or live, or settled at or after its league's
   * `correctionsSince`, so a final box score and its late corrections are read. In one read.
   * Called by: `IngestionSyncTick`.
   * Don't use for: the events whose scores sync is due (`findLiveEvents`).
   * Due: a Game in play at `now`, or settled since `correctionsSince`: the tick reads its box score.
   */
  findBoxScoreGames(input: { leagues: readonly BoxScoreLeagueRef[]; now: Date }): Promise<BoxScoreGameView[]> {
    return this.deps.events.findBoxScoreGames(input.leagues, input.now);
  }

  /** Each Game's ids as each provider that maps it numbers it, in place of the league mappings they are kept under. */
  private async withProviderGameIds<Row extends Pick<OverdueGameRow, 'idsAtMappings'>>(games: readonly Row[]): Promise<Array<Omit<Row, 'idsAtMappings'> & Pick<OverdueGameView, 'providerGameIds'>>> {
    const providerLeagueIds = await this.deps.catalog.findProviderLeagueIds(unique(games.flatMap((game) => game.idsAtMappings.map((at) => at.sportLeagueProviderMappingId))));
    const providers = await this.deps.providers.findProvidersOfLeagues(unique([...providerLeagueIds.values()]));
    return games.map(({ idsAtMappings, ...game }) => ({
      ...game,
      providerGameIds: idsAtMappings.map(({ sportLeagueProviderMappingId, externalId }) => {
        const provider = providers.get(providerLeagueIds.get(sportLeagueProviderMappingId) ?? '');
        // The id's row and its mapping's name both by foreign key.
        if (provider === undefined) throw new Error(`League mapping ${sportLeagueProviderMappingId} names no provider`);
        return { providerCode: provider.code, externalId };
      }),
    }));
  }
}
