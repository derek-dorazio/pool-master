/**
 * A Season's slots as its events sync places a feed's games in them (#2005). A slot, its competition
 * and its dates are the sport catalog's; the event on it and whether its Games date it the events';
 * how the provider names it the provider data's; whether a contest setup lists it the contests'; and
 * the feed's ids of its conference's teams the participants'. This joins them.
 */

import type {
  ContestConfigTemplateRepository,
  ProviderDefinitionMappingRepository,
  SlotPlayReader,
  SportLeagueParticipantProviderMappingRepository,
  SportLeagueSeasonRepository,
  TestSyncSlotRow,
} from '@poolmaster/shared/db';
import { EventGrouping, vendorPlace, type SyncSeasonSlot } from '@poolmaster/shared/domain';

/** What the events sync and the week poll sync read. */
export type SyncSlotsReads = Pick<SyncSlotsReader, 'findSyncSlots' | 'findTestSyncSlots'>;

export interface SyncSlotsReaderDeps {
  seasons: Pick<SportLeagueSeasonRepository, 'findSyncSlotRows' | 'findTestSyncSlotRows'>;
  slotPlays: Pick<SlotPlayReader, 'findSlotsDatedByGames'>;
  definitionMappings: Pick<ProviderDefinitionMappingRepository, 'findSlotPlacements'>;
  participantMappings: Pick<SportLeagueParticipantProviderMappingRepository, 'findEveryTeamFeedId'>;
  templates: Pick<ContestConfigTemplateRepository, 'findListedSlotDefinitionIds'>;
}

/** What a slot's event and the contest setups say of it, whichever kind of slot it is. */
type SlotUse = Pick<SyncSeasonSlot, 'sportEventId' | 'datedByGames' | 'coveredByTemplate'>;

export class SyncSlotsReader {
  constructor(private readonly deps: SyncSlotsReaderDeps) {}

  /**
   * The Season's slots at a provider mapping of its league, test slots left out, by id. A fixed
   * number of reads however many slots. Called by: the events sync (`SportEventService`) and
   * `WeekPollSync`.
   * Don't use for: test slots (`findTestSyncSlots`).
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
   * event of its own. Called by: the events sync (`SportEventService`) and `WeekPollSync`.
   * Don't use for: the Season's real slots (`findSyncSlots`).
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

  /** The event on each slot and whether a contest setup lists it, each asked once for all of them: the slots of one Season, so of one league. */
  private async usesOf(rows: readonly TestSyncSlotRow[]): Promise<(row: Pick<TestSyncSlotRow, 'seasonSlotId' | 'slotDefinitionId'>) => SlotUse> {
    const [first] = rows;
    const [dated, listed] = await Promise.all([
      this.deps.slotPlays.findSlotsDatedByGames(rows.map((row) => row.seasonSlotId)),
      first === undefined ? new Set<string>() : this.deps.templates.findListedSlotDefinitionIds(first.sportLeagueId, rows.map((row) => row.slotDefinitionId)),
    ]);
    return (row) => {
      const play = dated.get(row.seasonSlotId);
      return { sportEventId: play?.sportEventId ?? null, datedByGames: play?.datedByGames ?? false, coveredByTemplate: listed.has(row.slotDefinitionId) };
    };
  }
}
