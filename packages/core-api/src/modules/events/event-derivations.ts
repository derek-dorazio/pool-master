/**
 * The one owner of an event's derived facts (epic #3111): what follows from a write to its Games
 * or results is written in that write's own unit of work, before it commits, so a reader sees the
 * result and everything it moves together or not at all. No refresh job carries a status up a
 * level any more (`rules/architecture-rules.md` §4 *Derived facts are not follow-ups*).
 *
 * `afterWrite` runs the event's status derivations in the order each reads the last:
 * 1. its Season slots' statuses from their Matches (`SlotStatusService.refreshSlots`);
 * 2. its own status from its slots, through `EventLifecycleService`, from the event and slots step 1
 *    read (`SlotRefreshResult.followEvent`);
 * 3. the Season competitions its moved slots are in, and those whose FINAL it plays (the champion
 *    follows a corrected final), each with its phase (`SeasonCompetitionStatusService`).
 *
 * The facts a schedule write moves (slot and event dates, lock times, tiebreaker games) still
 * follow by their jobs: a result moves none of them. #3117 has the schedule writers call this
 * owner and adds those steps in front, and their jobs go.
 *
 * Each step reads once, writes only what moved by a guarded write, and raises the same domain
 * events as before, whose action handlers (settling, going live, crowning) stay jobs. Every step is
 * bounded by the event (a competition by its own slots), and none calls outside the process.
 */
import type { UnitOfWork } from '@poolmaster/shared/db';
import type { SeasonCompetitionStatusService } from './season-competition-status-service';
import type { SlotStatusService } from './slot-status-service';

export interface EventDerivationsDeps {
  slotStatuses: Pick<SlotStatusService, 'refreshSlots'>;
  competitions: Pick<SeasonCompetitionStatusService, 'refreshOfEvent'>;
  /**
   * The writer's unit of work, joined. Built with the job limits: a route always has its unit open
   * when it derives, so this unit only opens for a job, and the feed's batch it holds with its
   * derivation (`writeAndDerive`) is a job's.
   */
  unitOfWork: UnitOfWork;
}

/** What one derivation moved: how many rows of each fact, and of all of them. */
export interface EventDerivation {
  changedCount: number;
  slotStatuses: number;
  eventStatus: number;
  competitions: number;
}

export class EventDerivations {
  constructor(private readonly deps: EventDerivationsDeps) {}

  /**
   * Derives every status of the event from what its writer just wrote, in the writer's unit of
   * work. A writer that changed several events calls it once for each, after its own writes. Run
   * again, it moves nothing.
   */
  async afterWrite(sportEventId: string): Promise<EventDerivation> {
    return this.deps.unitOfWork.run(async () => {
      const slots = await this.deps.slotStatuses.refreshSlots(sportEventId);
      const event = await slots.followEvent();
      const competitions = slots.event === null ? { changedCount: 0 } : await this.deps.competitions.refreshOfEvent(slots.event, slots.movedCompetitionIds);
      const moved = {
        slotStatuses: slots.changedCount,
        eventStatus: event.changedCount,
        competitions: competitions.changedCount,
      };
      return { changedCount: Object.values(moved).reduce((total, count) => total + count, 0), ...moved };
    });
  }

  /**
   * Runs a writer that is not in a unit of work of its own (the feed's batch, while its sync job
   * still commits each write, #3005) and the event's derivation in one unit: a derivation that
   * fails rolls the batch back, so the next tick writes it again and derives it then. A batch that
   * moved no status derives nothing.
   */
  async writeAndDerive<Written extends { statusMoved: boolean }>(sportEventId: string, write: () => Promise<Written>): Promise<Written> {
    return this.deps.unitOfWork.run(async () => {
      const written = await write();
      if (written.statusMoved) await this.afterWrite(sportEventId);
      return written;
    });
  }
}
