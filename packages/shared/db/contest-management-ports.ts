import type {
  BackgroundJobRequest,
  ContestConfigTemplate,
  OfferedTemplate,
  TemplateChoice,
  ContestConfiguration,
  ContestConfigurationWrite,
  ContestBracketScoring,
  ContestGamePickRules,
  ContestPickSetup,
  ContestRosterRules,
  ContestRosterScoring,
  ContestRules,
  ContestScoringSetup,
  ContestSummarySettings,
  ContestTiebreaker,
  ContestEntryPick,
  ContestEntryStatus,
  ContestEntryStatusMove,
  ContestTemplateSlot,
  ContestType,
  ScoringDefinition,
  SportEventParticipantStatus,
  SettledPickResult,
  SettledRosterPick,
  SettledSurvivorWeekOutcome,
  Sport,
  SurvivorWeekCause,
} from '../domain';
import { TemplateCoverageMode } from '../domain';

/**
 * One active contest setup as the contest types pages show it (#3977): its own texts and format,
 * with the switched-on sport league it belongs to and that league's sport, as their links name them.
 * No slots, rules or scoring: no catalog shows them.
 */
export interface ContestCatalogEntry {
  id: string;
  templateKey: string;
  name: string;
  description: string;
  contestType: ContestType;
  sportLeagueId: string;
  sportLeagueName: string;
  sportLeagueUrlSegment: string;
  sport: Sport;
  sportUrlSegment: string;
}

/** What Edit contest changes on a configuration. */
export type ContestConfigurationEdit = Pick<ContestConfigurationWrite, 'rules' | 'maxEntriesPerSquad'>
  & Partial<Pick<ContestConfigurationWrite, 'scoring'>>
  & { contestName?: string };

/** How many entries one team may have in a contest; null is no limit. */
export type ContestEntryLimit = Pick<Required<ContestConfiguration>, 'maxEntriesPerSquad'>;

/**
 * A contest's configuration, read by the part each caller works from (#3987): no read here serves
 * two questions, and only the edit page's answers the whole.
 */
export interface ContestConfigurationRepository {
  /**
   * The contest's rules, and nothing else of its configuration: when its picks close, a survivor's
   * lives, a squares grid's box limit. Null when it has no configuration.
   * Don't use for: a roster pick, which also needs the table the picks are in
   * (`findRosterRulesByContest`), a board or settlement that scores (the scoring reads below), or
   * the commissioner's edit page (`findForEditByContest`).
   */
  findRulesByContest(contestId: string): Promise<ContestRules | null>;
  /**
   * Several contests' rules in one read, by contest id, for a job or list that works out when each
   * one's picks close, for survivor boards built side by side, and for which slots of a contest or
   * several still take picks (`slotsTakingPicks`); a contest with no configuration is left out.
   * Don't use for: one contest, whose read a request remembers (`findRulesByContest`), unless one
   * function answers for one and for several.
   */
  findRulesByContests(contestIds: readonly string[]): Promise<Map<string, ContestRules>>;
  /**
   * What a roster contest's picks are checked, dealt and counted by (`ContestRosterRules`): for a
   * pick change, a draw, and the reminders of entries still to pick. Null when it has no
   * configuration.
   * Don't use for: a room or receipt that shows the tiebreaker (`findPickSetupByContest`), or what
   * a pick is worth (`findRosterScoringByContest`).
   */
  findRosterRulesByContest(contestId: string): Promise<ContestRosterRules | null>;
  /**
   * What a roster contest's room and its entry receipts show (`ContestPickSetup`), the tiebreaker
   * with the rules. Null when it has no configuration.
   * Don't use for: a pick change, a draw or a reminder, which read no tiebreaker
   * (`findRosterRulesByContest`).
   */
  findPickSetupByContest(contestId: string): Promise<ContestPickSetup | null>;
  /**
   * What a game pick contest's week is checked complete by (`ContestGamePickRules`), the rules and
   * the tiebreaker: for a week a voided pick may send back to draft (#3989). Null when it has no
   * configuration.
   * Don't use for: a pick screen or a board, which also score the picks
   * (`findScoringSetupByContest`), or a roster contest's room (`findPickSetupByContest`).
   */
  findGamePickRulesByContest(contestId: string): Promise<ContestGamePickRules | null>;
  /**
   * What a pick'em's game picks are taken, scored and ranked by (`ContestScoringSetup`): for a
   * pick'em board, its settlement, and a game pick week as its screen shows it. Null when it has
   * no configuration.
   * Don't use for: a week no screen shows (`findGamePickRulesByContest`), a roster board
   * (`findRosterScoringByContest`), a bracket's (`findBracketScoringByContest`), or an email's summary (`findSummarySettingsByContest`).
   */
  findScoringSetupByContest(contestId: string): Promise<ContestScoringSetup | null>;
  /**
   * Several contests' scoring setups in one read, by contest id, for pick'em boards built side by
   * side (a cup's); a contest with no configuration is left out.
   * Don't use for: one contest's board (`findScoringSetupByContest`).
   */
  findScoringSetupByContests(contestIds: readonly string[]): Promise<Map<string, ContestScoringSetup>>;
  /**
   * What a roster contest's picks are scored and ranked by (`ContestRosterScoring`): for its board
   * and its settlement. Null when it has no configuration.
   * Don't use for: taking a pick (`findRosterRulesByContest`), or a game pick contest's board
   * (`findScoringSetupByContest`, `findBracketScoringByContest`).
   */
  findRosterScoringByContest(contestId: string): Promise<ContestRosterScoring | null>;
  /**
   * Several contests' roster scoring in one read, by contest id, for roster boards built side by
   * side (a cup's); a contest with no configuration is left out.
   * Don't use for: one contest's board (`findRosterScoringByContest`).
   */
  findRosterScoringByContests(contestIds: readonly string[]): Promise<Map<string, ContestRosterScoring>>;
  /**
   * What a bracket contest's picks are scored and ranked by (`ContestBracketScoring`), with none of
   * its rules: for its board and its settlement. Null when it has no configuration.
   * Don't use for: a pick'em's or roster contest's board (`findScoringSetupByContest`,
   * `findRosterScoringByContest`).
   */
  findBracketScoringByContest(contestId: string): Promise<ContestBracketScoring | null>;
  /**
   * Several contests' bracket scoring in one read, by contest id, for bracket boards built side by
   * side (a cup's); a contest with no configuration is left out.
   * Don't use for: one contest's board (`findBracketScoringByContest`).
   */
  findBracketScoringByContests(contestIds: readonly string[]): Promise<Map<string, ContestBracketScoring>>;
  /**
   * Which scoring definition the contest scores by, and none of its settings: for the final results
   * email, which writes saved totals in that definition's format. Null when it has no configuration.
   * Don't use for: scoring or ranking anything (the scoring reads above).
   */
  findScoringDefinitionByContest(contestId: string): Promise<ScoringDefinition | null>;
  /**
   * The tiebreaker the contest's entries guess, with its lowest and highest guess: for checking one
   * entry's guess. Null when the contest has none.
   * Don't use for: several contests (`findTiebreakersByContests`), ranking by the guesses (a board's scoring read), or a room that shows the
   * tiebreaker beside the picks (`findPickSetupByContest`).
   */
  findTiebreakerByContest(contestId: string): Promise<ContestTiebreaker | null>;
  /**
   * The tiebreaker of each of the contests, by contest id, in one read; a contest with none, and one
   * with no configuration, is left out. For whether a ranked pick'em's week still takes a guess once
   * its slate has locked (`slotsTakingPicks`).
   * Don't use for: checking one entry's guess (`findTiebreakerByContest`), or ranking by the guesses
   * (a board's scoring read).
   */
  findTiebreakersByContests(contestIds: readonly string[]): Promise<Map<string, ContestTiebreaker>>;
  /**
   * How many entries one team may have in the contest, null for no limit: for the check before an
   * entry is made. The answer itself is null when the contest has no configuration.
   * Don't use for: how many entries the whole contest takes, which its league's plan and expansion
   * decide (`ContestService.findEntryCaps`), or an email that words the limit beside the rules
   * (`findSummarySettingsByContest`).
   */
  findEntryLimitByContest(contestId: string): Promise<ContestEntryLimit | null>;
  /**
   * Several contests' entry limits in one read, by contest id, for a list that says where the
   * viewer can still enter; a contest with no configuration is left out.
   * Don't use for: one contest's check (`findEntryLimitByContest`).
   */
  findEntryLimitsByContests(contestIds: readonly string[]): Promise<Map<string, ContestEntryLimit>>;
  /**
   * What an email's summary of the contest words, its rules with their scoring and its entries per
   * member (`ContestSummarySettings`): for `summarizeContest`, in the opened, reminder and expanded
   * emails. Null when the contest has no configuration.
   * Don't use for: a rule, a check or a board. The rules, each board's scoring and the entry limit
   * have their own reads.
   */
  findSummarySettingsByContest(contestId: string): Promise<ContestSummarySettings | null>;
  /**
   * The contest's whole configuration with its template id and coverage mode: for the
   * commissioner's edit page and a check or write of the contest's coverage, such as the starts
   * Change event lists (#3960). Null when there is none.
   * Don't use for: reading a part. Each part a caller works from has its own read above.
   */
  findForEditByContest(contestId: string): Promise<ContestConfiguration | null>;
  /**
   * Edit contest's one write (#2626): the rules and entry limit as sent; a `scoring` replaces the
   * contest's scoring settings in the same transaction (#2018), and a `contestName` renames its
   * contest in it too.
   */
  editSettings(id: string, edit: ContestConfigurationEdit): Promise<ContestConfiguration>;
}

export interface ContestConfigTemplateRepository {
  /**
   * How many contest setups the sport league has. One count.
   * Called by: `SportLeagueService.deleteSportLeague`, which refuses while there is any.
   * Don't use for: what they offer (`findOfferedContestTypes`).
   */
  countOfSportLeague(sportLeagueId: string): Promise<number>;
  /**
   * One contest setup (template) with its settings, for creating a contest from it, an event page's
   * offer of it (`offeringAtSlot`), checking a configuration's edit, opening or coverage change
   * against it, and the root admin's template edit.
   * Don't use for: what a sport league or league offers (`findOfferedContestTypes`, `findActiveOfLeagues`), or the contest types pages (`findCatalogEntries`).
   */
  findById(id: string): Promise<ContestConfigTemplate | null>;
  /**
   * The contest setups with these ids, each with its settings, in no particular order: the setups
   * an event page's offers start as. An unknown id is left out; none for no ids. One read, however many.
   * Called by: `EventPageReader.findOffers`.
   * Don't use for: one setup (`findById`), or what a league offers (`findActiveOfLeagues`).
   */
  findByIds(ids: readonly string[]): Promise<ContestConfigTemplate[]>;
  /**
   * The contest types each sport league offers (#2020): those of its active templates, in the
   * league's own order (each type where its first template sits: defaults first, then by sort
   * order, then name), the order its templates are listed in (#3140). A league with no
   * active template has no entry. One read, however many leagues.
   */
  findOfferedContestTypes(sportLeagueIds: readonly string[]): Promise<Map<string, ContestType[]>>;
  /**
   * Which of these slot definitions of the sport league an active template lists: the slots worth an event of their own,
   * since a contest can cover them (#2005). One read. Called by: `SyncSlotsReader`.
   * Don't use for: the templates that list them (`findActiveCoveringSlotDefinitions`).
   */
  findListedSlotDefinitionIds(sportLeagueId: string, slotDefinitionIds: readonly string[]): Promise<ReadonlySet<string>>;
  /**
   * Whether the sport league offers a contest picking players: an active template of one, so its box
   * scores are worth syncing (`syncKindsOffered`, #3288). One read.
   * Called by: `SportLeagueService.selectSyncProviders`.
   * Don't use for: which contest types it offers (`findOfferedContestTypes`).
   */
  offersPlayerPicks(sportLeagueId: string): Promise<boolean>;
  /*
   * The template reads below are one per question a caller asks (#2984); each lists in the same
   * order, the catalog's (#3140): the platform's sport league order (sport, league place, league
   * name), then each league's defaults first, then sort order, name and key. None forks its where.
   */
  /**
   * One sport league's own templates, switched on or off: the root admin League page.
   * Don't use for: what a league can offer, which lists only active templates
   * (`findActiveOfLeagues`).
   */
  findOfLeague(sportLeagueId: string): Promise<ContestConfigTemplate[]>;
  /**
   * The contest types pages' entries (#3977): every active setup of every switched-on sport league,
   * in the catalog order, with only what a catalog shows (`ContestCatalogEntry`). One read.
   * Called by: `ContestConfigTemplateService.contestTypeCatalog`.
   * Don't use for: what a contest is made from (`findById`), one league's offerings
   * (`findActiveOfLeagues`), or Create contest's choices for one event (`findActiveCoveringSlotDefinitions`).
   */
  findCatalogEntries(): Promise<ContestCatalogEntry[]>;
  /**
   * These sport leagues' active templates: one sport's offerings, or one league's (#3953). None for no leagues.
   * Don't use for: the contest types pages (`findCatalogEntries`), the root admin's list with switched-off
   * templates (`findOfLeague`), one event's choices (`findActiveCoveringSlotDefinitions`), or the
   * commissioner notices' setups (`findActiveDefaultsListing`).
   */
  findActiveOfLeagues(sportLeagueIds: readonly string[]): Promise<ContestConfigTemplate[]>;
  /**
   * The active default templates listing any of these slot definitions (#3955): the setups the
   * commissioner notices tell of, on the slots coming up or on one notice's slot set. None for no
   * definitions. Don't use for: Create contest's choices on an event
   * (`findActiveCoveringSlotDefinitions`, every active template), or How to Play's catalog
   * (`findCatalogEntries`). Answers each without its rules, which no offering reads.
   */
  findActiveDefaultsListing(slotDefinitionIds: readonly string[]): Promise<OfferedTemplate[]>;
  /**
   * Create contest's choices: the sport league's active templates covering one of the event's
   * slot definitions (#2010). Another league's template is never listed, whatever it covers.
   * Answers each without its slots (`TemplateChoice`), which Set up never reads.
   * Don't use for: a league's whole offering (`findActiveOfLeagues`), the contest types pages
   * (`findCatalogEntries`), the root admin's list with each setup's slots (`findOfLeague`), or one
   * template (`findById`).
   */
  findActiveCoveringSlotDefinitions(sportLeagueId: string, slotDefinitionIds: readonly string[]): Promise<TemplateChoice[]>;
  /**
   * Updates the template in one transaction. `slotDefinitionIds` replaces the slots it covers;
   * `isDefault: true` first unsets the default of its sport league and contest type (#2010).
   */
  edit(id: string, edit: ContestConfigTemplateEdit): Promise<ContestConfigTemplate>;
  /** Whether a contest was made from the template (#2971): its coverage mode is then fixed, since each such contest reads its coverage through it. */
  hasContests(id: string): Promise<boolean>;
  /** The sport league's slot definitions with these ids, as a template lists them (#2010); another league's are left out. */
  findSlotDefinitions(sportLeagueId: string, ids: readonly string[]): Promise<ContestTemplateSlot[]>;
}

/** The participant a pick points at, as a contest entry shows it. */
export interface ContestEntryPickParticipant {
  participantId: string;
  participantName: string;
  status: SportEventParticipantStatus;
}

/** A pick with the event its field row belongs to (#1162). */
export interface ContestEntryEventPick extends ContestEntryPick {
  sportEventId: string;
}

/**
 * A whole-Season contest's pick in one of its events whose field holds no row for the dealt team
 * (#2971): the team itself, never another event's field row. It has no score in the event, so a
 * reader that scores takes only `ContestEntryEventPick`, by type (`sportEventParticipantId` is
 * null here); a board names the team and says whether it is out.
 */
export interface ContestEntrySeasonTeamEventPick {
  id: string;
  entryId: string;
  pickedAt: Date;
  sportEventId: string;
  sportEventParticipantId: null;
  seasonTeam: { sportLeagueSeasonTeamId: string; participantId: string; participantName: string };
}

/** An entry's pick in one event: of a field row there, or of a Season team with no row there. */
export type ContestEntryPickInEvent = ContestEntryEventPick | ContestEntrySeasonTeamEventPick;

export interface ContestEntryPickWithParticipant extends ContestEntryPick {
  /** The event the picked field row belongs to: which of the contest's events the pick is in (#713). */
  sportEventId: string;
  participant: ContestEntryPickParticipant;
}

/**
 * Reads of `ContestEntryPick`. **Read-only by design (#247).** A pick has one insert path,
 * `ContestEntryPickService` (`changeEntryPick`, or `recordDraw` for a draw), through
 * `ContestEntryPickWriter`, the port only that service is handed (plans/117 §7.1, "no insert path
 * bypasses this"). A `create` here would be a second way in that every reader and fake would have
 * to implement; leaving it off the port means none can. Every order is pick time, then id.
 */
export interface ContestEntryPickRepository {
  /**
   * The entries' picks in the events asked for alone (#1162), each with its event: a leaderboard
   * reads only the events it scores, not every pick the entries made across the contest. A
   * Season-team pick (#2971) is answered in each asked event its contest covers: as its team's
   * field row there, or as the team itself where the event's field holds no row for it.
   */
  findByEntriesAndEvents(entryIds: readonly string[], sportEventIds: readonly string[]): Promise<ContestEntryPickInEvent[]>;
  /**
   * The entries' picks in every event, with their field rows, of both pick kinds: a Season-team
   * pick listed once, as its team's row in the first event of its contest whose field holds it.
   * Don't use for: one event's picks, a lineup (#713) or a room's (`findByEntriesInEvent`), or
   * one event's counts (`countByEntriesInEvent`).
   */
  findByEntriesWithParticipant(entryIds: readonly string[]): Promise<ContestEntryPickWithParticipant[]>;
  /**
   * The entries' picks in one event with their field rows (#1196, #3973): a lineup is one event's
   * picks (#713). Only the table of the contest's pick pool (`rosterPickPoolOf`) is read, one
   * statement, since an entry holds picks of that kind alone; a Season-team pick is answered as its
   * team's row in the event's field, and left out where the field holds no row for the team.
   * Cases:
   * - event-field: the entries' field-row picks in the event
   * - season-teams: the entries' Season-team picks whose team has a row in the event's field
   * Don't use for: other teams' pick counts in a room whose picks are hidden (`countByEntriesInEvent`),
   * or picks across every event (`findByEntriesWithParticipant`).
   */
  findByEntriesInEvent(entryIds: readonly string[], sportEventId: string, pool: RosterPickPool): Promise<ContestEntryPickWithParticipant[]>;
  /**
   * How many picks each entry holds in one event (#3973), Season-team picks counted where the
   * team has a row in the event's field, as findByEntriesWithParticipant lists them there: a room
   * whose picks are hidden reads only the viewer's picks, and these counts alone decide whether
   * every entry is full (the room's `isComplete` and status); the answer carries no count. An entry with
   * none is absent from the map. One statement however many entries: only the table of the
   * contest's pick pool (`rosterPickPoolOf`) is counted, since an entry holds picks of that kind alone.
   * Cases:
   * - event-field: the entries' field-row picks in the event
   * - season-teams: the entries' Season-team picks whose team has a row in the event's field
   * Don't use for: the picks themselves (findByEntriesInEvent).
   */
  countByEntriesInEvent(entryIds: readonly string[], sportEventId: string, pool: RosterPickPool): Promise<Map<string, number>>;
}

/** One of an entry's picks in an event, as a pick change reads it under the entry's lock (#1259). */
export interface LockedEntryPick {
  id: string;
  sportEventParticipantId: string;
  /** The canonical participant, which is what tiers list. */
  participantId: string;
  lineupSlot: number | null;
}

/** An entry's contest, its row for one covered slot and its picks in one event, read under the entry's lock (#1259, #1300, #2016). */
export interface EntryEventUnderLock {
  contestId: string;
  /** The entry's row for the slot; null while it has none, which stands in the initial status. */
  slot: { status: ContestEntryStatus; submittedAt: Date | null } | null;
  /** Its picks in the event, oldest first. */
  picks: readonly LockedEntryPick[];
  /**
   * Whether the entry holds a Season-team pick (#2971): its contest covers a whole Season, so its
   * picks are of Season teams and it takes no pick of a field row.
   */
  holdsSeasonTeamPicks: boolean;
}

/** A member's roster pick (#2630) of a field row of the event: it has no sequence, and is ordered by when it was made. */
export interface FieldRowPickWrite {
  pool: typeof RosterPickPool.EVENT_FIELD;
  entryId: string;
  sportEventParticipantId: string;
  lineupSlot: number;
}

/**
 * A member's roster pick in a contest covering a whole Season (#3075): the Season team of the field
 * row the member chose, which the writer finds inside the write (`sport_league_season_teams` by the
 * row's Season and participant) and never creates.
 */
export interface SeasonTeamPickWrite {
  pool: typeof RosterPickPool.SEASON_TEAMS;
  entryId: string;
  sportEventParticipantId: string;
  lineupSlot: number;
}

/** A member's roster pick, by the pool its entry picks from (#3075). */
export type MemberPickWrite = FieldRowPickWrite | SeasonTeamPickWrite;

/** A pick to remove, in the pool its entry picks from (#3075): its id is of that pool's table. */
export interface MemberPickRemoval {
  pool: RosterPickPool;
  pickId: string;
}

/** One entry's row for one covered slot, with what creating it needs. */
export interface ContestEntrySlotKey {
  contestEntryId: string;
  contestId: string;
  contestSeasonSlotId: string;
}

/**
 * Where a roster contest's picks live (#2971, #3075): an event's field rows (`ContestEntryPick`),
 * or the teams of a Season (`ContestEntrySeasonTeamPick`) in a contest covering the whole Season.
 * A random draw deals one or the other, and a member's pick is written to the same one; an entry's
 * picks are never of both. Answered for a contest by `rosterPickPoolOf` alone.
 */
export const RosterPickPool = {
  EVENT_FIELD: 'EVENT_FIELD',
  SEASON_TEAMS: 'SEASON_TEAMS',
} as const;
export type RosterPickPool = (typeof RosterPickPool)[keyof typeof RosterPickPool];

/**
 * The one answer to which table holds a contest's roster picks (#3075), from its coverage
 * (`ContestConfiguration.coverageMode`): a contest covering a whole Season picks Season teams;
 * any other, its event's field rows. The draw, a member's pick change and the locked entry read
 * all take it from here.
 */
export function rosterPickPoolOf(coverageMode: TemplateCoverageMode | null): RosterPickPool {
  return coverageMode === TemplateCoverageMode.SEASON ? RosterPickPool.SEASON_TEAMS : RosterPickPool.EVENT_FIELD;
}

/** A random draw's audit record and every pick it dealt (#601), written together. */
export interface RandomDrawWrite {
  contestId: string;
  seed: string;
  /** What `fieldOrder` and each pick's `dealtId` name: field row ids, or Season team ids. */
  pool: RosterPickPool;
  fieldOrder: readonly string[];
  entryOrder: readonly string[];
  drawnByUserId: string | null;
  /** The covered slot whose receipts the next receipts sweep sends (#1171, #2014); null when none. */
  receiptsPendingContestSeasonSlotId: string | null;
  /** Each dealt pick: its round of the deal as `lineupSlot`, its place in the deal across the contest as `pickSequence`. */
  picks: ReadonlyArray<{ entryId: string; dealtId: string; lineupSlot: number; pickSequence: number }>;
}

/**
 * The one write path of roster picks and random draws (#247, #3004): handed only to
 * `ContestEntryPickService`, which calls these in order inside the request's or job's unit of
 * work. A lock here holds only inside a unit of work.
 */
export interface ContestEntryPickWriter {
  /** Takes the entry's row lock (#1259): two changes to one entry run one after the other. */
  lockEntry(entryId: string): Promise<void>;
  /**
   * The entry's contest, its row for the slot and its picks in the event, oldest first; null for
   * an unknown entry. Its picks are read from the pool's table (#3075): a Season-team pick as its
   * team's field row in the event, the pick's own id kept, and left out where the event's field
   * holds no row for the team.
   */
  findEntryEvent(entryId: string, at: { sportEventId: string; contestSeasonSlotId: string; pool: RosterPickPool }): Promise<EntryEventUnderLock | null>;
  /**
   * Deletes one roster pick from its pool's table: a member's change to a roster entry, called by
   * `ContestEntryPickService` only, under the entry's lock. Don't use for: a whole entry's picks
   * (withdrawing the entry deletes them) or a draw's picks.
   */
  removePick(removal: MemberPickRemoval): Promise<void>;
  /**
   * Adds the pick and answers its id. The pick table's unique index keeps a participant (or Season
   * team) to one pick per entry (#2042). A Season-team pick whose field row's team has no row in
   * the row's Season throws, writing nothing: no request reaches it, since a whole-Season pool is
   * made only while its set values exactly the Season's teams (`seasonPoolOf`: every Season team,
   * and no row of a team outside the Season, such as one whose conference is unmapped), and a field
   * row added after release holds no value.
   */
  addMemberPick(pick: MemberPickWrite): Promise<string>;
  /**
   * Moves the entry's row for the slot by `move` through the status's one writer (#3160), writing
   * the row first when it has none and `move` starts from the initial status, and writes `jobs`
   * with it. Answers the row as moved, or null when this call moved nothing (and wrote no job).
   */
  moveEntryStatus(slot: ContestEntrySlotKey, move: ContestEntryStatusMove, at: Date, jobs: readonly BackgroundJobRequest[]): Promise<{ status: ContestEntryStatus; submittedAt: Date | null } | null>;
  /** Takes the contest's row lock (#644), which every entry write takes too. */
  lockContest(contestId: string): Promise<void>;
  /** The ids of the contest's entries, drafts included; null when there is no such contest. */
  findDrawEntryIds(contestId: string): Promise<string[] | null>;
  /** The contest's first covered slot, in play order, on the event's slots (#2014); null when it covers none of them. */
  findDealtSlot(contestId: string, sportEventId: string): Promise<string | null>;
  /**
   * Writes the draw row and every dealt pick (#601), the draw row marked as owing its receipts.
   * Answers `alreadyDrawn`, writing nothing, when the contest's one draw row already exists.
   */
  recordDraw(draw: RandomDrawWrite): Promise<{ drawnAt: Date } | 'alreadyDrawn'>;
  /**
   * Moves every row of the entries by `move` through the status's one writer (#3160), and writes
   * `jobs` with it: a random draw keeps one row per entry (#2016).
   */
  moveDealtEntries(contestEntryIds: readonly string[], move: ContestEntryStatusMove, at: Date, jobs: readonly BackgroundJobRequest[]): Promise<void>;
}

/** What a settled standing holds, of the contest or of one covered slot. */
export interface SettledStandingFacts {
  id: string;
  contestId: string;
  contestEntryId: string;
  position: number | null;
  displayPosition: string | null;
  /** The entry's picks decided, right or wrong. */
  scoredPickCount: number;
  /** The entry's picks that settled CORRECT (#3969); null in a format whose picks are never right or wrong (roster contests, squares). */
  correctPickCount: number | null;
  asOf: Date | null;
  settledAt: Date;
  /** The entry's settled total in the contest's scoring-definition unit (golf's to-par, a race's points); null while unscored. */
  totalScore: number | null;
}

/** A survivor entry's settled season (#3969): the outputs only survivor's contest standing has. */
export interface SurvivorSettledSeason {
  weeksSurvived: number;
  /** The covered slot of the week that put the entry out; null for an entry still in at the end. */
  outContestSeasonSlotId: string | null;
}

/** A survivor entry's settled week (#3969): the outputs only survivor's slot standing has. */
export interface SurvivorSettledWeek {
  outcome: SettledSurvivorWeekOutcome;
  cause: SurvivorWeekCause;
  /** The lives the entry had lost by the end of the week, this week's included. */
  livesLost: number;
}

/** A settled entry standing, with the total its position was ranked from. */
export type ContestEntryStandingResult = SettledStandingFacts;

/**
 * A settled entry standing as settlement writes it, with survivor's own season outputs (null in
 * every other format), saved in their own row beside it. No standings read returns them: a read
 * that needs them is its own named call (`findSettledChampions` for a bracket's).
 */
export type ContestEntryStandingWrite = Omit<ContestEntryStandingResult, 'id'> & {
  survivor: SurvivorSettledSeason | null;
  /** A bracket entry's champion pick; null in every other format, and for an entry with no pick on the final. */
  bracket: BracketSettledSeason | null;
};

/** A bracket entry's settled champion pick (#3969): which of its picks is on the bracket's final. */
export interface BracketSettledSeason {
  championPredictionId: string;
}

/** An entry that finished first in its contest, named as the contest's standings name it. */
export interface ContestWinner {
  contestId: string;
  entryName: string;
}

/** An entry's settled champion pick (#3969), as a settled bracket's board shows it: the team it stood for, and how it settled. */
export interface SettledChampion {
  contestEntryId: string;
  sportEventParticipantId: string;
  result: SettledPickResult;
}

/** The frozen contest-entry standing (#246): written by settlement, read by a settled contest. */
export interface ContestEntryStandingRepository {
  /**
   * The contest's frozen standings, best place first: what settlement wrote, for a settled contest's
   * board, its final standings and a settled squares contest. Don't use for: a live board (the
   * contest's leaderboard reads) or only each contest's winners (`findWinnersByContests`).
   */
  findByContest(contestId: string): Promise<ContestEntryStandingResult[]>;
  /**
   * The entries in first place in each of several contests, in one read (#1336): by contest, in
   * the order the contest's final standings list them, entry number then name.
   */
  findWinnersByContests(contestIds: readonly string[]): Promise<ContestWinner[]>;
  /**
   * Each entry's champion pick in a settled bracket contest, by entry (#4052): the pick settlement
   * saved as the one on the final, with the team and result it saved. An entry with no pick on the
   * final, or one never decided, has none.
   * Don't use for: a bracket still being played (`loadBracketStandings` works the pick out).
   */
  findSettledChampions(contestId: string): Promise<SettledChampion[]>;
  /**
   * One entry's frozen standing in its contest (#4096): what its opened leaderboard row shows of a
   * settled contest. Null when its settle ranked it nowhere.
   * Don't use for: the contest's entries together (`findByContest`), or its result in one covered
   * slot (`ContestEntrySlotStandingRepository.findOfEntryInSlot`).
   */
  findOfEntry(contestEntryId: string): Promise<ContestEntryStandingResult | null>;
  /**
   * `findSettledChampions` for one entry (#4096), for its opened row in a settled bracket contest.
   * Null with no pick on the final, or one never decided.
   * Don't use for: every entry of the contest (`findSettledChampions`).
   */
  findSettledChampionOfEntry(contestEntryId: string): Promise<SettledChampion | null>;
  /**
   * One entry's settled survivor season (#4096): the weeks it survived and the week that put it out,
   * for its opened row in a settled survivor contest. Null when no settle saved one.
   * Don't use for: how each week went (`ContestEntrySlotStandingRepository.findSettledSurvivorWeeks`),
   * or a season still being played.
   */
  findSettledSurvivorSeasonOfEntry(contestEntryId: string): Promise<SurvivorSettledSeason | null>;
  /**
   * How many places the squad's entries hold in COMPLETED contests (#841): a place a cup and a
   * championship year read, so a squad with one is kept, inactive, rather than deleted.
   * Don't use for: its saved history, which outlives the contests
   * (`LeagueChampionshipYearRepository.countSavedHistoryOfSquad`); the delete asks both.
   */
  countFinishedPlacesOfSquad(squadId: string): Promise<number>;
  /**
   * The contest's standings, one per entry, written all or none (#1172): an entry's standing is
   * created, or updated in place when it differs from the stored one, and an unchanged one is
   * not written. Every write is of `contestId`. Survivor's season rows and a bracket's champion
   * rows (#3969) are written in the same transaction and replaced whole with the standings they
   * belong to: every write of the contest's standings replaces its champion rows, with none when
   * no write names one. Settlement is the one writer.
   * Don't use for: a live board's standings, which are worked out while the contest plays.
   */
  upsertMany(contestId: string, writes: readonly ContestEntryStandingWrite[]): Promise<void>;
}

/**
 * An entry's settled result in one covered slot of its contest (#713, #2016): the contest standing,
 * narrowed to the slot.
 */
export interface ContestEntrySlotStandingResult extends SettledStandingFacts {
  contestSeasonSlotId: string;
}

/**
 * An entry's settled results over its contest's covered slots, totalled (#4098): the running total
 * of a contest still being played, and the final total its last settle saves.
 */
export interface ContestEntrySlotTotal {
  contestEntryId: string;
  /** The entry's slot totals summed; null when no settled slot gave it a score. */
  totalScore: number | null;
  /** Its decided picks over the settled slots. */
  scoredPickCount: number;
  /** Its correct picks over the settled slots; null in a format whose picks are never right or wrong. */
  correctPickCount: number | null;
  /** The latest time any of its settled slots was scored as of; null when none says. */
  asOf: Date | null;
}

/**
 * An entry's settled roster picks in one event (#3970): every pick it holds there, each with its
 * result. `pool` says which table the pick ids are of (`rosterPickPoolOf`), and so where the
 * results are kept.
 */
export interface SettledRosterPicks {
  pool: RosterPickPool;
  picks: readonly (SettledRosterPick & { pickId: string })[];
}

/**
 * A settled slot standing as settlement writes it, with what only some formats have saved in rows
 * of their own beside it: survivor's week outputs, and a roster contest's pick results. Each is
 * null in every other format. No slot standings read returns them: each has a named read of its own
 * (`findSettledSurvivorWeeks`, `findSettledPicks`, `findSettledSeasonTeamPicks`).
 */
export type ContestEntrySlotStandingWrite = Omit<ContestEntrySlotStandingResult, 'id'> & {
  survivor: SurvivorSettledWeek | null;
  rosterPicks: SettledRosterPicks | null;
};

/** What a settled slot of a contest that picks games saved for every entry alike (#3969). */
export interface SettledGameSlot {
  contestId: string;
  contestSeasonSlotId: string;
  /** What the entries' tiebreaker guesses were ranked against; null with no tiebreaker. */
  tiebreakerActual: number | null;
  /** The games the slot's picks were scored against, cancelled ones out. */
  countedGameCount: number;
}

/** How a survivor entry's settled week went and why, with whose and which it is: what a season's run reads. */
export interface EntrySettledSurvivorWeek extends Pick<SurvivorSettledWeek, 'outcome' | 'cause'> {
  contestEntryId: string;
  contestSeasonSlotId: string;
}

/** A roster pick's settled result in one covered slot (#3970). */
export type SettledSlotPick = SettledRosterPick & {
  contestSeasonSlotId: string;
  pickId: string;
};

/** The frozen per-slot entry standing (#713, #2016): written by settlement when the slot's play completes. */
export interface ContestEntrySlotStandingRepository {
  /**
   * Every slot's standings of the contest, best first within each slot.
   * Don't use for: several contests (`findByContests`).
   */
  findByContest(contestId: string): Promise<ContestEntrySlotStandingResult[]>;
  /**
   * `findByContest` for several contests in one read (#1315): by contest, then in its order.
   * Don't use for: one contest (`findByContest`).
   */
  findByContests(contestIds: readonly string[]): Promise<ContestEntrySlotStandingResult[]>;
  /**
   * Each entry's saved results in the named covered slots of the contest totalled (#4098), one row
   * an entry that has one, in entry id order: the running total of a contest over several slots, and
   * what its final settle ranks. The caller names the slots it takes as settled, from the contest it
   * read, so a slot is in the total exactly when the caller does not score it live. A grouped sum in
   * one statement over the slot standings alone: no pick, game or prediction is read, however many
   * slots are named; none named reads nothing.
   * Don't use for: a finished contest's standings (`ContestEntryStandingRepository.findByContest`,
   * the saved final row); one slot's places (`findByContest`); a contest covering one slot, whose
   * total is that slot's standing with its own places.
   */
  sumByEntryOfContest(contestId: string, contestSeasonSlotIds: readonly string[]): Promise<ContestEntrySlotTotal[]>;
  /**
   * The standings of the named covered slots of the contest, by slot, best first within each
   * (#4098): the settled weeks a read names, in one statement. No other slot's row is read, however
   * many have settled; no slot named reads nothing.
   * Don't use for: every slot of the contest (`findByContest`); the contest's running total
   * (`sumByEntryOfContest`); one entry's place in a slot (`findOfEntryInSlot`).
   */
  findOfContestInSlots(contestId: string, contestSeasonSlotIds: readonly string[]): Promise<ContestEntrySlotStandingResult[]>;
  /**
   * One entry's settled result in one covered slot (#4096), for the slot its opened leaderboard row
   * shows. Null when the slot has not settled, or its settle ranked the entry nowhere.
   * Don't use for: the slot's entries together (`findByContest`), or the entry's contest total
   * (`ContestEntryStandingRepository.findOfEntry`).
   */
  findOfEntryInSlot(contestEntryId: string, contestSeasonSlotId: string): Promise<ContestEntrySlotStandingResult | null>;
  /** Which of these contests' covered slots already hold standings, in one read (#1172): their play settled. */
  findSlotsSettled(slots: readonly { contestId: string; contestSeasonSlotId: string }[]): Promise<Set<string>>;
  /**
   * What settlement saved on the contests' slots that counted games (#3969, #4052): for each pick'em
   * or survivor week and each bracket that has settled, the games it counted and what its tiebreaker
   * guesses were ranked against. A slot not in the answer has not settled. One statement however
   * many contests.
   * Don't use for: a roster contest, which counts no games (its slot standings say it settled); an
   * entry's result (`findByContest`).
   */
  findSettledGameSlots(contestIds: readonly string[]): Promise<SettledGameSlot[]>;
  /**
   * The entries' settled survivor weeks (#3969, #4052), by entry: how each week went and why. The
   * lives lost follow from them. A week not settled has none, nor one the entry was out for, or had
   * not yet entered a pick by, when it settled. One statement however many entries. For every reading of a survivor season: its board, its settlement, the
   * pick sheet and the reminders.
   * Don't use for: the week's place or the entry's total (`findByContest`), or a week under way.
   */
  findSettledSurvivorWeeks(contestEntryIds: readonly string[]): Promise<EntrySettledSurvivorWeek[]>;
  /**
   * How one settled survivor week went for one entry (#4096), for its opened leaderboard row; null
   * where its settle saved the entry no week: it was out, or had not yet entered a pick.
   * Don't use for: the entry's other weeks, or several entries (`findSettledSurvivorWeeks`).
   */
  findSettledSurvivorOutcomeOfEntry(contestEntryId: string, contestSeasonSlotId: string): Promise<SettledSurvivorWeekOutcome | null>;
  /**
   * How each roster pick settled in the named covered slots (#3970, #4052): counted, dropped or not
   * scored, and its score. For the settled event a roster board shows, of a contest whose pool is
   * EVENT_FIELD (`rosterPickPoolOf`). One statement however many slots.
   * Don't use for: a whole-Season contest's teams (`findSettledSeasonTeamPicks`); an event still
   * being played; the picks themselves (the entry pick repository's reads).
   */
  findSettledPicks(contestSeasonSlotIds: readonly string[]): Promise<SettledSlotPick[]>;
  /**
   * `findSettledPicks` for a contest that picks teams for a whole Season (pool SEASON_TEAMS), whose
   * same picks settle again in each event it covers.
   * Don't use for: a contest picking from one event's field (`findSettledPicks`).
   */
  findSettledSeasonTeamPicks(contestSeasonSlotIds: readonly string[]): Promise<SettledSlotPick[]>;
  /**
   * `findSettledPicks` for one entry in one covered slot (#4096): how each of its picks settled there,
   * for its opened row on a roster leaderboard.
   * Don't use for: the slot's entries together (`findSettledPicks`); a whole-Season contest's teams
   * (`findSettledSeasonTeamPicksOfEntry`).
   */
  findSettledPicksOfEntry(contestEntryId: string, contestSeasonSlotId: string): Promise<SettledSlotPick[]>;
  /**
   * `findSettledPicksOfEntry` for a contest that picks teams for a whole Season (pool SEASON_TEAMS).
   * Don't use for: a contest picking from one event's field (`findSettledPicksOfEntry`).
   */
  findSettledSeasonTeamPicksOfEntry(contestEntryId: string, contestSeasonSlotId: string): Promise<SettledSlotPick[]>;
  /**
   * The contest's slot standings, one per entry and slot, written all or none (#1172), as
   * `ContestEntryStandingRepository.upsertMany` writes. Each slot named in `contestSeasonSlotIds`
   * is replaced: a row of an entry the write leaves out of it is removed, so a slot named with no
   * row written is left with none (a survivor week that nobody is left in). Every write must be
   * in a named slot. Settlement is their one writer, and `jobs`
   * (#1973) are written in the same transaction, rows changed or not. Survivor's week rows
   * (#3969) and a roster contest's pick results (#3970) are written in that transaction too, and
   * replaced whole with their slot's standings, in a fixed number of statements however many
   * entries and picks.
   * Don't use for: a live board's week standings, which are worked out while the slot plays.
   */
  upsertMany(contestId: string, contestSeasonSlotIds: readonly string[], writes: readonly ContestEntrySlotStandingWrite[], jobs: readonly BackgroundJobRequest[]): Promise<void>;
  /**
   * What each covered slot's settle saved on the contest's slot (#3969): the value its tiebreaker
   * guesses were ranked against and the games it counted (`ContestSeasonSlot.tiebreakerActual`,
   * `countedGameCount`); null clears either. Settlement is its one writer, and a Re-settle writes
   * it again. One statement per distinct pair of values.
   * Don't use for: an entry's own guess (`ContestEntrySlot.tiebreakerValue`), or a live board's
   * tiebreaker or game count while the slot plays.
   */
  saveSettledSlots(contestId: string, slots: readonly SettledSlot[]): Promise<void>;
}

/** What a covered slot's settle saved for every entry alike (#3969). */
export interface SettledSlot {
  contestSeasonSlotId: string;
  /** What the entries' tiebreaker guesses were ranked against; null with no tiebreaker. */
  tiebreakerActual: number | null;
  /** The games the slot's picks were scored against, cancelled ones out; null for a format that scores no games. */
  countedGameCount: number | null;
}

/** A template edit (#2010): undefined leaves a field alone. */
export interface ContestConfigTemplateEdit {
  name?: string;
  description?: string;
  sortOrder?: number;
  isDefault?: boolean;
  active?: boolean;
  /** Replaces the template's rules (#2120), of its own contest type; contests already made keep their copy. */
  rules?: ContestConfigTemplate['rules'];
  maxEntriesPerSquad?: ContestConfigTemplate['maxEntriesPerSquad'];
  /** Replaces the template's scoring settings (#2018); contests already made keep their copy. */
  scoring?: ContestConfigTemplate['scoring'];
  coverageMode?: ContestConfigTemplate['coverageMode'];
  /** The slot definitions the template covers from now on, replacing its list. */
  slotDefinitionIds?: readonly string[];
}
