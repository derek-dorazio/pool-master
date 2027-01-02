/**
 * Enumerations used across the PoolMaster domain.
 *
 * Aligned to poolmaster-contest-structures-v4.md and the active backend
 * refactor plans. Some values remain as deferred catalog entries even when
 * they are no longer part of the first-pass runtime surface.
 */

import { alphabeticalOrder, explicitOrder, explicitOrderValues } from './enum-order';

// --- Sports ---

/**
 * The sports PoolMaster runs contests for. Only built sports are members: a sport arrives
 * with the migration and code that support it (#605), so nothing here is a catalog entry.
 */
export const Sport = {
  GOLF: 'GOLF',
  HORSE_RACING: 'HORSE_RACING',
  AUTO_RACING: 'AUTO_RACING',
  CYCLING: 'CYCLING',
  RUNNING: 'RUNNING',
  BASKETBALL: 'BASKETBALL',
  FOOTBALL: 'FOOTBALL',
  HOCKEY: 'HOCKEY',
  BASEBALL: 'BASEBALL',
  SOCCER: 'SOCCER',
  TENNIS: 'TENNIS',
} as const;
export type Sport = (typeof Sport)[keyof typeof Sport];
/**
 * No order here: each sport's row carries its display order (`Sport.displayOrder`, #2042), and
 * every list of sports sorts by it as the API returns it.
 */

export const ParticipantType = {
  INDIVIDUAL: 'INDIVIDUAL',
  TEAM: 'TEAM',
} as const;
export type ParticipantType = (typeof ParticipantType)[keyof typeof ParticipantType];
/** No natural order: A to Z by its display strings. */
export const ParticipantTypeOrder = alphabeticalOrder('ParticipantType');

// --- Participant Status ---

export const ParticipantStatus = {
  ACTIVE: 'ACTIVE',
  INACTIVE: 'INACTIVE',
  RETIRED: 'RETIRED',
  SUSPENDED: 'SUSPENDED',
} as const;
export type ParticipantStatus = (typeof ParticipantStatus)[keyof typeof ParticipantStatus];
/** Active first, then the ways a participant stops playing. */
export const ParticipantStatusOrder = explicitOrder<ParticipantStatus>({
  [ParticipantStatus.ACTIVE]: 0,
  [ParticipantStatus.INACTIVE]: 1,
  [ParticipantStatus.SUSPENDED]: 2,
  [ParticipantStatus.RETIRED]: 3,
});

/** A sports data provider's health, from its sync runs of the last hour (#1873, #1999). */
export const ProviderHealthStatus = {
  /** None of its runs failed: Up. */
  HEALTHY: 'HEALTHY',
  /** Some of its runs failed: Partly failing. */
  DEGRADED: 'DEGRADED',
  /** All of its runs failed: Down. */
  DOWN: 'DOWN',
} as const;
export type ProviderHealthStatus = (typeof ProviderHealthStatus)[keyof typeof ProviderHealthStatus];
/** Up first, then Partly failing, then Down. */
export const ProviderHealthStatusOrder = explicitOrder<ProviderHealthStatus>({
  [ProviderHealthStatus.HEALTHY]: 0,
  [ProviderHealthStatus.DEGRADED]: 1,
  [ProviderHealthStatus.DOWN]: 2,
});

/**
 * Which data provider a Provider row is (#1997): the code picks the adapter in code, and nothing
 * else about a provider is in code.
 */
export const ProviderCode = {
  BALLDONTLIE: 'BALLDONTLIE',
  /** Real data we curate from published sources, loaded as provider documents (#3282). */
  POOLMASTER: 'POOLMASTER',
  /**
   * Made-up data for trying the product out, loaded as provider documents (#3282). Its row exists
   * only where the environment allows test data.
   */
  TEST_DATA: 'TEST_DATA',
} as const;
export type ProviderCode = (typeof ProviderCode)[keyof typeof ProviderCode];
/** Alphabetical: no provider ranks before another by its code. */
export const ProviderCodeOrder = explicitOrder<ProviderCode>({
  [ProviderCode.BALLDONTLIE]: 0,
  [ProviderCode.POOLMASTER]: 1,
  [ProviderCode.TEST_DATA]: 2,
});

/**
 * What starts a provider's syncs (#3282): the sync tick's clock, or a loaded document. "Sync now"
 * works for both. A property any provider can have.
 */
export const ProviderSyncStart = {
  /** The sync tick queues each kind on its interval. */
  SCHEDULED: 'SCHEDULED',
  /** Nothing is queued on a clock: a kind syncs when a document of that kind is loaded. */
  ON_LOAD: 'ON_LOAD',
} as const;
export type ProviderSyncStart = (typeof ProviderSyncStart)[keyof typeof ProviderSyncStart];
/** On the clock first, then on load. */
export const ProviderSyncStartOrder = explicitOrder<ProviderSyncStart>({
  [ProviderSyncStart.SCHEDULED]: 0,
  [ProviderSyncStart.ON_LOAD]: 1,
});

/**
 * Which of its provider's webhook events a provider league sends for its games (#1997); the
 * adapter maps each set to the provider's own event names.
 */
export const ProviderWebhookEventSet = {
  /** A game's start, each period's end and its end. */
  GAME_PERIODS: 'GAME_PERIODS',
  /** A game's start, its half-time and its end. */
  GAME_HALVES: 'GAME_HALVES',
  /** A golf tournament's start, each round's start, each player's finished round and its end. */
  GOLF_ROUNDS: 'GOLF_ROUNDS',
  /** None: the provider publishes no notifications for the league (BALLDONTLIE's F1, #2045), which is synced on the schedule only. */
  NONE: 'NONE',
} as const;
export type ProviderWebhookEventSet = (typeof ProviderWebhookEventSet)[keyof typeof ProviderWebhookEventSet];
/** Games by periods, then by halves, then golf's rounds, then none. */
export const ProviderWebhookEventSetOrder = explicitOrder<ProviderWebhookEventSet>({
  [ProviderWebhookEventSet.GAME_PERIODS]: 0,
  [ProviderWebhookEventSet.GAME_HALVES]: 1,
  [ProviderWebhookEventSet.GOLF_ROUNDS]: 2,
  [ProviderWebhookEventSet.NONE]: 3,
});

/**
 * Whether a provider league sends its postseason's seeds (#2182, 10h.2c.4). A root admin loads SENT
 * seeds into a Season's bracket seats with one press; NOT_SENT seeds are keyed in or pasted.
 */
export const ProviderPlayoffSeeds = {
  SENT: 'SENT',
  NOT_SENT: 'NOT_SENT',
} as const;
export type ProviderPlayoffSeeds = (typeof ProviderPlayoffSeeds)[keyof typeof ProviderPlayoffSeeds];
/** Sent, then not sent. */
export const ProviderPlayoffSeedsOrder = explicitOrder<ProviderPlayoffSeeds>({
  [ProviderPlayoffSeeds.SENT]: 0,
  [ProviderPlayoffSeeds.NOT_SENT]: 1,
});

/**
 * The phases a sport league's Season can have (#2002). The
 * order below is the phases' only order.
 */
export const LeaguePhase = {
  PRESEASON: 'PRESEASON',
  REGULAR: 'REGULAR',
  /** The conference tournaments and title games before the league's own postseason (#2153). */
  POSTSEASON_CONFERENCE: 'POSTSEASON_CONFERENCE',
  POSTSEASON: 'POSTSEASON',
} as const;
export type LeaguePhase = (typeof LeaguePhase)[keyof typeof LeaguePhase];
/** The order a Season plays its phases in. */
export const LeaguePhaseOrder = explicitOrder<LeaguePhase>({
  [LeaguePhase.PRESEASON]: 0,
  [LeaguePhase.REGULAR]: 1,
  [LeaguePhase.POSTSEASON_CONFERENCE]: 2,
  [LeaguePhase.POSTSEASON]: 3,
});

/**
 * How far a Season's competition or phase has got (#2153): its games not begun, under way, or all
 * final. Slice 14 (#2013) moves it from the Season slots' statuses.
 */
export const SeasonCompetitionStatus = {
  SCHEDULED: 'SCHEDULED',
  IN_PROGRESS: 'IN_PROGRESS',
  COMPLETED: 'COMPLETED',
} as const;
export type SeasonCompetitionStatus = (typeof SeasonCompetitionStatus)[keyof typeof SeasonCompetitionStatus];
/** The order a competition moves through. */
export const SeasonCompetitionStatusOrder = explicitOrder<SeasonCompetitionStatus>({
  [SeasonCompetitionStatus.SCHEDULED]: 0,
  [SeasonCompetitionStatus.IN_PROGRESS]: 1,
  [SeasonCompetitionStatus.COMPLETED]: 2,
});

/**
 * What a slot definition is within its phase (#2002): a numbered week, a knockout round counted
 * back from the final, or one recurring tournament (golf, tennis, racing).
 */
export const SlotKind = {
  WEEK: 'WEEK',
  PLAY_IN: 'PLAY_IN',
  ROUND_OF_64: 'ROUND_OF_64',
  ROUND_OF_32: 'ROUND_OF_32',
  ROUND_OF_16: 'ROUND_OF_16',
  QUARTERFINAL: 'QUARTERFINAL',
  SEMIFINAL: 'SEMIFINAL',
  THIRD_PLACE: 'THIRD_PLACE',
  FINAL: 'FINAL',
  TOURNAMENT: 'TOURNAMENT',
} as const;
export type SlotKind = (typeof SlotKind)[keyof typeof SlotKind];
/**
 * The order slots are played in within a phase: weeks (by week number), then the knockout rounds
 * to the final. Tournaments come last here; a Season orders them by date.
 */
export const SlotKindOrder = explicitOrder<SlotKind>({
  [SlotKind.WEEK]: 0,
  [SlotKind.PLAY_IN]: 1,
  [SlotKind.ROUND_OF_64]: 2,
  [SlotKind.ROUND_OF_32]: 3,
  [SlotKind.ROUND_OF_16]: 4,
  [SlotKind.QUARTERFINAL]: 5,
  [SlotKind.SEMIFINAL]: 6,
  [SlotKind.THIRD_PLACE]: 7,
  [SlotKind.FINAL]: 8,
  [SlotKind.TOURNAMENT]: 9,
});

/** How one meeting of two sides in a slot is decided (#2002). */
export const SeriesFormat = {
  /** One game. */
  SINGLE_GAME: 'SINGLE_GAME',
  /** The first to win most of an odd number of games. */
  BEST_OF: 'BEST_OF',
  /** Goals over two or more legs. */
  AGGREGATE: 'AGGREGATE',
} as const;
export type SeriesFormat = (typeof SeriesFormat)[keyof typeof SeriesFormat];
/** One game, then a series, then legs. */
export const SeriesFormatOrder = explicitOrder<SeriesFormat>({
  [SeriesFormat.SINGLE_GAME]: 0,
  [SeriesFormat.BEST_OF]: 1,
  [SeriesFormat.AGGREGATE]: 2,
});

/** How a slot's winners meet in the next slot (#2002). */
export const SlotPairing = {
  /** By the bracket's fixed links. */
  FIXED: 'FIXED',
  /** Reseeded by seed after the slot (the NFL's). */
  RESEEDED: 'RESEEDED',
} as const;
export type SlotPairing = (typeof SlotPairing)[keyof typeof SlotPairing];
export const SlotPairingOrder = explicitOrder<SlotPairing>({
  [SlotPairing.FIXED]: 0,
  [SlotPairing.RESEEDED]: 1,
});

/**
 * Which result of a play-in match a play-in link sends on (10h.2f.2): its winner into a main-round
 * seat or another play-in match, or its loser into another play-in match.
 */
export const PlayInOutcome = {
  /** The match's winner. */
  WINNER: 'WINNER',
  /** The match's loser, which plays on (the NBA's 7 v 8 loser). */
  LOSER: 'LOSER',
} as const;
export type PlayInOutcome = (typeof PlayInOutcome)[keyof typeof PlayInOutcome];
export const PlayInOutcomeOrder = explicitOrder<PlayInOutcome>({
  [PlayInOutcome.WINNER]: 0,
  [PlayInOutcome.LOSER]: 1,
});

/**
 * How a competition is decided (#2430), whatever the sport: individuals or teams, ranked on a
 * score or paired in matches. A provider may send it with an event (BALLDONTLIE's PGA
 * `format_type`), and a league's provider mapping lists the formats it scores; an event of any
 * other format is neither offered nor released.
 */
export const CompetitionFormat = {
  /** Individuals ranked on a score (stroke play, a race). */
  INDIVIDUAL_SCORE: 'INDIVIDUAL_SCORE',
  /** Individuals paired in matches (match play). */
  INDIVIDUAL_MATCH: 'INDIVIDUAL_MATCH',
  /** Teams ranked on a score (team stroke play: the Zurich Classic). */
  TEAM_SCORE: 'TEAM_SCORE',
  /** Teams paired in matches (a team cup). */
  TEAM_MATCH: 'TEAM_MATCH',
  /** A format the feed names that none of the above is: never scored until it is placed. */
  OTHER: 'OTHER',
} as const;
export type CompetitionFormat = (typeof CompetitionFormat)[keyof typeof CompetitionFormat];
export const CompetitionFormatOrder = explicitOrder<CompetitionFormat>({
  [CompetitionFormat.INDIVIDUAL_SCORE]: 0,
  [CompetitionFormat.INDIVIDUAL_MATCH]: 1,
  [CompetitionFormat.TEAM_SCORE]: 2,
  [CompetitionFormat.TEAM_MATCH]: 3,
  [CompetitionFormat.OTHER]: 4,
});

/**
 * Which of a competition's Season slots share one sport event (#2182): all of them (a playoff,
 * a soccer tournament's matchdays and knockout), or one event per slot (a regular season's weeks,
 * a tour's tournaments). Read when the season import creates events from the feed's games.
 */
export const EventGrouping = {
  /** The competition's slots make one event. */
  ONE_EVENT: 'ONE_EVENT',
  /** Each slot is an event of its own. */
  EVENT_PER_SLOT: 'EVENT_PER_SLOT',
} as const;
export type EventGrouping = (typeof EventGrouping)[keyof typeof EventGrouping];
export const EventGroupingOrder = explicitOrder<EventGrouping>({
  [EventGrouping.ONE_EVENT]: 0,
  [EventGrouping.EVENT_PER_SLOT]: 1,
});

/**
 * Who sets a sport event's own name (#3285; `eventNameSourceOf`): the events sync from the feed,
 * the root admin who made a test event, its competition, or its slot definition. A root admin's
 * correction of the name is offered only where the feed sets it.
 */
export const EventNameSetBy = {
  /** The events sync, from the feed's own name for the event (a tournament, a Grand Prix weekend). */
  FEED: 'FEED',
  /** The root admin who made the test event. */
  ADMIN: 'ADMIN',
  /** Its competition's proper name, for the one event of a ONE_EVENT competition. */
  COMPETITION: 'COMPETITION',
  /** Its slot definition: the slot's proper name, or none for a week event, named when read (#2314). */
  SLOT_DEFINITION: 'SLOT_DEFINITION',
} as const;
export type EventNameSetBy = (typeof EventNameSetBy)[keyof typeof EventNameSetBy];
export const EventNameSetByOrder = explicitOrder<EventNameSetBy>({
  [EventNameSetBy.FEED]: 0,
  [EventNameSetBy.ADMIN]: 1,
  [EventNameSetBy.COMPETITION]: 2,
  [EventNameSetBy.SLOT_DEFINITION]: 3,
});

/** Where a competition's field comes from (#2182, 10h.2d), in the order shown. */
export const CompetitionFieldSource = {
  /** The feed's teams are the field. */
  FEED: 'FEED',
  /** The teams seated on the competition's Season seats are the field (the College Football Playoff). */
  SEATS: 'SEATS',
} as const;
export type CompetitionFieldSource = (typeof CompetitionFieldSource)[keyof typeof CompetitionFieldSource];
export const CompetitionFieldSourceOrder = explicitOrder<CompetitionFieldSource>({
  [CompetitionFieldSource.FEED]: 0,
  [CompetitionFieldSource.SEATS]: 1,
});

/**
 * What a provider's id for one entry of its schedule names (#2338), as its adapter knows from the
 * endpoint it read: one of our events (a golf tournament, a Formula 1 weekend), or a Season's slate
 * of a game league's games, read by the Season's slot places. A slate's id names none of our events:
 * the events its games reach are found by their Season slots, and none of them holds the id.
 */
export const ProviderEventIdKind = {
  /** The id names one of our events, which holds it as its provider event mapping. */
  EVENT: 'EVENT',
  /** The id names a Season's slate of games; its events are found by their Season slots. */
  SEASON_SLATE: 'SEASON_SLATE',
} as const;
export type ProviderEventIdKind = (typeof ProviderEventIdKind)[keyof typeof ProviderEventIdKind];
export const ProviderEventIdKindOrder = explicitOrder<ProviderEventIdKind>({
  [ProviderEventIdKind.EVENT]: 0,
  [ProviderEventIdKind.SEASON_SLATE]: 1,
});

/** Where a Season's slot is in play (#2003, plan §2), in the order it moves through them. */
export const SeasonSlotStatus = {
  /** Not started. */
  SCHEDULED: 'SCHEDULED',
  /** A game of it has started. */
  IN_PROGRESS: 'IN_PROGRESS',
  /** Every game of it is decided; final, and never reopened on its own. */
  COMPLETED: 'COMPLETED',
  /** Not played: set from the feed or by a root admin (slice 14). */
  CANCELLED: 'CANCELLED',
} as const;
export type SeasonSlotStatus = (typeof SeasonSlotStatus)[keyof typeof SeasonSlotStatus];
export const SeasonSlotStatusOrder = explicitOrder<SeasonSlotStatus>({
  [SeasonSlotStatus.SCHEDULED]: 0,
  [SeasonSlotStatus.IN_PROGRESS]: 1,
  [SeasonSlotStatus.COMPLETED]: 2,
  [SeasonSlotStatus.CANCELLED]: 3,
});

/**
 * Why a provider's game is in no match of its event (#3737): the event's GAMES_UNPLACED finding
 * lists each such game with one of these, from the field sync's own reading of the games. The same
 * for every sport and bracket.
 */
export const UnplacedProviderGameReason = {
  /** The game's slot plays several rounds and the game names none of them (#3653). */
  ROUND_NOT_STATED: 'ROUND_NOT_STATED',
  /** The round is placed by reseeding, the round before is final, and the provider pairs the teams differently from the reseed. */
  RESEED_PAIRED_DIFFERENTLY: 'RESEED_PAIRED_DIFFERENTLY',
  /** The game's round has its teams, and no match of the round pairs the game's two teams. */
  FITS_NO_MATCH: 'FITS_NO_MATCH',
} as const;
export type UnplacedProviderGameReason = (typeof UnplacedProviderGameReason)[keyof typeof UnplacedProviderGameReason];
export const UnplacedProviderGameReasonOrder = explicitOrder<UnplacedProviderGameReason>({
  [UnplacedProviderGameReason.ROUND_NOT_STATED]: 0,
  [UnplacedProviderGameReason.RESEED_PAIRED_DIFFERENTLY]: 1,
  [UnplacedProviderGameReason.FITS_NO_MATCH]: 2,
});

/**
 * Whether a Season's schedule is complete (#2644): every slot the Season will play has its Season
 * slot. Stated by a feed that says it (the push provider's EVENTS document) or entered by a root
 * admin; never worked out from slot definitions, counts or dates. Null on the Season while no source
 * has said. An all-slots cup crowns only once its Season is COMPLETE.
 */
export const SeasonScheduleState = {
  /** More of the Season's schedule is still to be announced. */
  INCOMPLETE: 'INCOMPLETE',
  /** The Season's schedule is final: no slot will be added. */
  COMPLETE: 'COMPLETE',
} as const;
export type SeasonScheduleState = (typeof SeasonScheduleState)[keyof typeof SeasonScheduleState];
export const SeasonScheduleStateOrder = explicitOrder<SeasonScheduleState>({
  [SeasonScheduleState.INCOMPLETE]: 0,
  [SeasonScheduleState.COMPLETE]: 1,
});

/**
 * Whether a Season slot's date window (#2012) is the schedule's published dates or a best guess,
 * loaded while the shape is known and the games are not. In the order a window moves through them.
 */
export const SlotWindowStatus = {
  /** A best guess: the sync places games by it, and a finding asks for the published dates. */
  TENTATIVE: 'TENTATIVE',
  /** The schedule's published dates. */
  CONFIRMED: 'CONFIRMED',
} as const;
export type SlotWindowStatus = (typeof SlotWindowStatus)[keyof typeof SlotWindowStatus];
export const SlotWindowStatusOrder = explicitOrder<SlotWindowStatus>({
  [SlotWindowStatus.TENTATIVE]: 0,
  [SlotWindowStatus.CONFIRMED]: 1,
});

/**
 * Where a Season slot's or Game's lock time came from (#3077, epic #3074): the moment entries and
 * picks on it close, which Poolmaster owns apart from the feed's start. In order of strength: a
 * weaker one is replaced by a stronger one, never the other way (`lockTimeOf`).
 */
export const LockSource = {
  /** A date window's first day, at the lock profile's fallback time (a slot dated only by its window). */
  WINDOW: 'WINDOW',
  /** A start fed as a day only, at the lock profile's fallback time on that day. */
  START_DATE: 'START_DATE',
  /** A start fed with its time of day, less the lock profile's lead. */
  START_TIME: 'START_TIME',
  /** Set by a root admin (#3080); the feed never moves it later. */
  ADMIN: 'ADMIN',
} as const;
export type LockSource = (typeof LockSource)[keyof typeof LockSource];
export const LockSourceOrder = explicitOrder<LockSource>({
  [LockSource.WINDOW]: 0,
  [LockSource.START_DATE]: 1,
  [LockSource.START_TIME]: 2,
  [LockSource.ADMIN]: 3,
});

/**
 * What a provider's position code means for its league (#3602): every code the feed sends has a
 * row, so only a code no row names is unknown (POSITION_UNMAPPED).
 */
export const PositionProviderCodeMeaning = {
  /** The code names one of the league's positions, pickable into a field or not (a cornerback). */
  NAMES_POSITION: 'NAMES_POSITION',
  /** The code is the feed's own spelling of "no position" ("Not Available", "NA", "-"): read as a player with none. */
  STATES_NO_POSITION: 'STATES_NO_POSITION',
} as const;
export type PositionProviderCodeMeaning = (typeof PositionProviderCodeMeaning)[keyof typeof PositionProviderCodeMeaning];
export const PositionProviderCodeMeaningOrder = explicitOrder<PositionProviderCodeMeaning>({
  [PositionProviderCodeMeaning.NAMES_POSITION]: 0,
  [PositionProviderCodeMeaning.STATES_NO_POSITION]: 1,
});

/** How a provider's games are matched to a slot definition (#2002, plan §1 and §6), in matching order. */
export const SlotProviderMatchType = {
  /** A vendor id the provider's adapter names a game's place by (a golf tournament's id). */
  PROVIDER_CODE: 'PROVIDER_CODE',
  /**
   * The season type the provider puts a game in and its own week or round in it (#2442), typed:
   * the NFL's postseason round 3. The season types a league's mappings name are the only ones
   * its games are requested for.
   */
  SEASON_PLACE: 'SEASON_PLACE',
  /** A normalized tournament name, for open phases. */
  NAME_PATTERN: 'NAME_PATTERN',
  /** A date window, for a feed with no round marker. */
  DATE_WINDOW: 'DATE_WINDOW',
  /** The calendar week a game is played in, by the one global week rule. */
  CALENDAR_WEEK: 'CALENDAR_WEEK',
  /**
   * Every game in the slot's window that no other slot places, whoever plays it (#2154): a
   * phase's bowls beside its playoff, or a weekend of title games. Matched last.
   */
  REST_OF_PHASE: 'REST_OF_PHASE',
} as const;
export type SlotProviderMatchType = (typeof SlotProviderMatchType)[keyof typeof SlotProviderMatchType];
/** The order the sync tries them in (plan §6). */
export const SlotProviderMatchTypeOrder = explicitOrder<SlotProviderMatchType>({
  [SlotProviderMatchType.PROVIDER_CODE]: 0,
  [SlotProviderMatchType.SEASON_PLACE]: 1,
  [SlotProviderMatchType.NAME_PATTERN]: 2,
  [SlotProviderMatchType.DATE_WINDOW]: 3,
  [SlotProviderMatchType.CALENDAR_WEEK]: 4,
  [SlotProviderMatchType.REST_OF_PHASE]: 5,
});

/**
 * The part of its season a provider puts a game in (#2442): a SEASON_PLACE slot mapping's season
 * type, with the provider's own week or round in it. Each is the provider's word, never ours.
 */
export const ProviderSeasonType = {
  REGULAR_SEASON: 'REGULAR_SEASON',
  /** A season type of its own at the provider (#2369), whose games name no week or round. */
  PLAY_IN: 'PLAY_IN',
  POSTSEASON: 'POSTSEASON',
  /**
   * The whole season, for a feed that numbers its weeks across the season and names no season type
   * (#2165: BALLDONTLIE college football, whose week 14 is rivalry week and week 17 a CFP round). Its
   * place is the feed's week; a week no mapping names is placed as a game with no place is.
   */
  WHOLE_SEASON: 'WHOLE_SEASON',
} as const;
export type ProviderSeasonType = (typeof ProviderSeasonType)[keyof typeof ProviderSeasonType];
/** The order a season's parts are played in. */
export const ProviderSeasonTypeOrder = explicitOrder<ProviderSeasonType>({
  [ProviderSeasonType.REGULAR_SEASON]: 0,
  [ProviderSeasonType.PLAY_IN]: 1,
  [ProviderSeasonType.POSTSEASON]: 2,
  // Last: a week of the whole season spans every part above it (#2165).
  [ProviderSeasonType.WHOLE_SEASON]: 3,
});

/**
 * How a slot's games are contested (#2043, plan §1): two sides meeting, or a whole field ranked
 * against each other. Copied to each Round when events carry slots.
 */
export const MatchFormat = {
  /** Two sides meet: a team game, a tennis match. */
  HEAD_TO_HEAD: 'HEAD_TO_HEAD',
  /** A whole field is ranked: a golf round, a race. */
  FIELD: 'FIELD',
} as const;
export type MatchFormat = (typeof MatchFormat)[keyof typeof MatchFormat];
export const MatchFormatOrder = explicitOrder<MatchFormat>({
  [MatchFormat.HEAD_TO_HEAD]: 0,
  [MatchFormat.FIELD]: 1,
});

/** What a game of a slot is played in, beside how many (#2043): its words come from the display strings. */
export const PeriodUnit = {
  QUARTER: 'QUARTER',
  HALF: 'HALF',
  PERIOD: 'PERIOD',
  INNING: 'INNING',
  HOLE: 'HOLE',
} as const;
export type PeriodUnit = (typeof PeriodUnit)[keyof typeof PeriodUnit];
/** No natural order: A to Z by its display strings. */
export const PeriodUnitOrder = alphabeticalOrder('PeriodUnit');

// --- Contest Pool ---

export const PoolType = {
  EVENT_FIELD: 'EVENT_FIELD',
  CUSTOM: 'CUSTOM',
  RANKING_CUTOFF: 'RANKING_CUTOFF',
  FULL_SPORT: 'FULL_SPORT',
} as const;
export type PoolType = (typeof PoolType)[keyof typeof PoolType];
/** No natural order: A to Z by its display strings. */
export const PoolTypeOrder = alphabeticalOrder('PoolType');

// --- Contest Structure ---

/**
 * Pool format applied to a contest: how its entries pick and are scored. ROSTER: an entry picks
 * a lineup of participants from the event's field, scored by the sport's family. PREDICTION
 * (#716): an entry picks the winner of each game of an event, scored against the games' results.
 */
export const ContestFormat = {
  ROSTER: 'ROSTER',
  PREDICTION: 'PREDICTION',
  /** A 10x10 grid on one game (#711): entries claim boxes, the digits are drawn, and each scoring moment's box wins. */
  SQUARES: 'SQUARES',
} as const;
export type ContestFormat = (typeof ContestFormat)[keyof typeof ContestFormat];
/** No natural order: A to Z by its display strings. */
export const ContestFormatOrder = alphabeticalOrder('ContestFormat');

/**
 * Where one match of an event stands (#698). A match is COMPLETED once its result is in; a
 * CANCELLED one was never played. A POSTPONED one was put off before it began (#1791): it is
 * still to be played, at its new time once one is set, and its picks lock at that time as a
 * SCHEDULED game's do.
 */
export const MatchStatus = {
  SCHEDULED: 'SCHEDULED',
  IN_PROGRESS: 'IN_PROGRESS',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
  POSTPONED: 'POSTPONED',
} as const;
export type MatchStatus = (typeof MatchStatus)[keyof typeof MatchStatus];
/** The lifecycle, as an event's: postponed beside scheduled, cancelled last. */
export const MatchStatusOrder = explicitOrder<MatchStatus>({
  [MatchStatus.SCHEDULED]: 0,
  [MatchStatus.POSTPONED]: 1,
  [MatchStatus.IN_PROGRESS]: 2,
  [MatchStatus.COMPLETED]: 3,
  [MatchStatus.CANCELLED]: 4,
});

/**
 * Why a league takes no changes now (#4382), as the league-context read answers it and these writes
 * refuse by: its settings and plan, its members and their roles, its teams, contests, entries and
 * picks, and sending, resending, making and accepting invitations. Not by cancelling an invitation,
 * by a root admin's contest expansion, nor by activating or deleting the league.
 */
export const LeagueChangeRefusal = {
  /** A commissioner or a root admin inactivated the league. */
  LEAGUE_INACTIVE: 'LEAGUE_INACTIVE',
} as const;
export type LeagueChangeRefusal = (typeof LeagueChangeRefusal)[keyof typeof LeagueChangeRefusal];
export const LeagueChangeRefusalOrder = alphabeticalOrder('LeagueChangeRefusal');

/** Why a league cannot be permanently deleted now (#4404), as the League settings read answers it and the delete refuses by. */
export const LeagueDeleteRefusal = {
  /** The league is active: a league is inactivated before it is deleted. */
  LEAGUE_ACTIVE: 'LEAGUE_ACTIVE',
} as const;
export type LeagueDeleteRefusal = (typeof LeagueDeleteRefusal)[keyof typeof LeagueDeleteRefusal];
export const LeagueDeleteRefusalOrder = alphabeticalOrder('LeagueDeleteRefusal');

/** Why an account cannot be permanently deleted now (#4662), as its deletion read answers it and the delete refuses by: every reason but the email typed back. */
export const AccountDeleteRefusal = {
  /** The account is active: it is inactivated before it is deleted. */
  ACCOUNT_ACTIVE: 'ACCOUNT_ACTIVE',
  /** No other active root admin would be left to run the platform. */
  LAST_ROOT_ADMIN: 'LAST_ROOT_ADMIN',
  /** A league membership, a seat on a team or a team it created still names the account. */
  LEAGUE_RECORDS: 'LEAGUE_RECORDS',
} as const;
export type AccountDeleteRefusal = (typeof AccountDeleteRefusal)[keyof typeof AccountDeleteRefusal];
export const AccountDeleteRefusalOrder = alphabeticalOrder('AccountDeleteRefusal');

/** Why a league can send no more invitation emails now (#4628), as both invitation lists answer it and every send and resend refuses by. */
export const InvitationSendRefusal = {
  /** The league has sent the most invitation emails it may in one US Eastern day. */
  DAILY_LIMIT_REACHED: 'DAILY_LIMIT_REACHED',
} as const;
export type InvitationSendRefusal = (typeof InvitationSendRefusal)[keyof typeof InvitationSendRefusal];
export const InvitationSendRefusalOrder = alphabeticalOrder('InvitationSendRefusal');

/** Why a Season slot's date window cannot be set now (#4053), as the Seasons read answers it and the write refuses by; each value is the API error code the write sends. */
export const SlotWindowRefusal = {
  /** Its championship year is closing or settled. */
  CHAMPIONSHIP_YEAR_CLOSED: 'CHAMPIONSHIP_YEAR_CLOSED',
  /** The league's provider does not place it by date window. */
  SEASON_SLOT_TAKES_NO_WINDOW: 'SEASON_SLOT_TAKES_NO_WINDOW',
  /** It has completed: moving its window could unplace its played games. */
  SEASON_SLOT_WINDOW_LOCKED: 'SEASON_SLOT_WINDOW_LOCKED',
} as const;
export type SlotWindowRefusal = (typeof SlotWindowRefusal)[keyof typeof SlotWindowRefusal];
export const SlotWindowRefusalOrder = alphabeticalOrder('SlotWindowRefusal');

/** Why a team takes no changes now (#4384), as every read of a team answers it and the team's own writes refuse by. The league's own reason is on the league. */
export const SquadChangeRefusal = {
  /** Its last owner left, or a commissioner inactivated it. */
  SQUAD_INACTIVE: 'SQUAD_INACTIVE',
} as const;
export type SquadChangeRefusal = (typeof SquadChangeRefusal)[keyof typeof SquadChangeRefusal];
export const SquadChangeRefusalOrder = alphabeticalOrder('SquadChangeRefusal');

/** Why an entry's picks on a slot cannot change now (#4110), as the API's `slotPicksRefusal` answers it and the pick saves refuse by. */
export const SlotPicksRefusal = {
  /** The entry is another team's. */
  NOT_OWN_ENTRY: 'NOT_OWN_ENTRY',
  /** The contest's league is inactive, so read-only. */
  LEAGUE_READ_ONLY: 'LEAGUE_READ_ONLY',
  /** The contest takes no picks: it is in Set up, or final, or a squares contest, whose entries hold boxes. */
  CONTEST_NOT_PICKING: 'CONTEST_NOT_PICKING',
  /** A random draw has dealt the picks. */
  DRAWN: 'DRAWN',
  /** The entry went out in an earlier slot (survivor). */
  ENTRY_OUT: 'ENTRY_OUT',
  /** The slot has no lock yet, such as a playoff round not dated. */
  NO_LOCK_YET: 'NO_LOCK_YET',
  /** The slot has locked, and the entry was not submitted for it before then. */
  NOT_SUBMITTED_IN_TIME: 'NOT_SUBMITTED_IN_TIME',
  /** The slot's picks have all locked: its lock, or its last game's, has passed. */
  LOCKED: 'LOCKED',
  /** The slot takes one pick, and the entry's is on a game that has locked. */
  PICK_LOCKED: 'PICK_LOCKED',
} as const;
export type SlotPicksRefusal = (typeof SlotPicksRefusal)[keyof typeof SlotPicksRefusal];
/** The order the reasons are checked in: an entry that is out comes before a slot with no lock yet, and that before one that has locked. */
export const SlotPicksRefusalOrder = explicitOrder<SlotPicksRefusal>({
  [SlotPicksRefusal.NOT_OWN_ENTRY]: 0,
  [SlotPicksRefusal.LEAGUE_READ_ONLY]: 1,
  [SlotPicksRefusal.CONTEST_NOT_PICKING]: 2,
  [SlotPicksRefusal.DRAWN]: 3,
  [SlotPicksRefusal.ENTRY_OUT]: 4,
  [SlotPicksRefusal.NO_LOCK_YET]: 5,
  [SlotPicksRefusal.NOT_SUBMITTED_IN_TIME]: 6,
  [SlotPicksRefusal.LOCKED]: 7,
  [SlotPicksRefusal.PICK_LOCKED]: 8,
});

/**
 * Why the caller cannot submit an entry's picks for a slot now (#4323), as the API's picks
 * read answers it and the submit refuses by. It says nothing of what the submit itself carries, the
 * name and the tiebreaker.
 */
export const PicksSubmitRefusal = {
  /** The picks take no changes, so none can be submitted; why is `SlotPicksRefusal`'s to say. */
  PICKS_CLOSED: 'PICKS_CLOSED',
  /** The entry is submitted for the slot already. */
  ALREADY_SUBMITTED: 'ALREADY_SUBMITTED',
  /** A ranked pick'em's week still waits for its poll, so has no games to pick. */
  SLATE_NOT_SET: 'SLATE_NOT_SET',
  /** A game has no pick, or a roster has a place to fill. */
  PICKS_INCOMPLETE: 'PICKS_INCOMPLETE',
  /** A confidence pool's pick has no value yet. */
  CONFIDENCE_MISSING: 'CONFIDENCE_MISSING',
  /** Every pick of a confidence pool has a value, but the values are not 1 to the week's game count, each used once. */
  CONFIDENCE_INVALID: 'CONFIDENCE_INVALID',
  /** A survivor slot does not hold its one pick. */
  ONE_PICK_REQUIRED: 'ONE_PICK_REQUIRED',
  /** A survivor pick names a team the entry picked in another slot. */
  TEAM_ALREADY_USED: 'TEAM_ALREADY_USED',
  /** A budget roster's picks cost more than the salary cap. */
  OVER_BUDGET: 'OVER_BUDGET',
} as const;
export type PicksSubmitRefusal = (typeof PicksSubmitRefusal)[keyof typeof PicksSubmitRefusal];
/** The order the reasons are checked in; the first that applies is the answer. */
export const PicksSubmitRefusalOrder = explicitOrder<PicksSubmitRefusal>({
  [PicksSubmitRefusal.PICKS_CLOSED]: 0,
  [PicksSubmitRefusal.ALREADY_SUBMITTED]: 1,
  [PicksSubmitRefusal.SLATE_NOT_SET]: 2,
  [PicksSubmitRefusal.PICKS_INCOMPLETE]: 3,
  [PicksSubmitRefusal.CONFIDENCE_MISSING]: 4,
  [PicksSubmitRefusal.CONFIDENCE_INVALID]: 5,
  [PicksSubmitRefusal.ONE_PICK_REQUIRED]: 6,
  [PicksSubmitRefusal.TEAM_ALREADY_USED]: 7,
  [PicksSubmitRefusal.OVER_BUDGET]: 8,
});

/** Why an entry cannot pick one of a game's teams though the game takes its picks, as the API's game picks answer it and the pick saves refuse by. */
export const GameSidePickRefusal = {
  /** The team was withdrawn from the event after its draw. */
  TEAM_WITHDRAWN: 'TEAM_WITHDRAWN',
  /** The entry used the team in another week of a survivor season. */
  TEAM_USED: 'TEAM_USED',
} as const;
export type GameSidePickRefusal = (typeof GameSidePickRefusal)[keyof typeof GameSidePickRefusal];
/** The order the reasons are checked in; the first that applies is the answer. */
export const GameSidePickRefusalOrder = explicitOrder<GameSidePickRefusal>({
  [GameSidePickRefusal.TEAM_WITHDRAWN]: 0,
  [GameSidePickRefusal.TEAM_USED]: 1,
});

/**
 * Why the caller cannot give or change an entry's tiebreaker guess for a slot of a game-picked
 * contest now (#4613), as the API's game picks answer it and a save of a guess refuses by.
 */
export const TiebreakerGuessRefusal = {
  /** The contest has no tiebreaker, so it takes no guess. */
  NO_TIEBREAKER: 'NO_TIEBREAKER',
  /** The slot's picks take no changes from the caller, the guess included; why is `SlotPicksRefusal`'s to say. */
  PICKS_CLOSED: 'PICKS_CLOSED',
  /** The slot has no tiebreaker game yet, or the game has no lock yet. */
  GAME_NOT_SET: 'GAME_NOT_SET',
  /** The tiebreaker game's pick has locked. */
  LOCKED: 'LOCKED',
} as const;
export type TiebreakerGuessRefusal = (typeof TiebreakerGuessRefusal)[keyof typeof TiebreakerGuessRefusal];
/** The order the reasons are checked in; the first that applies is the answer. */
export const TiebreakerGuessRefusalOrder = explicitOrder<TiebreakerGuessRefusal>({
  [TiebreakerGuessRefusal.NO_TIEBREAKER]: 0,
  [TiebreakerGuessRefusal.PICKS_CLOSED]: 1,
  [TiebreakerGuessRefusal.GAME_NOT_SET]: 2,
  [TiebreakerGuessRefusal.LOCKED]: 3,
});

/**
 * Why a participant of a roster contest's field cannot be picked now (#4404): every reason that is
 * about the participant, as the selection room answers it and the pick refuses by. A reason about
 * the entry or the slot (a full roster, picks that have closed) is not one of these.
 */
export const ParticipantPickRefusal = {
  /** Out of the event, and how: the field row's own status. */
  WITHDRAWN: 'WITHDRAWN',
  ELIMINATED: 'ELIMINATED',
  DISQUALIFIED: 'DISQUALIFIED',
  /** In a contest picked under a salary cap, with no price to spend against it. */
  NO_PRICE: 'NO_PRICE',
} as const;
export type ParticipantPickRefusal = (typeof ParticipantPickRefusal)[keyof typeof ParticipantPickRefusal];
/** The order they are checked in. */
export const ParticipantPickRefusalOrder = explicitOrder<ParticipantPickRefusal>({
  [ParticipantPickRefusal.WITHDRAWN]: 0,
  [ParticipantPickRefusal.ELIMINATED]: 1,
  [ParticipantPickRefusal.DISQUALIFIED]: 2,
  [ParticipantPickRefusal.NO_PRICE]: 3,
});

/** Why a viewer cannot start an entry in a contest now, as the API's `getContest` answers it and the entry create refuses. */
export const ContestEntryRefusal = {
  /** The contest takes no entries: its entries are not open yet, or have closed. */
  ENTRIES_CLOSED: 'ENTRIES_CLOSED',
  /** The viewer has no active team in the contest's league. */
  NO_TEAM: 'NO_TEAM',
  /** Their team holds as many entries as the contest gives one team. */
  TEAM_ENTRIES_USED: 'TEAM_ENTRIES_USED',
  /** The contest holds as many entries as it takes, every team's drafts counted. */
  CONTEST_FULL: 'CONTEST_FULL',
} as const;
export type ContestEntryRefusal = (typeof ContestEntryRefusal)[keyof typeof ContestEntryRefusal];
/** The order the reasons are checked in; the first that applies is the answer. */
export const ContestEntryRefusalOrder = explicitOrder<ContestEntryRefusal>({
  [ContestEntryRefusal.ENTRIES_CLOSED]: 0,
  [ContestEntryRefusal.NO_TEAM]: 1,
  [ContestEntryRefusal.TEAM_ENTRIES_USED]: 2,
  [ContestEntryRefusal.CONTEST_FULL]: 3,
});

/**
 * How one side of a match came out (#2046), rolled up from the match's Games by the result writer
 * alone: PENDING until the match is decided, then WON and LOST, or TIED on both sides of a match
 * that can end level (`canEndTied`).
 */
export const MatchSideOutcome = {
  PENDING: 'PENDING',
  WON: 'WON',
  LOST: 'LOST',
  TIED: 'TIED',
} as const;
export type MatchSideOutcome = (typeof MatchSideOutcome)[keyof typeof MatchSideOutcome];
/** The order the values are declared in: undecided first. */
export const MatchSideOutcomeOrder = explicitOrder<MatchSideOutcome>({
  [MatchSideOutcome.PENDING]: 0,
  [MatchSideOutcome.WON]: 1,
  [MatchSideOutcome.LOST]: 2,
  [MatchSideOutcome.TIED]: 3,
});

/**
 * Where a team stands in a knockout event (#4287), the same for every entry that holds it. IN: still
 * in the running. OUT: it lost a knockout match, or a group stage left it out of the knockout.
 * CHAMPION: it won the event. WITHDRAWN: it is no longer active in the event's field, whatever its
 * games say. Decided by head-to-head scoring (`knockoutStandingOf`) when read, and never stored.
 */
export const KnockoutStanding = {
  IN: 'IN',
  OUT: 'OUT',
  CHAMPION: 'CHAMPION',
  WITHDRAWN: 'WITHDRAWN',
} as const;
export type KnockoutStanding = (typeof KnockoutStanding)[keyof typeof KnockoutStanding];
/** The furthest a team got first: the champion, a team still in, one that is out, one withdrawn. */
export const KnockoutStandingOrder = explicitOrder<KnockoutStanding>({
  [KnockoutStanding.CHAMPION]: 0,
  [KnockoutStanding.IN]: 1,
  [KnockoutStanding.OUT]: 2,
  [KnockoutStanding.WITHDRAWN]: 3,
});

/**
 * The value a lineup shows beside each pick (#1740, #3140): a tiered contest's tier, a budget
 * contest's price. Contest types whose picks show neither have none.
 */
export const LineupValue = {
  TIER: 'TIER',
  PRICE: 'PRICE',
} as const;
export type LineupValue = (typeof LineupValue)[keyof typeof LineupValue];
/** The order the values are declared in. */
export const LineupValueOrder = explicitOrder<LineupValue>({
  [LineupValue.TIER]: 0,
  [LineupValue.PRICE]: 1,
});

/**
 * When a contest type's picks close, and are revealed to the league (#716): at the start of the
 * event (every lineup, and a bracket filled in before it starts), or each at its own game's start
 * (weekly pick'em and survivor).
 */
export const PickWindow = {
  UNTIL_EVENT_START: 'UNTIL_EVENT_START',
  UNTIL_MATCH_START: 'UNTIL_MATCH_START',
} as const;
export type PickWindow = (typeof PickWindow)[keyof typeof PickWindow];
/** The order the values are declared in. */
export const PickWindowOrder = explicitOrder<PickWindow>({
  [PickWindow.UNTIL_EVENT_START]: 0,
  [PickWindow.UNTIL_MATCH_START]: 1,
});

/**
 * Where one side played one Game (#2046): at home, away, or NONE at a neutral site. Stored per
 * Game, since home court alternates in a series; screens say "at" or "vs" from it.
 */
export const HomeAway = {
  HOME: 'HOME',
  AWAY: 'AWAY',
  NONE: 'NONE',
} as const;
export type HomeAway = (typeof HomeAway)[keyof typeof HomeAway];
/** The order the values are declared in. */
export const HomeAwayOrder = explicitOrder<HomeAway>({
  [HomeAway.HOME]: 0,
  [HomeAway.AWAY]: 1,
  [HomeAway.NONE]: 2,
});

/**
 * What one period score counts (#2046): a period of play, an overtime period, or a shoot-out's
 * kicks scored (one SHOOTOUT period, never part of the Game's score).
 */
export const PeriodKind = {
  REGULAR: 'REGULAR',
  OVERTIME: 'OVERTIME',
  SHOOTOUT: 'SHOOTOUT',
} as const;
export type PeriodKind = (typeof PeriodKind)[keyof typeof PeriodKind];
/** The order they are played in. */
export const PeriodKindOrder = explicitOrder<PeriodKind>({
  [PeriodKind.REGULAR]: 0,
  [PeriodKind.OVERTIME]: 1,
  [PeriodKind.SHOOTOUT]: 2,
});

/**
 * How precise a fed start is (#3068): DATE, a whole day the feed has not set the time of yet
 * (stored at 00:00 UTC), or DATE_TIME, a time of day. The adapter mapping knows which field it read.
 * A DATE kickoff is a kickoff missing its time (GAME_KICKOFF_MISSING), and never late.
 */
export const StartPrecision = {
  DATE: 'DATE',
  DATE_TIME: 'DATE_TIME',
} as const;
export type StartPrecision = (typeof StartPrecision)[keyof typeof StartPrecision];
/** The coarser first. */
export const StartPrecisionOrder = explicitOrder<StartPrecision>({
  [StartPrecision.DATE]: 0,
  [StartPrecision.DATE_TIME]: 1,
});

/**
 * How a match with a result ended (#704 slice 1), in any sport that plays matches. PLAYED: to its
 * end. RETIREMENT: the loser stopped part way, often ahead. WALKOVER: the loser never started.
 * DEFAULT: the loser was disqualified. The winner wins in full every way: scorers read only
 * `winnerSide`, so a walkover's winner advances and earns the round's points.
 */
export const MatchEnding = {
  PLAYED: 'PLAYED',
  RETIREMENT: 'RETIREMENT',
  WALKOVER: 'WALKOVER',
  DEFAULT: 'DEFAULT',
} as const;
export type MatchEnding = (typeof MatchEnding)[keyof typeof MatchEnding];
/** The order the values are declared in. */
export const MatchEndingOrder = explicitOrder<MatchEnding>({
  [MatchEnding.PLAYED]: 0,
  [MatchEnding.RETIREMENT]: 1,
  [MatchEnding.WALKOVER]: 2,
  [MatchEnding.DEFAULT]: 3,
});

/**
 * What screens call a sport league when its sport's noun does not fit (#834): the NCAA Division I
 * tennis championships are leagues, where the ATP and the WTA are tours. A sport league with
 * none set takes its sport's (`sport.<SPORT>.sportLeague`); read through `sportLeagueNounOf`.
 */
export const SportLeagueNoun = {
  LEAGUE: 'LEAGUE',
} as const;
export type SportLeagueNoun = (typeof SportLeagueNoun)[keyof typeof SportLeagueNoun];
/** No natural order: A to Z by its display strings. */
export const SportLeagueNounOrder = alphabeticalOrder('SportLeagueNoun');

/**
 * How one side's part in a FIELD Game ended (#2008): a runner's race (#622), a golfer's round.
 * Only a FINISHED side has a finishing place; in a race every other status scores the contest's
 * "did not finish" points. A horse scratched before the start is WITHDRAWN on the field, not
 * here. A head-to-head Game's side results have none.
 */
export const GameSideStatus = {
  FINISHED: 'FINISHED',
  DID_NOT_FINISH: 'DID_NOT_FINISH',
  DISQUALIFIED: 'DISQUALIFIED',
  DID_NOT_START: 'DID_NOT_START',
} as const;
export type GameSideStatus = (typeof GameSideStatus)[keyof typeof GameSideStatus];
/** The order the values are declared in. */
export const GameSideStatusOrder = explicitOrder<GameSideStatus>({
  [GameSideStatus.FINISHED]: 0,
  [GameSideStatus.DID_NOT_FINISH]: 1,
  [GameSideStatus.DISQUALIFIED]: 2,
  [GameSideStatus.DID_NOT_START]: 3,
});

/**
 * How an entry picks its lineup. Each value has a selection engine.
 *
 * TIERED — pick N from defined tier groups; non-exclusive.
 * BUDGET_PICK — build a roster within a cost budget; non-exclusive.
 * RANDOM_DRAW — nobody picks: the commissioner's draw deals each entry members of the field
 *   at random (a sweepstake, #601); exclusive, since each is dealt once.
 */
export const ContestType = {
  TIERED: 'TIERED',
  BUDGET_PICK: 'BUDGET_PICK',
  RANDOM_DRAW: 'RANDOM_DRAW',
  /** Pick the winner of every game of each week (#716): a PREDICTION contest. */
  PICK_EM: 'PICK_EM',
  /**
   * Pick the winner of every game of a knockout before it starts, all the way to the final
   * (#721): a PREDICTION contest. A later game's pick is a team the entry picked to get there.
   */
  BRACKET: 'BRACKET',
  /**
   * Pick one team to win each week, each team once a season (#719): a PREDICTION contest. A
   * loss, a tie or a week left unsubmitted puts the entry out; the last entries standing win.
   */
  SURVIVOR: 'SURVIVOR',
  /**
   * Claim boxes of a 10x10 grid on one game (#711): a SQUARES contest. The digits 0 to 9 are
   * drawn along each side, and the box at each scoring moment's last digits wins it.
   */
  SQUARES: 'SQUARES',
  /**
   * Pick players of the teams still playing in the covered slots (#2030): a Clutch Card, tiered
   * only and playoffs only, created from its league's Clutch Card templates. A league with an
   * active Clutch Card template builds player field rows (#2025).
   */
  CLUTCH_CARD: 'CLUTCH_CARD',
} as const;
export type ContestType = (typeof ContestType)[keyof typeof ContestType];
/** No natural order: A to Z by its display strings. */
export const ContestTypeOrder = alphabeticalOrder('ContestType');

/**
 * How a contest made from a template covers the template's slot definitions (#2010; `rules/domain-model-concepts.md` §1 *What the chain means*).
 * ONE_SLOT: the commissioner picks one of them (tiered, budget, sweepstakes, squares, a week's
 * pick'em). ALL_LISTED: every listed slot of one event (a bracket, a whole-playoffs pool).
 * FROM_SLOT: a starting slot and every later listed slot of its Season (survivor). SEASON: every
 * listed slot of the Season, across its competitions (a full-tournament sweepstake, survivor or
 * pick'em, #2971), for the contest types `allowsSeasonCoverage` names. Mirrors `PrismaTemplateCoverageMode`.
 */
export const TemplateCoverageMode = {
  ONE_SLOT: 'ONE_SLOT',
  ALL_LISTED: 'ALL_LISTED',
  FROM_SLOT: 'FROM_SLOT',
  SEASON: 'SEASON',
} as const;
export type TemplateCoverageMode = (typeof TemplateCoverageMode)[keyof typeof TemplateCoverageMode];
/** From the narrowest coverage to the widest. */
export const TemplateCoverageModeOrder = explicitOrder<TemplateCoverageMode>({
  ONE_SLOT: 0,
  ALL_LISTED: 1,
  FROM_SLOT: 2,
  SEASON: 3,
});

/**
 * What a contest's tiebreaker guess is of (#368, #2018). WINNING_SCORE_TO_PAR: the event
 * winner's total against par. GAME_TOTAL_POINTS: the combined score of the slot's tiebreaker
 * Game. Mirrors `PrismaTiebreakerKind`.
 */
export const TiebreakerKind = {
  WINNING_SCORE_TO_PAR: 'WINNING_SCORE_TO_PAR',
  GAME_TOTAL_POINTS: 'GAME_TOTAL_POINTS',
} as const;
export type TiebreakerKind = (typeof TiebreakerKind)[keyof typeof TiebreakerKind];
/** A player's score first, then a game's. */
export const TiebreakerKindOrder = explicitOrder<TiebreakerKind>({
  WINNING_SCORE_TO_PAR: 0,
  GAME_TOTAL_POINTS: 1,
});

/**
 * How a contest scores its picks (#2018), one per contest or template scoring configuration.
 * STROKES_TO_PAR_TOTAL: a golfer's total against par. FINISH_POSITION_POINTS: points by finishing
 * place. KNOCKOUT_ROUND_POINTS: points for each knockout round a team wins (a bracket's correct
 * picks too). COMPOSITE_TOTAL: a player's composite scores, summed over the covered Games his team
 * plays (#2030, a Clutch Card's). CORRECT_PICK: a pick'em's or survivor's correct pick.
 * SQUARES_PERIOD_WIN: a squares box winning a period. Mirrors `PrismaScoringDefinition`.
 */
export const ScoringDefinition = {
  STROKES_TO_PAR_TOTAL: 'STROKES_TO_PAR_TOTAL',
  FINISH_POSITION_POINTS: 'FINISH_POSITION_POINTS',
  KNOCKOUT_ROUND_POINTS: 'KNOCKOUT_ROUND_POINTS',
  COMPOSITE_TOTAL: 'COMPOSITE_TOTAL',
  CORRECT_PICK: 'CORRECT_PICK',
  SQUARES_PERIOD_WIN: 'SQUARES_PERIOD_WIN',
} as const;
export type ScoringDefinition = (typeof ScoringDefinition)[keyof typeof ScoringDefinition];
/** The roster definitions first, golf's, racing's, knockout's, then players' composites, then the prediction and squares contests'. */
export const ScoringDefinitionOrder = explicitOrder<ScoringDefinition>({
  STROKES_TO_PAR_TOTAL: 0,
  FINISH_POSITION_POINTS: 1,
  KNOCKOUT_ROUND_POINTS: 2,
  COMPOSITE_TOTAL: 3,
  CORRECT_PICK: 4,
  SQUARES_PERIOD_WIN: 5,
});

/**
 * Which leaderboard a contest has, by how its entries pick (#4096): the discriminator of what a
 * row and its detail hold for the type (`ContestEntryStandingSummaryDto`, `ContestEntryStandingDetailDto`).
 * ROSTER covers every contest that picks a lineup (tiered, budget, random draw, Clutch Card).
 * Never a sport's or a league's. A squares contest has none: its grid is its board.
 */
export const LeaderboardKind = {
  ROSTER: 'ROSTER',
  BRACKET: 'BRACKET',
  PICK_EM: 'PICK_EM',
  SURVIVOR: 'SURVIVOR',
} as const;
export type LeaderboardKind = (typeof LeaderboardKind)[keyof typeof LeaderboardKind];
/** The order the values are declared in. */
export const LeaderboardKindOrder = explicitOrder<LeaderboardKind>({
  [LeaderboardKind.ROSTER]: 0,
  [LeaderboardKind.BRACKET]: 1,
  [LeaderboardKind.PICK_EM]: 2,
  [LeaderboardKind.SURVIVOR]: 3,
});

/**
 * What a contest's board is (#4377), a property of its contest type: the leaderboard it has, by
 * that leaderboard's own kind, or a squares contest's grid, which ranks no entries and so is no
 * `LeaderboardKind`. Its leaderboard values are that enum's, so the two cannot disagree.
 */
export const ContestBoard = {
  ROSTER: LeaderboardKind.ROSTER,
  BRACKET: LeaderboardKind.BRACKET,
  PICK_EM: LeaderboardKind.PICK_EM,
  SURVIVOR: LeaderboardKind.SURVIVOR,
  SQUARES: 'SQUARES',
} as const;
export type ContestBoard = (typeof ContestBoard)[keyof typeof ContestBoard];
/** The leaderboards in their own order, then the grid. */
export const ContestBoardOrder = explicitOrder<ContestBoard>({
  ...LeaderboardKindOrder.orderIndex,
  [ContestBoard.SQUARES]: 4,
});

/**
 * How an entry in a contest is made (#4377), a property of its contest type. LINEUP: participants
 * picked from an event's field, or dealt by a draw. GAME_PICKS: the winners of a covered slot's
 * games, slot by slot. BRACKET: a whole bracket's winners at once. BOXES: boxes claimed on the
 * contest's squares grid.
 */
export const ContestEntryMethod = {
  LINEUP: 'LINEUP',
  GAME_PICKS: 'GAME_PICKS',
  BRACKET: 'BRACKET',
  BOXES: 'BOXES',
} as const;
export type ContestEntryMethod = (typeof ContestEntryMethod)[keyof typeof ContestEntryMethod];
/** The order the values are declared in. */
export const ContestEntryMethodOrder = explicitOrder<ContestEntryMethod>({
  [ContestEntryMethod.LINEUP]: 0,
  [ContestEntryMethod.GAME_PICKS]: 1,
  [ContestEntryMethod.BRACKET]: 2,
  [ContestEntryMethod.BOXES]: 3,
});

/**
 * What makes a team entered in a contest while it takes entries (#4151), a property of its contest
 * type. SUBMITTING: an entry submitted for one of the contest's slots; a draft has not entered.
 * HOLDING_A_BOX: an entry holding a box, as a squares entry is submitted only at the draw. JOINING:
 * any entry, as a random draw's members submit nothing.
 */
export const EnteredBy = {
  SUBMITTING: 'SUBMITTING',
  HOLDING_A_BOX: 'HOLDING_A_BOX',
  JOINING: 'JOINING',
} as const;
export type EnteredBy = (typeof EnteredBy)[keyof typeof EnteredBy];
/** The order the values are declared in. */
export const EnteredByOrder = explicitOrder<EnteredBy>({
  [EnteredBy.SUBMITTING]: 0,
  [EnteredBy.HOLDING_A_BOX]: 1,
  [EnteredBy.JOINING]: 2,
});

/**
 * How a pick'em contest is played (#716). STRAIGHT_UP: pick the winner of every game.
 * CONFIDENCE: also rank the week's picks, giving each game a value from 1 to the number of
 * games, each used once; the most confident pick carries the highest.
 */
export const PickEmMode = {
  STRAIGHT_UP: 'STRAIGHT_UP',
  CONFIDENCE: 'CONFIDENCE',
} as const;
export type PickEmMode = (typeof PickEmMode)[keyof typeof PickEmMode];
/** The order the values are declared in. */
export const PickEmModeOrder = explicitOrder<PickEmMode>({
  [PickEmMode.STRAIGHT_UP]: 0,
  [PickEmMode.CONFIDENCE]: 1,
});

/**
 * Whether a survivor entry can pick a team again once it has used every team (#787, #2120).
 * NEVER: each team once. AGAIN_ONCE_ALL_USED: an entry that has picked every team starts a new
 * cycle with all of them. Stored on a survivor contest's rules; the domain rules read it as
 * `reuseTeamsOnceAllUsed`. Mirrors `PrismaSurvivorTeamReuse`.
 */
export const SurvivorTeamReuse = {
  NEVER: 'NEVER',
  AGAIN_ONCE_ALL_USED: 'AGAIN_ONCE_ALL_USED',
} as const;
export type SurvivorTeamReuse = (typeof SurvivorTeamReuse)[keyof typeof SurvivorTeamReuse];
/** The order the values are declared in. */
export const SurvivorTeamReuseOrder = explicitOrder<SurvivorTeamReuse>({
  [SurvivorTeamReuse.NEVER]: 0,
  [SurvivorTeamReuse.AGAIN_ONCE_ALL_USED]: 1,
});

/**
 * What a correct game pick names (#720, #2018). STRAIGHT_UP: the team that wins the game.
 * AGAINST_THE_SPREAD: the team that covers its spread. A pick'em scoring setting; a bracket's
 * knockout picks are always straight up. Mirrors `PrismaGamePickBasis`.
 */
export const GamePickBasis = {
  STRAIGHT_UP: 'STRAIGHT_UP',
  AGAINST_THE_SPREAD: 'AGAINST_THE_SPREAD',
} as const;
export type GamePickBasis = (typeof GamePickBasis)[keyof typeof GamePickBasis];
/** Straight up first, the plain rule. */
export const GamePickBasisOrder = explicitOrder<GamePickBasis>({
  STRAIGHT_UP: 0,
  AGAINST_THE_SPREAD: 1,
});

/**
 * How one game pick stands against the results (#721). CORRECT: the team picked won its game in
 * that round, or covered the spread (#720). BUSTED: the team picked is out, or did not cover, so
 * the pick can no longer come true. PUSH: against the spread, the game landed exactly on it, so
 * the pick neither won nor lost (#720). PENDING: the game is still to be decided and the team
 * picked is still in.
 */
export const PickOutcome = {
  CORRECT: 'CORRECT',
  BUSTED: 'BUSTED',
  PUSH: 'PUSH',
  PENDING: 'PENDING',
} as const;
export type PickOutcome = (typeof PickOutcome)[keyof typeof PickOutcome];
/** Undecided first, then right, push, wrong. */
export const PickOutcomeOrder = explicitOrder<PickOutcome>({
  [PickOutcome.PENDING]: 0,
  [PickOutcome.CORRECT]: 1,
  [PickOutcome.PUSH]: 2,
  [PickOutcome.BUSTED]: 3,
});

/**
 * How a survivor entry's week went (#719). SURVIVED: its team won, or its game was cancelled.
 * ELIMINATED: its team lost or tied, or the week started with no submitted pick, and that cost
 * the entry its last life. LIFE_LOST: the same, in a contest of two lives (#1754), costing a life
 * the entry stays in with. PENDING: its game is still to be decided.
 */
export const SurvivorWeekOutcome = {
  SURVIVED: 'SURVIVED',
  LIFE_LOST: 'LIFE_LOST',
  ELIMINATED: 'ELIMINATED',
  PENDING: 'PENDING',
} as const;
export type SurvivorWeekOutcome = (typeof SurvivorWeekOutcome)[keyof typeof SurvivorWeekOutcome];
/** Undecided first, then from best to worst. */
export const SurvivorWeekOutcomeOrder = explicitOrder<SurvivorWeekOutcome>({
  [SurvivorWeekOutcome.PENDING]: 0,
  [SurvivorWeekOutcome.SURVIVED]: 1,
  [SurvivorWeekOutcome.LIFE_LOST]: 2,
  [SurvivorWeekOutcome.ELIMINATED]: 3,
});

/**
 * Why a game pick was voided (#2016): its game was moved to another slot, the feed postponed it,
 * or (10h.2f.2) the seat it picked is no longer fed by the play-in it was. A voided pick stays,
 * and counts for nothing.
 */
export const PredictionVoidReason = {
  GAME_MOVED: 'GAME_MOVED',
  GAME_POSTPONED: 'GAME_POSTPONED',
  PLAY_IN_LINK_CHANGED: 'PLAY_IN_LINK_CHANGED',
} as const;
export type PredictionVoidReason = (typeof PredictionVoidReason)[keyof typeof PredictionVoidReason];
/** The order the values are declared in. */
export const PredictionVoidReasonOrder = explicitOrder<PredictionVoidReason>({
  [PredictionVoidReason.GAME_MOVED]: 0,
  [PredictionVoidReason.GAME_POSTPONED]: 1,
  [PredictionVoidReason.PLAY_IN_LINK_CHANGED]: 2,
});

// --- Selection ---

export const SelectionStatus = {
  PENDING: 'PENDING',
  LIVE: 'LIVE',
  PAUSED: 'PAUSED',
  COMPLETE: 'COMPLETE',
} as const;
export type SelectionStatus = (typeof SelectionStatus)[keyof typeof SelectionStatus];
/** The order the values are declared in. */
export const SelectionStatusOrder = explicitOrder<SelectionStatus>({
  [SelectionStatus.PENDING]: 0,
  [SelectionStatus.LIVE]: 1,
  [SelectionStatus.PAUSED]: 2,
  [SelectionStatus.COMPLETE]: 3,
});

// --- Sport Event Lifecycle ---

/** SportEvent lifecycle status. `OFFICIAL` intentionally dropped — see plans/124 §4.1. */
export const SportEventStatus = {
  /** Being prepared by an admin and hidden from commissioners until released (#431). */
  DRAFT: 'DRAFT',
  SCHEDULED: 'SCHEDULED',
  IN_PROGRESS: 'IN_PROGRESS',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
} as const;
export type SportEventStatus = (typeof SportEventStatus)[keyof typeof SportEventStatus];
/** The lifecycle, a cancelled event last. */
export const SportEventStatusOrder = explicitOrder<SportEventStatus>({
  [SportEventStatus.DRAFT]: 0,
  [SportEventStatus.SCHEDULED]: 1,
  [SportEventStatus.IN_PROGRESS]: 2,
  [SportEventStatus.COMPLETED]: 3,
  [SportEventStatus.CANCELLED]: 4,
});

/**
 * Whether a contest of one setup can be created on an event (#1007, #1929). OPEN: Create contest
 * would take it now. NOT_YET: the event is unreleased, its field not loaded, or a later-round
 * bracket's teams not set. CLOSED: the contest's cutoff on the event has passed.
 */
export const ContestOpening = {
  OPEN: 'OPEN',
  NOT_YET: 'NOT_YET',
  CLOSED: 'CLOSED',
} as const;
export type ContestOpening = (typeof ContestOpening)[keyof typeof ContestOpening];
/** Open first, then still to open, then too late. */
export const ContestOpeningOrder = explicitOrder<ContestOpening>({
  [ContestOpening.OPEN]: 0,
  [ContestOpening.NOT_YET]: 1,
  [ContestOpening.CLOSED]: 2,
});

/**
 * Which group of Create contest's event list an event is in (#3960). READY: a contest can be set
 * up on it now (`eventOpening` opens a setup of the league on it). COMING_SOON: none can yet, and
 * it starts within the coming-soon window. Any other event is not listed.
 */
export const ContestEventGroup = {
  READY: 'READY',
  COMING_SOON: 'COMING_SOON',
} as const;
export type ContestEventGroup = (typeof ContestEventGroup)[keyof typeof ContestEventGroup];
/** Ready first, then coming soon. */
export const ContestEventGroupOrder = explicitOrder<ContestEventGroup>({
  [ContestEventGroup.READY]: 0,
  [ContestEventGroup.COMING_SOON]: 1,
});

/**
 * Why a contest of one setup does not open on an event now (#2015, #1932): the wait or the close
 * behind a NOT_YET or CLOSED `ContestOpening`. NOT_YET: EVENT_NOT_RELEASED (the event is a draft),
 * FIELD_NOT_LOADED (no field yet), FIELD_NOT_DECIDED (a contest picking from the field starts at a
 * slot with a team still to be decided by the matches feeding it, #2015), BRACKET_NOT_SET (the
 * teams of the bracket's games are not all known), GAMES_NOT_SET (a contest picked week by week,
 * survivor or pick'em, starts on an event whose games are not stated yet, #3851), SPREADS_NOT_SET (a
 * pick'em against the spread starts on an event with a game missing its spread, #3851), PICKS_NOT_TIERED (a contest picking by tier
 * starts at a slot whose set, of teams or of players, is not built yet or has a tier with nobody in
 * it, #2030, #4337), FIELD_NOT_PRICED (a contest picking by price picks from a set with no prices yet,
 * #4378), RULES_DO_NOT_FIT_TIERS (its picks per tier or counted scores are more than its
 * tiers allow, so the draft must be edited first, #4337). CLOSED: EVENT_STARTED (the setup's cutoff on the event has passed), NO_GAME_LEFT (every
 * game a squares contest could be played on has kicked off).
 */
export const ContestOpeningReason = {
  EVENT_NOT_RELEASED: 'EVENT_NOT_RELEASED',
  FIELD_NOT_LOADED: 'FIELD_NOT_LOADED',
  FIELD_NOT_DECIDED: 'FIELD_NOT_DECIDED',
  BRACKET_NOT_SET: 'BRACKET_NOT_SET',
  GAMES_NOT_SET: 'GAMES_NOT_SET',
  SPREADS_NOT_SET: 'SPREADS_NOT_SET',
  PICKS_NOT_TIERED: 'PICKS_NOT_TIERED',
  FIELD_NOT_PRICED: 'FIELD_NOT_PRICED',
  RULES_DO_NOT_FIT_TIERS: 'RULES_DO_NOT_FIT_TIERS',
  EVENT_STARTED: 'EVENT_STARTED',
  NO_GAME_LEFT: 'NO_GAME_LEFT',
} as const;
export type ContestOpeningReason = (typeof ContestOpeningReason)[keyof typeof ContestOpeningReason];
/** The waits in the order they clear, then the closes. */
export const ContestOpeningReasonOrder = explicitOrder<ContestOpeningReason>({
  [ContestOpeningReason.EVENT_NOT_RELEASED]: 0,
  [ContestOpeningReason.FIELD_NOT_LOADED]: 1,
  [ContestOpeningReason.FIELD_NOT_DECIDED]: 2,
  [ContestOpeningReason.BRACKET_NOT_SET]: 3,
  [ContestOpeningReason.GAMES_NOT_SET]: 4,
  [ContestOpeningReason.SPREADS_NOT_SET]: 5,
  [ContestOpeningReason.PICKS_NOT_TIERED]: 6,
  [ContestOpeningReason.FIELD_NOT_PRICED]: 7,
  [ContestOpeningReason.RULES_DO_NOT_FIT_TIERS]: 8,
  [ContestOpeningReason.EVENT_STARTED]: 9,
  [ContestOpeningReason.NO_GAME_LEFT]: 10,
});

/** Why a contest setup's picks cannot be previewed on its event (#4378), as the API's `pickPreviewRefusal` answers it. */
export const PickPreviewRefusal = {
  /** The contest type's draw deals the picks, so nobody makes any. */
  PICKS_DEALT: 'PICKS_DEALT',
  /** The contest type's entries claim boxes on a grid, not picks. */
  BOXES_CLAIMED: 'BOXES_CLAIMED',
  /** The contest type's picks have no preview yet. */
  NO_PREVIEW_YET: 'NO_PREVIEW_YET',
  /** The event is a draft, which only a root admin sees. */
  EVENT_NOT_RELEASED: 'EVENT_NOT_RELEASED',
  /** The event has no field yet. */
  FIELD_NOT_LOADED: 'FIELD_NOT_LOADED',
  /** The picks are made by tier, and the event's tiers are not built yet or one has nobody in it. */
  PICKS_NOT_TIERED: 'PICKS_NOT_TIERED',
  /** The picks are made by price, and the event's field is not priced yet. */
  FIELD_NOT_PRICED: 'FIELD_NOT_PRICED',
} as const;
export type PickPreviewRefusal = (typeof PickPreviewRefusal)[keyof typeof PickPreviewRefusal];
/** The order the reasons are checked in: what the contest type never previews, then the waits in the order they clear. */
export const PickPreviewRefusalOrder = explicitOrder<PickPreviewRefusal>({
  [PickPreviewRefusal.PICKS_DEALT]: 0,
  [PickPreviewRefusal.BOXES_CLAIMED]: 1,
  [PickPreviewRefusal.NO_PREVIEW_YET]: 2,
  [PickPreviewRefusal.EVENT_NOT_RELEASED]: 3,
  [PickPreviewRefusal.FIELD_NOT_LOADED]: 4,
  [PickPreviewRefusal.PICKS_NOT_TIERED]: 5,
  [PickPreviewRefusal.FIELD_NOT_PRICED]: 6,
});

/** Where one provider sync run is in its lifecycle. */
export const ProviderSyncRunStatus = {
  SUBMITTED: 'SUBMITTED',
  IN_PROGRESS: 'IN_PROGRESS',
  /** The run finished and every item it took was done. */
  COMPLETED: 'COMPLETED',
  /**
   * The run finished, and at least one item was done and at least one was not (#4476): each item
   * left undone is recorded with why, and `errorCount` is how many. Final.
   */
  COMPLETED_WITH_ITEM_ERRORS: 'COMPLETED_WITH_ITEM_ERRORS',
  /** The run itself could not do its work: its source did not answer, or nothing it took was done. */
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
} as const;
export type ProviderSyncRunStatus = (typeof ProviderSyncRunStatus)[keyof typeof ProviderSyncRunStatus];
/** The order the values are declared in. */
export const ProviderSyncRunStatusOrder = explicitOrder<ProviderSyncRunStatus>({
  [ProviderSyncRunStatus.SUBMITTED]: 0,
  [ProviderSyncRunStatus.IN_PROGRESS]: 1,
  [ProviderSyncRunStatus.COMPLETED]: 2,
  [ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS]: 3,
  [ProviderSyncRunStatus.FAILED]: 4,
  [ProviderSyncRunStatus.CANCELLED]: 5,
});

/** Why a provider sync run ended as it did, where its status alone does not say (#2095). */
export const ProviderSyncRunOutcomeCode = {
  /** It completed having read nothing: no Season of the league is mapped to the provider. */
  NOTHING_MAPPED: 'NOTHING_MAPPED',
  /** It completed having read nothing: the provider's plan has no player stats. */
  NO_PLAYER_STATS: 'NO_PLAYER_STATS',
  /** It failed because an earlier try of its job stopped before it finished. */
  INTERRUPTED: 'INTERRUPTED',
} as const;
export type ProviderSyncRunOutcomeCode = (typeof ProviderSyncRunOutcomeCode)[keyof typeof ProviderSyncRunOutcomeCode];
/** The order the values are declared in. */
export const ProviderSyncRunOutcomeCodeOrder = explicitOrder<ProviderSyncRunOutcomeCode>({
  [ProviderSyncRunOutcomeCode.NOTHING_MAPPED]: 0,
  [ProviderSyncRunOutcomeCode.NO_PLAYER_STATS]: 1,
  [ProviderSyncRunOutcomeCode.INTERRUPTED]: 2,
});

/** What a provider sync run syncs (#1819). */
export const ProviderSyncKind = {
  /** A sport league's events for a year: created, kept current with the provider. */
  EVENTS: 'EVENTS',
  /** One event's field. */
  FIELD: 'FIELD',
  /** One event's scores. */
  SCORES: 'SCORES',
  /** A sport league's roster for its current Season: each player's team and position (#2025). */
  ROSTER: 'ROSTER',
  /**
   * One event's box scores (#2026): its Games in a slot a contest that picks players covers, while
   * in play, and final until the covering contests settle and for the provider league's stat
   * correction window after, in a league offering such a contest (`ContestTypeDefinition.picksPlayers`).
   */
  BOX_SCORES: 'BOX_SCORES',
} as const;
export type ProviderSyncKind = (typeof ProviderSyncKind)[keyof typeof ProviderSyncKind];
/** The order the values are declared in. */
export const ProviderSyncKindOrder = explicitOrder<ProviderSyncKind>({
  [ProviderSyncKind.EVENTS]: 0,
  [ProviderSyncKind.FIELD]: 1,
  [ProviderSyncKind.SCORES]: 2,
  [ProviderSyncKind.ROSTER]: 3,
  [ProviderSyncKind.BOX_SCORES]: 4,
});

/**
 * What a sync did with one row it read (#3283 slice 3a), as its run's change rows record it. Three
 * are about a value a root admin entered (#3281): HELD, the feed's differing value was
 * kept out by a standing correction; ENTRY_REPLACED, the feed's value replaced a fill;
 * ENTRY_AGREED, the feed sent the admin's value and the override closed. A record for the run's
 * reader: nothing reads a disposition to decide anything.
 */
export const SyncWriteDisposition = {
  UNCHANGED: 'UNCHANGED',
  CREATED: 'CREATED',
  UPDATED: 'UPDATED',
  DELETED: 'DELETED',
  /** A field row the sync moved to withdrawn: the feed no longer lists its team (#2221). */
  WITHDRAWN: 'WITHDRAWN',
  /** A row the provider sent that the writer left out: nothing of ours holds its id. Its row names the provider's id and name. */
  NOT_MATCHED: 'NOT_MATCHED',
  HELD: 'HELD',
  ENTRY_REPLACED: 'ENTRY_REPLACED',
  ENTRY_AGREED: 'ENTRY_AGREED',
  /** A row the provider sent that was not written: its championship year is closing or settled, so nothing in it changes (#4017). Its row names what the provider sent. */
  YEAR_CLOSED: 'YEAR_CLOSED',
  /** A row the provider sent that could not be used, so it was set aside before the write and the rest were written (#4494). Its row says why (`SyncRowFailureReason`). */
  FAILED: 'FAILED',
} as const;
export type SyncWriteDisposition = (typeof SyncWriteDisposition)[keyof typeof SyncWriteDisposition];
/** The order the values are declared in. */
export const SyncWriteDispositionOrder = explicitOrder<SyncWriteDisposition>({
  [SyncWriteDisposition.UNCHANGED]: 0,
  [SyncWriteDisposition.CREATED]: 1,
  [SyncWriteDisposition.UPDATED]: 2,
  [SyncWriteDisposition.DELETED]: 3,
  [SyncWriteDisposition.WITHDRAWN]: 4,
  [SyncWriteDisposition.NOT_MATCHED]: 5,
  [SyncWriteDisposition.HELD]: 6,
  [SyncWriteDisposition.ENTRY_REPLACED]: 7,
  [SyncWriteDisposition.ENTRY_AGREED]: 8,
  [SyncWriteDisposition.YEAR_CLOSED]: 9,
  [SyncWriteDisposition.FAILED]: 10,
});

/** Why a sync could not use a row the provider sent (#4494): what its FAILED change row says. */
export const SyncRowFailureReason = {
  /** The row does not read as what the feed sends there: a value is missing, or is not of its kind. */
  UNREADABLE: 'UNREADABLE',
  /** The game states a round its slot does not have; nothing may be worked out in its place. */
  ROUND_NOT_IN_SLOT: 'ROUND_NOT_IN_SLOT',
  /**
   * The game reads, is new to its series (no Game holds its id yet), and another game of the series
   * could not be read (#4602): a series' games are numbered from all of them, so it is not placed.
   */
  SERIES_NOT_WHOLE: 'SERIES_NOT_WHOLE',
} as const;
export type SyncRowFailureReason = (typeof SyncRowFailureReason)[keyof typeof SyncRowFailureReason];
/** The order the values are declared in. */
export const SyncRowFailureReasonOrder = explicitOrder<SyncRowFailureReason>({
  [SyncRowFailureReason.UNREADABLE]: 0,
  [SyncRowFailureReason.ROUND_NOT_IN_SLOT]: 1,
  [SyncRowFailureReason.SERIES_NOT_WHOLE]: 2,
});

/**
 * The kind of row a sync's change row is about (#3283 slice 3a), named by the model it is a row
 * of. One member per kind of row a sync writer writes.
 */
export const SyncWriteSubject = {
  /** An event the events sync created or kept current. */
  SPORT_EVENT: 'SportEvent',
  /** A team's row in a Season the events sync or a field sync wrote. */
  SPORT_LEAGUE_SEASON_TEAM: 'SportLeagueSeasonTeam',
  /** A player the roster sync named for the first time, or renamed. */
  SPORT_LEAGUE_PARTICIPANT: 'SportLeagueParticipant',
  /** A player's roster row in a Season: their team and position. */
  SPORT_LEAGUE_SEASON_TEAM_ROSTER_PLAYER: 'SportLeagueSeasonTeamRosterPlayer',
  /** A row of an event's field. */
  SPORT_EVENT_PARTICIPANT: 'SportEventParticipant',
  /** A participant's standing in an event. */
  SPORT_EVENT_PARTICIPANT_STANDING: 'SportEventParticipantStanding',
  /** A match of an event. */
  SPORT_EVENT_ROUND_MATCH: 'SportEventRoundMatch',
  /** A Game of a match: the game slate adds, moves and removes them. */
  SPORT_EVENT_ROUND_MATCH_GAME: 'SportEventRoundMatchGame',
  /** A side's result in a Game. */
  SPORT_EVENT_ROUND_MATCH_GAME_SIDE_RESULT: 'SportEventRoundMatchGameSideResult',
  /** A Game's player stat rows, one change row per Game whose rows were rewritten. */
  SPORT_EVENT_ROUND_MATCH_GAME_PLAYER_STAT: 'SportEventRoundMatchGamePlayerStat',
  /** A root admin's override the sync's write met (#3281). */
  ADMIN_OVERRIDE: 'AdminOverride',
  /** A week's poll the events sync stored (#2165): one change row per week, with its ranks. */
  SEASON_SLOT_POLL: 'SportLeagueSeasonCompetitionSlotPollRank',
} as const;
export type SyncWriteSubject = (typeof SyncWriteSubject)[keyof typeof SyncWriteSubject];
/** The order the values are declared in. */
export const SyncWriteSubjectOrder = explicitOrder<SyncWriteSubject>({
  [SyncWriteSubject.SPORT_EVENT]: 0,
  [SyncWriteSubject.SPORT_LEAGUE_SEASON_TEAM]: 1,
  [SyncWriteSubject.SPORT_LEAGUE_PARTICIPANT]: 2,
  [SyncWriteSubject.SPORT_LEAGUE_SEASON_TEAM_ROSTER_PLAYER]: 3,
  [SyncWriteSubject.SPORT_EVENT_PARTICIPANT]: 4,
  [SyncWriteSubject.SPORT_EVENT_PARTICIPANT_STANDING]: 5,
  [SyncWriteSubject.SPORT_EVENT_ROUND_MATCH]: 6,
  [SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME]: 7,
  [SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME_SIDE_RESULT]: 8,
  [SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME_PLAYER_STAT]: 9,
  [SyncWriteSubject.ADMIN_OVERRIDE]: 10,
  [SyncWriteSubject.SEASON_SLOT_POLL]: 11,
});

/**
 * Whether a sport league is in season (#2009): one of its Seasons' spans holds now
 * (`syncSeasonStateOf`). Each sync kind runs on its own interval for each state.
 */
export const SyncSeasonState = {
  IN_SEASON: 'IN_SEASON',
  OFFSEASON: 'OFFSEASON',
} as const;
export type SyncSeasonState = (typeof SyncSeasonState)[keyof typeof SyncSeasonState];
/** The order the values are declared in. */
export const SyncSeasonStateOrder = explicitOrder<SyncSeasonState>({
  [SyncSeasonState.IN_SEASON]: 0,
  [SyncSeasonState.OFFSEASON]: 1,
});

/**
 * How a sport event's latest automatic release check ended (#1847), as stored on the event. A
 * check that skips the event (released already, unsynced, outside its window) is not stored.
 */
export const AutoReleaseCheckOutcome = {
  /** Every ready check passed and the event was released. */
  RELEASED: 'RELEASED',
  /** A ready check failed: the event stays a draft until a later check passes. */
  HELD: 'HELD',
} as const;
export type AutoReleaseCheckOutcome = (typeof AutoReleaseCheckOutcome)[keyof typeof AutoReleaseCheckOutcome];
/** The order the values are declared in. */
export const AutoReleaseCheckOutcomeOrder = explicitOrder<AutoReleaseCheckOutcome>({
  [AutoReleaseCheckOutcome.RELEASED]: 0,
  [AutoReleaseCheckOutcome.HELD]: 1,
});

/** What a bracket still lacks before its event can be released (#4630). */
export const BracketBlockerKind = {
  /** No bracket is loaded. */
  NOT_LOADED: 'NOT_LOADED',
  /** Places that name no team and that no earlier match fills. */
  EMPTY_PLACES: 'EMPTY_PLACES',
  /** A reseeded round whose open places differ from the winners still to come into it. */
  RESEED_OPEN_PLACES: 'RESEED_OPEN_PLACES',
  /** A seed group entering a reseeded round with an odd number of teams. */
  RESEED_UNEVEN_GROUP: 'RESEED_UNEVEN_GROUP',
  /** Active field members of a seated bracket that are on no match. */
  TEAMS_NOT_PLACED: 'TEAMS_NOT_PLACED',
  /** Withdrawn field members still on a match. */
  WITHDRAWN_TEAMS_PLACED: 'WITHDRAWN_TEAMS_PLACED',
} as const;
export type BracketBlockerKind = (typeof BracketBlockerKind)[keyof typeof BracketBlockerKind];
/** Blocker order: the order the bracket service judges them in. */
export const BracketBlockerKindOrder = explicitOrder<BracketBlockerKind>({
  [BracketBlockerKind.NOT_LOADED]: 0,
  [BracketBlockerKind.EMPTY_PLACES]: 1,
  [BracketBlockerKind.RESEED_OPEN_PLACES]: 2,
  [BracketBlockerKind.RESEED_UNEVEN_GROUP]: 3,
  [BracketBlockerKind.TEAMS_NOT_PLACED]: 4,
  [BracketBlockerKind.WITHDRAWN_TEAMS_PLACED]: 5,
});

/**
 * Which ready check a DRAFT sport event must pass before it is released for contests (#1823):
 * each is passed or failed on the value it carries (`release-checks.ts`).
 */
export const ReleaseCheckKey = {
  /** Its rounds are scheduled. Value: how many rounds it has. */
  ROUNDS_SCHEDULED: 'ROUNDS_SCHEDULED',
  /** Its field is loaded. Value: how many participants are in it. */
  FIELD_LOADED: 'FIELD_LOADED',
  /** Every active field participant is in a tier. Value: how many are not. */
  TIERS_ASSIGNED: 'TIERS_ASSIGNED',
  /** No tier is empty: no entry could pick from one. Value: the empty tiers' labels. */
  TIERS_FILLED: 'TIERS_FILLED',
  /** Prices are assigned and every active field participant has one. Value: how many have none, or null before prices are assigned. */
  PRICES_ASSIGNED: 'PRICES_ASSIGNED',
  /** Its bracket is complete. Only an event played as matches has it. Value: what is missing, as BracketBlockers. */
  BRACKET_COMPLETE: 'BRACKET_COMPLETE',
  /**
   * Every seat of its Season's bracket holds a team, on an event whose postseason has seats (#2182).
   * Only judged once its field is loaded. The feed fills a seat where it sends seeds; a root admin
   * fills the rest. Value: how many seats hold no team.
   */
  SEATS_FILLED: 'SEATS_FILLED',
  /** Its sport league offers at least one active contest setup, so a contest can be made on it. Value: how many. */
  CONTEST_SETUPS_ON: 'CONTEST_SETUPS_ON',
  /**
   * Its sport league's provider scores the format the feed names for it (#2430): an event we cannot
   * score is never released. Only judged on an event whose feed names a format. Value: the format.
   */
  FORMAT_SCORED: 'FORMAT_SCORED',
} as const;
export type ReleaseCheckKey = (typeof ReleaseCheckKey)[keyof typeof ReleaseCheckKey];
/** Check order: the order the checks are judged and listed in. */
export const ReleaseCheckKeyOrder = explicitOrder<ReleaseCheckKey>({
  [ReleaseCheckKey.ROUNDS_SCHEDULED]: 0,
  [ReleaseCheckKey.FIELD_LOADED]: 1,
  [ReleaseCheckKey.TIERS_ASSIGNED]: 2,
  [ReleaseCheckKey.TIERS_FILLED]: 3,
  [ReleaseCheckKey.PRICES_ASSIGNED]: 4,
  [ReleaseCheckKey.BRACKET_COMPLETE]: 5,
  [ReleaseCheckKey.SEATS_FILLED]: 6,
  [ReleaseCheckKey.CONTEST_SETUPS_ON]: 7,
  [ReleaseCheckKey.FORMAT_SCORED]: 8,
});

/**
 * Which releases a failed ready check holds (#2049): every release, a root admin's included; only
 * the automatic one, whose sweep never judges what an admin would; or none, a warning shown on
 * the event only.
 */
export const ReleaseCheckHold = {
  /** Holds the automatic release and refuses a root admin's. */
  EVERY_RELEASE: 'EVERY_RELEASE',
  /** Holds only the automatic release; a root admin may release regardless. */
  AUTOMATIC_RELEASE: 'AUTOMATIC_RELEASE',
  /** Holds nothing: a warning to act on before it does. */
  NOTHING: 'NOTHING',
} as const;
export type ReleaseCheckHold = (typeof ReleaseCheckHold)[keyof typeof ReleaseCheckHold];
/** Most to least holding. */
export const ReleaseCheckHoldOrder = explicitOrder<ReleaseCheckHold>({
  [ReleaseCheckHold.EVERY_RELEASE]: 0,
  [ReleaseCheckHold.AUTOMATIC_RELEASE]: 1,
  [ReleaseCheckHold.NOTHING]: 2,
});

/**
 * A sport league's sync health on the root admin's Sports page (#1847), from the latest finished
 * run of each of its syncs: its event list, and its events' fields and scores.
 */
export const SportLeagueSyncHealth = {
  /** The latest finished run of every sync it has run worked. */
  OK: 'OK',
  /** The latest finished run of at least one sync failed; its SYNC issue names which. */
  ERROR: 'ERROR',
  /** It is on and has a provider, but no sync has finished a run yet. */
  NOT_RUN_YET: 'NOT_RUN_YET',
  /** It is off, or no provider syncs it: nothing runs. */
  OFF: 'OFF',
} as const;
export type SportLeagueSyncHealth = (typeof SportLeagueSyncHealth)[keyof typeof SportLeagueSyncHealth];
/** Derek's order (#1847): healthy first, off last. */
export const SportLeagueSyncHealthOrder = explicitOrder<SportLeagueSyncHealth>({
  [SportLeagueSyncHealth.OK]: 0,
  [SportLeagueSyncHealth.ERROR]: 1,
  [SportLeagueSyncHealth.NOT_RUN_YET]: 2,
  [SportLeagueSyncHealth.OFF]: 3,
});

/**
 * What needs a root admin on a sport league (#1847): one chip per type on the Sports page. No
 * linking type: the sync matches participants by feed id alone (#1850), so none waits for a link.
 */
export const SportLeagueIssueType = {
  /** The league's OPEN sync findings (#1999), counted by severity. */
  FINDINGS: 'FINDINGS',
  /** A sync whose latest finished run failed. */
  SYNC: 'SYNC',
  /** A draft event whose latest automatic release check held it. */
  RELEASE: 'RELEASE',
} as const;
export type SportLeagueIssueType = (typeof SportLeagueIssueType)[keyof typeof SportLeagueIssueType];
/** The fixed order the chips show in (#1847, #1999). A Game whose result is overdue is a GAME_OVERDUE finding (#2013). */
export const SportLeagueIssueTypeOrder = explicitOrder<SportLeagueIssueType>({
  [SportLeagueIssueType.FINDINGS]: 0,
  [SportLeagueIssueType.SYNC]: 1,
  [SportLeagueIssueType.RELEASE]: 2,
});

/** How serious a sync finding is (#1999): an ERROR also raises the alarm when it opens. */
export const ProviderSyncFindingSeverity = {
  /** Synced data is wrong or missing until someone acts. */
  ERROR: 'ERROR',
  /** Something the sync skipped or guessed at; worth a look. */
  WARNING: 'WARNING',
  /** Something the sync noticed and left alone on purpose. */
  INFO: 'INFO',
} as const;
export type ProviderSyncFindingSeverity = (typeof ProviderSyncFindingSeverity)[keyof typeof ProviderSyncFindingSeverity];
/** Most serious first: the order a list and the Sports page's counts show them in. */
export const ProviderSyncFindingSeverityOrder = explicitOrder<ProviderSyncFindingSeverity>({
  [ProviderSyncFindingSeverity.ERROR]: 0,
  [ProviderSyncFindingSeverity.WARNING]: 1,
  [ProviderSyncFindingSeverity.INFO]: 2,
});

/**
 * Why a sync found what a finding says (#2677), kept apart from what the feed sent: a typed
 * reason, never a sentence in `providerValueName`. Null on a finding whose kind says it all.
 */
export const ProviderSyncFindingReason = {
  /** A position the provider league being switched to has no code for (a re-map). */
  POSITION_NOT_AT_TARGET: 'POSITION_NOT_AT_TARGET',
  /** A conference the provider league being switched to has no code for (a re-map). */
  CONFERENCE_NOT_AT_TARGET: 'CONFERENCE_NOT_AT_TARGET',
  /** A division the provider league being switched to has no code for (a re-map). */
  DIVISION_NOT_AT_TARGET: 'DIVISION_NOT_AT_TARGET',
  /** A Season the provider league being switched to has no id for (a re-map). */
  SEASON_NOT_AT_TARGET: 'SEASON_NOT_AT_TARGET',
  /** A slot the provider league being switched to does not place (a re-map). */
  SLOT_NOT_AT_TARGET: 'SLOT_NOT_AT_TARGET',
  /** A seed group the provider league being switched to has no value for (a re-map). */
  SEED_GROUP_NOT_AT_TARGET: 'SEED_GROUP_NOT_AT_TARGET',
  /** A scored format the provider league being switched to does not score (a re-map). */
  SCORED_FORMAT_NOT_AT_TARGET: 'SCORED_FORMAT_NOT_AT_TARGET',
  /** A session type the provider league being switched to has none of (a re-map). */
  SESSION_TYPE_NOT_AT_TARGET: 'SESSION_TYPE_NOT_AT_TARGET',
  /** A team the provider league being switched to has no id for (a re-map). */
  TEAM_NOT_AT_TARGET: 'TEAM_NOT_AT_TARGET',
  /** An event the provider league being switched to has no id for (a re-map). */
  EVENT_NOT_AT_TARGET: 'EVENT_NOT_AT_TARGET',
  /** A player the provider league being switched to has no id for (a re-map). */
  PLAYER_NOT_AT_TARGET: 'PLAYER_NOT_AT_TARGET',
  /** A re-map's Game has a team with no id at the provider league switched to. */
  GAME_TEAM_ID_MISSING: 'GAME_TEAM_ID_MISSING',
  /** A re-map's Game has no date to find it by. */
  GAME_DATE_MISSING: 'GAME_DATE_MISSING',
  /** A re-map's Game's one game there is also another Game's. */
  GAME_SHARED: 'GAME_SHARED',
  /** No game of a re-map's Game's two teams on its day there. */
  GAME_NONE_ON_DAY: 'GAME_NONE_ON_DAY',
  /** More than one game of its two teams on its day there; the finding's `reasonCount` says how many. */
  GAME_AMBIGUOUS_ON_DAY: 'GAME_AMBIGUOUS_ON_DAY',
  /** A game a root admin confirmed on a slot whose Game the re-map did not match. */
  SLOT_GAME_NOT_MATCHED: 'SLOT_GAME_NOT_MATCHED',
  /** Rounds of a completed event the feed neither scored nor called off; the finding's `reasonCount` says how many (#3523). */
  ROUNDS_NOT_SCORED: 'ROUNDS_NOT_SCORED',
  /** Results the feed sent past a completed event's correction window that differ from the stored ones; the finding's `reasonCount` says how many (#3798). */
  RESULTS_DIFFER_FROM_STORED: 'RESULTS_DIFFER_FROM_STORED',
  /** A fed final refused because the match's winner or loser already played a next match with a result or scores (#3833). */
  RESULT_LOCKED_BY_NEXT_MATCH: 'RESULT_LOCKED_BY_NEXT_MATCH',
  /** A fed final refused because the match's teams are not both known yet (#3833). */
  MATCH_SIDES_NOT_SET: 'MATCH_SIDES_NOT_SET',
  /** A fed final refused because its scores cannot be saved for the match, such as a tie where the match cannot end level (#3833). */
  MATCH_RESULT_INVALID: 'MATCH_RESULT_INVALID',
  /**
   * A feed team in a week's published poll that maps no participant of the league (#2165), on an
   * UNMAPPED_PARTICIPANT finding: the whole poll is held, never written without it, and is written
   * by the first events sync after the team is mapped.
   */
  WEEK_POLL_WAITING: 'WEEK_POLL_WAITING',
  /** Results the feed sent for an event whose championship year takes no change any more (#4017); the finding's `reasonCount` says how many differ from the stored ones. */
  CHAMPIONSHIP_YEAR_CLOSED: 'CHAMPIONSHIP_YEAR_CLOSED',
} as const;
export type ProviderSyncFindingReason = (typeof ProviderSyncFindingReason)[keyof typeof ProviderSyncFindingReason];
/** The order the reasons are listed in. */
export const ProviderSyncFindingReasonOrder = explicitOrder<ProviderSyncFindingReason>({
  [ProviderSyncFindingReason.POSITION_NOT_AT_TARGET]: 0,
  [ProviderSyncFindingReason.CONFERENCE_NOT_AT_TARGET]: 1,
  [ProviderSyncFindingReason.DIVISION_NOT_AT_TARGET]: 2,
  [ProviderSyncFindingReason.SEASON_NOT_AT_TARGET]: 3,
  [ProviderSyncFindingReason.SLOT_NOT_AT_TARGET]: 4,
  [ProviderSyncFindingReason.SEED_GROUP_NOT_AT_TARGET]: 5,
  [ProviderSyncFindingReason.SCORED_FORMAT_NOT_AT_TARGET]: 6,
  [ProviderSyncFindingReason.SESSION_TYPE_NOT_AT_TARGET]: 7,
  [ProviderSyncFindingReason.TEAM_NOT_AT_TARGET]: 8,
  [ProviderSyncFindingReason.EVENT_NOT_AT_TARGET]: 9,
  [ProviderSyncFindingReason.PLAYER_NOT_AT_TARGET]: 10,
  [ProviderSyncFindingReason.GAME_TEAM_ID_MISSING]: 11,
  [ProviderSyncFindingReason.GAME_DATE_MISSING]: 12,
  [ProviderSyncFindingReason.GAME_SHARED]: 13,
  [ProviderSyncFindingReason.GAME_NONE_ON_DAY]: 14,
  [ProviderSyncFindingReason.GAME_AMBIGUOUS_ON_DAY]: 15,
  [ProviderSyncFindingReason.SLOT_GAME_NOT_MATCHED]: 16,
  [ProviderSyncFindingReason.ROUNDS_NOT_SCORED]: 17,
  [ProviderSyncFindingReason.RESULTS_DIFFER_FROM_STORED]: 18,
  [ProviderSyncFindingReason.RESULT_LOCKED_BY_NEXT_MATCH]: 19,
  [ProviderSyncFindingReason.MATCH_SIDES_NOT_SET]: 20,
  [ProviderSyncFindingReason.MATCH_RESULT_INVALID]: 21,
  [ProviderSyncFindingReason.WEEK_POLL_WAITING]: 22,
  [ProviderSyncFindingReason.CHAMPIONSHIP_YEAR_CLOSED]: 23,
});

/**
 * Where a sync finding stands (#1999). The sync raises it OPEN; it is RESOLVED when the sync
 * stops seeing it or an admin fixes it, and WAIVED when an admin accepts it, with a note. A
 * waived finding stays waived when the sync sees it again; a resolved one opens again.
 */
export const ProviderSyncFindingStatus = {
  OPEN: 'OPEN',
  RESOLVED: 'RESOLVED',
  WAIVED: 'WAIVED',
} as const;
export type ProviderSyncFindingStatus = (typeof ProviderSyncFindingStatus)[keyof typeof ProviderSyncFindingStatus];
/** The order the values are declared in. */
export const ProviderSyncFindingStatusOrder = explicitOrder<ProviderSyncFindingStatus>({
  [ProviderSyncFindingStatus.OPEN]: 0,
  [ProviderSyncFindingStatus.RESOLVED]: 1,
  [ProviderSyncFindingStatus.WAIVED]: 2,
});

/**
 * What a sync finding is about (#1999). Each kind names its subject: the sport league always,
 * then the event, the Provider and the provider's own value where the kind has them. Later
 * slices add their kinds here, with their actions.
 */
export const ProviderSyncFindingKind = {
  /**
   * A Provider has rate limited every call for a while (league model 1c), so its syncs keep
   * being put off: a WARNING after a quarter of an hour, an ERROR once it has lasted the
   * league's quiet threshold (`ProviderLeague.quietAfterMinutes`). Resolved by the Provider's
   * next answer. Subject: each league it syncs, and the Provider.
   */
  PROVIDER_RATE_LIMITED: 'PROVIDER_RATE_LIMITED',
  /**
   * The feed sent a participant id no participant of the league is mapped to, so its results
   * had nowhere to land. Subject: league, Provider and the provider's participant id.
   */
  UNMAPPED_PARTICIPANT: 'UNMAPPED_PARTICIPANT',
  /**
   * A Provider's webhooks are switched on but its signing secret is not set in this
   * environment, so its notifications are refused. Subject: each league it syncs, and the
   * Provider.
   */
  WEBHOOK_SECRET_MISSING: 'WEBHOOK_SECRET_MISSING',
  /**
   * The league's events sync has no Season to read from its selected Provider (#2003): its last
   * Season mapped to the Provider has ended and no later one is mapped. A root admin adds the next
   * Season (#1995, createSportLeagueSeason); the sync resolves this once a mapped Season covers
   * today. Subject: league and Provider.
   */
  SEASON_MISSING: 'SEASON_MISSING',
  /**
   * A field sync's provider sent the event with no participants. Subject: league, event, Provider
   * and the FIELD sync; the next field sync with participants resolves it.
   */
  NO_PROVIDER_PARTICIPANTS: 'NO_PROVIDER_PARTICIPANTS',
  /**
   * A scores sync's provider sent no live-score updates for the event. Subject: league, event,
   * Provider and the SCORES sync; the next scores sync with updates resolves it.
   */
  NO_PROVIDER_LIVE_SCORES: 'NO_PROVIDER_LIVE_SCORES',
  /**
   * The provider listed games with the event's field, but a domain rule refused writing them to the
   * event (#3061). Subject: league, event and Provider; the next field sync whose games are not
   * refused resolves it.
   */
  GAMES_NOT_SYNCED: 'GAMES_NOT_SYNCED',
  /**
   * The events sync read a code the provider names a game's place by (`REG:5`, `POST:3`, a
   * tournament id) that none of the league's slot provider mappings includes (#2005): its games are
   * not synced. INFO, since a preseason week or an all-star game is left out on purpose; waiving it
   * marks the code as known and excluded, and the sync then leaves it quiet. Subject: league,
   * Provider and the code.
   */
  SLOT_VALUE_UNMAPPED: 'SLOT_VALUE_UNMAPPED',
  /**
   * The league's selected provider mapping names a provider league code its Provider does not read
   * (#2005): no enabled league row of the sport has the code, or the adapter has no reader for it.
   * Nothing is read, rather than every league of the sport, and the events sync fails until the
   * mapping or the league row is fixed. ERROR. Subject: league and Provider.
   */
  PROVIDER_LEAGUE_UNKNOWN: 'PROVIDER_LEAGUE_UNKNOWN',
  /**
   * The events sync read a tournament that no code places and whose normalized name no NAME_PATTERN
   * mapping of the league matches (#2011): no Season slot is created and it is not synced. INFO,
   * as for an unmapped code (inclusion only). "Link to existing" adds its name as a pattern of a
   * slot definition; a tournament with no definition waits for the migration that adds one.
   * Subject: league, Provider and the normalized name, with the feed's name.
   */
  SLOT_NAME_UNMATCHED: 'SLOT_NAME_UNMATCHED',
  /**
   * A tournament's normalized name matched the NAME_PATTERN mappings of more than one slot
   * definition, or of one whose Season slot another tournament is already linked to (#2011): it is
   * linked to none. ERROR, since a tournament the league plays is missing until the patterns are
   * fixed. Subject: league, Provider and the normalized name, with the feed's name.
   */
  SLOT_NAME_AMBIGUOUS: 'SLOT_NAME_AMBIGUOUS',
  /**
   * A tournament's normalized name matched one slot definition, but the Season has no competition
   * for that definition's competition, so no Season slot could be made and the tournament is not
   * synced (#2011, #2153). ERROR, since a tournament the league plays is missing until the Season's
   * competition is added. Subject: league, Provider and the normalized name, with the feed's name.
   */
  SLOT_SEASON_COMPETITION_MISSING: 'SLOT_SEASON_COMPETITION_MISSING',
  /**
   * The events sync placed games in a Season slot dated outside the Season's span (#2012): before
   * it starts or after it ends. The games are still written. WARNING, since the Season row's span
   * is what to check, and the season lead counts from it (#2259). A completed run of every Season
   * the league syncs resolves the ones it did not raise again (#2537). Subject: league, Provider and
   * the code.
   */
  SLOT_OUTSIDE_SEASON: 'SLOT_OUTSIDE_SEASON',
  /**
   * The events sync read games whose feed names no place for them (no round or week) that no root
   * admin confirmed on a Season slot and no seat places (#2012, #2349): they are not synced until a
   * root admin confirms a slot's games. INFO, since a feed with no round marker lists every game of
   * its days (college football's other bowls); inclusion only. Only games inside the Season's span
   * count. Subject: league, Provider and the provider's id for the Season; a root admin's
   * confirmation of a slot's games (`season-slot-games-service`) settles only this one.
   * Also raised as a WARNING on an event, with no provider value (#3653): the field sync's slate
   * read a game in a Season slot that plays several of the event's rounds that states none of
   * them (`roundInPlace`), so the game is left out. It resolves on the field sync whose games all
   * state their round.
   */
  GAMES_UNPLACED: 'GAMES_UNPLACED',
  /**
   * A Season still open or to come has slots its provider places by date window whose window is
   * missing or still tentative (#2012, #1924): games in them may not be placed. WARNING, one per
   * such slot (#2909); a slot's resolves once its window is confirmed. Subject: league, Provider and
   * the Season slot.
   */
  SLOT_DATES_NEEDED: 'SLOT_DATES_NEEDED',
  /**
   * A field sync wrote an event's field, but no active participant has a value for any source its
   * sport league's tier and pricing profiles list (#2160), so it was not tiered or priced. WARNING.
   * Subject: league, event and Provider; the next field follow-up that orders the field resolves it.
   */
  FIELD_HAS_NO_ORDER: 'FIELD_HAS_NO_ORDER',
  /**
   * A provider's webhook named a game id no Game is mapped to (#2007): nothing is synced for it,
   * since a notification routes only to the Game its id is mapped to. WARNING; a schedule sync
   * that maps the id, or a game the provider dropped, leaves it to resolve by hand. Subject:
   * league, Provider and the provider's game id.
   */
  GAME_UNKNOWN: 'GAME_UNKNOWN',
  /**
   * The provider re-issued a game's id (#2007): a game with a new id was placed by its match's
   * teams and its game number at a Game mapped to an old id the feed no longer sends. The mapping
   * moved to the new id. WARNING. Subject: league, event, Provider and the new id.
   */
  GAME_ID_REISSUED: 'GAME_ID_REISSUED',
  /**
   * The provider moved a game to another event (#2007), such as a game moved to another week: the
   * old Game is kept with its picks, marked moved to the Game the game is played at now, and the
   * mapping moved with it. WARNING until picks on the old Game are voided (#2016). Subject:
   * league, the event it moved to, Provider and the provider's game id.
   */
  GAME_MOVED: 'GAME_MOVED',
  /**
   * A slot's tiebreaker game was cancelled or moved to another slot (#2048), so the rule chose
   * another; entries' guesses carry over to it. WARNING. Subject: league and event; no Provider or
   * value, since the choice is the app's own. A root admin resolves it once they have checked the new game.
   */
  TIEBREAKER_GAME_REPLACED: 'TIEBREAKER_GAME_REPLACED',
  /**
   * A released event playing a rest-of-phase slot (a season's bowls) holds an active team none of
   * whose games is placed in its slots any more (#2223): the game moved to another slot, such as a
   * CFP game placed once its seeds were. A draft withdraws such a team by itself (#2221); a
   * released event keeps it, since a contest may already hold it, so a contest offers a team that
   * plays none of its games. WARNING. Subject: league, event, Provider and the team's feed id, with
   * its name; the field sync that finds the team's game back in the slots, or the team withdrawn,
   * resolves it.
   */
  FIELD_TEAM_WITHOUT_GAME: 'FIELD_TEAM_WITHOUT_GAME',
  /**
   * A sync run ended FAILED (#2092): its feed threw, its job failed, or an earlier try stopped
   * mid-run. ERROR. Subject: league, event (none for a league's events sync), Provider and the
   * run's sync kind; the finding names the latest run that failed. The next COMPLETED run of the
   * same subject resolves it. The Sports page's Sync chip lists these.
   */
  SYNC_FAILED: 'SYNC_FAILED',
  /**
   * A sync run completed, but could not use some of the rows the provider sent (#4494): each is a
   * FAILED change row of the run with its reason, and every other row was written. ERROR, since
   * what the row is about stays as it was: a slot cannot finish on a golfer or game whose row cannot
   * be read. The way out is the feed's corrected row at the next sync, or a root admin entering
   * that golfer's or game's result by hand, which the slot finishes on. Subject and sync kind as
   * SYNC_FAILED's; it names the latest such run and counts its failed rows. The next run of the
   * same subject that fails no row resolves it.
   */
  SYNC_ROWS_FAILED: 'SYNC_ROWS_FAILED',
  /**
   * A field sync's feed put a team in a conference code the league's provider mapping has no row
   * for (#2052): the team gets no conference for the Season. WARNING, since a conference the league
   * plays is missing until a migration adds it. Only a league that names conference codes raises
   * it. Subject: league, Provider and the code, with the team's name.
   */
  CONFERENCE_UNMAPPED: 'CONFERENCE_UNMAPPED',
  /**
   * A field sync's feed put a team in a division code its conference has no row for (#2052): the
   * team is written with its conference and no division. WARNING. Subject: league, Provider and the
   * code, with the conference's name.
   */
  DIVISION_UNMAPPED: 'DIVISION_UNMAPPED',
  /**
   * A root admin's seed load read a seed in a group value the league's provider mapping has no row
   * for (10h.3a, a World Cup group): the seed seats no team. WARNING, since a group the competition
   * plays is missing until a migration adds its row. Subject: league, Provider and the value.
   */
  SEED_GROUP_UNMAPPED: 'SEED_GROUP_UNMAPPED',
  /**
   * A roster sync's feed gave a player a position code the league's provider mapping has no row
   * for (#3602): neither a position of the league, pickable or not, nor the feed's spelling of no
   * position. The player is left off the roster for the run. WARNING, since the code is unknown
   * until a migration maps it. One per league, Provider and code, named by the first player the
   * feed sent with it; the first full roster sync that finds the code mapped, or no longer sent,
   * resolves it. Subject: league, Provider and the code as sent.
   */
  POSITION_UNMAPPED: 'POSITION_UNMAPPED',
  /**
   * A Season still open or to come has slots whose competition names a conference that no team
   * holds in the Season yet (#2052): the slots place no game, since a conference's slot takes only
   * its teams' games and the field sync writes a team's Season conference. WARNING; it resolves once
   * the slot's conference has teams. One per such slot (#2909). Subject: league, Provider and the
   * Season slot.
   */
  CONFERENCE_TEAMS_MISSING: 'CONFERENCE_TEAMS_MISSING',
  /**
   * A league's box scores were asked of a Provider whose plan includes no player stats (#2026):
   * the Provider row's `hasPlayerStats` is off, or the provider refused the league's stats reads.
   * Nothing is read or written. ERROR, since a league that offers stat contests cannot score them.
   * Subject: league and Provider; a box score read that succeeds resolves it.
   */
  PROVIDER_PLAN_HAS_NO_STATS: 'PROVIDER_PLAN_HAS_NO_STATS',
  /**
   * A box score named a player who plays no side of the Game (#2026): neither the player's own
   * field row nor their Season roster row's team is a side of the Game's Match, or the player has
   * no roster row in the Season. Their stat rows are refused; the rest of the box score is written.
   * WARNING. Subject: league, event, Provider and the player's feed id, with their name.
   */
  BOX_SCORE_PLAYER_NOT_IN_GAME: 'BOX_SCORE_PLAYER_NOT_IN_GAME',
  /**
   * A Game is still scheduled or in progress more than the overdue wait after it should have ended
   * (#2013): its scheduled start plus its provider league's typical game length (`gameOverdueExpectedEnd`).
   * WARNING, since its result has not come from the feed. The sync tick raises it, once per overdue
   * wait it stays so, and resolves it once the Game is no longer overdue: finished, cancelled,
   * postponed or moved to another start. Subject: league, event, Provider and the provider's game id.
   */
  GAME_OVERDUE: 'GAME_OVERDUE',
  /**
   * A draft contest picking from the field (tiered, budget, sweepstakes) reached its cutoff while
   * a game of its first slot still waited for a team (#2015): it opens only once every team of that
   * slot is known, so it can never open. The league's schedule overlaps its rounds. WARNING.
   * Subject: league and event; no Provider or value, since the rule is the app's own. The lifecycle
   * raises it while such a draft's slot is undecided; a root admin resolves it.
   */
  FIELD_CONTEST_CANNOT_OPEN: 'FIELD_CONTEST_CANNOT_OPEN',
  /**
   * The feed postponed a Game and has given it no new date: it is still POSTPONED more than the
   * postponed wait after its scheduled start (#2013, `gamePostponedWaitStart`). WARNING: the slot
   * waits on it, so a root admin may complete the slot without it. The sync tick raises it, once
   * per postponed wait it stays so, and resolves it once the Game has a new date or is played,
   * cancelled or moved. Subject: league, event, Provider and the provider's game id.
   */
  GAME_POSTPONED_NO_DATE: 'GAME_POSTPONED_NO_DATE',
  /**
   * A COMPLETED slot's Matches changed so its family's completion rule no longer holds (#2013): a
   * Match moved back from final, or the feed took back a tournament's final. COMPLETED is final, so
   * the slot stays COMPLETED and this tells a root admin, who corrects it through Re-settle (ADR
   * 0013). WARNING. Raised by the slot status refresh, one per slot. Subject: league, event and the
   * Season slot; no Provider. Re-settle on the slot resolves it (18.B); a root admin can waive it.
   */
  SLOT_CHANGED_AFTER_COMPLETED: 'SLOT_CHANGED_AFTER_COMPLETED',
  /**
   * A box score changed a Game whose contest picking players has already settled (#2026): a stat
   * correction after settlement. Nothing re-scores the contest: a root admin corrects it through
   * Re-settle (domain-model-concepts §4 *Not in the model*). WARNING. Raised by the box score writer, once per Game and correction.
   * Subject: league, event, the Game's Season slot, Provider and the provider's game id. Re-settle
   * on the slot resolves it (18.B); a root admin can waive it.
   */
  STATS_CHANGED_AFTER_SETTLEMENT: 'STATS_CHANGED_AFTER_SETTLEMENT',
  /**
   * A contest picking players waits to settle on a final Game whose box score has not been read
   * since it went final (#2670), past its provider league's `finalBoxScoreWaitMinutes`. The
   * contest keeps waiting, never settling on unseen stats; a league whose plan has no player stats
   * also has PROVIDER_PLAN_HAS_NO_STATS open, which is the cause. ERROR. Raised by the contest's
   * settlement, once per Game. Subject: league, event, the Game's Season slot, Provider and the
   * provider's game id. It resolves once the slot's Games have their final box scores.
   */
  FINAL_BOX_SCORE_MISSING: 'FINAL_BOX_SCORE_MISSING',
  /**
   * A draft postseason event's field is loaded while seats of its Season's bracket hold no team
   * (#2182): the feed sends no seed for them, so a root admin sets them from the published bracket
   * in the slot dialog. Seeds are never worked out. WARNING; the SEATS_FILLED ready check holds
   * every release inside the league's automatic release window. Subject: league and event; no
   * Provider. It resolves once every seat holds a team.
   */
  BRACKET_SEATS_EMPTY: 'BRACKET_SEATS_EMPTY',
  /**
   * A postseason event's seats make a bracket the advancement rule cannot read (#2182): a seat's
   * match outside its round, or a round whose match count fits no rule. Its bracket is left
   * unloaded. ERROR, since its migration has a fault. Subject: league and event; no Provider. It
   * resolves once its seats are read again and fit.
   */
  BRACKET_SEATS_UNREADABLE: 'BRACKET_SEATS_UNREADABLE',
  /**
   * A team's rating window holds a completed Game with no box score at all (#2028): no stat row
   * was ever written for it, so its players are rated 0 there. WARNING. Raised by the rating job,
   * one per league and team. Subject: league, and the team's participant id in providerValue (its
   * name in providerValueName, for display); no Provider. Re-run rates the league again; a run
   * that finds the history resolves it.
   */
  PLAYER_RATING_HISTORY_MISSING: 'PLAYER_RATING_HISTORY_MISSING',
  /**
   * A game a root admin confirmed on one Season slot whose teams a playoff slot holding it has since
   * seated (#2349): the game stays where it was confirmed, never moved by the sync. WARNING until a
   * root admin confirms it elsewhere or takes it off. Subject: league, Provider and the provider's
   * game id.
   */
  GAME_PLACEMENT_CONFLICT: 'GAME_PLACEMENT_CONFLICT',
  /**
   * A postseason whose competition has a third-place match cannot link its semifinal losers to it
   * (#2353): its definition is not exactly two SEMIFINAL matches and one THIRD_PLACE match, or the
   * provider's own loser sources disagree with the definition (semifinal n's loser fills side n;
   * the fed load, 10h.2g.2). ERROR, as BRACKET_SEATS_UNREADABLE: the bracket is left unloaded, a
   * mismatch surfaced and never bridged. Subject: league
   * and event; no Provider. It resolves once the bracket loads.
   */
  THIRD_PLACE_SOURCE_MISMATCH: 'THIRD_PLACE_SOURCE_MISMATCH',
  /**
   * Two provider games could be one match's game (10h.2d): on a competition whose field comes from
   * its seats, both are between the match's two teams and kick off after both sides were set (the
   * vendor listing a game twice). Neither is linked, never one chosen by order. WARNING, one per
   * game. Subject: league, event, Provider and the provider's game id. The match links on the next
   * scores sync once the feed lists only one of them; a root admin resolves the finding then.
   */
  GAME_MATCH_AMBIGUOUS: 'GAME_MATCH_AMBIGUOUS',
  /**
   * A result changed after its Season slot completed (18.B): a score corrected on a final Match
   * (24-21 becomes 24-20), a golf round's strokes corrected, or a race's finishing order changed by
   * the stewards, while the slot stays COMPLETED. The new result is stored; the settled standings
   * stay as they were until a root admin re-settles the slot (domain-model-concepts §4 *Not in the model*). WARNING. Raised by every
   * result writer (Match, stroke-play rounds, race order) through their one settled-slot step.
   * Subject: league, event and the Season slot; no Provider. Re-settle on the slot resolves it; a
   * root admin can waive it.
   */
  RESULT_CHANGED_AFTER_SETTLEMENT: 'RESULT_CHANGED_AFTER_SETTLEMENT',
  /**
   * A provider event played by a field (its slot's match format is FIELD) whose feed lists no
   * rounds and no sessions yet (#2355): its round count is the feed's, so the event is not created
   * until the feed lists them, never with a guessed count. INFO. Subject: league, Provider and the
   * provider's event id. It resolves once the event is created; if the event starts first, it is
   * never created, and its finding stays open as a WARNING.
   */
  EVENT_ROUNDS_UNLISTED: 'EVENT_ROUNDS_UNLISTED',
  /**
   * A provider event whose feed states a round count our event cannot take (#3653): one across
   * several head-to-head slots, a round in each, stating another count (not made: skip reason
   * ROUND_COUNT_MISMATCH), or one already made whose feed now states fewer rounds than it holds
   * not called off (#3679), or a new count once it has started (every round is kept; more rounds
   * before its start are added instead, with no finding). WARNING. Subject: league, Provider and
   * the provider's event id, and our event where one was made; `reasonCount` is the count stated.
   * It resolves on the events sync that finds the counts agreeing or the rounds added, or with a
   * full run that no longer sends the event. A shortened event's lost round is called off by the
   * feed naming it or by a root admin cancelling its Games, never picked from a count.
   */
  EVENT_ROUNDS_MISMATCH: 'EVENT_ROUNDS_MISMATCH',
  /**
   * A Season slot a contest open or live covers is past its end with no Game in it (#2383): the
   * feed never filled it, so its contests cannot settle. WARNING, raised by the sync tick once per
   * overdue wait after the slot's end while it holds. Subject: league, Provider and the Season slot.
   * It resolves once the slot has a Game, or is completed or cancelled; nothing here infers that it
   * was not played. A slot with no dates has no end to be past, so it is never read here: one its
   * provider places by date window is reported by SLOT_DATES_NEEDED until its window is confirmed;
   * one placed by code that the feed never lists has no finding (raised as a Feed question).
   */
  SLOT_HAS_NO_GAMES: 'SLOT_HAS_NO_GAMES',
  /**
   * A Season competition completed and its FINAL slot names no single winner (#2158): the FINAL was
   * cancelled or has no result, it holds more than one Match, or the competition has two real FINAL
   * slots (a data error). No champion is written; one is never guessed from a score or a date.
   * WARNING, raised by the Season competition status refresh. Subject: league, the FINAL's event
   * when it has one, and each FINAL Season slot; no Provider. It resolves when a later refresh finds
   * exactly one winner.
   */
  CHAMPION_UNDETERMINED: 'CHAMPION_UNDETERMINED',
  /**
   * A completed competition's champion changed (#2158): the feed corrected its FINAL's result (a
   * walkover reversed, a protest upheld). The champion follows the feed at once, since no contest
   * settles it; contests covering the FINAL still change only through Re-settle (18.B). INFO, so a
   * root admin sees it. Raised by the Season competition status refresh. Subject: league, the
   * FINAL's event and its Season slot; no Provider.
   */
  CHAMPION_CHANGED: 'CHAMPION_CHANGED',
  /**
   * A provider event whose format its league's provider mapping does not score (#2430): the
   * Zurich Classic's team stroke play on a feed scored as individual stroke play. The events sync
   * never offers it, so it has no event and no contest: INFO. An event made before its feed named
   * such a format is held at release (the FORMAT_SCORED ready check), and is an ERROR, since it may
   * already be released with contests on it. Raised by the events sync. Subject: league, Provider
   * and the provider's event id. It resolves once the feed no longer sends the event with an
   * unscored format.
   */
  EVENT_FORMAT_NOT_SCORED: 'EVENT_FORMAT_NOT_SCORED',
  /**
   * An event an OPEN or ACTIVE contest covers whose provider's feed no longer lists it, before it
   * starts (#2431): a tournament the provider dropped from its schedule, so its contests would
   * wait on scores that never come. Root admins only, as an ERROR: no commissioner or member is
   * told. Raised by the events sync, for every synced league whose events hold the provider's id.
   * Subject: league, Provider, the event and the provider's id for it. It resolves once the feed
   * lists the event again, or no open or live contest covers it any more, or it is completed or
   * cancelled. No sync resolves it once the event has started (a dropped event's start passes
   * with no feed to move it on): a root admin cancels the event or waives the finding. A listing
   * with no event at all raises one for the Season instead (no event, the Season's provider id), so
   * an outage that empties the feed raises one ERROR rather than one per event.
   */
  COVERED_EVENT_UNLISTED: 'COVERED_EVENT_UNLISTED',
  /**
   * A Season slot a Season's slate placed games on whose event the model cannot name (#2442): its
   * competition has no name and the feed names none of its games' places, so the events sync makes
   * no event for it. A slate names none of our events, so its own name is never used. Root admins
   * only, as a WARNING. Raised by the events sync, for every synced league. Subject: league,
   * Provider, the Season slot and the slate's provider id (the Season's). It resolves once the
   * slot's event is made, or the slate no longer reaches the slot.
   */
  EVENT_NAME_MISSING: 'EVENT_NAME_MISSING',
  /**
   * A roster names a player on a team the league's provider mapping knows but the Season's team
   * list does not (#2422): the player is left off the roster, since the roster never makes a team
   * or its Season row. WARNING, one per league and team. Raised by the roster sync. Subject:
   * league, Provider and the team's participant id. A team id no team is mapped from stays
   * UNMAPPED_PARTICIPANT. It resolves on the first roster sync that finds the team in the Season's
   * team list, or no longer lists a player on it.
   */
  ROSTER_TEAM_NOT_IN_SEASON: 'ROSTER_TEAM_NOT_IN_SEASON',
  /**
   * A roster lists a player on several teams in the Season and does not say which is theirs now
   * (#2777): a feed whose season list names each team a player played for, with no date or current
   * marker (BALLDONTLIE's NHL players). The roster keeps one team per player and a Season, and
   * list order is not a fact, so the player is left off the roster. WARNING, one per league and
   * player, raised by the roster sync only for a player whose position can be picked. Subject:
   * league, Provider and the player's feed id in providerValue, with the feed's name for them. It
   * resolves on the first roster sync that lists the player on one team, or no longer lists them.
   */
  ROSTER_PLAYER_TEAMS_UNSTATED: 'ROSTER_PLAYER_TEAMS_UNSTATED',
  /**
   * A roster lists a player on a team with no position (#2930): the feed sends none. The roster
   * keeps a player only at a position the league maps, and a position is never guessed, so the
   * player is left off the roster. WARNING, one per league and player. Subject: league, Provider
   * and the player's feed id in providerValue, with the feed's name for them. It resolves on the
   * first roster sync that gives the player a position, or no longer lists them.
   */
  ROSTER_PLAYER_POSITION_UNSTATED: 'ROSTER_PLAYER_POSITION_UNSTATED',
  /**
   * A Season with no team rows whose teams no game the events sync read names (#2907): a team gets
   * its Season row only from a game of the Season, so the Season has no teams for its seats and
   * conference slots. Its slate names none yet (a series league before its playoffs) and the
   * league's provider reads no regular-season games, or read none over the Season's dates. WARNING,
   * one per league, Provider and the provider's id for the Season, raised only once the Season has
   * started (before then a schedule not yet posted is expected, and only logged); it resolves once
   * the Season has team rows. Nothing is guessed from the teams list.
   */
  SEASON_TEAMS_UNSOURCED: 'SEASON_TEAMS_UNSOURCED',
  /**
   * A Season slot a contest open or live covers, not over, still has no posted start once its start
   * is due (#3064, `slotStartDueAt`): at its window start, or a day after its contest's other covered
   * slots all completed. Its picks cannot lock without one. WARNING, raised by the provider findings
   * check on every run while it holds. Subject: league, Provider and the Season slot. It resolves
   * once the slot has a posted start, or is completed or cancelled. No date is guessed.
   */
  START_TIME_MISSING: 'START_TIME_MISSING',
  /**
   * A synced Game a contest open or live covers has no kickoff (`gameKickoffOf`), or one the feed
   * sent as a day only (DATE precision, #3068: its time is missing), while it is the next to play of
   * its undecided Match and its slot starts within the watch horizon or has started (#3064). WARNING,
   * raised by the provider findings check. Subject: league, its event, Provider and the provider's
   * game id in providerValue. It resolves once the feed sends a kickoff with its time, or the Game is
   * played, cancelled or moved.
   */
  GAME_KICKOFF_MISSING: 'GAME_KICKOFF_MISSING',
  /**
   * A Season slot a contest open or live covers passed its posted start by the start grace with no
   * Game placed in it (#3064): the events sync dated it from the provider's games, but none is
   * placed, so picks locked with no game to play. WARNING, raised by the provider findings check.
   * Subject: league, Provider and the Season slot. It resolves once a Game is placed, the start moves
   * later, or the slot is over; SLOT_HAS_NO_GAMES takes over an overdue wait after the slot's end.
   */
  SLOT_GAMES_NOT_PLACED_AT_START: 'SLOT_GAMES_NOT_PLACED_AT_START',
  /**
   * A synced Game, not moved, still SCHEDULED more than the start grace (30 minutes) after a kickoff
   * the feed sent with its time of day (#3068): the feed has not seen it start. WARNING, raised by the
   * provider findings check. Subject: league, its event, Provider and the provider's game id in
   * providerValue. It resolves once the feed moves its status or its kickoff later, or GAME_OVERDUE
   * takes over, so one problem holds one finding.
   */
  GAME_NOT_STARTED_AT_KICKOFF: 'GAME_NOT_STARTED_AT_KICKOFF',
  /**
   * A covered Season slot whose Matches give it a final status (`isSlotPlayedNotSettled`: its
   * family's completion rule holds, or the feed cancelled every Match) and which is still not
   * COMPLETED or CANCELLED a typical game length after its play ended (#3301,
   * `slotSettleDueSince`): nothing settled it, so its contests wait. Play's end is the feed's final
   * mark or, without one, the last kickoff plus one typical length, an estimate, so the wait after
   * the last kickoff can be up to two typical lengths. WARNING, raised by the provider
   * findings check only. Subject: league, the event playing the slot, Provider and the Season slot.
   * Its fix is the slot's own Complete move (COMPLETE_SLOT, setEventSlotStatus). It resolves in the
   * transaction that moves the slot to COMPLETED or CANCELLED, and on the next check once nothing
   * holds it.
   */
  SLOT_NOT_SETTLED: 'SLOT_NOT_SETTLED',
  /**
   * A switched-on league whose current Season ends within the platform's next-Season lead
   * (`IngestionScheduleConfig.nextSeasonLeadDays`) and that has no Season after it (#3303,
   * `isNextSeasonNeeded`), so its yearly "add the next Season" shows on Findings before the year
   * runs out. WARNING, raised by the provider findings check for every league alike, fed or pushed.
   * Subject: league and Provider. It resolves in the transaction that adds the league's next Season,
   * and on the next check once nothing holds it.
   */
  NEXT_SEASON_MISSING: 'NEXT_SEASON_MISSING',
  /**
   * The feed sent a value that differs from a root admin's standing correction (#3281): the admin's
   * value stays, and the feed's is held out on the override (`AdminOverride.heldFeedValue`).
   * WARNING, one per override, bumped by each later run that still differs; it names the override
   * (`adminOverrideId`). It resolves when the override closes or the admin keeps it over the feed,
   * and never by a waive: the admin removes the override or keeps it.
   */
  FEED_DISAGREES_WITH_OVERRIDE: 'FEED_DISAGREES_WITH_OVERRIDE',
  /**
   * The feed stated a value that differs from the one a root admin had filled in (#3281): the
   * feed's value was written and the fill closed. WARNING, one per override, naming it. It stays
   * open until a root admin acknowledges it or puts their value back as a correction.
   */
  ADMIN_FILL_REPLACED: 'ADMIN_FILL_REPLACED',
  /**
   * A provider league has gone longer than its expected gap without a load of a sync kind (#3282),
   * while a slot the league covers is in progress: what the product shows may be stale. WARNING,
   * one per league and sync kind (`syncKind`). Raised by the findings check for a provider league
   * with an expected gap for the kind; the next load of the kind resolves it, and so does the
   * check once no covered slot is in progress.
   */
  PROVIDER_LOAD_OVERDUE: 'PROVIDER_LOAD_OVERDUE',
  /**
   * A completed event played in FIELD rounds (a golf tournament, a race meeting) with a round the
   * feed neither scored nor called off (#3523): its FIELD Match is not COMPLETED or CANCELLED, or it
   * has none. Contest scoring counts such a round for nobody (#2384), so the board may be missing a
   * round. WARNING, one per event and Season slot, its `reason` ROUNDS_NOT_SCORED with how many
   * such rounds in `reasonCount`. Raised by the findings check for events still within their
   * provider's correction window; the feed scoring or calling off the last of them resolves it in
   * that write, and the check resolves the rest of the events it reads. Past the window the feed's
   * scores are refused and a root admin's round entry is test-event only (until the override of
   * field round results lands), so a root admin waives or resolves it.
   */
  EVENT_ROUND_NOT_SCORED: 'EVENT_ROUND_NOT_SCORED',
  /**
   * A Season whose every slot an event plays has started or finished, and whose schedule no source
   * has stated complete (#2644). An all-slots cup (a Season or Clutch cup) waits for that statement
   * before it crowns, so a league that publishes its whole schedule needs a root admin to state it.
   * WARNING, one per Season, raised by the findings check under the league's events provider. A
   * slot no event plays does not count (SLOT_NOT_PLAYED is about those). Stating the schedule
   * complete resolves it in that write; the check resolves the rest once a slot still to start
   * appears.
   */
  SEASON_SCHEDULE_NOT_COMPLETE: 'SEASON_SCHEDULE_NOT_COMPLETE',
  /**
   * A real Season slot no event plays, still SCHEDULED after its fed end (#2644): the import made no
   * event for it (the provider's event had started when the league was synced, or no template lists
   * it), so nothing moves its status and every cup covering it waits for good. WARNING, one per
   * slot, raised by the findings check under the league's events provider. A slot an active contest
   * covers is SLOT_HAS_NO_GAMES instead. A slot with no dates is raised only once its Season's
   * schedule is stated COMPLETE and no slot an event plays is still to finish (#3505), since until
   * then an event may still arrive for it. A root admin's status move for the slot resolves it in
   * that write; the check resolves it once an event takes the slot.
   */
  SLOT_NOT_PLAYED: 'SLOT_NOT_PLAYED',
  /**
   * The feed lists an event for a Season slot a root admin already completed or cancelled, which no
   * event plays (#3505). A finished slot is final, so the import makes no event on it (the provider
   * event is skipped as SLOT_FINISHED) and its contests stay as the admin's move left them. WARNING,
   * one per slot, raised by the events sync under the league's events provider; the sync resolves it
   * once the feed no longer lists an event there, and otherwise a root admin waives it.
   */
  EVENT_LISTED_FOR_FINISHED_SLOT: 'EVENT_LISTED_FOR_FINISHED_SLOT',
  /**
   * A best-of series whose Games, as the feed states them, do not fit it (#3656): more decided games
   * than it can have (more than its length, or a side past the wins it takes), in play or decided,
   * or a decided series they leave with no winner. WARNING, about the feed (domain-model-conventions
   * §17: a mismatch is raised, not bridged): nothing is written to the series, which keeps what it
   * has. Subject: the league, the event and our series match (match, with its length and format);
   * reasonCount is its Games the feed gives a winner. Raised by the score sync where it counts the
   * series (`seriesStandingOf`), and resolved only by a run that counts that match's Games and finds
   * them fitting again; a root admin can also correct a Game through the side's line.
   */
  SERIES_GAMES_DO_NOT_FIT: 'SERIES_GAMES_DO_NOT_FIT',
  /**
   * A fed result the scores write did not take, that differs from the stored one (#3798, #3833):
   * the stored result stands and nothing of the feed's is written, and this makes the refusal seen,
   * never a log only (domain-model-conventions §17: a mismatch is raised, not bridged). WARNING. Two
   * subjects, one rule:
   * - a match whose fed final the write refused, on that match (sportEventRoundMatchId), with why as
   *   its reason: RESULT_LOCKED_BY_NEXT_MATCH (its winner or loser already played a next match with
   *   a result or scores), MATCH_SIDES_NOT_SET (its teams are not both known yet), MATCH_RESULT_INVALID
   *   (the final's scores cannot be saved). A later batch that writes that match's final, or whose
   *   final it already holds, resolves it, and so does a root admin's entry on that match's Game;
   * - a whole batch sent past a completed event's correction window (`eventTakesScores`), every Game
   *   decided, on the event alone, reason RESULTS_DIFFER_FROM_STORED and reasonCount the results that
   *   differ (a side's final, or a side's periods of play, or a round or a finishing place). Raised
   *   where the publisher refuses the batch, for pushed and on-load providers; a later refused batch
   *   that agrees resolves it, and so does a root admin's correction (taken past the window,
   *   `eventTakesAdminResults`);
   * - a batch for an event whose championship year takes no change any more (#4017), on the event
   *   alone, reason CHAMPIONSHIP_YEAR_CLOSED and reasonCount as above. The stored result is final, so
   *   its one action is to waive it; a later batch that agrees resolves it.
   * A resend of what is stored raises none. It offers no correction: a result whose winner has
   * played on is refused to the admin's entry too, and is not re-run; a root admin who keeps the
   * stored result waives it.
   */
  FEED_RESULT_NOT_APPLIED: 'FEED_RESULT_NOT_APPLIED',
  /**
   * A week whose ranked contests wait on its league's weekly poll, still with none stored within a
   * day of its first game (#2165, `isPollOverdue`): the feed has not sent it, or a team in it maps no
   * participant (the UNMAPPED_PARTICIPANT finding with reason WEEK_POLL_WAITING says which). Until a
   * poll is stored the week's ranked pick'ems take no pick (their slate waits on it), and from now on
   * the week's tiebreaker game is chosen from every game rather than the ranked ones. WARNING, one
   * per week. Raised by the league's events sync, which asks the feed for the poll each run while the
   * week waits. Subject: the league, the week's event and its Season slot, and the Provider. It
   * resolves when the poll is written, and when the week is no longer waiting (it has started or is
   * cancelled). No root admin entry of a poll exists yet; a root admin can waive it.
   */
  POLL_MISSING: 'POLL_MISSING',
  /**
   * A final game whose periods the feed sends do not fit it (#2476): their count of periods of play
   * is not its slot's, or its periods do not add up to its final score. The game's score is
   * written; its periods are not, and any written while it was played are cleared, so a squares
   * contest on it waits rather than settling on a wrong box. WARNING, one per game. Raised by the
   * scores sync. Subject: league, event, Provider and the provider's game id. A later sync whose
   * periods fit writes them and resolves it. A root admin who enters the periods by hand (the
   * one-off remediation domain-model-concepts §4 *Not in the model* allows) waives it, and the waived finding keeps their entry.
   */
  PERIOD_SCORES_DISAGREE: 'PERIOD_SCORES_DISAGREE',
  /**
   * A root admin's Re-settle corrected a contest that counts in a crowned cup (#2036): the cup's
   * crowned standings do not move, since crowning froze them. WARNING, one per crowned cup and
   * Season slot. Raised by the crowned cup corrections job. Subject: the sport league, the
   * re-settled Season slot and the cup; no Provider. A root admin resolves or waives it.
   */
  CUP_CHANGED_AFTER_CROWNING: 'CUP_CHANGED_AFTER_CROWNING',
  /**
   * Every slot a cup covers has finished, and a contest it counts is still not final two days after
   * the last one ended (#2036): the cup cannot crown, and its championship year cannot close, until
   * that contest goes final. WARNING, one per cup. Raised by the crowning job. Subject: the sport
   * league and the cup; no Provider. The cup crowning resolves it; a root admin settles or cancels
   * the contest.
   */
  CUP_WAITING_ON_CONTEST: 'CUP_WAITING_ON_CONTEST',
  /**
   * A Season competition matched by calendar week whose first game the provider lists in none of
   * the weeks the first-game read asks for (#2142, slice 26.4): the read asks forward from the
   * Season's start, one week a request, for at most `FIRST_GAME_READ_WEEKS` weeks, and stops. The
   * competition's weeks stay undated, so no rating-window event is made in them. WARNING, raised by
   * the events sync once every week of the read has begun. Subject: league and the competition's
   * Week 1 Season slot (the slot its first game dates); no Provider. It resolves when a later read
   * finds the game.
   */
  FIRST_GAME_NOT_FOUND: 'FIRST_GAME_NOT_FOUND',
  /**
   * A provider re-map (#2032, slice 28) finds a value the league's current provider maps that the
   * provider league it will switch to does not: a position, conference, division, Season, slot or
   * seed group code, a scored format, a session type, or a team. That row is data the migration
   * adding the provider supplies, so the re-map raises it rather than deriving one. ERROR, so the
   * switch waits for it. Subject: the league, the current Provider, and its value (the team's
   * own row for a team); raised by the re-map job, which resolves it once the row exists. The job
   * raises it too for an event the new provider has no id for once its Games are matched, and for
   * a player in an open or live contest's field the new provider has no id for (the player's own
   * row), so the switch waits for both.
   */
  REMAP_MAPPING_MISSING: 'REMAP_MAPPING_MISSING',
  /**
   * A provider re-map (#2032) finds no Game, or more than one, at the new provider for one of ours:
   * the same two teams on the same day in the league's time zone (a doubleheader is two). Names
   * and game numbers are never compared. ERROR, so the switch waits for it. Subject: the league,
   * the event, the current Provider and its Game id; raised by the re-map job, which resolves it
   * once a later run matches exactly one. A root admin who maps it by hand waives it. A game a
   * root admin confirmed on a Season slot whose Game is not matched raises it too, naming the slot
   * and no event, and the admin confirms the slot's game again for the new provider league.
   */
  REMAP_GAME_UNMATCHED: 'REMAP_GAME_UNMATCHED',
  /**
   * A provider re-map (#2032) finds a player on the new provider's roster whom none of the league's
   * players matches: no player of ours whose current provider id the new provider states for him
   * (its cross-reference id), on his team. Names are never compared. WARNING: a player in an open
   * or live contest is raised as REMAP_MAPPING_MISSING on our side, which blocks the switch. While
   * it is open the new provider's roster sync makes no player for him, so a root admin's "map to"
   * (MAP_PARTICIPANT) never turns into a merge. Subject: the league, the new Provider and its
   * player id; raised by the re-map job, which resolves what a later run no longer finds.
   */
  REMAP_PLAYER_UNMATCHED: 'REMAP_PLAYER_UNMATCHED',
  /**
   * The feed moved a released event's start again within the email settings'
   * `rescheduleNoticeGapHours` of the members being told of an earlier move (#1735): the new start
   * is written, contests reopen as usual, but no second change email goes out. WARNING, so a root
   * admin sees a feed that keeps moving an event. Subject: the league, the Provider and the event;
   * raised by the events sync, and resolved by a full run that does not raise it again.
   */
  EVENT_START_FLAPPING: 'EVENT_START_FLAPPING',
  /**
   * A championship year is past its settle date and a contest in this sport league that the year
   * counts is still not final (#2666): the year cannot settle, nor any league's year end run, until
   * it goes final. WARNING, one per sport league. Raised by the year's CHECK_CHAMPIONSHIP_YEAR job
   * (#2922), which names the contests in its log; resolved by that job once the sport league no
   * longer holds the year. A root admin settles or cancels the contest. Its subject names no year:
   * two OPEN years due at once share one finding per sport league, and one year's check can resolve
   * what the other's raised until the next hourly check raises it again.
   */
  CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST: 'CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST',
  /**
   * A Sweepstakes reached its automatic draw at cutoff (#2700) and the draw cannot deal it: its
   * event's available field is smaller than its entries times the picks each is dealt. ERROR,
   * since the contest goes live with nobody placed. Subject: the league and the event; raised by
   * the draw job each time it tries, until the cutoff passes; resolved when a later sweep draws the
   * contest (the field filled in). The held-back draw job's result names the contest. One still
   * open after the cutoff is the record of why that contest went Live undealt: its entries score
   * nothing, so a root admin tells the league and closes the finding (waived) once it is told.
   */
  SWEEPSTAKES_CANNOT_DRAW: 'SWEEPSTAKES_CANNOT_DRAW',
  /**
   * A slot or a Game finished while a contest it settles was still OPEN, and no go-live job was
   * left to take it live (#2927): the go-live job was lost, or ran and could not take it live.
   * ERROR, since settling never takes a contest live, so the contest waits unsettled. Subject: the
   * league and the event; raised by the settle job each time it looks again (once a minute, for a
   * day), and the go-live job it queues may yet take the contest live. It stays open as the record of a late go-live: a
   * root admin finds why and closes it.
   */
  CONTEST_NOT_LIVE_AT_SETTLE: 'CONTEST_NOT_LIVE_AT_SETTLE',
} as const;
export type ProviderSyncFindingKind = (typeof ProviderSyncFindingKind)[keyof typeof ProviderSyncFindingKind];
export const ProviderSyncFindingKindOrder = alphabeticalOrder('ProviderSyncFindingKind');

/**
 * Where a slot or Game on the root admin's Upcoming starts screen stands against its posted start
 * (#3063, #3065), computed by the API (`startWatchStateOf`) and only shown by the web app.
 * START_MISSING: no posted start (a slot holding START_TIME_MISSING, or a Game with no kickoff).
 * NOT_LIVE_AFTER_START: the start grace has passed and the feed still calls it scheduled.
 * NOT_RELEASED: its event is still a draft though it starts within the watch (an auto-release that
 * did not happen). STARTS_WITHIN_HOUR and UPCOMING: still to start, within the hour or later.
 * LIVE, POSTPONED, CANCELLED and FINAL: the feed's status.
 */
export const StartWatchState = {
  START_MISSING: 'START_MISSING',
  NOT_LIVE_AFTER_START: 'NOT_LIVE_AFTER_START',
  NOT_RELEASED: 'NOT_RELEASED',
  STARTS_WITHIN_HOUR: 'STARTS_WITHIN_HOUR',
  UPCOMING: 'UPCOMING',
  LIVE: 'LIVE',
  POSTPONED: 'POSTPONED',
  CANCELLED: 'CANCELLED',
  FINAL: 'FINAL',
} as const;
export type StartWatchState = (typeof StartWatchState)[keyof typeof StartWatchState];
/** The problems first, most urgent first, then the rest in the order a start plays out. */
export const StartWatchStateOrder = explicitOrder<StartWatchState>({
  [StartWatchState.START_MISSING]: 0,
  [StartWatchState.NOT_LIVE_AFTER_START]: 1,
  [StartWatchState.NOT_RELEASED]: 2,
  [StartWatchState.STARTS_WITHIN_HOUR]: 3,
  [StartWatchState.UPCOMING]: 4,
  [StartWatchState.LIVE]: 5,
  [StartWatchState.POSTPONED]: 6,
  [StartWatchState.CANCELLED]: 7,
  [StartWatchState.FINAL]: 8,
});

/**
 * How far ahead a root admin's Starting soon list reads posted starts (#3308): the next 2 days,
 * the watch's own horizon and the default, or the next 7 days. The API owns how long each is
 * (`startWatchWindowOf`); a screen only names it.
 */
export const StartWatchHorizon = {
  NEXT_2_DAYS: 'NEXT_2_DAYS',
  NEXT_7_DAYS: 'NEXT_7_DAYS',
} as const;
export type StartWatchHorizon = (typeof StartWatchHorizon)[keyof typeof StartWatchHorizon];
/** Nearest first: the order a screen offers them in. */
export const StartWatchHorizonOrder = explicitOrder<StartWatchHorizon>({
  [StartWatchHorizon.NEXT_2_DAYS]: 0,
  [StartWatchHorizon.NEXT_7_DAYS]: 1,
});

/**
 * What a root admin can do from a row of Upcoming starts (#3063, #3065), each an existing route.
 * SYNC_SCORES: submitEventSync (SCORES) on the row's event. SYNC_SCHEDULE: syncLeagueEvents on the
 * row's sport league. SET_SLOT_WINDOW: setSeasonSlotWindow on a slot dated by window.
 * CONFIRM_SLOT_GAMES: setSeasonSlotGames (a slot started with no Game placed). WAIVE_FINDING:
 * changeProviderSyncFindingStatus (WAIVE) on the row's open start finding. ADJUST_LOCK: setSeasonSlotLock
 * or setGameLock (#3080), offered while the row's lock has not passed on a slot or Game that takes
 * one. OPEN_EVENT: the event's admin page.
 */
export const StartWatchAction = {
  SYNC_SCORES: 'SYNC_SCORES',
  SYNC_SCHEDULE: 'SYNC_SCHEDULE',
  ENTER_KICKOFF: 'ENTER_KICKOFF',
  SET_SLOT_WINDOW: 'SET_SLOT_WINDOW',
  CONFIRM_SLOT_GAMES: 'CONFIRM_SLOT_GAMES',
  ADJUST_LOCK: 'ADJUST_LOCK',
  WAIVE_FINDING: 'WAIVE_FINDING',
  OPEN_EVENT: 'OPEN_EVENT',
} as const;
export type StartWatchAction = (typeof StartWatchAction)[keyof typeof StartWatchAction];
/** The fixes first, from the feed before by hand, then waiving, then opening the event. */
export const StartWatchActionOrder = explicitOrder<StartWatchAction>({
  [StartWatchAction.SYNC_SCORES]: 0,
  [StartWatchAction.SYNC_SCHEDULE]: 1,
  [StartWatchAction.ENTER_KICKOFF]: 2,
  [StartWatchAction.SET_SLOT_WINDOW]: 3,
  [StartWatchAction.CONFIRM_SLOT_GAMES]: 4,
  [StartWatchAction.ADJUST_LOCK]: 5,
  [StartWatchAction.WAIVE_FINDING]: 6,
  [StartWatchAction.OPEN_EVENT]: 7,
});

/** What an admin can do with a sync finding (#1999); the API says which each finding offers. */
export const ProviderSyncFindingAction = {
  /** Map the provider's participant id to a participant of the league (UNMAPPED_PARTICIPANT). */
  MAP_PARTICIPANT: 'MAP_PARTICIPANT',
  /** Add the tournament's name as a pattern of one of the league's slot definitions (SLOT_NAME_UNMATCHED). */
  LINK_SLOT: 'LINK_SLOT',
  /**
   * Write the league's missing identity mapping rows (#3282), for an unmapped slot, conference,
   * division or seed group value from a provider that names our own keys: a definition added
   * since the rows were last written gets its row, and the finding resolves.
   */
  WRITE_IDENTITY_MAPPINGS: 'WRITE_IDENTITY_MAPPINGS',
  /** Complete the slot of a game the feed postponed with no new date, in its event's Slots tab (GAME_POSTPONED_NO_DATE). */
  COMPLETE_SLOT: 'COMPLETE_SLOT',
  /** Rate the league's players again (PLAYER_RATING_HISTORY_MISSING): queues its rating job. */
  RERUN_RATINGS: 'RERUN_RATINGS',
  /**
   * Enter the kickoff of the finding's Game (#3497), the root admin's fill Upcoming starts offers
   * (#3066): for GAME_KICKOFF_MISSING its own Game, for START_TIME_MISSING its slot's earliest Game.
   * The finding names the Game (`kickoffGame`) only while the Game can be filled.
   */
  ENTER_KICKOFF: 'ENTER_KICKOFF',
  /**
   * Enter the start of the finding's Season slot (#3498), the root admin's fill where no Game can
   * carry it (a golf tournament or a race before its first results): for START_TIME_MISSING whose
   * slot has no Game placed. Offered only while the slot's start can be filled
   * (`AdminOverrideOffers.findingOffersOf`); the finding names the slot.
   */
  ENTER_SLOT_START: 'ENTER_SLOT_START',
  /**
   * Settle the finding's COMPLETED slot again (18.B, domain-model-concepts §4 *Not in the model*), for a result, a box score or the
   * slot itself changed after it completed: the confirm says how many contests it reaches (#3300), and the
   * Re-settle resolves the finding once every one is settled again.
   */
  RESETTLE: 'RESETTLE',
  /** Remove the override the feed disagrees with (FEED_DISAGREES_WITH_OVERRIDE): the feed's value is written by the next run. */
  REMOVE_OVERRIDE: 'REMOVE_OVERRIDE',
  /** Keep the override over the feed's value, with a reason (FEED_DISAGREES_WITH_OVERRIDE): a decision on the override, not a waive. */
  KEEP_OVERRIDE: 'KEEP_OVERRIDE',
  /** Enter the replaced fill's value again, as a correction with a note (ADMIN_FILL_REPLACED). */
  PUT_VALUE_BACK: 'PUT_VALUE_BACK',
  /** Accept that the feed's value replaced the fill (ADMIN_FILL_REPLACED). */
  ACKNOWLEDGE_REPLACED_FILL: 'ACKNOWLEDGE_REPLACED_FILL',
  /** Mark it fixed. */
  RESOLVE: 'RESOLVE',
  /** Accept it as it is, with a note. */
  WAIVE: 'WAIVE',
  /** Open a resolved or waived finding again. */
  REOPEN: 'REOPEN',
} as const;
export type ProviderSyncFindingAction = (typeof ProviderSyncFindingAction)[keyof typeof ProviderSyncFindingAction];
/** The order the dialog's Actions section lists them in. */
export const ProviderSyncFindingActionOrder = explicitOrder<ProviderSyncFindingAction>({
  [ProviderSyncFindingAction.MAP_PARTICIPANT]: 0,
  [ProviderSyncFindingAction.LINK_SLOT]: 1,
  [ProviderSyncFindingAction.WRITE_IDENTITY_MAPPINGS]: 2,
  [ProviderSyncFindingAction.COMPLETE_SLOT]: 3,
  [ProviderSyncFindingAction.RERUN_RATINGS]: 4,
  [ProviderSyncFindingAction.ENTER_KICKOFF]: 5,
  [ProviderSyncFindingAction.ENTER_SLOT_START]: 6,
  [ProviderSyncFindingAction.RESETTLE]: 7,
  [ProviderSyncFindingAction.REMOVE_OVERRIDE]: 8,
  [ProviderSyncFindingAction.KEEP_OVERRIDE]: 9,
  [ProviderSyncFindingAction.PUT_VALUE_BACK]: 10,
  [ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL]: 11,
  [ProviderSyncFindingAction.RESOLVE]: 12,
  [ProviderSyncFindingAction.WAIVE]: 13,
  [ProviderSyncFindingAction.REOPEN]: 14,
});

/** How a sport event is released for contests, on the League page (#1865). */
export const SportEventReleaseMode = {
  /** Its sport league releases its synced drafts on their own, a window before the start. */
  AUTO: 'AUTO',
  /** A root admin releases it. */
  MANUAL: 'MANUAL',
} as const;
export type SportEventReleaseMode = (typeof SportEventReleaseMode)[keyof typeof SportEventReleaseMode];
/** The order the values are declared in. */
export const SportEventReleaseModeOrder = explicitOrder<SportEventReleaseMode>({
  [SportEventReleaseMode.AUTO]: 0,
  [SportEventReleaseMode.MANUAL]: 1,
});

/** What a sport event's release date is, on the League page (#1865). */
export const SportEventReleaseAtKind = {
  /** When the automatic release window opens for a draft: its start less the league's window. */
  PLANNED: 'PLANNED',
  /** When it was released. */
  ACTUAL: 'ACTUAL',
} as const;
export type SportEventReleaseAtKind = (typeof SportEventReleaseAtKind)[keyof typeof SportEventReleaseAtKind];
/** Planned comes before actual, as a release does. */
export const SportEventReleaseAtKindOrder = explicitOrder<SportEventReleaseAtKind>({
  [SportEventReleaseAtKind.PLANNED]: 0,
  [SportEventReleaseAtKind.ACTUAL]: 1,
});

/** Who added a participant to its sport league, on the League page (#1865). */
export const ParticipantAddedBy = {
  /** A sync found it in its provider's feed: it has a provider mapping. */
  FEED: 'FEED',
  /** A root admin added it: it has no provider mapping. */
  ADMIN: 'ADMIN',
} as const;
export type ParticipantAddedBy = (typeof ParticipantAddedBy)[keyof typeof ParticipantAddedBy];
/** No natural order: A to Z by its display strings. */
export const ParticipantAddedByOrder = alphabeticalOrder('ParticipantAddedBy');

/** What runs a sport league's sync next, on the League page (#1865). */
export const SportLeagueSyncMode = {
  /** The ingestion schedule's interval for the sync. */
  SCHEDULE: 'SCHEDULE',
  /** The provider's webhook, with a safety-net poll while an event is in play. */
  WEBHOOK: 'WEBHOOK',
  /** A load of a document for the sync, and nothing else: its provider's syncs start on load (#3282). */
  ON_LOAD: 'ON_LOAD',
} as const;
export type SportLeagueSyncMode = (typeof SportLeagueSyncMode)[keyof typeof SportLeagueSyncMode];
/** The order the values are declared in. */
export const SportLeagueSyncModeOrder = explicitOrder<SportLeagueSyncMode>({
  [SportLeagueSyncMode.SCHEDULE]: 0,
  [SportLeagueSyncMode.WEBHOOK]: 1,
  [SportLeagueSyncMode.ON_LOAD]: 2,
});

/**
 * The one thing a root admin may do from a sync's row on the League and event pages' Syncs cards
 * (#3282), decided by the API from the sync's provider: the web shows the button it is sent.
 */
export const SportLeagueSyncAction = {
  /** Queue the sync now: its provider is called, so a run reads it afresh. */
  SYNC_NOW: 'SYNC_NOW',
  /** Load a document for the sync: its provider's reads are the documents loaded for it. */
  LOAD_DOCUMENT: 'LOAD_DOCUMENT',
} as const;
export type SportLeagueSyncAction = (typeof SportLeagueSyncAction)[keyof typeof SportLeagueSyncAction];
/** The order the values are declared in. */
export const SportLeagueSyncActionOrder = explicitOrder<SportLeagueSyncAction>({
  [SportLeagueSyncAction.SYNC_NOW]: 0,
  [SportLeagueSyncAction.LOAD_DOCUMENT]: 1,
});

/**
 * One of a sport league's setup checks (#3303): what must hold for a league to run, each judged by
 * its one function before the league is switched on, and by the open findings that are its home
 * after. The setup checks read (`listSportLeagueSetupChecks`) answers every one.
 */
export const SportLeagueSetupCheckKey = {
  /** The league is switched on. Judged before switch-on only; no finding is its home. */
  SWITCHED_ON: 'SWITCHED_ON',
  /** Its syncs have a provider, and they run: the events provider the switch-on needs, then SYNC_FAILED and PROVIDER_LEAGUE_UNKNOWN. */
  SYNC_PROVIDERS: 'SYNC_PROVIDERS',
  /** Its provider has a Season under way or still to come: SEASON_MISSING. */
  SEASON_KNOWN: 'SEASON_KNOWN',
  /** The feed's slots, conferences, divisions and seed groups match ours: the unmatched and unmapped value findings. Needs a sync to judge. */
  SLOTS_MATCHED: 'SLOTS_MATCHED',
  /** Every slot its provider places by date window has confirmed dates: SLOT_DATES_NEEDED. */
  SLOTS_DATED: 'SLOTS_DATED',
  /** The next Season exists before the current one runs out: NEXT_SEASON_MISSING. */
  NEXT_SEASON: 'NEXT_SEASON',
} as const;
export type SportLeagueSetupCheckKey = (typeof SportLeagueSetupCheckKey)[keyof typeof SportLeagueSetupCheckKey];
/** The order the values are declared in, the order the checks are listed in. */
export const SportLeagueSetupCheckKeyOrder = explicitOrder<SportLeagueSetupCheckKey>({
  [SportLeagueSetupCheckKey.SWITCHED_ON]: 0,
  [SportLeagueSetupCheckKey.SYNC_PROVIDERS]: 1,
  [SportLeagueSetupCheckKey.SEASON_KNOWN]: 2,
  [SportLeagueSetupCheckKey.SLOTS_MATCHED]: 3,
  [SportLeagueSetupCheckKey.SLOTS_DATED]: 4,
  [SportLeagueSetupCheckKey.NEXT_SEASON]: 5,
});

/** Where a sport league's setup check stands (#3303). */
export const SportLeagueSetupCheckState = {
  /** It holds. */
  PASSED: 'PASSED',
  /** It does not hold: before switch-on by its function, after by an open finding of its home. */
  FAILING: 'FAILING',
  /** It cannot be judged yet: before switch-on, a check only a sync can judge. */
  NOT_CHECKED: 'NOT_CHECKED',
} as const;
export type SportLeagueSetupCheckState = (typeof SportLeagueSetupCheckState)[keyof typeof SportLeagueSetupCheckState];
/** The order the values are declared in. */
export const SportLeagueSetupCheckStateOrder = explicitOrder<SportLeagueSetupCheckState>({
  [SportLeagueSetupCheckState.PASSED]: 0,
  [SportLeagueSetupCheckState.FAILING]: 1,
  [SportLeagueSetupCheckState.NOT_CHECKED]: 2,
});

/** The one thing a root admin does about a failing setup check (#3303), decided by the API with its target. */
export const SportLeagueSetupAction = {
  /** Switch the league on (`updateSportLeague`, isActive); its target is the league. */
  SWITCH_ON: 'SWITCH_ON',
  /** Choose its events provider (`selectSyncProviders`); its target is the league. */
  CHOOSE_SYNC_PROVIDER: 'CHOOSE_SYNC_PROVIDER',
  /** Add its next Season (`createSportLeagueSeason`); its target is the league. */
  ADD_SEASON: 'ADD_SEASON',
  /** Set the dates of a Season slot; its target is the slot. */
  SET_SLOT_DATES: 'SET_SLOT_DATES',
  /** Open the check's finding on Findings, where its own actions are; its target is the finding. */
  OPEN_FINDING: 'OPEN_FINDING',
} as const;
export type SportLeagueSetupAction = (typeof SportLeagueSetupAction)[keyof typeof SportLeagueSetupAction];
/** The order the values are declared in. */
export const SportLeagueSetupActionOrder = explicitOrder<SportLeagueSetupAction>({
  [SportLeagueSetupAction.SWITCH_ON]: 0,
  [SportLeagueSetupAction.CHOOSE_SYNC_PROVIDER]: 1,
  [SportLeagueSetupAction.ADD_SEASON]: 2,
  [SportLeagueSetupAction.SET_SLOT_DATES]: 3,
  [SportLeagueSetupAction.OPEN_FINDING]: 4,
});

/**
 * A download of a provider document a sync's row offers (#3283), decided by the API from the
 * row's scope: the last document loaded for it once one is, and a sample of its kind until then.
 * The web shows the downloads it is sent.
 */
export const ProviderDocumentDownload = {
  /** The newest document loaded for the row's scope (`getNewestProviderDocument`). */
  LAST_LOADED: 'LAST_LOADED',
  /** An example document of the row's kind with its header filled from the scope (`getSampleProviderDocument`). */
  SAMPLE: 'SAMPLE',
} as const;
export type ProviderDocumentDownload = (typeof ProviderDocumentDownload)[keyof typeof ProviderDocumentDownload];
/** The order the values are declared in. */
export const ProviderDocumentDownloadOrder = explicitOrder<ProviderDocumentDownload>({
  [ProviderDocumentDownload.LAST_LOADED]: 0,
  [ProviderDocumentDownload.SAMPLE]: 1,
});

/**
 * Where a change of the provider some of a sport league's sync kinds read stands (#3288), as the
 * API works it out for the change's preview and refuses the change by: ready to take, a re-map
 * onto the new provider league still running, or held back by what blocks it.
 */
export const SyncProviderChangeState = {
  /** Nothing holds the change back: turning a sync on or off, or a switch whose re-map finished cleanly. */
  READY: 'READY',
  /** The re-map onto the new provider league is queued or running; nothing has changed yet. */
  CHECKING: 'CHECKING',
  /** Something holds the change back; each blocker names its fix. */
  BLOCKED: 'BLOCKED',
} as const;
export type SyncProviderChangeState = (typeof SyncProviderChangeState)[keyof typeof SyncProviderChangeState];
/** The order the values are declared in. */
export const SyncProviderChangeStateOrder = explicitOrder<SyncProviderChangeState>({
  [SyncProviderChangeState.READY]: 0,
  [SyncProviderChangeState.CHECKING]: 1,
  [SyncProviderChangeState.BLOCKED]: 2,
});

/** What holds a change of a sport league's sync provider back (#2032, #2567, #3288). */
export const SyncProviderChangeBlocker = {
  /** No re-map onto the new provider league has finished: run re-mapping and let it finish. */
  REMAP_NOT_FINISHED: 'REMAP_NOT_FINISHED',
  /** The league has open ERROR findings (a re-map's among them): resolve or waive them. */
  OPEN_ERROR_FINDINGS: 'OPEN_ERROR_FINDINGS',
  /** A ranked pick'em not yet final needs a poll the new provider league does not rank far enough. */
  RANKED_POLL_TOO_SHORT: 'RANKED_POLL_TOO_SHORT',
  /** A Clutch Card not yet final needs player stats the league would no longer get: let it finish, or keep a provider that sends them (#3536). */
  CLUTCH_CARD_RUNNING: 'CLUTCH_CARD_RUNNING',
} as const;
export type SyncProviderChangeBlocker = (typeof SyncProviderChangeBlocker)[keyof typeof SyncProviderChangeBlocker];
/** The order the values are declared in. */
export const SyncProviderChangeBlockerOrder = explicitOrder<SyncProviderChangeBlocker>({
  [SyncProviderChangeBlocker.REMAP_NOT_FINISHED]: 0,
  [SyncProviderChangeBlocker.OPEN_ERROR_FINDINGS]: 1,
  [SyncProviderChangeBlocker.RANKED_POLL_TOO_SHORT]: 2,
  [SyncProviderChangeBlocker.CLUTCH_CARD_RUNNING]: 3,
});

/**
 * What the first sync from a new provider does to a standing admin override it reaches (#3288):
 * the override's fact's policy decides it, the same as for any sync.
 */
export const SyncSwitchOverrideOutcome = {
  /** A fill: a full value from the new provider replaces it; a value that is less leaves it standing. */
  FILL_GIVES_WAY_TO_FULL_FEED_VALUE: 'FILL_GIVES_WAY_TO_FULL_FEED_VALUE',
  /** A correction: it stands; a differing value from the new provider is held out and raised for a root admin. */
  CORRECTION_HOLDS_OUT_DIFFERING_FEED_VALUE: 'CORRECTION_HOLDS_OUT_DIFFERING_FEED_VALUE',
  /** A fill of a fact written once (a week's poll, #3898): it stands; a differing value from the new provider is raised for a root admin and never written. */
  FILL_HELD_OVER_DIFFERING_FEED_VALUE: 'FILL_HELD_OVER_DIFFERING_FEED_VALUE',
} as const;
export type SyncSwitchOverrideOutcome = (typeof SyncSwitchOverrideOutcome)[keyof typeof SyncSwitchOverrideOutcome];
/** The order the values are declared in. */
export const SyncSwitchOverrideOutcomeOrder = explicitOrder<SyncSwitchOverrideOutcome>({
  [SyncSwitchOverrideOutcome.FILL_GIVES_WAY_TO_FULL_FEED_VALUE]: 0,
  [SyncSwitchOverrideOutcome.CORRECTION_HOLDS_OUT_DIFFERING_FEED_VALUE]: 1,
  [SyncSwitchOverrideOutcome.FILL_HELD_OVER_DIFFERING_FEED_VALUE]: 2,
});

/**
 * Whether the new provider's value agrees with a standing admin override a provider change reaches
 * (#3288), as the league's newest finished re-map onto it compared them.
 */
export const SyncSwitchNewProviderValue = {
  /** The new provider sends the value the override holds. */
  AGREES: 'AGREES',
  /** The new provider sends another value. */
  DIFFERS: 'DIFFERS',
  /** Not compared: the re-map reads no value of this fact, has not finished, or found no game there for it. */
  NOT_READ: 'NOT_READ',
} as const;
export type SyncSwitchNewProviderValue = (typeof SyncSwitchNewProviderValue)[keyof typeof SyncSwitchNewProviderValue];
/** The order the values are declared in. */
export const SyncSwitchNewProviderValueOrder = explicitOrder<SyncSwitchNewProviderValue>({
  [SyncSwitchNewProviderValue.AGREES]: 0,
  [SyncSwitchNewProviderValue.DIFFERS]: 1,
  [SyncSwitchNewProviderValue.NOT_READ]: 2,
});

/**
 * Why a sport league's sync is off (its health OFF), on the League and event pages' Syncs cards:
 * the sport league is switched off, or no provider syncs it. The overview's health rule decides it.
 */
export const SportLeagueSyncOffReason = {
  /** The sport league is off, whatever its provider. */
  LEAGUE_OFF: 'LEAGUE_OFF',
  /** The sport league is on, but no provider league syncs it. */
  NO_PROVIDER: 'NO_PROVIDER',
} as const;
export type SportLeagueSyncOffReason = (typeof SportLeagueSyncOffReason)[keyof typeof SportLeagueSyncOffReason];
/** The order the overview's health rule checks them in. */
export const SportLeagueSyncOffReasonOrder = explicitOrder<SportLeagueSyncOffReason>({
  [SportLeagueSyncOffReason.LEAGUE_OFF]: 0,
  [SportLeagueSyncOffReason.NO_PROVIDER]: 1,
});

/** What an issue item opens (#1847). */
export const SportLeagueIssueTargetType = {
  /** A provider sync run, on the run log. */
  SYNC_RUN: 'SYNC_RUN',
  /** A sport event, on its event page. */
  SPORT_EVENT: 'SPORT_EVENT',
} as const;
export type SportLeagueIssueTargetType = (typeof SportLeagueIssueTargetType)[keyof typeof SportLeagueIssueTargetType];
/** Lined up with the issue types they belong to. */
export const SportLeagueIssueTargetTypeOrder = explicitOrder<SportLeagueIssueTargetType>({
  [SportLeagueIssueTargetType.SYNC_RUN]: 0,
  [SportLeagueIssueTargetType.SPORT_EVENT]: 1,
});

/**
 * What started a background job or a provider sync run (#1861; sync runs since #1819). One set of
 * values for both: a sync run records its job's. A person's start is split by the role the route
 * they acted through requires (Derek 2026-11-18). There is no member trigger: a member's own
 * action never queues a job of its own (`rules/architecture-rules.md` §4).
 */
export const JobTrigger = {
  /** A timer: a recurring sweep or the sync's own schedule. */
  SCHEDULE: 'SCHEDULE',
  /** The provider's webhook said something changed. */
  WEBHOOK: 'WEBHOOK',
  /** A root admin route, such as Sync now or Release; the job names the admin. */
  ADMIN: 'ADMIN',
  /** A league's commissioner tools, such as opening a contest, which queues its email; the job names them. */
  COMMISSIONER: 'COMMISSIONER',
  /**
   * Another job, such as settling once a sync finds final scores, or emails after a release; and
   * the upkeep a member's request starts, which is queued once per subject, never per member
   * action.
   */
  SYSTEM: 'SYSTEM',
} as const;
export type JobTrigger = (typeof JobTrigger)[keyof typeof JobTrigger];
/** The order the values are declared in. */
export const JobTriggerOrder = explicitOrder<JobTrigger>({
  [JobTrigger.SCHEDULE]: 0,
  [JobTrigger.WEBHOOK]: 1,
  [JobTrigger.ADMIN]: 2,
  [JobTrigger.COMMISSIONER]: 3,
  [JobTrigger.SYSTEM]: 4,
});

/**
 * Why one job was queued (#4529): a second fact beside its trigger, which says only the entry point
 * the work came in through. The door that builds the request states it (the domain event handler
 * map, a timed sweep, a route's service, a job's handler), never a default, and nothing is taken
 * from the job that queued it: a schedule's job whose write raises a change queues that change's
 * work as a follow-up. `whoRerunsFailedJob` reads it with the type's `rerunBy`.
 */
export const JobStartedAs = {
  /** A run of its schedule: the sync tick or a timed sweep queued it, or a job of a sweep's chain did (its next page, its per-league jobs). */
  SCHEDULE_RUN: 'SCHEDULE_RUN',
  /** A person's own request for this work, such as a root admin's Sync now: theirs to press again. */
  OWN_REQUEST: 'OWN_REQUEST',
  /** A follow-up to a change, which nothing is sure to queue again: a domain event's handler, or a write whose result needs it. */
  FOLLOW_UP: 'FOLLOW_UP',
} as const;
export type JobStartedAs = (typeof JobStartedAs)[keyof typeof JobStartedAs];
/** The order the values are declared in. */
export const JobStartedAsOrder = explicitOrder<JobStartedAs>({
  [JobStartedAs.SCHEDULE_RUN]: 0,
  [JobStartedAs.OWN_REQUEST]: 1,
  [JobStartedAs.FOLLOW_UP]: 2,
});

/**
 * A schedule that queues jobs on each of its runs (#4529): the sync tick, each timed sweep, and a
 * waiting contest's look for its final box scores. Each asks again for the same work for as long as
 * it is still wanted. What each is and which job types it queues is its definition
 * (`JobScheduleDefinition`). A job type its schedules run again names every one of them
 * (`BackgroundJobTypeDefinition.schedules`).
 */
export const JobSchedule = {
  SYNC_TICK: 'SYNC_TICK',
  SQUARES_AUTO_DRAW: 'SQUARES_AUTO_DRAW',
  SWEEPSTAKES_AUTO_DRAW: 'SWEEPSTAKES_AUTO_DRAW',
  CHAMPIONSHIP_YEAR_CHECK: 'CHAMPIONSHIP_YEAR_CHECK',
  EVENT_LIFECYCLE: 'EVENT_LIFECYCLE',
  SPORT_EVENT_AUTO_RELEASE: 'SPORT_EVENT_AUTO_RELEASE',
  ENTRY_REMINDERS: 'ENTRY_REMINDERS',
  DRAFT_EVENT_NOTICES: 'DRAFT_EVENT_NOTICES',
  PLAN_PREVIEW_NOTICES: 'PLAN_PREVIEW_NOTICES',
  COMMISSIONER_NOTICES: 'COMMISSIONER_NOTICES',
  MEMBER_JOINED_NOTICES: 'MEMBER_JOINED_NOTICES',
  FINAL_BOX_SCORE_WAIT: 'FINAL_BOX_SCORE_WAIT',
} as const;
export type JobSchedule = (typeof JobSchedule)[keyof typeof JobSchedule];
/** The order the values are declared in. */
export const JobScheduleOrder = explicitOrder<JobSchedule>({
  [JobSchedule.SYNC_TICK]: 0,
  [JobSchedule.SQUARES_AUTO_DRAW]: 1,
  [JobSchedule.SWEEPSTAKES_AUTO_DRAW]: 2,
  [JobSchedule.CHAMPIONSHIP_YEAR_CHECK]: 3,
  [JobSchedule.EVENT_LIFECYCLE]: 4,
  [JobSchedule.SPORT_EVENT_AUTO_RELEASE]: 5,
  [JobSchedule.ENTRY_REMINDERS]: 6,
  [JobSchedule.DRAFT_EVENT_NOTICES]: 7,
  [JobSchedule.PLAN_PREVIEW_NOTICES]: 8,
  [JobSchedule.COMMISSIONER_NOTICES]: 9,
  [JobSchedule.MEMBER_JOINED_NOTICES]: 10,
  [JobSchedule.FINAL_BOX_SCORE_WAIT]: 11,
});

/**
 * Why a background job did not do its work (#1861), beside its error message. Set with the error
 * of a failed try (and kept while it waits to be retried, or once FAILED), and on a job that
 * finished but was held back, such as a release whose ready checks failed. Null on a job that
 * did its work.
 */
export const JobErrorType = {
  /** The provider answered 429: too many requests for the plan's rate limit. */
  RATE_LIMITED: 'RATE_LIMITED',
  /** A request was given up on for taking too long, or never answered. */
  TIMEOUT: 'TIMEOUT',
  /** The provider answered with an error, or refused the read. */
  PROVIDER_ERROR: 'PROVIDER_ERROR',
  /** What came back, or what the job was given, did not have the shape the job relies on. */
  BAD_DATA: 'BAD_DATA',
  /** A check the job runs first did not pass, such as an event's ready checks before release. */
  CHECK_FAILED: 'CHECK_FAILED',
  /**
   * The source answered and the run took items, and not one of them was done (#4476): in practice
   * the source changed shape. The items and why each failed are on the job's result.
   */
  NO_ITEM_DONE: 'NO_ITEM_DONE',
  /** Anything else. */
  OTHER: 'OTHER',
} as const;
export type JobErrorType = (typeof JobErrorType)[keyof typeof JobErrorType];
/** The order the values are declared in. */
export const JobErrorTypeOrder = explicitOrder<JobErrorType>({
  [JobErrorType.RATE_LIMITED]: 0,
  [JobErrorType.TIMEOUT]: 1,
  [JobErrorType.PROVIDER_ERROR]: 2,
  [JobErrorType.BAD_DATA]: 3,
  [JobErrorType.CHECK_FAILED]: 4,
  [JobErrorType.NO_ITEM_DONE]: 5,
  [JobErrorType.OTHER]: 6,
});

/** Where one in-memory ingestion job is; a provider sync run records the job's outcome. */
export const IngestionJobStatus = {
  PENDING: 'PENDING',
  RUNNING: 'RUNNING',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
} as const;
export type IngestionJobStatus = (typeof IngestionJobStatus)[keyof typeof IngestionJobStatus];
/** The order the values are declared in. */
export const IngestionJobStatusOrder = explicitOrder<IngestionJobStatus>({
  [IngestionJobStatus.PENDING]: 0,
  [IngestionJobStatus.RUNNING]: 1,
  [IngestionJobStatus.COMPLETED]: 2,
  [IngestionJobStatus.FAILED]: 3,
});

/**
 * Where one round of an event stands (#1889), read off the results recorded in it: its matches',
 * or its participants' rounds where it has no matches. Not stored.
 */
export const RoundStatus = {
  /** Nothing in it has started: no match under way or finished, no participant round recorded. */
  SCHEDULED: 'SCHEDULED',
  /** Some of it is under way or finished, not all of it. */
  IN_PROGRESS: 'IN_PROGRESS',
  /** Every match finished or cancelled, or every recorded participant round finished. */
  COMPLETED: 'COMPLETED',
} as const;
export type RoundStatus = (typeof RoundStatus)[keyof typeof RoundStatus];
/** The lifecycle order. */
export const RoundStatusOrder = explicitOrder<RoundStatus>({
  [RoundStatus.SCHEDULED]: 0,
  [RoundStatus.IN_PROGRESS]: 1,
  [RoundStatus.COMPLETED]: 2,
});

/**
 * Where a provider says a game stands (#1496), as a `GAME` live-score update reports it. Only a
 * FINAL game decides its match; the others write no result.
 */
export const ProviderGameState = {
  SCHEDULED: 'SCHEDULED',
  IN_PROGRESS: 'IN_PROGRESS',
  FINAL: 'FINAL',
  POSTPONED: 'POSTPONED',
  CANCELLED: 'CANCELLED',
} as const;
export type ProviderGameState = (typeof ProviderGameState)[keyof typeof ProviderGameState];
/** The lifecycle, as an event's: postponed beside scheduled, cancelled last. */
export const ProviderGameStateOrder = explicitOrder<ProviderGameState>({
  [ProviderGameState.SCHEDULED]: 0,
  [ProviderGameState.POSTPONED]: 1,
  [ProviderGameState.IN_PROGRESS]: 2,
  [ProviderGameState.FINAL]: 3,
  [ProviderGameState.CANCELLED]: 4,
});

/**
 * A field row's place in its event (SportEventParticipant.status, #2184): still in the field,
 * or out of it and why. Cross-sport: a golfer who missed the cut is ELIMINATED, as is a
 * knocked-out team; golf screens call ELIMINATED "Cut" through the sport's words.
 */
export const SportEventParticipantStatus = {
  ACTIVE: 'ACTIVE',
  WITHDRAWN: 'WITHDRAWN',
  ELIMINATED: 'ELIMINATED',
  DISQUALIFIED: 'DISQUALIFIED',
} as const;
export type SportEventParticipantStatus =
  (typeof SportEventParticipantStatus)[keyof typeof SportEventParticipantStatus];
/** The order the values are declared in: in the field first, then each way out of it. */
export const SportEventParticipantStatusOrder = explicitOrder<SportEventParticipantStatus>({
  [SportEventParticipantStatus.ACTIVE]: 0,
  [SportEventParticipantStatus.WITHDRAWN]: 1,
  [SportEventParticipantStatus.ELIMINATED]: 2,
  [SportEventParticipantStatus.DISQUALIFIED]: 3,
});

/**
 * A participant's live state within one event (SportEventParticipantStanding.status).
 * Cross-sport: ELIMINATED covers a golfer who missed the cut as well as a
 * knocked-out team, matching SportEventParticipantStatus.
 */
export const ParticipantStandingStatus = {
  ACTIVE: 'ACTIVE',
  IN_PROGRESS: 'IN_PROGRESS',
  COMPLETE: 'COMPLETE',
  WITHDRAWN: 'WITHDRAWN',
  ELIMINATED: 'ELIMINATED',
} as const;
export type ParticipantStandingStatus =
  (typeof ParticipantStandingStatus)[keyof typeof ParticipantStandingStatus];
/** The order the values are declared in. */
export const ParticipantStandingStatusOrder = explicitOrder<ParticipantStandingStatus>({
  [ParticipantStandingStatus.ACTIVE]: 0,
  [ParticipantStandingStatus.IN_PROGRESS]: 1,
  [ParticipantStandingStatus.COMPLETE]: 2,
  [ParticipantStandingStatus.WITHDRAWN]: 3,
  [ParticipantStandingStatus.ELIMINATED]: 4,
});

// --- Contest Lifecycle ---

export const ContestStatus = {
  DRAFT: 'DRAFT',
  OPEN: 'OPEN',
  ACTIVE: 'ACTIVE',
  COMPLETED: 'COMPLETED',
} as const;
export type ContestStatus = (typeof ContestStatus)[keyof typeof ContestStatus];
/** The order the values are declared in. */
export const ContestStatusOrder = explicitOrder<ContestStatus>({
  [ContestStatus.DRAFT]: 0,
  [ContestStatus.OPEN]: 1,
  [ContestStatus.ACTIVE]: 2,
  [ContestStatus.COMPLETED]: 3,
});

/**
 * A named priority order (#1841): how League Home lists a league's current contests. Open
 * first, because that is where a step waits, then Live, then Set up (shown to commissioners
 * only). A final contest is not current, and the list leaves it out.
 */
export const ContestStatusOrderForHomeCurrent = explicitOrder<ContestStatus>({
  [ContestStatus.OPEN]: 0,
  [ContestStatus.ACTIVE]: 1,
  [ContestStatus.DRAFT]: 2,
  [ContestStatus.COMPLETED]: 3,
});

/**
 * Where an entry stands in one event of its contest (#481, per event since #713). An entry's
 * event is born DRAFT and its owner submits it once that event's lineup is complete. Only
 * SUBMITTED events count: the leaderboard, standings, settlement and member-visible entry
 * counts all read them alone. A pick change that leaves a submitted lineup short sends that
 * event back to DRAFT.
 */
export const ContestEntryStatus = {
  DRAFT: 'DRAFT',
  SUBMITTED: 'SUBMITTED',
} as const;
export type ContestEntryStatus = (typeof ContestEntryStatus)[keyof typeof ContestEntryStatus];
/** The order the values are declared in. */
export const ContestEntryStatusOrder = explicitOrder<ContestEntryStatus>({
  [ContestEntryStatus.DRAFT]: 0,
  [ContestEntryStatus.SUBMITTED]: 1,
});

// --- League ---

export const LeagueRole = {
  COMMISSIONER: 'COMMISSIONER',
  MEMBER: 'MEMBER',
} as const;
export type LeagueRole = (typeof LeagueRole)[keyof typeof LeagueRole];
/** The order the values are declared in. */
export const LeagueRoleOrder = explicitOrder<LeagueRole>({
  [LeagueRole.COMMISSIONER]: 0,
  [LeagueRole.MEMBER]: 1,
});

export const LeagueMembershipStatus = {
  ACTIVE: 'ACTIVE',
  INACTIVE: 'INACTIVE',
} as const;
export type LeagueMembershipStatus =
  (typeof LeagueMembershipStatus)[keyof typeof LeagueMembershipStatus];
/** The order the values are declared in. */
export const LeagueMembershipStatusOrder = explicitOrder<LeagueMembershipStatus>({
  [LeagueMembershipStatus.ACTIVE]: 0,
  [LeagueMembershipStatus.INACTIVE]: 1,
});

export const LeagueIconKey = {
  GOLF_FLAG: 'GOLF_FLAG',
  GOLF_BALL: 'GOLF_BALL',
  FOOTBALL: 'FOOTBALL',
  FOOTBALL_HELMET: 'FOOTBALL_HELMET',
  BASKETBALL: 'BASKETBALL',
  BASKETBALL_HOOP: 'BASKETBALL_HOOP',
  CHECKERED_FLAG: 'CHECKERED_FLAG',
  RACING_WHEEL: 'RACING_WHEEL',
  TENNIS_BALL: 'TENNIS_BALL',
  TENNIS_RACKET: 'TENNIS_RACKET',
  HORSESHOE: 'HORSESHOE',
  SOCCER_BALL: 'SOCCER_BALL',
  HOCKEY_STICK: 'HOCKEY_STICK',
  HOCKEY_PUCK: 'HOCKEY_PUCK',
  BASEBALL: 'BASEBALL',
  BASEBALL_BAT: 'BASEBALL_BAT',
  FIGHT_GLOVE: 'FIGHT_GLOVE',
  TROPHY: 'TROPHY',
  WHISTLE: 'WHISTLE',
  STOPWATCH: 'STOPWATCH',
} as const;
export type LeagueIconKey = (typeof LeagueIconKey)[keyof typeof LeagueIconKey];
/** No natural order: A to Z by its display strings. */
export const LeagueIconKeyOrder = alphabeticalOrder('LeagueIconKey');

export const AuthProvider = {
  EMAIL: 'email',
  GOOGLE: 'google',
  APPLE: 'apple',
} as const;
export type AuthProvider = (typeof AuthProvider)[keyof typeof AuthProvider];
/** No natural order: A to Z by its display strings. */
export const AuthProviderOrder = alphabeticalOrder('AuthProvider');

/**
 * An account's standing (#2415). INACTIVE: the member left the site; hidden from views (access
 * rule A9) but still signs in, to come back or delete the account. SUSPENDED: locked out by a root
 * admin; sign-in, session refresh and every authenticated request are refused. A member moves
 * only between ACTIVE and INACTIVE (`userStatusMoveAllowed`).
 */
export const UserStatus = {
  ACTIVE: 'ACTIVE',
  INACTIVE: 'INACTIVE',
  SUSPENDED: 'SUSPENDED',
} as const;
export type UserStatus = (typeof UserStatus)[keyof typeof UserStatus];
/** The order the values are declared in. */
export const UserStatusOrder = explicitOrder<UserStatus>({
  [UserStatus.ACTIVE]: 0,
  [UserStatus.INACTIVE]: 1,
  [UserStatus.SUSPENDED]: 2,
});

/**
 * What an account that is not active is limited to (#4385); an active one has none. It never means
 * the account is read-only: inactive filters reads, it does not lock writes (access rule A9).
 * HIDDEN_FROM_LEAGUES: its leagues do not see it, so the site has nothing to show it but its own
 * account, until it comes back.
 */
export const AccountLimit = {
  HIDDEN_FROM_LEAGUES: 'HIDDEN_FROM_LEAGUES',
} as const;
export type AccountLimit = (typeof AccountLimit)[keyof typeof AccountLimit];
/** The order the values are declared in. */
export const AccountLimitOrder = explicitOrder<AccountLimit>({
  [AccountLimit.HIDDEN_FROM_LEAGUES]: 0,
});

/**
 * What came of a root admin sending a person a password reset link (#849). The link is the same
 * one a person asks for on sign in, under the same per-account limit; anything but SENT tells the
 * admin why no link went.
 */
export const PasswordResetLinkOutcome = {
  /** The link is queued to the account's email address. */
  SENT: 'SENT',
  /** The email settings or the allow list held the email back: no link went. */
  EMAIL_SKIPPED: 'EMAIL_SKIPPED',
  /** The account signs in without a password, so there is none to reset. */
  NO_PASSWORD: 'NO_PASSWORD',
  /** The account was sent as many links this hour as it may be. */
  ACCOUNT_RATE_LIMITED: 'ACCOUNT_RATE_LIMITED',
} as const;
export type PasswordResetLinkOutcome = (typeof PasswordResetLinkOutcome)[keyof typeof PasswordResetLinkOutcome];
/** The order the values are declared in. */
export const PasswordResetLinkOutcomeOrder = explicitOrder<PasswordResetLinkOutcome>({
  [PasswordResetLinkOutcome.SENT]: 0,
  [PasswordResetLinkOutcome.EMAIL_SKIPPED]: 1,
  [PasswordResetLinkOutcome.NO_PASSWORD]: 2,
  [PasswordResetLinkOutcome.ACCOUNT_RATE_LIMITED]: 3,
});

export const TimeFormat = {
  TWELVE_HOUR: '12H',
  TWENTY_FOUR_HOUR: '24H',
} as const;
export type TimeFormat = (typeof TimeFormat)[keyof typeof TimeFormat];
/** The order the values are declared in. */
export const TimeFormatOrder = explicitOrder<TimeFormat>({
  [TimeFormat.TWELVE_HOUR]: 0,
  [TimeFormat.TWENTY_FOUR_HOUR]: 1,
});

/**
 * The member's Appearance choice. A user with none saved has no value: the website then follows
 * the device, and the mobile app opens dark (`rules/mobile-rules.md`).
 */
export const ColorScheme = {
  DEVICE: 'DEVICE',
  LIGHT: 'LIGHT',
  DARK: 'DARK',
} as const;
export type ColorScheme = (typeof ColorScheme)[keyof typeof ColorScheme];
/** The order the values are declared in. */
export const ColorSchemeOrder = explicitOrder<ColorScheme>({
  [ColorScheme.DEVICE]: 0,
  [ColorScheme.LIGHT]: 1,
  [ColorScheme.DARK]: 2,
});


/**
 * How a SportEventSlotParticipantValuation's tier/price was set. See plans/124 §4.5. An automatic one
 * names the value that decided the field's order (#1807, `orderField`): the feed's odds, the seed
 * or the rank. A field with none of them is never tiered or priced automatically (#2040): a name
 * orders nothing (`rules/domain-model-conventions-rules.md` §17).
 */
export const ValuationSource = {
  AUTO_ODDS: 'AUTO_ODDS',
  AUTO_SEED: 'AUTO_SEED',
  AUTO_RANKING: 'AUTO_RANKING',
  AUTO_RATING: 'AUTO_RATING',
} as const;
export type ValuationSource = (typeof ValuationSource)[keyof typeof ValuationSource];
/** The order the values are declared in. */
export const ValuationSourceOrder = explicitOrder<ValuationSource>({
  [ValuationSource.AUTO_ODDS]: 0,
  [ValuationSource.AUTO_SEED]: 1,
  [ValuationSource.AUTO_RANKING]: 2,
  [ValuationSource.AUTO_RATING]: 3,
});

/**
 * Which rows a slot's tier set places (#2030): FIELD the event's field rows (its teams, or its
 * individuals in golf, tennis and racing), PLAYER the player rows of its teams (a Clutch Card's
 * stars). A slot holds at most one set of each kind.
 */
export const TierSetKind = {
  FIELD: 'FIELD',
  PLAYER: 'PLAYER',
} as const;
export type TierSetKind = (typeof TierSetKind)[keyof typeof TierSetKind];
/** The order the values are declared in. */
export const TierSetKindOrder = explicitOrder<TierSetKind>({
  [TierSetKind.FIELD]: 0,
  [TierSetKind.PLAYER]: 1,
});

/**
 * Who last set a field row's tier, or whether it is only priced, as the root admin's Field grid shows it: automatic
 * tiering and pricing, or a root admin's correction (read from the row's ValuationSource).
 */
export const FieldValueSetBy = {
  AUTO: 'AUTO',
  MANUAL: 'MANUAL',
} as const;
export type FieldValueSetBy = (typeof FieldValueSetBy)[keyof typeof FieldValueSetBy];
/** Auto first, then the corrections. */
export const FieldValueSetByOrder = explicitOrder<FieldValueSetBy>({
  [FieldValueSetBy.AUTO]: 0,
  [FieldValueSetBy.MANUAL]: 1,
});

export const GolfCategoryKey = {
  SENIOR: 'SENIOR',
  ROOKIE: 'ROOKIE',
  PREVIOUS_WINNER: 'PREVIOUS_WINNER',
  US_PLAYER: 'US_PLAYER',
  INTERNATIONAL_PLAYER: 'INTERNATIONAL_PLAYER',
} as const;
export type GolfCategoryKey =
  (typeof GolfCategoryKey)[keyof typeof GolfCategoryKey];
/** No natural order: A to Z by its display strings. */
export const GolfCategoryKeyOrder = alphabeticalOrder('GolfCategoryKey');

export const GolfCutRuleType = {
  FIXED_SCORE: 'FIXED_SCORE',
} as const;
export type GolfCutRuleType =
  (typeof GolfCutRuleType)[keyof typeof GolfCutRuleType];
/** No natural order: A to Z by its display strings. */
export const GolfCutRuleTypeOrder = alphabeticalOrder('GolfCutRuleType');

export const TeamIconKey = {
  CAPTAIN_SMILE_SUNSET: 'CAPTAIN_SMILE_SUNSET',
  CAPTAIN_SMILE_FIELD: 'CAPTAIN_SMILE_FIELD',
  CAPTAIN_SMILE_OCEAN: 'CAPTAIN_SMILE_OCEAN',
  CAPTAIN_SMILE_MIDNIGHT: 'CAPTAIN_SMILE_MIDNIGHT',
  CAPTAIN_SMILE_CANDY: 'CAPTAIN_SMILE_CANDY',
  CAPTAIN_WINK_SUNSET: 'CAPTAIN_WINK_SUNSET',
  CAPTAIN_WINK_FIELD: 'CAPTAIN_WINK_FIELD',
  CAPTAIN_WINK_OCEAN: 'CAPTAIN_WINK_OCEAN',
  CAPTAIN_WINK_MIDNIGHT: 'CAPTAIN_WINK_MIDNIGHT',
  CAPTAIN_WINK_CANDY: 'CAPTAIN_WINK_CANDY',
  CHAMPION_BEARD_SUNSET: 'CHAMPION_BEARD_SUNSET',
  CHAMPION_BEARD_FIELD: 'CHAMPION_BEARD_FIELD',
  CHAMPION_BEARD_OCEAN: 'CHAMPION_BEARD_OCEAN',
  CHAMPION_BEARD_MIDNIGHT: 'CHAMPION_BEARD_MIDNIGHT',
  CHAMPION_BEARD_CANDY: 'CHAMPION_BEARD_CANDY',
  MAVERICK_MASK_SUNSET: 'MAVERICK_MASK_SUNSET',
  MAVERICK_MASK_FIELD: 'MAVERICK_MASK_FIELD',
  MAVERICK_MASK_OCEAN: 'MAVERICK_MASK_OCEAN',
  MAVERICK_MASK_MIDNIGHT: 'MAVERICK_MASK_MIDNIGHT',
  MAVERICK_MASK_CANDY: 'MAVERICK_MASK_CANDY',
  STARFACE_SUNSET: 'STARFACE_SUNSET',
  STARFACE_FIELD: 'STARFACE_FIELD',
  STARFACE_OCEAN: 'STARFACE_OCEAN',
  STARFACE_MIDNIGHT: 'STARFACE_MIDNIGHT',
  STARFACE_CANDY: 'STARFACE_CANDY',
  HELMET_STRIPE_SUNSET: 'HELMET_STRIPE_SUNSET',
  HELMET_STRIPE_FIELD: 'HELMET_STRIPE_FIELD',
  HELMET_STRIPE_OCEAN: 'HELMET_STRIPE_OCEAN',
  HELMET_STRIPE_MIDNIGHT: 'HELMET_STRIPE_MIDNIGHT',
  HELMET_STRIPE_CANDY: 'HELMET_STRIPE_CANDY',
  HELMET_BOLT_SUNSET: 'HELMET_BOLT_SUNSET',
  HELMET_BOLT_FIELD: 'HELMET_BOLT_FIELD',
  HELMET_BOLT_OCEAN: 'HELMET_BOLT_OCEAN',
  HELMET_BOLT_MIDNIGHT: 'HELMET_BOLT_MIDNIGHT',
  HELMET_BOLT_CANDY: 'HELMET_BOLT_CANDY',
  HELMET_HORN_SUNSET: 'HELMET_HORN_SUNSET',
  HELMET_HORN_FIELD: 'HELMET_HORN_FIELD',
  HELMET_HORN_OCEAN: 'HELMET_HORN_OCEAN',
  HELMET_HORN_MIDNIGHT: 'HELMET_HORN_MIDNIGHT',
  HELMET_HORN_CANDY: 'HELMET_HORN_CANDY',
  HELMET_WING_SUNSET: 'HELMET_WING_SUNSET',
  HELMET_WING_FIELD: 'HELMET_WING_FIELD',
  HELMET_WING_OCEAN: 'HELMET_WING_OCEAN',
  HELMET_WING_MIDNIGHT: 'HELMET_WING_MIDNIGHT',
  HELMET_WING_CANDY: 'HELMET_WING_CANDY',
  HELMET_GRID_SUNSET: 'HELMET_GRID_SUNSET',
  HELMET_GRID_FIELD: 'HELMET_GRID_FIELD',
  HELMET_GRID_OCEAN: 'HELMET_GRID_OCEAN',
  HELMET_GRID_MIDNIGHT: 'HELMET_GRID_MIDNIGHT',
  HELMET_GRID_CANDY: 'HELMET_GRID_CANDY',
  GOLF_BAG_SUNSET: 'GOLF_BAG_SUNSET',
  GOLF_BAG_FIELD: 'GOLF_BAG_FIELD',
  GOLF_BAG_OCEAN: 'GOLF_BAG_OCEAN',
  GOLF_BAG_MIDNIGHT: 'GOLF_BAG_MIDNIGHT',
  GOLF_BAG_CANDY: 'GOLF_BAG_CANDY',
  WHISTLE_BADGE_SUNSET: 'WHISTLE_BADGE_SUNSET',
  WHISTLE_BADGE_FIELD: 'WHISTLE_BADGE_FIELD',
  WHISTLE_BADGE_OCEAN: 'WHISTLE_BADGE_OCEAN',
  WHISTLE_BADGE_MIDNIGHT: 'WHISTLE_BADGE_MIDNIGHT',
  WHISTLE_BADGE_CANDY: 'WHISTLE_BADGE_CANDY',
  STOPWATCH_BADGE_SUNSET: 'STOPWATCH_BADGE_SUNSET',
  STOPWATCH_BADGE_FIELD: 'STOPWATCH_BADGE_FIELD',
  STOPWATCH_BADGE_OCEAN: 'STOPWATCH_BADGE_OCEAN',
  STOPWATCH_BADGE_MIDNIGHT: 'STOPWATCH_BADGE_MIDNIGHT',
  STOPWATCH_BADGE_CANDY: 'STOPWATCH_BADGE_CANDY',
  MEGAPHONE_SUNSET: 'MEGAPHONE_SUNSET',
  MEGAPHONE_FIELD: 'MEGAPHONE_FIELD',
  MEGAPHONE_OCEAN: 'MEGAPHONE_OCEAN',
  MEGAPHONE_MIDNIGHT: 'MEGAPHONE_MIDNIGHT',
  MEGAPHONE_CANDY: 'MEGAPHONE_CANDY',
  FOAM_FINGER_SUNSET: 'FOAM_FINGER_SUNSET',
  FOAM_FINGER_FIELD: 'FOAM_FINGER_FIELD',
  FOAM_FINGER_OCEAN: 'FOAM_FINGER_OCEAN',
  FOAM_FINGER_MIDNIGHT: 'FOAM_FINGER_MIDNIGHT',
  FOAM_FINGER_CANDY: 'FOAM_FINGER_CANDY',
  BULL_HEAD_SUNSET: 'BULL_HEAD_SUNSET',
  BULL_HEAD_FIELD: 'BULL_HEAD_FIELD',
  BULL_HEAD_OCEAN: 'BULL_HEAD_OCEAN',
  BULL_HEAD_MIDNIGHT: 'BULL_HEAD_MIDNIGHT',
  BULL_HEAD_CANDY: 'BULL_HEAD_CANDY',
  LUCKY_DUCK_SUNSET: 'LUCKY_DUCK_SUNSET',
  LUCKY_DUCK_FIELD: 'LUCKY_DUCK_FIELD',
  LUCKY_DUCK_OCEAN: 'LUCKY_DUCK_OCEAN',
  LUCKY_DUCK_MIDNIGHT: 'LUCKY_DUCK_MIDNIGHT',
  LUCKY_DUCK_CANDY: 'LUCKY_DUCK_CANDY',
  TURBO_TURTLE_SUNSET: 'TURBO_TURTLE_SUNSET',
  TURBO_TURTLE_FIELD: 'TURBO_TURTLE_FIELD',
  TURBO_TURTLE_OCEAN: 'TURBO_TURTLE_OCEAN',
  TURBO_TURTLE_MIDNIGHT: 'TURBO_TURTLE_MIDNIGHT',
  TURBO_TURTLE_CANDY: 'TURBO_TURTLE_CANDY',
  FIRE_PIZZA_SUNSET: 'FIRE_PIZZA_SUNSET',
  FIRE_PIZZA_FIELD: 'FIRE_PIZZA_FIELD',
  FIRE_PIZZA_OCEAN: 'FIRE_PIZZA_OCEAN',
  FIRE_PIZZA_MIDNIGHT: 'FIRE_PIZZA_MIDNIGHT',
  FIRE_PIZZA_CANDY: 'FIRE_PIZZA_CANDY',
  BANANA_BAT_SUNSET: 'BANANA_BAT_SUNSET',
  BANANA_BAT_FIELD: 'BANANA_BAT_FIELD',
  BANANA_BAT_OCEAN: 'BANANA_BAT_OCEAN',
  BANANA_BAT_MIDNIGHT: 'BANANA_BAT_MIDNIGHT',
  BANANA_BAT_CANDY: 'BANANA_BAT_CANDY',
} as const;
export type TeamIconKey = (typeof TeamIconKey)[keyof typeof TeamIconKey];
/** No natural order: A to Z by its display strings. */
export const TeamIconKeyOrder = alphabeticalOrder('TeamIconKey');

export const SquadMembershipStatus = {
  ACTIVE: 'ACTIVE',
  INACTIVE: 'INACTIVE',
} as const;
export type SquadMembershipStatus =
  (typeof SquadMembershipStatus)[keyof typeof SquadMembershipStatus];
/** The order the values are declared in. */
export const SquadMembershipStatusOrder = explicitOrder<SquadMembershipStatus>({
  [SquadMembershipStatus.ACTIVE]: 0,
  [SquadMembershipStatus.INACTIVE]: 1,
});

/** A team's own lifecycle (#3024): INACTIVE once its last owner leaves or a commissioner ends it. */
export const SquadStatus = {
  ACTIVE: 'ACTIVE',
  INACTIVE: 'INACTIVE',
} as const;
export type SquadStatus = (typeof SquadStatus)[keyof typeof SquadStatus];
/** The order the values are declared in. */
export const SquadStatusOrder = explicitOrder<SquadStatus>({
  [SquadStatus.ACTIVE]: 0,
  [SquadStatus.INACTIVE]: 1,
});

/** A league's own lifecycle (#3024): INACTIVE once a commissioner or root admin inactivates it, the step before a delete. */
export const LeagueStatus = {
  ACTIVE: 'ACTIVE',
  INACTIVE: 'INACTIVE',
} as const;
export type LeagueStatus = (typeof LeagueStatus)[keyof typeof LeagueStatus];
/** The order the values are declared in. */
export const LeagueStatusOrder = explicitOrder<LeagueStatus>({
  [LeagueStatus.ACTIVE]: 0,
  [LeagueStatus.INACTIVE]: 1,
});

/** Stored lifecycle only; whether a pending one has expired is `invitationStateOf`'s answer. */
export const SquadOwnerInvitationStatus = {
  PENDING: 'PENDING',
  ACCEPTED: 'ACCEPTED',
  REVOKED: 'REVOKED',
} as const;
export type SquadOwnerInvitationStatus =
  (typeof SquadOwnerInvitationStatus)[keyof typeof SquadOwnerInvitationStatus];
/** The order the values are declared in. */
export const SquadOwnerInvitationStatusOrder = explicitOrder<SquadOwnerInvitationStatus>({
  [SquadOwnerInvitationStatus.PENDING]: 0,
  [SquadOwnerInvitationStatus.ACCEPTED]: 1,
  [SquadOwnerInvitationStatus.REVOKED]: 2,
});

// --- League Invitation ---

export const InviteType = {
  EMAIL: 'EMAIL',
  LINK: 'LINK',
} as const;
export type InviteType = (typeof InviteType)[keyof typeof InviteType];
/** No natural order: A to Z by its display strings. */
export const InviteTypeOrder = alphabeticalOrder('InviteType');

/** Stored lifecycle only; whether a pending one has expired is `invitationStateOf`'s answer. */
export const InvitationStatus = {
  PENDING: 'PENDING',
  ACCEPTED: 'ACCEPTED',
  REVOKED: 'REVOKED',
} as const;
export type InvitationStatus = (typeof InvitationStatus)[keyof typeof InvitationStatus];
/** The order the values are declared in. */
export const InvitationStatusOrder = explicitOrder<InvitationStatus>({
  [InvitationStatus.PENDING]: 0,
  [InvitationStatus.ACCEPTED]: 1,
  [InvitationStatus.REVOKED]: 2,
});

/**
 * Where a league or team-owner invitation stands, as the API answers it: the stored status, with a
 * PENDING one past its expiry read as EXPIRED, and a join link still usable read as ACTIVE, since a
 * link waits on nobody. Worked out only by `invitationStateOf` (#2411, #4279).
 */
export const InvitationState = {
  PENDING: 'PENDING',
  ACTIVE: 'ACTIVE',
  ACCEPTED: 'ACCEPTED',
  EXPIRED: 'EXPIRED',
  REVOKED: 'REVOKED',
} as const;
export type InvitationState = (typeof InvitationState)[keyof typeof InvitationState];
/** The order the values are declared in. */
export const InvitationStateOrder = explicitOrder<InvitationState>({
  [InvitationState.PENDING]: 0,
  [InvitationState.ACTIVE]: 1,
  [InvitationState.ACCEPTED]: 2,
  [InvitationState.EXPIRED]: 3,
  [InvitationState.REVOKED]: 4,
});

// --- Week Day ---

export const WeekDay = {
  MONDAY: 'MONDAY',
  TUESDAY: 'TUESDAY',
  WEDNESDAY: 'WEDNESDAY',
  THURSDAY: 'THURSDAY',
  FRIDAY: 'FRIDAY',
  SATURDAY: 'SATURDAY',
  SUNDAY: 'SUNDAY',
} as const;
export type WeekDay = (typeof WeekDay)[keyof typeof WeekDay];
/** The order the values are declared in. */
export const WeekDayOrder = explicitOrder<WeekDay>({
  [WeekDay.MONDAY]: 0,
  [WeekDay.TUESDAY]: 1,
  [WeekDay.WEDNESDAY]: 2,
  [WeekDay.THURSDAY]: 3,
  [WeekDay.FRIDAY]: 4,
  [WeekDay.SATURDAY]: 5,
  [WeekDay.SUNDAY]: 6,
});

// --- Tier Assignment ---

export const TierAssignmentMode = {
  AUTO_RANKING: 'AUTO_RANKING',
  AUTO_PRICE: 'AUTO_PRICE',
  MANUAL: 'MANUAL',
} as const;
export type TierAssignmentMode = (typeof TierAssignmentMode)[keyof typeof TierAssignmentMode];
/** No natural order: A to Z by its display strings. */
export const TierAssignmentModeOrder = alphabeticalOrder('TierAssignmentMode');

// --- Admin ---

export const AdminRole = {
  SUPER_ADMIN: 'SUPER_ADMIN',
  OPERATIONS: 'OPERATIONS',
  SUPPORT: 'SUPPORT',
  DATA_OPS: 'DATA_OPS',
  VIEWER: 'VIEWER',
} as const;
export type AdminRole = (typeof AdminRole)[keyof typeof AdminRole];
/** The order the values are declared in. */
export const AdminRoleOrder = explicitOrder<AdminRole>({
  [AdminRole.SUPER_ADMIN]: 0,
  [AdminRole.OPERATIONS]: 1,
  [AdminRole.SUPPORT]: 2,
  [AdminRole.DATA_OPS]: 3,
  [AdminRole.VIEWER]: 4,
});

// --- Announcements ---

export const AnnouncementType = {
  BANNER: 'BANNER',
  NOTIFICATION: 'NOTIFICATION',
  BOTH: 'BOTH',
} as const;
export type AnnouncementType = (typeof AnnouncementType)[keyof typeof AnnouncementType];
/** No natural order: A to Z by its display strings. */
export const AnnouncementTypeOrder = alphabeticalOrder('AnnouncementType');

export const AnnouncementTarget = {
  ALL_USERS: 'ALL_USERS',
  ALL_TENANTS: 'ALL_TENANTS',
  SPECIFIC_TENANTS: 'SPECIFIC_TENANTS',
} as const;
export type AnnouncementTarget = (typeof AnnouncementTarget)[keyof typeof AnnouncementTarget];
/** No natural order: A to Z by its display strings. */
export const AnnouncementTargetOrder = alphabeticalOrder('AnnouncementTarget');

export const Severity = {
  INFO: 'INFO',
  WARNING: 'WARNING',
  CRITICAL: 'CRITICAL',
  ERROR: 'ERROR',
} as const;
export type Severity = (typeof Severity)[keyof typeof Severity];
/** Least to most severe. */
export const SeverityOrder = explicitOrder<Severity>({
  [Severity.INFO]: 0,
  [Severity.WARNING]: 1,
  [Severity.ERROR]: 2,
  [Severity.CRITICAL]: 3,
});

// --- System email (#844) ---

/**
 * The email categories (#844, #845). Each system email sits in one; the category decides whether
 * a member can turn the email off and which unsubscribe link it carries. The list is the
 * notification catalog's.
 */
export const EmailCategory = {
  /** Account and security. Can't be turned off. */
  ACCOUNT: 'ACCOUNT',
  /** Invitations and membership. Can't be turned off. */
  MEMBERSHIP: 'MEMBERSHIP',
  COMMISSIONER_UPDATES: 'COMMISSIONER_UPDATES',
  CONTEST_UPDATES: 'CONTEST_UPDATES',
  LIVE_STANDINGS: 'LIVE_STANDINGS',
  RESULTS: 'RESULTS',
  RECEIPTS: 'RECEIPTS',
  /** Root admin operations, such as an event still in draft. Can't be turned off. */
  ROOT_ADMIN: 'ROOT_ADMIN',
} as const;
export type EmailCategory = (typeof EmailCategory)[keyof typeof EmailCategory];
/** No natural order: A to Z by its display strings. */
export const EmailCategoryOrder = alphabeticalOrder('EmailCategory');

/** The categories a member can turn off, one switch each on their account (#844 slice 5, Q7.1). */
export const OptionalEmailCategory = {
  COMMISSIONER_UPDATES: EmailCategory.COMMISSIONER_UPDATES,
  CONTEST_UPDATES: EmailCategory.CONTEST_UPDATES,
  LIVE_STANDINGS: EmailCategory.LIVE_STANDINGS,
  RESULTS: EmailCategory.RESULTS,
  RECEIPTS: EmailCategory.RECEIPTS,
} as const;
export type OptionalEmailCategory = (typeof OptionalEmailCategory)[keyof typeof OptionalEmailCategory];
/** No natural order: A to Z by its display strings. */
export const OptionalEmailCategoryOrder = alphabeticalOrder('OptionalEmailCategory');

/**
 * A league's plan (#943), in order: a feature that starts at Pro is in Pro, Premium and
 * Platinum, and a cap never falls as the plan rises. Every league starts on Premium, a gift until
 * its renewal date (the #931 plan §3). "Plan" on screen, never "tier": tiers are
 * player tiers in tiered selection. Only the plan entitlements service compares plans
 * (`poolmaster/no-plan-branching`); everything else asks it about a cap or a feature.
 */
export const LeaguePlan = {
  FREE: 'FREE',
  PRO: 'PRO',
  PREMIUM: 'PREMIUM',
  PLATINUM: 'PLATINUM',
} as const;
export type LeaguePlan = (typeof LeaguePlan)[keyof typeof LeaguePlan];
/** The order the values are declared in. */
export const LeaguePlanOrder = explicitOrder<LeaguePlan>({
  [LeaguePlan.FREE]: 0,
  [LeaguePlan.PRO]: 1,
  [LeaguePlan.PREMIUM]: 2,
  [LeaguePlan.PLATINUM]: 3,
});

/** Every plan, lowest first. The order is what "starts at" and "never falls" mean. */
export const LEAGUE_PLANS: readonly LeaguePlan[] = explicitOrderValues(LeaguePlanOrder);

/**
 * What a plan costs a league now (#4510), as a kind and never an amount: no plan has a price yet.
 * A plan that is charged for gets its own value when charging for plans is built.
 */
export const LeaguePlanPricing = {
  /** The plan has no charge, now or later. */
  FREE: 'FREE',
  /** The plan will have a price, and is not charged for yet. */
  FREE_FOR_NOW: 'FREE_FOR_NOW',
} as const;
export type LeaguePlanPricing = (typeof LeaguePlanPricing)[keyof typeof LeaguePlanPricing];
/** No natural order: A to Z by its display strings. */
export const LeaguePlanPricingOrder = alphabeticalOrder('LeaguePlanPricing');

/**
 * What a plan can switch on or off (#944), each with the first plan that gets it in
 * PLAN_CONFIG. One per optional email and one per championship or history view.
 * What every league always has (account, security and membership
 * emails, a contest's event moved or cancelled, contest results and places) is not here, because no plan can take it away.
 */
export const PlanFeature = {
  EMAIL_CONTEST_OPENED: 'EMAIL_CONTEST_OPENED',
  EMAIL_CONTEST_ENTRY_COMPLETED: 'EMAIL_CONTEST_ENTRY_COMPLETED',
  EMAIL_CONTEST_RESULTS: 'EMAIL_CONTEST_RESULTS',
  EMAIL_CONTEST_STARTED_SUMMARY: 'EMAIL_CONTEST_STARTED_SUMMARY',
  /** The reminders that go by themselves before entries close. */
  EMAIL_CONTEST_ENTRY_REMINDER: 'EMAIL_CONTEST_ENTRY_REMINDER',
  /** The reminder a commissioner sends by hand, with its button (#4545). */
  EMAIL_CONTEST_ENTRY_REMINDER_SEND: 'EMAIL_CONTEST_ENTRY_REMINDER_SEND',
  EMAIL_CONTEST_STANDINGS: 'EMAIL_CONTEST_STANDINGS',
  /** An event coming up, then ready for contests, for commissioners; or the weekly digest a league chose instead (#4562). */
  EMAIL_EVENT_NOTICES: 'EMAIL_EVENT_NOTICES',
  EMAIL_CONTEST_NOT_OPEN: 'EMAIL_CONTEST_NOT_OPEN',
  EMAIL_YEAR_IN_REVIEW: 'EMAIL_YEAR_IN_REVIEW',
  EMAIL_LEAGUE_MEMBER_JOINED: 'EMAIL_LEAGUE_MEMBER_JOINED',
  CUP_STANDINGS: 'CUP_STANDINGS',
  CHAMPIONSHIP: 'CHAMPIONSHIP',
  TROPHY_SHELF: 'TROPHY_SHELF',
  CUP_SETTINGS: 'CUP_SETTINGS',
  PAST_YEARS: 'PAST_YEARS',
  ALL_TIME_SUMMARY: 'ALL_TIME_SUMMARY',
  RECORD_BOOK: 'RECORD_BOOK',
} as const;
export type PlanFeature = (typeof PlanFeature)[keyof typeof PlanFeature];
/** No natural order: A to Z by its display strings. */
export const PlanFeatureOrder = alphabeticalOrder('PlanFeature');

/**
 * The next step a refusal offers the viewer it refused (#4312), named as an action, never as a page
 * or a code. The refusing service sends one only when this viewer may take it; the web holds one
 * table from value to route, and `enumLabel('RefusalOffer', …)` is its words.
 */
export const RefusalOffer = {
  /** See the league's plan and the plans it may move to: the league's plan lacks what was refused. */
  SEE_PLANS: 'SEE_PLANS',
  /** Open the league they asked to join: they are in it already. */
  GO_TO_LEAGUE: 'GO_TO_LEAGUE',
} as const;
export type RefusalOffer = (typeof RefusalOffer)[keyof typeof RefusalOffer];
/** No natural order: A to Z by its display strings. */
export const RefusalOfferOrder = alphabeticalOrder('RefusalOffer');

/**
 * What kind of answer an error is (#4434). Every error code has exactly one kind, stated on its
 * `ApiErrorDefinition`, and the error envelope carries it beside the code. The kind, never the
 * HTTP status and never a list of codes, is what a caller branches on: the API's error handler
 * holds the one table from kind to HTTP status, and a screen reads `kind` to choose between sign
 * in, no access, not found, a form's refusal and try again.
 *
 * Which kind a refusal is, asked in this order, so the sort is the same for every code:
 * - NOT_SIGNED_IN, NO_ACCESS and NOT_FOUND first, as the guards run before any rule.
 * - INVALID_REQUEST: no person could have caused it through a correct client (the body does not
 *   fit the schema, is malformed or too large, or breaks a body rule the schema cannot hold).
 * - CONFLICT: the same request would be accepted if what is stored were different (already
 *   inactive, name taken, entry locked, already submitted). The reader's right move is to read
 *   again.
 * - VALIDATION: no stored state would make these values acceptable (out of range, not allowed
 *   together).
 * - INVALID_LINK and PLAN_LIMIT are named by what the reader does next: ask for a new link, or
 *   offer the plan. PLAN_LIMIT covers both a feature the plan leaves out and a cap it has
 *   reached; the code and its details say which.
 * One code has one kind by this test. A code used for two of them is two codes.
 */
export const ApiErrorKind = {
  /** No session, or one that has expired: sign in and send the request again. */
  NOT_SIGNED_IN: 'NOT_SIGNED_IN',
  /** Signed in, and this viewer may not do or see this. */
  NO_ACCESS: 'NO_ACCESS',
  /** What the request names does not exist, or is not this viewer's to see. */
  NOT_FOUND: 'NOT_FOUND',
  /** A link from an email or an invitation that is expired, used, cancelled or never issued. */
  INVALID_LINK: 'INVALID_LINK',
  /** The request does not fit the route's published schema: a fault of the caller's code, with nothing for a person to correct. */
  INVALID_REQUEST: 'INVALID_REQUEST',
  /** The request is well formed and a rule refuses the values it carries: the person can change them and send again. */
  VALIDATION: 'VALIDATION',
  /** The request is well formed and the state of what it acts on refuses it now: already done, taken, locked, changed meanwhile. */
  CONFLICT: 'CONFLICT',
  /** The league's plan does not include it, or allows no more of it. */
  PLAN_LIMIT: 'PLAN_LIMIT',
  /** Too many requests from this caller in the window: wait, then send the same request again. */
  RATE_LIMIT: 'RATE_LIMIT',
  /** The API could not take the write just now: the same request goes through shortly. */
  BUSY: 'BUSY',
  /** A fault inside the API. The cause is in the log, never in the answer. */
  INTERNAL: 'INTERNAL',
} as const;
export type ApiErrorKind = (typeof ApiErrorKind)[keyof typeof ApiErrorKind];
/** From what the caller must do first (sign in) to what only we can fix. */
export const ApiErrorKindOrder = explicitOrder<ApiErrorKind>({
  [ApiErrorKind.NOT_SIGNED_IN]: 0,
  [ApiErrorKind.NO_ACCESS]: 1,
  [ApiErrorKind.NOT_FOUND]: 2,
  [ApiErrorKind.INVALID_LINK]: 3,
  [ApiErrorKind.INVALID_REQUEST]: 4,
  [ApiErrorKind.VALIDATION]: 5,
  [ApiErrorKind.CONFLICT]: 6,
  [ApiErrorKind.PLAN_LIMIT]: 7,
  [ApiErrorKind.RATE_LIMIT]: 8,
  [ApiErrorKind.BUSY]: 9,
  [ApiErrorKind.INTERNAL]: 10,
});

/** The groups the Plans page lists features under. */
export const PlanFeatureGroup = {
  EMAILS: 'EMAILS',
  CHAMPIONSHIPS: 'CHAMPIONSHIPS',
  HISTORY: 'HISTORY',
} as const;
export type PlanFeatureGroup = (typeof PlanFeatureGroup)[keyof typeof PlanFeatureGroup];
/** The order the Plans pages list the groups in (#2110): emails first, then championships, then history. */
export const PlanFeatureGroupOrder = explicitOrder<PlanFeatureGroup>({
  [PlanFeatureGroup.EMAILS]: 0,
  [PlanFeatureGroup.CHAMPIONSHIPS]: 1,
  [PlanFeatureGroup.HISTORY]: 2,
});

/** Why a league's plan changed (#1032), recorded on each plan change log row. */
export const LeaguePlanChangeReason = {
  /** A commissioner or root admin picked the plan. */
  CHOSEN: 'CHOSEN',
  /** The league's preview period ended, and the sweep moved it to Free. */
  PREVIEW_ENDED: 'PREVIEW_ENDED',
  /** A root admin extended an ended gift, which put back the plan the league had. */
  GIFT_RESTORED: 'GIFT_RESTORED',
} as const;
export type LeaguePlanChangeReason = (typeof LeaguePlanChangeReason)[keyof typeof LeaguePlanChangeReason];
/** No natural order: A to Z by its display strings. */
export const LeaguePlanChangeReasonOrder = alphabeticalOrder('LeaguePlanChangeReason');

/**
 * What one line of a league's payment history records (#980). An expansion while payments are
 * off, and one a root admin gives, are both $0; the paid kinds arrive with checkout (#981).
 */
export const LeaguePaymentKind = {
  CONTEST_EXPANSION_PAYMENTS_OFF: 'CONTEST_EXPANSION_PAYMENTS_OFF',
  CONTEST_EXPANSION_GRANT: 'CONTEST_EXPANSION_GRANT',
} as const;
export type LeaguePaymentKind = (typeof LeaguePaymentKind)[keyof typeof LeaguePaymentKind];
/** No natural order: A to Z by its display strings. */
export const LeaguePaymentKindOrder = alphabeticalOrder('LeaguePaymentKind');

/** The limits a plan sets (#944): entries per contest, and sports leagues per calendar year. */
export const PlanCap = {
  ENTRIES_PER_CONTEST: 'ENTRIES_PER_CONTEST',
  SPORTS_LEAGUES_PER_YEAR: 'SPORTS_LEAGUES_PER_YEAR',
} as const;
export type PlanCap = (typeof PlanCap)[keyof typeof PlanCap];
/** No natural order: A to Z by its display strings. */
export const PlanCapOrder = alphabeticalOrder('PlanCap');

/** The system emails core-api can send, one per template. */
export const EmailTemplateKey = {
  LEAGUE_MEMBER_INVITE: 'LEAGUE_MEMBER_INVITE',
  LEAGUE_JOIN_SUCCESS: 'LEAGUE_JOIN_SUCCESS',
  SQUAD_OWNER_INVITE: 'SQUAD_OWNER_INVITE',
  CONTEST_ENTRY_COMPLETED: 'CONTEST_ENTRY_COMPLETED',
  CONTEST_STARTED_SUMMARY: 'CONTEST_STARTED_SUMMARY',
  /** An entry reminder that goes by itself before entries close. */
  CONTEST_ENTRY_REMINDER: 'CONTEST_ENTRY_REMINDER',
  /** The same reminder sent by a commissioner by hand (#4109), its own email so a plan can have one without the other (#4545). */
  CONTEST_ENTRY_REMINDER_SEND: 'CONTEST_ENTRY_REMINDER_SEND',
  CONTEST_OPENED: 'CONTEST_OPENED',
  CONTEST_STANDINGS: 'CONTEST_STANDINGS',
  CONTEST_RESULTS: 'CONTEST_RESULTS',
  CONTEST_EVENT_CHANGED: 'CONTEST_EVENT_CHANGED',
  /** An event coming up, then ready for contests (`EventNoticeStage`), for a league's commissioners (#4562). */
  EVENT_NOTICE: 'EVENT_NOTICE',
  CONTEST_NOT_OPEN: 'CONTEST_NOT_OPEN',
  EVENT_STILL_DRAFT: 'EVENT_STILL_DRAFT',
  PASSWORD_RESET: 'PASSWORD_RESET',
  PASSWORD_CHANGED: 'PASSWORD_CHANGED',
  /** An account's email address was changed, to the old address, with a link to undo it (#903). */
  EMAIL_CHANGED: 'EMAIL_CHANGED',
  /** A root admin's test of the email setup, from the Email settings (#910). */
  EMAIL_TEST: 'EMAIL_TEST',
  /** A squad's year in the league, sent by the commissioner after the year ends (#872). */
  YEAR_IN_REVIEW: 'YEAR_IN_REVIEW',
  /** A league's Monday list of the next two weeks' events, for its commissioners (#851). */
  EVENT_WEEKLY_DIGEST: 'EVENT_WEEKLY_DIGEST',
  /** A member joined the league, for its commissioners: at once, or a busy day's rest the next day (#903). */
  LEAGUE_MEMBER_JOINED: 'LEAGUE_MEMBER_JOINED',
  /** A contest was expanded, for the league's other commissioners (#987). */
  CONTEST_EXPANDED: 'CONTEST_EXPANDED',
  /** A league's Premium preview period ends in 30, 7 or 1 days, for its commissioners (#986). */
  LEAGUE_PLAN_PREVIEW_ENDING: 'LEAGUE_PLAN_PREVIEW_ENDING',
  /** A postponement took a live contest back to open before the event's new start, for the league (#1808). */
  /** A root admin re-settled a slot of a contest after a result was corrected, for the league's commissioners (18.B). */
  CONTEST_RESULTS_CORRECTED: 'CONTEST_RESULTS_CORRECTED',
  /** A correction re-settled a slot by itself, or could not, for the root admins (#3060). */
  SLOT_RESETTLED_AUTOMATICALLY: 'SLOT_RESETTLED_AUTOMATICALLY',
} as const;
export type EmailTemplateKey = (typeof EmailTemplateKey)[keyof typeof EmailTemplateKey];
/** No natural order: A to Z by its display strings. */
export const EmailTemplateKeyOrder = alphabeticalOrder('EmailTemplateKey');

/** Who a system email goes to, as the root admin's Notifications page lists it. */
export const EmailAudience = {
  MEMBERS: 'MEMBERS',
  COMMISSIONERS: 'COMMISSIONERS',
  ROOT_ADMINS: 'ROOT_ADMINS',
  PEOPLE_INVITED: 'PEOPLE_INVITED',
  ACCOUNT_HOLDERS: 'ACCOUNT_HOLDERS',
} as const;
export type EmailAudience = (typeof EmailAudience)[keyof typeof EmailAudience];
/** The widest group first, then the people who run leagues and the site. */
export const EmailAudienceOrder = explicitOrder<EmailAudience>({
  [EmailAudience.ACCOUNT_HOLDERS]: 0,
  [EmailAudience.MEMBERS]: 1,
  [EmailAudience.PEOPLE_INVITED]: 2,
  [EmailAudience.COMMISSIONERS]: 3,
  [EmailAudience.ROOT_ADMINS]: 4,
});

/** Whom a system email is about: one league, whose address it comes from, or the app itself. */
export const EmailTemplateScope = {
  LEAGUE: 'LEAGUE',
  PLATFORM: 'PLATFORM',
} as const;
export type EmailTemplateScope = (typeof EmailTemplateScope)[keyof typeof EmailTemplateScope];
/** A league's emails first, then the app's own. */
export const EmailTemplateScopeOrder = explicitOrder<EmailTemplateScope>({
  [EmailTemplateScope.LEAGUE]: 0,
  [EmailTemplateScope.PLATFORM]: 1,
});

/** Where one email in the outbox stands. */
export const EmailMessageStatus = {
  /** Waiting for the sender, first time or after a failed try. */
  QUEUED: 'QUEUED',
  /** Claimed by a sender, which is handing it to the transport. */
  SENDING: 'SENDING',
  /** The transport accepted it. */
  SENT: 'SENT',
  /** SES reports it reached the recipient's mail server. */
  DELIVERED: 'DELIVERED',
  /** SES reports the recipient's mail server refused it for good (a permanent bounce). */
  BOUNCED: 'BOUNCED',
  /** SES reports the recipient marked it as spam. */
  COMPLAINED: 'COMPLAINED',
  /** Every try failed, or SES rejected it; it will not be sent. */
  FAILED: 'FAILED',
  /** Never queued, for the skip reason. */
  SKIPPED: 'SKIPPED',
} as const;
export type EmailMessageStatus = (typeof EmailMessageStatus)[keyof typeof EmailMessageStatus];
/** The order the values are declared in. */
export const EmailMessageStatusOrder = explicitOrder<EmailMessageStatus>({
  [EmailMessageStatus.QUEUED]: 0,
  [EmailMessageStatus.SENDING]: 1,
  [EmailMessageStatus.SENT]: 2,
  [EmailMessageStatus.DELIVERED]: 3,
  [EmailMessageStatus.BOUNCED]: 4,
  [EmailMessageStatus.COMPLAINED]: 5,
  [EmailMessageStatus.FAILED]: 6,
  [EmailMessageStatus.SKIPPED]: 7,
});

/**
 * Whether a system email is sent, as the root admin's Notifications page shows it (#1870): ON or
 * OFF by its own switch in EMAIL_CONFIG, or ALWAYS_ON for an email that has no switch (the account
 * emails and the test email), which only the overall switch stops.
 */
export const EmailTemplateStatus = {
  ON: 'ON',
  OFF: 'OFF',
  ALWAYS_ON: 'ALWAYS_ON',
} as const;
export type EmailTemplateStatus = (typeof EmailTemplateStatus)[keyof typeof EmailTemplateStatus];
/** The order the values are declared in. */
export const EmailTemplateStatusOrder = explicitOrder<EmailTemplateStatus>({
  [EmailTemplateStatus.ON]: 0,
  [EmailTemplateStatus.OFF]: 1,
  [EmailTemplateStatus.ALWAYS_ON]: 2,
});

/**
 * One kind of background job (#1439): work a request hands off rather than waits for. Each has
 * one handler and one payload schema, in the background-jobs module's registries.
 */
export const BackgroundJobType = {
  /** Syncs one event's field from its league's provider: queued by the sync tick and by a root admin's Sync now (#2009). */
  SYNC_EVENT_FIELD: 'SYNC_EVENT_FIELD',
  /**
   * Syncs one event's scores from its league's provider: queued by the sync tick while its Games
   * are due or in play, by a provider's webhook (#1498) and by a root admin's Sync now (#2009).
   */
  SYNC_EVENT_SCORES: 'SYNC_EVENT_SCORES',
  /** Queues "Contest is live" (E1) to the league of one contest that just went live for an event (#1387). */
  CONTEST_STARTED_EMAILS: 'CONTEST_STARTED_EMAILS',
  /** Queues "Final results" (F1 to F3) to the league of one contest that just completed (#1387). */
  CONTEST_SETTLED_EMAILS: 'CONTEST_SETTLED_EMAILS',
  /** Queues "New date" or "Event cancelled" (C6, C7) to the league of one contest on the event (#1458). */
  CONTEST_EVENT_CHANGED_EMAILS: 'CONTEST_EVENT_CHANGED_EMAILS',
  /** Settles every contest covering one Season slot that just completed or was cancelled, each as an item of the job (18.A, #4552). */
  SETTLE_SLOT_CONTESTS: 'SETTLE_SLOT_CONTESTS',
  /** A root admin's Re-settle of one Season slot (18.B): queues a re-settle job for each contest covering it, and the job that closes its findings. */
  RESETTLE_SLOT_CONTESTS: 'RESETTLE_SLOT_CONTESTS',
  /** Settles one contest again on the Season slot a root admin re-settled, and tells its commissioners (18.B). */
  RESETTLE_CONTEST: 'RESETTLE_CONTEST',
  /** Resolves a re-settled slot's findings once every contest covering it has been settled again, checking again at the regular check until then (18.B). */
  CLOSE_RESETTLED_SLOT_FINDINGS: 'CLOSE_RESETTLED_SLOT_FINDINGS',
  /** Queues "Results corrected" to the commissioners of one contest a Re-settle changed (18.B). */
  CONTEST_RESULTS_CORRECTED_EMAILS: 'CONTEST_RESULTS_CORRECTED_EMAILS',
  /** Queues one SETTLE_GAME_CONTEST per squares contest played on one game once the game is decided (#711, #2691). */
  SETTLE_GAME_CONTESTS: 'SETTLE_GAME_CONTESTS',
  /** Settles one squares contest played on a decided Game: one per contest, queued by SETTLE_GAME_CONTESTS (#2691). */
  SETTLE_GAME_CONTEST: 'SETTLE_GAME_CONTEST',
  /** Syncs one sport league's events from the provider that creates them, for one or more years (#1819). */
  SYNC_LEAGUE_EVENTS: 'SYNC_LEAGUE_EVENTS',
  /** Tries one synced DRAFT event's automatic release: every ready check passing releases it, any failing holds it (#1823). */
  RELEASE_SPORT_EVENT: 'RELEASE_SPORT_EVENT',
  /** Tiers and prices one event's field after a field sync wrote it and its games (#1952, #3061). */
  VALUE_SYNCED_FIELD: 'VALUE_SYNCED_FIELD',
  /** Takes one event's contests live at their cutoffs once the event has started (#1952). */
  ACTIVATE_EVENT_CONTESTS: 'ACTIVATE_EVENT_CONTESTS',
  /** Resolves the OPEN unmapped participant findings of feed ids a mapping now names, however it was made (#2069). */
  RESOLVE_MAPPED_PARTICIPANT_FINDINGS: 'RESOLVE_MAPPED_PARTICIPANT_FINDINGS',
  /** Brings one event's worked-out facts up to date: its slot dates, lock times, tiebreaker games and statuses, after a bracket write or its league's new lock profile (#4550). */
  REFRESH_EVENT_DERIVATIONS: 'REFRESH_EVENT_DERIVATIONS',
  /** Looks again at the entry reminders of open and live contests: one event's after a write that may have opened a slot's pick window (18.C), or every one after a root admin changed the entry reminder hours (#1366). */
  RECHECK_REMINDERS: 'RECHECK_REMINDERS',
  /** Syncs one sport league's roster for its current Season from its provider: queued by the sync tick (#2025). */
  SYNC_LEAGUE_ROSTER: 'SYNC_LEAGUE_ROSTER',
  /** The year end of one league's championship year (#2021, #2666): queued by the year's CHECK_CHAMPIONSHIP_YEAR job once the year is past its settle date and every counted contest is final. */
  CLOSE_LEAGUE_CHAMPIONSHIP_YEAR: 'CLOSE_LEAGUE_CHAMPIONSHIP_YEAR',
  /** Sends one league's year in review once its championship year closes (#2666): queued by the close. */
  YEAR_IN_REVIEW_EMAILS: 'YEAR_IN_REVIEW_EMAILS',
  /** Scores a rating run's Games again under the league's composite (#2028); a box score write scores its own Games in its unit of work (#3118). */
  SCORE_GAME_PLAYERS: 'SCORE_GAME_PLAYERS',
  /** Reads one event's box scores from its provider for the Games a contest that picks players covers: queued by the sync tick (#2026). */
  SYNC_EVENT_BOX_SCORES: 'SYNC_EVENT_BOX_SCORES',
  /** Rates every roster player of one sport league's current Season (#2028): queued when a slot completes, a player field is built, or from Re-run. */
  RATE_LEAGUE_PLAYERS: 'RATE_LEAGUE_PLAYERS',
  /** Voids the picks on one event's games the feed postponed or moved to another slot, after a write to its games or their status (#2016). */
  VOID_UNPLAYED_GAME_PICKS: 'VOID_UNPLAYED_GAME_PICKS',
  /** Reads the box scores a sport league's rating windows are missing, one event at a time, giving way to its provider's due syncs (#2029). */
  BACKFILL_RATING_BOX_SCORES: 'BACKFILL_RATING_BOX_SCORES',
  /** Builds the player tier sets of one sport league's released events whose slot before has completed (#2030), once each. */
  BUILD_PLAYER_TIER_SETS: 'BUILD_PLAYER_TIER_SETS',
  /** Crowns the open cups a finished slot or a final contest touches, once every slot each covers is finished and every contest it counts is final (#2036). */
  CROWN_DUE_CUPS: 'CROWN_DUE_CUPS',
  /** Raises a finding when a root admin's Re-settle corrected a contest that counts in a crowned cup (#2036). */
  FLAG_CROWNED_CUP_CORRECTION: 'FLAG_CROWNED_CUP_CORRECTION',
  /** Re-maps one sport league's provider-keyed rows onto a provider league it is mapped to but does not yet sync, before a switch (#2032). */
  REMAP_PROVIDER: 'REMAP_PROVIDER',
  /** Draws one squares board's numbers once its game is about to kick off, unless they are drawn already (#1773): queued by the automatic draw sweep. */
  DRAW_SQUARES_BOARD: 'DRAW_SQUARES_BOARD',
  /** Checks one contest's entry reminders and queues those due (#2848): queued by the entry reminder sweep, one job per contest whose check has come. */
  CONTEST_ENTRY_REMINDERS: 'CONTEST_ENTRY_REMINDERS',
  /** Sends one commissioner's manual entry reminder (#4109): queued by the press, in its transaction, one job per send. */
  SEND_CONTEST_ENTRY_REMINDER: 'SEND_CONTEST_ENTRY_REMINDER',
  /** Sends one Sweepstakes draw's receipts (#2853): queued by the draw, in its transaction. */
  SWEEPSTAKES_DRAW_RECEIPTS: 'SWEEPSTAKES_DRAW_RECEIPTS',
  /** Checks one OPEN championship year past its settle date (#2922): waits on its unfinished contests, queues its leagues' year ends, or settles it. Queued by the hourly year check, one job per due year. */
  CHECK_CHAMPIONSHIP_YEAR: 'CHECK_CHAMPIONSHIP_YEAR',
  /** Reminds one league's commissioners that its Premium preview period is ending (#2852): queued by the preview notices sweep, one job per league due a reminder. */
  LEAGUE_PLAN_PREVIEW_ENDING_EMAILS: 'LEAGUE_PLAN_PREVIEW_ENDING_EMAILS',
  /** Tells one league's commissioners of a busy day's joins not told at once (#2851): queued by the member joined sweep, one job per league and day. */
  LEAGUE_MEMBER_JOINED_EMAILS: 'LEAGUE_MEMBER_JOINED_EMAILS',
  /** Tells one league's commissioners of one join at once, when it is one of the league's day's first three (#3446): queued by the join, in its transaction. */
  LEAGUE_MEMBER_JOINED_EMAIL: 'LEAGUE_MEMBER_JOINED_EMAIL',
  /** Sends one joiner the welcome email of the league invitation they accepted (#3646): queued by the join, in its transaction. */
  LEAGUE_JOIN_SUCCESS_EMAIL: 'LEAGUE_JOIN_SUCCESS_EMAIL',
  /** Sends one league's commissioner notices due now (C1, C2, the weekly digest, C4) (#2850): queued by the commissioner notices sweep, one job per league due one. */
  LEAGUE_COMMISSIONER_NOTICES: 'LEAGUE_COMMISSIONER_NOTICES',
  /** Sends one commissioner notice due to one league (C1 or C2 on a slot set, the weekly digest, or C4 on a draft) (#3069): queued by LEAGUE_COMMISSIONER_NOTICES, one job per notice. */
  LEAGUE_COMMISSIONER_NOTICE: 'LEAGUE_COMMISSIONER_NOTICE',
  /** Queues one CONTEST_LIVE_STANDINGS job per live contest on an event whose results were written (#2849): queued by the results write. */
  SPORT_EVENT_LIVE_STANDINGS: 'SPORT_EVENT_LIVE_STANDINGS',
  /** Queues one CONTEST_STANDINGS_MOMENT job per standings email of one live contest due and untold when it runs (#2849, #3069): queued by SPORT_EVENT_LIVE_STANDINGS, a buffer after the write. */
  CONTEST_LIVE_STANDINGS: 'CONTEST_LIVE_STANDINGS',
  /** Tells one live contest one standings email, a round, event or week (#3069): queued by CONTEST_LIVE_STANDINGS, one job per moment. */
  CONTEST_STANDINGS_MOMENT: 'CONTEST_STANDINGS_MOMENT',
  /** Tells every active root admin what one draft event still needs before release (#2917): queued by the draft event notices sweep, one job per draft and day. */
  SPORT_EVENT_STILL_DRAFT_EMAILS: 'SPORT_EVENT_STILL_DRAFT_EMAILS',
  /** Draws one Sweepstakes still undrawn as its cutoff comes, unless it is drawn already (#2700): queued by the Sweepstakes automatic draw sweep. */
  DRAW_SWEEPSTAKES: 'DRAW_SWEEPSTAKES',
  /** Raises and resolves one provider's clock-driven sync findings (#2921): queued by the sync tick, one job per provider with a synced league. */
  CHECK_PROVIDER_FINDINGS: 'CHECK_PROVIDER_FINDINGS',
  /** Sends back to draft one contest's weeks a void of its picks on an event's games left short (#2916): queued by the void, one job per contest it voided in. */
  REOPEN_VOIDED_ENTRY_WEEKS: 'REOPEN_VOIDED_ENTRY_WEEKS',
  /** Tells members the start one synced event settled on after a move they were not told of (#1735, #3150): queued by the league events sync, one job per such event. */
  TELL_SETTLED_EVENT_START: 'TELL_SETTLED_EVENT_START',
  /** Moves every league whose Premium preview period has ended to Free (#986, #3415): queued by the preview notices sweep while any league's has ended, one job waiting at most. */
  MOVE_ENDED_PLANS_TO_FREE: 'MOVE_ENDED_PLANS_TO_FREE',
  /** Clears the public event pages at the CDN once a change they show has committed (#3884): queued by the event pages' domain event handler, one job waiting at most. */
  CLEAR_EVENT_PAGES: 'CLEAR_EVENT_PAGES',
  /** Gives every event whose field holds a participant a new schedule version once their name, or another fact a board shows of them, changed (#3910): queued by the participant writers' domain event, so the boards showing them are computed again. */
  RAISE_PARTICIPANT_EVENT_VERSIONS: 'RAISE_PARTICIPANT_EVENT_VERSIONS',
  /** Looks at the next page of active leagues for commissioner notices due C1, C2 or the weekly digest at the sweep's moment, and queues one LEAGUE_COMMISSIONER_NOTICES job per league due one (#2825): queued by the commissioner notices sweep, and by the page before, when that page was full. */
  COMMISSIONER_NOTICES_PAGE: 'COMMISSIONER_NOTICES_PAGE',
} as const;
export type BackgroundJobType = (typeof BackgroundJobType)[keyof typeof BackgroundJobType];
/** No natural order: A to Z by its display strings. */
export const BackgroundJobTypeOrder = alphabeticalOrder('BackgroundJobType');

/**
 * What a background job is about, as Activity groups and filters it (#1819). Derived from the
 * job's type (`BackgroundJobTypeDefinition.kind`), never stored.
 */
export const BackgroundJobKind = {
  /** A provider sync: a sport league's events, an event's field or its scores. */
  SYNC: 'SYNC',
  /** Emails queued to a league. */
  EMAIL: 'EMAIL',
  /** Contests settled when their event or game is decided. */
  SETTLEMENT: 'SETTLEMENT',
  /** An event released for contests, and what its release sets off. */
  RELEASE: 'RELEASE',
  /** Statuses, locks, dates and tiebreakers worked out again after a change: slots, events, phases, contests going live. */
  STATUS: 'STATUS',
  /** Championship years checked and closed, and cups crowned or flagged. */
  CHAMPIONSHIP: 'CHAMPIONSHIP',
  /** Players scored again for ratings, rated, and placed in tiers. */
  PLAYERS: 'PLAYERS',
  /** A squares board or a sweepstakes drawn. */
  DRAW: 'DRAW',
  /** Entries' picks voided for an unplayed game, or reopened for a week. */
  PICKS: 'PICKS',
} as const;
export type BackgroundJobKind = (typeof BackgroundJobKind)[keyof typeof BackgroundJobKind];
/** The order the values are declared in. */
export const BackgroundJobKindOrder = explicitOrder<BackgroundJobKind>({
  [BackgroundJobKind.SYNC]: 0,
  [BackgroundJobKind.EMAIL]: 1,
  [BackgroundJobKind.SETTLEMENT]: 2,
  [BackgroundJobKind.RELEASE]: 3,
  [BackgroundJobKind.STATUS]: 4,
  [BackgroundJobKind.CHAMPIONSHIP]: 5,
  [BackgroundJobKind.PLAYERS]: 6,
  [BackgroundJobKind.DRAW]: 7,
  [BackgroundJobKind.PICKS]: 8,
});

/**
 * Which jobs an Activity read answers (#3297). ATTENTION, the read's default, is what a root admin
 * acts on (`activityAttention`: failed jobs, syncs and jobs a person started); ALL is every job.
 */
export const ActivityView = {
  ATTENTION: 'ATTENTION',
  ALL: 'ALL',
} as const;
export type ActivityView = (typeof ActivityView)[keyof typeof ActivityView];
/** The order the values are declared in. */
export const ActivityViewOrder = explicitOrder<ActivityView>({
  [ActivityView.ATTENTION]: 0,
  [ActivityView.ALL]: 1,
});

/**
 * What a root admin's retry of a job runs (#4495), by `JobRetryConsequence`: the whole job, or only
 * the items of it that failed.
 */
export const JobRetryRuns = {
  /** The job itself, with the same input: a job with no items, or one whose list or close threw with no failed item. */
  WHOLE_JOB: 'WHOLE_JOB',
  /** Failed items on the same job. Its items that are done are not run again. */
  FAILED_ITEMS: 'FAILED_ITEMS',
} as const;
export type JobRetryRuns = (typeof JobRetryRuns)[keyof typeof JobRetryRuns];
/** The order the values are declared in. */
export const JobRetryRunsOrder = explicitOrder<JobRetryRuns>({
  [JobRetryRuns.WHOLE_JOB]: 0,
  [JobRetryRuns.FAILED_ITEMS]: 1,
});

/** Where one background job stands. */
export const BackgroundJobStatus = {
  /** Waiting for its run time, first time or after a failed try. */
  QUEUED: 'QUEUED',
  /** Claimed by a server task until its lease ends; a lease that ends unfinished makes it due again. */
  RUNNING: 'RUNNING',
  /** Its handler finished, and every item it took was done. */
  SUCCEEDED: 'SUCCEEDED',
  /**
   * Its handler finished, and at least one of its items was done and at least one was not (#4476):
   * `itemErrorCount` is how many were not, each kept with why as its own row, or on its result for
   * a job in parts. Nothing runs it again by itself; a root admin retries its failed items (#4495).
   */
  COMPLETED_WITH_ITEM_ERRORS: 'COMPLETED_WITH_ITEM_ERRORS',
  /** The job itself could not do its work: its last try threw, its payload was invalid, or not one of its items was done. */
  FAILED: 'FAILED',
  /**
   * A job that failed, or finished with item errors, which a root admin closed without running it
   * again (#3309, #4495): its failure is known and needs nothing more. Final; it leaves Findings.
   */
  CLOSED: 'CLOSED',
} as const;
export type BackgroundJobStatus = (typeof BackgroundJobStatus)[keyof typeof BackgroundJobStatus];
/** The order the values are declared in. */
export const BackgroundJobStatusOrder = explicitOrder<BackgroundJobStatus>({
  [BackgroundJobStatus.QUEUED]: 0,
  [BackgroundJobStatus.RUNNING]: 1,
  [BackgroundJobStatus.SUCCEEDED]: 2,
  [BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS]: 3,
  [BackgroundJobStatus.FAILED]: 4,
  [BackgroundJobStatus.CLOSED]: 5,
});

/**
 * Which step a job with items is at (#4552). Such a job has three steps of its own: it lists its
 * items, its items run, and it closes. Null on a job whose type has no items. Only the job status
 * owner writes it, and only the one check that says what a job is due for reads it (`jobDueFor`):
 * a screen reads the job's status.
 */
export const BackgroundJobStep = {
  /** Its items are not listed yet: a try of the job runs its list. */
  LIST: 'LIST',
  /** Its items are listed and it waits on them. It holds no slot and no lease. */
  ITEMS: 'ITEMS',
  /** It was claimed for its close, the last step it reaches. */
  CLOSE: 'CLOSE',
} as const;
export type BackgroundJobStep = (typeof BackgroundJobStep)[keyof typeof BackgroundJobStep];
/** The order the values are declared in: the order a job goes through them. */
export const BackgroundJobStepOrder = explicitOrder<BackgroundJobStep>({
  [BackgroundJobStep.LIST]: 0,
  [BackgroundJobStep.ITEMS]: 1,
  [BackgroundJobStep.CLOSE]: 2,
});

/**
 * The status of a job item (#4552): one unit of work of a job, with its own tries and its own end.
 * Not a sync run's row, which is a line of a run's record and has no status.
 */
export const JobItemStatus = {
  /** Waiting for its run time: first time, after a failed try, or waiting on something not done yet. */
  QUEUED: 'QUEUED',
  /** Claimed by a task. */
  RUNNING: 'RUNNING',
  /** Its work committed. An item that found nothing to do is done with nothing changed. */
  SUCCEEDED: 'SUCCEEDED',
  /** Its tries are spent, or the failure was one no retry can fix. */
  FAILED: 'FAILED',
} as const;
export type JobItemStatus = (typeof JobItemStatus)[keyof typeof JobItemStatus];
/** The order the values are declared in. */
export const JobItemStatusOrder = explicitOrder<JobItemStatus>({
  [JobItemStatus.QUEUED]: 0,
  [JobItemStatus.RUNNING]: 1,
  [JobItemStatus.SUCCEEDED]: 2,
  [JobItemStatus.FAILED]: 3,
});

/**
 * How the claimed items of a job type run (#4552): each job type with claimed items says it once,
 * on its definition (`BackgroundJobTypeDefinition.itemsRun`).
 */
export const JobItemsRun = {
  /** Any free item slot, on any task, claims the next due item: a slot's contests settle side by side. */
  TOGETHER: 'TOGETHER',
  /** One at a time, in the order listed: items that read a provider. Not built yet (#4493). */
  IN_TURN: 'IN_TURN',
} as const;
export type JobItemsRun = (typeof JobItemsRun)[keyof typeof JobItemsRun];
/** The order the values are declared in. */
export const JobItemsRunOrder = explicitOrder<JobItemsRun>({
  [JobItemsRun.TOGETHER]: 0,
  [JobItemsRun.IN_TURN]: 1,
});

/**
 * What a job type's items are (#4476): the separate things one job of the type does, each of which
 * can be done or fail on its own. Each job type says it once, on its definition
 * (`BackgroundJobTypeDefinition.items`). A type with items answers the ones that failed as item
 * errors; a type with none cannot.
 */
export const JobItemKind = {
  /** The job does one thing: it is done or it failed, and it answers no item errors. */
  NONE: 'NONE',
  /** The job's own parts, each committed apart from the others (an `InParts` job): one Season of a league's events. Retires with `InParts` (#4493). */
  PART: 'PART',
  /** A contest, as a job item (#4552): a row the item slots claim, with its own tries and its own end. */
  CONTEST: 'CONTEST',
} as const;
export type JobItemKind = (typeof JobItemKind)[keyof typeof JobItemKind];
/** The order the values are declared in. */
export const JobItemKindOrder = explicitOrder<JobItemKind>({
  [JobItemKind.NONE]: 0,
  [JobItemKind.PART]: 1,
  [JobItemKind.CONTEST]: 2,
});

/**
 * Who runs a job of the type again after it FAILED (#4476; architecture's answer 2 on #4468): each
 * job type says it once, on its definition (`BackgroundJobTypeDefinition.rerunBy`). It is not
 * whether a second run is safe, which is `safeToRerun`.
 */
export const BackgroundJobRerunBy = {
  /**
   * Work no schedule is sure to find again: follow-up work queued once. The job runner tries it
   * again after each wait of the system config's `rerun`.
   */
  QUEUE: 'QUEUE',
  /**
   * Work a schedule starts again (the sync tick, a sweep), each named in the type's `schedules`. Who runs
   * one failed job of it again goes by why that job was queued (`JobStartedAs`): a run of the
   * schedule waits for the next run, a person's own request is theirs, and a follow-up to a change
   * is the queue's.
   */
  SCHEDULE: 'SCHEDULE',
  /** Work only a person starts: the runner does not try it again; the person sees the failure and decides. */
  STARTER: 'STARTER',
} as const;
export type BackgroundJobRerunBy = (typeof BackgroundJobRerunBy)[keyof typeof BackgroundJobRerunBy];
/** The order the values are declared in. */
export const BackgroundJobRerunByOrder = explicitOrder<BackgroundJobRerunBy>({
  [BackgroundJobRerunBy.QUEUE]: 0,
  [BackgroundJobRerunBy.SCHEDULE]: 1,
  [BackgroundJobRerunBy.STARTER]: 2,
});

/**
 * What a job's failure for good means (#3309): each job type says it once, on its definition
 * (`BackgroundJobTypeDefinition.finalFailure`).
 */
export const BackgroundJobFinalFailure = {
  /**
   * No later scheduled run does its work: it shows on Findings until it is run again or closed, or,
   * for a type whose definition names a subject, until a newer job of the same subject succeeds.
   */
  NEEDS_ADMIN: 'NEEDS_ADMIN',
  /** Its next scheduled run does the same work, so its failure shows on Activity alone. */
  NEXT_RUN_REPLACES: 'NEXT_RUN_REPLACES',
} as const;
export type BackgroundJobFinalFailure = (typeof BackgroundJobFinalFailure)[keyof typeof BackgroundJobFinalFailure];
/** The order the values are declared in. */
export const BackgroundJobFinalFailureOrder = explicitOrder<BackgroundJobFinalFailure>({
  [BackgroundJobFinalFailure.NEEDS_ADMIN]: 0,
  [BackgroundJobFinalFailure.NEXT_RUN_REPLACES]: 1,
});

/**
 * What a failed job's work is about (#3309): the kind of the thing a newer success of the same
 * job type would have done the work for. Read from the job's typed payload through its definition
 * (`BACKGROUND_JOB_SUBJECTS`), never from its dedupe key.
 */
export const BackgroundJobSubjectKind = {
  /** A contest (`Contest`). */
  CONTEST: 'CONTEST',
  /** A Season slot (`SportLeagueSeasonCompetitionSlot`). */
  SEASON_SLOT: 'SEASON_SLOT',
  /** A sport event (`SportEvent`). */
  SPORT_EVENT: 'SPORT_EVENT',
  /** A sport league (`SportLeague`). */
  SPORT_LEAGUE: 'SPORT_LEAGUE',
  /** A Game (`SportEventRoundMatchGame`). */
  GAME: 'GAME',
  /** A cup (`Cup`). */
  CUP: 'CUP',
  /** A sport league's Season (`SportLeagueSeason`). */
  SPORT_LEAGUE_SEASON: 'SPORT_LEAGUE_SEASON',
} as const;
export type BackgroundJobSubjectKind = (typeof BackgroundJobSubjectKind)[keyof typeof BackgroundJobSubjectKind];
/** The order the values are declared in. */
export const BackgroundJobSubjectKindOrder = explicitOrder<BackgroundJobSubjectKind>({
  [BackgroundJobSubjectKind.CONTEST]: 0,
  [BackgroundJobSubjectKind.SEASON_SLOT]: 1,
  [BackgroundJobSubjectKind.SPORT_EVENT]: 2,
  [BackgroundJobSubjectKind.SPORT_LEAGUE]: 3,
  [BackgroundJobSubjectKind.GAME]: 4,
  [BackgroundJobSubjectKind.CUP]: 5,
  [BackgroundJobSubjectKind.SPORT_LEAGUE_SEASON]: 6,
});

/** Where a row of the Findings list comes from (#3309): a sync finding, a job that failed for good and needs a root admin, or a system email we could not send. */
export const FindingsRowSource = {
  SYNC_FINDING: 'SYNC_FINDING',
  FAILED_JOB: 'FAILED_JOB',
  /** The sync findings about the overrides of one of our rows (#3284 slices 7+8): one row however many of its facts have findings. */
  ADMIN_OVERRIDE_ROW: 'ADMIN_OVERRIDE_ROW',
  /** The emails of one kind that failed on our side (#4595): one row a kind, however many failed. */
  FAILED_EMAIL: 'FAILED_EMAIL',
} as const;
export type FindingsRowSource = (typeof FindingsRowSource)[keyof typeof FindingsRowSource];
/** The order the values are declared in. */
export const FindingsRowSourceOrder = explicitOrder<FindingsRowSource>({
  [FindingsRowSource.SYNC_FINDING]: 0,
  [FindingsRowSource.FAILED_JOB]: 1,
  [FindingsRowSource.ADMIN_OVERRIDE_ROW]: 2,
  [FindingsRowSource.FAILED_EMAIL]: 3,
});

/** Why an email was skipped rather than queued. */
export const EmailSkipReason = {
  /** EMAIL_CONFIG has system email switched off. */
  EMAIL_DISABLED: 'EMAIL_DISABLED',
  /** EMAIL_CONFIG has this template switched off. */
  TEMPLATE_DISABLED: 'TEMPLATE_DISABLED',
  /** The recipient may not be emailed here: a reserved domain on a real transport, or not on the allow list. */
  NOT_ALLOWED_IN_ENVIRONMENT: 'NOT_ALLOWED_IN_ENVIRONMENT',
  /** The address bounced for good or complained before; it is on the suppression list. */
  SUPPRESSED: 'SUPPRESSED',
  /** The recipient turned this email's category off on their account, or unsubscribed from it. */
  OPTED_OUT: 'OPTED_OUT',
  /** The league's plan lacks the email's plan feature (#948): a higher-plan email is simply not sent. */
  NOT_IN_PLAN: 'NOT_IN_PLAN',
} as const;
export type EmailSkipReason = (typeof EmailSkipReason)[keyof typeof EmailSkipReason];
/** No natural order: A to Z by its display strings. */
export const EmailSkipReasonOrder = alphabeticalOrder('EmailSkipReason');

/**
 * What happened to an event a contest is on (#845 C6, C7), told by a CONTEST_EVENT_CHANGED email
 * and recorded on its outbox row (#1735), where the sync reads whether an event's move was told.
 */
export const ContestEventChangeKind = {
  /** A released event's start moved. */
  RESCHEDULED: 'RESCHEDULED',
  /** It goes `CANCELLED`: it counts for nothing. */
  CANCELLED: 'CANCELLED',
  /**
   * One of its slots' tiebreaker game was replaced by another (#2016): told only to the entries
   * that guessed it, whose guess stays and reopens until the new game starts.
   */
  TIEBREAKER_GAME_CHANGED: 'TIEBREAKER_GAME_CHANGED',
  /**
   * When a contest's entries close moved before it passed (#3440): its lock (#3078), told while one
   * of the contest's pick windows on the event is still open. "Event moved" (`RESCHEDULED`) then
   * stays quiet for that contest, so its members get one email, not two.
   */
  LOCK_MOVED: 'LOCK_MOVED',
} as const;
export type ContestEventChangeKind = (typeof ContestEventChangeKind)[keyof typeof ContestEventChangeKind];
/** The order the values are declared in. */
export const ContestEventChangeKindOrder = explicitOrder<ContestEventChangeKind>({
  [ContestEventChangeKind.RESCHEDULED]: 0,
  [ContestEventChangeKind.CANCELLED]: 1,
  [ContestEventChangeKind.TIEBREAKER_GAME_CHANGED]: 2,
  [ContestEventChangeKind.LOCK_MOVED]: 3,
});

/**
 * The moment an EVENT_NOTICE email tells a league's commissioners of (#4562): each set of Season
 * slots is told of once at each. It picks the email's words and where its links go.
 */
export const EventNoticeStage = {
  /** It starts soon: time to plan a contest on it. */
  COMING_UP: 'COMING_UP',
  /** A contest can be set up on it, and the league has none yet. */
  READY: 'READY',
} as const;
export type EventNoticeStage = (typeof EventNoticeStage)[keyof typeof EventNoticeStage];
/** The order they happen in. */
export const EventNoticeStageOrder = explicitOrder<EventNoticeStage>({
  [EventNoticeStage.COMING_UP]: 0,
  [EventNoticeStage.READY]: 1,
});

/**
 * What one system email is about (#2418): the shape of its typed subject, recorded in that kind's
 * own table, whose unique key says the same email is recorded once. NONE has no subject: such an
 * email is never refused as a repeat.
 */
export const EmailSubjectKind = {
  /** Nothing to dedupe: a root admin's copy, a test email, a password-changed notice. */
  NONE: 'NONE',
  /** A league invitation and the invite code it carries: a new code sends again. */
  LEAGUE_INVITATION_CODE: 'LEAGUE_INVITATION_CODE',
  /** A league invitation alone. */
  LEAGUE_INVITATION: 'LEAGUE_INVITATION',
  /** A squad owner invitation and the invite code it carries: a new code sends again. */
  OWNER_INVITATION_CODE: 'OWNER_INVITATION_CODE',
  /** A password reset token. */
  PASSWORD_RESET_TOKEN: 'PASSWORD_RESET_TOKEN',
  /** An email-change undo token. */
  EMAIL_CHANGE_UNDO_TOKEN: 'EMAIL_CHANGE_UNDO_TOKEN',
  /** A league's championship year. */
  LEAGUE_YEAR: 'LEAGUE_YEAR',
  /** A contest. */
  CONTEST: 'CONTEST',
  /** A contest and one of its events. */
  CONTEST_EVENT: 'CONTEST_EVENT',
  /** A contest and the entries-per-team limit it was raised to. */
  CONTEST_ENTRIES_LIMIT: 'CONTEST_ENTRIES_LIMIT',
  /** A contest and the re-settle job that corrected its results. */
  CONTEST_RESETTLE: 'CONTEST_RESETTLE',
  /** An entry. */
  ENTRY: 'ENTRY',
  /** An entry's picks for one event, as submitted at one moment. */
  ENTRY_SUBMISSION: 'ENTRY_SUBMISSION',
  CONTEST_ROUND: 'CONTEST_ROUND',
  CONTEST_EVENT_RESCHEDULED: 'CONTEST_EVENT_RESCHEDULED',
  CONTEST_EVENT_START: 'CONTEST_EVENT_START',
  CONTEST_TIEBREAKER_GAME: 'CONTEST_TIEBREAKER_GAME',
  CONTEST_SLOT_COUNTDOWN: 'CONTEST_SLOT_COUNTDOWN',
  CONTEST_EVENT_COUNTDOWN: 'CONTEST_EVENT_COUNTDOWN',
  CONTEST_SLOT: 'CONTEST_SLOT',
  LEAGUE_SLOT_SET: 'LEAGUE_SLOT_SET',
  LEAGUE_DAY: 'LEAGUE_DAY',
  LEAGUE_MEMBERSHIP: 'LEAGUE_MEMBERSHIP',
  LEAGUE_PLAN_RENEWAL: 'LEAGUE_PLAN_RENEWAL',
  EVENT_COUNTDOWN: 'EVENT_COUNTDOWN',
  /** A Season slot and the Re-settle job that told of it (#3060). */
  SLOT_RESETTLE: 'SLOT_RESETTLE',
  /** A contest, its event, the job that told its new lock and the lock it told (#3440). */
  CONTEST_LOCK_MOVED: 'CONTEST_LOCK_MOVED',
  /** A commissioner's manual send of a contest's entry reminder (#4109). */
  CONTEST_ENTRY_REMINDER_SEND: 'CONTEST_ENTRY_REMINDER_SEND',
} as const;
export type EmailSubjectKind = (typeof EmailSubjectKind)[keyof typeof EmailSubjectKind];
/** The order the values are declared in. */
export const EmailSubjectKindOrder = explicitOrder<EmailSubjectKind>({
  [EmailSubjectKind.NONE]: 0,
  [EmailSubjectKind.LEAGUE_INVITATION_CODE]: 1,
  [EmailSubjectKind.LEAGUE_INVITATION]: 2,
  [EmailSubjectKind.OWNER_INVITATION_CODE]: 3,
  [EmailSubjectKind.PASSWORD_RESET_TOKEN]: 4,
  [EmailSubjectKind.EMAIL_CHANGE_UNDO_TOKEN]: 5,
  [EmailSubjectKind.LEAGUE_YEAR]: 6,
  [EmailSubjectKind.CONTEST]: 7,
  [EmailSubjectKind.CONTEST_EVENT]: 8,
  [EmailSubjectKind.CONTEST_ENTRIES_LIMIT]: 9,
  [EmailSubjectKind.CONTEST_RESETTLE]: 10,
  [EmailSubjectKind.ENTRY]: 11,
  [EmailSubjectKind.ENTRY_SUBMISSION]: 12,
  [EmailSubjectKind.CONTEST_ROUND]: 13,
  [EmailSubjectKind.CONTEST_EVENT_RESCHEDULED]: 14,
  [EmailSubjectKind.CONTEST_EVENT_START]: 15,
  [EmailSubjectKind.CONTEST_TIEBREAKER_GAME]: 16,
  [EmailSubjectKind.CONTEST_SLOT_COUNTDOWN]: 17,
  [EmailSubjectKind.CONTEST_EVENT_COUNTDOWN]: 18,
  [EmailSubjectKind.CONTEST_SLOT]: 19,
  [EmailSubjectKind.LEAGUE_SLOT_SET]: 20,
  [EmailSubjectKind.LEAGUE_DAY]: 21,
  [EmailSubjectKind.LEAGUE_MEMBERSHIP]: 22,
  [EmailSubjectKind.LEAGUE_PLAN_RENEWAL]: 23,
  [EmailSubjectKind.EVENT_COUNTDOWN]: 24,
  [EmailSubjectKind.SLOT_RESETTLE]: 25,
  [EmailSubjectKind.CONTEST_LOCK_MOVED]: 26,
  [EmailSubjectKind.CONTEST_ENTRY_REMINDER_SEND]: 27,
});

/** Why a commissioner cannot send a contest's entry reminder now (#4109), before asking who is left to remind. */
export const EntryReminderBlock = {
  /** The contest takes no entries: it has not opened, or its entries have closed. */
  ENTRIES_CLOSED: 'ENTRIES_CLOSED',
  /** The league's plan leaves the reminder sent by hand out. */
  NOT_IN_PLAN: 'NOT_IN_PLAN',
  /** One was sent for the same slot, and the wait before the next has not passed. */
  SENT_RECENTLY: 'SENT_RECENTLY',
} as const;
export type EntryReminderBlock = (typeof EntryReminderBlock)[keyof typeof EntryReminderBlock];
/** The order they are checked in. */
export const EntryReminderBlockOrder = explicitOrder<EntryReminderBlock>({
  [EntryReminderBlock.ENTRIES_CLOSED]: 0,
  [EntryReminderBlock.NOT_IN_PLAN]: 1,
  [EntryReminderBlock.SENT_RECENTLY]: 2,
});

/** Why an address is on the email suppression list. */
export const EmailSuppressionReason = {
  /** A permanent bounce: the mailbox does not exist or will never accept mail. */
  BOUNCE: 'BOUNCE',
  /** The recipient marked an email as spam. */
  COMPLAINT: 'COMPLAINT',
} as const;
export type EmailSuppressionReason = (typeof EmailSuppressionReason)[keyof typeof EmailSuppressionReason];
/** No natural order: A to Z by its display strings. */
export const EmailSuppressionReasonOrder = alphabeticalOrder('EmailSuppressionReason');

// --- Cups (#841) ---

/**
 * How a league's commissioners hear about upcoming events (#851): PER_EVENT, "Coming up soon"
 * and "Ready for contests" for each event; WEEKLY_DIGEST, one Monday email listing the next two
 * weeks' events instead of both.
 */
export const EventEmailDelivery = {
  PER_EVENT: 'PER_EVENT',
  WEEKLY_DIGEST: 'WEEKLY_DIGEST',
} as const;
export type EventEmailDelivery = (typeof EventEmailDelivery)[keyof typeof EventEmailDelivery];
/** No natural order: A to Z by its display strings. */
export const EventEmailDeliveryOrder = alphabeticalOrder('EventEmailDelivery');

/**
 * Whether a commissioner has a part of their league on or off (#2667): the league championship,
 * and the league's cups and trophy shelf, each its own switch, both ON at creation. OFF hides the
 * part and sends nothing about it; the work behind it keeps running.
 */
export const LeagueFeatureSwitch = {
  ON: 'ON',
  OFF: 'OFF',
} as const;
export type LeagueFeatureSwitch = (typeof LeagueFeatureSwitch)[keyof typeof LeagueFeatureSwitch];
/** On first, as the switches list them. */
export const LeagueFeatureSwitchOrder = explicitOrder<LeagueFeatureSwitch>({
  ON: 0,
  OFF: 1,
});

/**
 * A step of a new league's setup guide (#2705), shown to its commissioners on League Home until
 * every step is done or a commissioner dismisses it. INVITE_MEMBERS: email invitations sent, a join
 * link made, or a member joined. CHOOSE_FAVORITES: a favorite sport league chosen (#2709).
 * CHOOSE_CHAMPIONSHIPS: the championship and cups switches saved (#2667). REVIEW_SETTINGS: a
 * commissioner confirmed the league's settings. CREATE_CONTEST: any contest in the league, a Set up draft included.
 */
export const LeagueSetupStep = {
  INVITE_MEMBERS: 'INVITE_MEMBERS',
  CHOOSE_FAVORITES: 'CHOOSE_FAVORITES',
  CHOOSE_CHAMPIONSHIPS: 'CHOOSE_CHAMPIONSHIPS',
  REVIEW_SETTINGS: 'REVIEW_SETTINGS',
  CREATE_CONTEST: 'CREATE_CONTEST',
} as const;
export type LeagueSetupStep = (typeof LeagueSetupStep)[keyof typeof LeagueSetupStep];
/** The order the guide lists its steps in; any step may be done first. */
export const LeagueSetupStepOrder = explicitOrder<LeagueSetupStep>({
  INVITE_MEMBERS: 0,
  CHOOSE_FAVORITES: 1,
  CHOOSE_CHAMPIONSHIPS: 2,
  REVIEW_SETTINGS: 3,
  CREATE_CONTEST: 4,
});

/**
 * Which fact made a setup guide step done (#2705), so the guide can say "3 joined" or "Join link
 * ready". MEMBERS_JOINED: members beyond the league's first. EMAILS_INVITED: email invitations
 * sent. JOIN_LINK_READY: a join link made, shared or not. FAVORITES_CHOSEN: favorite sport leagues
 * chosen (#2709). CHAMPIONSHIPS_CHOSEN: the championship and cups switches saved (#2667).
 * SETTINGS_CONFIRMED: a commissioner
 * confirmed the settings. CONTEST_SET_UP: a contest exists in the league.
 */
export const LeagueSetupStepDoneBy = {
  MEMBERS_JOINED: 'MEMBERS_JOINED',
  EMAILS_INVITED: 'EMAILS_INVITED',
  JOIN_LINK_READY: 'JOIN_LINK_READY',
  FAVORITES_CHOSEN: 'FAVORITES_CHOSEN',
  CHAMPIONSHIPS_CHOSEN: 'CHAMPIONSHIPS_CHOSEN',
  SETTINGS_CONFIRMED: 'SETTINGS_CONFIRMED',
  CONTEST_SET_UP: 'CONTEST_SET_UP',
} as const;
export type LeagueSetupStepDoneBy = (typeof LeagueSetupStepDoneBy)[keyof typeof LeagueSetupStepDoneBy];
/** No natural order: A to Z by its display strings. */
export const LeagueSetupStepDoneByOrder = alphabeticalOrder('LeagueSetupStepDoneBy');

/**
 * How a points profile scores a place (#2035). TABLE: each place's points from the profile's place
 * rows, then its `pointsAfterTable` for every place after them. FIELD_BEATEN: one point for every
 * ranked entry finished behind, plus one for finishing.
 */
export const PointsProfileKind = {
  TABLE: 'TABLE',
  FIELD_BEATEN: 'FIELD_BEATEN',
} as const;
export type PointsProfileKind = (typeof PointsProfileKind)[keyof typeof PointsProfileKind];
/** No natural order: A to Z by its display strings. */
export const PointsProfileKindOrder = alphabeticalOrder('PointsProfileKind');

/** Where a league's cup and championship points come from (#4267), in the order a commissioner is offered them. */
export const PointsSource = {
  /** A platform points profile the league picked. */
  PROFILE: 'PROFILE',
  /** The league's own points for 1st, 2nd and so on. */
  CUSTOM: 'CUSTOM',
} as const;
export type PointsSource = (typeof PointsSource)[keyof typeof PointsSource];

export const PointsSourceOrder = explicitOrder<PointsSource>({
  [PointsSource.PROFILE]: 0,
  [PointsSource.CUSTOM]: 1,
});

/**
 * Which finishes a league championship counts (#2035). ALL_FINISHES: every contest's.
 * CUP_CONTESTS: only those of contests that count in a sports league cup. Medals, records and the
 * Hall of Lame count every finish whichever it is.
 */
export const ChampionshipCounting = {
  ALL_FINISHES: 'ALL_FINISHES',
  CUP_CONTESTS: 'CUP_CONTESTS',
} as const;
export type ChampionshipCounting = (typeof ChampionshipCounting)[keyof typeof ChampionshipCounting];
/** No natural order: A to Z by its display strings. */
export const ChampionshipCountingOrder = alphabeticalOrder('ChampionshipCounting');

/**
 * Where one contest a cup counts stands in it (#841, #2036, #4278), the one status a cup shows of it.
 * OPEN: taking picks, before its first event. LIVE: under way. COUNTED: it is COMPLETED with places,
 * which earn points. NO_RESULT: it is COMPLETED with nobody placed (every event cancelled). A cup
 * crowns only once every contest it counts is final, and lists what it counted then. Drafts never
 * opened are not listed at all.
 */
export const CupContestCount = {
  OPEN: 'OPEN',
  LIVE: 'LIVE',
  COUNTED: 'COUNTED',
  NO_RESULT: 'NO_RESULT',
} as const;
export type CupContestCount = (typeof CupContestCount)[keyof typeof CupContestCount];
/** The order the values are declared in. */
export const CupContestCountOrder = explicitOrder<CupContestCount>({
  [CupContestCount.OPEN]: 0,
  [CupContestCount.LIVE]: 1,
  [CupContestCount.COUNTED]: 2,
  [CupContestCount.NO_RESULT]: 3,
});

/**
 * Whether a contest that went final counts toward the league championship of its year (#837).
 * COUNTED: squads placed and earned points. NOT_COUNTED: its places stand but earn nothing, which
 * the championship profile decides (#2035); nothing writes it since cup weights went (#2023). NO_RESULT: nobody placed (every event cancelled). NOT_IN_CHAMPIONSHIP: a
 * squares contest, which has winners but never counts (#2022).
 */
export const ContestResultCount = {
  COUNTED: 'COUNTED',
  NOT_COUNTED: 'NOT_COUNTED',
  NO_RESULT: 'NO_RESULT',
  /** A squares contest (#2022): it has winners, but no place in the Championship. */
  NOT_IN_CHAMPIONSHIP: 'NOT_IN_CHAMPIONSHIP',
} as const;
export type ContestResultCount = (typeof ContestResultCount)[keyof typeof ContestResultCount];
/** The order the values are declared in. */
export const ContestResultCountOrder = explicitOrder<ContestResultCount>({
  [ContestResultCount.COUNTED]: 0,
  [ContestResultCount.NOT_COUNTED]: 1,
  [ContestResultCount.NO_RESULT]: 2,
  [ContestResultCount.NOT_IN_CHAMPIONSHIP]: 3,
});

/**
 * What a squad that entered a contest of a closed championship year got from it (#3971), as the
 * year's close wrote it: PLACED with a place and points, or ENTERED_NOT_PLACED (a squares contest,
 * which ranks nobody, or a squad with no ranked entry). Never a null place read two ways.
 */
export const ClosedYearFinishOutcome = {
  PLACED: 'PLACED',
  ENTERED_NOT_PLACED: 'ENTERED_NOT_PLACED',
} as const;
export type ClosedYearFinishOutcome = (typeof ClosedYearFinishOutcome)[keyof typeof ClosedYearFinishOutcome];
/** The order the values are declared in. */
export const ClosedYearFinishOutcomeOrder = explicitOrder<ClosedYearFinishOutcome>({
  [ClosedYearFinishOutcome.PLACED]: 0,
  [ClosedYearFinishOutcome.ENTERED_NOT_PLACED]: 1,
});

/**
 * A championship year's state (#2666): OPEN while its contests and slots still play, or it waits
 * out its settle date; CLOSING once the hourly year check has queued every league's year end, from
 * when nothing changes the year's events, slots or results (#4017); SETTLED once every league has
 * closed it. Never reopened.
 */
export const ChampionshipYearStatus = {
  OPEN: 'OPEN',
  CLOSING: 'CLOSING',
  SETTLED: 'SETTLED',
} as const;
export type ChampionshipYearStatus = (typeof ChampionshipYearStatus)[keyof typeof ChampionshipYearStatus];
/** The order the values are declared in. */
export const ChampionshipYearStatusOrder = explicitOrder<ChampionshipYearStatus>({
  [ChampionshipYearStatus.OPEN]: 0,
  [ChampionshipYearStatus.CLOSING]: 1,
  [ChampionshipYearStatus.SETTLED]: 2,
});

/**
 * A cup's state (#841): OPEN while its standings are worked out on read; CROWNED once the
 * commissioner crowns it, its standings frozen and its trophies handed out.
 */
export const CupStatus = {
  OPEN: 'OPEN',
  CROWNED: 'CROWNED',
} as const;
export type CupStatus = (typeof CupStatus)[keyof typeof CupStatus];
/** The order the values are declared in. */
export const CupStatusOrder = explicitOrder<CupStatus>({
  [CupStatus.OPEN]: 0,
  [CupStatus.CROWNED]: 1,
});

/** Which slots of its Season a cup covers (#2036): every slot, or only the slot definitions it lists. */
export const CupCoverage = {
  ALL_SLOTS: 'ALL_SLOTS',
  LISTED_SLOTS: 'LISTED_SLOTS',
} as const;
export type CupCoverage = (typeof CupCoverage)[keyof typeof CupCoverage];
/** The order the values are declared in. */
export const CupCoverageOrder = explicitOrder<CupCoverage>({
  [CupCoverage.ALL_SLOTS]: 0,
  [CupCoverage.LISTED_SLOTS]: 1,
});

/**
 * What a cup is called (#2036): each kind's display string is its name ("Season Cup", "Majors
 * Cup"); NAMED is "{{name}} Cup", filled from the definition's proper name. Declared in the order
 * a Season's cups are shown.
 */
export const CupName = {
  SEASON: 'SEASON',
  CLUTCH: 'CLUTCH',
  MARGIN: 'MARGIN',
  MAJORS: 'MAJORS',
  GRAND_SLAM: 'GRAND_SLAM',
  NAMED: 'NAMED',
} as const;
export type CupName = (typeof CupName)[keyof typeof CupName];
/** The order the values are declared in: the order a Season's cups are shown. */
export const CupNameOrder = explicitOrder<CupName>({
  [CupName.SEASON]: 0,
  [CupName.CLUTCH]: 1,
  [CupName.MARGIN]: 2,
  [CupName.MAJORS]: 3,
  [CupName.GRAND_SLAM]: 4,
  [CupName.NAMED]: 5,
});

/** The trophy a squad takes from a crowned cup (#841): 1st, 2nd or 3rd. Squads sharing a place share its trophy. */
export const CupTrophy = {
  CHAMPION: 'CHAMPION',
  RUNNER_UP: 'RUNNER_UP',
  THIRD: 'THIRD',
} as const;
export type CupTrophy = (typeof CupTrophy)[keyof typeof CupTrophy];
/** The order the values are declared in. */
export const CupTrophyOrder = explicitOrder<CupTrophy>({
  [CupTrophy.CHAMPION]: 0,
  [CupTrophy.RUNNER_UP]: 1,
  [CupTrophy.THIRD]: 2,
});

/** A ranked row's place on the podium (#4392): 1st, 2nd or 3rd. Rows sharing a place share its step. */
export const PodiumPlace = {
  FIRST: 'FIRST',
  SECOND: 'SECOND',
  THIRD: 'THIRD',
} as const;
export type PodiumPlace = (typeof PodiumPlace)[keyof typeof PodiumPlace];
/** The order the values are declared in. */
export const PodiumPlaceOrder = explicitOrder<PodiumPlace>({
  [PodiumPlace.FIRST]: 0,
  [PodiumPlace.SECOND]: 1,
  [PodiumPlace.THIRD]: 2,
});

/** Where a league stands on an event in its weekly digest email (#851). */
export const DigestEventState = {
  /** The league already has a contest on it. */
  CONTEST_SET_UP: 'CONTEST_SET_UP',
  /** Released, with no contest yet: the digest links to Create contest. */
  READY: 'READY',
  /** Still a draft, so no contest can be set up on it yet. */
  NOT_READY: 'NOT_READY',
} as const;
export type DigestEventState = (typeof DigestEventState)[keyof typeof DigestEventState];
/** The order the values are declared in. */
export const DigestEventStateOrder = explicitOrder<DigestEventState>({
  [DigestEventState.CONTEST_SET_UP]: 0,
  [DigestEventState.READY]: 1,
  [DigestEventState.NOT_READY]: 2,
});

/**
 * The All years page's tiles (#837): the squads with the most league championships won (years
 * over only) and the most cups won (crowned cups' champions). Ties name every squad.
 */
export const SummaryTile = {
  MOST_CHAMPIONSHIPS: 'MOST_CHAMPIONSHIPS',
  MOST_CUPS: 'MOST_CUPS',
} as const;
export type SummaryTile = (typeof SummaryTile)[keyof typeof SummaryTile];
/** The order the values are declared in. */
export const SummaryTileOrder = explicitOrder<SummaryTile>({
  [SummaryTile.MOST_CHAMPIONSHIPS]: 0,
  [SummaryTile.MOST_CUPS]: 1,
});

/**
 * The league's record book on All years (#873), each worked out on read from its counted
 * contest finishes and championships. A record shows its holders and the next best; ties show
 * every holder.
 */
export const RecordType = {
  /** League championships won, years over only. */
  MOST_CHAMPIONSHIPS: 'MOST_CHAMPIONSHIPS',
  /** The longest run of championships in consecutive years, two or more. */
  BACK_TO_BACK_CHAMPIONS: 'BACK_TO_BACK_CHAMPIONS',
  /** The most contest wins in one year. */
  MOST_WINS_IN_A_YEAR: 'MOST_WINS_IN_A_YEAR',
  /** The most contest wins of all time. */
  MOST_WINS_ALL_TIME: 'MOST_WINS_ALL_TIME',
  /** The most contests in a row on the podium, of the contests a squad placed in, in settlement order. */
  LONGEST_PODIUM_RUN: 'LONGEST_PODIUM_RUN',
  /** A contest win with the most ranked entries. */
  BIGGEST_FIELD_WON: 'BIGGEST_FIELD_WON',
  /** The most years in a row winning the same perpetual trophy (#874's contest run every year), two or more. */
  REPEAT_WINNER: 'REPEAT_WINNER',
  /** Hall of Lame: the most 2nd places. */
  MOST_RUNNER_UPS: 'MOST_RUNNER_UPS',
  /** Hall of Lame: the most 4th places, just off the podium. */
  MOST_FOURTHS: 'MOST_FOURTHS',
  /** Hall of Lame: the most last places among the squads, in contests of three or more squads. */
  MOST_LAST_PLACES: 'MOST_LAST_PLACES',
  /** Hall of Lame: the most contests in a row placed in without a win, past or still running. */
  LONGEST_DROUGHT: 'LONGEST_DROUGHT',
} as const;
export type RecordType = (typeof RecordType)[keyof typeof RecordType];
/** No natural order: A to Z by its display strings. */
export const RecordTypeOrder = alphabeticalOrder('RecordType');

/**
 * Which trophy a squad page's trophy shelf (#872) shows: a league championship finished 1st to 3rd
 * in a year that is over, or a crowned cup's trophy. Both use `CupTrophy` for the place.
 */
export const TrophyKind = {
  CHAMPIONSHIP: 'CHAMPIONSHIP',
  CUP: 'CUP',
} as const;
export type TrophyKind = (typeof TrophyKind)[keyof typeof TrophyKind];
/** No natural order: A to Z by its display strings. */
export const TrophyKindOrder = alphabeticalOrder('TrophyKind');

/**
 * The league championship's medal tiles (#863): which count each one leads on. A podium is a 1st,
 * 2nd or 3rd; PLAYED counts the counted contests a squad placed in.
 */
export const ChampionshipTile = {
  MOST_FIRSTS: 'MOST_FIRSTS',
  MOST_SECONDS: 'MOST_SECONDS',
  MOST_THIRDS: 'MOST_THIRDS',
  MOST_PODIUMS: 'MOST_PODIUMS',
  MOST_TOP_TENS: 'MOST_TOP_TENS',
  MOST_PLAYED: 'MOST_PLAYED',
} as const;
export type ChampionshipTile = (typeof ChampionshipTile)[keyof typeof ChampionshipTile];
/** The order the values are declared in. */
export const ChampionshipTileOrder = explicitOrder<ChampionshipTile>({
  [ChampionshipTile.MOST_FIRSTS]: 0,
  [ChampionshipTile.MOST_SECONDS]: 1,
  [ChampionshipTile.MOST_THIRDS]: 2,
  [ChampionshipTile.MOST_PODIUMS]: 3,
  [ChampionshipTile.MOST_TOP_TENS]: 4,
  [ChampionshipTile.MOST_PLAYED]: 5,
});

/**
 * A value a field can be put in order by (#1807, #2160): odds to win (shortest first), seed or rank
 * (both lowest first), or a player's rating (#2028, highest first). Each tier and pricing profile
 * lists the ones it orders by, first deciding.
 */
export const FieldOrderBasis = {
  ODDS: 'ODDS',
  SEED: 'SEED',
  RANKING: 'RANKING',
  RATING: 'RATING',
} as const;
export type FieldOrderBasis = (typeof FieldOrderBasis)[keyof typeof FieldOrderBasis];
/** As the profile forms offer them: today's order, odds first. */
export const FieldOrderBasisOrder = explicitOrder<FieldOrderBasis>({
  [FieldOrderBasis.ODDS]: 0,
  [FieldOrderBasis.SEED]: 1,
  [FieldOrderBasis.RANKING]: 2,
  [FieldOrderBasis.RATING]: 3,
});

/**
 * How a tier profile lays a field out in tiers (#2160). EQUAL_GROUPS fills each tier but the last
 * with the same number, in the field's order; RANGES puts each participant in the tier whose range
 * holds their value of the profile's first source (seed 1, seeds 2-4, seed 5 and up).
 */
export const TierProfileType = {
  EQUAL_GROUPS: 'EQUAL_GROUPS',
  RANGES: 'RANGES',
} as const;
export type TierProfileType = (typeof TierProfileType)[keyof typeof TierProfileType];
/** Equal groups first, as the profile form offers them. */
export const TierProfileTypeOrder = explicitOrder<TierProfileType>({
  [TierProfileType.EQUAL_GROUPS]: 0,
  [TierProfileType.RANGES]: 1,
});

/**
 * How auto-tiering filled an event's field into its tiers (#1867): FIXED_SIZE, each tier but the
 * last at the layout's size (or the size an admin sent); EVEN, spread evenly, larger tiers first,
 * because the event's tier count is not the layout's or its field is too small for that size.
 */
export const TierSpread = {
  FIXED_SIZE: 'FIXED_SIZE',
  EVEN: 'EVEN',
} as const;
export type TierSpread = (typeof TierSpread)[keyof typeof TierSpread];
/** The layout's own size first, as auto-tiering tries it. */
export const TierSpreadOrder = explicitOrder<TierSpread>({
  [TierSpread.FIXED_SIZE]: 0,
  [TierSpread.EVEN]: 1,
});

/**
 * How an event's field is priced for budget contests (#4427): the pricing profiles, each sport
 * league naming one. What a profile is (its budget, what it orders a field by, its curve) is its
 * `PricingProfileDefinition`, fixed in code; here is only its code.
 */
export const PricingProfile = {
  /** Ordered by odds first. The default, for a field with no seeds. */
  STANDARD: 'STANDARD',
  /** Ordered by seed first, for a seeded playoff field. */
  STANDARD_BY_SEED: 'STANDARD_BY_SEED',
} as const;
export type PricingProfile = (typeof PricingProfile)[keyof typeof PricingProfile];
/** The default first, as a league's settings offer them. */
export const PricingProfileOrder = explicitOrder<PricingProfile>({
  [PricingProfile.STANDARD]: 0,
  [PricingProfile.STANDARD_BY_SEED]: 1,
});

/** What a tier profile's last tier takes (#1844). */
export const PlatformTierProfileLastTier = {
  /** Everyone left once the tiers before it are filled. */
  ALL_REMAINING: 'ALL_REMAINING',
  /** At most the profile's `lastTierMax`; anyone beyond is in no tier and can't be picked. */
  CAPPED: 'CAPPED',
} as const;
export type PlatformTierProfileLastTier = (typeof PlatformTierProfileLastTier)[keyof typeof PlatformTierProfileLastTier];
/** Uncapped first, as the profile form offers them. */
export const PlatformTierProfileLastTierOrder = explicitOrder<PlatformTierProfileLastTier>({
  [PlatformTierProfileLastTier.ALL_REMAINING]: 0,
  [PlatformTierProfileLastTier.CAPPED]: 1,
});

/**
 * A player's stat in one Game's box score (#2026): one shared
 * enum across every sport, so a stat row's code is one Postgres enum. Each sport has the codes its
 * composites count (#2027); a provider's adapter names which of its box score fields is which.
 */
export const SportStat = {
  // American football.
  PASSING_TOUCHDOWNS: 'PASSING_TOUCHDOWNS',
  RUSHING_TOUCHDOWNS: 'RUSHING_TOUCHDOWNS',
  RECEIVING_TOUCHDOWNS: 'RECEIVING_TOUCHDOWNS',
  RECEPTIONS: 'RECEPTIONS',
  PASSING_YARDS: 'PASSING_YARDS',
  RUSHING_YARDS: 'RUSHING_YARDS',
  RECEIVING_YARDS: 'RECEIVING_YARDS',
  // Basketball.
  POINTS: 'POINTS',
  REBOUNDS: 'REBOUNDS',
  /** Basketball's, hockey's and soccer's: a pass that set up a score. */
  ASSISTS: 'ASSISTS',
  // Hockey and soccer.
  GOALS: 'GOALS',
  /** Hockey's. */
  SHOTS_ON_GOAL: 'SHOTS_ON_GOAL',
  /** Soccer's. */
  SHOTS_ON_TARGET: 'SHOTS_ON_TARGET',
  // Baseball.
  TOTAL_BASES: 'TOTAL_BASES',
  RUNS: 'RUNS',
  RUNS_BATTED_IN: 'RUNS_BATTED_IN',
  WALKS: 'WALKS',
  STOLEN_BASES: 'STOLEN_BASES',
} as const;
export type SportStat = (typeof SportStat)[keyof typeof SportStat];
/** Grouped by sport, each sport's stats in the order a box score lists them. */
export const SportStatOrder = explicitOrder<SportStat>({
  [SportStat.PASSING_TOUCHDOWNS]: 0,
  [SportStat.RUSHING_TOUCHDOWNS]: 1,
  [SportStat.RECEIVING_TOUCHDOWNS]: 2,
  [SportStat.RECEPTIONS]: 3,
  [SportStat.PASSING_YARDS]: 4,
  [SportStat.RUSHING_YARDS]: 5,
  [SportStat.RECEIVING_YARDS]: 6,
  [SportStat.POINTS]: 7,
  [SportStat.REBOUNDS]: 8,
  [SportStat.ASSISTS]: 9,
  [SportStat.GOALS]: 10,
  [SportStat.SHOTS_ON_GOAL]: 11,
  [SportStat.SHOTS_ON_TARGET]: 12,
  [SportStat.TOTAL_BASES]: 13,
  [SportStat.RUNS]: 14,
  [SportStat.RUNS_BATTED_IN]: 15,
  [SportStat.WALKS]: 16,
  [SportStat.STOLEN_BASES]: 17,
});

/**
 * Which fact a root admin's override is about (rules/domain-model-conventions-rules.md §17 *A fed
 * value and an admin's override*). A fact an admin can enter and an automatic writer also writes
 * has a value here and a policy in core-api's one policy table; a fact with no value here can hold
 * no override.
 */
export const AdminOverrideFact = {
  /** A Game's kickoff. The subject is the Game. */
  GAME_KICKOFF: 'GAME_KICKOFF',
  /** One side's period scores in a Game, as one set. The subject is the Game side result. */
  GAME_PERIOD_SCORES: 'GAME_PERIOD_SCORES',
  /** One side's final score in a Game, with its shoot-out kicks where a shoot-out settled it. The subject is the Game side result. */
  GAME_SIDE_SCORE: 'GAME_SIDE_SCORE',
  /** A competitor's round of stroke play in a FIELD Game: strokes, to par, holes thru and how it ended (#3284). The subject is the Game side result. */
  STROKE_PLAY_ROUND: 'STROKE_PLAY_ROUND',
  /** A runner's result in a race's FIELD Game: how it ended and its finishing place (#3284). The subject is the Game side result. */
  RACE_RESULT: 'RACE_RESULT',
  /** A field row's ranking in the event (#3286). The subject is the field row. */
  FIELD_ROW_RANKING: 'FIELD_ROW_RANKING',
  /**
   * A field row's seed in an event whose bracket is not seated (`SportEventParticipant.seedNumber`,
   * #3286), a root admin's fill where the feed states none. A seated event's seeds are its Season
   * seats'. The subject is the field row.
   */
  FIELD_ROW_SEED: 'FIELD_ROW_SEED',
  /** A field row's odds to win the event (#3286). The subject is the field row. */
  FIELD_ROW_ODDS_TO_WIN: 'FIELD_ROW_ODDS_TO_WIN',
  /** A field row's status in the event: active, withdrawn and the rest (#3286). The subject is the field row. */
  FIELD_ROW_STATUS: 'FIELD_ROW_STATUS',
  /**
   * A field row's place in its event as its feed states it, the position and how it is shown ("T3")
   * together (#3284): a fact only where the event's place is fed (its scoring family's feed states places); a place worked
   * out from results is never one. The subject is the field row.
   */
  FIELD_ROW_PLACE: 'FIELD_ROW_PLACE',
  /** Whether a Season's schedule is complete (#2644). The subject is the Season. */
  SEASON_SCHEDULE_STATE: 'SEASON_SCHEDULE_STATE',
  /**
   * A Season slot's start where its feed sent none, or a day only, and no Game can carry it (#3498):
   * a golf tournament or a race before its first results. The subject is the Season slot.
   */
  SEASON_SLOT_START: 'SEASON_SLOT_START',
  /** A participant's name, with its first and last names, as one value (#3285): the feed writes the three together. The subject is the participant. */
  PARTICIPANT_NAME: 'PARTICIPANT_NAME',
  /** A participant's nationality (#3285). The subject is the participant. */
  PARTICIPANT_NATIONALITY: 'PARTICIPANT_NATIONALITY',
  /** A participant's status in its sport league: active or inactive (#3285); not a field row's status in an event. The subject is the participant. */
  PARTICIPANT_STATUS: 'PARTICIPANT_STATUS',
  /** A field row's tier in one slot's tier set, as its tier key (#3287). The subject is the row's valuation in that set. */
  SLOT_VALUATION_TIER: 'SLOT_VALUATION_TIER',
  /** A sport event's own name (#3285): the name the events sync writes, the model's or the feed's. The subject is the event. */
  EVENT_NAME: 'EVENT_NAME',
  /** A sport event's venue (#3285), as its feed names it. The subject is the event. */
  EVENT_VENUE: 'EVENT_VENUE',
  /** A sport event's location (#3710), as its feed states it. The subject is the event. */
  EVENT_LOCATION: 'EVENT_LOCATION',
  /** A Game's status, as far as an admin may enter one: today only that it will not be played (#3284). The subject is the Game. */
  GAME_STATUS: 'GAME_STATUS',
  /** One stat of a player's box score in one Game (#3284): its value. The subject is the player's stat row in the Game. */
  GAME_PLAYER_STAT: 'GAME_PLAYER_STAT',
  /**
   * A week's poll: its ranked teams, 1 the best (#3898), where its feed sent none. Written once,
   * since members pick on the ranked slate it sets (#2165). The subject is the week's Season slot.
   */
  WEEK_POLL: 'WEEK_POLL',
} as const;
export type AdminOverrideFact = (typeof AdminOverrideFact)[keyof typeof AdminOverrideFact];
/** The order the values are declared in. */
export const AdminOverrideFactOrder = explicitOrder<AdminOverrideFact>({
  [AdminOverrideFact.GAME_KICKOFF]: 0,
  [AdminOverrideFact.GAME_PERIOD_SCORES]: 1,
  [AdminOverrideFact.GAME_SIDE_SCORE]: 2,
  [AdminOverrideFact.STROKE_PLAY_ROUND]: 3,
  [AdminOverrideFact.RACE_RESULT]: 18,
  [AdminOverrideFact.FIELD_ROW_RANKING]: 4,
  [AdminOverrideFact.FIELD_ROW_SEED]: 5,
  [AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]: 6,
  [AdminOverrideFact.FIELD_ROW_STATUS]: 7,
  [AdminOverrideFact.FIELD_ROW_PLACE]: 19,
  [AdminOverrideFact.SEASON_SCHEDULE_STATE]: 8,
  [AdminOverrideFact.SEASON_SLOT_START]: 16,
  [AdminOverrideFact.PARTICIPANT_NAME]: 9,
  [AdminOverrideFact.PARTICIPANT_NATIONALITY]: 10,
  [AdminOverrideFact.PARTICIPANT_STATUS]: 11,
  [AdminOverrideFact.SLOT_VALUATION_TIER]: 12,
  [AdminOverrideFact.EVENT_NAME]: 14,
  [AdminOverrideFact.EVENT_VENUE]: 15,
  [AdminOverrideFact.GAME_STATUS]: 17,
  [AdminOverrideFact.GAME_PLAYER_STAT]: 21,
  [AdminOverrideFact.EVENT_LOCATION]: 22,
  [AdminOverrideFact.WEEK_POLL]: 23,
});

/**
 * The kind of our row an override is keyed by (#3286): what tells a reader which ids say where the
 * override's value is. Each fact has exactly one (`adminOverrideSubjectKeyOf`).
 */
export const AdminOverrideSubject = {
  /** A Game: its kickoff and its status. */
  GAME: 'GAME',
  /** One side's result in a Game: its period scores and its final score. */
  GAME_SIDE: 'GAME_SIDE',
  /** One stat row of a player's box score in a Game (#3284): its value. */
  GAME_PLAYER_STAT: 'GAME_PLAYER_STAT',
  /** One row of an event's field: its ranking, seed, odds and status. */
  FIELD_ROW: 'FIELD_ROW',
  /** A sport league's Season (#2644): whether its schedule is complete. The first subject that is in no event. */
  SEASON: 'SEASON',
  /** A Season slot (#3498): its start, where no Game can carry it. In no event: a slot's start is the events sync's, at Season level. */
  SEASON_SLOT: 'SEASON_SLOT',
  /** A sport league's participant (#3285): its name, nationality and status. In no event and no Season. */
  PARTICIPANT: 'PARTICIPANT',
  /** A field row's valuation in one slot's tier set: its tier and its price (#3287). */
  SLOT_VALUATION: 'SLOT_VALUATION',
  /** A sport event itself (#3285): its name and venue. */
  EVENT: 'EVENT',
} as const;
export type AdminOverrideSubject = (typeof AdminOverrideSubject)[keyof typeof AdminOverrideSubject];
/** The order the values are declared in. */
export const AdminOverrideSubjectOrder = explicitOrder<AdminOverrideSubject>({
  [AdminOverrideSubject.GAME]: 0,
  [AdminOverrideSubject.GAME_SIDE]: 1,
  [AdminOverrideSubject.FIELD_ROW]: 2,
  [AdminOverrideSubject.SEASON]: 3,
  [AdminOverrideSubject.SEASON_SLOT]: 7,
  [AdminOverrideSubject.PARTICIPANT]: 4,
  [AdminOverrideSubject.SLOT_VALUATION]: 5,
  [AdminOverrideSubject.EVENT]: 6,
  [AdminOverrideSubject.GAME_PLAYER_STAT]: 8,
});

/** Whether the admin entered a value the feed had not stated (a fill) or one that differs from the feed's (a correction). */
export const AdminOverrideKind = {
  /** The feed stated none, or less than a full value. The feed's first full value replaces it. */
  FILL: 'FILL',
  /** The feed stated a different value. It stands until the feed agrees or an admin removes it. */
  CORRECTION: 'CORRECTION',
} as const;
export type AdminOverrideKind = (typeof AdminOverrideKind)[keyof typeof AdminOverrideKind];
/** The order the values are declared in. */
export const AdminOverrideKindOrder = explicitOrder<AdminOverrideKind>({
  [AdminOverrideKind.FILL]: 0,
  [AdminOverrideKind.CORRECTION]: 1,
});

/** Where an admin's override stands. OPEN and KEPT_OVER_FEED both stand; a fact and subject have at most one standing. */
export const AdminOverrideStatus = {
  OPEN: 'OPEN',
  /** A root admin decided to keep a correction over one feed value they were shown. */
  KEPT_OVER_FEED: 'KEPT_OVER_FEED',
  /** Final: the row is history. */
  CLOSED: 'CLOSED',
} as const;
export type AdminOverrideStatus = (typeof AdminOverrideStatus)[keyof typeof AdminOverrideStatus];
/** The order the values are declared in. */
export const AdminOverrideStatusOrder = explicitOrder<AdminOverrideStatus>({
  [AdminOverrideStatus.OPEN]: 0,
  [AdminOverrideStatus.KEPT_OVER_FEED]: 1,
  [AdminOverrideStatus.CLOSED]: 2,
});

/** Why an admin's override closed. */
export const AdminOverrideCloseReason = {
  /** The feed stated the value a fill stood in for. */
  FEED_STATED: 'FEED_STATED',
  /** The feed came to send the corrected value. */
  FEED_AGREED: 'FEED_AGREED',
  /** A root admin removed it. */
  RELEASED_BY_ADMIN: 'RELEASED_BY_ADMIN',
  /** A root admin entered a newer value, which opened a new override. */
  SUPERSEDED_BY_ADMIN: 'SUPERSEDED_BY_ADMIN',
} as const;
export type AdminOverrideCloseReason = (typeof AdminOverrideCloseReason)[keyof typeof AdminOverrideCloseReason];
/** The order the values are declared in. */
export const AdminOverrideCloseReasonOrder = explicitOrder<AdminOverrideCloseReason>({
  [AdminOverrideCloseReason.FEED_STATED]: 0,
  [AdminOverrideCloseReason.FEED_AGREED]: 1,
  [AdminOverrideCloseReason.RELEASED_BY_ADMIN]: 2,
  [AdminOverrideCloseReason.SUPERSEDED_BY_ADMIN]: 3,
});

/**
 * How removing an override brings the feed's value back (#3502): the one answer the read offers
 * Remove with and the removal takes.
 */
export const AdminOverrideRemoval = {
  /** A fill: its value is cleared, and the feed's next run writes whatever it states. */
  CLEARS_VALUE: 'CLEARS_VALUE',
  /** A correction on an event that can still be synced: the feed's sync of the event is queued, and writes the feed's value. */
  SYNCS_FEED: 'SYNCS_FEED',
  /** A correction on an event that can no longer be synced: the feed's value the correction held out is written now. */
  WRITES_HELD_FEED_VALUE: 'WRITES_HELD_FEED_VALUE',
  /**
   * A correction of a fact no sync can be queued for (a participant's own fact, #3285), holding no
   * feed value: the value stays until the feed's next write of the fact, by a sync selected for the league.
   */
  FEEDS_NEXT_WRITE: 'FEEDS_NEXT_WRITE',
  /**
   * A correction holding out no feed value, of a fact whose row is never empty (#3510): the fact's
   * unstated value is written now, and the feed's sync of the event queued where it would still run.
   */
  WRITES_UNSTATED_VALUE: 'WRITES_UNSTATED_VALUE',
  /** A value a calculation writes (a tier or a price, #3287): the calculation runs again for the value's set now, and writes what it gives. */
  RECALCULATES: 'RECALCULATES',
} as const;
export type AdminOverrideRemoval = (typeof AdminOverrideRemoval)[keyof typeof AdminOverrideRemoval];
/** The order the values are declared in. */
export const AdminOverrideRemovalOrder = explicitOrder<AdminOverrideRemoval>({
  [AdminOverrideRemoval.CLEARS_VALUE]: 0,
  [AdminOverrideRemoval.SYNCS_FEED]: 1,
  [AdminOverrideRemoval.WRITES_HELD_FEED_VALUE]: 2,
  [AdminOverrideRemoval.FEEDS_NEXT_WRITE]: 3,
  [AdminOverrideRemoval.WRITES_UNSTATED_VALUE]: 4,
  [AdminOverrideRemoval.RECALCULATES]: 5,
});

/**
 * Which calculation wrote a value a root admin may also enter (#3287): the SYSTEM source of a
 * fact, named so an override's change rows and logs say what replaced or held out the admin's value.
 */
export const FactCalculation = {
  /** Placing an event's field in its tier set's tiers, in the field's one order. */
  FIELD_TIERING: 'FIELD_TIERING',
} as const;
export type FactCalculation = (typeof FactCalculation)[keyof typeof FactCalculation];
/** The order the values are declared in. */
export const FactCalculationOrder = explicitOrder<FactCalculation>({
  [FactCalculation.FIELD_TIERING]: 0,
});

/**
 * What a root admin's entry reaches (#3284 F4): which member of the one entry consequence an
 * entry route answers, so each names only what its fact can do.
 */
export const AdminEntryReach = {
  /** A result of play (a side's line, a golfer's round): the automatic Re-settle of a settled slot it changes. */
  SETTLED_RESULT: 'SETTLED_RESULT',
  /** A Season's stated schedule (#2644): the all-slots cups it lets go. */
  SEASON_SCHEDULE: 'SEASON_SCHEDULE',
  /** A cancelled game (#3284): the picks on it that then count for nothing, and the squares contests on it that end. */
  GAME_CANCELLED: 'GAME_CANCELLED',
  /** A round called off (#3700): its Games cancelled, and the contests on the event whose scoring then leaves it out. */
  ROUND_CALLED_OFF: 'ROUND_CALLED_OFF',
} as const;
export type AdminEntryReach = (typeof AdminEntryReach)[keyof typeof AdminEntryReach];
/** The order the values are declared in. */
export const AdminEntryReachOrder = explicitOrder<AdminEntryReach>({
  [AdminEntryReach.SETTLED_RESULT]: 0,
  [AdminEntryReach.SEASON_SCHEDULE]: 1,
  [AdminEntryReach.GAME_CANCELLED]: 2,
  [AdminEntryReach.ROUND_CALLED_OFF]: 3,
});

/**
 * Whether an offer's edition takes contests now. OPEN: Create contest would accept it (released,
 * field loaded, cutoff ahead; for a later-round bracket, that round's teams set). NOT_YET: the
 * edition is still to open. An edition past its cutoff is no state: the offer is left out.
 */
export const EventPageOfferState = {
  OPEN: 'OPEN',
  NOT_YET: 'NOT_YET',
} as const;
export type EventPageOfferState = (typeof EventPageOfferState)[keyof typeof EventPageOfferState];
/** Open before still to open: what can be made now comes first. */
export const EventPageOfferStateOrder = explicitOrder<EventPageOfferState>({
  [EventPageOfferState.OPEN]: 0,
  [EventPageOfferState.NOT_YET]: 1,
});

/** Why an event page's offer cannot be set up as a contest now (#4566), as the event page reads answer it beside the offer's state. */
export const EventPageOfferRefusal = {
  /** Its slot has no lock yet, such as a playoff round whose game time is not set. */
  GAME_TIME_NOT_SET: 'GAME_TIME_NOT_SET',
  /** Its event is still to open: not released, its field not in, or a bracket's teams not set. */
  NOT_OPEN_YET: 'NOT_OPEN_YET',
} as const;
export type EventPageOfferRefusal = (typeof EventPageOfferRefusal)[keyof typeof EventPageOfferRefusal];
/** The order the reasons are checked in; the first that applies is the answer. */
export const EventPageOfferRefusalOrder = explicitOrder<EventPageOfferRefusal>({
  [EventPageOfferRefusal.GAME_TIME_NOT_SET]: 0,
  [EventPageOfferRefusal.NOT_OPEN_YET]: 1,
});

/** Why one league cannot set up an offer it is asked about (#4566): what belongs to the league, as `getContestOfferingAtSlot` answers it and `createContest` refuses by. */
export const LeagueOfferRefusal = {
  /** The league runs a contest of the same type and setup on the same slots already. */
  ALREADY_RUNNING: 'ALREADY_RUNNING',
  /** The championship year uses all the sports leagues the league's plan allows, and the offer's is not one of them. */
  SPORTS_LEAGUE_LIMIT_REACHED: 'SPORTS_LEAGUE_LIMIT_REACHED',
} as const;
export type LeagueOfferRefusal = (typeof LeagueOfferRefusal)[keyof typeof LeagueOfferRefusal];
/** The order the reasons are checked in; the first that applies is the answer. */
export const LeagueOfferRefusalOrder = explicitOrder<LeagueOfferRefusal>({
  [LeagueOfferRefusal.ALREADY_RUNNING]: 0,
  [LeagueOfferRefusal.SPORTS_LEAGUE_LIMIT_REACHED]: 1,
});
