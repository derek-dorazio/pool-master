/**
 * A Season's slots as its events sync places a feed's games in them (#2005). A slot, its competition
 * and its dates are the sport catalog's; the event on it and whether its Games date it the events';
 * how the provider names it the provider data's; whether a contest setup lists it the contests'; and
 * the feed's ids of its conference's teams the participants'. This joins them.
 */

import type {
  ContestSetupRepository,
  DatedSlot,
  ProviderDefinitionMappingRepository,
  SlotPlayReader,
  SportLeagueParticipantProviderMappingRepository,
  SportLeagueSeasonRepository,
  TestSyncSlotRow,
  WeekPollSlotRow,
} from '@poolmaster/shared/db';
import { EventGrouping, vendorPlace, type SyncSeasonSlot } from '@poolmaster/shared/domain';

/** What the events sync and the week poll sync read, each its own. */
export type SyncSlotsReads = Pick<SyncSlotsReader, 'findSyncSlots' | 'findTestSyncSlots' | 'findTimedStartSlots' | 'findWeekPollSlots'>;

/** A slot a sync may ask its provider a timed start for (`timedStartCodes`). */
export type TimedStartSlot = Pick<SyncSeasonSlot, 'status' | 'startsAt' | 'startsAtPrecision' | 'linkedCode' | 'providerPlace'>;

/** A slot a sync may ask its provider a weekly poll for (`weekPollPlan`). */
export type WeekPollSlot = Pick<SyncSeasonSlot, 'seasonSlotId' | 'status' | 'startsAt' | 'providerPlace' | 'sportEventId' | 'datedByGames'> & Pick<WeekPollSlotRow, 'kindDefinition'>;

export interface SyncSlotsReaderDeps {
  seasons: Pick<SportLeagueSeasonRepository, 'findSyncSlotRows' | 'findTestSyncSlotRows' | 'findTimedStartSlotRows' | 'findWeekPollSlotRows'>;
  slotPlays: Pick<SlotPlayReader, 'findSlotsDatedByGames'>;
  definitionMappings: Pick<ProviderDefinitionMappingRepository, 'findSlotPlacements'>;
  participantMappings: Pick<SportLeagueParticipantProviderMappingRepository, 'findEveryTeamFeedId'>;
  templates: Pick<ContestSetupRepository, 'findSlotDefinitionIdsOfSetups'>;
}

/** What a slot's event and the contest setups say of it, whichever kind of slot it is. */
type SlotUse = Pick<SyncSeasonSlot, 'sportEventId' | 'datedByGames' | 'coveredByTemplate'>;

/** The event on a slot and whether its Games date it; neither for a free slot. */
const eventOn = (play: DatedSlot | undefined): Pick<SyncSeasonSlot, 'sportEventId' | 'datedByGames'> => ({ sportEventId: play?.sportEventId ?? null, datedByGames: play?.datedByGames ?? false });

export class SyncSlotsReader {
  constructor(private readonly deps: SyncSlotsReaderDeps) {}

  /**
   * The Season's slots at a provider mapping of its league, test slots left out, by id. A fixed
   * number of reads however many slots. Called by: the events sync's import
   * (`SportEventService.importProviderSeason`), which places a feed's games in them.
   * Don't use for: test slots (`findTestSyncSlots`); which slots to ask a timed start for
   * (`findTimedStartSlots`) or a poll for (`findWeekPollSlots`).
   */
  async findSyncSlots(sportLeagueSeasonId: string, sportLeagueProviderMappingId: string): Promise<SyncSeasonSlot[]> {
    const [rows, placements] = await Promise.all([
      this.deps.seasons.findSyncSlotRows(sportLeagueSeasonId, sportLeagueProviderMappingId),
      this.deps.definitionMappings.findSlotPlacements(sportLeagueProviderMappingId),
    ]);
    const [useOf, feedIds] = await Promise.all([
      this.usesOf(rows),
      this.deps.participantMappings.findEveryTeamFeedId(rows.flatMap((row) => row.conferenceTeamIds ?? []), sportLeagueProviderMappingId),
    ]);
    const feedIdsByTeam = new Map<string, string[]>();
    for (const { participantId, externalId } of feedIds) feedIdsByTeam.set(participantId, [...(feedIdsByTeam.get(participantId) ?? []), externalId]);
    return rows.map(({ sportLeagueId: _sportLeagueId, conferenceTeamIds, window, calendarWeek, ...row }) => {
      const placement = placements.get(row.slotDefinitionId);
      return {
        ...row,
        ...useOf(row),
        testSlot: false,
        eventGrouping: row.competitionGrouping,
        providerPlace: placement?.place ?? null,
        placedByWindow: placement?.byWindow ?? false,
        restOfPhase: placement?.byConfirmedGames ?? false,
        // A window or a week counts only where the provider places the slot by it (#2771).
        window: placement?.byWindow === true ? window : null,
        calendarWeek: placement?.byCalendarWeek === true ? calendarWeek : null,
        conferenceTeams: conferenceTeamIds === null ? null : new Set(conferenceTeamIds.flatMap((teamId) => feedIdsByTeam.get(teamId) ?? [])),
      };
    });
  }

  /**
   * The Season's test slots (#3290), only where the mapping's provider names our own keys: each is
   * placed by its own id, which the provider's document names it by, and by nothing else, as an
   * event of its own. Called by: the events sync's import (`SportEventService.importProviderSeason`).
   * Don't use for: the Season's real slots (`findSyncSlots`), or which weeks to ask a poll for
   * (`findWeekPollSlots`).
   */
  async findTestSyncSlots(sportLeagueSeasonId: string, sportLeagueProviderMappingId: string): Promise<SyncSeasonSlot[]> {
    const rows = await this.deps.seasons.findTestSyncSlotRows(sportLeagueSeasonId, sportLeagueProviderMappingId);
    const useOf = await this.usesOf(rows);
    return rows.map(({ sportLeagueId: _sportLeagueId, ...row }) => ({
      ...row,
      ...useOf(row),
      testSlot: true,
      // Its event's slots are the ones its document names (`providerEventGroupOf`), never its competition's; it is still named as theirs are (#3747).
      eventGrouping: EventGrouping.EVENT_PER_SLOT,
      providerPlace: vendorPlace(row.seasonSlotId),
      linkedCode: null,
      placedByWindow: false,
      restOfPhase: false,
      window: null,
      calendarWeek: null,
      conferenceTeams: null,
      confirmedGameIds: new Set<string>(),
    }));
  }

  /**
   * The Season's slots a sync may ask its provider a timed start for (#2781), test slots left out:
   * those scheduled with a start, each with the code or place the provider names it by. Called by:
   * the events sync (`SportEventService.timedStartCodesOf`), before its unit of work.
   * Don't use for: placing a feed's games in the slots (`findSyncSlots`).
   */
  async findTimedStartSlots(sportLeagueSeasonId: string, sportLeagueProviderMappingId: string): Promise<TimedStartSlot[]> {
    const [rows, placements] = await Promise.all([
      this.deps.seasons.findTimedStartSlotRows(sportLeagueSeasonId, sportLeagueProviderMappingId),
      this.deps.definitionMappings.findSlotPlacements(sportLeagueProviderMappingId),
    ]);
    return rows.map(({ slotDefinitionId, ...row }) => ({ ...row, providerPlace: placements.get(slotDefinitionId)?.place ?? null }));
  }

  /**
   * The Season's week slots a sync may ask its provider a poll for (#2165), each with its status,
   * its start, the place the provider names it by and the event on it with whether its Games date
   * it; a test slot too where the provider names our own keys, by its own id (#3290). Called by:
   * `WeekPollSync`.
   * Don't use for: placing a feed's games in the slots (`findSyncSlots`, `findTestSyncSlots`).
   */
  async findWeekPollSlots(sportLeagueSeasonId: string, sportLeagueProviderMappingId: string): Promise<WeekPollSlot[]> {
    const [rows, placements] = await Promise.all([
      this.deps.seasons.findWeekPollSlotRows(sportLeagueSeasonId, sportLeagueProviderMappingId),
      this.deps.definitionMappings.findSlotPlacements(sportLeagueProviderMappingId),
    ]);
    const dated = await this.deps.slotPlays.findSlotsDatedByGames(rows.map((row) => row.seasonSlotId));
    return rows.map(({ slotDefinitionId, testSlot, ...row }) => ({
      ...row,
      providerPlace: testSlot ? vendorPlace(row.seasonSlotId) : placements.get(slotDefinitionId)?.place ?? null,
      ...eventOn(dated.get(row.seasonSlotId)),
    }));
  }

  /** The event on each slot and whether a contest setup lists it, each asked once for all of them: the slots of one Season, so of one league. */
  private async usesOf(rows: readonly TestSyncSlotRow[]): Promise<(row: Pick<TestSyncSlotRow, 'seasonSlotId' | 'slotDefinitionId'>) => SlotUse> {
    const [first] = rows;
    const [dated, listed] = await Promise.all([
      this.deps.slotPlays.findSlotsDatedByGames(rows.map((row) => row.seasonSlotId)),
      first === undefined ? new Set<string>() : this.deps.templates.findSlotDefinitionIdsOfSetups(first.sportLeagueId, rows.map((row) => row.slotDefinitionId)),
    ]);
    return (row) => ({ ...eventOn(dated.get(row.seasonSlotId)), coveredByTemplate: listed.has(row.slotDefinitionId) });
  }
}
