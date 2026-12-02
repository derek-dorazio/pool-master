/** Slot Re-settle mapper (18.B): the contests a Re-settle of a Season slot reaches, to their DTO. */
import type { SlotResettleResponse } from '@poolmaster/shared/dto';
import type { SlotResettlePlan } from '../modules/events/slot-resettle-service';

export function toSlotResettleResponse(plan: SlotResettlePlan): SlotResettleResponse {
  return {
    seasonSlotId: plan.seasonSlotId,
    contests: plan.contests.map((contest) => ({
      contestId: contest.contestId,
      contestName: contest.contestName,
      contestType: contest.contestType,
      leagueId: contest.leagueId,
      leagueName: contest.leagueName,
      championshipYear: contest.championshipYear,
      yearClosed: contest.yearClosed,
      resettledAt: contest.resettledAt?.toISOString() ?? null,
    })),
    contestsReached: plan.contestsReached,
    canResettle: plan.canResettle,
  };
}
