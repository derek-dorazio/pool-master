/**
 * The one owner of an event's derived facts (epic #3111): what follows from a write to its Games
 * or results is written in that write's own unit of work, before it commits, so a reader sees the
 * result and everything it moves together or not at all. No refresh job carries a status up a
 * level any more (`rules/architecture-rules.md` §4 *Derived facts are not follow-ups*).
 *
 * `afterWrite` runs, in the order each reads the last:
 * 1. the facts the writer's change can move (`EventWrite`, `STEPS_FOR`): its Season slots' dates
 *    from their placed Games (`SeasonSlotDatesService`), its slot and Game lock times
 *    (`LockTimeService`, #3074), and its slots' tiebreaker games (`SlotTiebreakerService`);
 * 2. its Season slots' statuses from their Matches (`SlotStatusService.refreshSlots`);
 * 3. its own status from its slots, through `EventLifecycleService`, from the event and slots step 2
 *    read (`SlotRefreshResult.followEvent`);
 * 4. the Season competitions its moved slots are in, and those whose FINAL it plays (the champion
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

/**
 * What a write changed in the event, as its writer reports it from the write itself. A writer names
 * what it wrote, never which facts to derive: `STEPS_FOR` alone says what each change can move.
 */
export const EventWrite = {
  /** Games loaded, given a kickoff, paired or moved into the event. */
  GAMES_CHANGED: 'GAMES_CHANGED',
  /** The event's Season slots dated or moved by the events sync, or a test slot started now. */
  SLOTS_RESCHEDULED: 'SLOTS_RESCHEDULED',
  /** A Game postponed, or moved out of the event. */
  GAMES_POSTPONED_OR_MOVED: 'GAMES_POSTPONED_OR_MOVED',
  /** A root admin set a slot's window. */
  SLOT_WINDOW_SET: 'SLOT_WINDOW_SET',
  /** The event was created with its slots and Games. */
  EVENT_CREATED: 'EVENT_CREATED',
  /** A Game was decided, or cancelled by a result. */
  GAME_DECIDED: 'GAME_DECIDED',
  /** A Match's or Game's status moved. */
  MATCH_STATUS_MOVED: 'MATCH_STATUS_MOVED',
  /** The event's own status may lag its slots: its automatic lifecycle was switched on, or it was released from draft. */
  LIFECYCLE_RESUMED: 'LIFECYCLE_RESUMED',
} as const;
export type EventWrite = (typeof EventWrite)[keyof typeof EventWrite];

/** A fact the derivation can move before the statuses, in the order each reads the last. */
type ScheduleStep = 'dates' | 'locks' | 'tiebreakers';
const STEP_ORDER: readonly ScheduleStep[] = ['dates', 'locks', 'tiebreakers'];

/**
 * The facts each change can move, besides the statuses, which every derivation runs last. One row
 * per change, each the handlers that queued its jobs before #3117.
 */
const STEPS_FOR = {
  GAMES_CHANGED: ['dates', 'locks', 'tiebreakers'],
  SLOTS_RESCHEDULED: ['locks', 'tiebreakers'],
  GAMES_POSTPONED_OR_MOVED: ['locks'],
  SLOT_WINDOW_SET: ['locks'],
  EVENT_CREATED: ['locks'],
  GAME_DECIDED: ['tiebreakers'],
  MATCH_STATUS_MOVED: ['locks'],
  LIFECYCLE_RESUMED: [],
} as const satisfies Record<EventWrite, readonly ScheduleStep[]>;

/** The steps a set of changes runs, each once, in plan order. */
function stepsFor(wrote: readonly EventWrite[]): ScheduleStep[] {
  const wanted = new Set<ScheduleStep>(wrote.flatMap((kind) => STEPS_FOR[kind]));
  return STEP_ORDER.filter((step) => wanted.has(step));
}

/** What a write changed in one event: a writer that reaches several events (a Game moved between them) reports each. */
export interface EventChange {
  sportEventId: string;
  wrote: readonly EventWrite[];
}

export interface EventDerivationsDeps {
  dates: Pick<SeasonSlotDatesService, 'refreshFromGames'>;
  locks: Pick<LockTimeService, 'refreshEventLocks'>;
  tiebreakers: Pick<SlotTiebreakerService, 'refresh'>;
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
  dates: number;
  locks: number;
  tiebreakers: number;
  slotStatuses: number;
  eventStatus: number;
  competitions: number;
}

export class EventDerivations {
  constructor(private readonly deps: EventDerivationsDeps) {}

  /**
   * Derives what the writer's change can move in the event, in the writer's unit of work: the facts
   * `wrote` reaches (dates, then locks, then tiebreakers), then every status. A writer that changed
   * several events calls it once for each, after its own writes. Run again, it moves nothing.
   */
  async afterWrite(sportEventId: string, wrote: readonly EventWrite[]): Promise<EventDerivation> {
    return this.deps.unitOfWork.run(async () => {
      const ran = { dates: 0, locks: 0, tiebreakers: 0 };
      for (const step of stepsFor(wrote)) ran[step] = (await this.runStep(step, sportEventId)).changedCount;
      const slots = await this.deps.slotStatuses.refreshSlots(sportEventId);
      const event = await slots.followEvent();
      const competitions = slots.event === null ? { changedCount: 0 } : await this.deps.competitions.refreshOfEvent(slots.event, slots.movedCompetitionIds);
      const moved = {
        ...ran,
        slotStatuses: slots.changedCount,
        eventStatus: event.changedCount,
        competitions: competitions.changedCount,
      };
      return { changedCount: Object.values(moved).reduce((total, count) => total + count, 0), ...moved };
    });
  }

  private runStep(step: ScheduleStep, sportEventId: string): Promise<{ changedCount: number }> {
    switch (step) {
      case 'dates': return this.deps.dates.refreshFromGames(sportEventId);
      case 'locks': return this.deps.locks.refreshEventLocks(sportEventId);
      case 'tiebreakers': return this.deps.tiebreakers.refresh(sportEventId);
    }
  }

  /**
   * Runs a writer that is not in a unit of work of its own (a sync's batch, while its job still
   * commits each write, #3005) and the event's derivation in one unit: a derivation that fails rolls
   * the batch back, so the next tick writes it again and derives it then. Each event the batch
   * reports a change in derives once, with every change reported for it; one with none derives
   * nothing.
   */
  async writeAndDerive<Written extends { changed: readonly EventChange[] }>(write: () => Promise<Written>): Promise<Written> {
    return this.deps.unitOfWork.run(async () => {
      const written = await write();
      const byEvent = new Map<string, EventWrite[]>();
      for (const { sportEventId, wrote } of written.changed) byEvent.set(sportEventId, [...(byEvent.get(sportEventId) ?? []), ...wrote]);
      for (const [sportEventId, wrote] of byEvent) {
        if (wrote.length > 0) await this.afterWrite(sportEventId, wrote);
      }
      return written;
    });
  }
}
