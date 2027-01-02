/**
 * A root admin finishing an event's slots by hand (#2013), for a test whose contests settle when
 * their covered slots finish (18.A): each slot not yet finished is set to `toStatus`, through the
 * slot status service the app uses, so its settle jobs are written with the move.
 */
import { SeasonSlotStatus, isSlotStatusSettled } from '@poolmaster/shared/domain';
import type { DomainEvents } from '../../packages/core-api/src/modules/domain-events';
import type { ContestSettlementService, ContestSettlementSummary } from '../../packages/core-api/src/modules/contests/contest-settlement-service';
import type { EventLifecycleService } from '../../packages/core-api/src/modules/events/event-lifecycle-service';
import { asJobUnit, createTestUser, getAppPrisma, getPrisma, integrationAdminSlotStatuses } from './helpers';
import { setSlotStatusByHand } from '../support/slot-status-by-hand';
import { viaAdmin, viaJobHandler } from '../support/in-memory-background-jobs';

export async function finishEventSlots(
  input: {
    sportEventId: string;
    actorUserId: string;
    toStatus?: typeof SeasonSlotStatus.COMPLETED | typeof SeasonSlotStatus.CANCELLED;
    eventLifecycle: EventLifecycleService;
    domainEvents: DomainEvents;
  },
): Promise<void> {
  const service = integrationAdminSlotStatuses(getAppPrisma(), { eventLifecycle: input.eventLifecycle, domainEvents: input.domainEvents });
  const slots = await getPrisma().sportEventSlot.findMany({
    where: { sportEventId: input.sportEventId },
    select: { sportLeagueSeasonCompetitionSlotId: true, seasonSlot: { select: { status: true } } },
  });
  for (const slot of slots) {
    if (isSlotStatusSettled(slot.seasonSlot.status)) continue;
    await viaAdmin(input.actorUserId)(() => service.setSlotStatus({
      sportEventId: input.sportEventId,
      seasonSlotId: slot.sportLeagueSeasonCompetitionSlotId,
      toStatus: input.toStatus ?? SeasonSlotStatus.COMPLETED,
      actorUserId: input.actorUserId,
    }));
  }
}

/**
 * For a test of settlement itself: the event's Season slots moved to `toStatus`, as its slot
 * refresh leaves them once its play is final or called off, then each contest covering them
 * settled at `settleAt`, as the items of the settle job the move queues would (18.A, #4552). Answers each contest's
 * summary.
 */
export async function finishSlotsAndSettle(
  service: Pick<ContestSettlementService, 'contestsDueOnSlot' | 'settleContest'>,
  sportEventId: string,
  options: { settleAt: Date; toStatus?: typeof SeasonSlotStatus.COMPLETED | typeof SeasonSlotStatus.CANCELLED },
): Promise<ContestSettlementSummary[]> {
  const contestIds = await finishSlotsOf(service, sportEventId, options);
  // Each contest settles as an item of its slot's settle job does, in a unit of work of its own.
  return Promise.all(contestIds.map((contestId) => viaJobHandler(() => asJobUnit(() => service.settleContest(contestId, { settleAt: options.settleAt })))));
}

/** Marks the event's Season slots finished and answers the contests they settle, once each. */
async function finishSlotsOf(
  service: Pick<ContestSettlementService, 'contestsDueOnSlot'>,
  sportEventId: string,
  options: { toStatus?: typeof SeasonSlotStatus.COMPLETED | typeof SeasonSlotStatus.CANCELLED },
): Promise<string[]> {
  const prisma = getPrisma();
  const seasonSlotIds = (await prisma.sportEventSlot.findMany({ where: { sportEventId }, select: { sportLeagueSeasonCompetitionSlotId: true } }))
    .map((slot) => slot.sportLeagueSeasonCompetitionSlotId);
  // A root admin finishes them by hand: the test's settlement is the subject, not the slots' roll-up.
  const rootAdmin = await createTestUser({ isRootAdmin: true });
  await setSlotStatusByHand(prisma, seasonSlotIds, options.toStatus ?? SeasonSlotStatus.COMPLETED, rootAdmin.user.id);
  // Each slot's contests due at its results revision, as its settle job lists them (#4553).
  const revisions = await prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { id: { in: seasonSlotIds } }, select: { id: true, resultsRevision: true } });
  const contestIds = [...new Set((await Promise.all(revisions.map(({ id, resultsRevision }) => service.contestsDueOnSlot({ seasonSlotId: id, resultsRevision, finished: true })))).flat().map((contest) => contest.id))];
  return contestIds;
}

/** Each contest's outcome when its item of the slot's settle job runs: settled, or failed for good (#2631). */
export interface ContestSettleOutcomes {
  settled: ContestSettlementSummary[];
  /** The contests whose settlement threw, each with what it threw. */
  failed: { contestId: string; error: unknown }[];
}

/**
 * As `finishSlotsAndSettle`, but each contest settles as its own item does: a contest that cannot
 * be settled fails alone (#2631), and the others still settle.
 */
export async function finishSlotsAndSettleEach(
  service: Pick<ContestSettlementService, 'contestsDueOnSlot' | 'settleContest'>,
  sportEventId: string,
  options: { settleAt: Date; toStatus?: typeof SeasonSlotStatus.COMPLETED | typeof SeasonSlotStatus.CANCELLED },
): Promise<ContestSettleOutcomes> {
  const contestIds = await finishSlotsOf(service, sportEventId, options);
  const results = await Promise.allSettled(contestIds.map((contestId) => viaJobHandler(() => asJobUnit(() => service.settleContest(contestId, { settleAt: options.settleAt })))));
  return {
    settled: results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : [])),
    failed: results.flatMap((result, index) => (result.status === 'rejected' ? [{ contestId: contestIds[index] ?? '', error: result.reason as unknown }] : [])),
  };
}
