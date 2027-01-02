/** Domain types for contest setup: the events a contest can run on and their configuration. */

import type {
  TemplateCoverageMode,
  CompetitionFormat,
  LeaguePhase,
  MatchFormat,
  SlotKind,
  SportEventParticipantStatus,
  ParticipantType,
  ContestType,
  Sport,
  SportEventStatus,
  TiebreakerKind, ScoringFamily, EventWeekName, ProviderSyncKind, ProviderCode, ProviderSyncStart,
  StartPrecision, SeriesFormat,
} from '@poolmaster/contract';
import type { SportEventProviderMapping } from './providers';
import type { AutoReleaseCheck } from './sport-league-overview';
import type { ContestRules } from './contest-rules';
import type { ContestTypeDefinition } from './contest-type-definition';
import type { ContestScoring } from './contest-scoring';
import type { DomainEntity } from './types';
import type { SlotKindDefinition } from './slot-kind-definition';
import type { SlotPeriods } from './slot-periods';

/** The provider one sync kind of an event's sport league reads, by its code (#3288). */
export interface EventKindSyncProvider {
  syncKind: ProviderSyncKind;
  providerCode: ProviderCode;
  /** How that provider's syncs start (#3393): on the clock, or when a document of the kind is loaded. */
  syncStart: ProviderSyncStart;
}

export type SportEventReadinessStatus =
  | 'NOT_RELEASED'
  | 'PENDING_FIELD'
  | 'CONTEST_ELIGIBLE'
  | 'EVENT_STARTED';

export type SportEventReadinessReason =
  | 'EVENT_NOT_RELEASED'
  | 'FIELD_NOT_LOADED'
  | 'EVENT_STARTED';

/**
 * A real-world event a contest can be run on, as contests, picks and event screens read it: what it
 * is called, when it is played, its Season, and how its sport league plays and scores it. `DRAFT`
 * until an admin releases it (#431).
 *
 * Don't use for: how a provider feeds it, or its latest automatic release check
 * (`SportEventSyncDetail`); how many rounds it has (`SportEventWithRoundCount`).
 */
export interface SportEvent extends DomainEntity {
  /** Its sport league's sport, read through its Season (#2004, #2042); the event keeps no copy. */
  sport: Sport;
  /** That sport's stored URL segment, for the links and pictures that name the sport (#2042). */
  sportUrlSegment: string;
  /**
   * Its shown name as data (#2314, `eventNameOf`): its stored name, or for a week event, which
   * stores none, its league and week number in `weekName`. Exactly one is set; screens and emails
   * word it with `eventNameLabel`.
   */
  name: string | null;
  weekName: EventWeekName | null;
  venue?: string;
  location?: string;
  /**
   * How it is decided, as its provider's feed names it (#2430); absent where the feed names none,
   * when nothing is judged on it. Release holds an event whose format its provider does not score.
   */
  format?: CompetitionFormat;
  startDate: Date;
  /** Its end as stored; a day-only one (`endDatePrecision` DATE) is 00:00 UTC of its day, so read it as a time through `endsBy`. */
  endDate?: Date;
  /** How precise `endDate` is (#3570); present exactly when it is. */
  endDatePrecision?: StartPrecision;
  /**
   * When it is over by (`sportEventEndsBy`, #3570): a day-only end at the end of that day in its
   * sport league's time zone. Read with it, never stored; present exactly when `endDate` is.
   */
  endsBy?: Date;
  status: SportEventStatus;
  /** The slot definitions of the Season slots the event covers, in play order (#2004, #2010): where templates are offered. */
  slotDefinitions: SportEventSlotDefinition[];
  /** The Season the event is played in (#2003). */
  sportLeagueSeasonId: string;
  /**
   * The year its Season is named for (#2003): NFL 2025 for a Super Bowl played in February 2026.
   * Read through the Season, never stored on the event.
   */
  championshipYear: number;
  /** The event's sport league (#2010): stored, and its Season is the same league's (a composite key). */
  sportLeagueId: string;
  /** That sport league's name, read through the Season with the event, so nothing about an event reads the league again for it (#4198). */
  sportLeagueName: string;
  /**
   * Its sport league's participant type and scoring family (#2001), read through the
   * league. Read through `eventSportDefinition`.
   */
  participantType: ParticipantType;
  scoringFamily: ScoringFamily;
  /** False stops the lifecycle scheduler moving this event's status. */
  autoLifecycleEnabled: boolean;
}

/** An event with how many rounds it has: a standings email's "round 2 of 4", and an event's own page. */
export interface SportEventWithRoundCount extends SportEvent {
  /**
   * How many rounds the event has (#2008): the count of its Round rows, read with it and never
   * stored. A bracket has a round per slot, so its count is its FINAL slot's round. 0 before the
   * sync or a test event gives it any.
   */
  roundCount: number;
}

/**
 * How an event is fed (#3981): what a sync, a release check or a provider-id screen needs to know
 * of it. Whether each kind's sync can run now (`eventSyncKindsOf`, `eventTakesScores`), the provider
 * it reads and the event's id there (`eventFeedRef`), and what the release job last found.
 *
 * Don't use for: showing or scoring an event (`SportEvent`).
 */
export interface SportEventSyncDetail extends Pick<SportEvent, 'id' | 'sport' | 'sportLeagueId' | 'status' | 'startDate' | 'endDate' | 'endDatePrecision' | 'endsBy'> {
  /**
   * The provider ids the sync gave the event (#2004), one per provider, where the provider's id
   * names it; empty for a test event and for an event found by its Season slots (#2338). Read its
   * league's provider's with `eventFeedRef`.
   */
  providerMappings: SportEventProviderMapping[];
  /**
   * The provider whose sync keeps this event (domain-model-concepts §1 *The sync owns events*, #2338): its sport league's sync provider,
   * read through the league; absent for a test event and when no provider syncs the league. Read
   * through `isProviderSyncedEvent` and `eventFeedRef`.
   */
  syncProviderCode?: ProviderCode;
  /**
   * The provider each of its sport league's syncs reads (#3288), by sync kind: a sync of one kind
   * reads the event at its own kind's provider. Empty for a test event and when no provider syncs
   * the league. Read through `eventFeedRef`.
   */
  kindSyncProviders: readonly EventKindSyncProvider[];
  /** That provider's name (#1999), read with it; absent with it. */
  syncProviderName?: string;
  /**
   * How long after it completes the provider still corrects the event, in hours (#2357): its
   * league's provider league's `statCorrectionHours`, read with the provider; absent when no
   * provider syncs the league.
   */
  syncCorrectionHours?: number;
  /**
   * Whether a Game of it is not decided (`isMatchDecided`, #3786): a completed event that holds
   * one still takes its feed's scores past its correction window (`eventTakesScores`).
   */
  holdsUndecidedGame: boolean;
  /** Each slot's kind and match format: whether a draft takes the feed's scores (#3278). */
  slotDefinitions: ReadonlyArray<Pick<SportEventSlotDefinition, 'kindDefinition' | 'matchFormat'>>;
  /**
   * The latest automatic release check (#1847): when the release job last judged the event, and
   * whether it released or held it. Unset until the first check, and after a release by hand.
   */
  autoReleaseCheck?: AutoReleaseCheck;
}

/**
 * Join record linking a provider event to a normalized participant. The
 * Per-event participant state for a normalized event field. `ranking` is the
 * rank that applied at this event — copied from the latest provider ranking
 * snapshot during event hydration, then editable; odds and seed are
 * event-scoped values from the event detail feed.
 */
export interface SportEventParticipant extends DomainEntity {
  sportEventId: string;
  participantId: string;
  /** The row's place in the event: ACTIVE while it competes, or how it went out (#2184). */
  status: SportEventParticipantStatus;
  /** Rank that applied at this event: copied from the provider's ranking snapshot, then editable. */
  ranking?: number;
  /** Event-scoped implied odds-to-win snapshot (decimal). */
  oddsToWin?: number;
  /** Event-relative seed number (e.g., NCAA tournament seed). */
  seedNumber?: number;
}

/** Raw provider payload captured for a sport-event participant synchronization. */
export interface SportEventParticipantSourceData extends DomainEntity {
  sportEventParticipantId: string;
  providerId: string;
  externalId: string;
  rawPayload: Record<string, unknown>;
  normalizedData: Record<string, unknown>;
  receivedAt: Date;
}

/** Commissioner-managed contest configuration persisted alongside the contest. */
export interface ContestConfiguration extends DomainEntity {
  contestId: string;
  /** The template the contest was made from (#2014): every contest has one. */
  templateId: string;
  /**
   * What the contest covers (#2971), its template's: a contest covering a whole Season keeps its
   * roster picks as Season teams (`rosterPickPoolOf`, #3075). Read with the configuration, so a
   * roster room learns it with no statement of its own.
   */
  coverageMode: TemplateCoverageMode;
  /**
   * The contest's rules (#93, #2120), its own row copied from its template's (or the
   * commissioner's choice) at creation; its `contestType` matches the contest's.
   */
  rules: ContestRules;
  minimumEntries?: number;
  maxEntriesPerSquad?: number | null;
  totalPrizePoolAmount?: number | null;
  /** How the contest scores (#2018), copied from its template at creation; its settings change while Set up. */
  scoring: ContestScoring;
  /** The contest's tiebreaker (#368, #2018), copied from its template at creation; null when it has none. */
  tiebreaker: ContestTiebreaker | null;
}

/**
 * What a roster contest's picks are checked, dealt and counted by (#3987): its rules, and whether
 * it covers a whole Season, which says the table its picks are in (`rosterPickPoolOf`). A pick
 * change, a draw and the entry reminders read it.
 * Don't use for: a room or receipt that also shows the tiebreaker (`ContestPickSetup`), or what a
 * pick is worth (`ContestRosterScoring`).
 */
export type ContestRosterRules = Pick<ContestConfiguration, 'rules' | 'coverageMode'>;

/**
 * What a roster contest's room and its entry receipts show (#3987): the rules and coverage mode
 * its picks are taken by, and the tiebreaker its entries guess.
 * Don't use for: checking, dealing or counting picks, which no tiebreaker decides
 * (`ContestRosterRules`), or what a pick is worth (`ContestRosterScoring`).
 */
export type ContestPickSetup = Pick<ContestConfiguration, 'rules' | 'coverageMode' | 'tiebreaker'>;

/**
 * What a game pick contest's week is checked complete by (#3989): its rules, and the tiebreaker its
 * entries guess. A week a voided pick may send back to draft reads it.
 * Don't use for: a pick screen or a board, which also score the picks (`ContestScoringSetup`), or a
 * roster contest's room (`ContestPickSetup`).
 */
export type ContestGamePickRules = Pick<ContestConfiguration, 'rules' | 'tiebreaker'>;

/**
 * What a pick'em's game picks are taken, scored and ranked by (#3987): its rules (mode and ranked
 * slate), its scoring and its tiebreaker. A game pick week, the pick'em boards and their
 * settlement read it.
 * Don't use for: a roster board (`ContestRosterScoring`), or a bracket's, which has no rules of
 * its own to read (`ContestBracketScoring`).
 */
export type ContestScoringSetup = Pick<ContestConfiguration, 'rules' | 'scoring' | 'tiebreaker'>;

/**
 * What a roster contest's picks are scored and ranked by (#3987): its scoring and tiebreaker, the
 * rules that say how many picks count, and whether it covers a whole Season (which table the picks
 * scored are in). The roster board and roster settlement read it.
 * Don't use for: taking roster picks, which scores nothing (`ContestRosterRules`), or game picks
 * (`ContestScoringSetup`).
 */
export type ContestRosterScoring = Pick<ContestConfiguration, 'rules' | 'coverageMode' | 'scoring' | 'tiebreaker'>;

/**
 * What a bracket contest's picks are scored and ranked by (#3987): its points per round and its
 * tiebreaker. The bracket board and bracket settlement read it.
 * Don't use for: any other contest type's board, whose rules decide what counts
 * (`ContestRosterScoring`, `ContestScoringSetup`).
 */
export type ContestBracketScoring = Pick<ContestConfiguration, 'scoring' | 'tiebreaker'>;

/**
 * What an email's summary of a contest words (#3987): its rules, with the scoring the rules
 * sentence tells, and its entries per member.
 * Don't use for: ranking or settling (each board has its own scoring type above), or the check before an entry is made.
 */
export type ContestSummarySettings = Pick<Required<ContestConfiguration>, 'rules' | 'scoring' | 'maxEntriesPerSquad'>;

/**
 * A contest's or template's tiebreaker (#368, #2018): what an entry guesses, and the lowest and
 * highest guess taken. Entries tied on score in a slot are ordered by the guess closest to the
 * actual value. The range is the league's, seeded on its templates.
 */
export interface ContestTiebreaker {
  kind: TiebreakerKind;
  min: number;
  max: number;
}

/**
 * What a contest configuration is written from: everything but its ids and times, and its
 * coverage, which is its template's. Its tiebreaker is written once, at creation, as a copy of the template's; its scoring at creation
 * and, while Set up, replaced whole.
 */
export type ContestConfigurationWrite = Omit<ContestConfiguration, 'id' | 'createdAt' | 'updatedAt' | 'tiebreaker' | 'coverageMode'>;

/** Seeded reusable contest template selected during commissioner create flow. */
export interface ContestConfigTemplate extends DomainEntity {
  /**
   * The sport league whose events this template is offered for. Every template belongs to one
   * (#1825); two leagues offering the same setup each have their own copy.
   */
  sportLeagueId: string;
  /** How a contest made from the template covers its slot definitions (#2010). */
  coverageMode: TemplateCoverageMode;
  /** The slot definitions the template covers, in play order: where it is offered (#2010). */
  slots: ContestTemplateSlot[];
  /** How an entry in a contest created from this template picks; its contest format follows (#2051). */
  contestType: ContestType;
  /**
   * What its contest type is (#4419): the type's definition, attached by the adapter that builds
   * the template and never stored (the row holds `contestType`).
   */
  typeDefinition: ContestTypeDefinition;
  templateKey: string;
  name: string;
  description: string;
  sortOrder: number;
  isDefault: boolean;
  active: boolean;
  /** The rules a contest made from the template starts with, which it copies (#2120). */
  rules: ContestRules;
  /** The entries per team a contest made from it allows (#2120); null for no limit. */
  maxEntriesPerSquad: number | null;
  /** How a contest made from the template scores, which it copies (#2018). */
  scoring: ContestScoring;
  /** The tiebreaker a contest made from the template copies (#2018); null when it has none. */
  tiebreaker: ContestTiebreaker | null;
}

/**
 * A template as its offerings read it (#3955): everything but the rules a contest made from it
 * copies, which no offering reads. What a read answers when it is for offerings and nothing else.
 */
export type OfferedTemplate = Omit<ContestConfigTemplate, 'rules'>;

/**
 * A template as Create contest's choices on an event read it (#3977): everything but the slot
 * definitions it covers, which the read filters on and Set up never shows.
 */
export type TemplateChoice = Omit<ContestConfigTemplate, 'slots'>;

/** A slot definition one of an event's Season slots plays (#2010): its id and kind. */
export interface SportEventSlotDefinition {
  id: string;
  slotKind: SlotKind;
  /** What the slot's kind is, attached by the adapter (#4515). */
  kindDefinition: SlotKindDefinition;
  /** Whether the slot's games can finish level (#2043); where not, a shoot-out may decide one (#2046). */
  canEndTied: boolean;
  /** What its games are played in (#2047): four quarters, eighteen holes; null for a race or tennis match. */
  periods: SlotPeriods | null;
  /** Two sides meeting, or a whole field ranked (#2043): whether the event plays matches is read from it (`eventPlaysMatches`). */
  matchFormat: MatchFormat;
}

/** One slot definition a contest template covers (#2010), with the facts screens and checks read. */
export interface ContestTemplateSlot {
  /** The slot definition's id. */
  id: string;
  /** Its code in the league (WEEK_14, FINAL, MASTERS); nothing parses it. */
  key: string;
  /** The league's proper name for it, or null for the word for its kind. */
  name: string | null;
  slotKind: SlotKind;
  weekNumber: number | null;
  /** The competition it is in (#2153); a template's slots all sit in one. */
  sportLeagueCompetitionId: string;
  /** That competition's code (REGULAR, CFP); nothing parses it. */
  competitionCode: string;
  /** That competition's place in its phase, and the phase's kind: where the slot sits in play order. */
  competitionOrderIndex: number;
  phase: LeaguePhase;
  matchFormat: MatchFormat;
  /** How a match of the slot is won, and whether one game of it can finish level (`canMatchEndTied`). */
  seriesFormat: SeriesFormat;
  canEndTied: boolean;
  /** What a game of the slot is played in (#2047); null for a game kept by no period. */
  periods: SlotPeriods | null;
}


/** The highest place in its create-flow group a contest template can be sorted to. */
export const CONTEST_TEMPLATE_SORT_ORDER_MAX = 1000;
