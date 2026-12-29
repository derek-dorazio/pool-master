/**
 * Season slots as a root admin's start entry reads them (#3498). The slot and its dates are the
 * sport catalog's; the event on it, whether a Game of it is placed there, and whether a sync feeds a
 * test event its start (#3706), the events'. This joins them.
 */

import type { SlotPlayReader, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import { isSlotDatedByHand, SLOT_START_SYNC_KINDS, type SeasonSlotStatus, type StartWithPrecision } from '@poolmaster/shared/domain';

/** A Season slot as a root admin's start entry reads it. */
export interface SeasonSlotStartTarget {
  seasonSlotId: string;
  sportLeagueId: string;
  sportLeagueSeasonId: string;
  /** Its dates are a root admin's (`isSlotDatedByHand`): a test slot whose event no provider feeds the start of (#3706). */
  datedByHand: boolean;
  status: SeasonSlotStatus;
  /** Its start with its precision; null with none. */
  start: StartWithPrecision | null;
  /** Its end with its precision; null with none. */
  end: StartWithPrecision | null;
  /** The event playing the slot; null while none does. */
  sportEventId: string | null;
  /** Whether a Game of its event is placed on it (one not moved to another). */
  hasPlacedGames: boolean;
}

/** What a root admin's start entry, its offer on a finding and a week poll's fill read. */
export type SlotStartTargetsReads = Pick<SlotStartTargetsReader, 'findTargets' | 'findTarget'>;

export interface SlotStartTargetsReaderDeps {
  seasons: Pick<SportLeagueSeasonRepository, 'findSlotStartFacts'>;
  slotPlays: Pick<SlotPlayReader, 'findSlotStartPlays'>;
}

export class SlotStartTargetsReader {
  constructor(private readonly deps: SlotStartTargetsReaderDeps) {}

  /**
   * These Season slots, by id; one not found is left out. Two reads however many.
   * Called by: a root admin's start entry on a finding (`AdminOverrideOffers`).
   * Don't use for: one slot (`findTarget`), or the start alone (`SportLeagueSeasonRepository.findSlotStarts`).
   */
  async findTargets(seasonSlotIds: readonly string[]): Promise<SeasonSlotStartTarget[]> {
    const [slots, plays] = await Promise.all([this.deps.seasons.findSlotStartFacts(seasonSlotIds), this.deps.slotPlays.findSlotStartPlays(seasonSlotIds, SLOT_START_SYNC_KINDS)]);
    return slots.map(({ isTestData, ...slot }) => {
      const play = plays.get(slot.seasonSlotId);
      return {
        ...slot,
        // Asked only of a test slot (#3290): a league's own events are the feed's. One no event plays yet is fed by nothing.
        datedByHand: isSlotDatedByHand({ isTestData }, { kindSyncProviders: play?.fedAtOurKeys === true ? SLOT_START_SYNC_KINDS.map((syncKind) => ({ syncKind })) : [] }),
        sportEventId: play?.sportEventId ?? null,
        hasPlacedGames: play?.hasPlacedGames ?? false,
      };
    });
  }

  /**
   * One Season slot, as `findTargets`; null for none. Called by: `SeasonSlotStartService`, for what an entry decides on.
   * Don't use for: the slot's own row (`SportLeagueSeasonRepository.findSlotStartFacts`), or the event on it (`SlotPlayReader.findEventIdOnSlot`).
   */
  async findTarget(seasonSlotId: string): Promise<SeasonSlotStartTarget | null> {
    return (await this.findTargets([seasonSlotId])).at(0) ?? null;
  }
}
