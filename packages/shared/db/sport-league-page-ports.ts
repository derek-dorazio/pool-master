/**
 * What the root admin's League, structure, Seasons and Event pages (#1865) ask the owners of their
 * rows (#3994). Each answers from its own tables, with another owner's rows by id;
 * `SportLeaguePageReader` (sport catalog module) joins them.
 */
import type {
  LeaguePhase,
  SeasonScheduleState,
  SeasonSlotEvent,
  SeasonCompetitionStatus,
  SportEventParticipantStatus,
  SportLeagueCompetitionDefinition,
  SportLeagueConference,
  SportLeagueConferenceDivision,
  SportLeaguePhaseDefinition,
  SportLeaguePosition,
  SportLeagueSeason,
  SportLeagueSeasonSlot,
  SportLeagueSlotDefinition,
} from '../domain';
import type { SportLeaguePageEvent, SyncMappingRef } from './sport-catalog-ports';

/** A slot definition without the providers' values for it, which are the provider data's. */
export type SlotDefinitionRow = Omit<SportLeagueSlotDefinition, 'providerMappings'>;
/** A competition definition with its slots. */
export interface CompetitionDefinitionRow extends Omit<SportLeagueCompetitionDefinition, 'slots'> {
  slots: SlotDefinitionRow[];
}
/** A phase definition with its competitions. */
export interface PhaseDefinitionRow extends Omit<SportLeaguePhaseDefinition, 'competitions'> {
  competitions: CompetitionDefinitionRow[];
}

/** A Season's id at one provider mapping of its league. */
export interface SeasonProviderIdAtMapping {
  id: string;
  sportLeagueProviderMappingId: string;
  providerLeagueId: string;
  providerSeasonId: string;
}
/** A Season slot with how many bracket seats it has. */
export interface PageSeasonSlotRow extends SportLeagueSeasonSlot {
  bracketSeatCount: number;
}
/** A Season's competition, its champion by id. */
export interface PageSeasonCompetitionRow {
  id: string;
  sportLeagueCompetitionId: string;
  code: string;
  orderIndex: number;
  status: SeasonCompetitionStatus;
  championParticipantId: string | null;
  slots: PageSeasonSlotRow[];
}
export interface PageSeasonPhaseRow {
  id: string;
  phase: LeaguePhase;
  isSynced: boolean;
  status: SeasonCompetitionStatus;
  competitions: PageSeasonCompetitionRow[];
}
export interface PageSeasonRow extends SportLeagueSeason {
  scheduleState: SeasonScheduleState | null;
  providerIds: SeasonProviderIdAtMapping[];
  phases: PageSeasonPhaseRow[];
}
/** A league's Seasons, and which is its current one. */
export interface LeagueSeasonRows {
  currentSeasonId: string | null;
  seasons: PageSeasonRow[];
}

/** A position without the providers' codes for it. */
export type PositionRow = Omit<SportLeaguePosition, 'providerCodes'>;
/** A conference with its divisions, without the providers' codes for them. */
export interface ConferenceRow extends Omit<SportLeagueConference, 'providerCodes' | 'divisions'> {
  divisions: Array<Omit<SportLeagueConferenceDivision, 'providerCodes'>>;
}

/**
 * The sport catalog owner's answers to the League page: one league's definitions and Seasons, whole.
 * Called by: `SportLeaguePageReader`.
 * Don't use for: one definition, slot or Season (`SlotDefinitionReader`, `SportLeagueSeasonRepository`).
 */
export interface SportLeagueStructureReader {
  /** The league's phases, competitions and slot definitions, in no order; null for no such league. Four reads. */
  findStructure(sportLeagueId: string): Promise<PhaseDefinitionRow[] | null>;
  /** The league's Seasons with their phases, competitions and slots, in no order; null for no such league. Six reads. */
  findSeasons(sportLeagueId: string): Promise<LeagueSeasonRows | null>;
  /** The league's positions, by display order; null for no such league. */
  findPositions(sportLeagueId: string): Promise<PositionRow[] | null>;
  /** The league's conferences with their divisions, by display order; null for no such league. */
  findConferences(sportLeagueId: string): Promise<ConferenceRow[] | null>;
  /** Every provider mapping of the league, read by a sync or not: what a definition's codes are under. Don't use for: the mapping a sync reads (`SportLeagueRepository.findSyncRows`). */
  findMappings(sportLeagueId: string): Promise<SyncMappingRef[]>;
}

/** An event as its League and Event pages read it, with its Season slots by id. */
export interface SportLeaguePageEventRow extends Omit<SportLeaguePageEvent, 'isTestData' | 'slots' | 'kindSyncProviders'> {
  sportLeagueId: string;
  seasonSlotIds: string[];
  /** Whether a provider naming our own keys can name it (`NAMED_AT_OUR_KEYS`). */
  namedAtOurKeys: boolean;
}

/** A player row of an event's field, with the player and their team by id. */
export interface PlayerFieldRowIds {
  sportEventParticipantId: string;
  participantId: string;
  status: SportEventParticipantStatus;
  teamSportEventParticipantId: string;
  teamId: string;
}

/**
 * The events owner's answers to the League, Seasons and Event pages.
 * Called by: `SportLeaguePageReader`.
 * Don't use for: a contest's or a member's read of an event (`SportEventRepository`).
 */
export interface SportLeagueEventReader {
  /**
   * Every event of the league, by start then id.
   * Don't use for: one event (`findEvent`).
   */
  findEventsOfLeague(sportLeagueId: string): Promise<SportLeaguePageEventRow[]>;
  /**
   * One event; null for none.
   * Don't use for: a league's events (`findEventsOfLeague`).
   */
  findEvent(sportEventId: string): Promise<SportLeaguePageEventRow | null>;
  /** The league and Season one event is of; null for no such event. Don't use for: anything else of the event (`findEvent`). */
  findEventSeason(sportEventId: string): Promise<Pick<SportLeaguePageEventRow, 'sportLeagueId' | 'sportLeagueSeasonId'> | null>;
  /** These events as a Season slot shows the one playing it, by id; one that is gone is left out. */
  findSlotEvents(sportEventIds: readonly string[]): Promise<SeasonSlotEvent[]>;
  /** The event's player rows, in no order. Don't use for: the teams' or the field's own rows (`SportEventParticipantRepository.findBySportEvent`). */
  findPlayerRows(sportEventId: string): Promise<PlayerFieldRowIds[]>;
  /** Each player row's tier number in the slot's player set, null for one placed in no tier; a row the set does not hold is absent. */
  findPlayerTierNumbers(sportEventId: string, seasonSlotId: string): Promise<ReadonlyMap<string, number | null>>;
}
