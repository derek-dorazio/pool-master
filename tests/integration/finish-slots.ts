/**
 * A root admin finishing an event's slots by hand (#2013), for a test whose contests settle when
 * their covered slots finish (18.A): each slot not yet finished is set to `toStatus`, through the
 * slot status service the app uses, so its settle jobs are written with the move.
 */
import { SeasonSlotStatus, isSlotStatusSettled } from '@poolmaster/shared/domain';
import type { DomainEvents } from '../../packages/core-api/src/modules/domain-events';
import type { ContestSettlementService, ContestSettlementSummary } from '../../packages/core-api/src/modules/contests/contest-settlement-service';
import type { EventLifecycleService } from '../../packages/core-api/src/modules/events/event-lifecycle-service';
import { getAppPrisma, getPrisma, integrationSlotStatuses } from './helpers';

export async function finishEventSlots(
  input: {
    sportEventId: string;
    actorUserId: string;
    toStatus?: typeof SeasonSlotStatus.COMPLETED | typeof SeasonSlotStatus.CANCELLED;
    eventLifecycle: EventLifecycleService;
    domainEvents: DomainEvents;
  },
): Promise<void> {
  const service = integrationSlotStatuses(getAppPrisma(), { eventLifecycle: input.eventLifecycle, domainEvents: input.domainEvents });
  const slots = await getPrisma().sportEventSlot.findMany({
    where: { sportEventId: input.sportEventId },
    select: { sportLeagueSeasonCompetitionSlotId: true, seasonSlot: { select: { status: true } } },
  });
  for (const slot of slots) {
    if (isSlotStatusSettled(slot.seasonSlot.status)) continue;
    // poolmaster-allow-query-in-loop: a test event's few slots, each set as a root admin sets one
    await service.setSlotStatus({
      sportEventId: input.sportEventId,
      seasonSlotId: slot.sportLeagueSeasonCompetitionSlotId,
      toStatus: input.toStatus ?? SeasonSlotStatus.COMPLETED,
      actorUserId: input.actorUserId,
    });
  }
}

/**
 * For a test of settlement itself: the event's Season slots moved to `toStatus`, as its slot
 * refresh leaves them once its play is final or called off, then each contest covering them
 * settled at `settleAt`, as the settle jobs the move queues would (18.A). Answers each contest's
 * summary.
 */
export async function finishSlotsAndSettle(
  service: Pick<ContestSettlementService, 'contestIdsToSettleOnSlot' | 'settleContest'>,
  sportEventId: string,
  options: { settleAt: Date; toStatus?: typeof SeasonSlotStatus.COMPLETED | typeof SeasonSlotStatus.CANCELLED },
): Promise<ContestSettlementSummary[]> {
  const prisma = getPrisma();
  const seasonSlotIds = (await prisma.sportEventSlot.findMany({ where: { sportEventId }, select: { sportLeagueSeasonCompetitionSlotId: true } }))
    .map((slot) => slot.sportLeagueSeasonCompetitionSlotId);
  await prisma.sportLeagueSeasonCompetitionSlot.updateMany({ where: { id: { in: seasonSlotIds } }, data: { status: options.toStatus ?? SeasonSlotStatus.COMPLETED } });
  const contestIds = [...new Set((await Promise.all(seasonSlotIds.map((id) => service.contestIdsToSettleOnSlot(id)))).flat())];
  return Promise.all(contestIds.map((contestId) => service.settleContest(contestId, { settleAt: options.settleAt })));
}
