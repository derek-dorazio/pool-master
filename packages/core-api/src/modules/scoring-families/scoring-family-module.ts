/**
 * What a scoring family does that differs between families (#606). A sport's definition names
 * its family, and a sport league may name another (#934); everything here is reached through the
 * event's sport league definition, never by comparing sports
 * (`rules/architecture-rules.md` §4 *Sport extension*).
 *
 * The shape was checked against the three families planned; all three are registered:
 * - **Stroke play** (golf): strokes per round, a to-par total, an unplayed round scored at the contest's `unplayedRoundToPar` setting.
 * - **Finish position** (racing): one finishing place per race (or per stage), scored from the
 *   contest's points table; a non-finisher scores the table's "did not finish" value.
 * - **Head to head** (basketball's bracket, #698): points per match won, by the round's value
 *   plus a seed upset bonus (#699). It reads the event's matches (who beat whom), handed to it
 *   with the event (`scoresFromMatches`).
 *
 * Each method is here because golf already does it and a second family does it differently.
 */
import type { PlayedSessionsReads } from '../sport-catalog/played-sessions-reader';
import type { EventDerivations } from '../events/event-derivations';
import type { FastifyBaseLogger } from 'fastify';
import type { DomainEvents } from '../domain-events';
import type { CompetitionFieldSource, ContestRoundCoverage, ContestScoringSettings, SportEvent, SportEventRoundMatchStructure, ProviderCode } from '@poolmaster/shared/domain';
import type { LiveScoreResult } from '@poolmaster/shared/dto';
import type { ParticipantScore, ParticipantScoreDetail } from '../contests/contest-leaderboard-calculator';
import type { LiveScorePersistenceResult } from '../ingestion/core/score-publisher';
import type { UnreadScores } from '../ingestion/core/usable-live-scores';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import type {
  ContestRepository,
  FieldGameRepository,
  ScoringFamilyDefinitionReader,
  SportLeagueParticipantProviderMappingRepository,
  SlotStatusRepository,
  SportEventParticipantRepository,
  SportEventRepository,
  SportEventRoundMatchGameRepository,
  SportEventRoundMatchRepository,
  SportEventRoundRepository,
  AdminOverrideRepository,
  FieldRound,
  ScoringFieldRow,
  SlotKindDefinitionReader,
} from '@poolmaster/shared/db';

/** What picks an event's scoring family off it: its sport, and its sport league's family when not the sport's (#934). */
export type ScoringFamilyEvent = Pick<SportEvent, 'sport' | 'scoringFamily'>;

/** What scoring a field reads off its event, before its rounds are read for it. */
export type FieldScoringEventRead = ScoringFamilyEvent & Pick<SportEvent, 'status' | 'slotDefinitions'>;

/** One of the event's rounds as scoring reads it: its number, and whether the feed called it off (#3359). */
export type FieldScoringRound = Pick<FieldRound, 'roundNumber' | 'calledOff'>;

/**
 * What scoring a field reads off its event: with its rounds (#3523), each saying whether the feed
 * called it off (#3359), and its matches, each read for scoring alone
 * (`FieldGameRepository.findFieldRounds`, `loadScoredMatches`), so no other event read pays for
 * them. Only `scoreContestField` builds one from a read event.
 */
export type FieldScoringEvent = FieldScoringEventRead & {
  /** The event's Round rows, by round number; none for an event that plays no FIELD round. */
  rounds: readonly FieldScoringRound[];
  /** The event's head-to-head matches, every one of them, with who won each and no score (#4052); none for a family that does not score from them. */
  matches: readonly SportEventRoundMatchStructure[];
};

/** What explaining some of a field's rows reads of the rest of the field (#4096). */
export interface WholeFieldFacts {
  /** The highest round any row of the field has a score in; 0 before the first. */
  highestStartedRound: number;
  /** Every row's seed as the upset bonus reads it (`knockoutSeeds`); empty for a family that does not score from matches. */
  seedById: ReadonlyMap<string, number | null>;
}

/** The ports a family's live-score writer reads and writes, as the composition root names them (#3004). */
export interface LiveScoreWritePorts {
  /** What each scoring family is (#4420), which the family's result service checks an event by. */
  readonly scoringFamilyDefinitions: ScoringFamilyDefinitionReader;
  readonly adminOverrides: Pick<AdminOverrideRepository, 'standingOverridesToWrite'>;
  readonly contests: Pick<ContestRepository, 'findSquaresOnGames'>;
  readonly fieldGames: Pick<FieldGameRepository, 'applyResults' | 'findResults' | 'findRoundGame' | 'findRoundGameById' | 'findRoundGamesByIds' | 'findSideResults' | 'findStandings' | 'findStandingsOfRows' | 'hasFeedFinal' | 'hasUndecidedRounds'>;
  readonly participantProviderMappings: Pick<SportLeagueParticipantProviderMappingRepository, 'findByExternalIdsOnEvent'>;
  readonly slotKindDefinitions: SlotKindDefinitionReader;
  readonly slotStatuses: Pick<SlotStatusRepository, 'findSlots'>;
  readonly sportEventParticipants: Pick<SportEventParticipantRepository, 'findById' | 'findByIds' | 'findBySportEvent'>;
  readonly sportEventRoundMatchGames: Pick<SportEventRoundMatchGameRepository, 'applySync' | 'findBySportEvent' | 'findGameIdsByProviderExternalIds' | 'findGamesHeldElsewhere'>;
  readonly sportEventRoundMatches: Pick<SportEventRoundMatchRepository, 'applyResults' | 'applyStatuses' | 'findMatchResults' | 'findResultsByGameIds' | 'findResultsBySportEvent' | 'findResultsInRound' | 'saveGamePeriodScores'>;
  readonly sportEventRounds: Pick<SportEventRoundRepository, 'findByNumber' | 'findBySportEvent' | 'findIdByNumber'>;
  readonly sportEvents: Pick<SportEventRepository, 'findBracketSyncTarget' | 'findLiveScoreTarget' | 'findRowById' | 'findScoringFamily' | 'findSport' | 'lockForWrite'>;
  /** The session types a race's slot runs, which its results are worked out by. */
  readonly playedSessions: PlayedSessionsReads;
}

export interface LiveScoreWriteDeps {
  ports: LiveScoreWritePorts;
  providerCode: ProviderCode;
  /** What follows the changes a write makes (#1946): the app's one map. */
  domainEvents: Pick<DomainEvents, 'collect' | 'collectAll' | 'collectResults'>;
  /**
   * Where a write raises what a root admin must look at: a result corrected after its slot
   * completed (18.B).
   */
  findings: Pick<ProviderSyncFindingService, 'raise'>;
  /**
   * The event's derived facts (#3111): the score publisher runs them once after a family's write.
   * The family's writers take them only to build their result services, and run none themselves.
   */
  derivations: Pick<EventDerivations, 'afterWrite' | 'afterResults'>;
  logger?: FastifyBaseLogger;
}

/** The in-progress event a provider's live scores are written to. */
export interface LiveScoreTargetEvent {
  id: string;
  /**
   * Where its competition's field comes from (10h.2d). A seats-fed competition's feed marks no
   * game as its own, so a game links to a match only if it kicks off after both sides were set.
   */
  fieldSource: CompetitionFieldSource;
}

/** A live-score result category, the discriminant of a provider's `LiveScoreResult`. */
export type LiveScoreCategory = LiveScoreResult['category'];

/**
 * The one live-score category a family accepts, with the writer for it. One arm per category,
 * so a writer is typed by the result it is handed.
 */
export type LiveScoreWriter = {
  [Category in LiveScoreCategory]: {
    category: Category;
    /**
     * Writes a provider's live-score batch into the family's result rows. `unread` names
     * the rows of the batch that could not be read (#4494): they are not in `result`, and the writer
     * never reads their absence as the feed having nothing to say of them.
     */
    persist(
      deps: LiveScoreWriteDeps,
      event: LiveScoreTargetEvent,
      result: Extract<LiveScoreResult, { category: Category }>,
      unread: UnreadScores[Category],
    ): Promise<LiveScorePersistenceResult>;
    /**
     * How many of a batch's results differ from the stored ones, for a batch the publisher refuses
     * (an event past its correction window, every Game of it decided, #3798): by the same comparison
     * the family's writer decides a change by, so the two never disagree on what a change is. It
     * writes nothing. A family's results are its sides' finals and periods of play, its rounds, or
     * its finishing places.
     */
    differsFromStored(
      deps: LiveScoreWriteDeps,
      event: LiveScoreTargetEvent,
      result: Extract<LiveScoreResult, { category: Category }>,
    ): Promise<number>;
  };
}[LiveScoreCategory];

export interface ScoringFamilyModule {

  /**
   * Whether `scoreField` scores from the event's head-to-head matches (`FieldScoringEvent.matches`).
   * A family that does not is never read them. Read in one place, `loadScoredMatches`.
   *
   * Don't use for: whether an event plays head to head (use its slots' `matchFormat`).
   */
  scoresFromMatches: boolean;

  /**
   * Each field row's score in one contest, or null while it is unscored, under that contest's
   * scoring definition and settings (racing's points table is a contest setting; stroke play
   * has none), counting only the rounds the contest covers (`coverage`, #2014). The family's own rule for a missing result (golf's unplayed round at the contest's `unplayedRoundToPar`, racing's
   * "did not finish" value) is applied here, and nowhere else.
   */
  scoreField(
    field: readonly ScoringFieldRow[],
    event: FieldScoringEvent,
    scoring: ContestScoringSettings,
    coverage: ContestRoundCoverage,
  ): ParticipantScore[];

  /**
   * How each of these rows' scores came about, in their order, by the same rules as `scoreField`:
   * what an entry's settled picks show beside the scores its settlement saved (#4096). `rows` are
   * some of the field, and `wholeField` what the rules read of the rest.
   *
   * Don't use for: a score, which needs the whole field (`scoreField`) or was saved by a settlement.
   */
  detailOfRows(
    rows: readonly ScoringFieldRow[],
    wholeField: WholeFieldFacts,
    event: FieldScoringEvent,
    scoring: ContestScoringSettings,
    coverage: ContestRoundCoverage,
  ): ParticipantScoreDetail[];

  /**
   * The live-score category the family accepts and how it writes one, or null when it takes
   * no live scores (its results are entered by an admin). The score publisher skips a batch of
   * any other category.
   */
  liveScores: LiveScoreWriter | null;
}
