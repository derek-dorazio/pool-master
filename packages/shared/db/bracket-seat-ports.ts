/**
 * The port for a postseason event's bracket seats (#2182): what the bracket is built from, and
 * what setting a seat's team writes. Seats belong to the event's Season slots.
 */
import type { BracketSeat, CompetitionFieldSource, PlayInLink, ProviderCode, ProviderPlayoffSeeds, ProviderRowRef, SlotKind, SlotPairing } from '../domain';

/** One round of the event, the Season slot it is played in, and how that slot's winners pair next. */
export interface EventBracketRound {
  roundNumber: number;
  seasonSlotId: string;
  slotKind: SlotKind;
  pairing: SlotPairing;
}

/** A seed group of the event's competition, and the conference whose teams it seeds (null: the whole league). */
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

/** What the event's bracket is built from: its rounds, their Season seats, and its seed groups. */
export interface EventBracketSeats {
  rounds: EventBracketRound[];
  /** Each seat with `slotId` the Season slot it is on. */
  seats: BracketSeat[];
  seedGroups: EventSeedGroup[];
  /** Where its competition's field comes from (10h.2d): SEATS, the seated teams are the field. */
  fieldSource: CompetitionFieldSource;
  /** Its PLAY_IN slots' links this Season (10h.2f.2), `slotId` the play-in Season slot. */
  playInLinks: PlayInLink[];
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
 * One match of a Season slot and the provider's feed ids of the two teams holding it (#2182): a
 * first-round pair of seats both filled, or a stored match whose two sides are set.
 */
export interface BracketMatchHolder {
  seasonSlotId: string;
  teamFeedIds: readonly [string, string];
}

/** A team of the Season a seat can take, with its Season conference (null: none, #2336). */
export interface SeasonSeatTeam {
  participantId: string;
  name: string;
  conferenceId: string | null;
  /** Its feed id at the league's selected provider, which the provider's seeds name it by; null without one. */
  feedId: string | null;
}

/**
 * A Season slot's seats as a root admin sets them before or after its event exists (#2182, #2053):
 * every seat of its competition this Season (a team holds one of them at most), its competition's
 * seed groups, the Season's teams, and the event on the slot, if one plays it yet.
 */
export interface SeasonSlotBracketSeats {
  seasonSlotId: string;
  sportLeagueId: string;
  /** The slot's kind: only a PLAY_IN slot takes play-in links (10h.2f.2). */
  slotKind: SlotKind;
  /** The kind of each Season slot of the competition that `seats` are on, by Season slot id: a play-in link's seat is a main-round one. */
  slotKinds: ReadonlyMap<string, SlotKind>;
  /** The event playing the slot, and whether it is still a draft; null while no event plays it. */
  event: { id: string; isDraft: boolean } | null;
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
  teams: SeasonSeatTeam[];
  /**
   * Whether the league's selected provider sends its playoff seeds (#2182, 10h.2c.4), which a root
   * admin then loads; NOT_SENT for a league with no selected provider.
   */
  providerSeeds: ProviderPlayoffSeeds;
  /** The provider's own id for the Season at the league's selected provider; null while it has none. */
  providerSeasonId: string | null;
  /** The league's selected provider, which a seed load's findings name; null for a league with none. */
  provider: ProviderRowRef | null;
  /**
   * The seed group each of the selected provider's group values names (10h.3a, the feed's "A" to
   * GROUP_A), by value: what a seed the feed sends in a group is seated by. Empty for a league whose
   * seeds have no groups.
   */
  providerGroupValues: ReadonlyMap<string, string>;
  /**
   * The selected provider's group values the league's other competitions map (#3398): the
   * provider's seeds read is league-wide, so a value one of these holds is another competition's
   * group, not one this competition's load leaves unmapped.
   */
  providerGroupValuesOfOtherCompetitions: ReadonlySet<string>;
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

/** A provider's code for a conference or division, on the league provider mapping that names it. */
export interface ConferenceCode {
  providerCode: string;
  sportLeagueProviderMappingId: string;
}

/** A conference with its codes and its divisions' codes at one provider (`BracketSeatRepository.findConferenceCodesAt`). */
export interface ConferenceCodes {
  id: string;
  name: string;
  providerCodes: readonly ConferenceCode[];
  divisions: ReadonlyArray<{ id: string; providerCodes: readonly ConferenceCode[] }>;
}

/** A Season team as a root admin reads it back after setting the Season's teams. */
export interface SeasonTeamView extends SeasonTeamRow {
  name: string;
}

/**
 * What a root admin's write of a Season's teams is checked against (10h.2c.5): the Season's league,
 * which of the named participants are that league's teams, and the league's conferences with their
 * divisions; null for a Season that does not exist.
 */
export interface SeasonTeamsTarget {
  sportLeagueId: string;
  teamIds: ReadonlySet<string>;
  divisionsOf: ReadonlyMap<string, ReadonlySet<string>>;
}

/**
 * A play-in match's new advance columns on the event's stored bracket (10h.2f.2): where its winner
 * and loser go now, by the stored match ids; each null where its link is gone.
 */
export interface PlayInMatchAdvances {
  sportEventRoundMatchId: string;
  advancesToMatchId: string | null;
  advancesToSideNumber: number | null;
  loserAdvancesToMatchId: string | null;
  loserAdvancesToSideNumber: number | null;
}

export interface BracketSeatRepository {
  /** The event's rounds, seats and groups; null for an event none of whose slots has a seat. */
  findForEvent(sportEventId: string): Promise<EventBracketSeats | null>;
  /**
   * Each event's rounds, seats and groups as `findForEvent` reads one, in the same statements
   * however many events (#3836): an event none of whose slots has a seat, or that does not exist,
   * has no entry.
   */
  findForEvents(sportEventIds: readonly string[]): Promise<ReadonlyMap<string, EventBracketSeats>>;
  /**
   * The event's rounds and seats alone, in one statement (#2749): what its reseeded byes are read
   * from, for a caller that needs no groups, play-in links or match groups. Null as `findForEvent`.
   */
  findSeatsForEvent(sportEventId: string): Promise<Pick<EventBracketSeats, 'rounds' | 'seats'> | null>;
  /**
   * Sets each seat's team and its time, and each Season-set group (10h.3a), all or none. A seated
   * event's field reads its seeds from the seats (10h.2c.5).
   */
  setTeams(teams: readonly BracketSeatTeam[], groups: readonly SeasonSeatGroup[]): Promise<void>;
  /**
   * Each match of these Season slots (of the one Season) whose two teams are known, with their feed ids at the
   * provider the league's selected provider mapping names: the seats of a match both filled, and every stored match of an event on one of the
   * slots with both sides set. A team the provider has no mapping for leaves its match out. A
   * fixed number of statements however many slots, seats and matches.
   */
  findMatchHolders(sportLeagueSeasonId: string, seasonSlotIds: readonly string[], sportLeagueProviderMappingId: string): Promise<BracketMatchHolder[]>;
  /**
   * A Season slot's seats with what setting them needs; null for a slot that does not exist. A
   * fixed number of statements however many seats and teams. The seats are those of the slot's
   * competition in scope:
   * Cases:
   * - real-slot: a real slot reads every real slot of its Season competition, leaving test slots out
   * - test-event-slot: a test slot with a test event reads that event's slots alone
   * - lone-test-slot: a test slot no event plays yet reads its own seats alone
   */
  findForSeasonSlot(seasonSlotId: string): Promise<SeasonSlotBracketSeats | null>;
  /** The Season's league, the named participants that are its teams, and its conferences; one read each. */
  findSeasonTeamsTarget(sportLeagueSeasonId: string, participantIds: readonly string[]): Promise<SeasonTeamsTarget | null>;
  /**
   * Writes these teams' Season rows, all or none: a new team's row created, a team in another
   * conference or division moved. Teams left out keep their rows. Answers every team of the Season.
   */
  setSeasonTeams(target: { sportLeagueId: string; sportLeagueSeasonId: string }, rows: readonly SeasonTeamRow[]): Promise<SeasonTeamView[]>;
  /**
   * The league's conferences, each with its name, its codes at the provider and its divisions'
   * codes there (#2052), in one read: what a sync places a team by. Every conference is listed,
   * one the provider codes no value for with no codes.
   */
  findConferenceCodesAt(sportLeagueId: string, providerCode: ProviderCode): Promise<ConferenceCodes[]>;
  /**
   * Gives each of these teams its Season row unless it has one (#2336): a team's row, once
   * written, stands, here as against a concurrent writer. Answers the rows this write added, by
   * their teams' participant ids. A fixed number of statements however many teams.
   */
  addSeasonTeams(target: { sportLeagueId: string; sportLeagueSeasonId: string }, rows: readonly SeasonTeamRow[]): Promise<string[]>;
  /** The Season's teams, by their Season team ids (#2971): what a draw over a whole Season deals. One read. */
  findSeasonTeamIds(sportLeagueSeasonId: string): Promise<string[]>;
  /** Whether the Season has any team row yet (#2907). */
  hasSeasonTeams(sportLeagueSeasonId: string): Promise<boolean>;
  /**
   * Writes these seed groups' names this Season, all or none (10h.2f): a name set or replaced, a
   * null name's row removed. Groups left out keep theirs. One statement per group named.
   */
  setSeasonSeedGroupNames(target: { sportLeagueSeasonCompetitionId: string; sportLeagueCompetitionId: string }, names: readonly SeasonSeedGroupName[]): Promise<void>;
  /**
   * Replaces a PLAY_IN Season slot's links (10h.2f.2) and re-applies them to the stored play-in
   * matches of the event playing it, all in one transaction: every given match's advance columns
   * cleared, then set; and every pick still standing of a re-pointed seat voided
   * (PLAY_IN_LINK_CHANGED). Answers how many picks it voided. A fixed number of statements, but
   * one per match re-applied.
   */
  setPlayInLinks(
    target: { seasonSlotId: string; sportLeagueSeasonCompetitionId: string },
    links: readonly PlayInLink[],
    advances: readonly PlayInMatchAdvances[],
    seatPickVoids: PlayInSeatPickVoids | null,
  ): Promise<number>;
}

/** The picks a link correction voids (10h.2f.2): those of the seats it re-points, at a time. */
export interface PlayInSeatPickVoids {
  seasonSeatIds: readonly string[];
  at: Date;
}
