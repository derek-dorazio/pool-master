/**
 * What the sync tick reads to decide what is due (#2009): the slots and Games the model holds,
 * never an event's status. Each read is a fixed few statements however many leagues, slots and
 * Games there are.
 */

import type { GameNotStartedFacts, MatchStatus, OverdueGameFacts, PlayOrderSlot, ProviderCode, ScoringFamily, SeasonSlotStatus, SlotPlayEndFacts, SlotWithoutStartFacts, StartPrecision, StartWithPrecision } from '../domain';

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

/** A synced Game past a kickoff the feed sent with its time, still scheduled, as the not-started check reads it (#3068). */
export interface GameNotStartedView extends GameNotStartedFacts {
  sportEventId: string;
  sportLeagueId: string;
  /** The Game's ids, one per provider that maps it. */
  providerGameIds: ReadonlyArray<{ providerCode: ProviderCode; externalId: string }>;
}

/** A synced, still scheduled Game a contest open or live covers with no kickoff (#3064), with its Match as `isNextGameToPlay` reads it. */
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

/** A league's Season slot, by id. */
interface LeagueSlotRow {
  sportLeagueId: string;
  seasonSlotId: string;
}

/** A covered slot whose event's play is over, as its own row says it; the play itself is the events'. */
export interface SlotAwaitingSettleRow extends LeagueSlotRow {
  scoringFamily: ScoringFamily;
  status: SeasonSlotStatus;
  /** When its play is over by (`seasonSlotEndsBy`). */
  endsAt: Date | null;
}

/** A covered slot with no posted start, as its own row says it. */
export type SlotWithoutStartRow = LeagueSlotRow & Omit<SlotWithoutStartFacts, 'coveringContests'>;

/** A Season slot with its place in play and its own dates, for the slots a contest plays before another. */
export interface SlotInPlayOrderRow {
  place: PlayOrderSlot;
  status: SeasonSlotStatus;
  startsAt: Date | null;
  endsAt: Date | null;
}

/**
 * What a sync owes of the sport catalog's rows (#2009, #3994): the leagues' Seasons and slots.
 * Called by: `SyncDueWorkReader`, which joins them to the other owners' and states what each is due for.
 * Don't use for: a slot's Games, or a page's slots (`SportLeagueSeasonRepository`).
 */
export interface SyncDueCatalogReader {
  /**
   * The leagues' Seasons not ended by `now`.
   * Due: a Season not ended by `now`: its league's syncs are paced by the distance to it.
   */
  findSeasonSpans(sportLeagueIds: readonly string[], now: Date): Promise<SeasonSpanView[]>;
  /**
   * The leagues' Seasons not stated COMPLETE with a slot an event plays and none of those still SCHEDULED.
   * Due: none by the clock: statuses only.
   */
  findSeasonsWithNoSlotToStart(sportLeagueIds: readonly string[]): Promise<SeasonScheduleUnstatedView[]>;
  /**
   * The slots a contest open or live covers, not over, due to start by `now` with no Game placed.
   * Due: a covered slot started with no Games.
   */
  findCoveredSlotsWithoutGames(sportLeagueIds: readonly string[], now: Date): Promise<CoveredSlotWithoutGamesView[]>;
  /**
   * The scheduled slots no event plays and no active contest covers, past their end, or undated in a Season with nothing left to play.
   * Due: a slot whose end has passed.
   */
  findSlotsNoEventPlays(sportLeagueIds: readonly string[], now: Date): Promise<SlotNoEventPlaysView[]>;
  /**
   * The slots a contest open or live covers, not over, whose event's play is over, by league then slot.
   * Due: none by the clock: the play's own statuses.
   */
  findSlotsAwaitingSettle(sportLeagueIds: readonly string[]): Promise<SlotAwaitingSettleRow[]>;
  /**
   * The slots a contest open or live covers, not over, with no posted start time, by league then slot.
   * Due: none by the clock.
   */
  findSlotsWithoutStart(sportLeagueIds: readonly string[]): Promise<SlotWithoutStartRow[]>;
  /** These slots, each with its place in play and its dates; none for no slots. Don't use for: the slots of a page (`SportLeagueSeasonRepository`). */
  findSlotsInPlay(seasonSlotIds: readonly string[]): Promise<SlotInPlayOrderRow[]>;
  /**
   * The slots an event of a synced league plays, not yet due at `now`, that are first in their league, one of each start precision at most.
   * Due: a slot still to start.
   */
  findNextSlots(sportLeagueIds: readonly string[], now: Date): Promise<Array<LeagueSlotRow & { startsAt: Date }>>;
  /**
   * The leagues with a slot in progress at `now`, each with the earliest time one was due.
   * Due: a slot in progress.
   */
  findLeaguesWithSlotInProgress(sportLeagueIds: readonly string[], now: Date): Promise<LeagueSlotInProgressView[]>;
  /** Which of these slots are played as a FIELD (a golf round, a race). Don't use for: any other format of a slot. */
  findFieldSlotIds(seasonSlotIds: readonly string[]): Promise<ReadonlySet<string>>;
  /** Each league's time zone, by its id. Don't use for: a league's settings (`SportLeagueRepository.findSettings`). */
  findTimeZones(sportLeagueIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /** The provider league each of these league mappings names, by the mapping's id. Don't use for: what a sync reads (`SportLeagueSyncReader`). */
  findProviderLeagueIds(sportLeagueProviderMappingIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

/** A Game's ids, each under the league mapping it is known by. */
type GameIdsAtMappings = ReadonlyArray<{ sportLeagueProviderMappingId: string; externalId: string }>;

/** The three Game checks' rows, before the provider each id belongs to is read. */
export type UndatedGameRow = Omit<UndatedGameView, 'providerGameIds'> & { idsAtMappings: GameIdsAtMappings };
export type GameNotStartedRow = Omit<GameNotStartedView, 'providerGameIds'> & { idsAtMappings: GameIdsAtMappings };
/** A Game past its start, with its kickoff as fed: its league's zone says the latest it can start. */
export type OverdueGameRow = Omit<OverdueGameView, 'providerGameIds' | 'latestStart'> & { kickoff: StartWithPrecision | null; idsAtMappings: GameIdsAtMappings };

/** A Game in play, with its event and the slot it is played in. */
export interface GameInPlayRow {
  sportEventId: string;
  sportLeagueId: string;
  seasonSlotId: string;
  status: MatchStatus;
  kickoff: StartWithPrecision | null;
  playStartedAt: Date | null;
  lastProviderNotificationAt: Date | null;
}

/** What was played in one slot: its event, whether the feed called it final, and each Match. */
export interface SlotMatchesPlayed {
  sportEventId: string;
  feedFinalAt: Date | null;
  matches: ReadonlyArray<{ status: MatchStatus; scheduledDate: Date | null }>;
}

/** A completed event with the rounds nothing decided, and its end, which its league's zone reads. */
export type CompletedFieldEventRow = CompletedFieldEventView & { endDate: Date | null; endDatePrecision: StartPrecision | null };

/**
 * What a sync owes of the events' rows (#2009, #3994): the leagues' synced events and Games.
 * Called by: `SyncDueWorkReader`, which joins them to the other owners' and states what each is due for.
 * Don't use for: an event's page or its results (`EventGamesReader`).
 */
export interface SyncDueEventReader {
  /**
   * The Games in play or final, in a slot a player-pick contest being read covers.
   * Due: a Game in play at `now`, or settled since `correctionsSince`.
   */
  findBoxScoreGames(leagues: readonly BoxScoreLeagueRef[], now: Date): Promise<BoxScoreGameView[]>;
  /**
   * The Games in play at `now`, by event, then Game.
   * Due: a Game in play at `now`.
   */
  findGamesInPlay(sportLeagueIds: readonly string[], now: Date): Promise<GameInPlayRow[]>;
  /**
   * The Games not over whose kickoff is before the overdue cutoff, by event, then Game.
   * Due: a Game scheduled before `now` and not yet decided.
   */
  findOverdueGames(sportLeagueIds: readonly string[], now: Date): Promise<OverdueGameRow[]>;
  /**
   * The scheduled Games whose timed kickoff is in [from, to], by event, then Game.
   * Due: a Game past its kickoff still scheduled.
   */
  findGamesPastKickoff(sportLeagueIds: readonly string[], from: Date, to: Date): Promise<GameNotStartedRow[]>;
  /**
   * The scheduled Games with no kickoff time in a covered slot starting by `horizonEnd`, by event, then Game.
   * Due: a Game that may play soon.
   */
  findUndatedCoveredGames(sportLeagueIds: readonly string[], horizonEnd: Date): Promise<UndatedGameRow[]>;
  /**
   * The completed events with FIELD rounds that may still be in their league's correction window, by id.
   * Due: an event ended since `endedSince`.
   */
  findCompletedFieldEvents(leagues: readonly CorrectionWindowLeagueRef[]): Promise<CompletedFieldEventRow[]>;
  /** What was played in each of these slots, by the slot's id; a slot no event plays is not in the answer. Don't use for: a score. */
  findMatchesPlayed(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, SlotMatchesPlayed>>;
}
