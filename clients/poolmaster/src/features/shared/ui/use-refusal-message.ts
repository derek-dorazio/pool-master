import { useCallback, useMemo, useRef } from "react";
import { dismissToast, showToast } from "@/lib/toast-store";

/** The id of the message each group of pieces last showed, for pieces that share one (`sharedBy`). */
const shownBy = new WeakMap<object, number>();

/**
 * The app-level message a shared piece says its own refusal in, when nothing around it (a form, a
 * question) has a place for one. It stays until the person dismisses it. `clear` takes the last
 * one away and is called by the next press, so one piece's refusals never pile up. A piece that
 * stands among others like it (a switch, a pick) names itself with `about`, since the message
 * shows away from it; a button's refusal already names its action.
 *
 * `sharedBy` makes the message one for every piece given the same value (the pick choices of one
 * group of writes, by `waitsWith`): the next press on any of them takes the last refusal away, and so does the
 * next run of any other write of the group, which the piece itself watches for.
 */
export function useRefusalMessage(sharedBy?: object) {
  const ownShown = useRef<number | null>(null);
  const clear = useCallback(() => {
    const shown = sharedBy === undefined ? ownShown.current : shownBy.get(sharedBy) ?? null;
    if (shown !== null) dismissToast(shown);
    if (sharedBy === undefined) ownShown.current = null;
    else shownBy.delete(sharedBy);
  }, [sharedBy]);
  const show = useCallback((refusal: string, about?: string) => {
    clear();
    const shown = showToast({ ...(about === undefined ? { title: refusal } : { title: about, description: refusal }), tone: "danger" });
    if (sharedBy === undefined) ownShown.current = shown;
    else shownBy.set(sharedBy, shown);
  }, [clear, sharedBy]);
  return useMemo(() => ({ clear, show }), [clear, show]);
}
