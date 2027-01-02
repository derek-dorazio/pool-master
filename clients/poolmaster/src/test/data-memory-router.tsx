import { createContext, useContext, useState, type ReactNode } from 'react';
import { createMemoryRouter, type InitialEntry } from 'react-router';
import { RouterProvider } from 'react-router/dom';

const Children = createContext<ReactNode>(null);

function Shown() {
  return useContext(Children);
}

/**
 * `MemoryRouter` for a test whose page needs the app's kind of router: a page that asks before
 * the person leaves with changes (`FormPage`) learns of the leaving from it. Takes the same
 * `<Routes>` children and `initialEntries`.
 */
export function DataMemoryRouter({ children, initialEntries }: { children: ReactNode; initialEntries?: InitialEntry[] }) {
  const [router] = useState(() => createMemoryRouter([{ path: '*', element: <Shown /> }], { initialEntries }));
  return (
    <Children.Provider value={children}>
      <RouterProvider router={router} />
    </Children.Provider>
  );
}
