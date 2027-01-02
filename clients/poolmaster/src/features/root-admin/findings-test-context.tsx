import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { Toaster } from '@/features/shared/ui';
import { ManageShellNavigation } from '@/test/manage-shell';
import { RootAdminFindingsPage } from './root-admin-findings-page';
import { RootAdminMapFindingParticipantPage } from './root-admin-map-finding-participant-page';

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

/** Findings and the page its Map participant goes to, under Manage's menu, for their tests to render. */
export function FindingsTestPage({ beside, entry = '/manage/findings' }: { beside?: ReactNode; entry?: string }) {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } }));
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[entry]}>
        <ManageShellNavigation />
        <Routes>
          <Route element={<RootAdminFindingsPage />} path="/manage/findings" />
          <Route element={<RootAdminMapFindingParticipantPage />} path="/manage/findings/:findingId/map-participant" />
        </Routes>
        {beside}
        <LocationProbe />
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>
  );
}
