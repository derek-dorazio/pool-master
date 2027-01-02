/**
 * The port for the bracket seats of a Season's slots (#2182): the sport catalog's part of what a
 * bracket is built from, and what setting a seat's team writes. The event that plays a slot is the
 * events owner's (`SlotPlayReader`), and `EventBracketSeatsReader` joins the two.
 */
import type { BackgroundJobRequest, BracketSeat, BracketSlot, CompetitionFieldSource, PlayInLink, PlayoffFieldSeat, SlotKind, SlotPairing, SlotKindDefinition } from '../domain';

/** A seed group of a competition, and the conference whose teams it seeds (null: the whole league). */
export interface EventSeedGroup {
  id: string;
  name: string;
  conferenceId: string | null;
}

/** A seed group of a Season slot's competition as a root admin names it (10h.2f): its code, whether it takes a Season name, and that name. */
export interface SeasonSeedGroup extends EventSeedGroup {
  code: string;
  namedPerSeason: boolean;
  /** Its name this Season; null while none is set (always, for a group not named per Season). */
  seasonName: string | null;
}

/** One seed group's name this Season as a root admin sets it, or null to clear it. */
export interface SeasonSeedGroupName {
  seedGroupId: string;
  name: string | null;
}

/** One seat's team: a participant, or null to clear it, and when it was set (null with no team). */
export interface BracketSeatTeam {
  seatId: string;
  participantId: string | null;
  teamSetAt: Date | null;
}

/**
 * One seat's group as a root admin sets it with the team (10h.3a): only on a seat whose definition
 * seat has no group and a seed (a World Cup third's), or null to clear it with the team.
 */
export interface SeasonSeatGroup {
  seatId: string;
  seedGroupId: string | null;
}

/**
 * One team's row for a Season (#2052, #2336): its conference, if the team has one that Season, and
 * its division in that conference, if any.
 */
export interface SeasonTeamRow {
  participantId: string;
  conferenceId: string | null;
  divisionId: string | null;
}

/** One Season slot's seats, with how the slot is played. */
export interface SlotSeats {
  seasonSlotId: string;
  /** What the slot's kind is (#4424). */
  kindDefinition: SlotKindDefinition;
  pairing: SlotPairing;
  /** Each seat with `slotId` this slot. */
  seats: BracketSeat[];
}

/** The same with its competition's part of the bracket. */
export interface SlotBracketSeats extends SlotSeats {
  sportLeagueCompetitionId: string;
  /** Where its competition's field comes from (10h.2d). */
  fieldSource: CompetitionFieldSource;
}

/** The seats of some Season slots, with the seed groups of their competitions and their play-in slots' links. */
export interface SlotBrackets {
  slots: SlotBracketSeats[];
  /** Each naming its competition, in group order within it. */
  seedGroups: Array<EventSeedGroup & { sportLeagueCompetitionId: string }>;
  playInLinks: PlayInLink[];
}

/** A Season's team, by participant, with its Season conference (null: none, #2336). */
export interface SeasonTeamPlace {
  participantId: string;
  conferenceId: string | null;
}

/** One Season slot of a competition as its seats' bracket reads it: how it is played, and what its round is called. */
export interface SeasonCompetitionSlot extends BracketSlot {
  name: string | null;
  weekNumber: number | null;
}

/**
 * What the sport catalog holds of a Season slot's seats as a root admin sets them (#2182, #2053):
 * every seat of its competition this Season (a team holds one of them at most), its competition's
 * seed groups and the Season's teams. The event on the slot, the teams' names and what the league's
 * provider sends are their owners' (`SeasonSlotSeatsReader` joins them).
 */
export interface SeasonSlotSeatRows {
  sportLeagueId: string;
  /** The slot's kind: only a PLAY_IN slot takes play-in links (10h.2f.2). */
  slotKind: SlotKind;
  /** Every Season slot of the competition that `seats` are on, in play order: what its bracket is built from (#3407), and which kind of slot a play-in link's seat is on. */
  competitionSlots: SeasonCompetitionSlot[];
  /** The Season competition the slot is in, and its competition: what a seed group's Season name is keyed by (10h.2f). */
  sportLeagueSeasonCompetitionId: string;
  sportLeagueCompetitionId: string;
  seats: BracketSeat[];
  /**
   * The seats whose group the Season sets with the team (10h.3a): their definition seat has a seed
   * and no group (a World Cup third's). Every other seat's group is its definition's.
   */
  seasonGroupSeatIds: ReadonlySet<string>;
  /**
   * Every play-in link of the slot's Season competition in scope (10h.2f.2), and every link into a
   * seat in scope from any slot (#2423): a seat one fills holds no team of its own, nor a second link.
   */
  playInLinks: PlayInLink[];
  /** Every seed group of the slot's competition, in group order, with its name this Season. */
  seedGroups: SeasonSeedGroup[];
  teams: SeasonTeamPlace[];
  /** The provider mapping the league's events sync reads (#3288), with the Season's own id at it (null while it has none); null for a league with none. */
  eventsMapping: { sportLeagueProviderMappingId: string; providerLeagueId: string; providerSeasonId: string | null } | null;
}

/** A first-round pair of a Season slot whose two seats are both filled, by the teams' participants. */
export interface SeatedPair {
  seasonSlotId: string;
  participantIds: readonly [string, string];
}

/** A league's conference, with its divisions. */
export interface ConferencePlace {
  id: string;
  name: string;
  divisionIds: string[];
}

export interface BracketSeatRepository {
  /**
   * These Season slots' seats, each naming its slot, in one read however many; a slot with no seat
   * has none in the answer, and no slots read nothing. Called by: `SportEventBracketService`, with the slots of the bracket it holds, for
   * the teams entering a reseeded round on a bye (#2749); `OfferingParticipantsReader`, for the teams a contest on the slots covers (#3453).
   * Don't use for: how a slot is played, its seed groups, play-in links or field source (`findSlotBrackets`).
   */
  findSlotSeats(seasonSlotIds: readonly string[]): Promise<BracketSeat[]>;
  /**
   * The published bracket's seats of each competition these slot definitions are in, by competition
   * id: every seat of the competition, timeless, whichever of its slots was named. A competition with
   * no seat has no entry, and no definitions read nothing. One read.
   * Called by: `SportLeagueService.updateSportLeague`, to count each tier of a full field (#4367).
   * Don't use for: a Season's seats, which hold its teams (`findSlotSeats`).
   */
  findPublishedSeatsOfCompetitions(slotDefinitionIds: readonly string[]): Promise<ReadonlyMap<string, PlayoffFieldSeat[]>>;
  /**
   * These Season slots' seats with their competitions' field source and seed groups and their
   * play-in links: three statements at most, however many slots, and one when none has a seat, which
   * answers no group or link. Called by: `EventBracketSeatsReader`.
   * Don't use for: the seats alone (`findSlotSeats`); where an event's field comes from (`isEventSeatsFed`).
   */
  findSlotBrackets(seasonSlotIds: readonly string[]): Promise<SlotBrackets>;
  /**
   * Whether the event's field comes from its seats (10h.2d): one of its slots has a seat, in a
   * competition whose field source is SEATS. Called by: `BracketSeatService`.
   * Don't use for: the seats (`findSlotSeats`).
   */
  isEventSeatsFed(sportEventId: string): Promise<boolean>;
  /**
   * Sets each seat's team and its time, and each Season-set group (10h.3a), all or none. A seated
   * event's field reads its seeds from the seats (10h.2c.5). `jobs`, what follows the seats
   * changing (#3896), are written in the caller's unit of work.
   */
  setTeams(teams: readonly BracketSeatTeam[], groups: readonly SeasonSeatGroup[], jobs: readonly BackgroundJobRequest[]): Promise<void>;
  /**
   * The pairs of these Season slots' seats that are both filled, one per match: the matches the
   * seats already name. One read; none for no slots. Called by: `SeasonSlotSeatsReader`, placing a
   * feed's game that names no round.
   * Don't use for: a seat whose match has one team, or a stored match (`SlotPlayReader.findPairedMatches`).
   */
  findSeatedPairs(seasonSlotIds: readonly string[]): Promise<SeatedPair[]>;
  /**
   * What setting a Season slot's seats needs of the sport catalog; null for a slot that does not
   * exist. A fixed number of statements however many seats and teams. The seats are those of the
   * slot's competition in scope, which `sportEventId`, the event that plays the slot, narrows for a
   * test slot. Called by: `SeasonSlotSeatsReader`.
   * Don't use for: an event's bracket (`findSlotBrackets`).
   * Cases:
   * - real-slot: a real slot reads every real slot of its Season competition, leaving test slots out
   * - test-event-slot: a test slot with a test event reads that event's slots alone
   * - lone-test-slot: a test slot no event plays yet reads its own seats alone
   */
  findForSeasonSlot(seasonSlotId: string, sportEventId: string | null): Promise<SeasonSlotSeatRows | null>;
  /**
   * The league's conferences, each with its divisions, in one read. Called by: the Season team
   * writer (`writeSeasonTeams`).
   * Don't use for: a provider's codes for them (`ProviderDefinitionMappingRepository.findConferenceCodes`).
   */
  findConferences(sportLeagueId: string): Promise<ConferencePlace[]>;
  /**
   * Gives each of these teams its Season row unless it has one (#2336): a team's row, once
   * written, stands, here as against a concurrent writer. Answers the rows this write added, by
   * their teams' participant ids. A fixed number of statements however many teams.
   */
  addSeasonTeams(target: { sportLeagueId: string; sportLeagueSeasonId: string }, rows: readonly SeasonTeamRow[]): Promise<string[]>;
  /**
   * Each of these Seasons' teams, by the teams' participant ids, by Season id, in one read; a Season
   * with none is left out, and no ids read nothing.
   * Returns: participant ids alone.
   * Called by: `seasonPoolValues`, which checks a whole-Season pool holds exactly them.
   * Don't use for: a draw over a Season, which deals Season team ids (`findSeasonTeamIds`).
   */
  findSeasonTeamParticipantIds(sportLeagueSeasonIds: readonly string[]): Promise<ReadonlyMap<string, string[]>>;
  /** The Season's teams, by their Season team ids (#2971): what a draw over a whole Season deals. One read. */
  findSeasonTeamIds(sportLeagueSeasonId: string): Promise<string[]>;
  /**
   * These teams' rows in the Season's team list (#2337), as Season team id by the team's
   * participant id: a team the Season does not list is not in it. One read.
   * Called by: the roster sync (`LeagueRosterSync`) and the player rows of an event's field
   * (`writePlayerFieldRows`), which know the teams by participant, and a member's pick in a
   * whole-Season contest (`ContestEntryPickService`).
   * Don't use for: every team of the Season (`findSeasonTeamIds`).
   */
  findSeasonTeamIdsOf(sportLeagueSeasonId: string, participantIds: readonly string[]): Promise<Map<string, string>>;
  /**
   * The participant of each of these Season teams, by Season team id. One read; none for no ids.
   * Called by: `RosterPicks`, for the teams whole-Season picks are of.
   * Don't use for: a Season's teams by participant (`findSeasonTeamIdsOf`).
   */
  findParticipantIdsOfTeams(sportLeagueSeasonTeamIds: readonly string[]): Promise<Map<string, string>>;
  /**
   * Whether the Season has any team row yet (#2907).
   * Don't use for: whether an event's field comes from its seats (`isEventSeatsFed`).
   */
  hasSeasonTeams(sportLeagueSeasonId: string): Promise<boolean>;
  /**
   * Writes these seed groups' names this Season, all or none (10h.2f): a name set or replaced, a
   * null name's row removed. Groups left out keep theirs. One statement per group named.
   */
  setSeasonSeedGroupNames(target: { sportLeagueSeasonCompetitionId: string; sportLeagueCompetitionId: string }, names: readonly SeasonSeedGroupName[]): Promise<void>;
  /**
   * Replaces a PLAY_IN Season slot's links (10h.2f.2), with the jobs that follow them (#3896), in the
   * caller's unit of work. The stored play-in matches they re-apply to are the events owner's
   * (`SlotPlayWriter.setPlayInAdvances`), and the picks they void the contests'
   * (`SeatPickVoidWriter`). Called by: `BracketSeatService`.
   */
  setPlayInLinks(target: { seasonSlotId: string; sportLeagueSeasonCompetitionId: string }, links: readonly PlayInLink[], jobs: readonly BackgroundJobRequest[]): Promise<void>;
  /**
   * Copies the definition's play-in links (#2369) between the test slots of each group (#3693): the
   * slots one test event plays, which are a bracket of their own. A link whose main-round slot the
   * group does not hold yet waits for the document that names it, and one already copied is
   * skipped; a real slot in a group is left alone. Called by: `SeasonSlotDatesService`, as a synced
   * event takes slots.
   * Don't use for: the links a root admin sets (`setPlayInLinks`).
   */
  linkTestPlayInSlots(groups: ReadonlyArray<readonly string[]>): Promise<void>;
}
