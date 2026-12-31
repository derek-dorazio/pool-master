import { useEffect, useRef } from "react";
import { refusalWordsOf, useIsWaitedOn, useLatestRunOf, useSharedSaveOnPress, waitsWith, type ApiSaveOnPress, type WriteRefused, type WriteRequest } from "@/lib/api-writes";
import { hasQueuedPresses, useQueuedPresses } from "./pick-queue";
import { useRefusalMessage } from "./use-refusal-message";

/**
 * What a press on a choice sends: the write's definition, the request for the state the choice
 * is going to, and the choice's name. Shaped like `Button`'s `action`.
 */
export type PickAction<TAnswer, TRequest> = {
  /** An `apiSaveOnPress` definition. Choices whose definitions wait for each other (`writesThatWait`) are one group. */
  write: ApiSaveOnPress<TAnswer, TRequest>;
  request: TRequest;
  /** The choice's name ("Chiefs", "Scottie Scheffler", "Box B4"): in the message when the press is refused. */
  label: string;
  /**
   * The words a refusal code's own sentence needs that only the screen's sport gives (its word
   * for a game), and the screen's wording of a code. Display values only.
   */
  refused?: WriteRefused;
};

/**
 * A pick's save as the pieces of a pick screen run it, written once: the write through its group,
 * the refusal in the group's one app-level message with the pick's name, and what of the group
 * is on its way. For the pieces of `shared/ui` that stand on a pick (the choice itself, and a
 * value saved with a pick, which is held while anything of the group is on its way).
 */
export function usePickSave<TAnswer, TRequest extends WriteRequest>(pick: PickAction<TAnswer, TRequest>) {
  const group = waitsWith(pick.write);
  const write = useSharedSaveOnPress(pick.write);
  const refusalMessage = useRefusalMessage(group);
  const queued = useQueuedPresses(group);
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
  /** Sends one request and answers whether it landed. Refused, it says why with the pick's name as it was when asked: a refusal's re-read may have taken the row away. */
  const sendAs = ({ label, refused, write: definition }: Pick<PickAction<TAnswer, TRequest>, "label" | "refused" | "write">) => async (request: TRequest) => {
    const outcome = await run(request);
    if (outcome.saved) return true;
    refusalMessage.show(refused === undefined ? outcome.refusal : refusalWordsOf(definition, outcome.error, refused), label, latestRunSeen.current);
    return false;
  };

  return {
    group,
    /** The group's presses not yet landed, in the order pressed. */
    queued,
    /** This piece's own save is on its way. */
    isSending: write.isPending,
    /** Anything of the group is on its way or waiting its turn: a save, the Submit, a press. */
    isGroupBusy: isGroupBusy || queued.length > 0,
    /** Whether a press now would run the pick's write: false for the instant a piece is between two definitions of its group. */
    isReady: () => write.isFor(pick.write),
    /** Whether any write of the group is on its way at this instant. */
    isAnyRunning: write.isAnyRunning,
    clearRefusal: refusalMessage.clear,
    sendAs,
    /**
     * Sends a request now if nothing of the group is on its way or waiting, and does nothing
     * otherwise: for a value whose request is built from the saved picks, so it is held, never queued.
     */
    sendWhenIdle: async (request: TRequest): Promise<boolean> => {
      if (hasQueuedPresses(group) || write.isAnyRunning() || !write.isFor(pick.write)) return false;
      refusalMessage.clear();
      return sendAs(pick)(request);
    },
  };
}
