import type { RouteObject } from 'react-router';
import { describe, expect, it } from 'vitest';
import { router } from './index';

/** Every route in the tree, children included, with its path from the root. */
function everyRoute(routes: readonly RouteObject[], parentPath = ''): Array<{ path: string; route: RouteObject }> {
  return routes.flatMap((route) => {
    const path = [parentPath, route.path ?? (route.index ? '(index)' : '')].filter(Boolean).join('/');
    return [{ path, route }, ...everyRoute(route.children ?? [], path)];
  });
}

describe('app routes', () => {
  it('loads a page for every lazy route, so no page route is left pointing at a missing module or export', async () => {
    const lazyRoutes = everyRoute(router.routes).filter(({ route }) => typeof route.lazy === 'function');
    expect(lazyRoutes.length).toBeGreaterThan(50);

    for (const { path, route } of lazyRoutes) {
      const load = route.lazy;
      if (typeof load !== 'function') continue;
      const loaded = await load();
      const page = loaded.Component ?? loaded.element;
      expect(page, `the page for ${path}`).toBeTruthy();
    }
  }, 60_000);

  it('keeps the shell, landing page and not-found page in the first download, with a loading state for a first visit to a lazy page', () => {
    const [root] = router.routes;
    const children = root.children ?? [];

    expect(root.lazy).toBeUndefined();
    expect(root.element).toBeTruthy();
    expect(root.hydrateFallbackElement).toBeTruthy();
    expect(children.find((route) => route.index)?.element).toBeTruthy();
    expect(children.find((route) => route.path === '*')?.element).toBeTruthy();
  });
});
