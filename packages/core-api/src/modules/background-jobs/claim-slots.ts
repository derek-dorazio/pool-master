/**
 * A fixed number of slots that claim due work and run it (#1447, #4552): the job runner's job slots,
 * and its item slots, which are apart so a job with many items never takes a slot a job needs.
 *
 * Each slot claims its next piece of work as soon as its last one ends, so one slow piece never
 * holds up the ones behind it. The pool owns no timer and no rule for what is due: its owner asks
 * it to fill, and is told when a piece of work ends.
 */
export interface ClaimSlotsOptions<Work> {
  /** How many pieces of work run at once. */
  slots: number;
  /** Claims up to `free` pieces of due work: fewer means nothing more is due. */
  claim: (free: number) => Promise<Work[]>;
  /** Runs one claimed piece of work. It never rejects: a failure is recorded by the run itself. */
  run: (work: Work) => Promise<void>;
  /** A piece of work ended, so a slot is free. */
  onEnd: () => void;
}

export class ClaimSlots<Work> {
  /** The work this task is running, never more than the slots. */
  private readonly inFlight = new Set<Promise<void>>();

  constructor(private readonly options: ClaimSlotsOptions<Work>) {}

  /** Whether any piece of work is running. */
  get busy(): boolean {
    return this.inFlight.size > 0;
  }

  /** Fills every free slot, until a claim comes back short of the slots it asked for. */
  async fill(stopping: () => boolean): Promise<void> {
    while (!stopping()) {
      const free = this.options.slots - this.inFlight.size;
      if (free <= 0) return;
      const claimed = await this.options.claim(free);
      for (const work of claimed) this.runInSlot(work);
      if (claimed.length < free) return;
    }
  }

  /** Runs one piece of work in a slot; when it ends, the owner is told a slot is free. */
  runInSlot(work: Work): void {
    const running: Promise<void> = this.options.run(work).finally(() => {
      this.inFlight.delete(running);
      this.options.onEnd();
    });
    this.inFlight.add(running);
  }
}
