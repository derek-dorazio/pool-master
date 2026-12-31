import { displayString } from "@poolmaster/contract/display-strings";
import { useEffect, useId, useRef, useState } from "react";
import { refusalWordsOf, useIsWaitedOn, useLatestRunOf, useSharedSaveOnPress, waitsWith, type ApiSaveOnPress, type WriteRefused, type WriteRequest } from "@/lib/api-writes";
import { hasQueuedPresses, queuePress, useQueuedPresses, waitingPresses } from "./pick-queue";
import { useRefusalMessage } from "./use-refusal-message";

/**
 * What a press on a choice sends: the write's definition, the request for the state the choice
 * is going to, and the choice's name. Shaped like `Button`'s `action`.
 */
export type PickAction<TAnswer, TRequest> = {
  /** An `apiSaveOnPress` definition. Choices whose definitions wait for each other (`writesThatWait`) are one group. */
  write: ApiSaveOnPress<TAnswer, TRequest>;
  /**
   * The request for the state the choice is going to, as the API last said the picks. In a set
   * that takes `one` a press only ever chooses, so this is always the request that chooses this
   * choice, also while the choice is the saved pick: the person may press another and come back
   * before either lands. In a set that takes `several` it adds the choice or takes it away.
   */
  request: TRequest;
  /** The choice's name ("Chiefs", "Scottie Scheffler", "Box B4"): in the message when the press is refused. */
  label: string;
  /**
   * The words a refusal code's own sentence needs that only the screen's sport gives (its word
   * for a game), and the screen's wording of a code. Display values only.
   */
  refused?: WriteRefused;
};

/** Where a press stands among a set's choices, for the queue's rules. */
type PressFrom = {
  /** The set the choice stands in, and how many of its choices can be chosen. */
  set: { id: string; selects: "one" | "several" };
  /** Whether the press takes the choice to chosen. */
  toChosen: boolean;
};

/**
 * A pick's save as the pieces of a pick screen run it, written once: the write through its group,
 * the refusal in the group's one app-level message with the pick's name, and what of the group
 * is on its way. For the pieces of `shared/ui` that stand on a pick. There are two ways to save
 * and no other: `press`, which takes its turn among the group's presses (the choice), and
 * `sendWhenIdle`, which is held while anything of the group is on its way (a value saved with a
 * pick, whose request is built from the saved picks).
 */
export function usePickSave<TAnswer, TRequest extends WriteRequest>(pick: Omit<PickAction<TAnswer, TRequest>, "request">) {
  const piece = useId();
  const group = waitsWith(pick.write);
  const queued = useQueuedPresses(group);
  const ownWaiting = queued.some((press) => press.choice === piece);
  // A press keeps the write it was pressed with until it has landed, though an answer ahead of it
  // may meanwhile have given the piece its other one (a row that picks with one and unpicks with another).
  const [pressedWith, setPressedWith] = useState(pick.write);
  const write = useSharedSaveOnPress(ownWaiting ? pressedWith : pick.write);
  const refusalMessage = useRefusalMessage(group);
  const isGroupBusy = useIsWaitedOn(pick.write);

  // The next run of any write in the group takes the last refusal away: another choice's press,
  // the Submit, a save from elsewhere on the page. The message is kept with the run it is about,
  // so a piece first drawn while that run is still reading again leaves it standing.
  const latestRun = useLatestRunOf(pick.write);
  const latestRunSeen = useRef(latestRun);
  useEffect(() => {
    latestRunSeen.current = latestRun;
    refusalMessage.clearOlderThan(latestRun);
  }, [latestRun, refusalMessage]);

  const { run } = write;
  /**
   * Sends one request and answers whether it landed. Refused, it says why with the pick's name as
   * it was when asked (a refusal's re-read may have taken the row away), and adds that the picks
   * pressed after it were not saved either, when any were waiting: one message for the refusal.
   */
  const send = async (request: TRequest, waitingBehind: () => number = () => 0) => {
    const { label, refused, write: definition } = pick;
    const outcome = await run(request);
    if (outcome.saved) return true;
    const refusal = refused === undefined ? outcome.refusal : refusalWordsOf(definition, outcome.error, refused);
    const droppedWithIt = waitingBehind();
    refusalMessage.show(droppedWithIt === 0 ? refusal : `${refusal} ${displayString("page.shared.picksAfterNotSaved", { count: droppedWithIt })}`, label, latestRunSeen.current);
    return false;
  };

  return {
    /** This piece's name among the group's presses. */
    piece,
    /** The group's presses not yet landed, in the order pressed, for drawing where each choice is going. */
    queued,
    /** This piece's own save is on its way. */
    isSending: write.isPending,
    /** Anything of the group is on its way or waiting its turn: a save, the Submit, a press. */
    isGroupBusy: isGroupBusy || queued.length > 0,
    /**
     * A press on a choice. It is taken into the group's turn and sent when the presses ahead have
     * landed; with none ahead it waits for any other write of the group, as the Submit waits for
     * it. Ignored: a press on the choice the set's last press already went to (a set that takes
     * one), and on a choice whose own press has not landed yet (a set that takes several).
     */
    press: (request: TRequest, { set, toChosen }: PressFrom): void => {
      const waiting = waitingPresses(group);
      const isRepeat = set.selects === "one"
        ? waiting.filter((press) => press.set === set.id).at(-1)?.choice === piece
        : waiting.some((press) => press.choice === piece);
      if (isRepeat) return;
      // With its own press still waiting, the piece is on the write that press was made with, and so is this one.
      const hasOwnWaiting = waiting.some((press) => press.choice === piece);
      if (!hasOwnWaiting && !write.isFor(pick.write)) return;
      if (waiting.length === 0 && write.isAnyRunning()) return;
      refusalMessage.clear();
      if (!hasOwnWaiting) setPressedWith(pick.write);
      queuePress(group, { choice: piece, set: set.id, toChosen, send: (waitingBehind) => send(request, waitingBehind) });
    },
    /**
     * Sends a request now if nothing of the group is on its way or waiting, and does nothing
     * otherwise: for a value whose request is built from the saved picks, so it is held, never queued.
     */
    sendWhenIdle: async (request: TRequest): Promise<boolean> => {
      if (hasQueuedPresses(group) || write.isAnyRunning() || !write.isFor(pick.write)) return false;
      refusalMessage.clear();
      return send(request);
    },
  };
}
