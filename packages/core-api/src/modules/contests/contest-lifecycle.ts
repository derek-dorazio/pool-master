/**
 * ContestLifecycle (#1949): the one code path a contest's status changes by, as
 * `EventLifecycleService` is for a sport event's (`rules/architecture-rules.md` §4 *Service
 * Topology*). Its event taking it live, settlement completing it and its commissioner opening it
 * all move it here, each a declared move of `CONTEST_STATUS_MOVES` (#3160) and a guarded write
 * through `ContestRepository.moveStatus`, which nothing else calls. The move is described as a
 * `CONTEST_STATUS_CHANGED` domain event, and what follows it (the league's emails) is collected
 * from `DOMAIN_EVENT_HANDLERS` and written in the move's transaction: a contest another caller
 * moved first queues nothing, and one that moves always has its jobs. Every move has at least
 * one: its boards' rebuild, since a contest's status shows on them (#1973).
 */

import type { ContestRepository, ContestStatusMoveTimes, ContestStatusMoveWrite } from '@poolmaster/shared/db';
import type { ContestStatusMove } from '@poolmaster/shared/domain';
import { DomainEventType, type ContestStatusChanged, type DomainEvents } from '../domain-events';

/**
 * A move as the lifecycle asks for it: a declared move of `CONTEST_STATUS_MOVES` (#3160) with the
 * moments it sets, the event that caused it, and the start a move to OPEN or ACTIVE was due at,
 * which its follow-ups carry. The start is not stored: a contest's cutoff is computed from its
 * covered slots (#2015).
 */
export type ContestStatusChange = ContestStatusMove & ContestStatusMoveTimes & Pick<ContestStatusChanged, 'sportEventId' | 'startsAt'>;

export class ContestLifecycle {
  constructor(
    private readonly contests: Pick<ContestRepository, 'moveStatus'>,
    private readonly domainEvents: Pick<DomainEvents, 'collect' | 'collectEach'>,
  ) {}

  /** Moves one contest, if it is still in one of `change.from`; answers whether this call moved it. */
  async transition(contestId: string, change: ContestStatusChange): Promise<boolean> {
    const followUps = await this.domainEvents.collect(statusChanged(contestId, change));
    const moved = (await this.contests.moveStatus([contestId], moveOf(change, () => followUps.jobs))).length > 0;
    if (moved) followUps.queued();
    return moved;
  }

  /**
   * Moves every one of `contestIds` still in one of `change.from`, in one guarded write (#1199);
   * answers the ids this call moved. The follow-ups are collected for every contest asked about,
   * and only the moved ones' are written.
   */
  async transitionAll(contestIds: readonly string[], change: ContestStatusChange): Promise<string[]> {
    if (contestIds.length === 0) return [];
    const followUps = await this.domainEvents.collectEach(contestIds.map((contestId) => statusChanged(contestId, change)), (event) => event.contest.id);
    const moved = await this.contests.moveStatus(contestIds, moveOf(change, (movedIds) => followUps.jobsFor(movedIds)));
    if (moved.length > 0) followUps.queued();
    return moved;
  }
}

function statusChanged(contestId: string, change: ContestStatusChange): ContestStatusChanged {
  return {
    type: DomainEventType.CONTEST_STATUS_CHANGED,
    contest: { id: contestId },
    from: change.from,
    to: change.to,
    ...(change.sportEventId !== undefined && { sportEventId: change.sportEventId }),
    ...(change.startsAt !== undefined && { startsAt: change.startsAt }),
  };
}

/** The write of a change: its move, its moments and its jobs, without the cause and due start the event carries. */
function moveOf({ sportEventId: _cause, startsAt: _due, ...move }: ContestStatusChange, jobs: NonNullable<ContestStatusMoveWrite['jobs']>): ContestStatusMoveWrite {
  return { ...move, jobs };
}
