/**
 * A correction to a settled slot, then the contest's settle (#4553), for a unit test over the
 * in-memory world: the slot's results revision is raised, as the write of a corrected result
 * raises it, and the contest settles through its one settle. With no slot named, every slot the
 * contest covers is raised.
 */
import type { ContestSettlementService, ContestSettlementSummary } from '../../packages/core-api/src/modules/contests/contest-settlement-service';
import type { InMemoryContestWorld } from './in-memory-contest-world';

export async function settleCorrected(
  world: InMemoryContestWorld,
  settlement: Pick<ContestSettlementService, 'settleContest'>,
  contestId: string,
  input: { seasonSlotId?: string; settleAt: Date },
): Promise<ContestSettlementSummary> {
  const seasonSlotIds = input.seasonSlotId === undefined
    ? (world.contests.get(contestId)?.coveredSlots ?? []).map((slot) => slot.seasonSlotId)
    : [input.seasonSlotId];
  for (const seasonSlotId of seasonSlotIds) world.raiseResultsRevision(seasonSlotId);
  return settlement.settleContest(contestId, { settleAt: input.settleAt });
}
