/**
 * The one owner of an event's derived facts (epic #3111): what follows from a write to its Games,
 * results or schedule is written in that write's own unit of work, before it commits, so a reader
 * sees the result and everything it moves together or not at all. No refresh job carries a status
 * up a level any more (`rules/architecture-rules.md` §4 *Derived facts are not follow-ups*).
 *
 * `afterWrite` runs the event's derivations in the order each reads the last:
 * 1. its Season slots' dates from their Games, then the event's dates (`SeasonSlotDatesService`);
 * 2. its slots' and Games' lock times (`LockTimeService`);
 * 3. its slots' tiebreaker games (`SlotTiebreakerService`);
 * 4. its slots' statuses from their Matches (`SlotStatusService.refreshSlots`);
 * 5. its own status from its slots, through `EventLifecycleService` (`SlotStatusService.refreshEvent`);
 * 6. the Season competitions its moved slots are in, and those whose FINAL it plays (the champion
 *    follows a corrected final), each with its phase (`SeasonCompetitionStatusService`).
 *
 * Each step reads once, writes only what moved by a guarded write, and raises the same domain
 * events as before, whose action handlers (settling, going live, crowning) stay jobs. Every step is
 * bounded by the event (a competition by its own slots), and none calls outside the process.
 */
import type { UnitOfWork } from '@poolmaster/shared/db';
import type { LockTimeService } from './lock-time-service';
import type { SeasonCompetitionStatusService } from './season-competition-status-service';
import type { SeasonSlotDatesService } from './season-slot-dates-service';
import type { SlotStatusService } from './slot-status-service';
import type { SlotTiebreakerService } from './slot-tiebreaker-service';

export interface EventDerivationsDeps {
  dates: Pick<SeasonSlotDatesService, 'refreshFromGames'>;
  locks: Pick<LockTimeService, 'refreshEventLocks'>;
  tiebreakers: Pick<SlotTiebreakerService, 'refresh'>;
  slotStatuses: Pick<SlotStatusService, 'refreshSlots' | 'refreshEvent'>;
  competitions: Pick<SeasonCompetitionStatusService, 'refreshOfEvent'>;
  /** The writer's unit of work, joined; one of its own where the writer commits each write (a sync not yet split, #3005). */
  unitOfWork: UnitOfWork;
}

/** What one derivation moved: how many rows of each fact, and of all of them. */
export interface EventDerivation {
  changedCount: number;
  slotDates: number;
  locks: number;
  tiebreakers: number;
  slotStatuses: number;
  eventStatus: number;
  competitions: number;
}

export class EventDerivations {
  constructor(private readonly deps: EventDerivationsDeps) {}

  /**
   * Derives every fact of the event from what its writer just wrote, in the writer's unit of work.
   * A writer that changed several events calls it once for each, after its own writes. Run again,
   * it moves nothing.
   */
  async afterWrite(sportEventId: string): Promise<EventDerivation> {
    return this.deps.unitOfWork.run(async () => {
      const slotDates = await this.deps.dates.refreshFromGames(sportEventId);
      const locks = await this.deps.locks.refreshEventLocks(sportEventId);
      const tiebreakers = await this.deps.tiebreakers.refresh(sportEventId);
      const slots = await this.deps.slotStatuses.refreshSlots(sportEventId);
      const event = await this.deps.slotStatuses.refreshEvent(sportEventId);
      const competitions = await this.deps.competitions.refreshOfEvent(sportEventId, slots.movedCompetitionIds);
      const moved = {
        slotDates: slotDates.changedCount,
        locks: locks.changedCount,
        tiebreakers: tiebreakers.changedCount,
        slotStatuses: slots.changedCount,
        eventStatus: event.changedCount,
        competitions: competitions.changedCount,
      };
      return { changedCount: Object.values(moved).reduce((total, count) => total + count, 0), ...moved };
    });
  }
}
