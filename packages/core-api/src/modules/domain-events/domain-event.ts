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

import type { ContestEntryStatus, ContestStatus, ProviderCode, SeasonCompetitionStatus, SeasonSlotStatus, SportEvent, SportEventStatus } from '@poolmaster/shared/domain';
import type { ProviderScheduledGame } from '../ingestion/core/provider-interface';

export const DomainEventType = {
  /** A sport event's status moved (`EventLifecycleService.applySportEventStatusTransition`). */
  SPORT_EVENT_STATUS_CHANGED: 'SPORT_EVENT_STATUS_CHANGED',
  /** A sport event's start moved, by an admin's edit that tells its leagues; each handler decides which statuses it acts on. */
  SPORT_EVENT_RESCHEDULED: 'SPORT_EVENT_RESCHEDULED',
  /**
   * The league events sync found an event's start where the feed left it after a move members were
   * not told of (#1735): a start that may have settled away from the one they were last told. A sync-run
   * outcome (what the run observed), not a model change: no row changes when a start settles. Said by
   * `LeagueEventsSync` with its run's completion, one event per such event, so each is told in a job
   * of its own (#3150).
   */
  SPORT_EVENT_START_SETTLED: 'SPORT_EVENT_START_SETTLED',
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
   * A game of a sport event was decided: its result is in, a period score came after it, or it was
   * cancelled. Said by the match result write, an admin's or a provider's alike.
   */
  GAME_DECIDED: 'GAME_DECIDED',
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
   * What a sport event's slot statuses are computed from may have moved (#2013): a Match's status,
   * written with its Games when one starts, finishes or is cancelled, or the feed's call that a
   * stroke-play event is final. Said by every writer of a Match's status, from the feed or a test
   * slot's result routes alike; the refresh writes only a slot that moved.
   */
  MATCH_STATUS_CHANGED: 'MATCH_STATUS_CHANGED',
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
  /** A Season competition's status moved (#2158), by its status refresh's guarded write. */
  SEASON_COMPETITION_STATUS_CHANGED: 'SEASON_COMPETITION_STATUS_CHANGED',
  /**
   * The feed moved Season slots that events play to a later start (#2015): the league events
   * sync's write of the slots' dates. A slot moved earlier, or dated for the first time, is not one.
   */
  SEASON_SLOTS_RESCHEDULED: 'SEASON_SLOTS_RESCHEDULED',
  /**
   * A root admin set a Season slot's date window (#2149): the window service's write. A slot with no
   * Game lock or start locks by its window (#3078), so its event's locks are worked out again.
   */
  SEASON_SLOT_WINDOW_SET: 'SEASON_SLOT_WINDOW_SET',
  /**
   * Sport events were made on their Season slots (#3078): a root admin's test event, or the events
   * sync's new editions. Their slots and Games have no lock until the lock-time job works them out.
   */
  SPORT_EVENTS_CREATED: 'SPORT_EVENTS_CREATED',
  /**
   * The lock-time job moved the lock of some of an event's Season slots or Games (#3078): set first,
   * or moved earlier or later while it was still ahead. Said by `LockTimeService`, the one writer of
   * locks, in the same write. Contests' deadlines are their locks, so their go-live and entry
   * reminders are worked out again from it.
   */
  CONTEST_LOCKS_MOVED: 'CONTEST_LOCKS_MOVED',
  /**
   * A Season slot no event plays and no contest covers was cancelled because its feed lists no game
   * in it (#2030, 26.4c): a rating window's calendar week the read found empty, such as a week after
   * the regular season ends. Said by `SlotStatusService.cancelUnplayedWeek`. Unlike
   * SEASON_SLOT_STATUS_CHANGED it names no event, since the slot has none.
   */
  SEASON_SLOT_FOUND_UNPLAYED: 'SEASON_SLOT_FOUND_UNPLAYED',
  /**
   * A root admin switched a sport event's automatic lifecycle back on (#2013): its Matches went on
   * while it held its slots, so its slots and it may be behind them. Said by the event edit.
   */
  SPORT_EVENT_AUTO_LIFECYCLE_SWITCHED_ON: 'SPORT_EVENT_AUTO_LIFECYCLE_SWITCHED_ON',
  /**
   * The box score writer rewrote some Games' player stat rows (#2027): what the feed sent differs
   * from what was kept. Said by `GamePlayerStatWriter`.
   */
  GAME_PLAYER_STATS_CHANGED: 'GAME_PLAYER_STATS_CHANGED',
  /**
   * The composite score writer wrote some Games' player scores (#2028): a box score changed, or a
   * rating run asked for Games scored under the league's composite. Said by `GamePlayerScoreService`.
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
   * A Re-settle settled one contest again (18.B): its standings, totals and finishes may have
   * changed. Said by `SlotResettleService` with the contest's `resettledAt`.
   */
  CONTEST_RESULTS_CORRECTED: 'CONTEST_RESULTS_CORRECTED',
  /**
   * A result or a player's stats changed in a Season slot whose contests have settled (#3060): the
   * settled standings are behind the feed. Said by `ProviderSyncFindingService` as it raises the
   * slot's RESULT_CHANGED_AFTER_SETTLEMENT or STATS_CHANGED_AFTER_SETTLEMENT finding, before the
   * change is written.
   */
  SETTLED_SLOT_CORRECTED: 'SETTLED_SLOT_CORRECTED',
  /** A root admin added a sport league's next Season (#1995): its slate is to be read. */
  SPORT_LEAGUE_SEASON_CREATED: 'SPORT_LEAGUE_SEASON_CREATED',
  /**
   * A root admin's save or reset of the email settings changed the entry reminder hours (#1366):
   * each open and live contest's next reminder was worked out from the old hours.
   */
  ENTRY_REMINDER_HOURS_CHANGED: 'ENTRY_REMINDER_HOURS_CHANGED',
  /**
   * A league's championship year closed (#2666): its standings are stored and its results stand.
   * Said by the year-end job's close (`ChampionshipYearCloseService`), once per league and year; a
   * closed year whose standings are stored later is not one.
   */
  LEAGUE_CHAMPIONSHIP_YEAR_CLOSED: 'LEAGUE_CHAMPIONSHIP_YEAR_CLOSED',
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
  previousStart: Date;
  /**
   * The feed moved the start again within the email settings' gap of the members being told of an
   * earlier move (#1735): the change email waits, but every other follow-up (a reopen) still runs.
   * Always false for an admin's move.
   */
  membersToldRecently: boolean;
}

export interface SportEventStartSettled {
  type: typeof DomainEventType.SPORT_EVENT_START_SETTLED;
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

export interface GameDecided {
  type: typeof DomainEventType.GAME_DECIDED;
  sportEventId: string;
  /** The game, a `SportEventRoundMatch`. */
  sportEventRoundMatchId: string;
  /** When it was decided. */
  decidedAt: Date;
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
   * (going live is from OPEN alone, a reopen from ACTIVE alone).
   */
  from: readonly ContestStatus[];
  to: ContestStatus;
  /**
   * The sport event whose change moved the contest, when one did: its start took it live, or its
   * later start reopened it. A contest its commissioner opens carries the event of its first
   * covered slot, whose cutoff it goes live at (#2927).
   */
  sportEventId?: string;
  /** The contest's start as the move sets it: when a reopened contest's picks close again. */
  startsAt?: Date;
}

export interface SportEventFieldSynced {
  type: typeof DomainEventType.SPORT_EVENT_FIELD_SYNCED;
  /** The event whose field was written, as the sync read it. */
  sportEvent: Pick<SportEvent, 'id' | 'status'>;
  /** The provider and its event id the field came from. */
  providerId: string;
  externalId: string;
  /** The provider's games of the event that came with the field, when it listed any (domain-model-concepts §1 *The sync owns events*, #1728). */
  games?: readonly ProviderScheduledGame[];
}

export interface ParticipantProviderMapped {
  type: typeof DomainEventType.PARTICIPANT_PROVIDER_MAPPED;
  sportLeagueId: string;
  /** The Provider row whose feed ids were mapped. */
  providerId: string;
  /** The feed's participant ids now mapped, at least one. */
  externalIds: readonly string[];
}

export interface MatchStatusChanged {
  type: typeof DomainEventType.MATCH_STATUS_CHANGED;
  sportEventId: string;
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
  /** When the new game starts: guesses on the slot stay open until then. Null while it has no start. */
  gameStartsAt: Date | null;
}

export interface SlotTiebreakerGamesChanged {
  type: typeof DomainEventType.SLOT_TIEBREAKER_GAMES_CHANGED;
  sportEventId: string;
  /** Each slot of the event whose game was replaced, at least one. */
  slots: readonly SlotTiebreakerGameChange[];
}

export interface SeasonSlotStatusChanged {
  type: typeof DomainEventType.SEASON_SLOT_STATUS_CHANGED;
  sportEventId: string;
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

/** A Season competition's status moved (#2158). */
export interface SeasonCompetitionStatusChanged {
  type: typeof DomainEventType.SEASON_COMPETITION_STATUS_CHANGED;
  sportLeagueId: string;
  /** The Season competition (`SportLeagueSeasonCompetition`). */
  seasonCompetitionId: string;
  /** Its Season phase, whose status follows its competitions'. */
  seasonPhaseId: string;
  from: SeasonCompetitionStatus;
  to: SeasonCompetitionStatus;
}

export interface SportEventAutoLifecycleSwitchedOn {
  type: typeof DomainEventType.SPORT_EVENT_AUTO_LIFECYCLE_SWITCHED_ON;
  sportEventId: string;
}

/** A Season slot's window, as a root admin set it. */
export interface SeasonSlotWindowSet {
  type: typeof DomainEventType.SEASON_SLOT_WINDOW_SET;
  seasonSlotId: string;
  /** The event playing the slot; null while no event plays it, when no lock hangs on the window yet. */
  sportEventId: string | null;
}

/** New sport events, each on its Season slots. */
export interface SportEventsCreated {
  type: typeof DomainEventType.SPORT_EVENTS_CREATED;
  sportEventIds: readonly string[];
}

export interface ContestLocksMoved {
  type: typeof DomainEventType.CONTEST_LOCKS_MOVED;
  sportEventId: string;
}

/** Every domain event: one member per entity change, discriminated by `type`. */
/**
 * Season slots whose dates changed (#2015, #2689): first set, moved earlier or moved later, by the
 * events playing them, whichever writer dated them (the events sync, or `SeasonSlotDatesService`).
 */
export interface SeasonSlotsRescheduled {
  type: typeof DomainEventType.SEASON_SLOTS_RESCHEDULED;
  /** Each event playing a slot whose dates changed, once. */
  events: readonly RescheduledSlotsEvent[];
}

/** An event whose slots' dates changed. */
export interface RescheduledSlotsEvent {
  sportEventId: string;
}

/** A Season slot no event plays and no contest covers, cancelled as its feed lists no game in it (26.4c). */
export interface SeasonSlotFoundUnplayed {
  type: typeof DomainEventType.SEASON_SLOT_FOUND_UNPLAYED;
  sportLeagueId: string;
  seasonSlotId: string;
  /** The Season competition the slot is in, whose status follows its slots' (#2158). */
  seasonCompetitionId: string;
}

/** Games whose player stat rows were rewritten (#2027), by the event each is played in. */
export interface GamePlayerStatsChanged {
  type: typeof DomainEventType.GAME_PLAYER_STATS_CHANGED;
  sportLeagueId: string;
  /**
   * Each event with the Games of it whose rows changed, and those of its Games read for the first
   * time since they were final (#2670), changed or not: their players are scored and the Games
   * marked as having their final box score.
   */
  events: readonly { sportEventId: string; sportEventRoundMatchGameIds: readonly string[]; finalBoxScoreGameIds: readonly string[] }[];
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

/** A Re-settle settled one contest again (18.B). */
export interface ContestResultsCorrected {
  type: typeof DomainEventType.CONTEST_RESULTS_CORRECTED;
  contestId: string;
  /** The Season slot re-settled, which the commissioners' email names. */
  seasonSlotId: string;
  /** The RESETTLE_CONTEST job that settled it again: one "Results corrected" email per such job. */
  resettleJobId: string;
}

/** A settled Season slot's result or stats changed (#3060). */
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

export interface SportLeagueSeasonCreated {
  type: typeof DomainEventType.SPORT_LEAGUE_SEASON_CREATED;
  sportLeagueId: string;
  /** The new Season (`SportLeagueSeason`). */
  sportLeagueSeasonId: string;
}

export interface LeagueChampionshipYearClosed {
  type: typeof DomainEventType.LEAGUE_CHAMPIONSHIP_YEAR_CLOSED;
  leagueId: string;
  championshipYear: number;
}

export type DomainEvent = SportEventStatusChanged | SportEventRescheduled | SportEventStartSettled | SportEventResultsChanged | SportEventGamesChanged | GameDecided | MatchGameDecided | ContestEntrySlotStatusChanged | ContestStatusChanged | SportEventFieldSynced | ParticipantProviderMapped | MatchStatusChanged | GamesPostponedOrMoved | SeasonSlotWindowSet | SportEventsCreated | ContestLocksMoved | GamePicksVoided | SlotTiebreakerGamesChanged | SeasonSlotStatusChanged | SeasonCompetitionStatusChanged | SeasonSlotsRescheduled | SeasonSlotFoundUnplayed | SportEventAutoLifecycleSwitchedOn | GamePlayerStatsChanged | GamePlayerScoresWritten | PlayerFieldRowsWritten | PlayerRatingsWritten | ContestResultsCorrected | SettledSlotCorrected | SportLeagueSeasonCreated | EntryReminderHoursChanged | LeagueChampionshipYearClosed;

/** The member of `DomainEvent` whose type is `T`. */
export type DomainEventOf<T extends DomainEventType> = Extract<DomainEvent, { type: T }>;
