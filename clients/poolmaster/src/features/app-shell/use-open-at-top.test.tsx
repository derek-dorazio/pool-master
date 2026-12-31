import { act, render } from '@testing-library/react';
import { createMemoryRouter, Outlet } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useOpenAtTop } from './use-open-at-top';

function Shell() {
  useOpenAtTop();
  return <Outlet />;
}

/** A shell over two pages, opened on the first. */
function openApp() {
  const router = createMemoryRouter([
    { element: <Shell />, children: [{ path: '/sign-up' }, { path: '/invite' }] },
  ], { initialEntries: ['/sign-up'] });
  render(<RouterProvider router={router} />);
  return (to: string | number, options?: { replace: boolean }) =>
    act(async () => { await (typeof to === 'number' ? router.navigate(to) : router.navigate(to, options)); });
}

describe('useOpenAtTop', () => {
  const scrollTo = vi.fn();

  beforeEach(() => {
    vi.spyOn(window, 'scrollTo').mockImplementation(scrollTo);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    scrollTo.mockReset();
  });

  it('opens the next page at the top, whether it is a link or a redirect', async () => {
    const goTo = openApp();
    expect(scrollTo).not.toHaveBeenCalled();

    await goTo('/invite');
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0);

    await goTo('/sign-up', { replace: true });
    expect(scrollTo).toHaveBeenCalledTimes(2);
  });

  it('leaves the scroll to the browser on Back and Forward, so the person returns to where they were', async () => {
    const goTo = openApp();
    await goTo('/invite');
    scrollTo.mockClear();

    await goTo(-1);
    await goTo(1);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('stays put when only the search params change, also just after Back, so a filter or an opened row does not jump the page', async () => {
    const goTo = openApp();
    await goTo('/sign-up?filter=open');
    await goTo('/invite');
    await goTo(-1);
    scrollTo.mockClear();

    await goTo('/sign-up?filter=final');
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
