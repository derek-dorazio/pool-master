import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, type RouteObject } from 'react-router';
import { describe, expect, it } from 'vitest';
import { router } from './index';

/** Every route in the tree with its path from the root. */
function everyRoute(routes: readonly RouteObject[], parentPath = ''): Array<{ path: string; route: RouteObject }> {
  return routes.flatMap((route) => {
    const path = [parentPath, route.path ?? (route.index ? '(index)' : '')].filter(Boolean).join('/');
    return [{ path, route }, ...everyRoute(route.children ?? [], path)];
  });
}

/** Shows the address a route sent the reader to. */
function Address() {
  return <span data-testid="address">{useLocation().pathname}</span>;
}

describe('where Manage starts', () => {
  it('opens Findings, the root admin\'s start page, from Manage\'s own address', () => {
    const ending = 'manage/(index)';
    const found = everyRoute(router.routes).find(({ path }) => path.endsWith(ending));
    expect(found, `the route ${ending}`).toBeDefined();

    render(
      <MemoryRouter initialEntries={['/from']}>
        <Routes>
          <Route element={found?.route.element} path="/from" />
          <Route element={<Address />} path="*" />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByTestId('address')).toHaveTextContent('/manage/findings');
  });
});
