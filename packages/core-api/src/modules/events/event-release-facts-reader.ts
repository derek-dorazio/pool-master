/**
 * What only a release's ready checks read of one event (#1823), joined from its owners (#3993): the
 * contest setups its sport league offers, its bracket's seats and seed groups still to fill, and
 * whether its scores' provider scores its format.
 */
import type { EventSeasonReader, SportEventContestReader, SportEventReleaseFacts } from '@poolmaster/shared/db';
import type { CompetitionFormat } from '@poolmaster/shared/domain';

/** What a caller of the reader holds. */
export type EventReleaseFactsReads = Pick<EventReleaseFactsReader, 'read'>;

export interface EventReleaseFactsReaderDeps {
  readonly contests: Pick<SportEventContestReader, 'countSetups'>;
  readonly seasons: Pick<EventSeasonReader, 'findSeating' | 'scoresFormat'>;
}

export class EventReleaseFactsReader {
  constructor(private readonly deps: EventReleaseFactsReaderDeps) {}

  /**
   * The event's facts, given the slot definitions it plays, which its release has read. Two reads,
   * one more for an event of a named format and two more for a seated one.
   * Called by: `SportEventService`, for a draft's ready checks.
   * Don't use for: its rounds, which its own read counts (`SportEventRepository.findWithRoundCounts`).
   */
  async read(event: { id: string; sportLeagueId: string; format: CompetitionFormat | null; slotDefinitionIds: readonly string[] }): Promise<SportEventReleaseFacts> {
    const { sportLeagueId, slotDefinitionIds, format } = event;
    const [setups, seating, formatScored] = await Promise.all([
      this.deps.contests.countSetups({ sportLeagueId, slotDefinitionIds }),
      this.deps.seasons.findSeating(event.id),
      // The format the feed names, among those the provider its league's scores sync reads scores (#2430, #3288).
      format === null ? Promise.resolve(null) : this.deps.seasons.scoresFormat(sportLeagueId, format),
    ]);
    return { ...setups, ...seating, formatScored };
  }
}
