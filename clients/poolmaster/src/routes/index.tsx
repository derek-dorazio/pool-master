import type { ReactElement } from 'react';
import { createBrowserRouter, type RouteObject } from 'react-router';
import { AppShell } from '@/features/app-shell/app-shell';
import { FORWARDS, FRAMES, PAGES, type FrameKey, type PageGuard, type PageKey } from '@/features/app-shell/navigation/pages';
import { NotFoundPage } from '@/features/app-shell/not-found-page';
import { LoadingState } from '@/features/shared/ui';
import { Forward } from './forward';
import { FRAME_MODULES, PAGE_MODULES } from './page-modules';
import { CommissionerRouteGuard, MemberRouteGuard, RootAdminRouteGuard } from './route-guards';

/*
 * The router, built from the page registry (#4375): no address is written here. A page's route is
 * its row's address under the guard its row names and inside the frame its row names; its module
 * is its entry in `page-modules.tsx`.
 */

/**
 * Where each guard kind sits: the guard it is nested under, and the address its pages share, which
 * its route is mounted at. Signed-out and still-loading visitors are the member guard's; the
 * commissioner and root admin guards add only their own check.
 */
const GUARDS: Record<Exclude<PageGuard, 'anyone'>, { element: ReactElement; under: 'member' | null; at: string }> = {
  member: { element: <MemberRouteGuard />, under: null, at: '/' },
  commissioner: { element: <CommissionerRouteGuard />, under: 'member', at: PAGES.leagueSettings.path },
  rootAdmin: { element: <RootAdminRouteGuard />, under: 'member', at: FORWARDS.manage.path },
};

type Container = { at: string; children: RouteObject[] };

/** A route's path inside its container, as the router nests them; empty for the container's own address. */
function pathWithin(container: Container, path: string): string {
  if (container.at !== '/' && path !== container.at && !path.startsWith(`${container.at}/`)) {
    throw new Error(`The address "${path}" is not under "${container.at}", where its guard or frame sits.`);
  }
  return path.slice(container.at.length).replace(/^\//, '');
}

function buildRoutes(): RouteObject[] {
  const root: Container = { at: '/', children: [] };
  const guards = new Map<PageGuard, Container>([['anyone', root]]);
  const frames = new Map<FrameKey, Container>();

  function guardContainer(guard: PageGuard): Container {
    const known = guards.get(guard);
    if (known) return known;
    // Only 'anyone' is seeded above, so this is one of the guard kinds with a route of its own.
    const { at, element, under } = GUARDS[guard as Exclude<PageGuard, 'anyone'>];
    const parent = under === null ? root : guardContainer(under);
    const container: Container = { at, children: [] };
    const within = pathWithin(parent, at);
    parent.children.push({ ...(within === '' ? {} : { path: within }), element, children: container.children });
    guards.set(guard, container);
    return container;
  }

  function frameContainer(key: FrameKey): Container {
    const known = frames.get(key);
    if (known) return known;
    const frame: { path: string; guard: PageGuard; frame?: FrameKey } = FRAMES[key];
    const parent = containerOf(frame);
    const container: Container = { at: frame.path, children: [] };
    const within = pathWithin(parent, frame.path);
    parent.children.push({ ...(within === '' ? {} : { path: within }), lazy: FRAME_MODULES[key], children: container.children });
    frames.set(key, container);
    return container;
  }

  function containerOf(row: { guard: PageGuard; frame?: FrameKey }): Container {
    return row.frame === undefined ? guardContainer(row.guard) : frameContainer(row.frame);
  }

  /** A leaf route at `row`'s address: the container's own address is its index route. */
  function add(row: { path: string; guard: PageGuard; frame?: FrameKey }, route: Pick<RouteObject, 'lazy' | 'element'>) {
    const container = containerOf(row);
    const within = pathWithin(container, row.path);
    container.children.push(within === '' ? { ...route, index: true, children: undefined } : { ...route, path: within });
  }

  for (const key of Object.keys(PAGES) as PageKey[]) {
    add(PAGES[key], { lazy: PAGE_MODULES[key] });
  }
  for (const forward of Object.values(FORWARDS)) {
    add(forward, { element: <Forward to={forward.opens} /> });
  }
  return root.children;
}

export const router = createBrowserRouter([
  {
    path: '/',
    element: <AppShell />,
    // A first load straight onto a lazy page shows this until its module arrives.
    hydrateFallbackElement: <LoadingState testId="route-loading" />,
    children: [...buildRoutes(), { path: '*', element: <NotFoundPage /> }],
  },
]);
