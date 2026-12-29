/**
 * The stored ratings a field is ordered by (#2025). Which Season an event is of is the event's; the
 * ratings on that Season's rosters are the participants'. This joins them.
 */

import type { PlayerRatingRepository, SportEventRepository } from '@poolmaster/shared/db';

/** What ordering a field reads. */
export type FieldRatingsReads = Pick<FieldRatingsReader, 'findFieldRatings'>;

export interface FieldRatingsReaderDeps {
  sportEvents: Pick<SportEventRepository, 'findRowById'>;
  ratings: Pick<PlayerRatingRepository, 'findRatingsOfParticipants'>;
}

export class FieldRatingsReader {
  constructor(private readonly deps: FieldRatingsReaderDeps) {}

  /**
   * The stored rating of each of these participants on the event's Season roster, by participant;
   * one not rated, or on no roster (a team), is left out. Two reads, however many.
   * Called by: `PlayerTierSetService` and `SportEventTierService`, for a profile that orders by rating.
   * Don't use for: working a rating out (`PlayerRatingService`).
   */
  async findFieldRatings(sportEventId: string, participantIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    const event = await this.deps.sportEvents.findRowById(sportEventId);
    return event === null ? new Map() : this.deps.ratings.findRatingsOfParticipants(event.sportLeagueSeasonId, participantIds);
  }
}
