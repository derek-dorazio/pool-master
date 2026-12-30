/**
 * What the championship, the cups and the history ask of the Seasons and their slots (#3998): the
 * sport catalog owner's reader for them, and the events owner's for the events on those slots.
 */
import type { ChampionshipYearSeasonSlots, EventNameFields, SeasonScheduleState, SeasonSlotStatus, SlotKind, UnfinishedYearSlot, LeaguePhase } from '../domain';

/** What names a Season: its own name, its year and its sports league. */
export interface SeasonIdentity {
  id: string;
  /** "2025-26". */
  name: string;
  championshipYear: number;
  sportLeagueId: string;
  sportLeagueName: string;
}

/** A slot definition a contest covers, as its perpetual trophy is keyed and named by (#2024). */
export interface TrophySlotDefinition {
  id: string;
  /** The league's proper name for the slot, such as "Masters"; null when it has none. */
  name: string | null;
  /** `SportLeagueCompetitionSlot.awardsTrophy`: whether winning the slot wins a trophy. */
  awardsTrophy: boolean;
}

/** A trophy's slot definition with its place in play (`compareCoveredSlots`). */
export interface PlacedTrophySlotDefinition extends TrophySlotDefinition {
  key: string;
  slotKind: SlotKind;
  weekNumber: number | null;
  phase: LeaguePhase;
  competitionOrderIndex: number;
}

/** A Season's slots as its championship year's settle date reads them, but for its provider league's correction window, which that league's owner answers. */
export interface SettleSeasonSlots extends Omit<ChampionshipYearSeasonSlots, 'statCorrectionHours'> {
  sportLeagueSeasonId: string;
  championshipYear: number;
  sportLeagueId: string;
  /** The provider league its scores sync reads; null for a sport league no provider syncs. */
  scoresProviderLeagueId: string | null;
}

/** The Seasons and slots of a league's open championship years. */
export interface OpenYearSlotsAsked {
  leagueId: string;
  /** The Seasons the league has a counted contest in. */
  sportLeagueSeasonIds: readonly string[];
  /** The league's closed years, whose contests hold no test slot open. */
  closedYears: readonly number[];
}

/**
 * One real Season slot a cup's definition can cover (#2036): what crowning waits on and when a cup
 * is expected to crown. Test slots are left out; no cup waits on them.
 */
export interface CupSeasonSlot {
  id: string;
  /** Its slot definition, which a LISTED_SLOTS cup lists. */
  slotDefinitionId: string;
  status: SeasonSlotStatus;
  /** When its last Game ends, else its published window's end; null while neither is known. */
  endsAt: Date | null;
  /** The calendar day it is played until ("2026-02-08"), when its end states that day alone; null when it states a time, or nothing. */
  lastDay: string | null;
}

/**
 * A Season as a cup's crowning reads it (#2644): whether its schedule is complete, and its real
 * slots. An all-slots cup crowns only once the schedule is complete and every slot has finished.
 */
export interface CupSeason {
  sportLeagueSeasonId: string;
  /** Whether its schedule is complete (`SportLeagueSeason.scheduleState`); null while no source has said. */
  scheduleState: SeasonScheduleState | null;
  slots: CupSeasonSlot[];
}

/** The Seasons and their slots, as a championship year, a cup and a trophy ask about them. */
export interface ChampionshipSeasonReader {
  /**
   * What each of these Seasons is called, with its year and sports league, by Season id: what names
   * a cup, a final contest's sports league, a trophy's runs and an unfinished Clutch Card's league.
   * An id with no Season is left out, and no ids read nothing.
   * Returns: each Season's own columns and its sports league's name.
   * Don't use for: a Season's name alone (`SportLeagueSeasonRepository.findSeasonNames`), or its
   * sports league's id alone (`findSportLeagueIds`).
   */
  findIdentities(sportLeagueSeasonIds: readonly string[]): Promise<ReadonlyMap<string, SeasonIdentity>>;
  /**
   * The sports league each of these Seasons is one of, by Season id: what counts by Season are
   * summed by league with. An id with no Season is left out, and no ids read nothing. One read.
   * Called by: `ClutchCardOfferingReader`, for the leagues a provider's player stats edit would stop.
   * Returns: one sports league id a Season.
   * Don't use for: naming the league (`findIdentities`).
   */
  findSportLeagueIds(sportLeagueSeasonIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /**
   * The Season before each of these in its sports league's order, by Season id: the next lower
   * championship year, so a skipped Season is no gap, and no entry for a league's first. What a
   * recurring contest's run of wins goes on from.
   * Returns: one Season id a Season.
   * Don't use for: which sports league a Season is one of (`findSportLeagueIds`).
   */
  findPreviousIds(sportLeagueSeasonIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /**
   * Which slot definition each of these Season slots plays, by slot id: what a cup's definition
   * lists (`contestCountsInCup`). No ids read nothing.
   * Returns: one definition id a slot.
   * Don't use for: naming or ordering them (`findTrophyDefinitions`).
   */
  findSlotDefinitionIds(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /**
   * The definition each of these Season slots plays, by slot id, with what a perpetual trophy is
   * keyed and named by and its place in play. No ids read nothing.
   * Returns: each definition's own columns and its competition's place.
   * Don't use for: a cup's count, which reads the id alone (`findSlotDefinitionIds`).
   */
  findTrophyDefinitions(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, PlacedTrophySlotDefinition>>;
  /**
   * Each Season of these championship years with its real slots counted and their latest end: what
   * a year's settle date is worked out from, through `SettleSeasons`. Cancelled slots are left out;
   * a year with no Season has no row. Two reads however many years.
   * Returns: one row a Season; never its slots.
   */
  findSettleSlots(championshipYears: readonly number[]): Promise<SettleSeasonSlots[]>;
  /**
   * Of each of these Seasons, the slots still to finish that can be its last in play (its last
   * competition's last kind of slot, and of weeks the latest): what the league's calendar names as
   * holding an open year. Synced slots, and a test slot one of the league's counted contests covers.
   * Returns: each slot with its place in play and its sports league's name.
   * Due: a draft's covered slot lock passes (#3078): the lock is a time no status holds, and the draft stops counting then.
   */
  findLastUnfinishedSlots(asked: OpenYearSlotsAsked, now: Date): Promise<UnfinishedYearSlot[]>;
  /**
   * The championship years the active sport leagues' current Seasons are in, each once, earliest
   * first: every sport league's, as a league with no contests has none of its own.
   * Returns: year numbers.
   */
  findCurrentYears(): Promise<number[]>;
  /**
   * These Seasons, each with whether its schedule is complete and its real slots with their status
   * and end (#2644): what a cup's crowning waits on. Every slot of each Season, which the cup reader
   * narrows to the ones a cup covers. One read; a Season not found is left out.
   * Returns: each Season's state and its slots' own columns; not the events on them.
   */
  findCupSeasons(sportLeagueSeasonIds: readonly string[]): Promise<CupSeason[]>;
  /**
   * Which of these Season slots and Seasons are in a championship year that takes no change any
   * more, in one read of each kind asked, however many: `FrozenPlaces` joins the events' to it.
   * Returns: the ids of the frozen ones.
   * Don't use for: one row's answer (`ChampionshipYearRepository.isFrozen`).
   */
  findFrozen(places: { seasonSlotIds: readonly string[]; sportLeagueSeasonIds: readonly string[] }): Promise<{ seasonSlotIds: ReadonlySet<string>; sportLeagueSeasonIds: ReadonlySet<string> }>;
}

/** The event that plays a Season slot, named. */
export interface SlotEventName {
  sportEventId: string;
  name: EventNameFields;
}

/** The events on the Season slots a contest or a cup covers, and which events are of a frozen year. */
export interface ChampionshipEventReader {
  /**
   * The event that plays each of these Season slots and its name, by slot id; a slot with no event
   * yet is left out, and no ids read nothing: what names a perpetual trophy, and the slot an open
   * cup is expected to crown after.
   * Returns: one event name a slot.
   * Don't use for: when the events start (`findStartsOnSlots`), or events known by id
   * (`EventNameReader.findNamed`).
   */
  findNamesOnSlots(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, SlotEventName>>;
  /**
   * When the event that plays each of these Season slots starts, by slot id; a slot with no event
   * yet is left out, and no ids read nothing: when a contest of a cup first starts.
   * Returns: one date a slot.
   * Don't use for: what the events are called (`findNamesOnSlots`).
   */
  findStartsOnSlots(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, Date>>;
  /**
   * Which of these events are in a championship year that takes no change any more, in one read
   * however many: `FrozenPlaces` joins the slots' and Seasons' to it. No ids read nothing.
   * Returns: the ids of the frozen ones.
   * Don't use for: one event's answer (`ChampionshipYearRepository.isFrozen`).
   */
  findFrozen(sportEventIds: readonly string[]): Promise<ReadonlySet<string>>;
}
