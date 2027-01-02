import { useContext, useEffect, useRef, useState } from "react";
import { EmailedLinkContext } from "@/lib/emailed-link";
import { useWaitingGroupOf, useWrite, waitsWith, type ApiWrite, type WriteOutcome, type WriteRequest } from "@/lib/api-writes";
import type { AskedQuestionProps } from "./modal-templates";
import { useRefusalMessage } from "./use-refusal-message";

/**
 * What a press sends: the write's definition, and the request built from what the person sees.
 * `shown` is what the write's words need and neither the request nor the answer carries; the
 * definition's type says whether there is any. `then` is where the screen goes once the API has
 * saved it (open the new entry's page); it gets the answer and nothing else.
 */
export type ButtonAction<TAnswer, TRequest, TShown> = {
  /** An `apiWrite` definition. A save on a press (`apiSaveOnPress`) is refused: only `Switch` and the pick choice, with their `SavedLine`, speak for one. */
  write: ApiWrite<TAnswer, TRequest, TShown> & { savesOnPress?: never };
  request: TRequest;
  then?: (answer: TAnswer) => void;
} & (undefined extends TShown ? { shown?: undefined } : { shown: TShown });

/** What `useAskedWrite` answers. `question` is what `AskedQuestion` takes, for the piece to draw beside itself; nothing for a write that does not ask. */
export type AskedWrite<TRequest, TShown> = { asksFirst: boolean; canPress: () => boolean; isBusy: boolean; isHeld: boolean; press: () => void; question: AskedQuestionProps<TRequest, TShown> | null };

/**
 * Everything around the press of a piece that runs a write, for the two pieces that have one:
 * `Button` given an `action`, and a `RowActionsMenu` row that runs a write. One hook, so the two
 * cannot drift: it sends once, is held while another write of its group is on its way, asks
 * first when the definition asks (with the typed name and the consequence the definition
 * states), shows a refusal inside the open question or else in the app-level message, and calls
 * `then` once saved. Internal to shared UI, like `useWrite`.
 *
 * A definition that reads its list again when refused (`rereadsWhenRefused`) closes its question
 * on a refusal and says why in the app-level message: the reread may take the row away, and the
 * question and the reason would go with it.
 *
 * `onRunEnd` is called when a run that asked nothing has ended, saved or not (a menu closes then).
 */
export function useAskedWrite<TAnswer, TRequest extends WriteRequest, TShown>(
  action: ButtonAction<TAnswer, TRequest, TShown>,
  { onRunEnd, testId }: { onRunEnd?: () => void; testId?: string } = {},
): AskedWrite<TRequest, TShown> {
  const write = useWrite(action.write);
  const [isAsking, setIsAsking] = useState(false);
  const [typed, setTyped] = useState("");
  const shown = action.shown as TShown;
  const asks = action.write.asks;

  // React Query says "pending" a moment after the press, so two presses in one task would both
  // get through on that alone. The press itself marks the run as sent.
  const isSent = useRef(false);
  // The writes that wait with this one (a Submit and its picks) share one refusal message, and hold each other's presses.
  const group = useWaitingGroupOf(action.write);
  const refusalMessage = useRefusalMessage(waitsWith(action.write));
  // A page opened from an emailed link shows a refusal in its own card, not in the app-level message.
  const linked = useContext(EmailedLinkContext);
  const isHeld = group.isWaitedOn && !write.isPending;

  // The next run of any write in the group takes this piece's last refusal away: a Submit's
  // refusal does not stand beside the "Saved" of a pick made after it.
  useEffect(() => {
    refusalMessage.clearOlderThan(group.latestRun);
  }, [group.latestRun, refusalMessage]);

  const run = async (request: TRequest) => {
    // Held, not queued: a press while another write of the group is on its way sends nothing, then or later.
    if (isSent.current || group.isAnyRunning()) return;
    isSent.current = true;
    refusalMessage.clear();
    linked?.says(null);
    // `run` takes `shown` only for a definition that types one; the action's own type has already held the caller to that.
    const send: (request: TRequest, shown: TShown) => Promise<WriteOutcome<TAnswer>> = write.run;
    const outcome = await send(request, shown);
    isSent.current = false;
    if (asks === undefined) onRunEnd?.();
    if (!outcome.saved) {
      // The page is turning into its dead-link state, which says why.
      if (outcome.isSaidByPage) return;
      // With no question open, or one the reread may take away with its row, there is nowhere in place
      // to say it: an emailed link's page does, and elsewhere the app-level message, which stays.
      const outlivesItsQuestion = asks !== undefined && action.write.effects.rereadsWhenRefused !== undefined;
      if (outlivesItsQuestion) setIsAsking(false);
      if (asks !== undefined && !outlivesItsQuestion) return;
      if (linked !== null) linked.says(outcome.refusal);
      else refusalMessage.show(outcome.refusal, undefined, group.latestRunNow());
      return;
    }
    setIsAsking(false);
    action.then?.(outcome.answer);
  };
  const press = () => {
    if (isSent.current || group.isAnyRunning()) return;
    if (asks === undefined) {
      void run(action.request);
      return;
    }
    write.reset();
    setTyped("");
    setIsAsking(true);
  };
  const stopAsking = () => {
    if (!write.isPending) setIsAsking(false);
  };

  const question: AskedQuestionProps<TRequest, TShown> | null = asks === undefined ? null : {
    asks,
    isOpen: isAsking,
    isPending: write.isPending,
    onClose: stopAsking,
    onConfirm: (request) => void run(request),
    onType: setTyped,
    refusal: write.refusal,
    request: action.request,
    shown,
    testId,
    typed,
  };
  return {
    /** The run is on its way and no question shows it: the piece draws itself busy. */
    isBusy: write.isPending && !isAsking,
    /** Another write of the group is on its way: the piece is off, without a busy mark of its own. */
    isHeld,
    /** Whether a press opens a question before anything is sent. */
    asksFirst: asks !== undefined,
    /** Whether a press now would do anything: not while this piece's run, or another write of its group, is on its way. */
    canPress: () => !isSent.current && !group.isAnyRunning(),
    press,
    question,
  };
}

