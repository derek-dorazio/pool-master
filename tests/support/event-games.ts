import type { EventGames, SlotGameCounts } from '../../packages/core-api/src/modules/contest-management/event-games';

/** A slot-definition map that answers the same counts for every slot definition asked about, and lists them once. */
class EverySlotCounts extends Map<string, SlotGameCounts> {
  constructor(private readonly counts: SlotGameCounts) {
    super();
  }

  override get(_slotDefinitionId: string): SlotGameCounts {
    return this.counts;
  }

  override values(): MapIterator<SlotGameCounts> {
    return new Map([['every slot', this.counts]]).values();
  }
}

/**
 * An event's games as a reader stand-in answers `countEventGames`: games on whichever slot
 * definitions a contest covers, so a test states only whether the event has games, a game still to
 * be decided in its opening round, or a game without its spread. Counted over a coverage of several
 * slots, each slot holds the counts: a test reads only whether a count is zero.
 */
export function gamesOnEverySlot(counts: { games: number; undecidedOpeningRound?: number; withoutSpread?: number }): EventGames {
  return {
    bySlotDefinition: new EverySlotCounts({ games: counts.games, withoutSpread: counts.withoutSpread ?? 0 }),
    undecidedOpeningRound: counts.undecidedOpeningRound ?? 0,
  };
}
