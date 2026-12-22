/**
 * What a root admin's entry of a result does (#3284, in #3346's shape): the one step every entry
 * route of a result takes, so each answers the same way. The entry is refused where its change
 * would reach only contests of a championship year their league closed, as Remove and Put back
 * are (`AdminOverrideActions`, ADMIN_OVERRIDE_YEAR_CLOSED). Otherwise the answer names the
 * automatic Re-settle the change is followed by and the one it left queued, as an action's does.
 *
 * Which slot a change leaves settled behind is the writer's own rule (`settledSlotsOf`, 18.B); the
 * entry asks it under its lock, before it writes, and reads the queued Re-settle after.
 */
import type { SlotStatusState } from '@poolmaster/shared/db';
import type { AutomaticResettle, QueuedResettle } from '@poolmaster/shared/domain';
import type { SlotResettleService } from '../events/slot-resettle-service';
import { settledSlotsOf, type ResultChange, type SettledSlotCorrectionsDeps } from '../scoring-families/settled-slot-corrections';
import { AdminOverrideError } from './admin-override-actions';

/** What stating a Season's schedule complete does (#2644): what the screen words. */
export interface SeasonScheduleCompleteConsequence {
  /** The open all-slots cups of the Season, in every league: each then waits only on its slots and contests. */
  openCupCount: number;
  /** The Season's real slots not finished (neither completed nor cancelled) yet. */
  unfinishedSlotCount: number;
}

/**
 * What an entry did beyond its values: the one answer of every entry route (#3284 F4), each part
 * null where the entry's fact does not reach it. A result's entry fills the Re-settle parts through
 * `AdminEntryConsequences`; a Season's stated schedule fills `scheduleComplete`.
 */
export interface AdminEntryConsequence {
  /** The automatic Re-settle the change is followed by; null where it reaches no settled contest. */
  automaticResettle: AutomaticResettle | null;
  /** The slot's queued Re-settle the change left waiting, and when it is due; null where none is. */
  resettleQueued: QueuedResettle | null;
  /** The cups a Season's schedule stated complete lets go; null for any other fact. */
  scheduleComplete: SeasonScheduleCompleteConsequence | null;
}

export interface AdminEntryConsequencesDeps extends Pick<SettledSlotCorrectionsDeps, 'slots' | 'contests'> {
  resettles: Pick<SlotResettleService, 'automaticResettleOf' | 'queuedResettleOf'>;
}

/** An entry's change asked before its write: the automatic Re-settle it will be followed by. */
export interface PreparedAdminEntry {
  readonly automaticResettle: AutomaticResettle | null;
}

export class AdminEntryConsequences {
  constructor(private readonly deps: AdminEntryConsequencesDeps) {}

  /**
   * Before the entry writes, under its lock: the settled slot its change leaves behind, by the
   * writers' one rule, and the automatic Re-settle that follows. 409 ADMIN_OVERRIDE_YEAR_CLOSED
   * where every contest that slot reaches is in a championship year its league closed: the value
   * is no longer changed there, by an entry as by an action. Reads nothing more when the change
   * reaches no settled slot. `changes` are one Game's or one round's, so they share one slot.
   */
  async beforeWrite(changes: readonly ResultChange[]): Promise<PreparedAdminEntry> {
    const [settledSlot] = uniqueSlots((await settledSlotsOf(this.deps, changes)).flat());
    if (settledSlot === undefined) return { automaticResettle: null };
    const { automaticResettle, yearClosed } = await this.deps.resettles.automaticResettleOf(settledSlot);
    if (yearClosed) {
      throw new AdminOverrideError(`The result is in a settled slot whose contests are all in a championship year their league closed: its value is no longer changed.`, 'ADMIN_OVERRIDE_YEAR_CLOSED', 409);
    }
    return { automaticResettle };
  }

  /** After the entry wrote: what it did, with the Re-settle its write left queued. */
  async afterWrite({ automaticResettle }: PreparedAdminEntry): Promise<AdminEntryConsequence> {
    const resettleQueued = automaticResettle === null ? null : await this.deps.resettles.queuedResettleOf(automaticResettle.seasonSlotId);
    return { automaticResettle, resettleQueued, scheduleComplete: null };
  }
}

/** Each slot once, in the order found. */
function uniqueSlots(slots: readonly SlotStatusState[]): SlotStatusState[] {
  return slots.filter((slot, index) => slots.findIndex((each) => each.seasonSlotId === slot.seasonSlotId) === index);
}
