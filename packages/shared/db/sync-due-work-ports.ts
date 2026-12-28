/**
 * What the sync tick reads to decide what is due (#2009): the slots and Games the model holds,
 * never an event's status. Each read is a fixed few statements however many leagues, slots and
 * Games there are.
 */

import type { FieldWindowSlot, GameNotStartedFacts, MatchStatus, OverdueGameFacts, ProviderCode, ScoringFamily, SeasonSlotStatus, SlotPlayEndFacts, SlotWithoutStartFacts, StartWithPrecision } from '../domain';

/** A synced league as the tick reads it: its id and the provider mapping its events are linked under. */
export interface SyncedLeagueRef {
  sportLeagueId: string;
  sportLeagueProviderMappingId: string;
}

/**
 * A league whose box scores the tick reads (#2026), with the moment its stat correction window
 * opens: a Game of a slot whose covering contest picking players settled at or after it is still read.
 */
export interface BoxScoreLeagueRef extends SyncedLeagueRef {
  correctionsSince: Date;
}

/**
 * A Game whose box score is due (#2026): in a slot a contest picking players covers, in play, or
 * final while such a contest is open or live or settled within its league's correction window.
 */
export interface BoxScoreGameView {
  sportLeagueId: string;
  sportEventId: string;
  sportEventRoundMatchGameId: string;
}

/** An event the scores sync may be due on: its Games due or in play now, and when its provider was last heard from. */
export interface LiveEventView {
  sportEventId: string;
  sportLeagueId: string;
  /** Its sport league's time zone, which a day-only kickoff's day is read in (#3098). */
  timeZone: string;
  /**
   * Its Games in play (`gameInPlayWhere`): each one's status, kickoff with its precision
   * (`gameKickoffWithPrecisionOf`), when its play was recorded as started (#3558), and whether it is
   * played as a FIELD (a golf round, a race).
   */
  games: ReadonlyArray<{ status: MatchStatus; kickoff: StartWithPrecision | null; playStartedAt: Date | null; playedAsField: boolean }>;
  /** The latest webhook notification about the event or any of its Games; null before the first. */
  lastHeardAt: Date | null;
  /** When a completed scores sync of the event last changed something (#2094); null before the first. */
  lastScoresChangedAt: Date | null;
}

/** A Game that may be overdue (`gameOverdueExpectedEnd`): its event, its league, and each provider's id for it. */
export interface OverdueGameView extends OverdueGameFacts {
  sportEventId: string;
  sportLeagueId: string;
  /** The Game's ids, one per provider that maps it. */
  providerGameIds: ReadonlyArray<{ providerCode: ProviderCode; externalId: string }>;
}

/**
 * A Season slot a contest open or live covers, not COMPLETED or CANCELLED, played by an event whose
 * Matches are all decided or which the feed called final (#3301): what `isSlotPlayedNotSettled` and
 * `slotSettleDueSince` read.
 */
export interface CoveredSlotAwaitingSettleView extends SlotPlayEndFacts {
  sportLeagueId: string;
  /** The event playing the slot: the SLOT_NOT_SETTLED finding names it, as its Complete move does. */
  sportEventId: string;
  seasonSlotId: string;
  /** Its league's scoring family, whose completion rule the slot's Matches are read by. */
  scoringFamily: ScoringFamily;
  status: SeasonSlotStatus;
  /** The status of each of its Matches. */
  matchStatuses: MatchStatus[];
}

/** A league whose completed events are read while still within its provider's correction window (#3523). */
export interface CorrectionWindowLeagueRef extends SyncedLeagueRef {
  /** The earliest end an event of the league can have and still take corrections (`correctionWindowOpensAt`). */
  endedSince: Date;
}

/** A completed event played in FIELD rounds, within its provider's correction window (#3523). */
export interface CompletedFieldEventView {
  sportLeagueId: string;
  sportEventId: string;
  /**
   * Its rounds nothing has decided: their FIELD Match is not COMPLETED or CANCELLED, or they have
   * none (the predicate `FieldGameRepository.hasUndecidedRounds` asks), by Season slot then round.
   * Empty when the feed scored or called off every one.
   */
  undecidedRounds: { seasonSlotId: string; roundNumber: number }[];
}

/** A Season slot a contest open or live covers, past its posted start with no Game in it (#2383, #3064). */
export interface CoveredSlotWithoutGamesView {
  sportLeagueId: string;
  seasonSlotId: string;
  startsAt: Date;
  endsAt: Date;
}

/** A Season slot a contest open or live covers, not over, with no posted start (#3064), with what says when its start is due: each covering contest's slots played before it. */
export interface CoveredSlotWithoutStartView extends SlotWithoutStartFacts {
  sportLeagueId: string;
  seasonSlotId: string;
}

/** A synced, still scheduled Game a contest open or live covers with no kickoff (#3064), with its Match as `isNextGameToPlay` reads it. */
/** A synced Game past a kickoff the feed sent with its time, still scheduled, as the not-started check reads it (#3068). */
export interface GameNotStartedView extends GameNotStartedFacts {
  sportEventId: string;
  sportLeagueId: string;
  /** The Game's ids, one per provider that maps it. */
  providerGameIds: ReadonlyArray<{ providerCode: ProviderCode; externalId: string }>;
}

export interface UndatedGameView {
  sportEventId: string;
  sportLeagueId: string;
  gameNumber: number;
  match: { status: MatchStatus; games: ReadonlyArray<{ gameNumber: number; status: MatchStatus }> };
  /** The Game's ids, one per provider that maps it. */
  providerGameIds: ReadonlyArray<{ providerCode: ProviderCode; externalId: string }>;
}

/** A league with a Season slot in progress, and since when: the earliest posted start of its slots in progress (#3385). */
export interface LeagueSlotInProgressView {
  sportLeagueId: string;
  inProgressSince: Date;
}

/** A Season whose every real slot an event plays has started or finished, with its schedule not stated complete (#2644). */
export interface SeasonScheduleUnstatedView {
  sportLeagueId: string;
  sportLeagueSeasonId: string;
}

/** A real Season slot no event plays and no active contest covers, still scheduled past its fed end (#2644). */
export interface SlotNoEventPlaysView {
  sportLeagueId: string;
  seasonSlotId: string;
  /** Its fed end; null for an undated slot (#3505). */
  endsAt: Date | null;
}

/** One Season's span, as the tick reads it to tell whether its league is in season (`syncSeasonStateOf`). */
export interface SeasonSpanView {
  sportLeagueId: string;
  startsAt: Date;
  endsAt: Date;
}

export interface SyncDueWorkReader {
  /**
   * The leagues' Seasons that have not ended by `now`, in one read: what `syncSeasonStateOf` reads.
   * Due: a Season not ended by `now`, a running or future one: the tick paces its league's syncs by its distance to the
   * Season (the current Season is the `currentSeasonId` pointer's, never this read's).
   */
  findSeasonSpans(input: { leagues: readonly SyncedLeagueRef[]; now: Date }): Promise<SeasonSpanView[]>;
  /**
   * The slots each league plays next (`fieldWindowEventIds`): of the league's synced Season slots
   * still to be played (SCHEDULED, #2977) starting after `now` with an event linked under its
   * provider mapping, those due first (`slotsDueFirstByLeague`: by when each is due in its league's
   * time zone, so a day-only start counts from its local midnight, #3537), each with that event.
   * A test slot never is.
   * Due: a slot still to start: the field sync pulls the next slots' fields.
   */
  findNextSlots(input: { leagues: readonly SyncedLeagueRef[]; now: Date }): Promise<FieldWindowSlot[]>;
  /**
   * The leagues' linked events with a Game in play at `now` (`gameInPlayWhere`), each
   * with those Games and when its scores last changed, in two reads.
   * Due: a Game in play at `now` (its start come, not overdue): the tick syncs its scores.
   */
  findLiveEvents(input: { leagues: readonly SyncedLeagueRef[]; now: Date }): Promise<LiveEventView[]>;
  /**
   * The leagues with a Season slot in progress at `now` (`seasonSlotInProgressWhere`, #3385): due to
   * start by the one rule (`isSeasonSlotDue`: a day-only start once its day has begun in its league's
   * zone, #3097), its play not over, its posted end not passed. Each league once, with the earliest
   * time its slots in progress were due (`seasonSlotDueAt`). Judged by the slot's own dates, never by
   * its Games, so a league whose Games carry no start time (a golf tournament's) counts too. A test
   * slot never does. In two reads.
   * Due: a slot in progress: the findings check judges each expected load of its league against the gap.
   */
  findLeaguesWithSlotInProgress(input: { leagues: readonly SyncedLeagueRef[]; now: Date }): Promise<LeagueSlotInProgressView[]>;
  /**
   * The leagues' Games that may be overdue, or postponed with no new date, at `now` (#2013): of
   * their linked events, still scheduled, in progress or postponed, not moved to another Game, and
   * scheduled to start before `overdueStartCutoff(now)`. In one read; the tick judges each by its
   * league's typical length, or by the postponed wait.
   * Due: a game scheduled before `now` and not yet decided: the overdue-game sync pulls it.
   */
  findOverdueGames(input: { leagues: readonly SyncedLeagueRef[]; now: Date }): Promise<OverdueGameView[]>;
  /**
   * Which of the leagues have a roster to sync (#2025): those whose provider mapping names the
   * provider's code for at least one of the league's positions. In one read.
   * Don't use for: which leagues read box scores (`findPlayerPickLeagueIds`).
   */
  findRosteredLeagueIds(input: { leagues: readonly SyncedLeagueRef[] }): Promise<Set<string>>;
  /**
   * The leagues' Season slots that a contest open or live covers, still scheduled or in progress,
   * whose posted start is before `now`, with no Game in them (#2383, #3064). A test slot never is.
   * In one read.
   * Due: a covered slot started with no games: the check raises SLOT_GAMES_NOT_PLACED_AT_START, and
   * SLOT_HAS_NO_GAMES once it ended.
   */
  findCoveredSlotsWithoutGames(input: { leagues: readonly SyncedLeagueRef[]; now: Date }): Promise<CoveredSlotWithoutGamesView[]>;
  /**
   * The leagues' Seasons whose schedule is not stated COMPLETE (null or INCOMPLETE), with at least
   * one real slot an event plays and none of those still SCHEDULED (#2644). Statuses only: a slot
   * no event plays never counts here, and a test slot never does. In one read.
   * Due: none by the clock; the check raises SEASON_SCHEDULE_NOT_COMPLETE for each.
   */
  findSeasonsWithNoSlotToStart(input: { leagues: readonly SyncedLeagueRef[] }): Promise<SeasonScheduleUnstatedView[]>;
  /**
   * The leagues' real Season slots no event plays and no active contest covers, still SCHEDULED,
   * whose fed end is before `now` (#2644), or which have no end and whose Season's schedule is
   * stated complete with no real slot an event plays still SCHEDULED or IN_PROGRESS (#3505). A test
   * slot never is. In one read.
   * Due: a dated slot whose fed end has passed, or an undated one by statuses alone: the check
   * raises SLOT_NOT_PLAYED.
   */
  findSlotsNoEventPlays(input: { leagues: readonly SyncedLeagueRef[]; now: Date }): Promise<SlotNoEventPlaysView[]>;
  /**
   * The leagues' Season slots that a contest open or live covers, still scheduled or in progress,
   * played by an event whose every Match is decided (COMPLETED or CANCELLED) or which the feed
   * called final (#3301), each with its Matches' statuses and kickoffs. A test slot never is. In one
   * read.
   * Due: a covered slot whose play is over and which has not settled: the check raises
   * SLOT_NOT_SETTLED once a typical game length has passed.
   */
  findCoveredSlotsAwaitingSettle(input: { leagues: readonly SyncedLeagueRef[] }): Promise<CoveredSlotAwaitingSettleView[]>;
  /**
   * The leagues' COMPLETED events with a round of a FIELD slot that ended at or after their league's
   * `endedSince`, an end read through `sportEventEndsBy` (#3570: a day-only end at the end of its last
   * day in the league's zone, so the read takes day-only ends a day and a band earlier and narrows
   * them per row): the events still within their provider's correction window, and no older, so the
   * read stays bounded however many events a league completes. Each with its rounds nothing has
   * decided. A test event never is; an event with no end is never within a window. In one statement.
   * Due: a completed event with a round neither scored nor called off: the check raises
   * EVENT_ROUND_NOT_SCORED for it, and resolves the findings of every event it read that has none.
   */
  findCompletedFieldEvents(input: { leagues: readonly CorrectionWindowLeagueRef[] }): Promise<CompletedFieldEventView[]>;
  /**
   * The leagues' Season slots that a contest open or live covers, not over, with no posted start
   * (#3064), each with its window start and, for each covering contest, the slots it plays before
   * this one, in play order (`inPlayOrder`). A test
   * slot never is. A fixed few statements.
   * Due: a covered slot with no posted start: the check raises START_TIME_MISSING once `slotStartDueAt` passes.
   */
  findCoveredSlotsWithoutStart(input: { leagues: readonly SyncedLeagueRef[] }): Promise<CoveredSlotWithoutStartView[]>;
  /**
   * The leagues' synced Games, still SCHEDULED and not moved, whose kickoff (`gameKickoffOf`) is
   * missing or a day with no time (#3068), of an undecided Match, in a Season slot a contest open or
   * live covers whose posted start is at or before `horizonEnd` (#3064). A fixed few statements.
   * Due: a Game that may play soon with no kickoff time: the check raises GAME_KICKOFF_MISSING for the next one to play.
   */
  findUndatedCoveredGames(input: { leagues: readonly SyncedLeagueRef[]; horizonEnd: Date }): Promise<UndatedGameView[]>;
  /**
   * The leagues' synced Games, still SCHEDULED and not moved, whose kickoff (`gameKickoffOf`) the
   * feed sent with its time and is in [`from`, `to`] (`gameNotStartedWindowOf`, #3068), each with
   * that kickoff. In one read.
   * Due: a Game whose kickoff passed the start grace still scheduled: the check raises GAME_NOT_STARTED_AT_KICKOFF.
   */
  findGamesPastKickoff(input: { leagues: readonly SyncedLeagueRef[]; from: Date; to: Date }): Promise<GameNotStartedView[]>;
  /**
   * Which of the leagues offer a contest picking players (#2025, #2026): those with an active
   * template of a type in `PLAYER_PICK_CONTEST_TYPES`. Only they read box scores. In one read.
   * Don't use for: which leagues sync a roster (`findRosteredLeagueIds`).
   */
  findPlayerPickLeagueIds(input: { leagues: readonly SyncedLeagueRef[] }): Promise<Set<string>>;
  /**
   * The Games whose box scores are due at `now` (#2026): of the leagues' linked events in a league
   * offering a contest picking players, each Game in play (`gameInPlayWhere`) or completed in a
   * slot such a contest covers while it is open or live, or settled at or after its league's
   * `correctionsSince`, so a final box score and its late corrections are read. In one read.
   * Due: a Game in play at `now`, or settled since `correctionsSince`: the tick reads its box score.
   */
  findBoxScoreGames(input: { leagues: readonly BoxScoreLeagueRef[]; now: Date }): Promise<BoxScoreGameView[]>;
}
