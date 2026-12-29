/**
 * The one owner of an event's derived facts (epic #3111): what follows from a write to its Games
 * or results is written in that write's own unit of work, before it commits, so a reader sees the
 * result and everything it moves together or not at all. No refresh job carries a status up a
 * level any more (`rules/architecture-rules.md` §4 *Derived facts are not follow-ups*).
 *
 * A derivation runs over a set of events at once (one for a writer of one event, every event of a
 * sync's batch together), in the order each step reads the last:
 * 1. the facts the writers' changes can move (`EventWrite`, `STEPS_FOR`): the Season slots' dates
 *    from their placed Games (`SeasonSlotDatesService`), slot and Game lock times
 *    (`LockTimeService`, #3074), and the slots' tiebreaker games (`SlotTiebreakerService`), each for
 *    the events whose changes reach it;
 * 2. the events' Season slots' statuses from their Matches (`SlotStatusService.refreshSlots`),
 *    except a slot a root admin just set by hand, which stays as the admin set it (#3389);
 * 3. each event's own status from its slots, through `EventLifecycleService`, from the events and
 *    slots step 2 read (`SlotRefreshResult.followEvents`), as the admin's move for an event one of
 *    whose slots the admin set;
 * 4. the Season competitions the moved slots are in, and, after a result, those whose FINAL an
 *    event plays (the champion follows a corrected final), asked for here and refreshed once, each
 *    with its phase, as the unit of work closes (`SeasonCompetitionStatusService`, #4068);
 * 5. the schedule versions of the events whose start moved (#3114, `SportEvent.scheduleVersion`),
 *    which a board's key reads as structural (a moved lock gets one from the lock step); then
 * 6. the results step (#3113): a new version of the results of every event a result write
 *    reached (`SportEvent.resultsVersion`), written with the jobs of the result changes the
 *    writers report (`ResultChange`), which only this step raises. An event a writer reports
 *    only a result change for (a field row's ranking, a pick voided) runs this step alone.
 *
 * Each step reads once for all the events, writes only what moved (grouped by value where one write
 * can carry many rows), and raises the same domain events as before, whose action handlers
 * (settling, going live, crowning) stay jobs. A step's reads do not grow with the events in the set;
 * its writes grow only with what moved. None calls outside the process.
 */
import type { ScopeLocks, SportEventRepository, UnitOfWork, SportEventPlay } from '@poolmaster/shared/db';
import { DomainEventType, type DomainEvents, type ResultChange } from '../domain-events';
import { AdminOverrideLockScope } from '@poolmaster/shared/domain';
import type { LockTimeService } from './lock-time-service';
import type { SeasonCompetitionStatusService } from './season-competition-status-service';
import type { SeasonSlotDatesService } from './season-slot-dates-service';
import type { SlotSetByAdmin, SlotStatusService } from './slot-status-service';
import type { SlotTiebreakerService } from './slot-tiebreaker-service';

/**
 * What a write changed in the event, as its writer reports it from the write itself. A writer names
 * what it wrote, never which facts to derive: `STEPS_FOR` alone says what each change can move.
 */
export const EventWrite = {
  /** Games loaded, given a kickoff, paired or moved into the event. */
  GAMES_CHANGED: 'GAMES_CHANGED',
  /** The event's Season slots dated or moved by the events sync. */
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
  /** A Game moved to CANCELLED, or out of it (a result the feed sends after cancelling it). */
  GAMES_CANCELLED: 'GAMES_CANCELLED',
  /**
   * A result whose winner changed put a team on a later match's side (#3913): a first result's
   * winner or loser sent on, or a corrected result's replacing the one sent before. No write takes a
   * stored result back off a later side today (a correction after the next round leaves it); any
   * write that changes a later side at all, emptying one included, reports this.
   */
  SIDES_CHANGED: 'SIDES_CHANGED',
  /** The event's own status may lag its slots: its automatic lifecycle was switched on, or it was released from draft. */
  LIFECYCLE_RESUMED: 'LIFECYCLE_RESUMED',
  /** The events sync moved the event's start, and its rounds' kickoffs with it (a provider's details). */
  EVENT_START_MOVED: 'EVENT_START_MOVED',
  /** Rounds its feed now states were added to an event not yet started (#3653). */
  ROUNDS_ADDED: 'ROUNDS_ADDED',
  /** A week's poll was stored by the events sync (#2165): its slots' tiebreaker games are chosen among the ranked ones. */
  POLL_WRITTEN: 'POLL_WRITTEN',
  /** The events sync found a week's poll missing (#2165, `isPollOverdue`): its slots' tiebreaker games stop waiting for it. */
  POLL_MISSING: 'POLL_MISSING',
} as const;
export type EventWrite = (typeof EventWrite)[keyof typeof EventWrite];

/**
 * A root admin set one of the event's slots' status by hand (#2013). Not an `EventWrite`: no
 * writer names it to `afterWrite`, which would derive the admin's slot from its Matches and undo the
 * move; only `afterAdminSlotSet` adds it, with the slot the admin set (#3389).
 */
const SLOT_STATUS_SET = 'SLOT_STATUS_SET';
/**
 * One slot's own start moved by a root admin: a test slot started now (#3078), or a start entered or
 * taken back (#3498). Not an `EventWrite` either, as its change names the slot (`SlotStartMoved`): its
 * lock and tiebreaker steps work out that slot alone, never the event's others.
 */
const SLOT_START_MOVED = 'SLOT_START_MOVED';
type DerivedWrite = EventWrite | typeof SLOT_STATUS_SET | typeof SLOT_START_MOVED;

/** A fact the derivation can move before the statuses, in the order each reads the last. */
type ScheduleStep = 'dates' | 'locks' | 'tiebreakers';
const STEP_ORDER: readonly ScheduleStep[] = ['dates', 'locks', 'tiebreakers'];
/** The steps that write under their events' row locks, which the derivation takes once for them. */
const STEPS_HOLDING_EVENTS: readonly ScheduleStep[] = ['locks', 'tiebreakers'];

/**
 * What a change can move besides the statuses of the slots, the event and the competitions its
 * moved slots are in, which every derivation runs last: the schedule steps, and `champion`, the
 * Season competitions whose FINAL the event plays, read for their champion though no slot moved
 * (a result corrected in a FINAL, #3111). One row per change, each the handlers that queued its
 * jobs before #3117; only a result can move a champion.
 */
const STEPS_FOR = {
  GAMES_CHANGED: ['dates', 'locks', 'tiebreakers'],
  SLOTS_RESCHEDULED: ['locks', 'tiebreakers'],
  GAMES_POSTPONED_OR_MOVED: ['locks'],
  SLOT_WINDOW_SET: ['locks'],
  EVENT_CREATED: ['locks'],
  GAME_DECIDED: ['tiebreakers', 'champion'],
  // The lock rule reads one status fact: whether a Game is CANCELLED (`LockTimeService`,
  // `takesLock`). A move between any other statuses moves no lock, so it runs the statuses alone.
  MATCH_STATUS_MOVED: ['champion'],
  GAMES_CANCELLED: ['locks', 'champion'],
  // A filled side is reported with the result that filled it (GAME_DECIDED), which runs its steps.
  SIDES_CHANGED: [],
  LIFECYCLE_RESUMED: [],
  // The start moves the event's own dates and its rounds' kickoffs, not its slots, so no schedule
  // step reads it; it moves when the event's picks reveal (the schedule version, below).
  EVENT_START_MOVED: [],
  // A round's lock is its own start (a golf round's), so a new round has one to work out.
  ROUNDS_ADDED: ['locks'],
  // A week's poll narrows the games its tiebreaker is chosen from, or its absence past the lead widens them.
  POLL_WRITTEN: ['tiebreakers'],
  POLL_MISSING: ['tiebreakers'],
  // A slot set COMPLETED or CANCELLED by hand can finish a FINAL its competition crowns from.
  SLOT_STATUS_SET: ['champion'],
  SLOT_START_MOVED: ['locks', 'tiebreakers'],
} as const satisfies Record<DerivedWrite, ReadonlyArray<ScheduleStep | 'champion'>>;

/** The schedule steps a set of changes runs, each once, in plan order. */
function stepsFor(wrote: readonly DerivedWrite[]): ScheduleStep[] {
  const wanted = new Set<ScheduleStep | 'champion'>(wrote.flatMap((kind) => STEPS_FOR[kind]));
  return STEP_ORDER.filter((step) => wanted.has(step));
}

/** Whether a set of changes can move a champion with no slot moving. */
function movesChampion(wrote: readonly DerivedWrite[]): boolean {
  return wrote.some((kind) => (STEPS_FOR[kind] as ReadonlyArray<ScheduleStep | 'champion'>).includes('champion'));
}

/** The writes that change a result a board reads (#3113): an event reporting one gets a new results version. */
const RESULT_WRITES: ReadonlySet<DerivedWrite> = new Set<DerivedWrite>([EventWrite.GAME_DECIDED, EventWrite.MATCH_STATUS_MOVED, EventWrite.GAMES_CANCELLED]);

/**
 * The result changes a writer's report says by itself (#3913), each once per event: a write that
 * put a team on a later side (`MATCH_SIDES_CHANGED`), or moved a Game into or out of CANCELLED
 * (`GAME_CANCELLATIONS_CHANGED`). The results step says them with the event's new results version, so what
 * follows (the event pages' clear) rides on that write. The writer names only what it wrote; this
 * is the one place each becomes its change.
 */
function resultChangesOfWrites(changes: readonly { sportEventId: string; wrote: readonly DerivedWrite[] }[]): ResultChange[] {
  const wroteBy = new Map<string, Set<DerivedWrite>>();
  for (const { sportEventId, wrote } of changes) wroteBy.set(sportEventId, new Set([...(wroteBy.get(sportEventId) ?? []), ...wrote]));
  return [...wroteBy].flatMap(([sportEventId, wrote]) => [
    ...(wrote.has(EventWrite.SIDES_CHANGED) ? [{ type: DomainEventType.MATCH_SIDES_CHANGED, sportEventId }] : []),
    ...(wrote.has(EventWrite.GAMES_CANCELLED) ? [{ type: DomainEventType.GAME_CANCELLATIONS_CHANGED, sportEventId }] : []),
  ]);
}

/**
 * The writes a writer reports only when they moved when a board reveals picks (#3114): an event's
 * start. An event reporting one gets a new schedule version, which a board's key reads as
 * structural, so a board worked out before is never served. A kickoff, a slot's dates or window, a
 * postponement or a cancellation that moves a reveal moves a lock, and the lock writer
 * (`LockTimeService`) gives each event whose locks it moved a new version itself. A write that
 * moved nothing, a run again, moves no version.
 */
const SCHEDULE_WRITES: ReadonlySet<DerivedWrite> = new Set<DerivedWrite>([EventWrite.EVENT_START_MOVED]);

/** The events a result change reaches. */
function eventsOfResult(change: ResultChange): readonly string[] {
  return 'sportEventId' in change ? [change.sportEventId] : change.contestScoredSportEventIds;
}

/** The one slot whose own start a root admin's write moved, and the event that plays it. */
export type SlotStartMoved = Pick<SlotSetByAdmin, 'sportEventId' | 'seasonSlotId'>;

/**
 * What a write changed in one event: a writer that reaches several events (a Game moved between
 * them) reports each, with the result changes it made there (#3113).
 */
export interface EventChange {
  sportEventId: string;
  wrote: readonly EventWrite[];
  results?: readonly ResultChange[];
}

export interface EventDerivationsDeps {
  dates: Pick<SeasonSlotDatesService, 'refreshFromGames'>;
  locks: Pick<LockTimeService, 'refreshHeldEventLocks' | 'refreshHeldSlotLocks'>;
  tiebreakers: Pick<SlotTiebreakerService, 'refreshHeld' | 'refreshHeldSlot'>;
  /** The events' row locks, taken once for the lock and tiebreaker steps, which both need them held (#3555, #3080). */
  scopeLocks: Pick<ScopeLocks, 'lockEach'>;
  slotStatuses: Pick<SlotStatusService, 'refreshSlots'>;
  competitions: Pick<SeasonCompetitionStatusService, 'refreshOfEvents'>;
  /** The results step (#3113). */
  results: Pick<EventResults, 'record'>;
  /** The schedule versions of the events a schedule write reached (#3114). */
  schedule: Pick<SportEventRepository, 'markScheduleChanged'>;
  /**
   * The writer's unit of work, joined. Built with the job limits: a route always has its unit open
   * when it derives, so this unit only opens for a job, and the feed's batch it holds with its
   * derivation (`writeAndDerive`) is a job's.
   */
  unitOfWork: UnitOfWork;
}

/** What one derivation moved: how many rows of each fact, and of all of them. The Season competitions it asked for move as the unit closes, so they are not in it. */
export interface EventDerivation {
  changedCount: number;
  dates: number;
  locks: number;
  tiebreakers: number;
  slotStatuses: number;
  eventStatus: number;
  /** Events given a new results version. */
  results: number;
}

export interface EventResultsDeps {
  /** The one raiser of result changes. */
  domainEvents: Pick<DomainEvents, 'collectResults'>;
  /** Its one write: the new versions, with the result changes' jobs. */
  sportEvents: Pick<SportEventRepository, 'markResultsChanged'>;
}

/**
 * The results step (#3113): the derivations' step 5, and the one raiser of a `ResultChange`. It
 * gives each event a result write reached a new results version, and writes the jobs of the result
 * changes with it, in the writer's unit of work. Held by `EventDerivations`, and by settlement,
 * which the derivations' status steps are built from and so cannot hold them.
 */
export class EventResults {
  constructor(private readonly deps: EventResultsDeps) {}

  /** The new versions of `sportEventIds` and the changes' jobs, in one write; each id once. */
  async record(sportEventIds: readonly string[], changes: readonly ResultChange[]): Promise<number> {
    const ids = [...new Set([...sportEventIds, ...changes.flatMap(eventsOfResult)])];
    if (ids.length === 0 && changes.length === 0) return 0;
    const followUps = await this.deps.domainEvents.collectResults(changes);
    await this.deps.sportEvents.markResultsChanged(ids, followUps.jobs);
    followUps.queued();
    return ids.length;
  }
}

/**
 * The field step (#3688): the one writer of `SportEvent.fieldVersion`. It gives each event whose
 * valuation or hand values a write changed a new field version, in the writer's unit of work, so
 * every API task's kept leaderboards of its contests are worked out again (#3910). A valuation moves no date, lock,
 * tiebreaker, status or result, so no other step follows it. Held by the tier service, the
 * valuations' one writer, which is built before the derivations' status steps (they read tiers),
 * as settlement holds `EventResults`, and by the field rows' service for a grid save that writes a
 * price or tier by hand. It is the only caller of `markFieldChanged`, and every write that changes a
 * valuation or a hand value reaches it: the valuation overrides' actions write and recalculate
 * through the tier service (`writeValuationByHand`, `recalculateValuation`), never the counter
 * themselves, and `recalculateValuation` records whether or not the calculation places the row,
 * since the removal closed a hand value either way; a feed sync's close of an override it agrees
 * with rides on the valuation write that carries the close, which records. A route records once:
 * the tier list save records for its replace and placing together. A field row joining or leaving the field is a results change and moves
 * `resultsVersion` instead, which the same key reads.
 */
export class EventFieldVersions {
  constructor(private readonly deps: { sportEvents: Pick<SportEventRepository, 'markFieldChanged'> }) {}

  /** A new field version for each of `sportEventIds`, each once, in one write; none for none. */
  async record(sportEventIds: readonly string[]): Promise<number> {
    const ids = [...new Set(sportEventIds)];
    await this.deps.sportEvents.markFieldChanged(ids);
    return ids.length;
  }
}

export class EventDerivations {
  constructor(private readonly deps: EventDerivationsDeps) {}

  /**
   * Derives what the writer's change can move in the events, in the writer's unit of work: the facts
   * `wrote` reaches (dates, then locks, then tiebreakers), then every status. A writer of one event
   * passes `[sportEventId]`. Run again, it moves nothing.
   * `results` are the result changes the write made (#3113), raised here and nowhere else: a
   * writer that makes only those passes no event and no `wrote`, and only the results step runs.
   */
  async afterWrite(sportEventIds: readonly string[], wrote: readonly EventWrite[], results: readonly ResultChange[] = []): Promise<EventDerivation> {
    return this.derive(sportEventIds.map((sportEventId) => ({ sportEventId, wrote })), [], [], results);
  }

  /**
   * Derives what a root admin's entered start of one slot, or its removal, moves (#3498, #4124), in
   * the request's unit of work: the slot's own lock, its Games' and its tiebreaker game, each of
   * which reads only its own slot's Games and start, then every status. Called by:
   * `SeasonSlotStartService`.
   * Don't use for: slots the events sync dated (`afterWrite` with `SLOTS_RESCHEDULED`), or a test
   * slot started by hand (`afterAdminSlotSet`).
   */
  async afterSlotStartEntered(slot: SlotStartMoved): Promise<EventDerivation> {
    return this.derive([{ sportEventId: slot.sportEventId, wrote: [SLOT_START_MOVED] }], [], [], [], [], slot);
  }

  /**
   * Derives several events' writes of different kinds as one derivation: a writer whose events
   * changed in different ways derives them all at once, never one kind after another, so each step
   * reads and locks once for all of them.
   */
  async afterEachWrite(changes: readonly { sportEventId: string; wrote: readonly EventWrite[] }[]): Promise<EventDerivation> {
    return this.derive(changes);
  }

  /** The result changes of a write that moves nothing else an event derives (#3113): the results step alone. */
  async afterResults(results: readonly ResultChange[]): Promise<EventDerivation> {
    return this.derive([], [], [], results);
  }

  /**
   * Derives what a root admin's slot move moves (#2013, #3389), in the request's unit of work: the
   * slot set stays as the admin set it and the event's other slots as they stand, the event follows
   * its slots as the admin's move (its automatic lifecycle on or off), and the slot's competition
   * follows it, with its champion if the slot finished a FINAL. A test slot started now also has its
   * own lock, its Games' and its tiebreaker game worked out again, and no other slot's: each reads
   * only its own slot's Games and start. The move and the slot it set come only together,
   * so no derivation can see the one without the other. The caller holds the event's row lock,
   * taken before it wrote the slot (event before its slots, as the lock refresh takes them), so
   * the derivation takes it no second time.
   */
  async afterAdminSlotSet(set: SlotSetByAdmin, event: SportEventPlay, { startsNow }: { startsNow: boolean }): Promise<EventDerivation> {
    const wrote: DerivedWrite[] = startsNow ? [SLOT_STATUS_SET, SLOT_START_MOVED] : [SLOT_STATUS_SET];
    return this.derive([{ sportEventId: set.sportEventId, wrote }], [event], [set], [], [set.sportEventId], startsNow ? set : null);
  }

  /**
   * Runs a sync's batch writer and the derivation of every event it changed in one unit of work,
   * its job's (#3005), which this joins: a
   * derivation that fails rolls the batch back, so the next tick writes it again and derives it
   * then. The batch's events derive together, each with every change reported for it; one with none
   * derives nothing.
   */
  async writeAndDerive<Written extends { changed: readonly EventChange[] }>(write: () => Promise<Written>): Promise<Written> {
    return this.deps.unitOfWork.run(async () => {
      const written = await write();
      await this.derive(written.changed.filter(({ wrote }) => wrote.length > 0), [], [], written.changed.flatMap(({ results }) => results ?? []));
      return written;
    });
  }

  /**
   * The one derivation, of a set of events at once (#3117): each step runs once for every event
   * whose changes reach it, and reads once for all of them, so a batch of many events costs what
   * one does. The steps keep their order; the statuses run for every event that changed.
   */
  private async derive(changes: readonly { sportEventId: string; wrote: readonly DerivedWrite[] }[], held: readonly SportEventPlay[] = [], setByAdmin: readonly SlotSetByAdmin[] = [], results: readonly ResultChange[] = [], lockedByCaller: readonly string[] = [], startMoved: SlotStartMoved | null = null): Promise<EventDerivation> {
    const wroteBy = new Map<string, DerivedWrite[]>();
    for (const { sportEventId, wrote } of changes) wroteBy.set(sportEventId, [...(wroteBy.get(sportEventId) ?? []), ...wrote]);
    const sportEventIds = [...wroteBy.keys()];
    const resultEventIds = [...new Set([
      ...sportEventIds.filter((sportEventId) => (wroteBy.get(sportEventId) ?? []).some((kind) => RESULT_WRITES.has(kind))),
      ...results.flatMap(eventsOfResult),
    ])];
    if (sportEventIds.length === 0 && results.length === 0) return NOTHING_DERIVED;
    return this.deps.unitOfWork.run(async () => {
      // Every writer of a result holds its event's row lock from before its first write (#3113), so
      // the lock and tiebreaker steps take none again for the events its results reach.
      const callerHolds = [...lockedByCaller, ...resultEventIds];
      const { tiebreakerEventIds, ...derived } = sportEventIds.length === 0 ? { ...NOTHING_DERIVED, tiebreakerEventIds: [] } : await this.deriveStatuses(sportEventIds, wroteBy, held, setByAdmin, callerHolds, startMoved);
      // A moved start can move a pick reveal: a new schedule version (#3114). A moved lock gets one from the lock writer.
      await this.deps.schedule.markScheduleChanged(sportEventIds.filter((sportEventId) => (wroteBy.get(sportEventId) ?? []).some((kind) => SCHEDULE_WRITES.has(kind))));
      // A tiebreaker the step changed is a new version of its event's results, recorded with the write's own, once (#3113).
      const tiebreakerResults = tiebreakerEventIds.filter((sportEventId) => !resultEventIds.includes(sportEventId));
      const recorded = [...resultEventIds, ...tiebreakerResults];
      await this.deps.results.record(recorded, [...results, ...resultChangesOfWrites(changes), ...tiebreakerResults.map((sportEventId) => ({ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId }) as const)]);
      return { ...derived, changedCount: derived.changedCount + recorded.length, results: recorded.length };
    });
  }

  /** Steps 1 to 4, for the events a writer reported writes of. */
  private async deriveStatuses(sportEventIds: readonly string[], wroteBy: ReadonlyMap<string, readonly DerivedWrite[]>, held: readonly SportEventPlay[], setByAdmin: readonly SlotSetByAdmin[], lockedByCaller: readonly string[], startMoved: SlotStartMoved | null): Promise<EventDerivation & { tiebreakerEventIds: string[] }> {
    const ran = { dates: 0, locks: 0, tiebreakers: 0 };
    // One statement for every event a step that writes under the events' rows reaches, before any step writes.
    const lockedIds = sportEventIds.filter((sportEventId) => !lockedByCaller.includes(sportEventId) && stepsFor(wroteBy.get(sportEventId) ?? []).some((step) => STEPS_HOLDING_EVENTS.includes(step)));
    if (lockedIds.length > 0) await this.deps.scopeLocks.lockEach(AdminOverrideLockScope.SPORT_EVENT, lockedIds);
    let tiebreakerEventIds: string[] = [];
    for (const step of STEP_ORDER) {
      const reached = sportEventIds.filter((sportEventId) => stepsFor(wroteBy.get(sportEventId) ?? []).includes(step));
      if (reached.length === 0) continue;
      const created = reached.filter((sportEventId) => (wroteBy.get(sportEventId) ?? []).includes(EventWrite.EVENT_CREATED));
      const stepRan = step !== 'dates' && startMoved !== null ? await this.runSlotStep(step, startMoved) : await this.runStep(step, reached, created);
      ran[step] = stepRan.changedCount;
      if (stepRan.changedEventIds !== undefined) tiebreakerEventIds = stepRan.changedEventIds;
    }
    const slots = await this.deps.slotStatuses.refreshSlots(sportEventIds, held, setByAdmin);
    const events = await slots.followEvents();
    const championEvents = slots.events.filter((event) => movesChampion(wroteBy.get(event.id) ?? []));
    // Refreshed as the unit closes, never here: its locks are the unit's last, and another step or derivation may follow (#4068).
    await this.deps.competitions.refreshOfEvents(championEvents, slots.movedCompetitionIds);
    const moved = {
      ...ran,
      slotStatuses: slots.changedCount,
      eventStatus: events.changedCount,
    };
    return { changedCount: Object.values(moved).reduce((total, count) => total + count, 0), ...moved, results: 0, tiebreakerEventIds };
  }

  private runStep(step: ScheduleStep, sportEventIds: readonly string[], created: readonly string[]): Promise<{ changedCount: number; changedEventIds?: string[] }> {
    switch (step) {
      case 'dates': return this.deps.dates.refreshFromGames(sportEventIds);
      case 'locks': return this.deps.locks.refreshHeldEventLocks(sportEventIds, created);
      // The step's tiebreaker changes are this derivation's results to record (#3113).
      case 'tiebreakers': return this.deps.tiebreakers.refreshHeld(sportEventIds, { recordsResults: false });
    }
  }

  /** A step over the one slot whose start a root admin moved (`SLOT_START_MOVED`), whose dates the admin's write gave it. */
  private runSlotStep(step: Exclude<ScheduleStep, 'dates'>, { sportEventId, seasonSlotId }: SlotStartMoved): Promise<{ changedCount: number; changedEventIds?: string[] }> {
    switch (step) {
      case 'locks': return this.deps.locks.refreshHeldSlotLocks(sportEventId, seasonSlotId);
      case 'tiebreakers': return this.deps.tiebreakers.refreshHeldSlot(sportEventId, seasonSlotId);
    }
  }
}

const NOTHING_DERIVED: EventDerivation = { changedCount: 0, dates: 0, locks: 0, tiebreakers: 0, slotStatuses: 0, eventStatus: 0, results: 0 };
