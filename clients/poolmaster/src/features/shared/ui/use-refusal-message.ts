import { useCallback, useMemo, useRef } from "react";
import { dismissToast, showToast } from "@/lib/toast-store";

/** The message each group of pieces last showed, and the run of the group it is about, for pieces that share one (`sharedBy`). */
const shownBy = new WeakMap<object, { toast: number; ofRun: number }>();

/**
 * The app-level message a shared piece says its own refusal in, when nothing around it (a form, a
 * question) has a place for one. It stays until the person dismisses it. `clear` takes the last
 * one away and is called by the next press, so one piece's refusals never pile up. A piece that
 * stands among others like it (a switch, a pick) names itself with `about`, since the message
 * shows away from it; a button's refusal already names its action.
 *
 * `sharedBy` makes the message one for every piece given the same value (the pick choices of one
 * group of writes, by `waitsWith`): the next press on any of them takes the last refusal away.
 * Such a piece says which run of its group the message is about (`ofRun`), and `clearOlderThan`
 * takes the message away once a later run of the group has started, whatever started it.
 */
export function useRefusalMessage(sharedBy?: object) {
  const ownShown = useRef<number | null>(null);
  const clear = useCallback(() => {
    const shown = sharedBy === undefined ? ownShown.current : shownBy.get(sharedBy)?.toast ?? null;
    if (shown !== null) dismissToast(shown);
    if (sharedBy === undefined) ownShown.current = null;
    else shownBy.delete(sharedBy);
  }, [sharedBy]);
  const show = useCallback((refusal: string, about?: string, ofRun = 0) => {
    clear();
    const shown = showToast({ ...(about === undefined ? { title: refusal } : { title: about, description: refusal }), tone: "danger" });
    if (sharedBy === undefined) ownShown.current = shown;
    else shownBy.set(sharedBy, { toast: shown, ofRun });
  }, [clear, sharedBy]);
  const clearOlderThan = useCallback((run: number) => {
    if (sharedBy === undefined) return;
    const shown = shownBy.get(sharedBy);
    if (shown !== undefined && shown.ofRun < run) clear();
  }, [clear, sharedBy]);
  return useMemo(() => ({ clear, clearOlderThan, show }), [clear, clearOlderThan, show]);
}
