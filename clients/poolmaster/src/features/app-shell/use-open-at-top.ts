import { useLayoutEffect, useRef } from 'react';
import { NavigationType, useLocation, useNavigationType } from 'react-router';

/**
 * Opens every page at the top. The browser keeps the last page's scroll position when the app moves
 * to another address, so a page could open already scrolled down (#4277). The shell calls this once
 * for the whole app; a page never resets the scroll itself.
 *
 * - **Back and Forward are left alone**: the browser puts the person back where they were.
 * - **The same page with new search params stays put**: a filter, a sort or an opened row is not a
 *   move to another page.
 * - **A page that scrolls to its own target still does**: it does so in an effect, which runs after
 *   this.
 */
export function useOpenAtTop() {
  const { pathname } = useLocation();
  const navigationType = useNavigationType();
  const shownPathname = useRef(pathname);

  useLayoutEffect(() => {
    if (shownPathname.current === pathname) return;
    shownPathname.current = pathname;
    if (navigationType !== NavigationType.Pop) window.scrollTo(0, 0);
  }, [navigationType, pathname]);
}
