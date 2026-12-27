/**
 * Sync findings (#1999, league model 2): one list of the problems the sync found, each with its
 * severity, its status and what an admin can do about it. A finding always names its sport
 * league; its event, Provider and the provider's own value are there when its kind has them.
 */
import { type AdminOverrideFact, ProviderSyncFindingAction, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncFindingStatus, ProviderSyncFindingReason, SlotProviderMatchType, type CupName, type EventNameFields, type ProviderSyncKind, type SeriesFormat, type SlotKind, type Sport } from '@poolmaster/contract';
import type { BackgroundJobStarter } from './background-jobs';
import type { ProviderPlace, ProviderSeasonPlace } from './slot-matching';

/**
 * A place as a finding's subject names it (#2442): a season place in its typed columns, a vendor
 * id (a tournament's) as the feed's value.
 */
export function findingSubjectOfPlace(place: ProviderPlace): { providerValue: string | null; providerSeasonPlace: ProviderSeasonPlace | null } {
  return place.matchType === SlotProviderMatchType.SEASON_PLACE
    ? { providerValue: null, providerSeasonPlace: { seasonType: place.seasonType, place: place.place } }
    : { providerValue: place.code, providerSeasonPlace: null };
}

/** What a finding is about: one row per kind and subject. */
export interface ProviderSyncFindingSubject {
  kind: ProviderSyncFindingKind;
  sportLeagueId: string;
  sportEventId: string | null;
  /** The Provider row (`providers.id`). */
  providerId: string | null;
  /** What the feed sent that nothing maps, such as a participant id. */
  providerValue: string | null;
  /**
   * The season type and place the feed put games in, for a finding about a place (#2442): typed,
   * never a code in `providerValue`. Left out, or null, for every other finding.
   */
  providerSeasonPlace?: ProviderSeasonPlace | null;
  /** The sync a SYNC_FAILED finding is about (#2092); no other kind has one, so it is left out. */
  syncKind?: ProviderSyncKind | null;
  /** Our own participant the finding is about, for a kind that declares it (#2347); left out otherwise. */
  participantId?: string | null;
  /** Our own Season slot the finding is about, for a kind that declares it (#2347); left out otherwise. */
  seasonSlotId?: string | null;
  /** Our own cup the finding is about, for a kind that declares it (#2036); left out otherwise. */
  cupId?: string | null;
  /** The root admin's override the finding is about, for a kind that declares it (#3281); left out otherwise. */
  adminOverrideId?: string | null;
  /** The competition a seed load raised it for (SEED_GROUP_UNMAPPED, #3398); left out otherwise. */
  sportLeagueCompetitionId?: string | null;
  /** The Season whose schedule is unstated (SEASON_SCHEDULE_NOT_COMPLETE, #2644); left out otherwise. */
  sportLeagueSeasonId?: string | null;
  /** The series match whose Games do not fit it (SERIES_GAMES_DO_NOT_FIT, #3656); left out otherwise. */
  sportEventRoundMatchId?: string | null;
}

/** The sync raising a finding: its subject, how serious it is, and the feed's name for the value. */
export interface ProviderSyncFindingRaise extends ProviderSyncFindingSubject {
  severity: ProviderSyncFindingSeverity;
  providerValueName: string | null;
  /** Why it was raised, where its kind alone does not say (#2677); left out, the stored reason stays. */
  reason?: ProviderSyncFindingReason | null;
  /** How many, for a reason that counts (GAME_AMBIGUOUS_ON_DAY, ROUNDS_NOT_SCORED), and a SERIES_GAMES_DO_NOT_FIT finding's decided Games; left out otherwise. */
  reasonCount?: number | null;
  /** The run that raised it, kept as the latest (a SYNC_FAILED finding's failed run). */
  syncRunId?: string | null;
}

/** A finding the sync's raise opened: new, or resolved before and seen again. */
export interface ProviderSyncFindingOpened {
  id: string;
  kind: ProviderSyncFindingKind;
  severity: ProviderSyncFindingSeverity;
  sportLeagueId: string;
}

/** The root admin who last set a finding's status, named as screens name a person. */
export type ProviderSyncFindingChanger = BackgroundJobStarter;

export interface ProviderSyncFinding {
  id: string;
  kind: ProviderSyncFindingKind;
  severity: ProviderSyncFindingSeverity;
  status: ProviderSyncFindingStatus;
  sportLeague: { id: string; name: string; sport: Sport; sportUrlSegment: string };
  /** Its event, named as every read names one (#2314). */
  sportEvent: ({ id: string } & EventNameFields) | null;
  /** The Provider it is about, with whether that provider names our own keys (#3282). */
  provider: { id: string; name: string; namesOurKeys: boolean } | null;
  providerValue: string | null;
  providerValueName: string | null;
  /** Why it was raised (#2677); null where its kind says it all. */
  reason: ProviderSyncFindingReason | null;
  /** How many, for a reason that counts; null otherwise. */
  reasonCount: number | null;
  /** The season type and place the finding is about (#2442); null for a finding about no place, or a vendor id's. */
  providerSeasonPlace: ProviderSeasonPlace | null;
  /** The sync a SYNC_FAILED finding is about; null for every other kind. */
  syncKind: ProviderSyncKind | null;
  /** Our own participant it is about (a PLAYER_RATING_HISTORY_MISSING or ROSTER_TEAM_NOT_IN_SEASON finding's team); null for other kinds. */
  participant: { id: string; name: string } | null;
  /** Our own Season slot it is about; null for kinds that name none. */
  seasonSlot: ProviderSyncFindingSeasonSlot | null;
  /** Our own cup it is about (#2036); null for kinds that name none. */
  cup: ProviderSyncFindingCup | null;
  /** The root admin override it is about (#3281), the fact that override is of and the id of the row it hangs on (#3284); null for kinds that name none. */
  adminOverride: { id: string; fact: AdminOverrideFact; subjectId: string } | null;
  /** The competition it is about (a SEED_GROUP_UNMAPPED finding's, #3398); null for kinds that name none. */
  competition: ProviderSyncFindingCompetition | null;
  /** The Season it is about (a SEASON_SCHEDULE_NOT_COMPLETE finding's, #2644), by its name; null for kinds that name none. */
  sportLeagueSeason: { id: string; name: string } | null;
  /** The match it is about, with its series' length: a SERIES_GAMES_DO_NOT_FIT finding's series (#3656), or the match whose fed final a FEED_RESULT_NOT_APPLIED finding says was refused (#3833); null for kinds and rows that name none. */
  match: ProviderSyncFindingMatch | null;
  waiveNote: string | null;
  firstSeenAt: Date;
  lastSeenAt: Date;
  /** How many sync passes have raised it. */
  seenCount: number;
  statusChangedAt: Date;
  /** Null when the sync set its status, or the admin's account is gone. */
  statusChangedBy: ProviderSyncFindingChanger | null;
}

/** A finding's match: where it is in its event's bracket, how many games it has (1 for a single game), and how it is won. */
export interface ProviderSyncFindingMatch {
  id: string;
  roundNumber: number;
  matchNumber: number;
  seriesGames: number;
  seriesFormat: SeriesFormat;
}

/** A finding's competition: its key, and the league's own proper name for it where it has one. */
export interface ProviderSyncFindingCompetition {
  id: string;
  code: string;
  name: string | null;
}

/** A finding's cup, with what the screens name a cup by: its league, year and name kind. */
export interface ProviderSyncFindingCup {
  id: string;
  leagueName: string;
  championshipYear: number;
  nameKind: CupName;
  properName: string | null;
}

/** A finding's Season slot, named as the screens name a slot. */
export interface ProviderSyncFindingSeasonSlot {
  id: string;
  /** The league's proper name for the slot, or a test slot's label; null: screens use the word for its kind. */
  name: string | null;
  slotKind: SlotKind;
  weekNumber: number | null;
}

/** A root admin's status change: WAIVED needs a note; the others clear it. */
export interface ProviderSyncFindingStatusChange {
  /**
   * The status the root admin saw (#3022): the write moves the finding only while it still holds
   * it, so a RESOLVED the sync wrote after their read is never overwritten.
   */
  from: ProviderSyncFindingStatus;
  status: ProviderSyncFindingStatus;
  waiveNote: string | null;
  changedByUserId: string;
  changedAt: Date;
}

/** Each kind's own fix, offered while a finding of it is OPEN; a new kind names its own here. */
const KIND_ACTIONS: Readonly<Record<ProviderSyncFindingKind, readonly ProviderSyncFindingAction[]>> = {
  [ProviderSyncFindingKind.UNMAPPED_PARTICIPANT]: [ProviderSyncFindingAction.MAP_PARTICIPANT],
  [ProviderSyncFindingKind.WEBHOOK_SECRET_MISSING]: [],
  [ProviderSyncFindingKind.SEASON_MISSING]: [],
  [ProviderSyncFindingKind.PROVIDER_RATE_LIMITED]: [],
  [ProviderSyncFindingKind.NO_PROVIDER_PARTICIPANTS]: [],
  [ProviderSyncFindingKind.NO_PROVIDER_LIVE_SCORES]: [],
  [ProviderSyncFindingKind.GAMES_NOT_SYNCED]: [],
  [ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED]: [],
  [ProviderSyncFindingKind.PROVIDER_LEAGUE_UNKNOWN]: [],
  [ProviderSyncFindingKind.SLOT_NAME_UNMATCHED]: [ProviderSyncFindingAction.LINK_SLOT],
  [ProviderSyncFindingKind.SLOT_NAME_AMBIGUOUS]: [],
  [ProviderSyncFindingKind.SLOT_SEASON_COMPETITION_MISSING]: [],
  [ProviderSyncFindingKind.SLOT_OUTSIDE_SEASON]: [],
  [ProviderSyncFindingKind.GAMES_UNPLACED]: [],
  [ProviderSyncFindingKind.SLOT_DATES_NEEDED]: [],
  [ProviderSyncFindingKind.FIELD_HAS_NO_ORDER]: [],
  [ProviderSyncFindingKind.GAME_UNKNOWN]: [],
  [ProviderSyncFindingKind.GAME_ID_REISSUED]: [],
  [ProviderSyncFindingKind.GAME_MOVED]: [],
  [ProviderSyncFindingKind.TIEBREAKER_GAME_REPLACED]: [],
  [ProviderSyncFindingKind.FIELD_TEAM_WITHOUT_GAME]: [],
  [ProviderSyncFindingKind.SYNC_FAILED]: [],
  [ProviderSyncFindingKind.CONFERENCE_UNMAPPED]: [],
  [ProviderSyncFindingKind.DIVISION_UNMAPPED]: [],
  [ProviderSyncFindingKind.SEED_GROUP_UNMAPPED]: [],
  [ProviderSyncFindingKind.POSITION_UNMAPPED]: [],
  [ProviderSyncFindingKind.CONFERENCE_TEAMS_MISSING]: [],
  [ProviderSyncFindingKind.PROVIDER_PLAN_HAS_NO_STATS]: [],
  [ProviderSyncFindingKind.BOX_SCORE_PLAYER_NOT_IN_GAME]: [],
  [ProviderSyncFindingKind.GAME_OVERDUE]: [],
  [ProviderSyncFindingKind.FIELD_CONTEST_CANNOT_OPEN]: [],
  [ProviderSyncFindingKind.GAME_POSTPONED_NO_DATE]: [ProviderSyncFindingAction.COMPLETE_SLOT],
  [ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED]: [ProviderSyncFindingAction.RESETTLE],
  [ProviderSyncFindingKind.STATS_CHANGED_AFTER_SETTLEMENT]: [ProviderSyncFindingAction.RESETTLE],
  [ProviderSyncFindingKind.FINAL_BOX_SCORE_MISSING]: [],
  [ProviderSyncFindingKind.BRACKET_SEATS_EMPTY]: [],
  [ProviderSyncFindingKind.BRACKET_SEATS_UNREADABLE]: [],
  [ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING]: [ProviderSyncFindingAction.RERUN_RATINGS],
  [ProviderSyncFindingKind.GAME_PLACEMENT_CONFLICT]: [],
  [ProviderSyncFindingKind.THIRD_PLACE_SOURCE_MISMATCH]: [],
  [ProviderSyncFindingKind.GAME_MATCH_AMBIGUOUS]: [],
  [ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT]: [ProviderSyncFindingAction.RESETTLE],
  [ProviderSyncFindingKind.EVENT_ROUNDS_UNLISTED]: [],
  [ProviderSyncFindingKind.EVENT_ROUNDS_MISMATCH]: [],
  [ProviderSyncFindingKind.SLOT_HAS_NO_GAMES]: [],
  [ProviderSyncFindingKind.CHAMPION_UNDETERMINED]: [],
  [ProviderSyncFindingKind.CHAMPION_CHANGED]: [],
  [ProviderSyncFindingKind.EVENT_FORMAT_NOT_SCORED]: [],
  [ProviderSyncFindingKind.COVERED_EVENT_UNLISTED]: [],
  [ProviderSyncFindingKind.EVENT_NAME_MISSING]: [],
  [ProviderSyncFindingKind.ROSTER_TEAM_NOT_IN_SEASON]: [],
  [ProviderSyncFindingKind.PERIOD_SCORES_DISAGREE]: [],
  [ProviderSyncFindingKind.CUP_CHANGED_AFTER_CROWNING]: [],
  [ProviderSyncFindingKind.CUP_WAITING_ON_CONTEST]: [],
  [ProviderSyncFindingKind.FIRST_GAME_NOT_FOUND]: [],
  [ProviderSyncFindingKind.REMAP_MAPPING_MISSING]: [],
  [ProviderSyncFindingKind.REMAP_GAME_UNMATCHED]: [],
  [ProviderSyncFindingKind.REMAP_PLAYER_UNMATCHED]: [ProviderSyncFindingAction.MAP_PARTICIPANT],
  [ProviderSyncFindingKind.EVENT_START_FLAPPING]: [],
  [ProviderSyncFindingKind.CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST]: [],
  [ProviderSyncFindingKind.SWEEPSTAKES_CANNOT_DRAW]: [],
  [ProviderSyncFindingKind.CONTEST_NOT_LIVE_AT_SETTLE]: [],
  [ProviderSyncFindingKind.ROSTER_PLAYER_TEAMS_UNSTATED]: [],
  [ProviderSyncFindingKind.ROSTER_PLAYER_POSITION_UNSTATED]: [],
  [ProviderSyncFindingKind.SEASON_TEAMS_UNSOURCED]: [],
  // The root admin's kickoff for the finding's Game (#3497), offered only while that Game can be filled (`kickoffGameOfStartFinding`).
  [ProviderSyncFindingKind.START_TIME_MISSING]: [ProviderSyncFindingAction.ENTER_KICKOFF, ProviderSyncFindingAction.ENTER_SLOT_START],
  [ProviderSyncFindingKind.GAME_KICKOFF_MISSING]: [ProviderSyncFindingAction.ENTER_KICKOFF],
  [ProviderSyncFindingKind.GAME_NOT_STARTED_AT_KICKOFF]: [],
  [ProviderSyncFindingKind.SLOT_GAMES_NOT_PLACED_AT_START]: [],
  // The slot's own Complete move, the same move its slot line offers (setEventSlotStatus).
  [ProviderSyncFindingKind.SLOT_NOT_SETTLED]: [ProviderSyncFindingAction.COMPLETE_SLOT],
  [ProviderSyncFindingKind.NEXT_SEASON_MISSING]: [],
  [ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE]: [ProviderSyncFindingAction.REMOVE_OVERRIDE, ProviderSyncFindingAction.KEEP_OVERRIDE],
  [ProviderSyncFindingKind.ADMIN_FILL_REPLACED]: [ProviderSyncFindingAction.PUT_VALUE_BACK, ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL],
  [ProviderSyncFindingKind.PROVIDER_LOAD_OVERDUE]: [],
  [ProviderSyncFindingKind.EVENT_ROUND_NOT_SCORED]: [],
  // No action until the screen ticket (#3504) gives them one.
  [ProviderSyncFindingKind.SEASON_SCHEDULE_NOT_COMPLETE]: [],
  [ProviderSyncFindingKind.SLOT_NOT_PLAYED]: [],
  // The admin's move stands (a finished slot is final): it resolves when the feed stops listing an event there, or is waived.
  [ProviderSyncFindingKind.EVENT_LISTED_FOR_FINISHED_SLOT]: [],
  [ProviderSyncFindingKind.SERIES_GAMES_DO_NOT_FIT]: [],
  // The stored result stands (#3798, #3833): a later batch that writes it or agrees resolves it, or it
  // is waived. No correction is offered: a result whose winner played on is refused to the admin's entry too.
  [ProviderSyncFindingKind.FEED_RESULT_NOT_APPLIED]: [],
  // A week's poll is stored by the events sync (#2165): no root admin entry exists yet, so it is waited for or waived.
  [ProviderSyncFindingKind.POLL_MISSING]: [],
};

/**
 * The kinds about a root admin's override (#3281): each is closed only by its own actions, which
 * act on the override, so it is never resolved or waived by hand and never opened again. Either
 * side may be right, and the record of the admin's decision lives on the override.
 */
const OVERRIDE_FINDING_KINDS: readonly ProviderSyncFindingKind[] = [ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, ProviderSyncFindingKind.ADMIN_FILL_REPLACED];

/**
 * The kinds about a provider value none of a league's mapping rows names, of the definitions the
 * identity mapping action writes rows for (#3282). For a provider that names our own keys the
 * value is a definition's key or code, so the finding's own action is to write the missing rows.
 */
export const IDENTITY_MAPPED_VALUE_KINDS = [
  ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED,
  ProviderSyncFindingKind.CONFERENCE_UNMAPPED,
  ProviderSyncFindingKind.DIVISION_UNMAPPED,
  ProviderSyncFindingKind.SEED_GROUP_UNMAPPED,
  ProviderSyncFindingKind.POSITION_UNMAPPED,
] as const satisfies readonly ProviderSyncFindingKind[];

/** One of `IDENTITY_MAPPED_VALUE_KINDS`: the identity mapping action states the values it mapped for each. */
export type IdentityMappedValueKind = (typeof IDENTITY_MAPPED_VALUE_KINDS)[number];

/** Whether the kind is about a root admin's override, so only its own actions close it. */
function isOverrideFindingKind(kind: ProviderSyncFindingKind): boolean {
  return OVERRIDE_FINDING_KINDS.includes(kind);
}

/** A subject column that names one of our own rows (#2347), as opposed to what the feed sent. */
export type ProviderSyncFindingOwnSubject = 'participantId' | 'seasonSlotId' | 'cupId' | 'adminOverrideId' | 'sportLeagueCompetitionId' | 'sportLeagueSeasonId' | 'sportEventRoundMatchId';

const OWN_SUBJECT_COLUMNS = ['participantId', 'seasonSlotId', 'cupId', 'adminOverrideId', 'sportLeagueCompetitionId', 'sportLeagueSeasonId', 'sportEventRoundMatchId'] as const satisfies readonly ProviderSyncFindingOwnSubject[];

/**
 * Each kind's own-row subject columns (#2347): a kind about one of our rows names it here, and
 * every raise of the kind sets exactly these. A kind with none names our rows by no column, and
 * our ids never go into `providerValue`, which holds only what a feed sent.
 */
const KIND_OWN_SUBJECTS: Readonly<Record<ProviderSyncFindingKind, readonly ProviderSyncFindingOwnSubject[]>> = {
  [ProviderSyncFindingKind.UNMAPPED_PARTICIPANT]: [],
  [ProviderSyncFindingKind.WEBHOOK_SECRET_MISSING]: [],
  [ProviderSyncFindingKind.SEASON_MISSING]: [],
  [ProviderSyncFindingKind.PROVIDER_RATE_LIMITED]: [],
  [ProviderSyncFindingKind.NO_PROVIDER_PARTICIPANTS]: [],
  [ProviderSyncFindingKind.NO_PROVIDER_LIVE_SCORES]: [],
  [ProviderSyncFindingKind.GAMES_NOT_SYNCED]: [],
  [ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED]: [],
  [ProviderSyncFindingKind.PROVIDER_LEAGUE_UNKNOWN]: [],
  [ProviderSyncFindingKind.SLOT_NAME_UNMATCHED]: [],
  [ProviderSyncFindingKind.SLOT_NAME_AMBIGUOUS]: [],
  [ProviderSyncFindingKind.SLOT_SEASON_COMPETITION_MISSING]: [],
  [ProviderSyncFindingKind.SLOT_OUTSIDE_SEASON]: [],
  [ProviderSyncFindingKind.GAMES_UNPLACED]: [],
  [ProviderSyncFindingKind.SLOT_DATES_NEEDED]: ['seasonSlotId'],
  [ProviderSyncFindingKind.FIELD_HAS_NO_ORDER]: [],
  [ProviderSyncFindingKind.GAME_UNKNOWN]: [],
  [ProviderSyncFindingKind.GAME_ID_REISSUED]: [],
  [ProviderSyncFindingKind.GAME_MOVED]: [],
  [ProviderSyncFindingKind.TIEBREAKER_GAME_REPLACED]: ['seasonSlotId'],
  [ProviderSyncFindingKind.FIELD_TEAM_WITHOUT_GAME]: [],
  [ProviderSyncFindingKind.SYNC_FAILED]: [],
  [ProviderSyncFindingKind.CONFERENCE_UNMAPPED]: [],
  [ProviderSyncFindingKind.DIVISION_UNMAPPED]: [],
  // The competition whose seed load found the value (#3398): a value may be a group of each of two.
  [ProviderSyncFindingKind.SEED_GROUP_UNMAPPED]: ['sportLeagueCompetitionId'],
  [ProviderSyncFindingKind.POSITION_UNMAPPED]: [],
  [ProviderSyncFindingKind.CONFERENCE_TEAMS_MISSING]: ['seasonSlotId'],
  [ProviderSyncFindingKind.PROVIDER_PLAN_HAS_NO_STATS]: [],
  [ProviderSyncFindingKind.BOX_SCORE_PLAYER_NOT_IN_GAME]: [],
  [ProviderSyncFindingKind.GAME_OVERDUE]: [],
  [ProviderSyncFindingKind.FIELD_CONTEST_CANNOT_OPEN]: [],
  [ProviderSyncFindingKind.GAME_POSTPONED_NO_DATE]: [],
  [ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED]: ['seasonSlotId'],
  [ProviderSyncFindingKind.STATS_CHANGED_AFTER_SETTLEMENT]: ['seasonSlotId'],
  [ProviderSyncFindingKind.FINAL_BOX_SCORE_MISSING]: ['seasonSlotId'],
  [ProviderSyncFindingKind.BRACKET_SEATS_EMPTY]: [],
  [ProviderSyncFindingKind.BRACKET_SEATS_UNREADABLE]: [],
  [ProviderSyncFindingKind.PLAYER_RATING_HISTORY_MISSING]: ['participantId'],
  [ProviderSyncFindingKind.GAME_PLACEMENT_CONFLICT]: [],
  [ProviderSyncFindingKind.THIRD_PLACE_SOURCE_MISMATCH]: [],
  [ProviderSyncFindingKind.GAME_MATCH_AMBIGUOUS]: [],
  [ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT]: ['seasonSlotId'],
  // The feed's own id for the tournament, in providerValue: no row of ours exists yet.
  [ProviderSyncFindingKind.EVENT_ROUNDS_UNLISTED]: [],
  // Our event where one was made (sportEventId), else the feed's own id for it in providerValue.
  [ProviderSyncFindingKind.EVENT_ROUNDS_MISMATCH]: [],
  [ProviderSyncFindingKind.SLOT_HAS_NO_GAMES]: ['seasonSlotId'],
  [ProviderSyncFindingKind.CHAMPION_UNDETERMINED]: ['seasonSlotId'],
  [ProviderSyncFindingKind.CHAMPION_CHANGED]: ['seasonSlotId'],
  [ProviderSyncFindingKind.EVENT_FORMAT_NOT_SCORED]: [],
  [ProviderSyncFindingKind.COVERED_EVENT_UNLISTED]: [],
  [ProviderSyncFindingKind.EVENT_NAME_MISSING]: ['seasonSlotId'],
  [ProviderSyncFindingKind.ROSTER_TEAM_NOT_IN_SEASON]: ['participantId'],
  // The provider's game id, in providerValue.
  [ProviderSyncFindingKind.PERIOD_SCORES_DISAGREE]: [],
  [ProviderSyncFindingKind.CUP_CHANGED_AFTER_CROWNING]: ['seasonSlotId', 'cupId'],
  [ProviderSyncFindingKind.CUP_WAITING_ON_CONTEST]: ['cupId'],
  [ProviderSyncFindingKind.FIRST_GAME_NOT_FOUND]: ['seasonSlotId'],
  [ProviderSyncFindingKind.REMAP_MAPPING_MISSING]: [],
  [ProviderSyncFindingKind.REMAP_GAME_UNMATCHED]: [],
  [ProviderSyncFindingKind.REMAP_PLAYER_UNMATCHED]: [],
  [ProviderSyncFindingKind.EVENT_START_FLAPPING]: [],
  [ProviderSyncFindingKind.CHAMPIONSHIP_YEAR_WAITING_ON_CONTEST]: [],
  [ProviderSyncFindingKind.SWEEPSTAKES_CANNOT_DRAW]: [],
  [ProviderSyncFindingKind.CONTEST_NOT_LIVE_AT_SETTLE]: [],
  // The player's feed id, in providerValue: a player left off the roster may have no row of ours.
  [ProviderSyncFindingKind.ROSTER_PLAYER_TEAMS_UNSTATED]: [],
  [ProviderSyncFindingKind.ROSTER_PLAYER_POSITION_UNSTATED]: [],
  [ProviderSyncFindingKind.SEASON_TEAMS_UNSOURCED]: [],
  [ProviderSyncFindingKind.START_TIME_MISSING]: ['seasonSlotId'],
  // The provider's game id, in providerValue.
  [ProviderSyncFindingKind.GAME_KICKOFF_MISSING]: [],
  [ProviderSyncFindingKind.GAME_NOT_STARTED_AT_KICKOFF]: [],
  [ProviderSyncFindingKind.SLOT_GAMES_NOT_PLACED_AT_START]: ['seasonSlotId'],
  [ProviderSyncFindingKind.SLOT_NOT_SETTLED]: ['seasonSlotId'],
  [ProviderSyncFindingKind.NEXT_SEASON_MISSING]: [],
  [ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE]: ['adminOverrideId'],
  [ProviderSyncFindingKind.ADMIN_FILL_REPLACED]: ['adminOverrideId'],
  // The sync kind, in syncKind, as SYNC_FAILED names its own.
  [ProviderSyncFindingKind.PROVIDER_LOAD_OVERDUE]: [],
  // The Season slot whose rounds they are, beside the event.
  [ProviderSyncFindingKind.EVENT_ROUND_NOT_SCORED]: ['seasonSlotId'],
  // The Season whose schedule is unstated (#2644).
  [ProviderSyncFindingKind.SEASON_SCHEDULE_NOT_COMPLETE]: ['sportLeagueSeasonId'],
  [ProviderSyncFindingKind.SLOT_NOT_PLAYED]: ['seasonSlotId'],
  [ProviderSyncFindingKind.EVENT_LISTED_FOR_FINISHED_SLOT]: ['seasonSlotId'],
  // The series match whose Games do not fit it (#3656).
  [ProviderSyncFindingKind.SERIES_GAMES_DO_NOT_FIT]: ['sportEventRoundMatchId'],
  // The event, and the match where the refused final is one match's (KIND_OPTIONAL_OWN_SUBJECTS).
  [ProviderSyncFindingKind.FEED_RESULT_NOT_APPLIED]: [],
  // The week Season slot still waiting on its poll, beside its event.
  [ProviderSyncFindingKind.POLL_MISSING]: ['seasonSlotId'],
};

/**
 * The own-row columns a kind may name but need not (#2388): a box score line refused from its
 * Game names the team the feed's line gave, when that team is one of the league's, and none when
 * the feed names no team or one the league does not map.
 */
const KIND_OPTIONAL_OWN_SUBJECTS: Readonly<Partial<Record<ProviderSyncFindingKind, readonly ProviderSyncFindingOwnSubject[]>>> = {
  [ProviderSyncFindingKind.BOX_SCORE_PLAYER_NOT_IN_GAME]: ['participantId'],
  [ProviderSyncFindingKind.REMAP_MAPPING_MISSING]: ['participantId'],
  // A game a root admin confirmed on a slot names the slot, so they know where to confirm it again.
  [ProviderSyncFindingKind.REMAP_GAME_UNMATCHED]: ['seasonSlotId'],
  // A final the write refused names its match (#3833); a whole batch refused past the window names none (#3798).
  [ProviderSyncFindingKind.FEED_RESULT_NOT_APPLIED]: ['sportEventRoundMatchId'],
};

/**
 * Why a raise's own-row subject does not fit its kind, or null when it does: it leaves out a
 * column its kind declares, or sets one its kind does not.
 */
export function providerSyncFindingSubjectMismatch(raise: Pick<ProviderSyncFindingSubject, 'kind' | ProviderSyncFindingOwnSubject>): string | null {
  const declared = KIND_OWN_SUBJECTS[raise.kind];
  const optional = KIND_OPTIONAL_OWN_SUBJECTS[raise.kind] ?? [];
  for (const column of OWN_SUBJECT_COLUMNS) {
    const set = raise[column] !== undefined && raise[column] !== null;
    if (declared.includes(column) && !set) return `${raise.kind} names its ${column}, and the raise leaves it out`;
    if (!declared.includes(column) && !optional.includes(column) && set) return `${raise.kind} has no ${column}, and the raise sets one`;
  }
  return null;
}

/**
 * What an admin can do with a finding, in the dialog's order: an OPEN one can be fixed by its
 * kind's own action (an unmapped participant is mapped), resolved or waived; a resolved or
 * waived one can be opened again. An open one about a championship year that takes no change any
 * more (#4017) is only waived: its stored results are final, so nothing fixes it. The API sends
 * these; the web app only draws them.
 */
export function providerSyncFindingActions(finding: Pick<ProviderSyncFinding, 'kind' | 'status' | 'provider' | 'reason'>): ProviderSyncFindingAction[] {
  if (isOverrideFindingKind(finding.kind)) return finding.status === ProviderSyncFindingStatus.OPEN ? [...KIND_ACTIONS[finding.kind]] : [];
  if (finding.status !== ProviderSyncFindingStatus.OPEN) return [ProviderSyncFindingAction.REOPEN];
  if (finding.reason === ProviderSyncFindingReason.CHAMPIONSHIP_YEAR_CLOSED) return [ProviderSyncFindingAction.WAIVE];
  const identity = (IDENTITY_MAPPED_VALUE_KINDS as readonly ProviderSyncFindingKind[]).includes(finding.kind) && finding.provider?.namesOurKeys === true ? [ProviderSyncFindingAction.WRITE_IDENTITY_MAPPINGS] : [];
  return [...identity, ...KIND_ACTIONS[finding.kind], ProviderSyncFindingAction.RESOLVE, ProviderSyncFindingAction.WAIVE];
}

/**
 * The severities a root admin must act on (#3308): an ERROR or a WARNING. An INFO finding is
 * information only, something the sync left alone on purpose; Findings hides it behind "show"
 * and the Findings menu count leaves it out.
 */
export const ACTION_NEEDED_SYNC_FINDING_SEVERITIES = [
  ProviderSyncFindingSeverity.ERROR,
  ProviderSyncFindingSeverity.WARNING,
] as const satisfies readonly ProviderSyncFindingSeverity[];

/**
 * Whether a finding needs a root admin's action now (#3308): it is OPEN and of a severity in
 * `ACTION_NEEDED_SYNC_FINDING_SEVERITIES`. The API sends it on each finding and counts the same
 * findings for the Findings menu; the web app only reads it.
 */
export function providerSyncFindingNeedsAction(finding: Pick<ProviderSyncFinding, 'status' | 'severity'>): boolean {
  return finding.status === ProviderSyncFindingStatus.OPEN
    && (ACTION_NEEDED_SYNC_FINDING_SEVERITIES as readonly ProviderSyncFindingSeverity[]).includes(finding.severity);
}

/** The status actions a root admin takes on a finding's status route, and the status each sets. */
export const PROVIDER_SYNC_FINDING_STATUS_ACTIONS = {
  [ProviderSyncFindingAction.RESOLVE]: ProviderSyncFindingStatus.RESOLVED,
  [ProviderSyncFindingAction.WAIVE]: ProviderSyncFindingStatus.WAIVED,
  [ProviderSyncFindingAction.REOPEN]: ProviderSyncFindingStatus.OPEN,
} as const satisfies Partial<Record<ProviderSyncFindingAction, ProviderSyncFindingStatus>>;
export type ProviderSyncFindingStatusAction = keyof typeof PROVIDER_SYNC_FINDING_STATUS_ACTIONS;

/** How long a RESOLVED finding is kept after it was resolved. OPEN and WAIVED ones are kept for good. */
export const RESOLVED_SYNC_FINDING_RETENTION_DAYS = 90;

/**
 * The findings a root admin's Re-settle of their Season slot corrects (18.B, domain-model-concepts §4 *Not in the model*): a slot
 * changed after it completed, a box score or a result changed after settlement. A Re-settle
 * resolves every open one naming the slot that was last seen before it began.
 */
export const RESETTLE_FINDING_KINDS = [
  ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED,
  ProviderSyncFindingKind.STATS_CHANGED_AFTER_SETTLEMENT,
  ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT,
] as const satisfies readonly ProviderSyncFindingKind[];
