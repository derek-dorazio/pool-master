import { useCallback, useMemo, useRef } from "react";
import { dismissToast, showToast } from "@/lib/toast-store";

/**
 * The app-level message a shared piece says its own refusal in, when nothing around it (a form, a
 * question) has a place for one. It stays until the person dismisses it. `clear` takes the last
 * one away and is called by the next press, so one piece's refusals never pile up.
 */
export function useRefusalMessage() {
  const shownId = useRef<number | null>(null);
  const clear = useCallback(() => {
    if (shownId.current !== null) dismissToast(shownId.current);
    shownId.current = null;
  }, []);
  const show = useCallback((refusal: string) => {
    clear();
    shownId.current = showToast({ title: refusal, tone: "danger" });
  }, [clear]);
  return useMemo(() => ({ clear, show }), [clear, show]);
}
