/**
 * Domain events (#1946): a typed record of one change to a model entity, named in the past tense
 * and carrying ids and the from/to values. A write that sets off work beyond itself describes its
 * change as one of these, and the one handler map (`DOMAIN_EVENT_HANDLERS`) decides what follows
 * it (`rules/architecture-rules.md` §4 *Follow-up work is a domain event handler*).
 *
 * A type names a model entity and its change, never a sport or league. A member's fields are
 * additive only: a new optional field, never a renamed or removed one, so the shape can be
 * published unchanged if the delivery ever moves out of process.
 */

import type { ContestEntryStatus, ContestStatus, ProviderCode, ProviderRowRef, ProviderSyncStart, SeasonScheduleState, SeasonSlotStatus, SportEvent, SportEventStatus } from '@poolmaster/shared/domain';

export const DomainEventType = {
  /** A sport event's status moved (`EventLifecycleService.applySportEventStatusTransition`). */
  SPORT_EVENT_STATUS_CHANGED: 'SPORT_EVENT_STATUS_CHANGED',
  /** A sport event's start moved, by an admin's edit that tells its leagues; each handler decides which statuses it acts on. */
  SPORT_EVENT_RESCHEDULED: 'SPORT_EVENT_RESCHEDULED',
  /**
   * What a sport event's boards are computed from changed: a score, a result, a standing, its
   * field, its games or its own details. Every results, field and bracket write of the event says so.
   */
  SPORT_EVENT_RESULTS_CHANGED: 'SPORT_EVENT_RESULTS_CHANGED',
  /**
   * A sport event's games were loaded, rescheduled, paired or moved to another event: what its
   * slots' tiebreaker games are chosen from (#2048). Said by every bracket write that loads or
   * edits matches, and by the score sync when it marks a game moved. A score is not one.
   */
  SPORT_EVENT_GAMES_CHANGED: 'SPORT_EVENT_GAMES_CHANGED',
  /**
   * A root admin's bracket write loaded, added, timed or paired an event's games: its slot dates,
   * lock times and tiebreaker games follow by job. Said beside SPORT_EVENT_GAMES_CHANGED.
   */
  SPORT_EVENT_BRACKET_WRITTEN: 'SPORT_EVENT_BRACKET_WRITTEN',
  /**
   * A feed's load placed Games of an event that takes scores whose kickoffs are already behind the
   * scores window (`scoresDueSince`, #3278): the sync tick never polls such a Game, so its scores are
   * read at once. Said by the bracket service's feed loads, with the Games' own write.
   */
  GAMES_PLACED_PAST_SCORES_WINDOW: 'GAMES_PLACED_PAST_SCORES_WINDOW',
  /**
   * A results write left a feed-synced event with a match its field sync can now place (#3724,
   * #3734): the round before an open reseeded round is complete, a winner set the last open side
   * of a match whose Game holds no id at the field's provider, or a corrected result replaced a team
   * on a match, whose game a feed may re-issue under a new id (#3770) (`matchesPlaceableAfter`). A match is
   * linked to a feed game only by a field sync, once both its sides are set, so the event's field
   * is read again. Said by the match result write, a provider's or an admin's alike.
   */
  MATCHES_PLACEABLE: 'MATCHES_PLACEABLE',
  /**
   * A game of a sport event was decided: its result is in, a period score came after it, or it was
   * cancelled. Said by the match result write, an admin's or a provider's alike.
   */
  GAME_DECIDED: 'GAME_DECIDED',
  /**
   * A result put a team on a later match's side of a sport event (#3913): a first result sent its
   * winner, or its loser where a loser plays on, or a corrected result replaced the team sent before.
   * It is the first kind of event no writer raises itself: the derivations' results step raises it,
   * once per event in the writer's unit of work, from the match result write's own report
   * (`EventWrite.SIDES_CHANGED`), an admin's or a provider's alike. It decides nothing itself, so a
   * final that sends nobody on, or a corrected score that keeps the winner, says nothing.
   */
  MATCH_SIDES_CHANGED: 'MATCH_SIDES_CHANGED',
  /**
   * A game of a sport event moved to CANCELLED, or out of it (#3913): cancelled, called off with its
   * round, put back on the schedule, or given a result after the feed cancelled it. Raised like
   * `MATCH_SIDES_CHANGED`, by the derivations' results step once per event in the writer's unit of
   * work, from its writer's own report (`EventWrite.GAMES_CANCELLED`, which each cancel path makes
   * for either direction); never by the writer itself.
   */
  GAME_CANCELLATIONS_CHANGED: 'GAME_CANCELLATIONS_CHANGED',
  /**
   * One Game of a match was decided (#2019): it was completed or cancelled, or a score came after it
   * was completed. Said by the match result write, an admin's or a provider's alike, for a single
   * game's one Game, by its id, so what follows (the squares contests on it settling) never finds
   * the Game by its place in the match. A series result says it for none: no series takes squares.
   */
  MATCH_GAME_DECIDED: 'MATCH_GAME_DECIDED',
  /**
   * A contest entry's week of picks for one event moved status: submitted, or sent back to draft by
   * a change its picks no longer pass (`PredictionService`). A pick saved without moving it is not one.
   */
  CONTEST_ENTRY_SLOT_STATUS_CHANGED: 'CONTEST_ENTRY_SLOT_STATUS_CHANGED',
  /** A contest's status moved (`ContestLifecycle`), one event per contest a guarded write moves. */
  CONTEST_STATUS_CHANGED: 'CONTEST_STATUS_CHANGED',
  /** A provider's field sync wrote a sport event's field (`IngestionPersistence.persistEventDetailWithDiagnostics`). */
  SPORT_EVENT_FIELD_SYNCED: 'SPORT_EVENT_FIELD_SYNCED',
  /**
   * A provider's feed ids in a sport league were mapped to participants: by a root admin's bind,
   * a finding's Map participant fix, or a roster or field sync creating the participant (#2069).
   */
  PARTICIPANT_PROVIDER_MAPPED: 'PARTICIPANT_PROVIDER_MAPPED',
  /**
   * Participants' names, or another of their own facts a board shows, were written with new values
   * (#3910; `SHOWN_ON_BOARDS`): by a root admin's entry or edit, the participants
   * sync, or a roster sync's rename. Said by each writer with its write, only for the participants
   * whose shown facts it changed: a ranking or status write says nothing.
   */
  PARTICIPANT_NAMES_CHANGED: 'PARTICIPANT_NAMES_CHANGED',
  /**
   * The feed postponed games of the event, or moved them out of it to another week (#2016): the
   * live scores write's. Picks on them are voided.
   */
  GAMES_POSTPONED_OR_MOVED: 'GAMES_POSTPONED_OR_MOVED',
  /**
   * The void of an event's unplayed games voided picks of the contest (#2916): weeks it left short
   * go back to draft while their picks are open. One event per contest the void reached.
   */
  GAME_PICKS_VOIDED: 'GAME_PICKS_VOIDED',
  /**
   * Event slots' tiebreaker games were replaced by other Games (#2016): by the rule after a schedule
   * change or a lost game, or by a root admin's choice (`SlotTiebreakerService`). A slot given its
   * first tiebreaker game, or left with none, is not one: no guess was made on a game.
   */
  SLOT_TIEBREAKER_GAMES_CHANGED: 'SLOT_TIEBREAKER_GAMES_CHANGED',
  /** A Season slot's status moved (#2013), by the slot status refresh's guarded write or a root admin's. */
  SEASON_SLOT_STATUS_CHANGED: 'SEASON_SLOT_STATUS_CHANGED',
  /**
   * The lock-time job moved the lock of some of an event's Season slots or Games (#3078): set first,
   * or moved earlier or later while it was still ahead. Said by `LockTimeService`, the one writer of
   * locks, in the same write, naming each lock written beside the one it replaced. Contests'
   * deadlines are their locks, so their go-live and entry reminders are worked out again from it,
   * and a lock that moved from one it had tells the contests whose closing time it moved (#3440).
   */
  CONTEST_LOCKS_MOVED: 'CONTEST_LOCKS_MOVED',
  /**
   * The composite score writer wrote some Games' player scores (#2028): a box score write scored the
   * Games it changed in its unit of work (#3118), or a rating run asked for Games scored under the league's composite. Said by `GamePlayerScoreService`.
   */
  GAME_PLAYER_SCORES_WRITTEN: 'GAME_PLAYER_SCORES_WRITTEN',
  /**
   * The field sync created, moved or withdrew player rows of a draft event's field (#2028). Said by
   * `writePlayerFieldRows`.
   */
  PLAYER_FIELD_ROWS_WRITTEN: 'PLAYER_FIELD_ROWS_WRITTEN',
  /**
   * The rating job wrote a league's player ratings (#2028), naming the window Games it found with
   * stat rows but no scores under the league's composite. Said by `PlayerRatingService`.
   */
  PLAYER_RATINGS_WRITTEN: 'PLAYER_RATINGS_WRITTEN',
  /**
   * A settle replaced one contest's saved results on a corrected slot and something saved changed
   * (18.B, #4553): its standings, totals or finishes. Said by `ContestSettlementService`, in the
   * unit of work of the settle.
   */
  CONTEST_RESULTS_CORRECTED: 'CONTEST_RESULTS_CORRECTED',
  /**
   * A settle froze one contest's standings for the slots it played in one event (#1973, #3113):
   * that contest's boards change, and the event's live contests may have a standings moment due.
   * A contest's fact, not the event's: it moves no results version and takes no event lock
   * (architecture ruling 12-23, PR 3649). Said by `ContestSettlementService` with each standings write.
   */
  CONTEST_EVENT_STANDINGS_FROZEN: 'CONTEST_EVENT_STANDINGS_FROZEN',
  /**
   * A result or a player's stats changed in a Season slot whose contests have settled (#3060): the
   * settled standings are behind the feed. Said by `ProviderSyncFindingService` as it raises the
   * slot's RESULT_CHANGED_AFTER_SETTLEMENT or STATS_CHANGED_AFTER_SETTLEMENT finding, before the
   * change is written.
   */
  SETTLED_SLOT_CORRECTED: 'SETTLED_SLOT_CORRECTED',
  /**
   * A root admin named another lock profile for a sport league (#3080): the locks of its events
   * with a lock still ahead, or none yet, are worked out again by the new profile.
   */
  SPORT_LEAGUE_LOCK_PROFILE_CHANGED: 'SPORT_LEAGUE_LOCK_PROFILE_CHANGED',
  /** A root admin added a sport league's next Season (#1995): its slate is to be read. */
  SPORT_LEAGUE_SEASON_CREATED: 'SPORT_LEAGUE_SEASON_CREATED',
  /**
   * Whether a Season's schedule is complete changed (#2644): stated by its feed or a root admin, or
   * cleared by a removed fill. Said by `SeasonScheduleStateService`, the one writer, in the write.
   * A Season stated complete can crown its all-slots cups.
   */
  SEASON_SCHEDULE_STATE_CHANGED: 'SEASON_SCHEDULE_STATE_CHANGED',
  /**
   * A root admin's save or reset of the email settings changed the entry reminder hours (#1366):
   * each open and live contest's next reminder was worked out from the old hours.
   */
  ENTRY_REMINDER_HOURS_CHANGED: 'ENTRY_REMINDER_HOURS_CHANGED',
  /** A commissioner pressed "Send reminder" on a contest (#4109): its send row was written. */
  CONTEST_ENTRY_REMINDER_SENT: 'CONTEST_ENTRY_REMINDER_SENT',
  /**
   * A Sweepstakes was drawn (#601): every entry was dealt its picks and submitted. Said by
   * `SelectionService.recordDraw`, the one writer, with the draw, for a commissioner's and the
   * automatic one alike; a draw another caller recorded first is not one.
   */
  SWEEPSTAKES_DRAWN: 'SWEEPSTAKES_DRAWN',
  /**
   * A league's championship year closed (#2666): its standings are stored and its results stand.
   * Said by the year-end job's close (`ChampionshipYearCloseService`), once per league and year; a
   * closed year whose standings are stored later is not one.
   */
  LEAGUE_CHAMPIONSHIP_YEAR_CLOSED: 'LEAGUE_CHAMPIONSHIP_YEAR_CLOSED',
  /**
   * Someone joined a league (#3446): their membership was made or made active again, by accepting a
   * league invitation or by being seated as a team's co-owner. Said by the join's transaction.
   */
  LEAGUE_MEMBER_JOINED: 'LEAGUE_MEMBER_JOINED',
  /**
   * Sport events were created (#3874, #3884): a sync's or a document load's new editions. Said by
   * `SportEventService.createEditions`, the one writer of new events, with their write.
   */
  SPORT_EVENTS_CREATED: 'SPORT_EVENTS_CREATED',
  /**
   * A sport event's own details were written with new values (#3884): its name, venue or location,
   * by its feed or a root admin. Said by `EventFactEntries`, the one writer of those facts, and by
   * the event edit for the name its competition or slot gives it; a write that sends every value as
   * it was is not one. Its start is SPORT_EVENT_RESCHEDULED's.
   */
  SPORT_EVENT_DETAILS_CHANGED: 'SPORT_EVENT_DETAILS_CHANGED',
  /**
   * Season slots' dates moved (#3884): their start or end, from their games or the feed's dates, or
   * a root admin's start or window. Said by the one writer of each: `SeasonSlotDatesService` for the
   * sync's dates, `SeasonSlotStartService` and `SeasonSlotWindowService` for an admin's. A slot's
   * lock that moves with it is CONTEST_LOCKS_MOVED's, which a lock writer says; a date can move with
   * no lock (its end, or a slot with no lock yet), so this says every move.
   */
  SEASON_SLOT_DATES_MOVED: 'SEASON_SLOT_DATES_MOVED',
  /**
   * A provider's field sync changed a sport event's field rows (#3884): a row made, a value moved, or
   * a team withdrawn. Said by `IngestionPersistence`'s field write; a sync that finds every row as it
   * was is SPORT_EVENT_FIELD_SYNCED alone, which every field sync says.
   */
  SPORT_EVENT_FIELD_CHANGED: 'SPORT_EVENT_FIELD_CHANGED',
  /**
   * A Season slot's bracket seats changed (#3896): a seat's team or Season-set group, or where its
   * play-in matches send their teams. Said by `BracketSeatService`, the one writer of both, when
   * its write changes something; what an offer's bracket checks read of the seats.
   */
  SEASON_SLOT_SEATS_CHANGED: 'SEASON_SLOT_SEATS_CHANGED',
  /**
   * A sport event was deleted (#3895): a root admin's delete of an event no contest runs on. Said by
   * `SportEventService.deleteEvent`, its one caller; a draft's slot an event page offers names it.
   */
  SPORT_EVENT_DELETED: 'SPORT_EVENT_DELETED',
  /**
   * An event slot's player tier set was built (#3921): written once, by `PlayerTierSetService`, the
   * one writer, only when it writes the set (never when another run built it first). A tiered or
   * budget offer opens on its start slot's set.
   */
  PLAYER_TIER_SET_BUILT: 'PLAYER_TIER_SET_BUILT',
} as const;
export type DomainEventType = (typeof DomainEventType)[keyof typeof DomainEventType];

export interface SportEventStatusChanged {
  type: typeof DomainEventType.SPORT_EVENT_STATUS_CHANGED;
  /** The event as it stood before the change, so no handler reads it again. */
  sportEvent: Pick<SportEvent, 'id' | 'sportLeagueId' | 'startDate'>;
  from: SportEventStatus;
  to: SportEventStatus;
}

export interface SportEventRescheduled {
  type: typeof DomainEventType.SPORT_EVENT_RESCHEDULED;
  /** The event with its new start. */
  sportEvent: Pick<SportEvent, 'id' | 'startDate' | 'status'>;
  /**
   * The feed moved the start again within the email settings' gap of the members being told of an
   * earlier move (#1735): the change email waits, but every other follow-up (a reopen) still runs.
   * Always false for an admin's move.
   */
  membersToldRecently: boolean;
}

export interface MatchesPlaceable {
  type: typeof DomainEventType.MATCHES_PLACEABLE;
  sportEventId: string;
}

export interface SportEventResultsChanged {
  type: typeof DomainEventType.SPORT_EVENT_RESULTS_CHANGED;
  sportEventId: string;
}

export interface SportEventGamesChanged {
  type: typeof DomainEventType.SPORT_EVENT_GAMES_CHANGED;
  sportEventId: string;
}

export interface SportEventBracketWritten {
  type: typeof DomainEventType.SPORT_EVENT_BRACKET_WRITTEN;
  sportEventId: string;
}

export interface GamesPlacedPastScoresWindow {
  type: typeof DomainEventType.GAMES_PLACED_PAST_SCORES_WINDOW;
  sportEventId: string;
  /** How the event's scores provider's syncs start: only one the clock starts has the app queue its reads (#3393). */
  scoresSyncStart: ProviderSyncStart;
}

export interface GameDecided {
  type: typeof DomainEventType.GAME_DECIDED;
  sportEventId: string;
  /** The game, a `SportEventRoundMatch`. */
  sportEventRoundMatchId: string;
  /** When it was decided. */
  decidedAt: Date;
}

export interface MatchSidesChanged {
  type: typeof DomainEventType.MATCH_SIDES_CHANGED;
  sportEventId: string;
}

export interface GameCancellationsChanged {
  type: typeof DomainEventType.GAME_CANCELLATIONS_CHANGED;
  sportEventId: string;
}

export interface MatchGameDecided {
  type: typeof DomainEventType.MATCH_GAME_DECIDED;
  sportEventId: string;
  /** The Game decided, a `SportEventRoundMatchGame`. */
  sportEventRoundMatchGameId: string;
  /** When it was decided: the moment the squares contests on it settle at. */
  decidedAt: Date;
}


export interface ContestEntrySlotStatusChanged {
  type: typeof DomainEventType.CONTEST_ENTRY_SLOT_STATUS_CHANGED;
  /** The entry's row for one covered slot of its contest, by its ids (#2016). */
  contestEntrySlot: { contestId: string; contestEntryId: string; contestSeasonSlotId: string };
  from: ContestEntryStatus;
  to: ContestEntryStatus;
}

export interface ContestStatusChanged {
  type: typeof DomainEventType.CONTEST_STATUS_CHANGED;
  contest: { id: string };
  /**
   * The statuses the guarded write moves the contest from: it was in one of them, and a contest
   * in none is left where it is and queues nothing. A batch write cannot say which one each row
   * was in, so a handler reads `from` as the guard set: it acts on a move whose guard names the
   * status it reacts to, which assumes the guard names only statuses with the same follow-ups
   * (going live is from OPEN alone).
   */
  from: readonly ContestStatus[];
  to: ContestStatus;
  /**
   * The sport event whose change moved the contest, when one did: its start took it live. A contest its commissioner opens carries the event of its first
   * covered slot, whose cutoff it goes live at (#2927).
   */
  sportEventId?: string;
}

export interface SportEventFieldSynced {
  type: typeof DomainEventType.SPORT_EVENT_FIELD_SYNCED;
  /** The event whose field was written, as the sync read it. Its games are written in the same unit of work (#3061). */
  sportEvent: Pick<SportEvent, 'id' | 'status'>;
  /** The Provider row the sync's feed scope joined (#3406, #3421): what the follow-up's findings are raised against. */
  provider: ProviderRowRef;
}

export interface ParticipantNamesChanged {
  type: typeof DomainEventType.PARTICIPANT_NAMES_CHANGED;
  /** The participants whose shown facts the write changed, at least one. */
  participantIds: readonly string[];
}

export interface ParticipantProviderMapped {
  type: typeof DomainEventType.PARTICIPANT_PROVIDER_MAPPED;
  sportLeagueId: string;
  /** The Provider row whose feed ids were mapped. */
  provider: ProviderRowRef;
  /** The feed's participant ids now mapped, at least one. */
  externalIds: readonly string[];
}

export interface GamesPostponedOrMoved {
  type: typeof DomainEventType.GAMES_POSTPONED_OR_MOVED;
  sportEventId: string;
}

export interface GamePicksVoided {
  type: typeof DomainEventType.GAME_PICKS_VOIDED;
  sportEventId: string;
  contestId: string;
}

/** One slot's tiebreaker game replaced by another. */
export interface SlotTiebreakerGameChange {
  /** The Season slot. */
  seasonSlotId: string;
  /** The new tiebreaker game, a `SportEventRoundMatchGame`. */
  tiebreakerGameId: string;
}

export interface SlotTiebreakerGamesChanged {
  type: typeof DomainEventType.SLOT_TIEBREAKER_GAMES_CHANGED;
  sportEventId: string;
  /** Each slot of the event whose game was replaced, at least one. */
  slots: readonly SlotTiebreakerGameChange[];
}

export interface SeasonSlotStatusChanged {
  type: typeof DomainEventType.SEASON_SLOT_STATUS_CHANGED;
  /** The event that plays the slot; null for a slot no event plays, which only a root admin moves (#2644). */
  sportEventId: string | null;
  /** The slot's sport league. */
  sportLeagueId: string;
  /** A test slot (`isTestData`), which no rating counts. */
  isTestSlot: boolean;
  /** The Season slot (`SportLeagueSeasonCompetitionSlot`). */
  seasonSlotId: string;
  /** The Season competition the slot is in, whose status follows its slots' (#2158). */
  seasonCompetitionId: string;
  from: SeasonSlotStatus;
  to: SeasonSlotStatus;
  /** When the slot moved: a finished slot's contests settle at it (18.A). */
  changedAt: Date;
}

export interface ContestLocksMoved {
  type: typeof DomainEventType.CONTEST_LOCKS_MOVED;
  sportEventId: string;
  /**
   * Each slot lock written, with the one it replaced (#3440): null for a slot's first lock. The
   * lock-moved notice tells a contest only when a lock it had moved, not when one was first set.
   */
  slotLocks: ReadonlyArray<{ seasonSlotId: string; locksAt: Date; previousLocksAt: Date | null }>;
  /** Each Game lock written, with the one it replaced: null for a Game's first lock. */
  gameLocks: ReadonlyArray<{ gameId: string; locksAt: Date; previousLocksAt: Date | null }>;
}

/** Games whose player scores were written (#2028). */
export interface GamePlayerScoresWritten {
  type: typeof DomainEventType.GAME_PLAYER_SCORES_WRITTEN;
  sportLeagueId: string;
  /**
   * Whether any of the Games is in a COMPLETED Season slot that is not test data, so a rating
   * window may hold it. A Game still being played is not.
   */
  inRatingWindow: boolean;
  /**
   * The events of the Games a contest not yet final scores (#2681): each one's live boards are
   * computed from these scores. Empty when only the league's own profile reads them.
   */
  contestScoredSportEventIds: readonly string[];
}

/** Player rows of an event's field were written (#2028). */
export interface PlayerFieldRowsWritten {
  type: typeof DomainEventType.PLAYER_FIELD_ROWS_WRITTEN;
  sportLeagueId: string;
  sportEventId: string;
}

/** A league's player ratings were written (#2028). */
export interface PlayerRatingsWritten {
  type: typeof DomainEventType.PLAYER_RATINGS_WRITTEN;
  sportLeagueId: string;
  /** Each event with the window Games of it that have stat rows but no scores under the composite. */
  unscoredGames: readonly { sportEventId: string; sportEventRoundMatchGameIds: readonly string[] }[];
  /**
   * The league's provider, when a window Game has no stat rows at all and a provider syncs the
   * league: its box scores are read again from that provider (#2029). Null when nothing is missing.
   */
  missingHistoryProviderCode: ProviderCode | null;
  /**
   * The Season slot the ratings are as of (#2028): the league's latest completed slot, or null for
   * none. The slot right after it is due its player set from them (#2030).
   */
  asOfSeasonSlotId: string | null;
  /**
   * When the run rated them (#2688): a set is built only from ratings run after the slot's
   * Games' final box scores were scored.
   */
  ratedAt: Date;
}

/** A settle replaced one contest's saved results on a corrected slot, and something saved changed (18.B, #4553). */
export interface ContestResultsCorrected {
  type: typeof DomainEventType.CONTEST_RESULTS_CORRECTED;
  contestId: string;
  /** The Season slot settled again, which the commissioners' email names. */
  seasonSlotId: string;
  /** The slot's results revision the contest settled at: its follow-ups are queued once per contest, slot and revision. */
  resultsRevision: number;
}

/** A settle froze one contest's standings for one event's slots (#3113). */
export interface ContestEventStandingsFrozen {
  type: typeof DomainEventType.CONTEST_EVENT_STANDINGS_FROZEN;
  contestId: string;
  sportEventId: string;
}

/** A settled Season slot's result or stats changed (#3060). */
export interface SportEventsCreated {
  type: typeof DomainEventType.SPORT_EVENTS_CREATED;
  /** The events created, at least one. */
  sportEventIds: readonly string[];
}

export interface SportEventDetailsChanged {
  type: typeof DomainEventType.SPORT_EVENT_DETAILS_CHANGED;
  sportEventId: string;
}

export interface SportEventFieldChanged {
  type: typeof DomainEventType.SPORT_EVENT_FIELD_CHANGED;
  sportEventId: string;
}

export interface PlayerTierSetBuilt {
  type: typeof DomainEventType.PLAYER_TIER_SET_BUILT;
  sportEventId: string;
  sportEventSlotId: string;
}

export interface SportEventDeleted {
  type: typeof DomainEventType.SPORT_EVENT_DELETED;
  sportEventId: string;
}

export interface SeasonSlotSeatsChanged {
  type: typeof DomainEventType.SEASON_SLOT_SEATS_CHANGED;
  seasonSlotId: string;
}

export interface SeasonSlotDatesMoved {
  type: typeof DomainEventType.SEASON_SLOT_DATES_MOVED;
  /** The Season slots whose dates moved, at least one. */
  seasonSlotIds: readonly string[];
}

export interface SettledSlotCorrected {
  type: typeof DomainEventType.SETTLED_SLOT_CORRECTED;
  seasonSlotId: string;
  /** The event the slot is played in, which the Re-settle's jobs are scoped to. */
  sportEventId: string;
  /** When the change was seen: the Re-settle runs a quiet window after it. */
  correctedAt: Date;
}

export interface EntryReminderHoursChanged {
  type: typeof DomainEventType.ENTRY_REMINDER_HOURS_CHANGED;
}

export interface ContestEntryReminderSent {
  type: typeof DomainEventType.CONTEST_ENTRY_REMINDER_SENT;
  /** The send (`ContestEntryReminderSend`), which names its contest and slot. */
  contestEntryReminderSendId: string;
}

export interface SweepstakesDrawn {
  type: typeof DomainEventType.SWEEPSTAKES_DRAWN;
  contestId: string;
  /** The event the draw dealt: its field, or the first event of a contest covering a whole Season. */
  sportEventId: string;
}

export interface SportLeagueSeasonCreated {
  type: typeof DomainEventType.SPORT_LEAGUE_SEASON_CREATED;
  sportLeagueId: string;
  /** The new Season (`SportLeagueSeason`). */
  sportLeagueSeasonId: string;
  /** What starts the league's selected provider's syncs (`Provider.syncStart`, #3393): the clock, or a loaded document. */
  syncStart: ProviderSyncStart;
}

export interface SportLeagueLockProfileChanged {
  type: typeof DomainEventType.SPORT_LEAGUE_LOCK_PROFILE_CHANGED;
  sportLeagueId: string;
  /** The lock profiles (`PlatformLockProfile`) before and after. */
  fromPlatformLockProfileId: string;
  toPlatformLockProfileId: string;
  /**
   * The league's events the change can move a lock of: those with a lock still ahead or none yet,
   * read once by the writer (`LockTimeService.lockProfileChange`), which answers its consequence
   * from the same read.
   */
  sportEventIds: readonly string[];
}

export interface SeasonScheduleStateChanged {
  type: typeof DomainEventType.SEASON_SCHEDULE_STATE_CHANGED;
  sportLeagueId: string;
  /** The Season (`SportLeagueSeason`). */
  sportLeagueSeasonId: string;
  /** Null while no source had said, or once a removed fill cleared it. */
  from: SeasonScheduleState | null;
  to: SeasonScheduleState | null;
  changedAt: Date;
}

export interface LeagueChampionshipYearClosed {
  type: typeof DomainEventType.LEAGUE_CHAMPIONSHIP_YEAR_CLOSED;
  leagueId: string;
  championshipYear: number;
}

export interface LeagueMemberJoined {
  type: typeof DomainEventType.LEAGUE_MEMBER_JOINED;
  leagueId: string;
  /** The joiner: one membership per person per league, so the two name it. */
  userId: string;
  /**
   * The league invitation the joiner accepted, whose welcome email they are sent (#3646); null for
   * a join with no league invitation of its own, as a squad's co-owner seated by its invitation.
   */
  leagueInvitationId: string | null;
}

/** Every domain event: one member per entity change, discriminated by `type`. */
export type DomainEvent = SportEventStatusChanged | SportEventRescheduled | SportEventResultsChanged | MatchesPlaceable | SportEventGamesChanged | SportEventBracketWritten | GamesPlacedPastScoresWindow | GameDecided | MatchGameDecided | ContestEntrySlotStatusChanged | ContestStatusChanged | SportEventFieldSynced | ParticipantProviderMapped | ParticipantNamesChanged | GamesPostponedOrMoved | ContestLocksMoved | GamePicksVoided | SlotTiebreakerGamesChanged | SeasonSlotStatusChanged | GamePlayerScoresWritten | PlayerFieldRowsWritten | PlayerRatingsWritten | ContestResultsCorrected | ContestEventStandingsFrozen | SettledSlotCorrected | SportLeagueSeasonCreated | SportLeagueLockProfileChanged | SeasonScheduleStateChanged | EntryReminderHoursChanged | ContestEntryReminderSent | SweepstakesDrawn | LeagueChampionshipYearClosed | LeagueMemberJoined | SportEventsCreated | SportEventDetailsChanged | SeasonSlotDatesMoved | SportEventFieldChanged | SeasonSlotSeatsChanged | SportEventDeleted | PlayerTierSetBuilt | MatchSidesChanged | GameCancellationsChanged;

/** The member of `DomainEvent` whose type is `T`. */
export type DomainEventOf<T extends DomainEventType> = Extract<DomainEvent, { type: T }>;

/**
 * A change to a result a board reads (#3113): raised only by the event derivations' results step
 * (`EventDerivations`), with the new version of each event's results in the same write, so a
 * writer cannot raise one without the version moving, or move the version without raising it. A
 * writer reports it to `afterWrite`; `DomainEvents.collect` does not take it.
 */
export type ResultChange = GameDecided | SportEventResultsChanged | GamePlayerScoresWritten | MatchSidesChanged | GameCancellationsChanged;

/** Every domain event a writer raises itself: all but a `ResultChange`. */
export type WriterDomainEvent = Exclude<DomainEvent, ResultChange>;
