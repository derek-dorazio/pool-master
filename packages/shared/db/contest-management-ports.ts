import type {
  BackgroundJobRequest,
  ContestConfigTemplate,
  ContestConfiguration,
  ContestConfigurationWrite,
  ContestEntryPick,
  ContestEntryStatus,
  ContestEntryStatusMove,
  ContestReach,
  ContestTemplateSlot,
  ContestType,
  SportEventParticipantStatus,
} from '../domain';

/** What Edit contest changes on a configuration. */
export type ContestConfigurationEdit = Pick<ContestConfigurationWrite, 'rules' | 'maxEntriesPerSquad'>
  & Partial<Pick<ContestConfigurationWrite, 'scoring'>>
  & { contestName?: string };

export interface ContestConfigurationRepository {
  findByContest(contestId: string): Promise<ContestConfiguration | null>;
  /** Several contests' configurations in one read; a contest with none is left out. */
  findByContests(contestIds: readonly string[]): Promise<ContestConfiguration[]>;
  /**
   * Edit contest's one write (#2626): the rules and entry limit as sent; a `scoring` replaces the
   * contest's scoring settings in the same transaction (#2018), and a `contestName` renames its
   * contest in it too.
   */
  editSettings(id: string, edit: ContestConfigurationEdit): Promise<ContestConfiguration>;
}

export interface ContestConfigTemplateRepository {
  findById(id: string): Promise<ContestConfigTemplate | null>;
  /**
   * The contest types each sport league offers (#2020): those of its active templates, in the
   * league's own order (each type where its first template sits: defaults first, then by sort
   * order, then name), the order its templates are listed in (#3140). A league with no
   * active template has no entry. One read, however many leagues.
   */
  findOfferedContestTypes(sportLeagueIds: readonly string[]): Promise<Map<string, ContestType[]>>;
  /*
   * The template reads below are one per question a caller asks (#2984); each lists in the same
   * order, the catalog's (#3140): the platform's sport league order (sport, league place, league
   * name), then each league's defaults first, then sort order, name and key. None forks its where.
   */
  /** One sport league's own templates, switched on or off: the root admin League page. */
  findOfLeague(sportLeagueId: string): Promise<ContestConfigTemplate[]>;
  /** Every active template of every sport league: How to Play and the offerings of all leagues. */
  findActive(): Promise<ContestConfigTemplate[]>;
  /** One sport league's active templates: its offerings. */
  findActiveOfLeague(sportLeagueId: string): Promise<ContestConfigTemplate[]>;
  /**
   * Create contest's choices: the sport league's active templates covering one of the event's
   * slot definitions (#2010). Another league's template is never listed, whatever it covers.
   */
  findActiveCoveringSlotDefinitions(sportLeagueId: string, slotDefinitionIds: readonly string[]): Promise<ContestConfigTemplate[]>;
  /**
   * Updates the template in one transaction. `slotDefinitionIds` replaces the slots it covers;
   * `isDefault: true` first unsets the default of its sport league and contest type (#2010).
   */
  update(id: string, updates: ContestConfigTemplateUpdate): Promise<ContestConfigTemplate>;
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
   * reads only the events it scores, not every pick the entries made across the contest.
   */
  findByEntriesAndEvents(entryIds: readonly string[], sportEventIds: readonly string[]): Promise<ContestEntryEventPick[]>;
  /**
   * The entries' picks with their field rows. With a `sportEventId`, only the picks in that one
   * event, filtered in the query (#1196): a lineup is one event's picks (#713), and a season
   * contest holds every week's.
   * Cases:
   * - every-event: the entries' picks in every event
   * - one-event: only the picks in the named event
   */
  findByEntriesWithParticipant(
    entryIds: readonly string[],
    options?: { sportEventId?: string },
  ): Promise<ContestEntryPickWithParticipant[]>;
  /** Picks per entry; an entry with none is absent from the map. */
  countByEntries(entryIds: readonly string[]): Promise<Map<string, number>>;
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
}

/** A member's roster pick (#2630): it has no sequence, and is ordered by when it was made. */
export interface MemberPickWrite {
  entryId: string;
  sportEventParticipantId: string;
  lineupSlot: number;
}

/** One entry's row for one covered slot, with what creating it needs. */
export interface ContestEntrySlotKey {
  contestEntryId: string;
  contestId: string;
  contestSeasonSlotId: string;
}

/** A random draw's audit record and every pick it dealt (#601), written together. */
export interface RandomDrawWrite {
  contestId: string;
  seed: string;
  fieldOrder: readonly string[];
  entryOrder: readonly string[];
  drawnByUserId: string | null;
  /** The covered slot whose receipts the next receipts sweep sends (#1171, #2014); null when none. */
  receiptsPendingContestSeasonSlotId: string | null;
  /** Each dealt pick: its round of the deal as `lineupSlot`, its place in the deal across the contest as `pickSequence`. */
  picks: ReadonlyArray<{ entryId: string; sportEventParticipantId: string; lineupSlot: number; pickSequence: number }>;
}

/**
 * The one write path of roster picks and random draws (#247, #3004): handed only to
 * `ContestEntryPickService`, which calls these in order inside the request's or job's unit of
 * work. A lock here holds only inside a unit of work.
 */
export interface ContestEntryPickWriter {
  /** Takes the entry's row lock (#1259): two changes to one entry run one after the other. */
  lockEntry(entryId: string): Promise<void>;
  /** The entry's contest, its row for the slot and its picks in the event, oldest first; null for an unknown entry. */
  findEntryEvent(entryId: string, at: { sportEventId: string; contestSeasonSlotId: string }): Promise<EntryEventUnderLock | null>;
  removePick(pickId: string): Promise<void>;
  /** Adds the pick and answers its id. The pick table's unique index keeps a participant to one pick per entry (#2042). */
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

/** A settled entry standing, with the total its position was ranked from. */
export interface ContestEntryStandingResult {
  id: string;
  contestId: string;
  contestEntryId: string;
  position: number | null;
  displayPosition: string | null;
  scoredPickCount: number;
  asOf: Date | null;
  settledAt: Date;
  /** The entry's settled total in the contest's scoring-definition unit (golf's to-par, a race's points); null while unscored. */
  totalScore: number | null;
}

export type ContestEntryStandingWrite = Omit<ContestEntryStandingResult, 'id'>;

/** An entry that finished first in its contest, named as the contest's standings name it. */
export interface ContestWinner {
  contestId: string;
  entryName: string;
}

/** The frozen contest-entry standing (#246): written by settlement, read by a settled contest. */
export interface ContestEntryStandingRepository {
  findByContest(contestId: string): Promise<ContestEntryStandingResult[]>;
  /**
   * The entries in first place in each of several contests, in one read (#1336): by contest, in
   * the order the contest's final standings list them, entry number then name.
   */
  findWinnersByContests(contestIds: readonly string[]): Promise<ContestWinner[]>;
  /**
   * How many places the squad's entries hold in COMPLETED contests (#841): a place a cup and a
   * championship year read, so a squad with one is kept, inactive, rather than deleted.
   */
  countFinishedPlacesOfSquad(squadId: string): Promise<number>;
  /**
   * The contest's standings, one per entry, written all or none (#1172): an entry's standing is
   * created, or updated in place when it differs from the stored one, and an unchanged one is
   * not written. Every write is of `contestId`.
   */
  upsertMany(contestId: string, writes: readonly ContestEntryStandingWrite[]): Promise<void>;
}

/**
 * A contest's leaderboard as last computed (#1435): one per contest and shown slot, overwritten
 * in place. `Board` is the board as the API answers it.
 */
export interface ContestLeaderboardSnapshot<Board> {
  contestId: string;
  /**
   * The covered slot whose picks it shows (#2016), or null for the board of a read naming none
   * (the latest slot whose picks are revealed).
   */
  contestSeasonSlotId: string | null;
  /** Up by one on every write. */
  version: number;
  /**
   * The board format it was written under (`LEADERBOARD_BOARD_FORMAT` when written, #1761): one
   * written under an older format may lack a field the response now requires, so it is never served.
   */
  boardFormat: number;
  /** When the rebuild that wrote it began reading. */
  computedFrom: Date;
  /** The contest's `updatedAt` it was computed under. */
  contestUpdatedAt: Date;
  /** When an event not yet revealed in it starts; null when every event is revealed. */
  validUntil: Date | null;
  board: Board;
}

export type ContestLeaderboardSnapshotWrite<Board> = Omit<ContestLeaderboardSnapshot<Board>, 'version'>;

export interface ContestLeaderboardSnapshotKey {
  contestId: string;
  contestSeasonSlotId: string | null;
}

export interface ContestLeaderboardSnapshotRepository<Board> {
  /** The snapshot of this contest and shown slot (null: the default board); null when none is stored. */
  find(key: ContestLeaderboardSnapshotKey): Promise<ContestLeaderboardSnapshot<Board> | null>;
  /** Several contests' default boards in one read (#1315), in no set order. */
  findDefaultsByContests(contestIds: readonly string[]): Promise<ContestLeaderboardSnapshot<Board>[]>;
  /**
   * Which snapshots are stored, without their boards, of these contests and of every contest on
   * these events: one read, so a write whose contests no one has viewed costs nothing more.
   */
  findKeysByContestsOrEvents(contestIds: readonly string[], sportEventIds: readonly string[]): Promise<ContestLeaderboardSnapshotKey[]>;
  /**
   * The contests on the event that have a board stored, and their leagues (#3300): the contests an
   * event's rebuild reaches, counted by the filter `findKeysByContestsOrEvents` lists an event's
   * contests by. Two counts.
   */
  countContestsWithBoardsOnEvent(sportEventId: string): Promise<ContestReach>;
  /**
   * Stores the snapshot unless the one stored began computing at the same moment or later, so an
   * older rebuild never overwrites a newer board. Answers the snapshot as stored, or null when the
   * one stored was kept; each store moves `version` up by one.
   */
  save(write: ContestLeaderboardSnapshotWrite<Board>): Promise<ContestLeaderboardSnapshot<Board> | null>;
  /** Drops the snapshots of the keys named, in one statement, so the next read computes each board again. */
  deleteAll(keys: readonly ContestLeaderboardSnapshotKey[]): Promise<void>;
}

/**
 * An entry's settled result in one covered slot of its contest (#713, #2016): the contest standing,
 * narrowed to the slot.
 */
export interface ContestEntrySlotStandingResult extends ContestEntryStandingResult {
  contestSeasonSlotId: string;
}

export type ContestEntrySlotStandingWrite = Omit<ContestEntrySlotStandingResult, 'id'>;

/** The frozen per-slot entry standing (#713, #2016): written by settlement when the slot's play completes. */
export interface ContestEntrySlotStandingRepository {
  /** Every slot's standings of the contest, best first within each slot. */
  findByContest(contestId: string): Promise<ContestEntrySlotStandingResult[]>;
  /** `findByContest` for several contests in one read (#1315): by contest, then in its order. */
  findByContests(contestIds: readonly string[]): Promise<ContestEntrySlotStandingResult[]>;
  /** Which of these contests' covered slots already hold standings, in one read (#1172): their play settled. */
  findSlotsSettled(slots: readonly { contestId: string; contestSeasonSlotId: string }[]): Promise<Set<string>>;
  /**
   * The contest's slot standings, one per entry and slot, written all or none (#1172), as
   * `ContestEntryStandingRepository.upsertMany` writes. Each slot written is replaced: a row of
   * an entry the write leaves out of it is removed. Settlement is their one writer, and `jobs`
   * (the event's leaderboard rebuild, #1973) are written in the same transaction, rows changed or not.
   */
  upsertMany(contestId: string, writes: readonly ContestEntrySlotStandingWrite[], jobs: readonly BackgroundJobRequest[]): Promise<void>;
}

/** A template edit (#2010): undefined leaves a field alone. */
export interface ContestConfigTemplateUpdate {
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
