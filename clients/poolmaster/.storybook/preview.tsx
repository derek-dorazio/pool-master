import type { Decorator, Preview } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useLayoutEffect } from 'react';
import { DataMemoryRouter } from '../src/test/data-memory-router';
import { Toaster } from '../src/features/shared/ui/toaster';
import '../src/styles/globals.css';
import { PiecePage } from './piece-page';

type Scheme = 'light' | 'dark';

/** Light or dark, the way the app sets it: `data-color-scheme` on the root element (#1471). */
function ColorSchemeFrame({ scheme, children }: { scheme: Scheme; children: React.ReactNode }) {
  useLayoutEffect(() => {
    document.documentElement.dataset['colorScheme'] = scheme;
  }, [scheme]);
  return <div className="min-h-screen bg-background p-4 text-foreground">{children}</div>;
}

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

const withAppFrame: Decorator = (Story, context) => (
  <QueryClientProvider client={queryClient}>
    {/* The app's kind of router, so a form page can ask before the person leaves with changes. */}
    <DataMemoryRouter>
      <ColorSchemeFrame scheme={context.globals['scheme'] === 'dark' ? 'dark' : 'light'}>
        <Story />
        {/* The app-level message: a story that saves or is refused shows it, as the app does. */}
        <Toaster />
      </ColorSchemeFrame>
    </DataMemoryRouter>
  </QueryClientProvider>
);

const preview: Preview = {
  decorators: [withAppFrame],
  // Every piece gets its own page: its inventory entry and its options (`piece-page.tsx`).
  tags: ['autodocs'],
  globalTypes: {
    scheme: {
      description: 'Light or dark',
      toolbar: {
        title: 'Appearance',
        icon: 'mirror',
        items: [
          { value: 'light', title: 'Light' },
          { value: 'dark', title: 'Dark' },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { scheme: 'light', viewport: { value: 'phone', isRotated: false } },
  parameters: {
    layout: 'fullscreen',
    controls: { expanded: true },
    docs: { page: PiecePage },
    // The inventory opens first; the pieces follow under their headings, in the sidebar's own order.
    options: { storySort: { order: ['Inventory', 'Page templates', '*'] } },
    // The two widths every screen is checked at (rules/ux-rules.md): a phone and a laptop.
    viewport: {
      options: {
        phone: { name: 'Phone 390', styles: { width: '390px', height: '844px' }, type: 'mobile' },
        desktop: { name: 'Desktop 1280', styles: { width: '1280px', height: '800px' }, type: 'desktop' },
        // Not a width a screen is checked at: the inventory's own wide table takes the whole canvas.
        full: { name: 'Full width', styles: { width: '100%', height: '100%' }, type: 'desktop' },
      },
    },
  },
};

export default preview;
