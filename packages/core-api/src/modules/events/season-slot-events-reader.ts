/**
 * Season slots with the event that plays each: what a contest's coverage, a league's offerings and
 * the commissioner notices choose from. The slots are the sport catalog's and which event plays one
 * is the events owner's; this joins them.
 */

import type { CoverableSeasonSlotRow, CurrentSeasonSlotRow, SlotPlayReader, SportLeagueSeasonRepository } from '@poolmaster/shared/db';

/** The event that plays a Season slot; null while it is free. */
interface PlayedBy {
  sportEventId: string | null;
}

/** A current Season's slot, with the event on it. */
export type CurrentSeasonSlot = CurrentSeasonSlotRow & PlayedBy;

/** A slot a new contest can cover, with the event on it. */
export type CoverableSlotWithEvent = CoverableSeasonSlotRow & PlayedBy;

/** What the contest pages and the notices read. */
export type SeasonSlotEventsReads = Pick<SeasonSlotEventsReader, 'findCoverableSlots' | 'findCurrentSeasonSlots' | 'findDefaultListedSlotsStartingBetween' | 'findDefaultListedSlotsOfSportLeaguesStartingBetween'>;

export interface SeasonSlotEventsReaderDeps {
  seasons: Pick<SportLeagueSeasonRepository, 'findCoverableSlots' | 'findCurrentSeasonSlots' | 'findDefaultListedSlotsStartingBetween' | 'findDefaultListedSlotsOfSportLeaguesStartingBetween'>;
  slotPlays: Pick<SlotPlayReader, 'findEventIdsOnSlots'>;
}

export class SeasonSlotEventsReader {
  constructor(private readonly deps: SeasonSlotEventsReaderDeps) {}

  /** The Season's slots a new contest can cover (`SportLeagueSeasonRepository.findCoverableSlots`). Called by: `ContestManagementService`. */
  async findCoverableSlots(sportLeagueSeasonId: string, slotDefinitionIds: readonly string[]): Promise<CoverableSlotWithEvent[]> {
    return this.withEvents(await this.deps.seasons.findCoverableSlots(sportLeagueSeasonId, slotDefinitionIds), (row) => row.id);
  }

  /** The current Season slots a league's offerings are resolved from (`SportLeagueSeasonRepository.findCurrentSeasonSlots`). Called by: the offerings and notices readers. */
  async findCurrentSeasonSlots(slotDefinitionIds: readonly string[]): Promise<CurrentSeasonSlot[]> {
    return this.withEvents(await this.deps.seasons.findCurrentSeasonSlots(slotDefinitionIds), (row) => row.slot.id);
  }

  /** The slots a default setup lists that start in the window, every sport league's (`SportLeagueSeasonRepository.findDefaultListedSlotsStartingBetween`). Called by: `NoticeOfferingsReader`. */
  async findDefaultListedSlotsStartingBetween(after: Date, by: Date): Promise<CurrentSeasonSlot[]> {
    return this.withEvents(await this.deps.seasons.findDefaultListedSlotsStartingBetween(after, by), (row) => row.slot.id);
  }

  /** The same, of these sport leagues only (`SportLeagueSeasonRepository.findDefaultListedSlotsOfSportLeaguesStartingBetween`). Called by: `NoticeOfferingsReader`. */
  async findDefaultListedSlotsOfSportLeaguesStartingBetween(sportLeagueIds: readonly string[], after: Date, by: Date): Promise<CurrentSeasonSlot[]> {
    return this.withEvents(await this.deps.seasons.findDefaultListedSlotsOfSportLeaguesStartingBetween(sportLeagueIds, after, by), (row) => row.slot.id);
  }

  /** Each row with the event on its slot, asked once for all of them. */
  private async withEvents<Row>(rows: readonly Row[], slotIdOf: (row: Row) => string): Promise<Array<Row & PlayedBy>> {
    const eventIds = await this.deps.slotPlays.findEventIdsOnSlots(rows.map(slotIdOf));
    return rows.map((row) => ({ ...row, sportEventId: eventIds.get(slotIdOf(row)) ?? null }));
  }
}
