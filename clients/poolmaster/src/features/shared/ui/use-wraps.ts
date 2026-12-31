import { useCallback, useState } from "react";

/**
 * Whether an element's words take more than one line at the width it has now, for a piece whose
 * layout differs once they do. CSS cannot ask this. False until the element is drawn. What the
 * caller changes on the answer must not change the element's own width, or the two would chase
 * each other.
 */
export function useWraps(): { ref: (element: HTMLElement | null) => (() => void) | undefined; wraps: boolean } {
  const [wraps, setWraps] = useState(false);
  const ref = useCallback((element: HTMLElement | null) => {
    if (!element) return undefined;
    const measure = () => setWraps(element.offsetHeight > Number.parseFloat(getComputedStyle(element).lineHeight) * 1.5);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, wraps };
}
