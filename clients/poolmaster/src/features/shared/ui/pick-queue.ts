import { useSyncExternalStore } from "react";

/** One press on a pick choice that has not landed yet: the one being saved, or one waiting behind it. */
export type QueuedPress = {
  /** The choice pressed. A choice of a set that takes one may have more than one press waiting; its last is where it is going. */
  choice: string;
  /** The set the choice stands in. */
  set: string;
  /** Whether the press takes the choice to chosen. */
  toChosen: boolean;
  /**
   * Sends the press's save and answers whether it landed. A refused one says so itself, naming
   * its pick, and says how many presses were waiting behind it (`waitingBehind`, read when the
   * refusal comes), since those go back with it.
   */
  send: (waitingBehind: () => number) => Promise<boolean>;
};

type PickQueue = {
  /** The presses not yet landed, in the order pressed. The first is the one being saved. */
  waiting: readonly QueuedPress[];
  /** What the choices draw from: `waiting` as last told to them. */
  shown: readonly QueuedPress[];
  listeners: Set<() => void>;
};

/**
 * The queue of each group of writes that wait for each other, by the group's own value
 * (`waitsWith`). It belongs to the writes, not to one entry: presses made on a second entry while
 * the first entry's are still on their way wait behind them. Presses still waiting when the person
 * leaves the page inside the app are sent all the same; closing or reloading the tab loses the
 * ones not yet sent.
 */
const queues = new WeakMap<object, PickQueue>();

function queueOf(group: object): PickQueue {
  let queue = queues.get(group);
  if (queue === undefined) {
    queue = { waiting: [], shown: [], listeners: new Set() };
    queues.set(group, queue);
  }
  return queue;
}

function tell(queue: PickQueue) {
  queue.shown = queue.waiting;
  for (const listener of queue.listeners) listener();
}

/**
 * Sends the queue's presses one at a time, in the order pressed. A press that lands leaves the
 * queue a moment later than its answer, after the reads its answer filled have been drawn, so
 * its choice never shows the old pick in between. A refused press takes every press behind it
 * out with it at once: those were made on a state that did not happen.
 */
async function drain(queue: PickQueue) {
  for (let first = queue.waiting.at(0); first !== undefined; first = queue.waiting.at(0)) {
    const landed = await first.send(() => queue.waiting.length - 1);
    if (landed) {
      queue.waiting = queue.waiting.slice(1);
      setTimeout(() => tell(queue), 0);
    } else {
      queue.waiting = [];
      tell(queue);
    }
  }
}

/**
 * Takes a press into its group's queue, where it shows where it is going at once and is sent
 * when the presses ahead of it have landed. One save of a group is on its way at a time, so the
 * picks of an entry, which depend on each other, reach the API in the order they were made.
 */
export function queuePress(group: object, press: QueuedPress): void {
  const queue = queueOf(group);
  const isIdle = queue.waiting.length === 0;
  queue.waiting = [...queue.waiting, press];
  tell(queue);
  if (isIdle) void drain(queue);
}

/** Whether a press now would join presses already on their way, at this instant: for a press that comes before the last one has been drawn. */
export function hasQueuedPresses(group: object): boolean {
  return queueOf(group).waiting.length > 0;
}

/** The group's presses not yet landed, at this instant: for the rules of a press that comes before the last one has been drawn. */
export function waitingPresses(group: object): readonly QueuedPress[] {
  return queueOf(group).waiting;
}

/** The group's presses not yet landed, for the choices to draw where each is going. */
export function useQueuedPresses(group: object): readonly QueuedPress[] {
  const queue = queueOf(group);
  return useSyncExternalStore(
    (listener) => {
      queue.listeners.add(listener);
      return () => queue.listeners.delete(listener);
    },
    () => queue.shown,
  );
}
